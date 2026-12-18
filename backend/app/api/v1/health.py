import logging
from typing import Literal

from fastapi import APIRouter, Request
from pydantic import BaseModel
from sqlalchemy.exc import SQLAlchemyError

from app.db import catalogue_is_ready
from app.errors import Problem, problem

logger = logging.getLogger("mallverse.health")
router = APIRouter(prefix="/health", tags=["health"])


class Health(BaseModel):
    status: Literal["live", "ready"]


@router.get("/live")
def live() -> Health:
    return Health(status="live")


@router.get("/ready", response_model=Health, responses={
    503: {
        "description": "Catalogue database or schema unavailable",
        "content": {"application/problem+json": {"schema": Problem.model_json_schema()}},
    },
})
def ready(request: Request):
    try:
        with request.app.state.engine.connect() as connection:
            if catalogue_is_ready(connection, request.app.state.settings):
                return Health(status="ready")
    except SQLAlchemyError:
        logger.warning("database_readiness_failed request_id=%s", request.state.request_id)
    return problem(request, 503, "service_not_ready", "Catalogue service is not ready.")
