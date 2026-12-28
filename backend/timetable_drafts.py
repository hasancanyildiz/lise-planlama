from collections import Counter
from datetime import UTC, datetime
from typing import Annotated, Literal

from fastapi import APIRouter, Body, Depends, HTTPException, Response
from pydantic import BaseModel, Field
from sqlalchemy import func, select

from accounts import Database, require_management, require_app_header
from models import TeacherAvailabilityConfirmation, TimetableDraft, TimetablePublication
from school_calendar import SlotRead, get_term, weekdays
from timetable_demo import generate_demo_schedule
from timetable_edits import Identifier, MoveLesson, PlacementKey, StaleTimetable, SwapLessons, edit_timetable, validate_timetable_placements
from timetable_edits import current_schedule_placements
from timetable_preflight import TimetableInputs, load_timetable_inputs
from timetable_solver import (
    TimetableConflict, TimetablePlacement, TimetableSchedule, generate_timetable, summarize,
    unmet_preferences_for_placements,
)


router = APIRouter(prefix="/api/terms", dependencies=[Depends(require_management)])
write_access = [Depends(require_app_header)]


@router.get("/timetable-demo")
def demo_timetable() -> TimetableSchedule:
    try:
        return generate_demo_schedule()
    except TimetableConflict as error:
        raise HTTPException(422, str(error)) from error
    except TimeoutError as error:
        raise HTTPException(503, str(error)) from error


class TimetableDraftRead(TimetableSchedule):
    generated_at: datetime
    edited_at: datetime | None
    revision: int


class ManualLesson(BaseModel):
    id: int
    name: str
    section_id: int
    section_name: str
    teacher_ids: tuple[int, ...]
    teacher_names: list[str]
    weekly_hours: int
    placed_hours: int


class TeacherPlanningView(BaseModel):
    revision: int
    slots: list[SlotRead]
    unavailable_slot_ids: list[int]
    preferred_slot_ids: list[int]
    preferred_days_off: list[int]
    placements: list[TimetablePlacement]
    fixed_slot_ids: list[int]
    lessons: list[ManualLesson]
    obsolete_placements: int


class ManualRevisionInput(BaseModel):
    revision: int = Field(ge=0)


class ManualSlotInput(ManualRevisionInput):
    lesson_id: Identifier | None
    fixed: bool = True


class ClearTeacherAssignments(ManualRevisionInput):
    expected_assignments: dict[Identifier, tuple[Identifier, ...]]


class RemoveInvalidPlacement(PlacementKey):
    revision: Identifier


class InvalidPlacement(PlacementKey):
    label: str
    reason: str
    kind: Literal["lesson", "calendar", "assignment", "availability"]


class GenerationReadiness(BaseModel):
    teacher_count: int
    missing_teachers: list[str]
    invalid_placements: list[InvalidPlacement]
    automatic_conflicts: list[InvalidPlacement]
    validation_issue: str | None = None


def draft_view(draft: TimetableDraft) -> TimetableDraftRead:
    return TimetableDraftRead(
        generated_at=draft.generated_at, edited_at=draft.edited_at,
        revision=draft.revision, **stored_schedule(draft).model_dump(),
    )


def write_draft_schedule(db: Database, draft: TimetableDraft, schedule: TimetableSchedule) -> None:
    with db.no_autoflush:
        floor = get_term(db, draft.term_id).timetable_draft_revision_floor
    draft.revision = max(draft.revision or 0, floor) + 1
    draft.schedule = schedule.model_dump(mode="json")


def save_draft(db: Database, draft: TimetableDraft, schedule: TimetableSchedule) -> TimetableDraftRead:
    write_draft_schedule(db, draft, schedule)
    result = draft_view(draft)
    db.commit()
    return result


def active_pairs(inputs: TimetableInputs, draft: TimetableDraft | None) -> tuple[set[tuple[int, int]], int]:
    if draft is None:
        return set(), 0
    placements = TimetableSchedule.model_validate(draft.schedule).placements
    slots = {slot.id for slot in inputs.slots}
    lesson_ids = {
        lesson.id for lesson in inputs.lessons
        if lesson.teacher_ids and all(id_ in inputs.teachers for id_ in lesson.teacher_ids)
    }
    selected = {(item.lesson_id, item.slot_id) for item in placements if item.slot_id in slots and item.lesson_id in lesson_ids}
    return selected, len(placements) - len(selected)


