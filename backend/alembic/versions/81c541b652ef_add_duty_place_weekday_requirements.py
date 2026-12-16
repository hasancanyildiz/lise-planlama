"""Configure the required teacher count per duty place and weekday."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "81c541b652ef"
down_revision = "b25f90d6e413"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("duty_places", sa.Column("weekday_requirements", postgresql.JSONB(),
                                          server_default="{}", nullable=False))


def downgrade() -> None:
    op.drop_column("duty_places", "weekday_requirements")
