"""Persist the teacher assignment totals represented by each saved report."""

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB


revision = "f4c381d0267a"
down_revision = "b86af209e61c"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("daily_coverage_reports", sa.Column(
        "assigned_teacher_counts", JSONB(), nullable=False, server_default=sa.text("'{}'::jsonb"),
    ))
    # Older reports stored teacher names only. Leave ambiguous names uncounted.
    op.execute("""
        WITH unique_teachers AS (
            SELECT full_name, min(id) AS id
            FROM teachers GROUP BY full_name HAVING count(*) = 1
        ), counts AS (
            SELECT report.term_id, report.lesson_date, teacher.id, count(*) AS total
            FROM daily_coverage_reports AS report
            CROSS JOIN LATERAL jsonb_array_elements(report.rows) AS entry(data)
            JOIN unique_teachers AS teacher ON teacher.full_name = entry.data ->> 5
            WHERE entry.data ->> 6 = 'Atandı'
            GROUP BY report.term_id, report.lesson_date, teacher.id
        ), grouped AS (
            SELECT term_id, lesson_date, jsonb_object_agg(id, total) AS totals
            FROM counts GROUP BY term_id, lesson_date
        )
        UPDATE daily_coverage_reports AS report SET assigned_teacher_counts = grouped.totals
        FROM grouped WHERE report.term_id = grouped.term_id AND report.lesson_date = grouped.lesson_date
    """)


def downgrade() -> None:
    op.drop_column("daily_coverage_reports", "assigned_teacher_counts")