def teacher_planning_view(
    inputs: TimetableInputs, draft: TimetableDraft | None, teacher_id: int, revision_floor: int = 0,
) -> TeacherPlanningView:
    if teacher_id not in inputs.teachers:
        raise HTTPException(404, "Öğretmen bulunamadı.")
    selected, obsolete = active_pairs(inputs, draft)
    schedule = summarize(inputs, selected)
    placements = [item for item in schedule.placements if teacher_id in item.teacher_ids]
    fixed = fixed_pairs_for_draft(draft, selected)
    counts = Counter(lesson_id for lesson_id, _ in selected)
    sections = {item.id: item.name for item in inputs.sections}
    available = {slot.id for slot in inputs.available_slots(teacher_id)}
    preferred = inputs.slot_preferences.get(teacher_id, {})
    return TeacherPlanningView(
        revision=draft.revision if draft else revision_floor,
        slots=schedule.slots,
        unavailable_slot_ids=[slot.id for slot in inputs.slots if slot.id not in available],
        preferred_slot_ids=[slot.id for slot in inputs.slots if slot.id in available and preferred.get(slot.id) == "preferred"],
        preferred_days_off=sorted(
            day for day, rule in inputs.day_preferences.get(teacher_id, {}).items() if rule == "preferred"
        ),
        placements=placements,
        fixed_slot_ids=[item.slot_id for item in placements if (item.lesson_id, item.slot_id) in fixed],
        lessons=[
            ManualLesson(
                id=lesson.id, name=lesson.name, section_id=lesson.section_id, section_name=sections[lesson.section_id],
                teacher_ids=lesson.teacher_ids,
                teacher_names=[inputs.teachers[id_].full_name for id_ in lesson.teacher_ids],
                weekly_hours=lesson.weekly_hours, placed_hours=counts[lesson.id],
            )
            for lesson in inputs.lessons
        ],
        obsolete_placements=obsolete,
    )


@router.get("/{term_id}/timetable/teachers/{teacher_id}")
def read_teacher_planning(term_id: int, teacher_id: int, db: Database, response: Response) -> TeacherPlanningView:
    response.headers["Cache-Control"] = "no-store"
    term = get_term(db, term_id)
    inputs = load_timetable_inputs(db, term_id, extra_teacher_id=teacher_id)
    return teacher_planning_view(inputs, db.get(TimetableDraft, term_id), teacher_id, term.timetable_draft_revision_floor)


def load_manual_edit(
    term_id: int, teacher_id: int, revision: int, db: Database, *, update_assignments: bool = False,
) -> tuple[TimetableInputs, TimetableDraft | None]:
    term = get_term(db, term_id, lock=True)
    draft = db.get(TimetableDraft, term_id)
    if revision != (draft.revision if draft else term.timetable_draft_revision_floor):
        raise HTTPException(409, "Taslak değişti. Programı yenileyip tekrar deneyin.")
    inputs = load_timetable_inputs(db, term_id, lock_sources=True, extra_teacher_id=teacher_id,
                                   update_assignments=update_assignments)
    if teacher_id not in inputs.teachers:
        raise HTTPException(404, "Öğretmen bulunamadı.")
    if draft and invalid_fixed_placements(inputs, stored_schedule(draft)):
        raise HTTPException(409, "Önce Ders programı ekranındaki geçersiz sabit yerleşimleri kaldırın.")
    return inputs, draft


@router.put("/{term_id}/timetable/teachers/{teacher_id}/slots/{slot_id}", dependencies=write_access)
def save_teacher_slot(
    term_id: int, teacher_id: int, slot_id: int, data: ManualSlotInput, db: Database,
) -> TeacherPlanningView:
    inputs, draft = load_manual_edit(term_id, teacher_id, data.revision, db)
    if not any(slot.id == slot_id for slot in inputs.slots):
        raise HTTPException(404, "Ders saati bu döneme ait değil.")
    lessons = {lesson.id: lesson for lesson in inputs.lessons}
    selected, _ = active_pairs(inputs, draft)
    existing = {pair for pair in selected if pair[1] == slot_id and teacher_id in lessons[pair[0]].teacher_ids}
    selected.difference_update(existing)
    fixed = fixed_pairs_for_draft(draft, selected | existing)
    fixed.difference_update(existing)
    if data.lesson_id is not None:
        lesson = lessons.get(data.lesson_id)
        if lesson is None or teacher_id not in lesson.teacher_ids:
            raise HTTPException(422, "Önce dersi bu öğretmene atayın.")
        selected.add((data.lesson_id, slot_id))
        if data.fixed:
            fixed.add((data.lesson_id, slot_id))
        try:
            validate_timetable_placements(inputs, selected, complete=False)
        except TimetableConflict as error:
            raise HTTPException(422, str(error)) from error
    elif not existing:
        return teacher_planning_view(inputs, draft, teacher_id, data.revision)

    return save_teacher_planning(term_id, teacher_id, inputs, draft, selected, fixed, db)


