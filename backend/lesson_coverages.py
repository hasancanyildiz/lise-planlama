from collections import Counter
from datetime import UTC, date, datetime, time
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Response
from fastapi.responses import RedirectResponse
from pydantic import BaseModel, ConfigDict, Field, field_serializer, field_validator
from sqlalchemy import delete, func, select
from sqlalchemy.exc import IntegrityError

from accounts import Database, require_management, require_app_header
from coverage_whatsapp import coverage_whatsapp_url, whatsapp_number
from duty_publications import latest_duty_publication
from duty_solver import DutySchedule
from models import (
    DailyCoverageReport, LessonCoverage, LessonSlot, SchoolTerm, Teacher,
    TeacherDayPreference, TeacherSlotPreference, TimetablePublication,
)
from school_calendar import get_term
from timetable_publications import latest_publication
from timetable_solver import TimetableSchedule


router = APIRouter(prefix="/api/terms", dependencies=[Depends(require_management)])
Identifier = Annotated[int, Field(ge=1, le=2_147_483_647)]
CoverageStatus = Literal["pending", "assigned", "cancelled"]


class PublishedLesson(BaseModel):
    section_id: int
    section_name: str
    lesson_id: int
    lesson_name: str
    original_teacher_id: int
    original_teacher_name: str
    period_number: int
    start_time: time
    end_time: time


class LessonOption(PublishedLesson):
    slot_id: int
    co_teacher_id: int | None = None
    third_teacher_id: int | None = None
    coverage_id: int | None = None
    status: CoverageStatus | None = None
    assigned_teacher_name: str | None = None


class LessonOptions(BaseModel):
    timetable_version: int
    lessons: list[LessonOption]


class AbsenceDetails(BaseModel):
    absence_reason: Literal[
        "Raporlu", "İzinli", "Görevli", "Toplantı", "Hizmet içi eğitim",
        "Geç gelme", "Erken ayrılma", "Diğer",
    ]
    absence_note: str | None = Field(default=None, max_length=500)

    @field_validator("absence_note")
    @classmethod
    def normalize_note(cls, value: str | None) -> str | None:
        if value and "\x00" in value:
            raise ValueError("Açıklama geçersiz karakter içeriyor.")
        return (value or "").strip() or None


class AbsenceUpdate(AbsenceDetails):
    revision: Identifier


class CoverageCreate(AbsenceDetails):
    lesson_date: date
    timetable_version: Identifier
    section_id: Identifier
    slot_id: Identifier


class TeacherDayCoverageCreate(AbsenceDetails):
    lesson_date: date
    timetable_version: Identifier
    teacher_id: Identifier


class TeacherDayCoverageResult(BaseModel):
    created: int


class CoverageRead(PublishedLesson):
    absence_reason: str | None
    absence_note: str | None
    model_config = ConfigDict(from_attributes=True)
    id: int
    timetable_version: int
    lesson_date: date
    status: CoverageStatus
    reported_at: datetime
    assigned_teacher_id: int | None
    assigned_teacher_name: str | None = None
    whatsapp_available: bool = False
    revision: int

    @field_serializer("reported_at", when_used="json")
    def reported_at_utc(self, value: datetime) -> datetime:
        return value.astimezone(UTC)


class CoverageAssignment(BaseModel):
    teacher_id: Identifier
    selection: Literal["duty", "manual"]
    revision: Identifier | None = None


class CoverageCancellation(BaseModel):
    revision: Identifier


class CoverageRestore(BaseModel):
    ids: set[Identifier] = Field(min_length=1)


class CoverageCandidate(BaseModel):
    teacher_id: int
    full_name: str
    previous_assignments: int
    assignments_on_date: int
    place_name: str | None = None


class CandidateReport(BaseModel):
    candidates: list[CoverageCandidate] = Field(default_factory=list)
    manual_candidates: list[CoverageCandidate] = Field(default_factory=list)
    message: str | None = None


