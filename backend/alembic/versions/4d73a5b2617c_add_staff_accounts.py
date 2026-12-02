"""Add staff accounts and revocation."""

import sqlalchemy as sa
from alembic import op


revision = "4d73a5b2617c"
down_revision = "ea72de953fc4"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("users", sa.Column("display_name", sa.String(120)))
    op.add_column("users", sa.Column("disabled_at", sa.DateTime(timezone=True)))
    op.drop_constraint("ck_users_role", "users", type_="check")
    op.create_check_constraint("ck_users_role", "users", "role IN ('admin', 'teacher', 'staff')")


def downgrade() -> None:
    connection = op.get_bind()
    if connection.scalar(sa.text("SELECT EXISTS (SELECT 1 FROM users WHERE role = 'staff')")):
        raise RuntimeError("Staff accounts must be removed before downgrading.")
    op.drop_constraint("ck_users_role", "users", type_="check")
    op.create_check_constraint("ck_users_role", "users", "role IN ('admin', 'teacher')")
    op.drop_column("users", "disabled_at")
    op.drop_column("users", "display_name")
