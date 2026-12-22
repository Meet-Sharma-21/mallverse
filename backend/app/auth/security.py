import hashlib
import re
import secrets
import threading
import time
import unicodedata
from collections import OrderedDict
from contextlib import contextmanager

from argon2 import PasswordHasher, Type
from argon2.exceptions import InvalidHashError, VerificationError
from email_validator import EmailNotValidError, validate_email
from pydantic import BaseModel, ConfigDict, Field, SecretStr, field_validator

from app.errors import ProblemError


class Credentials(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)
    email: str = Field(max_length=320, repr=False)
    password: SecretStr = Field(min_length=1, max_length=128, repr=False)

    @field_validator("email")
    @classmethod
    def identity(cls, value: str) -> str:
        try:
            parsed = validate_email(value.strip(), check_deliverability=False, allow_smtputf8=False)
        except EmailNotValidError:
            raise ValueError("Invalid email") from None
        if not parsed.ascii_email or len(parsed.ascii_email) > 254:
            raise ValueError("Invalid email")
        return parsed.ascii_email.lower()

    @field_validator("password", mode="before")
    @classmethod
    def normalize(cls, value):
        if not isinstance(value, str) or len(value) > 128 or re.search(r"[\ud800-\udfff]", value):
            raise ValueError("Invalid password")
        return unicodedata.normalize("NFC", value)

    def check_strength(self) -> None:
        password = self.password.get_secret_value()
        categories = {unicodedata.category(c) for c in password}
        if (not 8 <= len(password) <= 128 or not {"Lu", "Ll", "Nd"} <= categories or
                not any(category[0] in {"P", "S"} for category in categories)):
            raise ProblemError(
                422, "weak_password",
                "Use 8–128 characters with uppercase and lowercase letters, a digit and a symbol.",
            )
        compact = "".join(c for c in password.casefold() if c.isalnum())
        local = self.email.partition("@")[0]
        if (len(set(password.strip())) < 4 or
                re.fullmatch(r"(.{1,16})\1+", password.strip().casefold()) or
                self.email in password.casefold() or (len(local) >= 5 and local in password.casefold()) or
                re.fullmatch(r"(?:password|letmein|mallverse|qwerty|welcome|admin|iloveyou|1234567890?)+[0-9]*", compact) or
                compact in {"abcdefghijklmnopqrstuvwxyz", "qwertyuiopasdfghjkl", "correcthorsebatterystaple"}):
            raise ProblemError(422, "weak_password", "Avoid common patterns, repeated sequences and your email address.")


def token_digest(token: str) -> bytes:
    return hashlib.sha256(token.encode("ascii")).digest()


class AuthGuard:
    """Process-local bounds on both retained keys and concurrent memory-hard work."""

    def __init__(self):
        self.hasher = PasswordHasher(time_cost=3, memory_cost=65536, parallelism=1, type=Type.ID)
        self.dummy = self.hasher.hash(secrets.token_urlsafe(32))
        self.slots = threading.BoundedSemaphore(2)
        self.buckets: OrderedDict[bytes, tuple[float, int]] = OrderedDict()
        self.lock = threading.Lock()
        self.key = secrets.token_bytes(32)

    def limit(self, scope: str, value: str, maximum: int) -> None:
        key = hashlib.blake2s(f"{scope}:{value}".encode(), key=self.key).digest()
        with self.lock:
            now = time.monotonic()
            while self.buckets and next(iter(self.buckets.values()))[0] <= now:
                self.buckets.popitem(last=False)
            expires, count = self.buckets.get(key, (now + 60, 0))
            if count >= maximum or (not count and len(self.buckets) >= 4096):
                raise ProblemError(429, "rate_limited", headers={"Retry-After": "60"})
            self.buckets[key] = (expires, count + 1)

    @contextmanager
    def hashing(self):
        if not self.slots.acquire(blocking=False):
            raise ProblemError(429, "rate_limited", headers={"Retry-After": "2"})
        try:
            yield
        finally:
            self.slots.release()

    def verify(self, encoded: str | None, password: SecretStr) -> bool:
        with self.hashing():
            try:
                return self.hasher.verify(encoded or self.dummy, password.get_secret_value())
            except (VerificationError, InvalidHashError):
                return False
