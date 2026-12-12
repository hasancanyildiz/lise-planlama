from collections import Counter
from datetime import UTC, datetime
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field, StringConstraints
from sqlalchemy import delete, func, select, update

from accounts import Database, require_management, require_app_header
from models import SchoolTerm, Section, SectionLesson, Teacher, TimetableDraft
from school_calendar import DEFAULT_SECTION_NAMES
from school_curriculum import SCHOOL_CURRICULUM, school_lesson_key, school_lesson_name, school_section_key
from teacher_workload import check_assignment_hours, term_loads


router = APIRouter(prefix="/api", dependencies=[Depends(require_management)])
write_access = [Depends(require_app_header)]
PositiveInteger = Annotated[int, Field(ge=1, le=2_147_483_647)]


class SectionInput(BaseModel):
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=40)]


class SectionRead(SectionInput):
    model_config = ConfigDict(from_attributes=True)
    id: int
    term_id: int


class TrashedSectionRead(SectionRead):
    deleted_at: datetime


class SectionLessonSummary(BaseModel):
    section_id: int
    lesson_count: int


class UndoSectionTrashInput(BaseModel):
    section_ids: set[PositiveInteger] = Field(min_length=1)
    deleted_at: datetime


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
    co_teacher_id: int | None
    third_teacher_id: int | None


class TeacherAssignment(BaseModel):
    teacher_id: PositiveInteger | None
    co_teacher_id: PositiveInteger | None = None
    third_teacher_id: PositiveInteger | None = None
    expected_teacher_ids: list[PositiveInteger] | None = None


class TeacherWorkload(BaseModel):
    teacher_id: int
    full_name: str
    branch: str
    assigned_hours: int
    max_weekly_lessons: int | None


class CopyInput(BaseModel):
    source_section_id: PositiveInteger
    expected_lessons: list[LessonInput] | None = None


class CopyResult(BaseModel):
    copied: int
    lessons: list[LessonRead]


class CurriculumApplyResult(BaseModel):
    sections: list[SectionRead]
    added_sections: int
    added_lessons: int
    skipped_archived: list[str]
    preserved_hour_differences: int
    archived_empty_sections: list[TrashedSectionRead]


class EmptySectionTrashInput(BaseModel):
    section_ids: list[PositiveInteger] = Field(min_length=1)


class EmptySectionTrashResult(BaseModel):
    deleted_count: int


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
        if section.id != current_id and school_section_key(section.name) == school_section_key(name):
            if section.deleted_at is not None:
                raise HTTPException(409, "Bu adlı şube çöp kutusunda. Şubeyi oradan geri yükleyebilirsiniz.")
            raise HTTPException(409, "Bu dönemde aynı adlı bir şube var.")


