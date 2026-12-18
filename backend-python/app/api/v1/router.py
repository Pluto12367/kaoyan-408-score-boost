"""v1 路由聚合。"""

from fastapi import APIRouter

from app.api.v1 import agents, ai, coach, health, rag

api_router = APIRouter(prefix="/api/v1")
api_router.include_router(health.router)
api_router.include_router(ai.router)
api_router.include_router(rag.router)
api_router.include_router(coach.router)
api_router.include_router(agents.router)