class CoverageTeacherTotal(BaseModel):
    teacher_id: int
    full_name: str
    assignments: int
    duty_status: Literal["on_roster", "no_published_duty", "exempt", "deputy"]


def publication_for_date(db: Database, term: SchoolTerm, lesson_date: date) -> TimetablePublication:
    if not term.start_date <= lesson_date <= term.end_date:
        raise HTTPException(422, "Ders tarihi seçili dönemin tarihleri arasında olmalı.")
    publication = latest_publication(db, term.id)
    if publication is None:
        raise HTTPException(404, "Önce bu dönem için bir ders programı yayımlayın.")
    return publication


def published_lessons(
    publication: TimetablePublication, lesson_date: date, teacher_id: int | None = None
) -> list[LessonOption]:
    schedule = TimetableSchedule.model_validate(publication.schedule)
    slots = {slot.id: slot for slot in schedule.slots if slot.weekday == lesson_date.isoweekday()}
    lessons = []
    for item in schedule.placements:
        slot = slots.get(item.slot_id)
        if slot is not None and (teacher_id is None or teacher_id in item.teacher_ids):
            lessons.append(LessonOption(
                slot_id=slot.id, section_id=item.section_id, section_name=item.section_name,
                lesson_id=item.lesson_id, lesson_name=item.lesson_name,
                original_teacher_id=item.teacher_id if teacher_id is None else teacher_id,
                original_teacher_name=item.teacher_label if teacher_id is None else item.teacher_entries.get(teacher_id, item.teacher_label),
                co_teacher_id=item.co_teacher_id,
                third_teacher_id=item.third_teacher_id,
                period_number=slot.period_number, start_time=slot.start_time, end_time=slot.end_time,
            ))
    return sorted(lessons, key=lambda lesson: (lesson.section_name, lesson.section_id, lesson.period_number))


def coverages_on_date(term_id: int, lesson_date: date):
    return select(LessonCoverage).where(
        LessonCoverage.term_id == term_id, LessonCoverage.lesson_date == lesson_date,
        LessonCoverage.deleted_at.is_(None),
    )


def coverage_slot(item: LessonOption | LessonCoverage) -> tuple[int, int, int]:
    return item.section_id, item.period_number, item.original_teacher_id


def assigned_coverages_on_date(lesson_date: date):
    return select(LessonCoverage).where(
        LessonCoverage.lesson_date == lesson_date,
        LessonCoverage.status == "assigned",
        LessonCoverage.deleted_at.is_(None),
    )


def new_coverage(
    publication: TimetablePublication, lesson_date: date, lesson: LessonOption, details: AbsenceDetails,
    *, whole_day_absence: bool = False
) -> LessonCoverage:
    return LessonCoverage(
        absence_reason=details.absence_reason, absence_note=details.absence_note,
        term_id=publication.term_id, timetable_version=publication.version, lesson_date=lesson_date,
        reported_at=datetime.now(UTC), status="pending", whole_day_absence=whole_day_absence,
        **lesson.model_dump(include=set(PublishedLesson.model_fields)),
    )


def coverage_view(row: LessonCoverage, teacher: Teacher | None = None) -> CoverageRead:
    return CoverageRead.model_validate(row).model_copy(update={
        "assigned_teacher_name": teacher.full_name if teacher else None,
        "whatsapp_available": bool(row.status == "assigned" and teacher and whatsapp_number(teacher.phone)),
    })


@router.get("/{term_id}/lesson-coverages")
def list_coverages(
    term_id: int, db: Database, response: Response, deleted: bool = False, lesson_date: date | None = None,
) -> list[CoverageRead]:
    response.headers["Cache-Control"] = "no-store"
    get_term(db, term_id)
    query = (
        select(LessonCoverage, Teacher)
        .outerjoin(Teacher, Teacher.id == LessonCoverage.assigned_teacher_id)
        .where(LessonCoverage.term_id == term_id,
               LessonCoverage.deleted_at.is_not(None) if deleted else LessonCoverage.deleted_at.is_(None))
        .order_by(
            LessonCoverage.lesson_date.desc(), LessonCoverage.start_time,
            LessonCoverage.section_name, LessonCoverage.id,
        )
    )
    if lesson_date is not None:
        query = query.where(LessonCoverage.lesson_date == lesson_date)
    return [coverage_view(row, teacher) for row, teacher in db.execute(query)]