@router.put("/{term_id}/timetable/teachers/{teacher_id}/reset", dependencies=write_access)
def reset_teacher_placements(
    term_id: int, teacher_id: int, data: ManualRevisionInput, db: Database,
) -> TeacherPlanningView:
    inputs, draft = load_manual_edit(term_id, teacher_id, data.revision, db)
    selected, _ = active_pairs(inputs, draft)
    own_lessons = {lesson.id for lesson in inputs.lessons if teacher_id in lesson.teacher_ids}
    remaining = {pair for pair in selected if pair[0] not in own_lessons}
    if remaining == selected:
        return teacher_planning_view(inputs, draft, teacher_id, data.revision)
    fixed = fixed_pairs_for_draft(draft, selected) - (selected - remaining)
    return save_teacher_planning(term_id, teacher_id, inputs, draft, remaining, fixed, db)


@router.put("/{term_id}/timetable/teachers/{teacher_id}/assignments/clear", dependencies=write_access)
def clear_teacher_assignments(
    term_id: int, teacher_id: int, data: ClearTeacherAssignments, db: Database,
) -> TeacherPlanningView:
    inputs, draft = load_manual_edit(term_id, teacher_id, data.revision, db, update_assignments=True)
    assigned = {lesson.id: lesson for lesson in inputs.lessons if teacher_id in lesson.teacher_ids}
    if data.expected_assignments != {id_: lesson.teacher_ids for id_, lesson in assigned.items()}:
        raise HTTPException(409, "Ders atamaları değişti. Programı yenileyip tekrar deneyin.")
    if not assigned:
        return teacher_planning_view(inputs, draft, teacher_id, data.revision)

    selected, _ = active_pairs(inputs, draft)
    fixed = fixed_pairs_for_draft(draft, selected)
    affected_fixed = sorted((lesson_id, slot_id) for lesson_id, slot_id in fixed if lesson_id in assigned)
    if affected_fixed:
        slots = {slot.id: slot for slot in inputs.slots}
        sections = {section.id: section.name for section in inputs.sections}
        labels = []
        for lesson_id, slot_id in affected_fixed:
            lesson, slot = assigned[lesson_id], slots[slot_id]
            labels.append(f"{sections[lesson.section_id]} · {lesson.name} · {weekdays[slot.weekday - 1]} {slot.period_number}. ders")
        raise HTTPException(409, "Önce şu ders saatlerinin sabitlemesini kaldırın: " + "; ".join(labels))

    for lesson in assigned.values():
        remaining_teachers = tuple(id_ for id_ in lesson.teacher_ids if id_ != teacher_id)
        lesson.teacher_id, lesson.co_teacher_id, lesson.third_teacher_id = (remaining_teachers + (None, None, None))[:3]

    if draft is not None:
        remaining = {pair for pair in selected if pair[0] not in assigned or assigned[pair[0]].teacher_ids}
        return save_teacher_planning(term_id, teacher_id, inputs, draft, remaining, fixed, db)

    result = teacher_planning_view(inputs, None, teacher_id, data.revision)
    db.commit()
    return result


def save_teacher_planning(
    term_id: int, teacher_id: int, inputs: TimetableInputs, draft: TimetableDraft | None,
    selected: set[tuple[int, int]], fixed: set[tuple[int, int]], db: Database,
) -> TeacherPlanningView:
    schedule = summarize(inputs, selected)
    counts = Counter(lesson_id for lesson_id, _ in selected)
    schedule.remaining_hours = sum(max(0, lesson.weekly_hours - counts[lesson.id]) for lesson in inputs.lessons)
    schedule.manual = schedule.remaining_hours > 0
    schedule.fixed_placements = sorted(fixed & selected)
    now = datetime.now(UTC)
    if draft is None:
        draft = TimetableDraft(term_id=term_id, generated_at=now)
        db.add(draft)
    draft.edited_at = now
    # Build the response before closing the database transaction.
    write_draft_schedule(db, draft, schedule)
    result = teacher_planning_view(inputs, draft, teacher_id)
    db.commit()
    return result


