from collections.abc import Iterator

from fastapi import Request
from sqlalchemy import Connection, Engine, create_engine, text
from sqlalchemy.orm import Session, sessionmaker

from app.catalogue.models import Base
from app.config import SCHEMA, Settings

CATALOGUE_TABLES = tuple(table.name for table in Base.metadata.sorted_tables)


def create_runtime_engine(settings: Settings) -> Engine:
    return create_engine(
        settings.database_url(), hide_parameters=True, pool_size=2, max_overflow=1,
        pool_timeout=3, pool_pre_ping=True,
        connect_args={"connect_timeout": 3, "options": "-c statement_timeout=3000"},
    )


def create_session_factory(engine: Engine) -> sessionmaker[Session]:
    return sessionmaker(bind=engine, autoflush=False)


def get_db_session(request: Request) -> Iterator[Session]:
    """Yield a read-only database session and always roll back on exit."""
    with request.app.state.sessions() as session:
        try:
            yield session
        finally:
            session.rollback()


def catalogue_is_ready(connection: Connection, settings: Settings) -> bool:
    # The runtime role can inspect relation metadata and its own permissions
    # without SELECT access to Alembic's version table.
    row = connection.execute(text("""
        SELECT current_database(), current_user,
               to_regclass(:version_table) IS NOT NULL,
               (SELECT count(*) FROM pg_catalog.pg_class AS relation
                JOIN pg_catalog.pg_namespace AS namespace ON namespace.oid = relation.relnamespace
                WHERE namespace.nspname = :schema AND relation.relkind = 'r'
                  AND relation.relname = ANY(:tables)
                  AND has_table_privilege(relation.oid, 'SELECT'))
    """), {
        "schema": SCHEMA, "tables": list(CATALOGUE_TABLES), "version_table": f"{SCHEMA}.alembic_version",
    }).one()
    return tuple(row) == (settings.db_name, settings.db_user, True, len(CATALOGUE_TABLES))