@router.get("/{term_id}/lesson-coverages/options")
def list_lesson_options(
    term_id: int, lesson_date: date, db: Database, response: Response, teacher_id: Identifier | None = None
) -> LessonOptions:
    response.headers["Cache-Control"] = "no-store"
    publication = publication_for_date(db, get_term(db, term_id), lesson_date)
    reported = {
        coverage_slot(row): row
        for row in db.scalars(coverages_on_date(term_id, lesson_date))
    }
    teacher_ids = {row.assigned_teacher_id for row in reported.values() if row.assigned_teacher_id is not None}
    assigned_names = dict(db.execute(
        select(Teacher.id, Teacher.full_name).where(Teacher.id.in_(teacher_ids))
    ).all()) if teacher_ids else {}
    lessons = published_lessons(publication, lesson_date, teacher_id)
    if teacher_id is not None:
        lessons.sort(key=lambda lesson: (lesson.start_time, lesson.section_name))
    for lesson in lessons:
        record = reported.get(coverage_slot(lesson))
        if record is not None:
            lesson.coverage_id = record.id
            lesson.status = record.status
            lesson.assigned_teacher_name = assigned_names.get(record.assigned_teacher_id)
    return LessonOptions(timetable_version=publication.version, lessons=lessons)


@router.post("/{term_id}/lesson-coverages/teacher-day", dependencies=[Depends(require_app_header)])
def report_teacher_day(term_id: int, data: TeacherDayCoverageCreate, db: Database) -> TeacherDayCoverageResult:
    term = get_term(db, term_id, lock=True)
    publication = publication_for_date(db, term, data.lesson_date)
    if publication.version != data.timetable_version:
        raise HTTPException(409, "Ders programı yeniden yayımlanmış. Dersleri yenileyip tekrar seçin.")
    teacher = db.get(Teacher, data.teacher_id, with_for_update=True)
    if teacher is None or teacher.deleted_at is not None:
        raise HTTPException(404, "Öğretmen bulunamadı.")
    lessons = published_lessons(publication, data.lesson_date, teacher.id)
    if not lessons:
        raise HTTPException(422, "Öğretmenin seçili tarihte yayımlanmış dersi yok.")
    existing_assignment = db.scalar(assigned_coverages_on_date(data.lesson_date).where(
        LessonCoverage.assigned_teacher_id == teacher.id,
    ).limit(1))
    if existing_assignment is not None:
        raise HTTPException(409, "Öğretmenin bu tarihte boş ders görevlendirmesi var. Önce o görevlendirmeyi değiştirin veya iptal edin.")
    reported = {coverage_slot(row): row for row in db.scalars(coverages_on_date(term_id, data.lesson_date).where(
        LessonCoverage.original_teacher_id == teacher.id,
    ))}
    created = 0
    for lesson in lessons:
        row = reported.get(coverage_slot(lesson))
        if row is None:
            db.add(new_coverage(publication, data.lesson_date, lesson, data, whole_day_absence=True))
            created += 1
        elif row.status != "cancelled" and not row.whole_day_absence:
            row.whole_day_absence = True
            row.revision += 1
    db.commit()
    return TeacherDayCoverageResult(created=created)


