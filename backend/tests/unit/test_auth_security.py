import secrets
from contextlib import contextmanager
from types import SimpleNamespace
from unittest.mock import MagicMock
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from app.auth.security import AuthGuard, Credentials
from app.config import Settings
from app.errors import ProblemError
from app.main import create_app

ROOT = "/api/v1/auth/"
LOCAL = "http://127.0.0.1:5173"
ORIGIN = "https://shop.example.com"
HEADERS = {"Origin": LOCAL, "X-MallVerse-CSRF": "1"}


def config(env="test", **overrides):
    name = "mallverse_prod" if env == "production" else "mallverse_test"
    return Settings.model_validate({
        "APP_ENV": env, "DB_HOST": "127.0.0.1", "DB_PORT": 55432,
        "DB_NAME": name, "DB_USER": name + "_app", "DB_PASSWORD": secrets.token_urlsafe(),
    } | overrides)


@pytest.fixture
def browser(monkeypatch):
    engine = MagicMock()
    monkeypatch.setattr("app.main.create_runtime_engine", lambda _: engine)
    with TestClient(create_app(config())) as client:
        yield client
    engine.connect.assert_not_called()


def test_reject_untrusted_origins_and_simple_requests_before_credentials(browser):
    for path in ("register", "login", "logout"):
        for headers in (
            {}, {"Origin": LOCAL}, {"X-MallVerse-CSRF": "1"},
            HEADERS | {"Origin": "null"}, HEADERS | {"Origin": LOCAL + ".invalid"},
            HEADERS | {"X-MallVerse-CSRF": "false"},
        ):
            response = browser.post(ROOT + path, json={}, headers=headers)
            assert response.status_code == 403 and response.headers["cache-control"] == "no-store"
    assert browser.post(ROOT + "register", content="{}", headers=HEADERS).status_code == 415
    assert browser.post(ROOT + "login", json={"value": "x" * 8200}, headers=HEADERS).status_code == 413
    assert browser.get(ROOT + "me", headers={"Cookie": "mallverse_session=invalid"}).status_code == 401
    assert browser.get(ROOT + "me", headers={"Origin": "https://other.example.com"}).status_code == 403


def test_exact_credentialed_preflight(browser):
    headers = {
        "Origin": LOCAL, "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "content-type,x-mallverse-csrf",
    }
    preflight = browser.options(ROOT + "register", headers=headers)
    assert preflight.status_code == 200
    assert preflight.headers["access-control-allow-origin"] == LOCAL
    assert preflight.headers["access-control-allow-credentials"] == "true"
    for override in ({"Origin": "https://unknown.example.com"},
                     {"Access-Control-Request-Method": "DELETE"},
                     {"Access-Control-Request-Headers": "x-not-allowed"}):
        denied = browser.options(ROOT + "login", headers=headers | override)
        assert denied.status_code == 400
        if "Origin" in override:
            assert "access-control-allow-origin" not in denied.headers


def test_validation_and_logs_do_not_echo_credentials(browser, caplog):
    data = {"email": "sample@example.com", "password": secrets.token_urlsafe()}
    for override in ({"email": "malformed"}, {"password": 12}, {"password": "p" * 129},
                     {"password": "password123456789"}, {"password": "abcd" * 5}, {"password": " " * 20}, {"disabled": False}):
        response = browser.post(ROOT + "register", json=data | override, headers=HEADERS)
        assert response.status_code == 422
        assert data["password"] not in response.text + caplog.text
        assert data["email"] not in response.text + caplog.text
    assert "sample" not in repr(Credentials(**data))


def test_idna_case_and_passphrase_normalization():
    data = Credentials(email="  Example@bücher.de ", password="Cafe\u0301 with plenty of space7! ")
    assert data.email == "example@xn--bcher-kva.de"
    assert data.password.get_secret_value() == "Café with plenty of space7! "
    data.check_strength()


@pytest.mark.parametrize("password", ["Breeze7!", "Étoile٣_", "Aa2" + "🌙" * 125])
def test_registration_accepts_boundaries_and_unicode(password):
    Credentials(email="sample@example.com", password=password).check_strength()


