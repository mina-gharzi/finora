import base64
import logging
import time
from typing import Any

import jwt
import pytest
from app.limits import MAX_BODY_BYTES
from app.main import create_app
from fastapi import APIRouter
from fastapi.testclient import TestClient
from pytest import MonkeyPatch

from tests.helpers import GENERIC_401, TEST_SECRET, auth_headers, make_token

PROTECTED = "/_test-only-protected"


def assert_unauthorized(response: Any) -> None:
    assert response.status_code == 401
    assert response.json() == GENERIC_401
    assert response.headers.get("www-authenticate") == "Bearer"


def _b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def test_valid_token(client: TestClient) -> None:
    response = client.get(PROTECTED, headers=auth_headers())
    assert response.status_code == 200
    assert response.json() == {"ok": True}


@pytest.mark.parametrize(
    "header",
    [
        None,
        "",
        "Basic abc",
        "Bearer",
        "Bearer ",
        "Bearer a b",
        "bearerx abc",
        "Bearer not-a-jwt",
    ],
)
def test_missing_or_malformed_authorization(
    client: TestClient, header: str | None
) -> None:
    headers = {} if header is None else {"Authorization": header}
    assert_unauthorized(client.get(PROTECTED, headers=headers))


def test_bad_signature(client: TestClient) -> None:
    token = make_token(secret="wrong-secret-with-at-least-32-bytes")
    assert_unauthorized(client.get(PROTECTED, headers=auth_headers(token)))


def test_expired_token(client: TestClient) -> None:
    token = make_token(now=int(time.time()) - 30, lifetime=20)
    assert_unauthorized(client.get(PROTECTED, headers=auth_headers(token)))


def test_clock_leeway(client: TestClient) -> None:
    token = make_token(now=int(time.time()) - 8, lifetime=5)
    response = client.get(PROTECTED, headers=auth_headers(token))
    assert response.status_code == 200


def test_wrong_audience(client: TestClient) -> None:
    token = make_token(audience="other-service")
    assert_unauthorized(client.get(PROTECTED, headers=auth_headers(token)))


def test_wrong_issuer(client: TestClient) -> None:
    token = make_token(issuer="other-issuer")
    assert_unauthorized(client.get(PROTECTED, headers=auth_headers(token)))


@pytest.mark.parametrize("missing", ["exp", "iat", "aud", "iss"])
def test_missing_required_claim(client: TestClient, missing: str) -> None:
    token = make_token()
    payload = jwt.decode(
        token,
        TEST_SECRET,
        algorithms=["HS256"],
        audience="analytics",
        issuer="finora-web",
    )
    del payload[missing]
    unsigned = jwt.encode(payload, TEST_SECRET, algorithm="HS256")
    assert_unauthorized(client.get(PROTECTED, headers=auth_headers(unsigned)))


def test_lifetime_too_long(client: TestClient) -> None:
    token = make_token(lifetime=61)
    assert_unauthorized(client.get(PROTECTED, headers=auth_headers(token)))


def test_max_lifetime_allowed(client: TestClient) -> None:
    token = make_token(lifetime=60)
    response = client.get(PROTECTED, headers=auth_headers(token))
    assert response.status_code == 200


def test_alg_none(client: TestClient) -> None:
    token = make_token(secret="", algorithm="none")
    assert_unauthorized(client.get(PROTECTED, headers=auth_headers(token)))


def test_deeply_nested_token_header(client: TestClient) -> None:
    depth = 20000
    header = (
        '{"alg":"HS256","typ":"JWT","x":' + "[" * depth + "]" * depth + "}"
    ).encode()
    payload_segment = make_token().split(".")[1]
    token = f"{_b64url(header)}.{payload_segment}.sig"
    assert_unauthorized(client.get(PROTECTED, headers=auth_headers(token)))


@pytest.mark.parametrize("secret", [None, "", "a" * 31, "آ" * 15])
def test_short_or_missing_secret_fails_at_startup(
    monkeypatch: MonkeyPatch, secret: str | None
) -> None:
    if secret is None:
        monkeypatch.delenv("ANALYTICS_SERVICE_SECRET", raising=False)
    else:
        monkeypatch.setenv("ANALYTICS_SERVICE_SECRET", secret)
    with pytest.raises(RuntimeError, match="ANALYTICS_SERVICE_SECRET"):
        create_app()