@router.post("/{term_id}/lesson-coverages", status_code=201, dependencies=[Depends(require_app_header)])
def create_lesson_coverage(term_id: int, data: CoverageCreate, db: Database) -> CoverageRead:
    term = get_term(db, term_id, lock=True)
    publication = publication_for_date(db, term, data.lesson_date)
    if publication.version != data.timetable_version:
        raise HTTPException(409, "Ders programı yeniden yayımlanmış. Dersleri yenileyip tekrar seçin.")
    lesson = next((
        item for item in published_lessons(publication, data.lesson_date)
        if item.section_id == data.section_id and item.slot_id == data.slot_id
    ), None)
    if lesson is None:
        raise HTTPException(422, "Bu tarih, şube ve ders saatinde yayımlanmış bir ders bulunamadı.")

    existing = db.scalar(coverages_on_date(term_id, data.lesson_date).where(
        LessonCoverage.section_id == lesson.section_id,
        LessonCoverage.period_number == lesson.period_number,
        LessonCoverage.original_teacher_id == lesson.original_teacher_id,
    ))
    duplicate = "Bu şube ve ders saati için boş ders kaydı zaten var."
    if existing is not None:
        raise HTTPException(409, duplicate)
    row = new_coverage(publication, data.lesson_date, lesson, data)
    db.add(row)
    try:
        db.flush()
        result = coverage_view(row)
        db.commit()
    except IntegrityError as error:
        db.rollback()
        if getattr(getattr(error.orig, "diag", None), "constraint_name", None) == "uq_lesson_coverages_section_period_teacher":
            raise HTTPException(409, duplicate) from error
        raise
    return result


def get_coverage(db: Database, term_id: int, coverage_id: int) -> LessonCoverage:
    coverage = db.get(LessonCoverage, coverage_id)
    if coverage is None or coverage.term_id != term_id or coverage.deleted_at is not None:
        raise HTTPException(404, "Boş ders kaydı bulunamadı.")
    return coverage


@router.put("/{term_id}/lesson-coverages/{coverage_id}/absence", dependencies=[Depends(require_app_header)])
def edit_absence(term_id: int, coverage_id: int, data: AbsenceUpdate, db: Database) -> CoverageRead:
    get_term(db, term_id, lock=True)
    row = get_coverage(db, term_id, coverage_id)
    if row.revision != data.revision or row.status == "cancelled":
        raise HTTPException(409, "Boş ders değişmiş veya iptal edilmiş. Listeyi yenileyin.")
    row.absence_reason = data.absence_reason
    row.absence_note = data.absence_note
    row.revision += 1
    teacher = db.get(Teacher, row.assigned_teacher_id) if row.assigned_teacher_id else None
    result = coverage_view(row, teacher)
    db.commit()
    return result


def recorded_lesson_matches(coverage: LessonCoverage, lessons: list[LessonOption]) -> bool:
    return any(
        item.section_id == coverage.section_id
        and item.period_number == coverage.period_number
        and item.lesson_id == coverage.lesson_id
        and coverage.original_teacher_id in (item.original_teacher_id, item.co_teacher_id, item.third_teacher_id)
        and (item.start_time, item.end_time) == (coverage.start_time, coverage.end_time)
        for item in lessons
    )


