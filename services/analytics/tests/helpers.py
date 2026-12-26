import time
from typing import Any

import jwt
from app.auth import AUDIENCE, ISSUER

TEST_SECRET = "test-only-analytics-secret-0123456789abcdef"
GENERIC_401 = {"detail": "Unauthorized"}


def make_token(
    *,
    secret: str = TEST_SECRET,
    now: int | None = None,
    lifetime: int = 30,
    algorithm: str = "HS256",
    audience: Any = AUDIENCE,
    issuer: Any = ISSUER,
    claims: dict[str, Any] | None = None,
) -> str:
    issued_at = int(time.time()) if now is None else now
    payload: dict[str, Any] = {
        "iat": issued_at,
        "exp": issued_at + lifetime,
        "aud": audience,
        "iss": issuer,
    }
    if claims:
        payload.update(claims)
    return jwt.encode(payload, secret, algorithm=algorithm)


def auth_headers(token: str | None = None) -> dict[str, str]:
    return {"Authorization": f"Bearer {token or make_token()}"}
