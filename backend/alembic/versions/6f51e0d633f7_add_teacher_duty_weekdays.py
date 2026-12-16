"""Allow term-specific weekday restrictions for teacher duty."""

import sqlalchemy as sa
from alembic import op

revision = "6f51e0d633f7"
down_revision = "81c541b652ef"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "teacher_duty_weekdays",
        sa.Column("term_id", sa.Integer(), sa.ForeignKey("school_terms.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("teacher_id", sa.Integer(), sa.ForeignKey("teachers.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("weekday", sa.Integer(), primary_key=True),
        sa.CheckConstraint("weekday BETWEEN 1 AND 7", name="ck_teacher_duty_weekdays_weekday"),
    )
    op.create_index("ix_teacher_duty_weekdays_teacher_id", "teacher_duty_weekdays", ["teacher_id"])


def downgrade() -> None:
    op.drop_index("ix_teacher_duty_weekdays_teacher_id", table_name="teacher_duty_weekdays")
    op.drop_table("teacher_duty_weekdays")
