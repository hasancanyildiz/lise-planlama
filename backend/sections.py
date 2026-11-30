from collections import Counter
from datetime import UTC, datetime
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field, StringConstraints
from sqlalchemy import func, select, update

from accounts import Database, require_admin, require_app_header
from models import SchoolTerm, Section, SectionLesson, Teacher
from school_calendar import DEFAULT_SECTION_NAMES
from teacher_workload import check_assignment_hours, term_loads


router = APIRouter(prefix="/api", dependencies=[Depends(require_admin)])
write_access = [Depends(require_app_header)]
PositiveInteger = Annotated[int, Field(ge=1, le=2_147_483_647)]


class SectionInput(BaseModel):
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=40)]


class SectionRead(SectionInput):
    model_config = ConfigDict(from_attributes=True)
    id: int
    term_id: int


class LessonInput(BaseModel):
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)]
    weekly_hours: PositiveInteger
    daily_limit: PositiveInteger = 2
    max_block_size: PositiveInteger = 1


class LessonRead(LessonInput):
    model_config = ConfigDict(from_attributes=True)
    id: int
    section_id: int
    teacher_id: int | None


class TeacherAssignment(BaseModel):
    teacher_id: PositiveInteger | None


class TeacherWorkload(BaseModel):
    teacher_id: int
    full_name: str
    branch: str
    assigned_hours: int
    max_weekly_lessons: int | None


class CopyInput(BaseModel):
    source_section_id: PositiveInteger


class CopyResult(BaseModel):
    copied: int
    lessons: list[LessonRead]


def require_term(db: Database, term_id: int, *, lock: bool = False) -> None:
    if db.get(SchoolTerm, term_id, with_for_update=lock) is None:
        raise HTTPException(status_code=404, detail="Dönem bulunamadı.")


def require_section(db: Database, section_id: int, *, lock: bool = False, in_trash: bool = False) -> Section:
    section = db.get(Section, section_id, with_for_update=lock, populate_existing=lock)
    if section is None or (section.deleted_at is not None) != in_trash:
        raise HTTPException(status_code=404, detail="Şube bulunamadı.")
    return section


def section_lessons(db: Database, section_id: int) -> list[SectionLesson]:
    return list(db.scalars(
        select(SectionLesson)
        .where(SectionLesson.section_id == section_id)
        .order_by(SectionLesson.name, SectionLesson.id)
    ))


def require_lesson(db: Database, section_id: int, lesson_id: int) -> SectionLesson:
    lesson = db.get(SectionLesson, lesson_id)
    if lesson is None or lesson.section_id != section_id:
        raise HTTPException(status_code=404, detail="Ders bu şubede bulunamadı.")
    return lesson


def check_section_name(db: Database, term_id: int, name: str, current_id: int | None = None) -> None:
    for section in db.scalars(select(Section).where(Section.term_id == term_id)):
        if section.id != current_id and section.name.casefold() == name.casefold():
            if section.deleted_at is not None:
                raise HTTPException(409, "Bu adlı şube çöp kutusunda. Şubeyi oradan geri yükleyebilirsiniz.")
            raise HTTPException(409, "Bu dönemde aynı adlı bir şube var.")


def check_lesson(db: Database, section_id: int, data: LessonInput, current_id: int | None = None) -> None:
    if data.max_block_size > min(data.daily_limit, data.weekly_hours):
        raise HTTPException(
            status_code=422,
            detail="En uzun ders bloğu, günlük sınırı veya haftalık ders saatini aşamaz.",
        )
    if any(lesson.id != current_id and lesson.name.casefold() == data.name.casefold()
           for lesson in section_lessons(db, section_id)):
        raise HTTPException(status_code=409, detail="Bu ders şubede zaten var.")


@router.get("/terms/{term_id}/sections")
def list_sections(term_id: int, db: Database) -> list[SectionRead]:
    require_term(db, term_id)
    query = (
        select(Section).where(Section.term_id == term_id, Section.deleted_at.is_(None))
        .order_by(Section.name, Section.id)
    )
    return [SectionRead.model_validate(section) for section in db.scalars(query)]


@router.get("/terms/{term_id}/sections/trash")
def list_deleted_sections(term_id: int, db: Database) -> list[SectionRead]:
    require_term(db, term_id)
    query = (
        select(Section).where(Section.term_id == term_id, Section.deleted_at.is_not(None))
        .order_by(Section.name, Section.id)
    )
    return [SectionRead.model_validate(section) for section in db.scalars(query)]


