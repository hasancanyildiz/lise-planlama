"""Keep timetable draft revisions monotonic after draft deletion."""

import sqlalchemy as sa
from alembic import op

revision = "cc1c9663314b"
down_revision = "aa71f9d2c4e6"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("school_terms", sa.Column("timetable_draft_revision_floor", sa.Integer(),
                                            nullable=False, server_default="0"))


def downgrade() -> None:
    op.drop_column("school_terms", "timetable_draft_revision_floor")
