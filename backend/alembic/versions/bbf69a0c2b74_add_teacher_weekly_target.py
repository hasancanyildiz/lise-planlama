"""Add the teacher's weekly lesson target."""

import sqlalchemy as sa
from alembic import op

revision = "bbf69a0c2b74"
down_revision = "ab86db103c50"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("teachers", sa.Column("target_weekly_lessons", sa.Integer(), nullable=True))
    op.create_check_constraint("ck_teachers_target_weekly_lessons", "teachers", "target_weekly_lessons >= 0")


def downgrade() -> None:
    op.drop_constraint("ck_teachers_target_weekly_lessons", "teachers", type_="check")
    op.drop_column("teachers", "target_weekly_lessons")
