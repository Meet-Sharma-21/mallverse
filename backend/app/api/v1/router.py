from fastapi import APIRouter

from app.api.v1.catalogue import router as catalogue_router
from app.api.v1.health import router as health_router

router = APIRouter(prefix="/api/v1")
router.include_router(health_router)
router.include_router(catalogue_router)
