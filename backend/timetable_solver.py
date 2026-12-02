from collections import defaultdict
from itertools import groupby
from typing import Literal

from ortools.sat.python import cp_model
from pydantic import BaseModel, Field

from models import LessonSlot
from school_calendar import SlotRead
from timetable_constraints import build_timetable_model, conflicting_lesson_messages, solve_hard_timetable
from timetable_preflight import TimetableInputs, check_timetable_inputs


class TimetablePlacement(BaseModel):
    lesson_id: int
    lesson_name: str
    slot_id: int
    section_id: int
    section_name: str
    teacher_id: int
    teacher_name: str
    co_teacher_id: int | None = None
    co_teacher_name: str | None = None
    third_teacher_id: int | None = None
    third_teacher_name: str | None = None

    @property
    def teacher_ids(self) -> tuple[int, ...]:
        return tuple(id_ for id_ in (self.teacher_id, self.co_teacher_id, self.third_teacher_id) if id_ is not None)

    @property
    def teacher_label(self) -> str:
        return ", ".join(self.teacher_entries.values())

    @property
    def teacher_entries(self) -> dict[int, str]:
        teachers = {self.teacher_id: self.teacher_name}
        if self.co_teacher_id is not None and self.co_teacher_name is not None:
            teachers[self.co_teacher_id] = self.co_teacher_name
        if self.third_teacher_id is not None and self.third_teacher_name is not None:
            teachers[self.third_teacher_id] = self.third_teacher_name
        return teachers


class UnmetPreference(BaseModel):
    kind: Literal["preferred_slot", "preferred_day_off"]
    teacher_id: int
    teacher_name: str
    weekday: int
    period_number: int | None = None


class TimetableSchedule(BaseModel):
    slots: list[SlotRead]
    placements: list[TimetablePlacement]
    unmet_preferences: list[UnmetPreference]
    teacher_gaps: int
    section_gaps: int
    optimal: bool
    manual: bool = False
    remaining_hours: int | None = None
    fixed_placements: list[tuple[int, int]] = Field(default_factory=list)

    def score(self) -> tuple[int, int]:
        return len(self.unmet_preferences), self.teacher_gaps + self.section_gaps


class TimetableConflict(ValueError):
    pass


def requested_preferences(inputs: TimetableInputs) -> list[UnmetPreference]:
    slots = {slot.id: slot for slot in inputs.slots}
    working_days = {slot.weekday for slot in inputs.slots}
    result = []
    for teacher_id, teacher in inputs.teachers.items():
        day_rules = inputs.day_preferences.get(teacher_id, {})
        for weekday, rule in sorted(day_rules.items()):
            if rule == "preferred" and weekday in working_days:
                result.append(UnmetPreference(
                    kind="preferred_day_off", teacher_id=teacher_id,
                    teacher_name=teacher.full_name, weekday=weekday,
                ))
        for slot_id, rule in sorted(inputs.slot_preferences.get(teacher_id, {}).items()):
            if rule != "preferred" or slot_id not in slots:
                continue
            slot = slots[slot_id]
            if day_rules.get(slot.weekday) != "required":
                result.append(UnmetPreference(
                    kind="preferred_slot", teacher_id=teacher_id, teacher_name=teacher.full_name,
                    weekday=slot.weekday, period_number=slot.period_number,
                ))
    return result


def unmet_preferences_for_placements(
    inputs: TimetableInputs, placements: list[TimetablePlacement],
) -> list[UnmetPreference]:
    slots = {slot.id: slot for slot in inputs.slots}
    occupied = {
        (teacher_id, slot.weekday, slot.period_number)
        for placement in placements
        if (slot := slots.get(placement.slot_id)) is not None
        for teacher_id in placement.teacher_ids
    }
    teaching_days = {(teacher_id, weekday) for teacher_id, weekday, _ in occupied}
    return [
        item for item in requested_preferences(inputs)
        if (item.kind == "preferred_slot"
            and (item.teacher_id, item.weekday, item.period_number) not in occupied)
        or (item.kind == "preferred_day_off" and (item.teacher_id, item.weekday) in teaching_days)
    ]


