# Finora Analytics

Stateless analytics service for Finora 2.0 (FastAPI). No database access.

## Requirements

- Python 3.12+

## Setup

### Windows (PowerShell)

```powershell
cd services/analytics
py -3.12 -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install --upgrade pip
pip install -r requirements-dev.txt
```

### Linux/macOS

```bash
cd services/analytics
python3.12 -m venv .venv
source .venv/bin/activate
python -m pip install --upgrade pip
pip install -r requirements-dev.txt
```

## Run

Set `ANALYTICS_SERVICE_SECRET` (at least 32 UTF-8 bytes, see `.env.example`);
startup fails if it is missing or too short.

```bash
uvicorn app.main:app --reload --host 127.0.0.1 --port 8000
```

- Health: `GET http://127.0.0.1:8000/health`
- Docs (non-production only): `http://127.0.0.1:8000/docs`

Set `APP_ENV=production` to disable `/docs` and `/openapi.json`.

## Test / quality gate

```bash
ruff check .
ruff format --check .
mypy
pytest
```

## Service-to-service authentication (T2)

Every route added to `app.routers.api.router` inherits HS256 JWT auth
automatically; only `GET /health` is public. Add new non-health API routes
there, not to a new unprotected router.

Clients (e.g. `finora-web`) must send:

```http
Authorization: Bearer <HS256 JWT>
```

Claims enforced by `app/auth.py` (PyJWT `2.15.1`, `algorithms=["HS256"]`):

- `exp`, `iat`, `aud`, `iss` all required
- `aud == "analytics"`, `iss == "finora-web"`
- `exp - iat <= 60` seconds
- 5 seconds of clock leeway

All authentication failures (missing, malformed, bad signature, expired, wrong
claims, excessive lifetime, `alg=none`, deeply nested header) return the same
generic `401`:

```json
{"detail": "Unauthorized"}
```

No tokens, secrets, authorization headers or request bodies are ever logged.

## Request body limit (T2)

`BodySizeLimitMiddleware` rejects bodies larger than 1 MiB with `413`
(`{"detail": "Payload too large"}`), including chunked requests without a
`Content-Length` header.

## Insights endpoint contract

`POST /insights` accepts authenticated, user-scoped period aggregates.
For each period:

- `expense_count` = number of expense transactions in that period.
- `expenses` = complete per-category totals for those same transactions
  (uncategorized transactions use a fixed `category_id`).
- Every expense `amount` must be > 0.
- `len(expenses) <= expense_count`.
- `expenses` is empty exactly when `expense_count == 0`.

Requests that violate the contract are rejected with `422`. The service has no
DB access and returns explainable insights or `insufficient_data`.
