from typing import Annotated

import jwt
from fastapi import Depends, Header, HTTPException, Request, status
from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Receive, Scope, Send

from app.config import get_settings

AUDIENCE = "analytics"
ISSUER = "finora-web"
MAX_TOKEN_LIFETIME_SECONDS = 60
CLOCK_LEEWAY_SECONDS = 5


def _unauthorized() -> HTTPException:
    # One fixed response for every authentication failure, with no details
    # about which check failed and no logging of headers or tokens.
    return HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Unauthorized",
        headers={"WWW-Authenticate": "Bearer"},
    )


def _extract_token(authorization: str | None) -> str:
    if authorization is None:
        raise _unauthorized()
    parts = authorization.split(" ")
    if len(parts) != 2 or parts[0].lower() != "bearer" or not parts[1]:
        raise _unauthorized()
    return parts[1]


def is_public_path(path: str, *, app_env: str) -> bool:
    if path == "/health":
        return True
    if app_env.lower() != "production" and path in {"/docs", "/openapi.json"}:
        return True
    return False


def _is_valid_service_token(authorization: str | None, secret: str) -> bool:
    try:
        token = _extract_token(authorization)
    except HTTPException:
        return False
    try:
        claims = jwt.decode(
            token,
            secret,
            algorithms=["HS256"],
            audience=AUDIENCE,
            issuer=ISSUER,
            leeway=CLOCK_LEEWAY_SECONDS,
            options={
                "require": ["exp", "iat", "aud", "iss"],
                "verify_exp": True,
                "verify_iat": True,
                "verify_aud": True,
                "verify_iss": True,
            },
        )
    except jwt.PyJWTError:
        return False

    exp = claims.get("exp")
    iat = claims.get("iat")
    if (
        isinstance(exp, bool)
        or not isinstance(exp, (int, float))
        or isinstance(iat, bool)
        or not isinstance(iat, (int, float))
        or exp - iat > MAX_TOKEN_LIFETIME_SECONDS
    ):
        return False
    return True


def require_service_token(
    request: Request,
    authorization: Annotated[str | None, Header()] = None,
) -> None:
    settings = get_settings()
    if is_public_path(request.url.path, app_env=settings.app_env):
        return
    if not _is_valid_service_token(authorization, settings.analytics_service_secret):
        raise _unauthorized()


async def _unauthorized_response(scope: Scope, receive: Receive, send: Send) -> None:
    response = JSONResponse(
        status_code=status.HTTP_401_UNAUTHORIZED,
        content={"detail": "Unauthorized"},
        headers={"WWW-Authenticate": "Bearer"},
    )
    await response(scope, receive, send)


class AuthMiddleware:
    """Default-deny auth for every HTTP route unless explicitly public."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        path = scope.get("path", "")
        settings = get_settings()
        if is_public_path(path, app_env=settings.app_env):
            await self.app(scope, receive, send)
            return

        headers = {
            k.decode("latin-1").lower(): v.decode("latin-1")
            for k, v in scope.get("headers", [])
        }
        authorization = headers.get("authorization")
        secret = settings.analytics_service_secret
        if not _is_valid_service_token(authorization, secret):
            await _unauthorized_response(scope, receive, send)
            return

        await self.app(scope, receive, send)


ServiceTokenDep = Depends(require_service_token)
