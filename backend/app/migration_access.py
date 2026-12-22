import sys
from contextlib import contextmanager
from getpass import getpass

from sqlalchemy import URL, create_engine, text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.pool import NullPool

from app.config import SCHEMA, TARGETS, ConfigurationError, Environment


def migration_identity(environment: Environment) -> tuple[str, str, str]:
    if environment not in TARGETS:
        raise ConfigurationError("Use the explicit Alembic target development, test or production.")
    database, _ = TARGETS[environment]
    return database, f"{database}_migrator", f"{database}_app"


@contextmanager
def migration_connection(environment: Environment):
    database, role, _ = migration_identity(environment)
    if not sys.stdin.isatty() or not sys.stderr.isatty():
        raise ConfigurationError("Use an interactive Terminal for the hidden migration password prompt.")
    password = getpass(f"Password for {role}: ")
    if not password:
        raise ConfigurationError("A migration password is required.")
    engine = create_engine(
        URL.create("postgresql+psycopg", username=role, password=password,
                   host="127.0.0.1", port=55432, database=database),
        poolclass=NullPool, hide_parameters=True,
        # Keep Alembic reflection of explicitly qualified application tables
        # independent of the migration role's configured default schema.
        connect_args={"connect_timeout": 3, "options": "-c search_path=pg_catalog"},
    )
    try:
        try:
            connection = engine.connect()
        except SQLAlchemyError:
            raise ConfigurationError("Migration database authentication or connectivity failed.") from None
        with connection:
            row = connection.execute(text("""
                SELECT current_database(), current_user, session_user, r.rolsuper,
                       r.rolcreatedb, r.rolcreaterole, r.rolbypassrls, r.rolreplication,
                       ns.nspowner = r.oid
                FROM pg_roles r JOIN pg_namespace ns ON ns.nspname = :schema
                WHERE r.rolname = current_user
            """), {"schema": SCHEMA}).one_or_none()
            connection.rollback()
            if row is None or tuple(row) != (database, role, role, False, False, False, False, False, True):
                raise ConfigurationError("Migration database, role or schema ownership does not match the target.")
            yield connection
    finally:
        engine.dispose()
