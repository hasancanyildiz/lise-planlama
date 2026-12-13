"""Store manual duty count adjustments by duty place."""

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision = "3ac745626f32"
down_revision = "e9276cb8f021"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "duty_count_adjustments",
        sa.Column("place_adjustments", postgresql.JSONB(), server_default="{}", nullable=False),
    )


def downgrade() -> None:
    op.drop_column("duty_count_adjustments", "place_adjustments")
