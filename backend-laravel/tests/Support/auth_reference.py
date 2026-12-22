"""Exercise the reference ASGI app with synthetic inputs on PHPUnit's private pipes.

Run only from CustomerAuthTest. Stub SQLAlchemy sessions before lifespan starts.
No FastAPI database or private environment file is used.
"""
import json
import secrets
import sys
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock, patch
from uuid import UUID

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "backend"))

from fastapi.testclient import TestClient

from app.auth.security import token_digest
from app.config import Settings
from app.main import create_app


def contract(response):
    assert response.headers["cache-control"] == "no-store"
    assert response.headers["x-request-id"]
    body = response.json() if response.content else None
    if body and "request_id" in body:
        assert body.pop("request_id") == response.headers["x-request-id"]
    return [response.status_code, body]


def main():
    if sys.stdin.isatty() or sys.stdout.isatty():
        raise SystemExit(2)
    fixture = json.load(sys.stdin)
    data = fixture["data"]
    settings = Settings.model_validate({
        "APP_ENV": "test", "DB_HOST": "127.0.0.1", "DB_PORT": 55432,
        "DB_NAME": "mallverse_test", "DB_USER": "mallverse_test_app",
        "DB_PASSWORD": secrets.token_urlsafe(),
    })
    engine = MagicMock()
    sessions = MagicMock()
    account = SimpleNamespace(id=UUID(fixture["id"]), email=data["email"], password_hash=fixture["hash"])
    reader = sessions.return_value.__enter__.return_value
    writer = sessions.begin.return_value.__enter__.return_value
    reader.execute.return_value.one_or_none.return_value = account
    writer.scalar.return_value = account.id
    app = create_app(settings)
    headers = {"Origin": "http://localhost:5173", "X-MallVerse-CSRF": "1"}
    with patch("app.main.create_runtime_engine", return_value=engine), TestClient(app, headers=headers) as client:
        app.state.sessions = sessions
        root = "/api/v1/auth/"
        registration = contract(client.post(root + "register", json=data))
        python_hash = writer.execute.call_args.args[0].compile().params["password_hash"]
        wrong = contract(client.post(root + "login", json=data | {"password": secrets.token_urlsafe()}))
        login = client.post(root + "login", json=data)
        cookie = login.headers["set-cookie"].lower().split("; ")[1:]
        assert set(cookie) == {"path=/", "max-age=43200", "httponly", "samesite=lax"}
        python_token = client.cookies[settings.cookie_name]
        digest = writer.execute.call_args.args[0].compile().params["token_digest"]
        assert token_digest(python_token) == digest
        current = contract(client.get(root + "me"))
        logout = client.post(root + "logout")
        assert "Max-Age=0" in logout.headers["set-cookie"]
        assert settings.cookie_name not in client.cookies
        engine.connect.assert_not_called()
        json.dump({
            "contracts": [registration, wrong, contract(login), current, contract(logout)],
            "hash": python_hash,
            "php_digest_matches": secrets.compare_digest(token_digest(fixture["token"]).hex(), fixture["digest"]),
            "python_token": python_token,
            "python_digest": digest.hex(),
        }, sys.stdout)


if __name__ == "__main__":
    main()
