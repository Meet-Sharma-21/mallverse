import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from uuid import uuid4

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from starlette.exceptions import HTTPException

from app.api.v1.router import router
from app.config import Settings, load_settings
from app.db import create_runtime_engine, create_session_factory
from app.errors import problem

logger = logging.getLogger("mallverse.api")


def create_app(settings: Settings | None = None) -> FastAPI:
    resolved = settings if settings is not None else load_settings("development")

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        engine = create_runtime_engine(resolved)
        app.state.engine = engine
        app.state.sessions = create_session_factory(engine)
        try:
            yield
        finally:
            engine.dispose()

    app = FastAPI(title="MallVerse API", version="0.1.0", lifespan=lifespan)
    app.state.settings = resolved

    @app.middleware("http")
    async def request_id(request: Request, call_next):
        request.state.request_id = uuid4().hex
        try:
            response = await call_next(request)
        except Exception as exc:
            # Exception messages may contain SQL or connection details.
            logger.error(
                "request_failed request_id=%s error_type=%s",
                request.state.request_id, type(exc).__name__,
            )
            response = problem(request, 500, "internal_error")
        response.headers["X-Request-ID"] = request.state.request_id
        return response

    @app.exception_handler(HTTPException)
    async def http_error(request: Request, exc: HTTPException):
        return problem(request, exc.status_code, f"http_{exc.status_code}", headers=exc.headers)

    @app.exception_handler(RequestValidationError)
    async def invalid_request(request: Request, _exc: RequestValidationError):
        return problem(request, 422, "invalid_request")

    app.include_router(router)
    return app