def available_for_coverage(
    db: Database, coverage: LessonCoverage, lessons: list[LessonOption], teacher_ids: set[int]
) -> set[int]:
    # Touching endpoints are consecutive lessons, so a minute of shared time is a conflict.
    occupied = {
        teacher_id for item in lessons
        if item.start_time < coverage.end_time and item.end_time > coverage.start_time
        for teacher_id in (item.original_teacher_id, item.co_teacher_id, item.third_teacher_id) if teacher_id is not None
    }
    other_coverages = assigned_coverages_on_date(coverage.lesson_date).with_only_columns(
        LessonCoverage.assigned_teacher_id,
    ).where(
        LessonCoverage.id != coverage.id,
        LessonCoverage.assigned_teacher_id.in_(teacher_ids),
        LessonCoverage.start_time < coverage.end_time,
        LessonCoverage.end_time > coverage.start_time,
    )
    registered = set(db.scalars(select(Teacher.id).where(
        Teacher.id.in_(teacher_ids), Teacher.deleted_at.is_(None), Teacher.is_deputy_principal.is_(False),
    )))
    absent = select(LessonCoverage.original_teacher_id).where(
        LessonCoverage.lesson_date == coverage.lesson_date,
        LessonCoverage.original_teacher_id.in_(teacher_ids),
        LessonCoverage.whole_day_absence.is_(True),
        LessonCoverage.status != "cancelled",
        LessonCoverage.deleted_at.is_(None),
    )
    remaining = registered - occupied - set(db.scalars(other_coverages)) - set(db.scalars(absent)) - {coverage.original_teacher_id}
    if not remaining:
        return remaining
    weekday = coverage.lesson_date.isoweekday()
    days_off = select(TeacherDayPreference.teacher_id).where(
        TeacherDayPreference.term_id == coverage.term_id,
        TeacherDayPreference.weekday == weekday,
        TeacherDayPreference.status == "required",
        TeacherDayPreference.teacher_id.in_(remaining),
    )
    unavailable = (
        select(TeacherSlotPreference.teacher_id)
        .join(LessonSlot, LessonSlot.id == TeacherSlotPreference.lesson_slot_id)
        .where(
            LessonSlot.term_id == coverage.term_id,
            LessonSlot.weekday == weekday,
            LessonSlot.start_time < coverage.end_time,
            LessonSlot.end_time > coverage.start_time,
            TeacherSlotPreference.status == "unavailable",
            TeacherSlotPreference.teacher_id.in_(remaining),
        )
    )
    return remaining - set(db.scalars(days_off)) - set(db.scalars(unavailable))


def duty_places_for_coverage(db: Database, coverage: LessonCoverage) -> tuple[dict[int, str], str | None]:
    duty = latest_duty_publication(db, coverage.term_id)
    if duty is None:
        return {}, "Bu dönem için yayımlanmış nöbet çizelgesi yok."
    schedule = DutySchedule.model_validate(duty.schedule)
    day = next((
        item for week in schedule.weeks for item in week.days if item.date == coverage.lesson_date
    ), None)
    if day is None or day.cancelled or not day.posts:
        return {}, "Bu tarihte yayımlanmış nöbetçi öğretmen yok."
    if not day.start_time <= coverage.start_time < coverage.end_time <= day.end_time:
        return {}, "Boş dersin tamamı nöbet saatleri içinde olmalı."
    return {teacher.id: post.place_name for post in day.posts for teacher in post.teachers}, None


def assignment_counts(
    db: Database, term_id: int, lesson_date: date, teacher_ids: set[int],
) -> dict[int, tuple[int, int]]:
    rows = db.execute(
        select(LessonCoverage.assigned_teacher_id, func.count(LessonCoverage.id),
               func.count(LessonCoverage.id).filter(LessonCoverage.lesson_date == lesson_date))
        .where(
            LessonCoverage.term_id == term_id,
            LessonCoverage.status == "assigned",
            LessonCoverage.deleted_at.is_(None),
            LessonCoverage.assigned_teacher_id.in_(teacher_ids),
        )
        .group_by(LessonCoverage.assigned_teacher_id)
    )
    return {teacher_id: (total, daily) for teacher_id, total, daily in rows}


@router.get("/{term_id}/lesson-coverages/teacher-totals")
def coverage_teacher_totals(term_id: int, db: Database, response: Response) -> list[CoverageTeacherTotal]:
    response.headers["Cache-Control"] = "no-store"
    get_term(db, term_id)
    counts: Counter[str] = Counter()
    for daily_counts in db.scalars(select(DailyCoverageReport.assigned_teacher_counts)
                                   .where(DailyCoverageReport.term_id == term_id)):
        counts.update(daily_counts)
    publication = latest_duty_publication(db, term_id)
    assigned_duty = set()
    if publication is not None:
        schedule = DutySchedule.model_validate(publication.schedule)
        assigned_duty = {
            assignment.id for week in schedule.weeks for day in week.days if not day.cancelled
            for post in day.posts for assignment in post.teachers
        }
    return [
        CoverageTeacherTotal(
            teacher_id=teacher.id, full_name=teacher.full_name, assignments=counts[str(teacher.id)],
            duty_status="deputy" if teacher.is_deputy_principal else "exempt" if teacher.duty_exempt else (
                "on_roster" if teacher.id in assigned_duty else "no_published_duty"
            ),
        )
        for teacher in db.scalars(select(Teacher).where(Teacher.deleted_at.is_(None)).order_by(Teacher.full_name, Teacher.id))
    ]


