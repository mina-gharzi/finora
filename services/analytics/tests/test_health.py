from app.main import create_app
from fastapi.testclient import TestClient
from pytest import MonkeyPatch


def test_health_returns_ok() -> None:
    client = TestClient(create_app())
    response = client.get("/health")

    assert response.status_code == 200
    assert response.json() == {"status": "ok"}


def test_docs_disabled_in_production(monkeypatch: MonkeyPatch) -> None:
    monkeypatch.setenv("APP_ENV", "production")
    client = TestClient(create_app())

    docs = client.get("/docs")
    openapi = client.get("/openapi.json")

    # Default-deny: docs/openapi are not public in production.
    assert docs.status_code == 401
    assert docs.json() == {"detail": "Unauthorized"}
    assert openapi.status_code == 401
    assert openapi.json() == {"detail": "Unauthorized"}


def test_docs_enabled_by_default(monkeypatch: MonkeyPatch) -> None:
    monkeypatch.delenv("APP_ENV", raising=False)
    client = TestClient(create_app())

    assert client.get("/docs").status_code == 200
    assert client.get("/openapi.json").status_code == 200
