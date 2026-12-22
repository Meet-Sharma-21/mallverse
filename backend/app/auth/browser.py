from fastapi import Request
from starlette.middleware.cors import CORSMiddleware
from starlette.types import Receive, Scope, Send

from app.errors import ProblemError

PREFIX = "/api/v1/auth/"


def auth_path(scope: Scope) -> bool:
    # ASGI servers can include the deployment mount prefix in path.
    path = scope["path"]
    return path.startswith(PREFIX) or path.removeprefix(scope.get("root_path", "")).startswith(PREFIX)


class AuthCORS(CORSMiddleware):
    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] == "http" and auth_path(scope):
            await super().__call__(scope, receive, send)
        else:
            await self.app(scope, receive, send)


def check_browser(request: Request) -> None:
    """Reject unsafe browser requests before parsing credentials or reading cookies."""
    settings = request.app.state.settings
    if settings.secure_cookies and request.scope["scheme"] != "https":
        raise ProblemError(403, "https_required")
    headers = request.headers
    origins = headers.getlist("origin")
    if origins and (len(origins) != 1 or origins[0] not in settings.browser_origins):
        raise ProblemError(403, "origin_denied")
    if request.method != "POST":
        return
    # The mandatory custom header forces cross-origin browsers to preflight.
    # It is a request marker, never a secret. Reject even origin-less form posts.
    if not origins or headers.getlist("x-mallverse-csrf") != ["1"]:
        raise ProblemError(403, "csrf_failed")
    if request.scope["path"].rstrip("/").endswith(("/login", "/register")):
        if headers.get("content-type", "").partition(";")[0].strip().lower() != "application/json":
            raise ProblemError(415, "json_required")
        length = headers.get("content-length", "")
        if not length.isdecimal() or "transfer-encoding" in headers:
            raise ProblemError(411, "length_required")
        if len(length) > 4 or int(length) > 8192:
            raise ProblemError(413, "request_too_large")
        address = request.client.host if request.client else "unknown"
        request.app.state.auth.limit("address", address, 30)
