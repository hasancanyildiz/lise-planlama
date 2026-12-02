"""Keep deleted vacant lesson records available for restoration."""
import sqlalchemy as sa
from alembic import op

revision = "c8c20ec1334b"
down_revision = "ae130eb82b2d"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("lesson_coverages", sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True))
    op.drop_constraint("uq_lesson_coverages_section_period", "lesson_coverages", type_="unique")
    op.create_index("uq_lesson_coverages_section_period", "lesson_coverages",
                    ["term_id", "lesson_date", "section_id", "period_number"], unique=True,
                    postgresql_where=sa.text("deleted_at IS NULL"))


def downgrade() -> None:
    op.drop_index("uq_lesson_coverages_section_period", table_name="lesson_coverages")
    op.create_unique_constraint("uq_lesson_coverages_section_period", "lesson_coverages",
                                ["term_id", "lesson_date", "section_id", "period_number"])
    op.drop_column("lesson_coverages", "deleted_at")