def fixed_pairs_for_draft(draft: TimetableDraft | None, current: set[tuple[int, int]]) -> set[tuple[int, int]]:
    return set(stored_schedule(draft).fixed_placements) & current if draft else set()


def stored_schedule(draft: TimetableDraft) -> TimetableSchedule:
    schedule = TimetableSchedule.model_validate(draft.schedule)
    if "fixed_placements" not in draft.schedule and schedule.manual:
        schedule.fixed_placements = [(item.lesson_id, item.slot_id) for item in schedule.placements]
    return schedule


def placement_conflicts(
    inputs: TimetableInputs, schedule: TimetableSchedule, *, include_automatic: bool = False,
) -> list[InvalidPlacement]:
    lessons = {lesson.id: lesson for lesson in inputs.lessons}
    slots = {slot.id: slot for slot in inputs.slots}
    old_slots = {slot.id: slot for slot in schedule.slots}
    old_placements = {(item.lesson_id, item.slot_id): item for item in schedule.placements}
    available = {id_: {slot.id for slot in inputs.available_slots(id_)} for id_ in inputs.teachers}
    invalid = []
    pairs = set(schedule.fixed_placements)
    if include_automatic:
        pairs.update(old_placements)
    for lesson_id, slot_id in sorted(pairs):
        old = old_placements.get((lesson_id, slot_id))
        lesson = lessons.get(lesson_id)
        slot = slots.get(slot_id)
        old_slot = old_slots.get(slot_id)
        label = f"{old.section_name} · {old.lesson_name} · {old.teacher_label}" if old else f"Ders kaydı #{lesson_id}"
        if old_slot:
            label += (
                f" · {weekdays[old_slot.weekday - 1]}, {old_slot.period_number}. ders "
                f"({old_slot.start_time:%H:%M}–{old_slot.end_time:%H:%M})"
            )
        if old is None or lesson is None:
            kind = "lesson"
            reason = "Ders veya şube artık kullanılabilir değil."
        elif slot is None or SlotRead.model_validate(slot) != old_slot:
            kind = "calendar"
            reason = "Takvimdeki ders saati silinmiş veya değişmiş."
        elif (old.section_id != lesson.section_id or old.teacher_ids != lesson.teacher_ids
              or any(id_ not in inputs.teachers for id_ in lesson.teacher_ids)):
            kind = "assignment"
            reason = "Şube veya öğretmen ataması değişmiş."
        else:
            unavailable = [inputs.teachers[id_].full_name for id_ in lesson.teacher_ids if slot_id not in available[id_]]
            if not unavailable:
                continue
            kind = "availability"
            reason = f"Bu saatte uygun olmayan öğretmenler: {', '.join(unavailable)}."
        invalid.append(InvalidPlacement(lesson_id=lesson_id, slot_id=slot_id, label=label, reason=reason, kind=kind))
    return invalid


def invalid_fixed_placements(inputs: TimetableInputs, schedule: TimetableSchedule) -> list[InvalidPlacement]:
    return placement_conflicts(inputs, schedule)


def generation_readiness(
    db: Database, term_id: int, inputs: TimetableInputs, schedule: TimetableSchedule | None,
) -> GenerationReadiness:
    teacher_ids = list(inputs.teachers)
    confirmations = dict(db.execute(select(
        TeacherAvailabilityConfirmation.teacher_id, TeacherAvailabilityConfirmation.fingerprint,
    ).where(
        TeacherAvailabilityConfirmation.term_id == term_id,
        TeacherAvailabilityConfirmation.teacher_id.in_(teacher_ids),
    )).all()) if teacher_ids else {}
    conflicts = placement_conflicts(inputs, schedule, include_automatic=True) if schedule else []
    fixed = set(schedule.fixed_placements) if schedule else set()
    issue = None
    if schedule and not conflicts:
        try:
            selected = current_schedule_placements(inputs, schedule, require_ready=False)
            validate_timetable_placements(inputs, selected, complete=not schedule.manual)
        except (StaleTimetable, TimetableConflict) as error:
            issue = str(error)
    return GenerationReadiness(
        teacher_count=len(teacher_ids),
        missing_teachers=[teacher.full_name for id_, teacher in inputs.teachers.items()
                          if confirmations.get(id_) != inputs.availability_fingerprint(id_)],
        invalid_placements=[item for item in conflicts if item.pair() in fixed],
        automatic_conflicts=[item for item in conflicts if item.pair() not in fixed],
        validation_issue=issue,
    )


