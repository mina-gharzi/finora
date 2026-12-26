from fastapi import APIRouter

from app.auth import ServiceTokenDep

# All non-health API routes belong here so they inherit JWT auth by default.
router = APIRouter(dependencies=[ServiceTokenDep])
