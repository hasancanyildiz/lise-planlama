"""add teacher workload and duty settings

Revision ID: 5e9a50b74ab1
Revises: 50ebfd0fc918
Create Date: 2026-11-29 23:23:26.867284

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = '5e9a50b74ab1'
down_revision: Union[str, Sequence[str], None] = '50ebfd0fc918'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Upgrade schema."""
    op.add_column(
        "teachers", sa.Column("max_weekly_lessons", sa.Integer(), nullable=True)
    )
    op.add_column(
        "teachers",
        sa.Column("duty_exempt", sa.Boolean(), server_default=sa.false(), nullable=False),
    )
    op.create_check_constraint(
        "ck_teachers_max_weekly_lessons", "teachers", "max_weekly_lessons >= 0"
    )


def downgrade() -> None:
    """Downgrade schema."""
    op.drop_constraint(
        "ck_teachers_max_weekly_lessons", "teachers", type_="check"
    )
    op.drop_column("teachers", "duty_exempt")
    op.drop_column("teachers", "max_weekly_lessons")