@router.get("/{term_id}/timetable/draft/readiness")
def read_generation_readiness(term_id: int, db: Database, response: Response) -> GenerationReadiness:
    response.headers["Cache-Control"] = "no-store"
    get_term(db, term_id)
    draft = db.get(TimetableDraft, term_id)
    return generation_readiness(db, term_id, load_timetable_inputs(db, term_id),
                                stored_schedule(draft) if draft else None)


@router.put("/{term_id}/timetable/draft/invalid-placement", dependencies=write_access)
def remove_invalid_placement(term_id: int, data: RemoveInvalidPlacement, db: Database) -> TimetableDraftRead:
    get_term(db, term_id, lock=True)
    draft = db.get(TimetableDraft, term_id)
    if draft is None or draft.revision != data.revision:
        raise HTTPException(409, "Taslak değişmiş. Programı yenileyip tekrar deneyin.")
    inputs = load_timetable_inputs(db, term_id, lock_sources=True)
    schedule = stored_schedule(draft)
    invalid = {item.pair() for item in placement_conflicts(inputs, schedule, include_automatic=True)}
    if data.pair() not in invalid:
        raise HTTPException(409, "Bu yerleşim artık geçersiz olarak işaretli değil. Kontrolü yenileyin.")
    schedule.fixed_placements = [pair for pair in schedule.fixed_placements if pair != data.pair()]
    schedule.placements = [item for item in schedule.placements
                           if (item.lesson_id, item.slot_id) != data.pair()]
    # Keep other saved entries, including stale entries still awaiting admin review.
    schedule.manual = True
    schedule.optimal = False
    lesson_ids = {
        lesson.id for lesson in inputs.lessons
        if lesson.teacher_ids and all(id_ in inputs.teachers for id_ in lesson.teacher_ids)
    }
    slot_ids = {slot.id for slot in inputs.slots}
    valid = {(item.lesson_id, item.slot_id) for item in schedule.placements
             if item.lesson_id in lesson_ids and item.slot_id in slot_ids
             and (item.lesson_id, item.slot_id) not in invalid}
    summary = summarize(inputs, valid)
    schedule.unmet_preferences = summary.unmet_preferences
    schedule.teacher_gaps = summary.teacher_gaps
    schedule.section_gaps = summary.section_gaps
    counts = Counter(lesson_id for lesson_id, _ in valid)
    schedule.remaining_hours = sum(max(0, lesson.weekly_hours - counts[lesson.id]) for lesson in inputs.lessons)
    draft.edited_at = datetime.now(UTC)
    return save_draft(db, draft, schedule)


@router.get("/{term_id}/timetable/draft/move-options")
def timetable_move_options(
    term_id: int, lesson_id: Identifier, slot_id: Identifier, revision: Identifier,
    db: Database, response: Response,
) -> list[SlotRead]:
    response.headers["Cache-Control"] = "no-store"
    get_term(db, term_id)
    draft = db.get(TimetableDraft, term_id)
    if draft is None or draft.revision != revision:
        raise HTTPException(409, "Taslak değişmiş. Kontrolü yenileyip tekrar deneyin.")
    schedule = stored_schedule(draft)
    inputs = load_timetable_inputs(db, term_id)
    source = (lesson_id, slot_id)
    try:
        selected = current_schedule_placements(inputs, schedule, require_ready=not schedule.manual)
    except (StaleTimetable, TimetableConflict) as error:
        raise HTTPException(409, str(error)) from error
    if source not in selected or source in set(schedule.fixed_placements):
        raise HTTPException(409, "Bu ders yerleşimi taşınamıyor. Taslağı kontrol edin.")
    remaining = selected - {source}
    options = []
    for slot in inputs.slots:
        target = (lesson_id, slot.id)
        if target == source or target in remaining:
            continue
        try:
            validate_timetable_placements(inputs, remaining | {target}, complete=not schedule.manual)
        except TimetableConflict:
            continue
        options.append(SlotRead.model_validate(slot))
    return options


