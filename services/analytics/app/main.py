from fastapi import FastAPI

from app.auth import AuthMiddleware
from app.config import get_settings
from app.limits import BodySizeLimitMiddleware
from app.routers.api import router as api_router
from app.routers.health import router as health_router


def create_app() -> FastAPI:
    settings = get_settings()  # Fails at startup if the secret is missing or short.
    is_production = settings.app_env.lower() == "production"
    app = FastAPI(
        title="Finora Analytics",
        docs_url=None if is_production else "/docs",
        redoc_url=None,
        openapi_url=None if is_production else "/openapi.json",
    )
    # Last added = outermost. Auth runs first (default-deny), then body limit.
    app.add_middleware(BodySizeLimitMiddleware)
    app.add_middleware(AuthMiddleware)
    app.include_router(health_router)
    app.include_router(api_router)
    return app


app = create_app()
