from collections import Counter, defaultdict
from typing import Annotated, Literal

from pydantic import BaseModel, Field

from school_calendar import SlotRead, weekdays
from timetable_preflight import TimetableInputs, check_timetable_inputs, consecutive_slot_runs
from timetable_solver import TimetableConflict, TimetableSchedule, summarize


Identifier = Annotated[int, Field(ge=1, le=2_147_483_647)]


class PlacementKey(BaseModel):
    lesson_id: Identifier
    slot_id: Identifier

    def pair(self) -> tuple[int, int]:
        return self.lesson_id, self.slot_id


class MoveLesson(BaseModel):
    operation: Literal["move"]
    revision: Identifier
    source: PlacementKey
    target_slot_id: Identifier


class SwapLessons(BaseModel):
    operation: Literal["swap"]
    revision: Identifier
    source: PlacementKey
    target: PlacementKey


class StaleTimetable(ValueError):
    pass


def validate_timetable_placements(
    inputs: TimetableInputs, selected: set[tuple[int, int]], *, complete: bool = True,
) -> None:
    slots = {slot.id: slot for slot in inputs.slots}
    lessons = {lesson.id: lesson for lesson in inputs.lessons}
    section_names = {section.id: section.name for section in inputs.sections}
    available = {
        teacher_id: {slot.id for slot in inputs.available_slots(teacher_id)}
        for teacher_id in inputs.teachers
    }
    weekly = Counter()
    daily = defaultdict(list)
    teacher_periods = set()
    section_periods = set()
    for lesson_id, slot_id in sorted(selected):
        lesson, slot = lessons.get(lesson_id), slots.get(slot_id)
        if lesson is None or slot is None:
            raise TimetableConflict("Taslakta bu döneme ait olmayan ders veya saat var.")
        if not lesson.teacher_ids or any(id_ not in inputs.teachers for id_ in lesson.teacher_ids):
            raise TimetableConflict(f"{lesson.name}: Önce derse öğretmen atayın.")
        section_name = section_names[lesson.section_id]
        when = f"{weekdays[slot.weekday - 1]} · {slot.period_number}. ders"
        for teacher_id in lesson.teacher_ids:
            teacher_name = inputs.teachers[teacher_id].full_name
            day_rule = inputs.day_preferences.get(teacher_id, {}).get(slot.weekday)
            if day_rule == "required":
                raise TimetableConflict(f"{teacher_name} için {weekdays[slot.weekday - 1]} zorunlu boş gün.")
            if slot_id not in available[teacher_id]:
                raise TimetableConflict(f"{teacher_name} bu saatte uygun değil ({when}).")
            teacher_key = (teacher_id, slot_id)
            if teacher_key in teacher_periods:
                raise TimetableConflict(f"{when} · {teacher_name} aynı saatte iki derse giremez.")
            teacher_periods.add(teacher_key)
        section_key = (lesson.section_id, slot_id)
        if section_key in section_periods:
            raise TimetableConflict(f"{when} · {section_name} şubesinde zaten ders var.")
        section_periods.add(section_key)
        weekly[lesson_id] += 1
        daily[lesson_id, slot.weekday].append(slot)

    for lesson in inputs.lessons:
        if weekly[lesson.id] > lesson.weekly_hours or (complete and weekly[lesson.id] != lesson.weekly_hours):
            raise TimetableConflict(
                f"{section_names[lesson.section_id]} · {lesson.name} haftada {lesson.weekly_hours} saat olmalı."
            )
    for (lesson_id, weekday), day_slots in daily.items():
        lesson = lessons[lesson_id]
        name = f"{section_names[lesson.section_id]} · {lesson.name} · {weekdays[weekday - 1]}"
        if len(day_slots) > lesson.daily_limit:
            raise TimetableConflict(f"{name} için günlük sınır {lesson.daily_limit} ders saati.")
        ordered = sorted(day_slots, key=lambda slot: slot.period_number)
        if any(len(run) > lesson.max_block_size for run in consecutive_slot_runs(ordered)):
            raise TimetableConflict(f"{name} art arda en fazla {lesson.max_block_size} saat olabilir.")


def current_schedule_placements(
    inputs: TimetableInputs, schedule: TimetableSchedule, *, require_ready: bool = True,
) -> set[tuple[int, int]]:
    if require_ready:
        preflight = check_timetable_inputs(inputs)
        if not preflight.ready:
            raise TimetableConflict("\n".join(issue.message for issue in preflight.issues))
    current_slots = [SlotRead.model_validate(slot) for slot in inputs.slots]
    if schedule.slots != current_slots:
        raise StaleTimetable("Okulun ders saatleri değişmiş. Taslağı yeniden üretin.")
    lessons = {lesson.id: lesson for lesson in inputs.lessons}
    selected = set()
    for item in schedule.placements:
        lesson = lessons.get(item.lesson_id)
        if lesson is None or (lesson.teacher_ids, lesson.section_id) != (item.teacher_ids, item.section_id):
            raise StaleTimetable("Şube, ders veya öğretmen atamaları değişmiş. Taslağı yeniden üretin.")
        selected.add((item.lesson_id, item.slot_id))
    if len(selected) != len(schedule.placements):
        raise TimetableConflict("Taslakta aynı ders ataması birden fazla kez bulunuyor.")
    return selected


def edit_timetable(
    inputs: TimetableInputs, schedule: TimetableSchedule, change: MoveLesson | SwapLessons
) -> TimetableSchedule:
    selected = current_schedule_placements(inputs, schedule, require_ready=not schedule.manual)
    source = change.source.pair()
    if source not in selected:
        raise StaleTimetable("Dersin yeri değişmiş. Sayfayı yenileyip tekrar deneyin.")
    fixed = {tuple(pair) for pair in schedule.fixed_placements}
    if source in fixed:
        raise TimetableConflict("Bu ders saati sabit. Önce öğretmen programı ekranından yerleşimi kaldırıp yeniden yerleştirin.")
    if isinstance(change, MoveLesson):
        target = (change.source.lesson_id, change.target_slot_id)
        if not any(slot.id == change.target_slot_id for slot in inputs.slots):
            raise TimetableConflict("Hedef ders saati bu döneme ait olmalı.")
        if target in selected:
            raise TimetableConflict("Dersi farklı bir saate taşıyın. Hedefte bu ders zaten var.")
        selected.remove(source)
        selected.add(target)
    else:
        other = change.target.pair()
        if other not in selected:
            raise StaleTimetable("Takas edilecek ikinci dersin yeri değişmiş. Sayfayı yenileyin.")
        if other in fixed:
            raise TimetableConflict("Takas edilecek ders saatlerinden biri sabit. Önce öğretmen programı ekranından sabitlemeyi kaldırın.")
        if source[0] == other[0] or source[1] == other[1]:
            raise TimetableConflict("Takas için farklı saatlerdeki iki farklı dersi seçin.")
        targets = {(source[0], other[1]), (other[0], source[1])}
        if targets & selected:
            raise TimetableConflict("Takasın hedef saatlerinden birinde aynı ders zaten var.")
        selected.difference_update((source, other))
        selected.update(targets)

    validate_timetable_placements(inputs, selected, complete=not schedule.manual)
    result = summarize(inputs, selected)
    result.manual = schedule.manual
    result.remaining_hours = schedule.remaining_hours
    result.fixed_placements = sorted(fixed)
    return result