def occupied_periods(
    model: cp_model.CpModel,
    periods: dict[tuple[int, int], list[cp_model.IntVar]],
) -> dict[tuple[int, int], cp_model.IntVar]:
    occupied = {}
    for resource_slot, variables in periods.items():
        if len(variables) == 1:
            occupied[resource_slot] = variables[0]
        else:
            value = model.new_bool_var("")
            model.add(value == sum(variables))
            occupied[resource_slot] = value
    return occupied


def gap_variables(
    model: cp_model.CpModel,
    resources: list[int],
    days: dict[int, list[LessonSlot]],
    occupied: dict[tuple[int, int], cp_model.IntVar],
) -> list[cp_model.IntVar]:
    gaps = []
    for resource in resources:
        for day in days.values():
            periods = [occupied.get((resource, slot.id)) for slot in day]
            for index, current in enumerate(periods[1:-1], start=1):
                earlier = [value for value in periods[:index] if value is not None]
                later = [value for value in periods[index + 1:] if value is not None]
                if not earlier or not later:
                    continue
                before = model.new_bool_var("")
                after = model.new_bool_var("")
                model.add_max_equality(before, earlier)
                model.add_max_equality(after, later)
                gap = model.new_bool_var("")
                parts = [before, after]
                if current is not None:
                    parts.append(current.negated())
                model.add_min_equality(gap, parts)
                gaps.append(gap)
    return gaps


def penalty_variables(
    model: cp_model.CpModel,
    preferences: list[UnmetPreference],
    days: dict[int, list[LessonSlot]],
    occupied: dict[tuple[int, int], cp_model.IntVar],
) -> list[cp_model.LinearExpr | int]:
    penalties = []
    slots = {(slot.weekday, slot.period_number): slot.id for day in days.values() for slot in day}
    for preference in preferences:
        teacher_id, weekday = preference.teacher_id, preference.weekday
        if preference.kind == "preferred_slot":
            slot_id = slots[weekday, preference.period_number]
            penalties.append(1 - occupied.get((teacher_id, slot_id), 0))
        else:
            working = [occupied[teacher_id, slot.id] for slot in days[weekday]
                       if (teacher_id, slot.id) in occupied]
            if working:
                penalty = model.new_bool_var("")
                model.add_max_equality(penalty, working)
                penalties.append(penalty)
    return penalties


def summarize(
    inputs: TimetableInputs,
    selected: set[tuple[int, int]],
) -> TimetableSchedule:
    slots = {slot.id: slot for slot in inputs.slots}
    positions = {
        slot.id: index
        for _, day in groupby(inputs.slots, key=lambda slot: slot.weekday)
        for index, slot in enumerate(day)
    }
    sections = {section.id: section.name for section in inputs.sections}
    lessons = {lesson.id: lesson for lesson in inputs.lessons}
    teacher_days = defaultdict(set)
    section_days = defaultdict(set)
    placements = []
    for lesson_id, slot_id in sorted(selected, key=lambda key: (slots[key[1]].weekday, positions[key[1]], key[0])):
        lesson, slot = lessons[lesson_id], slots[slot_id]
        teachers = [inputs.teachers[teacher_id] for teacher_id in lesson.teacher_ids]
        teacher, *others = teachers
        co_teacher = others[0] if others else None
        third_teacher = others[1] if len(others) > 1 else None
        for assigned in teachers:
            teacher_days[assigned.id, slot.weekday].add(positions[slot_id])
        section_days[lesson.section_id, slot.weekday].add(positions[slot_id])
        placements.append(TimetablePlacement(
            lesson_id=lesson.id, lesson_name=lesson.name, slot_id=slot_id,
            section_id=lesson.section_id, section_name=sections[lesson.section_id],
            teacher_id=teacher.id, teacher_name=teacher.full_name,
            co_teacher_id=co_teacher.id if co_teacher else None,
            co_teacher_name=co_teacher.full_name if co_teacher else None,
            third_teacher_id=third_teacher.id if third_teacher else None,
            third_teacher_name=third_teacher.full_name if third_teacher else None,
        ))
    return TimetableSchedule(
        slots=[SlotRead.model_validate(slot) for slot in inputs.slots],
        placements=placements, unmet_preferences=unmet_preferences_for_placements(inputs, placements),
        teacher_gaps=sum(max(day) - min(day) + 1 - len(day) for day in teacher_days.values()),
        section_gaps=sum(max(day) - min(day) + 1 - len(day) for day in section_days.values()),
        optimal=False,
    )


