from collections import Counter
from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, Field
from sqlalchemy import select

from accounts import Database, require_admin, require_app_header
from duty_settings import DutyDayInput, DutyPlaceRead, list_days, list_places
from duty_solver import (
    DutyConflict,
    DutyAssignment,
    DutyDateChange,
    DutyDateOverride,
    DutyPost,
    DutySchedule,
    DutySearchTimeout,
    DutyTeacher,
    DutyTotal,
    DutyWeek,
    ScheduledDay,
    build_schedule,
    duty_calendar,
    fixed_for_schedule,
    unavailable_for_day,
)
from models import DutyDraft, LessonSlot, SchoolTerm, Teacher, TeacherDayPreference, TeacherSlotPreference
from school_calendar import get_term


router = APIRouter(prefix="/api/terms", dependencies=[Depends(require_admin)])
write_access = [Depends(require_app_header)]
Identifier = Annotated[int, Field(ge=1, le=2_147_483_647)]


class DutyDraftRead(DutySchedule):
    generated_at: datetime
    revision: int


class AssignmentKey(BaseModel):
    date: date
    place_id: Identifier
    teacher_id: Identifier


class SwapInput(BaseModel):
    week_start: date
    first: AssignmentKey
    second: AssignmentKey
    revision: Identifier | None = None


class ReplaceInput(BaseModel):
    week_start: date
    assignment: AssignmentKey
    teacher_id: Identifier
    revision: Identifier


class LockInput(BaseModel):
    week_start: date
    assignment: AssignmentKey
    locked: bool


class DateChangeInput(BaseModel):
    date: date
    change: DutyDateChange | None


@dataclass
class DutyInputs:
    days: list[DutyDayInput]
    places: list[DutyPlaceRead]
    teachers: dict[int, Teacher]
    blocked: set[tuple[int, int]]
    preferred_off: set[tuple[int, int]]
    slots: dict[int, list[tuple[int, time, time]]]

    def eligible_teachers(self) -> list[DutyTeacher]:
        return [
            DutyTeacher(id=teacher.id, full_name=teacher.full_name)
            for teacher in self.teachers.values() if not teacher.duty_exempt
        ]


def load_inputs(db: Database, term_id: int) -> DutyInputs:
    day_rules = db.scalars(
        select(TeacherDayPreference).where(TeacherDayPreference.term_id == term_id)
    ).all()
    blocked = {(rule.teacher_id, rule.weekday) for rule in day_rules if rule.status == "required"}
    preferred_off = {(rule.teacher_id, rule.weekday) for rule in day_rules if rule.status == "preferred"}
    unavailable = (
        select(
            TeacherSlotPreference.teacher_id, LessonSlot.weekday,
            LessonSlot.start_time, LessonSlot.end_time,
        )
        .join(LessonSlot, LessonSlot.id == TeacherSlotPreference.lesson_slot_id)
        .where(LessonSlot.term_id == term_id, TeacherSlotPreference.status == "unavailable")
    )
    slots: dict[int, list[tuple[int, time, time]]] = {}
    for teacher_id, weekday, start, end in db.execute(unavailable):
        slots.setdefault(weekday, []).append((teacher_id, start, end))
    teachers = db.scalars(select(Teacher).order_by(Teacher.id).with_for_update(read=True))
    ordered = sorted(teachers, key=lambda teacher: (teacher.full_name, teacher.id))
    return DutyInputs(
        days=list_days(term_id, db),
        places=list_places(term_id, db),
        teachers={teacher.id: teacher for teacher in ordered},
        blocked=blocked,
        preferred_off=preferred_off,
        slots=slots,
    )


def get_draft_week(
    db: Database, term_id: int, week_start: date
) -> tuple[DutyDraft, DutySchedule, DutyWeek]:
    saved = db.get(DutyDraft, term_id)
    if saved is None:
        raise HTTPException(404, "Bu dönem için önce bir nöbet taslağı üretin.")
    schedule = DutySchedule.model_validate(saved.schedule)
    week = next((week for week in schedule.weeks if week.starts_on == week_start), None)
    if week is None:
        raise HTTPException(409, "Seçilen hafta mevcut taslakta bulunamadı. Sayfayı yenileyin.")
    return saved, schedule, week