@router.get("/{term_id}/timetable/draft")
def read_timetable_draft(term_id: int, db: Database, response: Response) -> TimetableDraftRead | None:
    response.headers["Cache-Control"] = "no-store"
    get_term(db, term_id)
    draft = db.get(TimetableDraft, term_id)
    if draft is None:
        return None
    view = draft_view(draft)
    inputs = load_timetable_inputs(db, term_id)
    view.unmet_preferences = unmet_preferences_for_placements(inputs, view.placements)
    return view


@router.post("/{term_id}/timetable/draft", dependencies=write_access)
def generate_timetable_draft(term_id: int, db: Database) -> TimetableDraftRead:
    get_term(db, term_id, lock=True)
    draft = db.get(TimetableDraft, term_id)
    inputs = load_timetable_inputs(db, term_id, lock_sources=True)
    existing_schedule = stored_schedule(draft) if draft else None
    readiness = generation_readiness(db, term_id, inputs, existing_schedule)
    if readiness.invalid_placements:
        details = "\n".join(f"{item.label} · {item.reason}" for item in readiness.invalid_placements)
        raise HTTPException(409, f"Geçersiz sabit yerleşimleri kaldırın:\n{details}")
    if readiness.missing_teachers:
        names = ", ".join(readiness.missing_teachers)
        raise HTTPException(409, f"Otomatik taslak için öğretmen uygunluklarını onaylayın: {names}.")
    fixed_pairs = set(existing_schedule.fixed_placements) if existing_schedule else set()
    try:
        if fixed_pairs:
            validate_timetable_placements(inputs, fixed_pairs, complete=False)
        schedule = generate_timetable(inputs, fixed_pairs)
    except TimetableConflict as error:
        raise HTTPException(status_code=422, detail=str(error)) from error
    except TimeoutError as error:
        raise HTTPException(status_code=503, detail=str(error)) from error

    if draft is None:
        draft = TimetableDraft(term_id=term_id)
        db.add(draft)
    draft.generated_at = datetime.now(UTC)
    draft.edited_at = None
    return save_draft(db, draft, schedule)


@router.delete("/{term_id}/timetable/draft", status_code=204, dependencies=write_access)
def delete_timetable_draft(term_id: int, data: ManualRevisionInput, db: Database) -> None:
    term = get_term(db, term_id, lock=True)
    draft = db.get(TimetableDraft, term_id)
    if draft is None or draft.revision != data.revision:
        raise HTTPException(409, "Taslak değişti. Güncel taslağı kontrol edip yeniden deneyin.")
    published_revision = db.scalar(select(func.max(TimetablePublication.draft_revision))
                                   .where(TimetablePublication.term_id == term_id)) or 0
    term.timetable_draft_revision_floor = max(term.timetable_draft_revision_floor, draft.revision, published_revision) + 1
    db.delete(draft)
    db.commit()


@router.put("/{term_id}/timetable/draft/placements", dependencies=write_access)
def update_timetable_placements(
    term_id: int,
    data: Annotated[MoveLesson | SwapLessons, Body(discriminator="operation")],
    db: Database,
) -> TimetableDraftRead:
    get_term(db, term_id, lock=True)
    draft = db.get(TimetableDraft, term_id)
    if draft is None:
        raise HTTPException(404, "Önce bu dönem için bir ders taslağı üretin.")
    if draft.revision != data.revision:
        raise HTTPException(409, "Taslak değişmiş. Sayfayı yenileyip güncel programı kontrol edin.")

    inputs = load_timetable_inputs(db, term_id, lock_sources=True)
    current = stored_schedule(draft)
    if invalid_fixed_placements(inputs, current):
        raise HTTPException(409, "Önce Ders programı ekranındaki geçersiz sabit yerleşimleri kaldırın.")
    try:
        schedule = edit_timetable(inputs, current, data)
    except StaleTimetable as error:
        raise HTTPException(409, str(error)) from error
    except TimetableConflict as error:
        raise HTTPException(422, str(error)) from error
    draft.edited_at = datetime.now(UTC)
    return save_draft(db, draft, schedule)
