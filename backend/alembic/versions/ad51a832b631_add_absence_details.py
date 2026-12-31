"""Add absence details to individual vacant lessons."""

from alembic import op
import sqlalchemy as sa

revision = "ad51a832b631"
down_revision = "f4c381d0267a"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("lesson_coverages", sa.Column("absence_reason", sa.String(40)))
    op.add_column("lesson_coverages", sa.Column("absence_note", sa.String(500)))


def downgrade():
    op.drop_column("lesson_coverages", "absence_note")
    op.drop_column("lesson_coverages", "absence_reason")
