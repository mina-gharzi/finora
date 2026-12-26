from collections.abc import Iterator

import pytest
from app.main import create_app
from app.routers.api import router as api_router
from fastapi.testclient import TestClient
from pytest import MonkeyPatch

from tests.helpers import TEST_SECRET


@pytest.fixture
def client(monkeypatch: MonkeyPatch) -> Iterator[TestClient]:
    monkeypatch.setenv("ANALYTICS_SERVICE_SECRET", TEST_SECRET)

    def _test_only_protected() -> dict[str, bool]:
        return {"ok": True}

    # Register a test-only route on the protected API router (never a real route)
    # to prove routes added there inherit authentication by default.
    api_router.add_api_route(
        "/_test-only-protected", _test_only_protected, methods=["GET", "POST"]
    )
    try:
        with TestClient(create_app()) as test_client:
            yield test_client
    finally:
        api_router.routes[:] = [
            route
            for route in api_router.routes
            if getattr(route, "path", None) != "/_test-only-protected"
        ]
