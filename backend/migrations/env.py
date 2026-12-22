from alembic import context
from alembic.util import CommandError

from app.auth.models import AuthBase
from app.catalogue.models import Base
from app.config import SCHEMA, ConfigurationError
from app.migration_access import migration_connection, migration_identity

environment = context.get_x_argument(as_dictionary=True).get("target")


def configure(**options):
    context.configure(
        target_metadata=[Base.metadata, AuthBase.metadata], version_table_schema=SCHEMA,
        include_schemas=True, include_name=lambda name, kind, _parents: kind != "schema" or name == SCHEMA,
        **options,
    )
    with context.begin_transaction():
        context.run_migrations()


try:
    _, _, app_role = migration_identity(environment)
    context.config.attributes["catalogue_app_role"] = app_role
    if context.is_offline_mode():
        configure(dialect_name="postgresql", literal_binds=True)
    else:
        with migration_connection(environment) as connection:
            configure(connection=connection)
except ConfigurationError as exc:
    raise CommandError(str(exc)) from None
