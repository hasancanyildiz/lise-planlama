from collections import defaultdict
from collections.abc import Iterable, Iterator
from dataclasses import dataclass
from hashlib import sha256
from itertools import groupby
import json
from typing import Literal

from fastapi import APIRouter, Depends, Response
from pydantic import BaseModel
from sqlalchemy import select

from accounts import Database, require_management
from models import LessonSlot, Section, SectionLesson, Teacher, TeacherDayPreference, TeacherSlotPreference
from school_calendar import get_term, term_slots


router = APIRouter(prefix="/api/terms", dependencies=[Depends(require_management)])


@dataclass
class TimetableInputs:
    slots: list[LessonSlot]
    sections: list[Section]
    lessons: list[SectionLesson]
    teachers: dict[int, Teacher]
    slot_preferences: dict[int, dict[int, str]]
    day_preferences: dict[int, dict[int, str]]

    def available_slots(self, teacher_id: int) -> list[LessonSlot]:
        slot_rules = self.slot_preferences.get(teacher_id, {})
        day_rules = self.day_preferences.get(teacher_id, {})
        return [
            slot for slot in self.slots
            if slot_rules.get(slot.id) != "unavailable" and day_rules.get(slot.weekday) != "required"
        ]

    def lesson_slots(self, lesson: SectionLesson) -> list[LessonSlot]:
        available = [{slot.id for slot in self.available_slots(teacher_id)} for teacher_id in lesson.teacher_ids]
        return [slot for slot in self.slots if all(slot.id in ids for ids in available)]

    def availability_fingerprint(self, teacher_id: int) -> str:
        data = {
            "slots": [(slot.id, slot.weekday, slot.period_number, slot.start_time.isoformat(), slot.end_time.isoformat())
                      for slot in self.slots],
            "slot_preferences": sorted(self.slot_preferences.get(teacher_id, {}).items()),
            "day_preferences": sorted(self.day_preferences.get(teacher_id, {}).items()),
        }
        packed = json.dumps(data, ensure_ascii=False, separators=(",", ":"))
        return sha256(packed.encode("utf-8")).hexdigest()


class PreflightIssue(BaseModel):
    code: str
    target: Literal["calendar", "sections", "teachers"]
    message: str


class PreflightReport(BaseModel):
    ready: bool
    slot_count: int
    section_count: int
    lesson_count: int
    teacher_count: int
    issues: list[PreflightIssue]


def load_timetable_inputs(
    db: Database, term_id: int, *, lock_sources: bool = False, extra_teacher_id: int | None = None,
    extra_teacher_ids: set[int] | None = None, update_assignments: bool = False,
) -> TimetableInputs:
    slots = term_slots(db, term_id)
    if lock_sources:
        # Lesson edits lock their section, then the affected teachers.
        db.scalars(
            select(Section.id).where(Section.term_id == term_id, Section.deleted_at.is_(None))
            .order_by(Section.id).with_for_update(read=not update_assignments)
        ).all()
    section_lessons = db.execute(
        select(Section, SectionLesson)
        .outerjoin(SectionLesson, SectionLesson.section_id == Section.id)
        .where(Section.term_id == term_id, Section.deleted_at.is_(None))
        .order_by(Section.name, Section.id, SectionLesson.name, SectionLesson.id)
    ).all()
    sections = list(dict.fromkeys(section for section, _ in section_lessons))
    lessons = [lesson for _, lesson in section_lessons if lesson is not None]
    assigned_ids = {teacher_id for lesson in lessons for teacher_id in lesson.teacher_ids}
    assigned_ids.update(extra_teacher_ids or ())
    if extra_teacher_id is not None:
        assigned_ids.add(extra_teacher_id)
    teachers = {}
    slot_preferences = defaultdict(dict)
    day_preferences = defaultdict(dict)
    if assigned_ids:
        teacher_query = select(Teacher).where(Teacher.id.in_(assigned_ids))
        if lock_sources:
            teacher_query = teacher_query.order_by(Teacher.id).with_for_update(read=True)
        ordered = sorted(db.scalars(teacher_query), key=lambda teacher: (teacher.full_name, teacher.id))
        teachers = {teacher.id: teacher for teacher in ordered}
        slot_query = (
            select(TeacherSlotPreference)
            .join(LessonSlot, LessonSlot.id == TeacherSlotPreference.lesson_slot_id)
            .where(LessonSlot.term_id == term_id, TeacherSlotPreference.teacher_id.in_(assigned_ids))
        )
        for rule in db.scalars(slot_query):
            slot_preferences[rule.teacher_id][rule.lesson_slot_id] = rule.status
        day_query = select(TeacherDayPreference).where(
            TeacherDayPreference.term_id == term_id, TeacherDayPreference.teacher_id.in_(assigned_ids)
        )
        for rule in db.scalars(day_query):
            day_preferences[rule.teacher_id][rule.weekday] = rule.status
    return TimetableInputs(slots, sections, lessons, teachers, dict(slot_preferences), dict(day_preferences))


