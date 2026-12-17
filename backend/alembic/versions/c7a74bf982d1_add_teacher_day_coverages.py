"""Support daily teacher absences and independent coverages for shared lessons."""

from alembic import op
import sqlalchemy as sa


revision = "c7a74bf982d1"
down_revision = "6f51e0d633f7"
branch_labels = None
depends_on = None

TABLE = "lesson_coverages"
OLD_INDEX = "uq_lesson_coverages_section_period"
NEW_INDEX = "uq_lesson_coverages_section_period_teacher"
SLOT_COLUMNS = ["term_id", "lesson_date", "section_id", "period_number"]


def upgrade() -> None:
    op.add_column(TABLE, sa.Column("whole_day_absence", sa.Boolean(), server_default=sa.false(), nullable=False))
    op.create_index(NEW_INDEX, TABLE, [*SLOT_COLUMNS, "original_teacher_id"], unique=True,
                    postgresql_where=sa.text("deleted_at IS NULL"))
    op.drop_index(OLD_INDEX, table_name=TABLE)


def downgrade() -> None:
    op.create_index(OLD_INDEX, TABLE, SLOT_COLUMNS, unique=True, postgresql_where=sa.text("deleted_at IS NULL"))
    op.drop_index(NEW_INDEX, table_name=TABLE)
    op.drop_column(TABLE, "whole_day_absence")
