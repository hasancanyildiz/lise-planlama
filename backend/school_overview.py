from datetime import date, datetime
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, Response
from pydantic import BaseModel
from sqlalchemy import case, func, select

from accounts import Database, require_management
from models import DutyPublication, LessonCoverage, SchoolTerm, Teacher, TimetablePublication
from timetable_preflight import load_timetable_inputs


router = APIRouter(prefix="/api", dependencies=[Depends(require_management)])


class OverviewTerm(BaseModel):
    id: int
    name: str
    start_date: date
    end_date: date
    slot_count: int
    section_count: int
    sections_without_lessons: int
    unassigned_lessons: int
    timetable_version: int | None
    duty_published: bool


class SchoolOverview(BaseModel):
    term: OverviewTerm | None = None
    teacher_count: int
    today: date
    pending_coverage: int = 0


@router.get("/school-overview")
def school_overview(db: Database, response: Response) -> SchoolOverview:
    response.headers["Cache-Control"] = "no-store"
    today = datetime.now(ZoneInfo("Europe/Istanbul")).date()
    teacher_count = db.scalar(select(func.count(Teacher.id)).where(Teacher.deleted_at.is_(None))) or 0
    active_term = (SchoolTerm.start_date <= today) & (SchoolTerm.end_date >= today)
    term = db.scalar(select(SchoolTerm).order_by(
        case((active_term, 0), else_=1), SchoolTerm.start_date.desc(), SchoolTerm.id.desc(),
    ).limit(1))
    if term is None:
        return SchoolOverview(teacher_count=teacher_count, today=today)

    inputs = load_timetable_inputs(db, term.id)
    sections_with_lessons = {lesson.section_id for lesson in inputs.lessons}
    unassigned = sum(
        not lesson.teacher_ids or any(teacher_id not in inputs.teachers for teacher_id in lesson.teacher_ids)
        for lesson in inputs.lessons
    )
    timetable_version = db.scalar(select(func.max(TimetablePublication.version)).where(
        TimetablePublication.term_id == term.id,
    ))
    duty_published = db.scalar(select(DutyPublication.version).where(DutyPublication.term_id == term.id).limit(1))
    pending_coverage = db.scalar(select(func.count(LessonCoverage.id)).where(
        LessonCoverage.term_id == term.id, LessonCoverage.lesson_date == today,
        LessonCoverage.status == "pending", LessonCoverage.deleted_at.is_(None),
    )) or 0
    return SchoolOverview(teacher_count=teacher_count, today=today, pending_coverage=pending_coverage,
                          term=OverviewTerm(
                              id=term.id, name=term.name, start_date=term.start_date, end_date=term.end_date,
                              slot_count=len(inputs.slots), section_count=len(inputs.sections),
                              sections_without_lessons=len(inputs.sections) - len(sections_with_lessons),
                              unassigned_lessons=unassigned, timetable_version=timetable_version,
                              duty_published=duty_published is not None,
                          ))
