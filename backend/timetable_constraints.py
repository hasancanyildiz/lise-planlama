from collections import defaultdict
from dataclasses import dataclass
from itertools import groupby
from typing import Literal

from fastapi import APIRouter, Depends, Response
from ortools.sat.python import cp_model
from pydantic import BaseModel

from accounts import Database, require_management
from school_calendar import get_term, weekdays
from timetable_preflight import (
    TimetableInputs, check_timetable_inputs, consecutive_slot_runs, load_timetable_inputs,
)


router = APIRouter(prefix="/api/terms", dependencies=[Depends(require_management)])


@dataclass
class TimetableModel:
    model: cp_model.CpModel
    assignments: dict[tuple[int, int], cp_model.IntVar]
    required_lessons: dict[int, int]
    teacher_periods: dict[tuple[int, int], list[cp_model.IntVar]]
    section_periods: dict[tuple[int, int], list[cp_model.IntVar]]


class FeasibilityReport(BaseModel):
    status: Literal["needs_data", "feasible", "infeasible", "timed_out"]
    messages: list[str]


def build_timetable_model(inputs: TimetableInputs, *, explain_conflicts: bool = True) -> TimetableModel:
    """Build the hard constraints after the input checks succeed."""
    model = cp_model.CpModel()
    assignments = {}
    required_lessons = {}
    teacher_periods = defaultdict(list)
    section_periods = defaultdict(list)
    for lesson in inputs.lessons:
        slots = inputs.lesson_slots(lesson)
        variables = {}
        for slot in slots:
            variable = model.new_bool_var(f"lesson_{lesson.id}_slot_{slot.id}")
            variables[slot.id] = variable
            assignments[lesson.id, slot.id] = variable
            for teacher_id in lesson.teacher_ids:
                teacher_periods[teacher_id, slot.id].append(variable)
            section_periods[lesson.section_id, slot.id].append(variable)

        # Assumptions enforce all weekly hours and identify conflicting lesson demands.
        hours = model.add(sum(variables.values()) == lesson.weekly_hours)
        if explain_conflicts:
            required = model.new_bool_var(f"required_lesson_{lesson.id}")
            hours.only_enforce_if(required)
            model.add_assumption(required)
            required_lessons[required.index] = lesson.id

        for _, day_slots in groupby(slots, key=lambda slot: slot.weekday):
            daily = list(day_slots)
            if len(daily) > lesson.daily_limit:
                model.add(sum(variables[slot.id] for slot in daily) <= lesson.daily_limit)
            for run in consecutive_slot_runs(daily):
                size = lesson.max_block_size + 1
                for start in range(len(run) - size + 1):
                    model.add(sum(
                        variables[slot.id] for slot in run[start:start + size]
                    ) <= lesson.max_block_size)

    for periods in (teacher_periods, section_periods):
        for variables in periods.values():
            if len(variables) > 1:
                model.add_at_most_one(variables)
    return TimetableModel(model, assignments, required_lessons, dict(teacher_periods), dict(section_periods))


def solve_hard_timetable(
    timetable: TimetableModel, *, workers: int = 1, time_limit: int = 5,
) -> tuple[cp_model.CpSolver, cp_model.CpSolverStatus]:
    solver = cp_model.CpSolver()
    solver.parameters.max_time_in_seconds = time_limit
    solver.parameters.num_search_workers = workers
    return solver, solver.solve(timetable.model)


def check_timetable_feasibility(inputs: TimetableInputs) -> FeasibilityReport:
    preflight = check_timetable_inputs(inputs)
    if not preflight.ready:
        return FeasibilityReport(status="needs_data", messages=[issue.message for issue in preflight.issues])

    timetable = build_timetable_model(inputs, explain_conflicts=False)
    solver, status = solve_hard_timetable(timetable, workers=4, time_limit=12)
    if status in (cp_model.OPTIMAL, cp_model.FEASIBLE):
        return FeasibilityReport(status="feasible", messages=[])
    if status == cp_model.UNKNOWN:
        return FeasibilityReport(status="timed_out", messages=[
            "Süre dolmadan kesin sonuç alınamadı. Bu kontrol programın çözümsüz olduğunu göstermiyor.",
        ])
    if status != cp_model.INFEASIBLE:
        raise RuntimeError(f"Ders programı modeli geçersiz: {solver.status_name(status)}")
    diagnostic = build_timetable_model(inputs)
    solver, status = solve_hard_timetable(diagnostic)
    messages = conflicting_lesson_messages(inputs, diagnostic, solver) if status == cp_model.INFEASIBLE else [
        "Zorunlu kurallarla geçerli bir program bulunmuyor. Çakışmaya yol açan dersler süre sınırı içinde ayrı ayrı belirlenemedi.",
    ]
    return FeasibilityReport(status="infeasible", messages=messages)


def conflicting_lesson_messages(
    inputs: TimetableInputs, timetable: TimetableModel, solver: cp_model.CpSolver,
    fixed_assumptions: dict[int, tuple[int, int]] | None = None,
) -> list[str]:
    conflict = set(solver.sufficient_assumptions_for_infeasibility())
    relevant_lessons = {
        lesson_id for index, lesson_id in timetable.required_lessons.items() if index in conflict
    }
    sections = {section.id: section.name for section in inputs.sections}
    details = [
        f"{sections[lesson.section_id]} · {lesson.name} · "
        f"{', '.join(inputs.teachers[id_].full_name for id_ in lesson.teacher_ids)} · {lesson.weekly_hours} saat"
        for lesson in inputs.lessons if lesson.id in relevant_lessons
    ]
    lessons = {lesson.id: lesson for lesson in inputs.lessons}
    slots = {slot.id: slot for slot in inputs.slots}
    for index, (lesson_id, slot_id) in (fixed_assumptions or {}).items():
        if index not in conflict:
            continue
        lesson, slot = lessons[lesson_id], slots[slot_id]
        names = ", ".join(inputs.teachers[id_].full_name for id_ in lesson.teacher_ids)
        details.append(
            f"Sabit saat · {sections[lesson.section_id]} · {lesson.name} · {names} · "
            f"{weekdays[slot.weekday - 1]}, {slot.period_number}. ders"
        )
    return [
        "Bu ders ihtiyaçları aynı anda karşılanamıyor. Öğretmen uygunluğunu, ders saatlerini ve günlük sınırları birlikte kontrol edin.",
        *details,
    ]


@router.get("/{term_id}/timetable/feasibility")
def timetable_feasibility(term_id: int, db: Database, response: Response) -> FeasibilityReport:
    response.headers["Cache-Control"] = "no-store"
    get_term(db, term_id)
    return check_timetable_feasibility(load_timetable_inputs(db, term_id))
