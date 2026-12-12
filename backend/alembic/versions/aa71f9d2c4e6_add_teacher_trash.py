"""Store teachers in the trash without removing their accounts."""

import sqlalchemy as sa
from alembic import op

revision = "aa71f9d2c4e6"
down_revision = "4d73a5b2617c"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("teachers", sa.Column("deleted_at", sa.DateTime(timezone=True)))


def downgrade() -> None:
    if op.get_bind().scalar(sa.text("SELECT EXISTS (SELECT 1 FROM teachers WHERE deleted_at IS NOT NULL)")):
        raise RuntimeError("Restore the teacher trash before downgrading.")
    op.drop_column("teachers", "deleted_at")
