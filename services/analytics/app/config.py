import os
from dataclasses import dataclass


@dataclass(frozen=True)
class Settings:
    app_env: str


def get_settings() -> Settings:
    return Settings(app_env=os.getenv("APP_ENV", "development"))
