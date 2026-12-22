"""Run each case under the restricted test role in one rollback-only outer transaction."""
import secrets
from datetime import timedelta
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, insert, select, text
from sqlalchemy.exc import DBAPIError, IntegrityError
from sqlalchemy.orm import sessionmaker

from app.auth.models import Customer, CustomerSession
from app.auth.security import token_digest
from app.config import load_settings
from app.main import create_app

pytestmark = pytest.mark.integration
BASE = "/api/v1/auth/"
HEADERS = {"Origin": "http://localhost:5173", "X-MallVerse-CSRF": "1"}


def credentials():
    return {"email": f"test-{uuid4().hex}@example.com", "password": secrets.token_urlsafe(28) + "Aa1!"}


@pytest.fixture
def customer_api():
    settings = load_settings("test")
    with TestClient(create_app(settings), headers=HEADERS) as client:
        with client.app.state.engine.connect() as connection, connection.begin() as transaction:
            try:
                identity = connection.execute(text("SELECT current_database(), current_user")).one()
                assert tuple(identity) == ("mallverse_test", "mallverse_test_app")
                client.app.state.sessions = sessionmaker(
                    bind=connection, autoflush=False, join_transaction_mode="create_savepoint",
                )
                yield client, connection, settings.cookie_name
            finally:
                transaction.rollback()


def test_legacy_password_works_only_for_login(customer_api):
    client, db, cookie = customer_api
    data = credentials() | {"password": "a legacy passphrase with spaces"}
    assert client.post(BASE + "register", json=data).status_code == 422
    db.execute(insert(Customer).values(
        email=data["email"], password_hash=client.app.state.auth.hasher.hash(data["password"]),
    ))
    response = client.post(BASE + "login", json=data)
    assert response.status_code == 200
    assert cookie in response.cookies


def test_registration_duplicate_login_and_redaction(customer_api, caplog):
    client, db, cookie = customer_api
    data = credentials()
    first = client.post(BASE + "register", json=data)
    duplicate = client.post(BASE + "register", json={
        "email": "  " + data["email"].upper() + " ", "password": secrets.token_urlsafe(30) + "Aa1!",
    })
    for result in (first, duplicate):
        assert result.status_code == 204
        assert not result.content and "set-cookie" not in result.headers
        assert result.headers["cache-control"] == "no-store"
    password_hash = db.execute(select(Customer.password_hash).where(Customer.email == data["email"])).scalar_one()
    assert password_hash.startswith("$argon2id$")
    assert client.app.state.auth.hasher.verify(password_hash, data["password"])
    wrong = client.post(BASE + "login", json=data | {"password": secrets.token_urlsafe(32)})
    missing = client.post(BASE + "login", json=credentials())
    for result in (wrong, missing):
        assert result.status_code == 401
        assert result.json()["code"] == "invalid_credentials"
        assert "set-cookie" not in result.headers
    assert wrong.json()["title"] == missing.json()["title"]
    login = client.post(BASE + "login", json=data | {"email": data["email"].upper()})
    assert login.status_code == 200
    assert set(login.json()) == {"id", "email"}
    assert login.json()["email"] == data["email"]
    assert client.get(BASE + "me").json() == login.json()
    header = login.headers["set-cookie"].lower()
    assert all(flag in header for flag in ("httponly", "samesite=lax", "max-age=43200", "path=/"))
    assert "domain=" not in header and "secure" not in header.split("; ")[1:]
    raw = client.cookies[cookie]
    assert len(raw) == 43
    assert db.scalar(select(func.count()).select_from(CustomerSession).where(
        CustomerSession.token_digest == token_digest(raw))) == 1
    assert all(value not in login.text + wrong.text + caplog.text for value in (data["password"], password_hash, raw))


def test_rotation_logout_and_account_isolation(customer_api):
    client, _, cookie = customer_api
    first, second = credentials(), credentials()
    assert client.get(BASE + "me").status_code == 401
    for data in (first, second):
        assert client.post(BASE + "register", json=data).status_code == 204
    original = client.post(BASE + "login", json=first).json()
    old = client.cookies[cookie]
    current = client.post(BASE + "login", json=second).json()
    new = client.cookies[cookie]
    assert old != new
    assert current["id"] != original["id"]
    assert client.get(BASE + "me", params={"id": original["id"]}).json() == current
    assert client.post(BASE + "logout", headers={"X-MallVerse-CSRF": "0"}).status_code == 403
    assert client.get(BASE + "me").json() == current
    client.cookies.clear()
    assert client.get(BASE + "me", headers={"Cookie": f"{cookie}={old}"}).status_code == 401
    client.cookies.set(cookie, new, domain="testserver.local", path="/")
    assert client.get(BASE + "me").json() == current
    logout = client.post(BASE + "logout")
    assert logout.status_code == 204 and "Max-Age=0" in logout.headers["set-cookie"]
    assert client.get(BASE + "me", headers={"Cookie": f"{cookie}={new}"}).status_code == 401
    assert client.post(BASE + "logout").status_code == 204


def test_expiry_constraints_and_restricted_grants(customer_api):
    client, db, cookie = customer_api
    data = credentials()
    assert client.post(BASE + "register", json=data).status_code == 204
    account = db.scalar(select(Customer.id).where(Customer.email == data["email"]))
    raw = secrets.token_urlsafe(32)
    # now() is the time of the outer transaction, well before registration finished.
    expired = insert(CustomerSession).values(
        customer_id=account, token_digest=token_digest(raw), expires_at=func.now() + timedelta(microseconds=1),
    )
    db.execute(expired)
    assert client.get(BASE + "me", headers={"Cookie": f"{cookie}={raw}"}).status_code == 401
    for statement in (
        expired.values(token_digest=b"short"),
        expired.values(token_digest=secrets.token_bytes(32), expires_at=func.now()),
        expired,
    ):
        with pytest.raises(IntegrityError), db.begin_nested():
            db.execute(statement)
    for statement in (
        "UPDATE mallverse.customers SET disabled = false WHERE false",
        "UPDATE mallverse.customer_sessions SET expires_at = now() WHERE false",
        "DELETE FROM mallverse.customers WHERE false",
    ):
        with pytest.raises(DBAPIError) as error, db.begin_nested():
            db.execute(text(statement))
        assert error.value.orig.sqlstate == "42501"


def test_rate_is_independent_of_account_existence(customer_api):
    client, _, _ = customer_api
    data = credentials()
    for _ in range(5):
        assert client.post(BASE + "login", json=data).status_code == 401
    denied = client.post(BASE + "login", json=data | {"email": data["email"].upper()})
    assert denied.status_code == 429 and denied.headers["retry-after"] == "60"
    assert client.get("/api/v1/health/live").status_code == 200
