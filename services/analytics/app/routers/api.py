from fastapi import APIRouter

from app.auth import ServiceTokenDep
from app.insights import InsightsRequest, InsightsResponse, compute_insights

# All non-health API routes belong here so they inherit JWT auth by default.
router = APIRouter(dependencies=[ServiceTokenDep])


@router.post("/insights")
def insights(payload: InsightsRequest) -> InsightsResponse:
    return compute_insights(payload)
