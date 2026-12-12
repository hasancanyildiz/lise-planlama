"""Store manual duty count adjustments per teacher and term."""

import sqlalchemy as sa
from alembic import op

revision = "e9276cb8f021"
down_revision = "cc1c9663314b"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "duty_count_adjustments",
        sa.Column("term_id", sa.Integer(), sa.ForeignKey("school_terms.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("teacher_id", sa.Integer(), sa.ForeignKey("teachers.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("adjustment", sa.Integer(), nullable=False),
    )


def downgrade() -> None:
    op.drop_table("duty_count_adjustments")