@pytest.mark.parametrize("password", [
    "Breez7!", "breeze7!", "BREEZE7!", "Breezes!", "Breeze 7", "Breeze7", "Breeze7\u0301",
    "Password1!", "Aa1!Aa1!", "Sample99!", "MallVerse123!", "E\u0301toil3!",
])
def test_registration_rejects_missing_requirements_and_weak_patterns(password):
    with pytest.raises(ProblemError) as error:
        Credentials(email="sample@example.com", password=password).check_strength()
    assert error.value.code == "weak_password"


def test_registration_rejects_over_limit():
    with pytest.raises(ValidationError):
        Credentials(email="sample@example.com", password="Aa2" + "🌙" * 126)


def test_production_requires_deliberate_https_origins():
    for origin in ("*", LOCAL, "https://localhost", "http://shop.example.com", ORIGIN + "/",
                   ORIGIN + "?x", "https://*.example.com", "https://user@shop.example.com"):
        with pytest.raises(ValidationError):
            config("production", AUTH_ORIGINS=origin)
    with pytest.raises(ValidationError):
        config("production")
    with pytest.raises(ValidationError):
        config(AUTH_ORIGINS=ORIGIN)
    with pytest.raises(ValidationError):
        config(SESSION_SECONDS=0)


def test_production_cookie_and_disabled_identity(monkeypatch):
    settings = config("production", AUTH_ORIGINS=ORIGIN)
    monkeypatch.setattr("app.main.create_runtime_engine", lambda _: MagicMock())
    with TestClient(create_app(settings), base_url=ORIGIN, root_path="/store") as client:
        guard = client.app.state.auth
        data = {"email": "sample@example.com", "password": secrets.token_urlsafe()}
        account = SimpleNamespace(id=uuid4(), password_hash=guard.hasher.hash(data["password"]))
        session = MagicMock()
        session.execute.return_value.one_or_none.return_value = account

        @contextmanager
        def sessions():
            yield session

        sessions.begin = sessions
        client.app.state.sessions = sessions
        headers = HEADERS | {"Origin": ORIGIN}
        assert client.post(ROOT + "login", json=data).status_code == 403
        plain = client.post("http://shop.example.com" + ROOT + "login", json=data, headers=headers)
        assert plain.status_code == 403 and plain.json()["code"] == "https_required"
        session.scalar.return_value = None
        assert client.post(ROOT + "login", json=data, headers=headers).status_code == 401
        session.scalar.return_value = account.id
        response = client.post(ROOT + "login", json=data, headers=headers)
        assert response.status_code == 200
        cookie = response.headers["set-cookie"]
        assert cookie.startswith("__Host-mallverse_session=")
        assert {"Secure", "HttpOnly", "Path=/", "SameSite=lax"} <= set(cookie.split("; "))
        assert "Domain=" not in cookie
        logout = client.post(ROOT + "logout", headers=headers)
        assert "Secure" in logout.headers["set-cookie"]


def test_rate_state_is_bounded_and_expires(monkeypatch):
    guard = AuthGuard()
    monkeypatch.setattr("app.auth.security.time.monotonic", lambda: 1.0)
    for i in range(4096):
        guard.limit("login", str(i), 5)
    with pytest.raises(ProblemError) as limited:
        guard.limit("login", "another", 5)
    assert limited.value.status == 429 and len(guard.buckets) == 4096
    monkeypatch.setattr("app.auth.security.time.monotonic", lambda: 61.0)
    guard.limit("login", "another", 5)
    assert len(guard.buckets) == 1
    with guard.hashing(), guard.hashing(), pytest.raises(ProblemError):
        with guard.hashing():
            pytest.fail("Concurrent hash cap was not applied")


def test_source_limit_ignores_untrusted_forwarded_headers(browser):
    for i in range(30):
        response = browser.post(ROOT + "login", json={}, headers=HEADERS | {"X-Forwarded-For": str(i)})
        assert response.status_code == 422
    assert browser.post(ROOT + "login", json={}, headers=HEADERS).status_code == 429
