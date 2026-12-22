import re
import secrets
from datetime import timedelta
from uuid import UUID

from fastapi import APIRouter, Request, Response
from pydantic import BaseModel
from sqlalchemy import func, insert, select, update
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.orm import Session

from app.auth.models import Customer, CustomerSession
from app.auth.security import AuthGuard, Credentials, token_digest
from app.errors import ProblemError

router = APIRouter(prefix="/auth", tags=["customer authentication"])


class CurrentCustomer(BaseModel):
    id: UUID
    email: str


def presented_digest(request: Request) -> bytes | None:
    value = request.cookies.get(request.app.state.settings.cookie_name)
    if not value or not re.fullmatch(r"[A-Za-z0-9_-]{43}", value):
        return None
    return token_digest(value)


def revoke(session: Session, request: Request) -> None:
    digest = presented_digest(request)
    if digest is not None:
        session.execute(
            update(CustomerSession).where(
                CustomerSession.token_digest == digest, CustomerSession.revoked_at.is_(None),
            ).values(revoked_at=func.clock_timestamp())
        )


def credential_guard(request: Request, credentials: Credentials, operation: str) -> AuthGuard:
    guard: AuthGuard = request.app.state.auth
    guard.limit(operation, credentials.email, 5)
    return guard


@router.post("/register", status_code=204)
def register(credentials: Credentials, request: Request) -> None:
    """New and duplicate registrations have the same response. Sign in separately."""
    guard = credential_guard(request, credentials, "register")
    credentials.check_strength()
    with guard.hashing():
        encoded = guard.hasher.hash(credentials.password.get_secret_value())
    with request.app.state.sessions.begin() as session:
        session.execute(
            pg_insert(Customer).values(email=credentials.email, password_hash=encoded)
            .on_conflict_do_nothing(index_elements=[Customer.email])
        )


@router.post("/login")
def login(credentials: Credentials, request: Request, response: Response) -> CurrentCustomer:
    guard = credential_guard(request, credentials, "login")
    settings = request.app.state.settings
    sessions = request.app.state.sessions
    with sessions() as session:
        account = session.execute(
            select(Customer.id, Customer.password_hash).where(Customer.email == credentials.email)
        ).one_or_none()

    # Release the database connection during Argon2, including for unknown emails.
    valid = guard.verify(account.password_hash if account else None, credentials.password)
    if not valid or account is None:
        raise ProblemError(401, "invalid_credentials", "Invalid email or password.")

    token = secrets.token_urlsafe(32)
    with sessions.begin() as session:
        active = session.scalar(select(Customer.id).where(
            Customer.id == account.id, Customer.email == credentials.email, Customer.disabled.is_(False),
            Customer.password_hash == account.password_hash,
        ))
        if active is None:
            raise ProblemError(401, "invalid_credentials", "Invalid email or password.")
        revoke(session, request)
        session.execute(insert(CustomerSession).values(
            customer_id=active, token_digest=token_digest(token),
            expires_at=func.now() + timedelta(seconds=settings.session_seconds),
        ))

    response.set_cookie(
        settings.cookie_name, token, max_age=settings.session_seconds, path="/",
        secure=settings.secure_cookies, httponly=True, samesite="lax",
    )
    return CurrentCustomer(id=active, email=credentials.email)


@router.post("/logout", status_code=204)
def logout(request: Request, response: Response) -> None:
    settings = request.app.state.settings
    with request.app.state.sessions.begin() as session:
        revoke(session, request)
    response.delete_cookie(
        settings.cookie_name, path="/", secure=settings.secure_cookies, httponly=True, samesite="lax",
    )


@router.get("/me")
def me(request: Request) -> CurrentCustomer:
    digest = presented_digest(request)
    if digest is not None:
        with request.app.state.sessions() as session:
            account = session.execute(
                select(Customer.id, Customer.email).join(CustomerSession).where(
                    CustomerSession.token_digest == digest,
                    CustomerSession.revoked_at.is_(None),
                    CustomerSession.expires_at > func.clock_timestamp(),
                    Customer.disabled.is_(False),
                )
            ).one_or_none()
            if account:
                return CurrentCustomer(id=account.id, email=account.email)
    raise ProblemError(401, "authentication_required")
