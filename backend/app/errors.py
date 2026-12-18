from http import HTTPStatus

from fastapi import Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel


class Problem(BaseModel):
    type: str
    title: str
    status: int
    code: str
    request_id: str


class ProblemError(Exception):
    """Structured domain error rendered as application/problem+json."""

    def __init__(
        self,
        status: int,
        code: str,
        title: str | None = None,
        headers: dict[str, str] | None = None,
    ) -> None:
        self.status = status
        self.code = code
        self.title = title
        self.headers = headers
        super().__init__(code)


def problem(
    request: Request, status: int, code: str, title: str | None = None,
    headers: dict[str, str] | None = None,
) -> JSONResponse:
    if title is None:
        title = HTTPStatus(status).phrase if status in HTTPStatus else "HTTP error"
    body = Problem(
        type=f"urn:mallverse:problem:{code}", title=title, status=status,
        code=code, request_id=request.state.request_id,
    )
    return JSONResponse(
        status_code=status, content=body.model_dump(), media_type="application/problem+json",
        headers=headers,
    )