def test_all_auth_failures_return_identical_401(client: TestClient) -> None:
    now = int(time.time())
    bad_headers = [
        None,
        "Basic abc",
        "Bearer broken",
        "Bearer " + make_token(secret="wrong-secret-with-at-least-32-bytes"),
        "Bearer " + make_token(now=now - 30, lifetime=20),
        "Bearer " + make_token(audience="other-service"),
        "Bearer " + make_token(issuer="other-issuer"),
        "Bearer " + make_token(lifetime=61),
        "Bearer " + make_token(secret="", algorithm="none"),
    ]
    responses = [
        client.get(
            PROTECTED,
            headers={} if header is None else {"Authorization": header},
        )
        for header in bad_headers
    ]
    signatures = {
        (r.status_code, r.content, r.headers.get("www-authenticate")) for r in responses
    }
    assert signatures == {(401, b'{"detail":"Unauthorized"}', "Bearer")}


def test_health_is_public(client: TestClient) -> None:
    response = client.get("/health")
    assert response.status_code == 200
    assert response.json() == {"status": "ok"}


def test_default_deny_covers_routes_added_after_creation(
    monkeypatch: MonkeyPatch,
) -> None:
    monkeypatch.setenv("ANALYTICS_SERVICE_SECRET", TEST_SECRET)
    app = create_app()

    @app.get("/_after-create-direct")
    def _direct() -> dict[str, bool]:
        return {"ok": True}

    extra = APIRouter()

    @extra.get("/_after-create-router")
    def _router() -> dict[str, bool]:
        return {"ok": True}

    app.include_router(extra)

    with TestClient(app, raise_server_exceptions=False) as client:
        assert client.get("/health").status_code == 200

        for path in ("/_after-create-direct", "/_after-create-router"):
            response = client.get(path)
            assert_unauthorized(response)

            authed = client.get(path, headers=auth_headers())
            assert authed.status_code == 200
            assert authed.json() == {"ok": True}


def test_oversized_body_with_content_length(client: TestClient) -> None:
    response = client.post(
        PROTECTED,
        content=b"x" * (MAX_BODY_BYTES + 1),
        headers=auth_headers(),
    )
    assert response.status_code == 413
    assert response.json() == {"detail": "Payload too large"}


def test_oversized_body_without_content_length(client: TestClient) -> None:
    chunks = (b"x" * 65536 for _ in range(17))
    response = client.post(PROTECTED, content=chunks, headers=auth_headers())
    assert "content-length" not in response.request.headers
    assert response.status_code == 413
    assert response.json() == {"detail": "Payload too large"}


def test_body_at_limit_allowed(client: TestClient) -> None:
    response = client.post(
        PROTECTED, content=b"x" * MAX_BODY_BYTES, headers=auth_headers()
    )
    assert response.status_code == 200


def test_no_tokens_secrets_or_bodies_logged(
    client: TestClient,
    caplog: pytest.LogCaptureFixture,
    capfd: pytest.CaptureFixture[str],
) -> None:
    token = make_token()
    marker = "super-sensitive-body-marker"
    with caplog.at_level(logging.DEBUG):  # root logger, DEBUG
        ok = client.get(PROTECTED, headers=auth_headers(token))
        denied = client.get(PROTECTED, headers=auth_headers(make_token(lifetime=61)))
        large = client.post(
            PROTECTED,
            content=(marker * 40000).encode(),
            headers=auth_headers(token),
        )

    assert ok.status_code == 200
    assert_unauthorized(denied)
    assert large.status_code == 413

    captured = capfd.readouterr()
    combined = "\n".join(
        [
            captured.out,
            captured.err,
            caplog.text,
            *[record.getMessage() for record in caplog.records],
        ]
    )
    assert TEST_SECRET not in combined
    assert token not in combined
    assert marker not in combined

    for response in (ok, denied, large):
        assert token not in response.text
        assert TEST_SECRET not in response.text
    assert marker not in large.text
