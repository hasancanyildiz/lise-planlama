from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select

from accounts import Database, require_management, require_app_header
from models import (LessonSlot, SchoolTerm, Teacher, TeacherAvailabilityConfirmation,
                     TeacherDayPreference, TeacherSlotPreference)
from timetable_preflight import load_timetable_inputs


router = APIRouter(
    prefix="/api/teachers",
    dependencies=[Depends(require_management)],
)


class PreferenceInput(BaseModel):
    lesson_slot_id: int = Field(gt=0)
    status: Literal["preferred", "unavailable"]


class PreferenceRead(PreferenceInput):
    model_config = ConfigDict(from_attributes=True)


class DayPreferenceInput(BaseModel):
    weekday: int = Field(ge=1, le=7)
    status: Literal["preferred", "required"]


class DayPreferenceRead(DayPreferenceInput):
    model_config = ConfigDict(from_attributes=True)


class AvailabilityInput(BaseModel):
    preferences: list[PreferenceInput]
    day_preferences: list[DayPreferenceInput] | None = None
    confirm: bool = False


class AvailabilityConfirmationRead(BaseModel):
    confirmed: bool


def availability_confirmation(db: Database, teacher_id: int, term_id: int) -> AvailabilityConfirmationRead:
    record = db.get(TeacherAvailabilityConfirmation, (teacher_id, term_id))
    inputs = load_timetable_inputs(db, term_id, extra_teacher_id=teacher_id)
    confirmed = record is not None and record.fingerprint == inputs.availability_fingerprint(teacher_id)
    return AvailabilityConfirmationRead(confirmed=confirmed)


def require_teacher_and_term(
    db: Database, teacher_id: int, term_id: int, *, lock_term: bool = False
) -> None:
    if db.get(SchoolTerm, term_id, with_for_update=lock_term) is None:
        raise HTTPException(status_code=404, detail="Dönem bulunamadı.")
    teacher = db.get(Teacher, teacher_id, with_for_update=lock_term)
    if teacher is None or teacher.deleted_at is not None:
        raise HTTPException(status_code=404, detail="Öğretmen bulunamadı.")


def term_preferences(
    db: Database, teacher_id: int, term_id: int
) -> list[TeacherSlotPreference]:
    query = (
        select(TeacherSlotPreference)
        .join(LessonSlot, LessonSlot.id == TeacherSlotPreference.lesson_slot_id)
        .where(
            TeacherSlotPreference.teacher_id == teacher_id,
            LessonSlot.term_id == term_id,
        )
        .order_by(LessonSlot.weekday, LessonSlot.period_number)
    )

    return list(db.scalars(query))


def term_day_preferences(
    db: Database, teacher_id: int, term_id: int
) -> list[TeacherDayPreference]:
    query = (
        select(TeacherDayPreference)
        .where(
            TeacherDayPreference.teacher_id == teacher_id,
            TeacherDayPreference.term_id == term_id,
        )
        .order_by(TeacherDayPreference.weekday)
    )
    return list(db.scalars(query))


def replace_day_preferences(
    db: Database, teacher_id: int, term_id: int, preferences: list[DayPreferenceInput]
) -> None:
    requested = {item.weekday: item.status for item in preferences}
    if len(requested) != len(preferences):
        raise HTTPException(
            status_code=422, detail="Bir gün için birden fazla boş gün kuralı gönderildi."
        )

    for preference in term_day_preferences(db, teacher_id, term_id):
        new_status = requested.pop(preference.weekday, None)
        if new_status is None:
            db.delete(preference)
        else:
            preference.status = new_status

    for weekday, status in requested.items():
        db.add(
            TeacherDayPreference(
                teacher_id=teacher_id, term_id=term_id, weekday=weekday, status=status
            )
        )


@router.get("/{teacher_id}/terms/{term_id}/availability")
def get_availability(
    teacher_id: int, term_id: int, db: Database
) -> list[PreferenceRead]:
    require_teacher_and_term(db, teacher_id, term_id)
    return [
        PreferenceRead.model_validate(preference)
        for preference in term_preferences(db, teacher_id, term_id)
    ]


@router.get("/{teacher_id}/terms/{term_id}/day-preferences")
def get_day_preferences(
    teacher_id: int, term_id: int, db: Database
) -> list[DayPreferenceRead]:
    require_teacher_and_term(db, teacher_id, term_id)
    return [
        DayPreferenceRead.model_validate(preference)
        for preference in term_day_preferences(db, teacher_id, term_id)
    ]


@router.get("/{teacher_id}/terms/{term_id}/availability/confirmation")
def get_availability_confirmation(teacher_id: int, term_id: int, db: Database) -> AvailabilityConfirmationRead:
    require_teacher_and_term(db, teacher_id, term_id)
    return availability_confirmation(db, teacher_id, term_id)


def record_availability_confirmation(db: Database, teacher_id: int, term_id: int) -> None:
    inputs = load_timetable_inputs(db, term_id, extra_teacher_id=teacher_id)
    if not inputs.slots:
        raise HTTPException(422, "Uygunluğu onaylamak için önce dönemin ders saatlerini kaydedin.")
    record = db.get(TeacherAvailabilityConfirmation, (teacher_id, term_id))
    fingerprint = inputs.availability_fingerprint(teacher_id)
    if record is None:
        db.add(TeacherAvailabilityConfirmation(teacher_id=teacher_id, term_id=term_id, fingerprint=fingerprint))
    else:
        record.fingerprint = fingerprint


@router.put("/{teacher_id}/terms/{term_id}/availability/confirmation",
            dependencies=[Depends(require_app_header)])
def confirm_availability(teacher_id: int, term_id: int, db: Database) -> AvailabilityConfirmationRead:
    require_teacher_and_term(db, teacher_id, term_id, lock_term=True)
    record_availability_confirmation(db, teacher_id, term_id)
    db.commit()
    return AvailabilityConfirmationRead(confirmed=True)


@router.put(
    "/{teacher_id}/terms/{term_id}/availability",
    dependencies=[Depends(require_app_header)],
)
def save_availability(
    teacher_id: int, term_id: int, data: AvailabilityInput, db: Database
) -> list[PreferenceRead]:
    require_teacher_and_term(db, teacher_id, term_id, lock_term=True)
    requested = {item.lesson_slot_id: item.status for item in data.preferences}
    if len(requested) != len(data.preferences):
        raise HTTPException(
            status_code=422, detail="Bir ders saati için birden fazla tercih gönderildi."
        )

    valid_slots = set(
        db.scalars(select(LessonSlot.id).where(LessonSlot.term_id == term_id))
    )
    if requested.keys() - valid_slots:
        raise HTTPException(
            status_code=422, detail="Ders saatlerinin hepsi seçilen döneme ait olmalı."
        )

    if data.day_preferences is not None:
        replace_day_preferences(db, teacher_id, term_id, data.day_preferences)

    for preference in term_preferences(db, teacher_id, term_id):
        new_status = requested.pop(preference.lesson_slot_id, None)
        if new_status is None:
            db.delete(preference)
        else:
            preference.status = new_status

    for lesson_slot_id, status in requested.items():
        db.add(
            TeacherSlotPreference(
                teacher_id=teacher_id, lesson_slot_id=lesson_slot_id, status=status
            )
        )

    db.flush()
    result = [
        PreferenceRead.model_validate(preference)
        for preference in term_preferences(db, teacher_id, term_id)
    ]
    if data.confirm:
        record_availability_confirmation(db, teacher_id, term_id)
    db.commit()
    return result
