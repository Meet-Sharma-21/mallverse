from datetime import datetime
from uuid import UUID, uuid4

from sqlalchemy import (
    Boolean, CheckConstraint, DateTime, ForeignKey, Index, LargeBinary, MetaData,
    String, UniqueConstraint, Uuid, false, func,
)
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column

from app.catalogue.models import Base
from app.config import SCHEMA


class AuthBase(DeclarativeBase):
    # Keep catalogue readiness and its read-only grants independent of auth.
    metadata = MetaData(schema=SCHEMA, naming_convention=Base.metadata.naming_convention)


class Customer(AuthBase):
    __tablename__ = "customers"
    __table_args__ = (
        UniqueConstraint("email"),
        CheckConstraint("email = lower(btrim(email)) AND position('@' in email) > 1", name="email"),
        CheckConstraint("password_hash LIKE '$argon2id$%'", name="argon2id"),
    )

    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True, default=uuid4)
    email: Mapped[str] = mapped_column(String(254, collation="C"))
    password_hash: Mapped[str] = mapped_column(String(256))
    disabled: Mapped[bool] = mapped_column(Boolean, server_default=false())
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class CustomerSession(AuthBase):
    __tablename__ = "customer_sessions"
    __table_args__ = (
        UniqueConstraint("token_digest"),
        CheckConstraint("octet_length(token_digest) = 32", name="digest"),
        CheckConstraint("expires_at > created_at", name="expiry"),
        CheckConstraint("revoked_at IS NULL OR revoked_at >= created_at", name="revocation"),
        Index("ix_sessions_customer", "customer_id"),
        Index("ix_sessions_expiry", "expires_at"),
    )

    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True, default=uuid4)
    customer_id: Mapped[UUID] = mapped_column(ForeignKey("customers.id", ondelete="RESTRICT"))
    token_digest: Mapped[bytes] = mapped_column(LargeBinary)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