def rank_candidates(
    db: Database, term_id: int, lesson_date: date, teacher_ids: set[int], places: dict[int, str]
) -> list[CoverageCandidate]:
    if not teacher_ids:
        return []
    counts = assignment_counts(db, term_id, lesson_date, teacher_ids)
    teachers = list(db.scalars(
        select(Teacher).where(Teacher.id.in_(teacher_ids), Teacher.deleted_at.is_(None)).order_by(Teacher.full_name, Teacher.id)
    ))
    return [
        CoverageCandidate(
            teacher_id=teacher.id, full_name=teacher.full_name, place_name=places.get(teacher.id),
            previous_assignments=counts.get(teacher.id, (0, 0))[0],
            assignments_on_date=counts.get(teacher.id, (0, 0))[1],
        )
        for teacher in sorted(teachers, key=lambda row: counts.get(row.id, (0, 0)))
    ]


def coverage_candidates(db: Database, term: SchoolTerm, coverage: LessonCoverage) -> CandidateReport:
    publication = latest_publication(db, term.id)
    lessons = published_lessons(publication, coverage.lesson_date) if publication else []
    if not term.start_date <= coverage.lesson_date <= term.end_date or not recorded_lesson_matches(coverage, lessons):
        return CandidateReport(message="Bu kaydın dersi veya saati son yayımlanan programda değişmiş.")

    places, reason = duty_places_for_coverage(db, coverage)
    current_teacher = {coverage.assigned_teacher_id} if coverage.assigned_teacher_id is not None else set()
    candidates = rank_candidates(
        db, term.id, coverage.lesson_date,
        available_for_coverage(db, coverage, lessons, set(places) - current_teacher), places
    )
    if candidates:
        return CandidateReport(candidates=candidates)

    teacher_ids = set(db.scalars(select(Teacher.id).where(Teacher.deleted_at.is_(None))))
    manual = available_for_coverage(db, coverage, lessons, teacher_ids - current_teacher)
    return CandidateReport(
        manual_candidates=rank_candidates(db, term.id, coverage.lesson_date, manual, {}),
        message=reason or "Bu ders saatinde uygun nöbetçi öğretmen bulunamadı.",
    )


@router.get("/{term_id}/lesson-coverages/{coverage_id}/duty-candidates")
def list_duty_candidates(
    term_id: int, coverage_id: int, db: Database, response: Response, reassign: bool = False
) -> CandidateReport:
    response.headers["Cache-Control"] = "no-store"
    term = get_term(db, term_id)
    coverage = get_coverage(db, term_id, coverage_id)
    if coverage.status != "pending" and not (reassign and coverage.status == "assigned"):
        raise HTTPException(409, "Bu boş ders atama beklemiyor.")
    return coverage_candidates(db, term, coverage)


