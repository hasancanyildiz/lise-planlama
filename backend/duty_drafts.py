from collections import Counter, defaultdict
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, time, timedelta
import json
from pathlib import Path
from typing import Annotated
import unicodedata

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, Field
from sqlalchemy import select

from accounts import Database, require_management, require_app_header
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
from models import (
    DutyDay, DutyDraft, DutyPlace, LessonSlot, SchoolTerm, Teacher, TeacherDayPreference,
    TeacherDutyWeekday, TeacherSlotPreference,
)
from school_calendar import DEFAULT_LESSON_PERIODS, get_term, term_slots, weekdays


router = APIRouter(prefix="/api/terms", dependencies=[Depends(require_management)])
write_access = [Depends(require_app_header)]
Identifier = Annotated[int, Field(ge=1, le=2_147_483_647)]
REFERENCE_PATH = Path(__file__).with_name("data") / "duty_reference.local.json"


class DutyDraftRead(DutySchedule):
    generated_at: datetime
    revision: int


class ReferenceWeekInput(BaseModel):
    week_start: date | None = None
    revision: Identifier | None = None
    preserve_weeks: bool = False


class EmptyDraftInput(BaseModel):
    revision: Identifier | None = None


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
    allowed_days: dict[int, set[int]] = field(default_factory=dict)

    def weekday_allowed(self, teacher_id: int, weekday: int) -> bool:
        days = self.allowed_days.get(teacher_id)
        return days is None or weekday in days

    def eligible_teachers(self) -> list[DutyTeacher]:
        return [
            DutyTeacher(id=teacher.id, full_name=teacher.full_name)
            for teacher in self.teachers.values() if teacher.eligible_for_regular_duty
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
    teachers = db.scalars(select(Teacher).where(Teacher.deleted_at.is_(None))
                          .order_by(Teacher.id).with_for_update(read=True))
    ordered = sorted(teachers, key=lambda teacher: (teacher.full_name, teacher.id))
    allowed_days: dict[int, set[int]] = defaultdict(set)
    for teacher_id, weekday in db.execute(select(TeacherDutyWeekday.teacher_id, TeacherDutyWeekday.weekday)
                                          .where(TeacherDutyWeekday.term_id == term_id)):
        allowed_days[teacher_id].add(weekday)
    return DutyInputs(
        days=list_days(term_id, db),
        places=list_places(term_id, db),
        teachers={teacher.id: teacher for teacher in ordered},
        blocked=blocked,
        preferred_off=preferred_off,
        slots=slots,
        allowed_days=allowed_days,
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
    *,
    reference_week: bool = False,
) -> str | None:
    target = f"{teacher_name} · {day.date:%d.%m.%Y} · {post.place_name}"
    if teacher is None:
        return f"{target}: öğretmen kaydı bulunamadı."
    if teacher.is_deputy_principal:
        return f"{target}: bu kişi yalnızca nöbetçi müdür yardımcısı olarak atanabilir."
    if teacher.duty_exempt:
        return f"{target}: öğretmen nöbetten muaf."
    if not inputs.weekday_allowed(teacher.id, day.weekday):
        allowed = ", ".join(weekdays[weekday - 1] for weekday in sorted(inputs.allowed_days[teacher.id]))
        return f"{target}: öğretmen yalnızca şu günlerde nöbet tutabilir: {allowed}."
    if not term.start_date <= day.date <= term.end_date or day_rule is None or place is None:
        return f"{target}: tarih veya nöbet yeri güncel dönem ayarlarında bulunamadı."
    if (
        (day.start_time, day.end_time) != (day_rule.start_time, day_rule.end_time)
        or (not reference_week and len(post.teachers) != place.required_on(day.weekday))
    ):
        return f"{target}: nöbet saati veya gereken öğretmen sayısı değişmiş."
    if teacher.id in place.excluded_teacher_ids:
        return f"{target}: öğretmen bu nöbet yerine atanamaz."
    if teacher.id in unavailable_for_day(day_rule, inputs.blocked, inputs.slots):
        return f"{target}: öğretmen bu nöbet gününde veya saatinde uygun değil."
    return None


def week_rules(term: SchoolTerm, inputs: DutyInputs, schedule: DutySchedule, week: DutyWeek):
    if schedule.reference_week:
        return {
            day.date: DutyDayInput(weekday=day.weekday, start_time=day.start_time, end_time=day.end_time,
                                   deputy_principal=day.deputy_principal)
            for day in week.days
        }
    try:
        calendar = duty_calendar(term.start_date, term.end_date, inputs.days, schedule.overrides)
    except DutyConflict as error:
        raise HTTPException(422, str(error)) from error
    return dict(calendar.get(week.starts_on, []))


def check_draft_revision(saved: DutyDraft, revision: int | None) -> None:
    if revision is not None and saved.revision != revision:
        raise HTTPException(409, "Taslak değişmiş. Sayfayı yenileyip tekrar seçin.")


def duty_name_key(name: str) -> str:
    normalized = unicodedata.normalize("NFKD", name.casefold().replace("ı", "i"))
    return " ".join("".join(char for char in normalized if not unicodedata.combining(char)).split())


@router.post("/{term_id}/duty-draft/reference-week", dependencies=write_access)
def save_reference_week(term_id: int, data: ReferenceWeekInput, db: Database) -> DutyDraftRead:
    if not REFERENCE_PATH.is_file():
        raise HTTPException(404, "Bu kurulumda okulun başlangıç nöbet çizelgesi bulunmuyor.")
    reference = json.loads(REFERENCE_PATH.read_text(encoding="utf-8"))
    term = get_term(db, term_id, lock=True)
    monday = data.week_start or date.fromisoformat(reference["week_start"])
    if monday.weekday() != 0 or monday < term.start_date or (term.end_date - monday).days < 4:
        raise HTTPException(422, "Seçili dönemin içinde pazartesiden cumaya tamamı yer alan bir hafta seçin.")
    saved = db.get(DutyDraft, term_id)
    if (saved.revision if saved else None) != data.revision:
        raise HTTPException(409, "Taslak değişmiş. Sayfayı yenileyin.")
    previous = DutySchedule.model_validate(saved.schedule) if saved else DutySchedule(weeks=[], totals=[])
    if not data.preserve_weeks and any(week.edit_revision for week in previous.weeks):
        raise HTTPException(409, "PDF örneğini seçili haftaya uygulamak için Nöbet Taslağı ekranını kullanın.")

    inputs = load_inputs(db, term_id)
    by_name = {}
    for teacher in inputs.teachers.values():
        if not teacher.eligible_for_regular_duty:
            continue
        by_name.setdefault(duty_name_key(teacher.full_name), []).append(teacher)
    reference_names = {name for days in reference["places"].values() for names in days for name in names}
    missing = sorted(name for name in reference_names if len(by_name.get(duty_name_key(name), [])) != 1)
    if missing:
        raise HTTPException(422, "Öğretmenler ekranında bu isimleri tek bir kayıtla eşleştirin:\n" + "\n".join(missing))
    teachers = {name: by_name[duty_name_key(name)][0] for name in reference_names}
    if len({teacher.id for teacher in teachers.values()}) != len(teachers):
        raise HTTPException(422, "Çizelgedeki bazı isimler aynı öğretmen kaydıyla eşleşiyor.")
    for place_name, days in reference["places"].items():
        for weekday, names in enumerate(days, start=1):
            for name in names:
                if not inputs.weekday_allowed(teachers[name].id, weekday):
                    raise HTTPException(422, f"{weekdays[weekday - 1]} · {place_name}: {name} için bu gün seçili değil.")

    places = {duty_name_key(place.name): place for place in inputs.places}
    new_places: dict[str, DutyPlace] = {}
    sample_places = {duty_name_key(name): days for name, days in reference["places"].items()}
    for key, place in places.items():
        sample = sample_places.get(key, [[] for _ in range(5)])
        for weekday, assignments in enumerate(sample, start=1):
            required = place.required_on(weekday)
            if len(assignments) != required:
                raise HTTPException(422, f"{weekdays[weekday - 1]} · {place.name}: Tam {required} öğretmen gerekiyor, "
                                          f"örnekte {len(assignments)} kişi var.")
    for name, days in reference["places"].items():
        if duty_name_key(name) not in places:
            default = max(1, max(map(len, days)))
            place = DutyPlace(term_id=term_id, name=name, required_teachers=default,
                              weekday_requirements={str(day): len(names) for day, names in enumerate(days, 1)
                                                    if len(names) != default})
            db.add(place)
            new_places[name] = place
    db.flush()
    place_ids = {name: place.id for name, place in new_places.items()}
    place_ids.update({name: places[duty_name_key(name)].id for name in reference["places"] if name not in new_places})
    configured_days = {day.weekday: day for day in db.scalars(select(DutyDay).where(DutyDay.term_id == term_id))}
    slots = term_slots(db, term_id)
    days = []
    for offset, deputy in enumerate(reference["deputies"]):
        weekday = offset + 1
        configured = configured_days.get(weekday)
        weekday_slots = [slot for slot in slots if slot.weekday == weekday]
        if configured is not None:
            start, end = configured.start_time, configured.end_time
        else:
            start = min((slot.start_time for slot in weekday_slots), default=DEFAULT_LESSON_PERIODS[0][0])
            end = max((slot.end_time for slot in weekday_slots), default=DEFAULT_LESSON_PERIODS[-1][1])
            db.add(DutyDay(term_id=term_id, weekday=weekday, start_time=start, end_time=end, deputy_principal=deputy))
        posts = [
            DutyPost(place_id=place_ids[name], place_name=name, teachers=[
                DutyAssignment(id=teachers[teacher].id, full_name=teachers[teacher].full_name)
                for teacher in assignments[offset]
            ], required_teachers=len(assignments[offset]))
            for name, assignments in reference["places"].items()
        ]
        days.append(ScheduledDay(date=monday + timedelta(days=offset), weekday=weekday, start_time=start,
                                 end_time=end, deputy_principal=deputy, posts=posts))
    totals = [DutyTotal(teacher=DutyTeacher(id=teacher.id, full_name=teacher.full_name), assignments=1)
              for teacher in sorted(teachers.values(), key=lambda item: item.full_name)]
    notes = reference.get("duties", [])
    week = DutyWeek(starts_on=monday, partial=False, days=days, duty_notes=notes)
    schedule = DutySchedule(weeks=[week], totals=totals, reference_week=True, duty_notes=notes)
    if data.preserve_weeks:
        prior_week = next((item for item in previous.weeks if item.starts_on == monday), None)
        week.edit_revision = max(prior_week.edit_revision if prior_week else 0, saved.revision if saved else 0) + 1
        remaining = [item for item in previous.weeks if item.starts_on != monday]
        if previous.reference_week:
            configured_counts = {place.id: place.required_teachers for place in inputs.places}
            for existing in remaining:
                existing.duty_notes = existing.duty_notes or previous.duty_notes
                for day in existing.days:
                    for post in day.posts:
                        post.required_teachers = post.required_teachers or len(post.teachers) or configured_counts.get(post.place_id, 1)
        schedule.weeks = sorted([*remaining, week], key=lambda item: item.starts_on)
        schedule.reference_week = False
        schedule.duty_notes = previous.duty_notes
        schedule.overrides = [item for item in previous.overrides if not monday <= item.date <= monday + timedelta(days=6)]
        counts = Counter(teacher.id for part in schedule.weeks for day in part.days
                         for post in day.posts for teacher in post.teachers)
        roster = {teacher.id: teacher for teacher in inputs.eligible_teachers()}
        schedule.totals = [DutyTotal(teacher=teacher, assignments=counts[teacher.id]) for teacher in roster.values()]
    if saved is None:
        saved = DutyDraft(term_id=term_id)
        db.add(saved)
    saved.generated_at = datetime.now(UTC)
    return save_draft(db, saved, schedule)


@router.get("/{term_id}/duty-draft")
def get_duty_draft(term_id: int, db: Database, response: Response) -> DutyDraftRead | None:
    response.headers["Cache-Control"] = "no-store"
    get_term(db, term_id)
    saved = db.get(DutyDraft, term_id)
    if saved is None:
        return None
    return draft_view(saved)


@router.post("/{term_id}/duty-draft/empty", dependencies=write_access)
def empty_duty_draft(term_id: int, data: EmptyDraftInput, db: Database) -> DutyDraftRead:
    term = get_term(db, term_id, lock=True)
    saved = db.get(DutyDraft, term_id)
    if data.revision != (saved.revision if saved else None):
        raise HTTPException(409, "Taslak değişmiş. Sayfayı yenileyip tekrar deneyin.")
    if saved:
        schedule = DutySchedule.model_validate(saved.schedule)
        if any(week.edit_revision for week in schedule.weeks):
            raise HTTPException(409, "Kayıtlı haftaları tek tek açıp temizleyin.")
        for week in schedule.weeks:
            for day in week.days:
                day.deputy_principal = None
                for post in day.posts:
                    post.teachers.clear()
        schedule.totals.clear()
    else:
        inputs = load_inputs(db, term_id)
        if not inputs.places:
            raise HTTPException(422, "Önce en az bir nöbet yeri ekleyin.")
        rules = inputs.days
        if not rules:
            by_day: dict[int, list[LessonSlot]] = {}
            for slot in term_slots(db, term_id):
                by_day.setdefault(slot.weekday, []).append(slot)
            rules = [
                DutyDayInput(weekday=day, start_time=min(slot.start_time for slot in slots),
                             end_time=max(slot.end_time for slot in slots))
                for day, slots in sorted(by_day.items())
            ]
        try:
            calendar = duty_calendar(term.start_date, term.end_date, rules)
        except DutyConflict as error:
            raise HTTPException(422, str(error)) from error
        if not calendar:
            raise HTTPException(422, "Önce nöbet günlerini veya okul takvimini tanımlayın.")
        weeks = [
            DutyWeek(starts_on=monday, partial=len(dates) < len(rules), days=[
                ScheduledDay(
                    date=current, weekday=rule.weekday, start_time=rule.start_time, end_time=rule.end_time,
                    deputy_principal=None, posts=[
                        DutyPost(place_id=place.id, place_name=place.name, teachers=[],
                                 required_teachers=place.required_on(rule.weekday)) for place in inputs.places
                    ],
                ) for current, rule in dates
            ]) for monday, dates in calendar.items()
        ]
        schedule = DutySchedule(weeks=weeks, totals=[])
        saved = DutyDraft(term_id=term_id)
        db.add(saved)
    saved.generated_at = datetime.now(UTC)
    return save_draft(db, saved, schedule)


@router.post("/{term_id}/duty-draft", dependencies=write_access)
def generate_duty_draft(term_id: int, db: Database) -> DutyDraftRead:
    term = get_term(db, term_id, lock=True)
    saved = db.get(DutyDraft, term_id)
    previous = DutySchedule.model_validate(saved.schedule) if saved else DutySchedule(weeks=[], totals=[])
    if previous.reference_week:
        raise HTTPException(409, "Bu taslak tek haftalık bir kaynak çizelge. Bu Haftayı Yeniden Yükle düğmesini kullanın.")
    if any(week.edit_revision for week in previous.weeks):
        raise HTTPException(409, "Hafta bazında kaydedilen taslaklar var. Nöbet Taslağı ekranında ilgili haftayı açın.")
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
    restricted = {(teacher_id, day.weekday) for teacher_id, allowed in inputs.allowed_days.items()
                  for day in inputs.days if day.weekday not in allowed}
    try:
        return build_schedule(
            start, end, inputs.days, inputs.places, inputs.eligible_teachers(),
            inputs.blocked | restricted, inputs.preferred_off, slots=inputs.slots, **options,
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
            day_rules.get(day.date), places.get(post.place_id), inputs, reference_week=schedule.reference_week,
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
    if not schedule.reference_week and sum(day_date not in cancelled for day_date in rules) >= len(inputs.days):
        raise HTTPException(422, "Tam haftada her öğretmen bir kez nöbet tutar. İki öğretmenin nöbetini takas edin.")
    if day.cancelled or day.date in cancelled:
        raise HTTPException(422, "İptal edilen günde atama yapılamaz.")
    if any(teacher.id == data.teacher_id for item in week.days for duty in item.posts for teacher in duty.teachers):
        raise HTTPException(409, "Seçilen öğretmenin bu hafta zaten nöbeti var. Atamaları takas edin.")
    teacher = inputs.teachers.get(data.teacher_id)
    place = next((item for item in inputs.places if item.id == post.place_id), None)
    if teacher is None:
        raise HTTPException(422, "Seçilen öğretmen bulunamadı.")
    issue = destination_issue(teacher, teacher.full_name, term, day, post, rules.get(day.date), place, inputs,
                              reference_week=schedule.reference_week)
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
    if schedule.reference_week:
        raise HTTPException(422, "Kaynak haftada özel gün yerine öğretmen atamalarını düzenleyin.")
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
