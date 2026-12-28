from datetime import UTC, date, datetime

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import func, select

from accounts import CurrentUser, Database, require_management, require_app_header
from models import LessonCoverage, SchoolTerm, Teacher, TimetableDraft, TimetablePublication
from school_calendar import SlotRead, get_term
from timetable_edits import StaleTimetable, current_schedule_placements, validate_timetable_placements
from timetable_preflight import load_timetable_inputs
from timetable_solver import TimetableConflict, TimetableSchedule, summarize


router = APIRouter(prefix="/api")
admin_access = [Depends(require_management)]


class PublishTimetable(BaseModel):
    revision: int = Field(ge=1)


class PublicationInfo(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    version: int
    draft_revision: int
    published_at: datetime


class PersonalLesson(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    slot_id: int
    lesson_name: str
    section_name: str


class PersonalTimetable(BaseModel):
    term_id: int
    term_name: str
    start_date: date
    end_date: date
    version: int
    slots: list[SlotRead]
    placements: list[PersonalLesson]


def latest_publication(db: Database, term_id: int) -> TimetablePublication | None:
    return db.scalar(
        select(TimetablePublication).where(TimetablePublication.term_id == term_id)
        .order_by(TimetablePublication.version.desc()).limit(1)
    )


@router.get("/terms/{term_id}/timetable/publication", dependencies=admin_access)
def read_timetable_publication(term_id: int, db: Database, response: Response) -> PublicationInfo | None:
    response.headers["Cache-Control"] = "no-store"
    get_term(db, term_id)
    latest = latest_publication(db, term_id)
    return PublicationInfo.model_validate(latest) if latest else None


@router.delete(
    "/terms/{term_id}/timetable/publications/{version}", status_code=204,
    dependencies=admin_access + [Depends(require_app_header)],
)
def delete_timetable_publication(term_id: int, version: int, db: Database) -> None:
    get_term(db, term_id, lock=True)
    latest = latest_publication(db, term_id)
    publication = db.get(TimetablePublication, (term_id, version))
    if publication is None:
        raise HTTPException(404, "Bu ders programı sürümü bulunamadı.")
    if latest and publication.version == latest.version:
        raise HTTPException(409, "Şu anda yayında olan sürüm silinemez.")
    if db.scalar(select(LessonCoverage.id).where(
        LessonCoverage.term_id == term_id, LessonCoverage.timetable_version == version,
    ).limit(1)) is not None:
        raise HTTPException(409, "Bu sürüme bağlı boş ders kayıtları var. Sürüm silinemez.")
    db.delete(publication)
    db.commit()


@router.post(
    "/terms/{term_id}/timetable/publication",
    dependencies=admin_access + [Depends(require_app_header)],
)
def publish_timetable(term_id: int, data: PublishTimetable, db: Database) -> PublicationInfo:
    term = get_term(db, term_id, lock=True)
    draft = db.get(TimetableDraft, term_id)
    if draft is None:
        raise HTTPException(404, "Önce bir ders taslağı oluşturun.")
    if draft.revision != data.revision:
        raise HTTPException(409, "Taslak değişmiş. Sayfayı yenileyip güncel programı kontrol edin.")
    latest = latest_publication(db, term_id)
    if latest and latest.draft_revision == data.revision:
        return PublicationInfo.model_validate(latest)

    schedule = TimetableSchedule.model_validate(draft.schedule)
    inputs = load_timetable_inputs(db, term_id, lock_sources=True)
    try:
        selected = current_schedule_placements(inputs, schedule)
        validate_timetable_placements(inputs, selected)
    except StaleTimetable as error:
        raise HTTPException(409, str(error)) from error
    except TimetableConflict as error:
        raise HTTPException(422, str(error)) from error

    # The draft stores labels for display. Resolve names again after validating
    # the placements so renamed teachers, lessons and sections publish correctly.
    current = summarize(inputs, selected)
    schedule.slots = current.slots
    schedule.placements = current.placements
    schedule.unmet_preferences = current.unmet_preferences
    published = TimetablePublication(
        term_id=term.id, version=latest.version + 1 if latest else 1,
        draft_revision=draft.revision, term_name=term.name, published_at=datetime.now(UTC),
        schedule=schedule.model_dump(mode="json"),
    )
    db.add(published)
    result = PublicationInfo.model_validate(published)
    db.commit()
    return result


@router.get("/me/timetables")
def personal_timetables(user: CurrentUser, db: Database, response: Response) -> list[PersonalTimetable]:
    response.headers["Cache-Control"] = "no-store"
    if user.role != "teacher":
        raise HTTPException(403, "Bu görünüm öğretmen hesaplarına açıktır.")
    teacher_id = db.scalar(select(Teacher.id).where(Teacher.user_id == user.id))
    if teacher_id is None:
        return []
    latest = (
        select(
            TimetablePublication.term_id,
            func.max(TimetablePublication.version).label("version"),
        ).group_by(TimetablePublication.term_id).subquery()
    )
    query = (
        select(TimetablePublication, SchoolTerm.start_date, SchoolTerm.end_date)
        .join(SchoolTerm, SchoolTerm.id == TimetablePublication.term_id)
        .join(latest, (TimetablePublication.term_id == latest.c.term_id)
              & (TimetablePublication.version == latest.c.version))
        .order_by(TimetablePublication.published_at.desc(), TimetablePublication.term_id)
    )
    result = []
    for published, start_date, end_date in db.execute(query):
        schedule = TimetableSchedule.model_validate(published.schedule)
        own = [
            PersonalLesson.model_validate(item)
            for item in schedule.placements if teacher_id in item.teacher_ids
        ]
        if own:
            result.append(PersonalTimetable(
                term_id=published.term_id, term_name=published.term_name, version=published.version,
                start_date=start_date, end_date=end_date,
                slots=schedule.slots, placements=own,
            ))
    return result
