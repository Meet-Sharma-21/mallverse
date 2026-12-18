from pathlib import Path
from typing import Literal, Self

from dotenv import dotenv_values
from pydantic import Field, SecretStr, ValidationError, model_validator
from pydantic_settings import BaseSettings, PydanticBaseSettingsSource, SettingsConfigDict
from sqlalchemy import URL

Environment = Literal["development", "test"]
BACKEND = Path(__file__).resolve().parents[1]
SCHEMA = "mallverse"

# Each environment has one allowed database and one role for each purpose.
TARGETS = {
    "development": ("mallverse_dev", ".env"),
    "test": ("mallverse_test", ".env.test"),
}


class ConfigurationError(RuntimeError):
    """A configuration error safe to display without submitted values."""


class Settings(BaseSettings):
    model_config = SettingsConfigDict(extra="forbid", hide_input_in_errors=True, frozen=True)

    environment: Environment = Field(validation_alias="APP_ENV")
    db_host: Literal["127.0.0.1"] = Field(validation_alias="DB_HOST")
    db_port: int = Field(validation_alias="DB_PORT", ge=55432, le=55432)
    db_name: str = Field(validation_alias="DB_NAME")
    db_user: str = Field(validation_alias="DB_USER")
    db_password: SecretStr = Field(validation_alias="DB_PASSWORD", repr=False)

    @classmethod
    def settings_customise_sources(
        cls, settings_cls: type[BaseSettings], init_settings: PydanticBaseSettingsSource,
        env_settings: PydanticBaseSettingsSource, dotenv_settings: PydanticBaseSettingsSource,
        file_secret_settings: PydanticBaseSettingsSource,
    ) -> tuple[PydanticBaseSettingsSource, ...]:
        return (init_settings,)

    @model_validator(mode="after")
    def check_database(self) -> Self:
        name, _ = TARGETS[self.environment]
        if self.db_name != name or self.db_user != f"{name}_app":
            raise ValueError("Database and runtime role must match the environment")
        if not self.db_password.get_secret_value().strip():
            raise ValueError("Database password is required")
        return self

    def database_url(self) -> URL:
        return URL.create(
            "postgresql+psycopg",
            username=self.db_user,
            password=self.db_password.get_secret_value(),
            host=self.db_host,
            port=self.db_port,
            database=self.db_name,
        )


def load_settings(environment: Environment) -> Settings:
    if environment not in TARGETS:
        raise ConfigurationError("Select development or test explicitly.")
    _, filename = TARGETS[environment]
    path = BACKEND / filename
    if not path.is_file():
        raise ConfigurationError(f"Missing backend/{filename}.")
    try:
        # Validate exactly this file. Ambient shell or Conda variables cannot
        # supply fields omitted from it or swap the application into another DB.
        settings = Settings.model_validate(dotenv_values(path, interpolate=False))
    except (ValidationError, OSError, UnicodeError):
        raise ConfigurationError(f"Invalid database settings in backend/{filename}.") from None
    if settings.environment != environment:
        raise ConfigurationError(f"APP_ENV must match backend/{filename}.")
    return settings
