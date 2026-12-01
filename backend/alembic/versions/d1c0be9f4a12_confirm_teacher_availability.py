"""confirm timetable availability per teacher and term

Revision ID: d1c0be9f4a12
Revises: bbf69a0c2b74
Create Date: 2026-12-01
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "d1c0be9f4a12"
down_revision: Union[str, Sequence[str], None] = "bbf69a0c2b74"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "teacher_availability_confirmations",
        sa.Column("teacher_id", sa.Integer(), nullable=False),
        sa.Column("term_id", sa.Integer(), nullable=False),
        sa.Column("fingerprint", sa.String(length=64), nullable=False),
        sa.ForeignKeyConstraint(["teacher_id"], ["teachers.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["term_id"], ["school_terms.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("teacher_id", "term_id"),
    )


def downgrade() -> None:
    op.drop_table("teacher_availability_confirmations")