@router.post("/terms/{term_id}/sections/defaults", dependencies=write_access)
def create_default_sections(term_id: int, db: Database) -> list[SectionRead]:
    require_term(db, term_id, lock=True)
    existing = set(db.scalars(select(Section.name).where(Section.term_id == term_id)))
    keys = {name.casefold() for name in existing}
    db.add_all(Section(term_id=term_id, name=name) for name in DEFAULT_SECTION_NAMES if name.casefold() not in keys)
    db.flush()
    result = list_sections(term_id, db)
    db.commit()
    return result


@router.delete("/terms/{term_id}/sections", status_code=204, dependencies=write_access)
def trash_all_sections(term_id: int, db: Database) -> None:
    require_term(db, term_id, lock=True)
    db.execute(
        update(Section).where(Section.term_id == term_id, Section.deleted_at.is_(None))
        .values(deleted_at=datetime.now(UTC))
    )
    db.commit()


@router.delete("/sections/{section_id}", status_code=204, dependencies=write_access)
def trash_section(section_id: int, db: Database) -> None:
    section = require_section(db, section_id)
    require_term(db, section.term_id, lock=True)
    section = require_section(db, section_id, lock=True)
    section.deleted_at = datetime.now(UTC)
    db.commit()


def restore_sections(db: Database, term_id: int, sections: list[Section]) -> list[SectionRead]:
    restored_hours: Counter[int] = Counter()
    lessons = db.scalars(select(SectionLesson).where(SectionLesson.section_id.in_([item.id for item in sections])))
    for lesson in lessons:
        if lesson.teacher_id is not None:
            restored_hours[lesson.teacher_id] += lesson.weekly_hours
    for teacher_id in sorted(restored_hours):
        teacher = db.get(Teacher, teacher_id, with_for_update=True)
        if teacher is not None:
            try:
                check_assignment_hours(db, teacher, term_id, None, restored_hours[teacher_id])
            except HTTPException as error:
                raise HTTPException(error.status_code, f"{teacher.full_name} · {error.detail}") from error
    for section in sections:
        section.deleted_at = None
    result = [SectionRead.model_validate(section) for section in sections]
    db.commit()
    return result


@router.post("/sections/{section_id}/restore", dependencies=write_access)
def restore_section(section_id: int, db: Database) -> SectionRead:
    section = require_section(db, section_id, in_trash=True)
    require_term(db, section.term_id, lock=True)
    section = require_section(db, section_id, lock=True, in_trash=True)
    return restore_sections(db, section.term_id, [section])[0]


@router.post("/terms/{term_id}/sections/restore", dependencies=write_access)
def restore_all_sections(term_id: int, db: Database) -> list[SectionRead]:
    require_term(db, term_id, lock=True)
    sections = list(db.scalars(
        select(Section).where(Section.term_id == term_id, Section.deleted_at.is_not(None))
        .order_by(Section.id).with_for_update()
    ))
    return restore_sections(db, term_id, sections)


@router.get("/terms/{term_id}/teacher-workloads")
def list_teacher_workloads(term_id: int, db: Database) -> list[TeacherWorkload]:
    require_term(db, term_id)
    loads = term_loads().where(Section.term_id == term_id).subquery()
    query = (
        select(
            Teacher.id.label("teacher_id"),
            Teacher.full_name,
            Teacher.branch,
            func.coalesce(loads.c.weekly_hours, 0).label("assigned_hours"),
            Teacher.max_weekly_lessons,
        )
        .outerjoin(loads, Teacher.id == loads.c.teacher_id)
        .order_by(Teacher.full_name, Teacher.id)
    )
    return [TeacherWorkload.model_validate(row) for row in db.execute(query).mappings()]


@router.post("/terms/{term_id}/sections", status_code=201, dependencies=write_access)
def create_section(term_id: int, data: SectionInput, db: Database) -> SectionRead:
    require_term(db, term_id, lock=True)
    check_section_name(db, term_id, data.name)
    section = Section(term_id=term_id, name=data.name)
    db.add(section)
    db.flush()
    result = SectionRead.model_validate(section)
    db.commit()
    return result


@router.put("/sections/{section_id}", dependencies=write_access)
def rename_section(section_id: int, data: SectionInput, db: Database) -> SectionRead:
    section = require_section(db, section_id)
    require_term(db, section.term_id, lock=True)
    section = require_section(db, section_id, lock=True)
    check_section_name(db, section.term_id, data.name, section.id)
    section.name = data.name
    result = SectionRead.model_validate(section)
    db.commit()
    return result