def check_lesson(db: Database, section_id: int, data: LessonInput, current_id: int | None = None) -> None:
    if data.max_block_size > min(data.daily_limit, data.weekly_hours):
        raise HTTPException(
            status_code=422,
            detail="En uzun ders bloğu, günlük sınırı veya haftalık ders saatini aşamaz.",
        )
    if any(lesson.id != current_id and school_lesson_key(lesson.name) == school_lesson_key(data.name)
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
def list_deleted_sections(term_id: int, db: Database) -> list[TrashedSectionRead]:
    require_term(db, term_id)
    query = (
        select(Section).where(Section.term_id == term_id, Section.deleted_at.is_not(None))
        .order_by(Section.deleted_at.desc(), Section.name, Section.id)
    )
    return [TrashedSectionRead.model_validate(section) for section in db.scalars(query)]


@router.get("/terms/{term_id}/sections/lesson-counts")
def section_lesson_counts(term_id: int, db: Database) -> list[SectionLessonSummary]:
    require_term(db, term_id)
    query = (
        select(Section.id, func.count(SectionLesson.id))
        .outerjoin(SectionLesson, SectionLesson.section_id == Section.id)
        .where(Section.term_id == term_id, Section.deleted_at.is_(None))
        .group_by(Section.id)
    )
    return [SectionLessonSummary(section_id=section_id, lesson_count=count) for section_id, count in db.execute(query)]


@router.post("/terms/{term_id}/sections/trash/empty", dependencies=write_access)
def empty_section_trash(term_id: int, data: EmptySectionTrashInput, db: Database) -> EmptySectionTrashResult:
    require_term(db, term_id, lock=True)
    archived = (Section.term_id == term_id, Section.deleted_at.is_not(None))
    current_ids = set(db.scalars(select(Section.id).where(*archived).order_by(Section.id).with_for_update()))
    if current_ids != set(data.section_ids):
        raise HTTPException(409, "Çöp kutusu değişti. Güncel listeyi kontrol edip yeniden deneyin.")
    db.execute(delete(Section).where(*archived, Section.id.in_(current_ids)))
    db.commit()
    return EmptySectionTrashResult(deleted_count=len(current_ids))


@router.post("/terms/{term_id}/sections/defaults", dependencies=write_access)
def create_default_sections(term_id: int, db: Database) -> list[SectionRead]:
    require_term(db, term_id, lock=True)
    sections = list(db.scalars(select(Section).where(Section.term_id == term_id)))
    active = {school_section_key(section.name) for section in sections if section.deleted_at is None}
    archived = {school_section_key(section.name) for section in sections if section.deleted_at is not None}
    missing = [name for name in DEFAULT_SECTION_NAMES if school_section_key(name) not in active]
    blocked = [name for name in missing if school_section_key(name) in archived]
    if blocked:
        raise HTTPException(409, "Çöp kutusundaki varsayılan şubeler: " + ", ".join(blocked)
                            + ". Varsayılan şubeleri eklemek için önce Şube Çöp Kutusu’nu boşaltın.")
    db.add_all(Section(term_id=term_id, name=name) for name in missing)
    result = list_sections(term_id, db)
    db.commit()
    return result


@router.post("/terms/{term_id}/sections/school-curriculum", dependencies=write_access)
def apply_school_curriculum(term_id: int, db: Database) -> CurriculumApplyResult:
    require_term(db, term_id, lock=True)
    sections = list(db.scalars(
        select(Section).where(Section.term_id == term_id).order_by(Section.id).with_for_update()
    ))
    sections_by_key: dict[str, list[Section]] = {}
    for section in sections:
        sections_by_key.setdefault(school_section_key(section.name), []).append(section)

    lesson_rows = db.scalars(select(SectionLesson).join(Section).where(Section.term_id == term_id))
    existing: dict[int, dict[str, int]] = {}
    for lesson in lesson_rows:
        existing.setdefault(lesson.section_id, {})[school_lesson_key(lesson.name)] = lesson.weekly_hours

    added_sections = 0
    added_lessons = 0
    skipped_archived = []
    preserved_hour_differences = 0
    for section_name, lessons in SCHOOL_CURRICULUM.items():
        matches = sections_by_key.get(school_section_key(section_name), [])
        if len(matches) > 1:
            raise HTTPException(409, f"{section_name} için birden fazla şube bulundu. Önce şube adlarını ayırt edin.")
        if matches and matches[0].deleted_at is not None:
            skipped_archived.append(section_name)
            continue
        if matches:
            section = matches[0]
        else:
            section = Section(term_id=term_id, name=section_name)
            db.add(section)
            db.flush()
            added_sections += 1
        current = existing.get(section.id, {})
        for code, hours in lessons.items():
            name = school_lesson_name(code)
            key = school_lesson_key(name)
            if key in current:
                if current[key] != hours:
                    preserved_hour_differences += 1
                continue
            db.add(SectionLesson(
                section_id=section.id, name=name, weekly_hours=hours, daily_limit=2,
                max_block_size=min(2, hours),
            ))
            added_lessons += 1
    db.flush()
    has_lessons = select(SectionLesson.id).where(SectionLesson.section_id == Section.id).exists()
    empty_sections = list(db.scalars(
        select(Section).where(Section.term_id == term_id, Section.deleted_at.is_(None), ~has_lessons)
        .order_by(Section.name, Section.id)
    ))
    archived_at = datetime.now(UTC)
    for section in empty_sections:
        section.deleted_at = archived_at
    result = CurriculumApplyResult(
        sections=list_sections(term_id, db), added_sections=added_sections, added_lessons=added_lessons,
        skipped_archived=skipped_archived, preserved_hour_differences=preserved_hour_differences,
        archived_empty_sections=[TrashedSectionRead.model_validate(section) for section in empty_sections],
    )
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
        for teacher_id in lesson.teacher_ids:
            restored_hours[teacher_id] += lesson.weekly_hours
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


@router.post("/terms/{term_id}/sections/trash/undo", dependencies=write_access)
def undo_section_trash(term_id: int, data: UndoSectionTrashInput, db: Database) -> list[SectionRead]:
    require_term(db, term_id, lock=True)
    latest = db.scalar(select(func.max(Section.deleted_at)).where(Section.term_id == term_id))
    if latest is None or latest != data.deleted_at:
        raise HTTPException(409, "Son silme işlemi değişti. Güncel çöp kutusunu kontrol edin.")
    sections = list(db.scalars(
        select(Section).where(Section.term_id == term_id, Section.deleted_at == latest)
        .order_by(Section.id).with_for_update()
    ))
    if {section.id for section in sections} != data.section_ids:
        raise HTTPException(409, "Son silme işlemi değişti. Güncel çöp kutusunu kontrol edin.")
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
        .where(Teacher.deleted_at.is_(None))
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
    if lesson.weekly_hours != data.weekly_hours:
        for teacher_id in sorted(lesson.teacher_ids):
            teacher = db.get(Teacher, teacher_id, with_for_update=True)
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
    requested = (data.teacher_id, data.co_teacher_id, data.third_teacher_id)
    if data.expected_teacher_ids is not None and tuple(data.expected_teacher_ids) != lesson.teacher_ids:
        raise HTTPException(409, "Öğretmen ataması değişti. Programı yenileyin.")
    if data.co_teacher_id is not None and data.teacher_id in (None, data.co_teacher_id):
        raise HTTPException(422, "İkinci öğretmen için önce farklı bir birinci öğretmen seçin.")
    if data.third_teacher_id is not None and (
        data.co_teacher_id is None or data.third_teacher_id in requested[:2]
    ):
        raise HTTPException(422, "Üçüncü öğretmen için önce iki farklı öğretmen seçin.")
    if tuple(value for value in requested if value is not None) != lesson.teacher_ids:
        draft = db.get(TimetableDraft, section.term_id)
        if draft and draft.schedule.get("manual") and any(
            item["lesson_id"] == lesson_id for item in draft.schedule["placements"]
        ):
            raise HTTPException(409, "Öğretmenleri değiştirmek için önce dersin programdaki saatlerini kaldırın.")
    teacher_ids = set(lesson.teacher_ids) | {value for value in requested if value is not None}
    teachers = {
        teacher_id: db.get(Teacher, teacher_id, with_for_update=True)
        for teacher_id in sorted(teacher_ids)
    }
    for teacher_id in requested:
        if teacher_id is None:
            continue
        teacher = teachers[teacher_id]
        if teacher is None or teacher.deleted_at is not None:
            raise HTTPException(status_code=404, detail="Öğretmen bulunamadı.")
        check_assignment_hours(db, teacher, section.term_id, lesson.id, lesson.weekly_hours)
    lesson.teacher_id = data.teacher_id
    lesson.co_teacher_id = data.co_teacher_id
    lesson.third_teacher_id = data.third_teacher_id
    result = LessonRead.model_validate(lesson)
    db.commit()
    return result


@router.delete("/sections/{section_id}/lessons/{lesson_id}", status_code=204, dependencies=write_access)
def remove_lesson(section_id: int, lesson_id: int, db: Database) -> None:
    require_section(db, section_id, lock=True)
    db.delete(require_lesson(db, section_id, lesson_id))
    db.commit()


def lessons_to_copy(db: Database, section_id: int, source_section_id: int, *, lock: bool) -> list[LessonInput]:
    if section_id == source_section_id:
        raise HTTPException(status_code=422, detail="Kaynak ve hedef şube farklı olmalı.")

    # Both directions of a copy acquire locks in the same order.
    sections = {
        id_: require_section(db, id_, lock=lock)
        for id_ in sorted((section_id, source_section_id))
    }
    if sections[section_id].term_id != sections[source_section_id].term_id:
        raise HTTPException(status_code=422, detail="Şubeler aynı döneme ait olmalı.")

    existing = {school_lesson_key(lesson.name) for lesson in section_lessons(db, section_id)}
    missing = []
    for lesson in section_lessons(db, source_section_id):
        key = school_lesson_key(lesson.name)
        if key not in existing:
            missing.append(LessonInput(
                name=lesson.name,
                weekly_hours=lesson.weekly_hours,
                daily_limit=lesson.daily_limit,
                max_block_size=lesson.max_block_size,
            ))
            existing.add(key)
    return missing


@router.get("/sections/{section_id}/copy-lessons-preview")
def preview_copy_lessons(section_id: int, source_section_id: PositiveInteger, db: Database) -> list[LessonInput]:
    return lessons_to_copy(db, section_id, source_section_id, lock=False)


@router.post("/sections/{section_id}/copy-lessons", dependencies=write_access)
def copy_lessons(section_id: int, data: CopyInput, db: Database) -> CopyResult:
    missing = lessons_to_copy(db, section_id, data.source_section_id, lock=True)
    if data.expected_lessons is not None and data.expected_lessons != missing:
        raise HTTPException(409, "Şubenin dersleri değişti. Kaynak şubeyi yeniden seçip önizleyin.")
    db.add_all(SectionLesson(section_id=section_id, **lesson.model_dump()) for lesson in missing)
    db.flush()
    result = CopyResult(
        copied=len(missing),
        lessons=[LessonRead.model_validate(lesson) for lesson in section_lessons(db, section_id)],
    )
    db.commit()
    return result
