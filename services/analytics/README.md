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