def find_assignment(week: DutyWeek, key: AssignmentKey) -> tuple[ScheduledDay, DutyPost, int]:
    for day in week.days:
        if day.date != key.date:
            continue
        for post in day.posts:
            if post.place_id != key.place_id:
                continue
            for index, teacher in enumerate(post.teachers):
                if teacher.id == key.teacher_id:
                    return day, post, index
    raise HTTPException(409, "Seçilen atama mevcut taslakta bulunamadı. Sayfayı yenileyin.")


def draft_view(saved: DutyDraft) -> DutyDraftRead:
    return DutyDraftRead(generated_at=saved.generated_at, revision=saved.revision, **saved.schedule)


def save_draft(db: Database, saved: DutyDraft, schedule: DutySchedule) -> DutyDraftRead:
    saved.schedule = schedule.model_dump(mode="json")
    saved.revision = (saved.revision or 0) + 1
    result = draft_view(saved)
    db.commit()
    return result


def destination_issue(
    teacher: Teacher | None,
    teacher_name: str,
    term: SchoolTerm,
    day: ScheduledDay,
    post: DutyPost,
    day_rule: DutyDayInput | None,
    place: DutyPlaceRead | None,
    inputs: DutyInputs,
) -> str | None:
    target = f"{teacher_name} · {day.date:%d.%m.%Y} · {post.place_name}"
    if teacher is None:
        return f"{target}: öğretmen kaydı bulunamadı."
    if teacher.duty_exempt:
        return f"{target}: öğretmen nöbetten muaf."
    if not term.start_date <= day.date <= term.end_date or day_rule is None or place is None:
        return f"{target}: tarih veya nöbet yeri güncel dönem ayarlarında bulunamadı."
    if (
        (day.start_time, day.end_time) != (day_rule.start_time, day_rule.end_time)
        or len(post.teachers) != place.required_teachers
    ):
        return f"{target}: nöbet saati veya gereken öğretmen sayısı değişmiş."
    if teacher.id in place.excluded_teacher_ids:
        return f"{target}: öğretmen bu nöbet yerine atanamaz."
    if teacher.id in unavailable_for_day(day_rule, inputs.blocked, inputs.slots):
        return f"{target}: öğretmen bu nöbet gününde veya saatinde uygun değil."
    return None


def week_rules(term: SchoolTerm, inputs: DutyInputs, schedule: DutySchedule, week: DutyWeek):
    try:
        calendar = duty_calendar(term.start_date, term.end_date, inputs.days, schedule.overrides)
    except DutyConflict as error:
        raise HTTPException(422, str(error)) from error
    return dict(calendar.get(week.starts_on, []))


def check_draft_revision(saved: DutyDraft, revision: int | None) -> None:
    if revision is not None and saved.revision != revision:
        raise HTTPException(409, "Taslak değişmiş. Sayfayı yenileyip tekrar seçin.")


@router.get("/{term_id}/duty-draft")
def get_duty_draft(term_id: int, db: Database, response: Response) -> DutyDraftRead | None:
    response.headers["Cache-Control"] = "no-store"
    get_term(db, term_id)
    saved = db.get(DutyDraft, term_id)
    if saved is None:
        return None
    return draft_view(saved)


@router.post("/{term_id}/duty-draft", dependencies=write_access)
def generate_duty_draft(term_id: int, db: Database) -> DutyDraftRead:
    term = get_term(db, term_id, lock=True)
    saved = db.get(DutyDraft, term_id)
    previous = DutySchedule.model_validate(saved.schedule) if saved else DutySchedule(weeks=[], totals=[])
    inputs = load_inputs(db, term_id)
    schedule = solve(
        term.start_date, term.end_date, inputs,
        fixed=fixed_for_schedule(previous), overrides=previous.overrides,
    )
    if saved is None:
        saved = DutyDraft(term_id=term_id)
        db.add(saved)
    saved.generated_at = datetime.now(UTC)
    return save_draft(db, saved, schedule)