@router.put("/{term_id}/lesson-coverages/{coverage_id}/assignment", dependencies=[Depends(require_app_header)])
def assign_coverage(
    term_id: int, coverage_id: int, data: CoverageAssignment, db: Database
) -> CoverageRead:
    term = get_term(db, term_id, lock=True)
    coverage = get_coverage(db, term_id, coverage_id)
    if coverage.status == "cancelled" or (coverage.status == "assigned" and data.revision is None):
        raise HTTPException(409, "Bu boş ders atama beklemiyor.")
    if data.revision is not None and coverage.revision != data.revision:
        raise HTTPException(409, "Kayıt değişmiş. Listeyi yenileyip tekrar deneyin.")
    # Serialize assignments to the same teacher even when two terms overlap.
    teacher = db.get(Teacher, data.teacher_id, with_for_update=True)
    if teacher is None or teacher.deleted_at is not None:
        raise HTTPException(404, "Öğretmen bulunamadı.")
    report = coverage_candidates(db, term, coverage)
    options = report.candidates if data.selection == "duty" else report.manual_candidates
    if data.selection == "manual" and report.candidates:
        raise HTTPException(409, "Uygun nöbetçi bulundu. Güncel aday listesinden seçim yapın.")
    if not any(candidate.teacher_id == teacher.id for candidate in options):
        raise HTTPException(409, "Seçilen öğretmen bu ders için uygun değil. Adayları yenileyin.")

    coverage.assigned_teacher_id = teacher.id
    coverage.status = "assigned"
    coverage.revision += 1
    result = coverage_view(coverage, teacher)
    db.commit()
    return result


@router.put("/{term_id}/lesson-coverages/{coverage_id}/cancel", dependencies=[Depends(require_app_header)])
def cancel_coverage(
    term_id: int, coverage_id: int, data: CoverageCancellation, db: Database
) -> CoverageRead:
    get_term(db, term_id, lock=True)
    coverage = get_coverage(db, term_id, coverage_id)
    if coverage.revision != data.revision:
        raise HTTPException(409, "Kayıt değişmiş. Listeyi yenileyip tekrar deneyin.")
    teacher = db.get(Teacher, coverage.assigned_teacher_id) if coverage.assigned_teacher_id else None
    if coverage.status != "cancelled":
        coverage.status = "cancelled"
        coverage.revision += 1
    result = coverage_view(coverage, teacher)
    db.commit()
    return result


@router.delete("/{term_id}/lesson-coverages", dependencies=[Depends(require_app_header)])
def delete_all_coverages(term_id: int, db: Database, lesson_date: date | None = None) -> list[int]:
    get_term(db, term_id, lock=True)
    query = select(LessonCoverage).where(
        LessonCoverage.term_id == term_id, LessonCoverage.deleted_at.is_(None),
    )
    if lesson_date is not None:
        query = query.where(LessonCoverage.lesson_date == lesson_date)
    rows = list(db.scalars(query))
    now = datetime.now(UTC)
    for row in rows:
        row.deleted_at = now
        row.revision += 1
    ids = [row.id for row in rows]
    db.commit()
    return ids


@router.delete("/{term_id}/lesson-coverages/trash", dependencies=[Depends(require_app_header)])
def empty_coverage_trash(term_id: int, db: Database, lesson_date: date | None = None) -> list[int]:
    get_term(db, term_id, lock=True)
    query = delete(LessonCoverage).where(
        LessonCoverage.term_id == term_id, LessonCoverage.deleted_at.is_not(None),
    )
    if lesson_date is not None:
        query = query.where(LessonCoverage.lesson_date == lesson_date)
    removed = list(db.scalars(query.returning(LessonCoverage.id)))
    db.commit()
    return removed


@router.delete("/{term_id}/lesson-coverages/{coverage_id}", status_code=204, dependencies=[Depends(require_app_header)])
def delete_coverage(term_id: int, coverage_id: int, revision: Identifier, db: Database) -> Response:
    get_term(db, term_id, lock=True)
    row = get_coverage(db, term_id, coverage_id)
    if row.revision != revision:
        raise HTTPException(409, "Kayıt değişmiş. Listeyi yenileyip tekrar deneyin.")
    row.deleted_at = datetime.now(UTC)
    row.revision += 1
    db.commit()
    return Response(status_code=204)


