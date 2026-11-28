from datetime import date, time

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select

from accounts import Database, require_admin, require_app_header
from models import LessonSlot, SchoolTerm


router = APIRouter(prefix="/api/terms", dependencies=[Depends(require_admin)])
write_access = [Depends(require_app_header)]
weekdays = ("Pazartesi", "Salı", "Çarşamba", "Perşembe", "Cuma", "Cumartesi", "Pazar")


class TermCreate(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    start_date: date
    end_date: date


class TermRead(TermCreate):
    model_config = ConfigDict(from_attributes=True)
    id: int


class SlotInput(BaseModel):
    weekday: int = Field(ge=1, le=7)
    period_number: int = Field(ge=1)
    start_time: time
    end_time: time


class SlotRead(SlotInput):
    model_config = ConfigDict(from_attributes=True)
    id: int


class WeekInput(BaseModel):
    slots: list[SlotInput]


def term_values(data: TermCreate) -> dict:
    name = data.name.strip()
    if not name:
        raise HTTPException(status_code=422, detail="Dönem adı boş olamaz.")
    if data.end_date < data.start_date:
        raise HTTPException(
            status_code=422,
            detail="Bitiş tarihi başlangıç tarihinden önce olamaz.",
        )
    return data.model_dump() | {"name": name}


def get_term(db: Database, term_id: int, *, lock: bool = False) -> SchoolTerm:
    term = db.get(SchoolTerm, term_id, with_for_update=lock)
    if term is None:
        raise HTTPException(status_code=404, detail="Dönem bulunamadı.")
    return term


def term_slots(db: Database, term_id: int) -> list[LessonSlot]:
    query = (
        select(LessonSlot)
        .where(LessonSlot.term_id == term_id)
        .order_by(LessonSlot.weekday, LessonSlot.period_number)
    )
    return list(db.scalars(query))


@router.get("")
def list_terms(db: Database) -> list[TermRead]:
    query = select(SchoolTerm).order_by(SchoolTerm.start_date.desc(), SchoolTerm.id.desc())
    return [TermRead.model_validate(term) for term in db.scalars(query)]


@router.post("", status_code=201, dependencies=write_access)
def create_term(data: TermCreate, db: Database) -> TermRead:
    term = SchoolTerm(**term_values(data))
    db.add(term)
    db.flush()
    result = TermRead.model_validate(term)
    db.commit()
    return result


@router.put("/{term_id}", dependencies=write_access)
def update_term(term_id: int, data: TermCreate, db: Database) -> TermRead:
    values = term_values(data)
    term = get_term(db, term_id, lock=True)
    term.name = values["name"]
    term.start_date = data.start_date
    term.end_date = data.end_date
    db.commit()
    return TermRead.model_validate(term)


@router.get("/{term_id}/lesson-slots")
def list_lesson_slots(term_id: int, db: Database) -> list[SlotRead]:
    get_term(db, term_id)
    return [SlotRead.model_validate(slot) for slot in term_slots(db, term_id)]


def validate_week(slots: list[SlotInput]) -> dict[tuple[int, int], SlotInput]:
    ordered = sorted(slots, key=lambda slot: (slot.weekday, slot.period_number))
    result = {}
    previous = None
    for slot in ordered:
        key = (slot.weekday, slot.period_number)
        day = weekdays[slot.weekday - 1]
        if key in result:
            raise HTTPException(
                status_code=422,
                detail=f"{day} günü {slot.period_number}. ders birden fazla girilmiş.",
            )
        if slot.start_time.tzinfo is not None or slot.end_time.tzinfo is not None:
            raise HTTPException(status_code=422, detail="Ders saatlerini yerel saat olarak girin.")
        if slot.end_time <= slot.start_time:
            raise HTTPException(
                status_code=422,
                detail=f"{day} {slot.period_number}. dersin bitişi başlangıçtan sonra olmalı.",
            )
        if previous and previous.weekday == slot.weekday and previous.end_time > slot.start_time:
            raise HTTPException(
                status_code=422,
                detail=f"{day} günü ders saatleri çakışıyor veya ders numarasına göre sıralı değil.",
            )
        result[key] = slot
        previous = slot
    return result


@router.put("/{term_id}/lesson-slots", dependencies=write_access)
def save_lesson_slots(term_id: int, data: WeekInput, db: Database) -> list[SlotRead]:
    requested = validate_week(data.slots)
    get_term(db, term_id, lock=True)
    existing = {(slot.weekday, slot.period_number): slot for slot in term_slots(db, term_id)}

    for key, slot in existing.items():
        if key not in requested:
            db.delete(slot)

    saved = []
    for key, data_slot in requested.items():
        slot = existing.get(key)
        if slot is None:
            slot = LessonSlot(term_id=term_id, **data_slot.model_dump())
            db.add(slot)
        else:
            slot.start_time = data_slot.start_time
            slot.end_time = data_slot.end_time
        saved.append(slot)

    db.flush()
    result = [SlotRead.model_validate(slot) for slot in saved]
    db.commit()
    return result
