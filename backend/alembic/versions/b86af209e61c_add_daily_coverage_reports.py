"""Store the saved coverage report for each day in a term."""

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB


revision = "b86af209e61c"
down_revision = "c7a74bf982d1"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "daily_coverage_reports",
        sa.Column("term_id", sa.Integer(), sa.ForeignKey("school_terms.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("lesson_date", sa.Date(), primary_key=True),
        sa.Column("name", sa.String(100), nullable=False),
        sa.Column("saved_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("rows", JSONB(), nullable=False),
    )


def downgrade() -> None:
    op.drop_table("daily_coverage_reports")
