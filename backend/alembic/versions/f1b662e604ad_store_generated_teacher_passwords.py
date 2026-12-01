"""Store encrypted generated teacher passwords."""
import sqlalchemy as sa
from alembic import op

revision = "f1b662e604ad"
down_revision = "d1c0be9f4a12"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("teachers", sa.Column("generated_password_token", sa.String(255), nullable=True))


def downgrade() -> None:
    op.drop_column("teachers", "generated_password_token")