def solve(start: date, end: date, inputs: DutyInputs, **options) -> DutySchedule:
    try:
        return build_schedule(
            start, end, inputs.days, inputs.places, inputs.eligible_teachers(),
            inputs.blocked, inputs.preferred_off, slots=inputs.slots, **options,
        )
    except DutyConflict as error:
        raise HTTPException(status_code=422, detail=str(error)) from error
    except DutySearchTimeout as error:
        raise HTTPException(
            status_code=503,
            detail="Çizelge araması süre sınırına ulaştı. Yeniden deneyin veya nöbet ayarlarını gözden geçirin.",
        ) from error

@router.put("/{term_id}/duty-draft/swap", dependencies=write_access)
def swap_duty_assignments(term_id: int, data: SwapInput, db: Database) -> DutyDraftRead:
    term = get_term(db, term_id, lock=True)
    saved, schedule, week = get_draft_week(db, term_id, data.week_start)
    check_draft_revision(saved, data.revision)
    first_day, first_post, first_index = find_assignment(week, data.first)
    second_day, second_post, second_index = find_assignment(week, data.second)
    if first_post is second_post or data.first.teacher_id == data.second.teacher_id:
        raise HTTPException(422, "Takas için farklı nöbetlerdeki iki öğretmeni seçin.")
    first = first_post.teachers[first_index]
    second = second_post.teachers[second_index]
    locked = [teacher.full_name for teacher in (first, second) if teacher.locked]
    if locked:
        raise HTTPException(409, f"Önce bu sabit atamaları kaldırın: {', '.join(locked)}.")

    assignments = Counter(
        teacher.id for day in week.days for post in day.posts for teacher in post.teachers
    )
    if any(count > 1 for count in assignments.values()):
        raise HTTPException(422, "Bu haftada bir öğretmene birden fazla nöbet atanmış.")

    inputs = load_inputs(db, term_id)
    day_rules = week_rules(term, inputs, schedule, week)
    places = {place.id: place for place in inputs.places}
    issues = []
    for assignment, day, post in ((first, second_day, second_post), (second, first_day, first_post)):
        issue = destination_issue(
            inputs.teachers.get(assignment.id), assignment.full_name, term, day, post,
            day_rules.get(day.date), places.get(post.place_id), inputs,
        )
        if issue:
            issues.append(issue)
    if issues:
        raise HTTPException(422, "\n".join(issues))

    # Swapping two existing entries preserves weekly counts and post capacity.
    first_post.teachers[first_index], second_post.teachers[second_index] = second, first
    return save_draft(db, saved, schedule)


@router.put("/{term_id}/duty-draft/assignment", dependencies=write_access)
def replace_duty_assignment(term_id: int, data: ReplaceInput, db: Database) -> DutyDraftRead:
    term = get_term(db, term_id, lock=True)
    saved, schedule, week = get_draft_week(db, term_id, data.week_start)
    check_draft_revision(saved, data.revision)
    day, post, index = find_assignment(week, data.assignment)
    current = post.teachers[index]
    if current.locked:
        raise HTTPException(409, "Önce atamanın sabitlemesini kaldırın.")
    inputs = load_inputs(db, term_id)
    rules = week_rules(term, inputs, schedule, week)
    cancelled = {item.date for item in schedule.overrides if item.cancelled}
    if sum(day_date not in cancelled for day_date in rules) >= len(inputs.days):
        raise HTTPException(422, "Tam haftada her öğretmen bir kez nöbet tutar. İki öğretmenin nöbetini takas edin.")
    if day.cancelled or day.date in cancelled:
        raise HTTPException(422, "İptal edilen günde atama yapılamaz.")
    if any(teacher.id == data.teacher_id for item in week.days for duty in item.posts for teacher in duty.teachers):
        raise HTTPException(409, "Seçilen öğretmenin bu hafta zaten nöbeti var. Atamaları takas edin.")
    teacher = inputs.teachers.get(data.teacher_id)
    place = next((item for item in inputs.places if item.id == post.place_id), None)
    if teacher is None:
        raise HTTPException(422, "Seçilen öğretmen bulunamadı.")
    issue = destination_issue(teacher, teacher.full_name, term, day, post, rules.get(day.date), place, inputs)
    if issue:
        raise HTTPException(422, issue)
    replacement = DutyAssignment(id=teacher.id, full_name=teacher.full_name)
    post.teachers[index] = replacement
    roster = {item.teacher.id: item.teacher for item in schedule.totals}
    roster[replacement.id] = DutyTeacher(id=replacement.id, full_name=replacement.full_name)
    counts = Counter(
        teacher.id for item in schedule.weeks for day in item.days
        for post in day.posts for teacher in post.teachers
    )
    schedule.totals = [DutyTotal(teacher=teacher, assignments=counts[teacher.id]) for teacher in roster.values()]
    return save_draft(db, saved, schedule)


