"""Allow a second teacher on a section lesson."""

import sqlalchemy as sa
from alembic import op

revision = "ab86db103c50"
down_revision = "9d6b3b8a4a11"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("section_lessons", sa.Column("co_teacher_id", sa.Integer(), nullable=True))
    op.create_foreign_key(
        "fk_section_lessons_co_teacher_id", "section_lessons", "teachers",
        ["co_teacher_id"], ["id"], ondelete="SET NULL",
    )
    op.create_index("ix_section_lessons_co_teacher_id", "section_lessons", ["co_teacher_id"])
    op.create_check_constraint(
        "ck_section_lessons_distinct_teachers", "section_lessons", "teacher_id <> co_teacher_id",
    )


def downgrade() -> None:
    op.drop_constraint("ck_section_lessons_distinct_teachers", "section_lessons", type_="check")
    op.drop_index("ix_section_lessons_co_teacher_id", table_name="section_lessons")
    op.drop_constraint("fk_section_lessons_co_teacher_id", "section_lessons", type_="foreignkey")
    op.drop_column("section_lessons", "co_teacher_id")
