from unittest.mock import MagicMock

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError
from sqlalchemy.exc import OperationalError

from app import config
from app.catalogue.models import Base
from app.config import ConfigurationError, Settings
from app.main import create_app

EXAMPLE_PASSWORD = "fixture%password@localhost"


def settings_values():
    return {
        "APP_ENV": "test", "DB_HOST": "127.0.0.1", "DB_PORT": "55432",
        "DB_NAME": "mallverse_test", "DB_USER": "mallverse_test_app",
        "DB_PASSWORD": EXAMPLE_PASSWORD,
    }


@pytest.mark.parametrize("override", [
    {"DB_NAME": "mallverse_dev"},
    {"DB_USER": "mallverse_test_migrator"},
    {"DB_HOST": "example.invalid"},
    {"DB_PORT": 5432},
    {"DB_PASSWORD": ""},
])
def test_settings_reject_wrong_targets(override):
    with pytest.raises(ValidationError) as error:
        Settings.model_validate(settings_values() | override)
    assert EXAMPLE_PASSWORD not in str(error.value)


def test_private_file_cannot_use_shell_fallback(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "BACKEND", tmp_path)
    monkeypatch.setenv("DB_PASSWORD", EXAMPLE_PASSWORD)
    settings = settings_values()
    settings.pop("DB_PASSWORD")
    (tmp_path / ".env.test").write_text("\n".join(f"{k}={v}" for k, v in settings.items()))
    with pytest.raises(ConfigurationError, match="Invalid database settings"):
        config.load_settings("test")


def test_private_file_environment_must_agree(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "BACKEND", tmp_path)
    settings = settings_values() | {
        "APP_ENV": "development", "DB_NAME": "mallverse_dev", "DB_USER": "mallverse_dev_app",
    }
    (tmp_path / ".env.test").write_text("\n".join(f"{k}={v}" for k, v in settings.items()))
    with pytest.raises(ConfigurationError, match="APP_ENV must match"):
        config.load_settings("test")


def test_url_preserves_secret_and_redacts_display():
    settings = Settings.model_validate(settings_values())
    assert settings.database_url().password == EXAMPLE_PASSWORD
    assert EXAMPLE_PASSWORD not in repr(settings)
    assert EXAMPLE_PASSWORD not in str(settings.database_url())


def test_catalogue_metadata_contains_the_approved_tables():
    assert {table.name for table in Base.metadata.sorted_tables} == {
        "malls", "floors", "stores", "categories", "products", "product_variants",
        "store_listings", "inventory", "product_media",
    }


@pytest.fixture
def client(monkeypatch):
    engine = MagicMock()
    monkeypatch.setattr("app.main.create_runtime_engine", lambda _settings: engine)
    with TestClient(create_app(Settings.model_validate(settings_values()))) as test_client:
        yield test_client, engine
    engine.dispose.assert_called_once()


def test_liveness_docs_and_openapi_do_not_open_database_connections(client):
    test_client, engine = client
    assert test_client.get("/api/v1/health/live").json() == {"status": "live"}
    assert test_client.get("/docs").status_code == 200
    schema = test_client.get("/openapi.json").json()
    assert set(schema["paths"]) == {
        "/api/v1/auth/register",
        "/api/v1/auth/login",
        "/api/v1/auth/logout",
        "/api/v1/auth/me",
        "/api/v1/health/live",
        "/api/v1/health/ready",
        "/api/v1/malls",
        "/api/v1/malls/{mall}/floors",
        "/api/v1/malls/{mall}/stores",
        "/api/v1/malls/{mall}/products",
        "/api/v1/malls/{mall}/stores/{store}/products/{product_code}",
        "/api/v1/malls/{mall}/stores/{store}/products/{product_code}/variants",
    }
    assert "503" in schema["paths"]["/api/v1/health/ready"]["get"]["responses"]
    engine.connect.assert_not_called()


@pytest.mark.parametrize(("ready", "status"), [(True, 200), (False, 503)])
def test_readiness_follows_schema_check(client, monkeypatch, ready, status):
    test_client, _ = client
    monkeypatch.setattr("app.api.v1.health.catalogue_is_ready", lambda *_args: ready)
    response = test_client.get("/api/v1/health/ready")
    assert response.status_code == status
    if ready:
        assert response.json() == {"status": "ready"}
    else:
        assert response.json()["code"] == "service_not_ready"


def test_readiness_failure_redacts_driver_error(client, caplog):
    test_client, engine = client
    engine.connect.side_effect = OperationalError(None, None, Exception(EXAMPLE_PASSWORD))
    response = test_client.get("/api/v1/health/ready", headers={"X-Request-ID": "forged"})
    assert response.status_code == 503
    assert response.headers["Content-Type"] == "application/problem+json"
    assert response.headers["X-Request-ID"] == response.json()["request_id"] != "forged"
    assert EXAMPLE_PASSWORD not in response.text + caplog.text
    assert test_client.get("/api/v1/health/live").status_code == 200


def test_not_found_has_common_problem_format(client):
    test_client, _ = client
    response = test_client.get("/api/v1/missing")
    assert response.status_code == 404
    assert response.json()["code"] == "http_404"
    assert response.json()["request_id"] == response.headers["X-Request-ID"]


def test_unexpected_error_redacts_details(client, caplog):
    test_client, _ = client

    @test_client.app.get("/fixture-failure")
    def fail():
        raise RuntimeError(EXAMPLE_PASSWORD)

    response = test_client.get("/fixture-failure")
    assert response.status_code == 500
    assert response.json()["code"] == "internal_error"
    assert response.json()["request_id"] == response.headers["X-Request-ID"]
    assert EXAMPLE_PASSWORD not in response.text + caplog.text