@router.put("/{term_id}/duty-draft/lock", dependencies=write_access)
def set_duty_assignment_lock(term_id: int, data: LockInput, db: Database) -> DutyDraftRead:
    get_term(db, term_id, lock=True)
    saved, schedule, week = get_draft_week(db, term_id, data.week_start)
    _, post, index = find_assignment(week, data.assignment)
    if post.teachers[index].locked == data.locked:
        return draft_view(saved)
    post.teachers[index].locked = data.locked
    return save_draft(db, saved, schedule)


@router.put("/{term_id}/duty-draft/special-day", dependencies=write_access)
def change_duty_date(term_id: int, data: DateChangeInput, db: Database) -> DutyDraftRead:
    term = get_term(db, term_id, lock=True)
    monday = data.date - timedelta(days=data.date.weekday())
    saved, schedule, week = get_draft_week(db, term_id, monday)
    inputs = load_inputs(db, term_id)
    overrides = {item.date: item for item in schedule.overrides}
    change = data.change
    planned_date = (
        term.start_date <= data.date <= term.end_date
        and any(day.weekday == data.date.isoweekday() for day in inputs.days)
    )
    if change is None:
        if overrides.pop(data.date, None) is None:
            return draft_view(saved)
        if not planned_date:
            schedule.overrides = list(overrides.values())
            return save_draft(db, saved, schedule)
    else:
        if not planned_date:
            raise HTTPException(422, "Bu tarih güncel dönem içindeki bir nöbet günü olmalı.")
        if change.cancelled:
            change = DutyDateChange(cancelled=True)
        elif (
            change.start_time is None or change.end_time is None
            or change.start_time.tzinfo is not None or change.end_time.tzinfo is not None
            or change.end_time <= change.start_time
        ):
            raise HTTPException(422, "Yerel başlangıç ve bitiş saatlerini girin. Bitiş, başlangıçtan sonra olmalı.")
        else:
            change.deputy_principal = change.deputy_principal or None
        override = DutyDateOverride(date=data.date, **change.model_dump())
        if overrides.get(data.date) == override:
            return draft_view(saved)
        overrides[data.date] = override

    keep = {(day.date, post.place_id, teacher.id) for day in week.days
            for post in day.posts for teacher in post.teachers}
    fixed = [entry for entry in fixed_for_schedule(schedule) if 0 <= (entry.date - monday).days < 7]
    start, end = max(term.start_date, monday), monday + timedelta(days=min(6, (term.end_date - monday).days))
    configured_days = {day.weekday for day in inputs.days}
    recent = [entry for current, entry in overrides.items()
              if start <= current <= end and current.isoweekday() in configured_days]
    replacement = solve(start, end, inputs, fixed=fixed, overrides=recent, keep=keep).weeks
    schedule.weeks = sorted(
        [item for item in schedule.weeks if item.starts_on != monday] + replacement,
        key=lambda item: item.starts_on,
    )
    roster = {item.teacher.id: item.teacher for item in schedule.totals}
    roster.update((teacher.id, teacher) for teacher in inputs.eligible_teachers())
    counts = Counter()
    for item in schedule.weeks:
        for day in item.days:
            for post in day.posts:
                for teacher in post.teachers:
                    counts[teacher.id] += 1
    schedule.totals = [DutyTotal(teacher=teacher, assignments=counts[teacher.id]) for teacher in roster.values()]
    schedule.overrides = [overrides[current] for current in sorted(overrides)]
    return save_draft(db, saved, schedule)
