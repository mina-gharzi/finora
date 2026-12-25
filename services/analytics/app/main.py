from fastapi import FastAPI

from app.config import get_settings
from app.routers.health import router as health_router


def create_app() -> FastAPI:
    settings = get_settings()
    is_production = settings.app_env.lower() == "production"
    app = FastAPI(
        title="Finora Analytics",
        docs_url=None if is_production else "/docs",
        redoc_url=None,
        openapi_url=None if is_production else "/openapi.json",
    )
    app.include_router(health_router)
    return app


app = create_app()
