import os
from dataclasses import dataclass

MIN_SECRET_BYTES = 32


@dataclass(frozen=True)
class Settings:
    app_env: str
    analytics_service_secret: str


def get_settings() -> Settings:
    app_env = os.getenv("APP_ENV", "development")
    secret = os.getenv("ANALYTICS_SERVICE_SECRET", "")
    if len(secret.encode("utf-8")) < MIN_SECRET_BYTES:
        # Never include the secret value in the error message or logs.
        raise RuntimeError("ANALYTICS_SERVICE_SECRET must be set to at least 32 bytes")
    return Settings(app_env=app_env, analytics_service_secret=secret)