def generate_timetable(
    inputs: TimetableInputs, fixed_pairs: set[tuple[int, int]] | None = None,
) -> TimetableSchedule:
    preflight = check_timetable_inputs(inputs)
    if not preflight.ready:
        raise TimetableConflict("\n".join(issue.message for issue in preflight.issues))
    timetable = build_timetable_model(inputs)
    model = timetable.model
    fixed_assumptions = {}
    for pair in sorted(fixed_pairs or set()):
        variable = timetable.assignments.get(pair)
        if variable is None:
            raise TimetableConflict(
                f"Sabit ders yerleşimi artık geçerli değil (ders {pair[0]}, saat {pair[1]}). Sabitlemeyi kaldırıp yeniden deneyin."
            )
        model.add_assumption(variable)
        fixed_assumptions[variable.index] = pair
    solver, status = solve_hard_timetable(timetable)
    if status == cp_model.INFEASIBLE:
        raise TimetableConflict("\n".join(conflicting_lesson_messages(inputs, timetable, solver, fixed_assumptions)))
    if status == cp_model.UNKNOWN:
        raise TimeoutError("Zorunlu kuralları karşılayan bir taslak aramak için ayrılan süre doldu.")
    if status not in (cp_model.OPTIMAL, cp_model.FEASIBLE):
        raise RuntimeError(f"Ders programı modeli geçersiz: {solver.status_name(status)}")

    days = {weekday: list(slots) for weekday, slots in groupby(inputs.slots, key=lambda slot: slot.weekday)}
    preferences = requested_preferences(inputs)
    initial = {key for key, variable in timetable.assignments.items() if solver.boolean_value(variable)}
    best = summarize(inputs, initial)
    best.fixed_placements = sorted(fixed_pairs or set())
    if best.score() == (0, 0):
        best.optimal = True
        return best

    model.clear_assumptions()
    for pair in fixed_assumptions.values():
        model.add(timetable.assignments[pair] == 1)
    for index in timetable.required_lessons:
        model.add(model.get_bool_var_from_proto_index(index) == 1)
    for key, variable in timetable.assignments.items():
        model.add_hint(variable, int(key in initial))

    teacher_periods = occupied_periods(model, timetable.teacher_periods)
    section_periods = occupied_periods(model, timetable.section_periods)
    gaps = gap_variables(model, list(inputs.teachers), days, teacher_periods)
    gaps.extend(gap_variables(model, [section.id for section in inputs.sections], days, section_periods))
    penalties = penalty_variables(model, preferences, days, teacher_periods)
    # A preference outweighs the maximum possible improvement in gaps.
    model.minimize((len(gaps) + 1) * sum(penalties) + sum(gaps))
    optimizer = cp_model.CpSolver()
    optimizer.parameters.max_time_in_seconds = 6
    optimizer.parameters.num_search_workers = 4
    optimized_status = optimizer.solve(model)
    if optimized_status == cp_model.UNKNOWN:
        return best
    if optimized_status not in (cp_model.OPTIMAL, cp_model.FEASIBLE):
        raise RuntimeError(f"Ders programı iyileştirme modeli geçersiz: {optimizer.status_name(optimized_status)}")

    improved = {key for key, variable in timetable.assignments.items() if optimizer.boolean_value(variable)}
    result = summarize(inputs, improved)
    result.fixed_placements = sorted(fixed_pairs or set())
    if result.score() > best.score():
        return best
    result.optimal = optimized_status == cp_model.OPTIMAL
    return result
