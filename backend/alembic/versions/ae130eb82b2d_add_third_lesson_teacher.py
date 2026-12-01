"""Support a third teacher in shared lessons."""
import sqlalchemy as sa
from alembic import op

revision = "ae130eb82b2d"
down_revision = "f1b662e604ad"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("section_lessons", sa.Column("third_teacher_id", sa.Integer(), nullable=True))
    op.create_foreign_key("fk_section_lessons_third_teacher_id", "section_lessons", "teachers",
                          ["third_teacher_id"], ["id"], ondelete="SET NULL")
    op.create_index("ix_section_lessons_third_teacher_id", "section_lessons", ["third_teacher_id"])
    op.create_check_constraint("ck_section_lessons_distinct_third_teacher", "section_lessons",
                               "third_teacher_id <> teacher_id AND third_teacher_id <> co_teacher_id")


def downgrade() -> None:
    op.drop_constraint("ck_section_lessons_distinct_third_teacher", "section_lessons", type_="check")
    op.drop_index("ix_section_lessons_third_teacher_id", table_name="section_lessons")
    op.drop_constraint("fk_section_lessons_third_teacher_id", "section_lessons", type_="foreignkey")
    op.drop_column("section_lessons", "third_teacher_id")
