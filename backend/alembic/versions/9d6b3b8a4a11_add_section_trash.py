"""Add section trash.

Revision ID: 9d6b3b8a4a11
Revises: c54dc74cb8ed
"""

import sqlalchemy as sa
from alembic import op

revision = "9d6b3b8a4a11"
down_revision = "c54dc74cb8ed"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("sections", sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True))


def downgrade() -> None:
    op.drop_column("sections", "deleted_at")
