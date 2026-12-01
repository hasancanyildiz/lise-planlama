from fastapi import HTTPException
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from models import Section, SectionLesson, Teacher


def term_loads():
    assignments = select(
        SectionLesson.teacher_id.label("teacher_id"), SectionLesson.section_id, SectionLesson.weekly_hours,
    ).where(SectionLesson.teacher_id.is_not(None)).union_all(
        select(SectionLesson.co_teacher_id, SectionLesson.section_id, SectionLesson.weekly_hours)
        .where(SectionLesson.co_teacher_id.is_not(None)),
        select(SectionLesson.third_teacher_id, SectionLesson.section_id, SectionLesson.weekly_hours)
        .where(SectionLesson.third_teacher_id.is_not(None)),
    ).subquery()
    return (
        select(
            assignments.c.teacher_id,
            Section.term_id,
            func.sum(assignments.c.weekly_hours).label("weekly_hours"),
        )
        .join(Section, Section.id == assignments.c.section_id)
        .where(Section.deleted_at.is_(None))
        .group_by(assignments.c.teacher_id, Section.term_id)
    )


def check_assignment_hours(
    db: Session, teacher: Teacher, term_id: int, lesson_id: int | None, weekly_hours: int
) -> None:
    limit = teacher.max_weekly_lessons
    if limit is None:
        raise HTTPException(status_code=422, detail="Önce öğretmenin haftalık ders sınırını belirleyin.")

    query = (
        select(func.coalesce(func.sum(SectionLesson.weekly_hours), 0))
        .join(Section, Section.id == SectionLesson.section_id)
        .where(
            Section.term_id == term_id,
            Section.deleted_at.is_(None),
            or_(SectionLesson.teacher_id == teacher.id, SectionLesson.co_teacher_id == teacher.id,
                SectionLesson.third_teacher_id == teacher.id),
        )
    )
    if lesson_id is not None:
        query = query.where(SectionLesson.id != lesson_id)
    other_hours = db.scalar(query)
    total = (other_hours or 0) + weekly_hours
    if total > limit:
        raise HTTPException(
            status_code=422,
            detail=f"Bu işlem haftalık ders yükünü {total} saate çıkarır. Öğretmenin sınırı {limit} saat.",
        )


def check_teacher_limit(db: Session, teacher_id: int, limit: int | None) -> None:
    loads = term_loads().subquery()
    highest = db.scalar(select(func.max(loads.c.weekly_hours)).where(loads.c.teacher_id == teacher_id)) or 0
    if highest and (limit is None or limit < highest):
        raise HTTPException(
            status_code=422,
            detail=f"Mevcut atamalar nedeniyle haftalık sınır en az {highest} saat olmalı.",
        )