@router.get("/sections/{section_id}/lessons")
def list_lessons(section_id: int, db: Database) -> list[LessonRead]:
    require_section(db, section_id)
    return [LessonRead.model_validate(lesson) for lesson in section_lessons(db, section_id)]


@router.post("/sections/{section_id}/lessons", status_code=201, dependencies=write_access)
def create_lesson(section_id: int, data: LessonInput, db: Database) -> LessonRead:
    require_section(db, section_id, lock=True)
    check_lesson(db, section_id, data)
    lesson = SectionLesson(section_id=section_id, **data.model_dump())
    db.add(lesson)
    db.flush()
    result = LessonRead.model_validate(lesson)
    db.commit()
    return result


@router.put("/sections/{section_id}/lessons/{lesson_id}", dependencies=write_access)
def update_lesson(section_id: int, lesson_id: int, data: LessonInput, db: Database) -> LessonRead:
    section = require_section(db, section_id, lock=True)
    lesson = require_lesson(db, section_id, lesson_id)
    check_lesson(db, section_id, data, lesson.id)
    if lesson.teacher_id is not None and lesson.weekly_hours != data.weekly_hours:
        teacher = db.get(Teacher, lesson.teacher_id, with_for_update=True)
        if teacher is None:
            raise HTTPException(status_code=404, detail="Atanan öğretmen bulunamadı.")
        check_assignment_hours(db, teacher, section.term_id, lesson.id, data.weekly_hours)
    lesson.name = data.name
    lesson.weekly_hours = data.weekly_hours
    lesson.daily_limit = data.daily_limit
    lesson.max_block_size = data.max_block_size
    result = LessonRead.model_validate(lesson)
    db.commit()
    return result


@router.put("/sections/{section_id}/lessons/{lesson_id}/teacher", dependencies=write_access)
def assign_teacher(
    section_id: int, lesson_id: int, data: TeacherAssignment, db: Database
) -> LessonRead:
    section = require_section(db, section_id, lock=True)
    lesson = require_lesson(db, section_id, lesson_id)
    teacher_ids = {teacher_id for teacher_id in (lesson.teacher_id, data.teacher_id)
                   if teacher_id is not None}
    teachers = {
        teacher_id: db.get(Teacher, teacher_id, with_for_update=True)
        for teacher_id in sorted(teacher_ids)
    }
    if data.teacher_id is not None:
        teacher = teachers[data.teacher_id]
        if teacher is None:
            raise HTTPException(status_code=404, detail="Öğretmen bulunamadı.")
        check_assignment_hours(db, teacher, section.term_id, lesson.id, lesson.weekly_hours)
    lesson.teacher_id = data.teacher_id
    result = LessonRead.model_validate(lesson)
    db.commit()
    return result


@router.delete("/sections/{section_id}/lessons/{lesson_id}", status_code=204, dependencies=write_access)
def remove_lesson(section_id: int, lesson_id: int, db: Database) -> None:
    require_section(db, section_id, lock=True)
    db.delete(require_lesson(db, section_id, lesson_id))
    db.commit()


@router.post("/sections/{section_id}/copy-lessons", dependencies=write_access)
def copy_lessons(section_id: int, data: CopyInput, db: Database) -> CopyResult:
    if section_id == data.source_section_id:
        raise HTTPException(status_code=422, detail="Kaynak ve hedef şube farklı olmalı.")

    # Both directions of a copy acquire locks in the same order.
    sections = {
        id_: require_section(db, id_, lock=True)
        for id_ in sorted((section_id, data.source_section_id))
    }
    if sections[section_id].term_id != sections[data.source_section_id].term_id:
        raise HTTPException(status_code=422, detail="Şubeler aynı döneme ait olmalı.")

    existing = {lesson.name.casefold() for lesson in section_lessons(db, section_id)}
    copied = 0
    for lesson in section_lessons(db, data.source_section_id):
        key = lesson.name.casefold()
        if key not in existing:
            db.add(SectionLesson(
                section_id=section_id,
                name=lesson.name,
                weekly_hours=lesson.weekly_hours,
                daily_limit=lesson.daily_limit,
                max_block_size=lesson.max_block_size,
            ))
            existing.add(key)
            copied += 1
    db.flush()
    result = CopyResult(
        copied=copied,
        lessons=[LessonRead.model_validate(lesson) for lesson in section_lessons(db, section_id)],
    )
    db.commit()
    return result
