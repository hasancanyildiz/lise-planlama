"""Store temporary password expiration, login limits and audit events."""
import sqlalchemy as sa
from alembic import op

revision = "ea72de953fc4"
down_revision = "c8c20ec1334b"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("users", sa.Column("temporary_password_expires_at", sa.DateTime(timezone=True), nullable=True))
    op.create_table(
        "auth_attempts", sa.Column("key", sa.String(64), primary_key=True),
        sa.Column("window_started_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("attempts", sa.Integer(), nullable=False),
    )
    op.create_index("ix_auth_attempts_window_started_at", "auth_attempts", ["window_started_at"])
    op.create_table(
        "auth_audit_events", sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("actor_id", sa.Integer(), nullable=False),
        sa.Column("occurred_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("action", sa.String(40), nullable=False),
        sa.Column("affected_count", sa.Integer(), nullable=False),
    )
    op.create_index("ix_auth_audit_events_occurred_at", "auth_audit_events", ["occurred_at"])


def downgrade() -> None:
    op.drop_table("auth_audit_events")
    op.drop_table("auth_attempts")
    op.drop_column("users", "temporary_password_expires_at")