@router.put("/{term_id}/lesson-coverages/restore", dependencies=[Depends(require_app_header)])
def restore_coverages(term_id: int, data: CoverageRestore, db: Database) -> int:
    term = get_term(db, term_id, lock=True)
    rows = list(db.scalars(select(LessonCoverage).where(
        LessonCoverage.term_id == term_id, LessonCoverage.id.in_(data.ids),
        LessonCoverage.deleted_at.is_not(None),
    ).order_by(LessonCoverage.id)))
    if len(rows) != len(data.ids):
        raise HTTPException(409, "Çöp kutusu değişmiş. Listeyi yenileyip tekrar deneyin.")
    teacher_ids = {row.assigned_teacher_id for row in rows if row.status == "assigned" and row.assigned_teacher_id is not None}
    teacher_ids.update(row.original_teacher_id for row in rows if row.whole_day_absence and row.status != "cancelled")
    if teacher_ids:
        db.scalars(select(Teacher.id).where(Teacher.id.in_(teacher_ids))
                   .order_by(Teacher.id).with_for_update()).all()
    publication = latest_publication(db, term_id)
    for row in rows:
        label = f"{row.section_name} · {row.lesson_date:%d.%m.%Y} · {row.period_number}. ders"
        duplicate = db.scalar(coverages_on_date(term_id, row.lesson_date).where(
            LessonCoverage.section_id == row.section_id, LessonCoverage.period_number == row.period_number,
            LessonCoverage.original_teacher_id == row.original_teacher_id,
        ))
        if duplicate is not None:
            raise HTTPException(409, f"{label}: Bu saat için yeni bir kayıt var.")
        if row.status != "cancelled":
            lessons = published_lessons(publication, row.lesson_date) if publication else []
            if not term.start_date <= row.lesson_date <= term.end_date or not recorded_lesson_matches(row, lessons):
                raise HTTPException(409, f"{label}: Ders artık geçerli olmadığı için kayıt geri alınamadı.")
            if row.whole_day_absence and db.scalar(assigned_coverages_on_date(row.lesson_date).where(
                LessonCoverage.assigned_teacher_id == row.original_teacher_id,
            ).limit(1)) is not None:
                raise HTTPException(409, f"{label}: İzinli öğretmene o gün boş ders atanmış. Önce görevlendirmeyi değiştirin.")
            if row.status == "assigned" and (
                row.assigned_teacher_id is None or not available_for_coverage(db, row, lessons, {row.assigned_teacher_id})
            ):
                raise HTTPException(409, f"{label}: Atanmış öğretmen artık uygun olmadığı için kayıt geri alınamadı.")
        row.deleted_at = None
        row.revision += 1
    db.commit()
    return len(rows)


@router.get("/{term_id}/lesson-coverages/{coverage_id}/whatsapp", response_class=RedirectResponse)
def open_coverage_whatsapp(
    term_id: int, coverage_id: int, revision: Identifier, db: Database,
) -> RedirectResponse:
    coverage = get_coverage(db, term_id, coverage_id)
    if coverage.revision != revision:
        raise HTTPException(409, "Görevlendirme değişmiş. Listeyi yenileyip güncel kaydı açın.")
    if coverage.status != "assigned" or coverage.assigned_teacher_id is None:
        raise HTTPException(409, "WhatsApp mesajı için etkin bir öğretmen ataması gerekli.")
    term = get_term(db, term_id)
    publication = latest_publication(db, term_id)
    lessons = published_lessons(publication, coverage.lesson_date) if publication else []
    if (not term.start_date <= coverage.lesson_date <= term.end_date or not recorded_lesson_matches(coverage, lessons)
            or not available_for_coverage(db, coverage, lessons, {coverage.assigned_teacher_id})):
        raise HTTPException(409, "Ders veya öğretmen uygunluğu değişmiş. Mesajı açmadan önce atamayı kontrol edin.")
    teacher = db.get(Teacher, coverage.assigned_teacher_id)
    number = whatsapp_number(teacher.phone) if teacher else None
    if teacher is None or number is None:
        raise HTTPException(422, "Atanan öğretmen için geçerli bir telefon numarası girin.")
    return RedirectResponse(
        coverage_whatsapp_url(coverage, teacher.full_name, number),
        status_code=303,
        headers={"Cache-Control": "no-store", "Referrer-Policy": "no-referrer"},
    )
