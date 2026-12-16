"""Distinguish deputy principals from regular duty teachers."""

import sqlalchemy as sa
from alembic import op

revision = "b25f90d6e413"
down_revision = "3ac745626f32"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("teachers", sa.Column("is_deputy_principal", sa.Boolean(), server_default=sa.false(), nullable=False))
    op.add_column("duty_days", sa.Column("deputy_teacher_id", sa.Integer(), nullable=True))
    op.create_foreign_key("fk_duty_days_deputy_teacher", "duty_days", "teachers",
                          ["deputy_teacher_id"], ["id"], ondelete="SET NULL")


def downgrade() -> None:
    op.drop_constraint("fk_duty_days_deputy_teacher", "duty_days", type_="foreignkey")
    op.drop_column("duty_days", "deputy_teacher_id")
    op.drop_column("teachers", "is_deputy_principal")