def consecutive_slot_runs(slots: Iterable[LessonSlot]) -> Iterator[list[LessonSlot]]:
    # The calendar orders slots by weekday and period number.
    for _, run in groupby(
        enumerate(slots), key=lambda pair: (pair[1].weekday, pair[1].period_number - pair[0])
    ):
        yield [slot for _, slot in run]


def lesson_capacity(slots: list[LessonSlot], lesson: SectionLesson) -> int:
    capacity = 0
    for _, day_slots in groupby(slots, key=lambda slot: slot.weekday):
        day_capacity = sum(
            len(run) - len(run) // (lesson.max_block_size + 1)
            for run in consecutive_slot_runs(day_slots)
        )
        capacity += min(lesson.daily_limit, day_capacity)
    return capacity


def check_timetable_inputs(inputs: TimetableInputs) -> PreflightReport:
    issues: list[PreflightIssue] = []
    slots = len(inputs.slots)
    if not slots:
        issues.append(PreflightIssue(
            code="no_slots", target="calendar",
            message="Bu döneme ders saati ekleyin.",
        ))
    if not inputs.sections:
        issues.append(PreflightIssue(
            code="no_sections", target="sections",
            message="Bu döneme en az bir şube ve haftalık derslerini ekleyin.",
        ))
    by_section = defaultdict(list)
    by_teacher = defaultdict(list)
    for lesson in inputs.lessons:
        by_section[lesson.section_id].append(lesson)
        for teacher_id in lesson.teacher_ids:
            by_teacher[teacher_id].append(lesson)
    available = {key: inputs.available_slots(key) for key in inputs.teachers}

    for section in inputs.sections:
        lessons = by_section[section.id]
        required = sum(lesson.weekly_hours for lesson in lessons)
        if not lessons:
            issues.append(PreflightIssue(
                code="no_lessons", target="sections",
                message=f"{section.name} şubesine haftalık dersleri ekleyin.",
            ))
        elif slots and required > slots:
            issues.append(PreflightIssue(
                code="section_capacity", target="sections",
                message=f"{section.name} şubesi için haftada {required} ders saati gerekiyor. Takvimde {slots} saat var.",
            ))
        for lesson in lessons:
            if not lesson.teacher_ids or any(teacher_id not in inputs.teachers for teacher_id in lesson.teacher_ids):
                issues.append(PreflightIssue(
                    code="missing_teacher", target="sections",
                    message=f"{section.name} · {lesson.name} dersine öğretmen atayın.",
                ))
                continue
            names = ", ".join(inputs.teachers[teacher_id].full_name for teacher_id in lesson.teacher_ids)
            capacity = lesson_capacity(inputs.lesson_slots(lesson), lesson)
            if slots and capacity < lesson.weekly_hours:
                issues.append(PreflightIssue(
                    code="lesson_capacity", target="sections",
                    message=(
                        f"{section.name} · {lesson.name} ({names}) haftada {lesson.weekly_hours} saat. "
                        f"Mevcut uygunluk, günlük sınır ve blok ayarıyla en fazla {capacity} saat yerleşebilir."
                    ),
                ))

    for teacher_id, teacher in inputs.teachers.items():
        required = sum(lesson.weekly_hours for lesson in by_teacher[teacher_id])
        limit = teacher.max_weekly_lessons
        if limit is None or required > limit:
            detail = "haftalık ders sınırı tanımlanmamış" if limit is None else f"haftalık sınırı {limit} saat"
            issues.append(PreflightIssue(
                code="teacher_limit", target="teachers",
                message=f"{teacher.full_name} için {required} saat ders atanmış, {detail}.",
            ))
        if slots and required > len(available[teacher_id]):
            issues.append(PreflightIssue(
                code="teacher_capacity", target="teachers",
                message=(
                    f"{teacher.full_name} için {required} saat ders atanmış, "
                    f"uygunluk tablosunda {len(available[teacher_id])} saat açık."
                ),
            ))
    return PreflightReport(
        ready=not issues, slot_count=slots, section_count=len(inputs.sections),
        lesson_count=len(inputs.lessons), teacher_count=len(inputs.teachers), issues=issues,
    )


@router.get("/{term_id}/timetable/preflight")
def timetable_preflight(term_id: int, db: Database, response: Response) -> PreflightReport:
    response.headers["Cache-Control"] = "no-store"
    get_term(db, term_id)
    return check_timetable_inputs(load_timetable_inputs(db, term_id))
