from datetime import date, time

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import delete, select

from accounts import Database, require_management, require_app_header
from models import DutyPlace, LessonSlot, SchoolTerm, Section


router = APIRouter(prefix="/api/terms", dependencies=[Depends(require_management)])
write_access = [Depends(require_app_header)]
weekdays = ("Pazartesi", "Salı", "Çarşamba", "Perşembe", "Cuma", "Cumartesi", "Pazar")
DEFAULT_LESSON_PERIODS = (
    (time(8, 20), time(9)), (time(9), time(9, 40)),
    (time(9, 55), time(10, 35)), (time(10, 35), time(11, 15)),
    (time(11, 30), time(12, 10)), (time(12, 10), time(12, 50)),
    (time(13, 35), time(14, 15)), (time(14, 15), time(14, 55)),
)
DEFAULT_SECTION_NAMES = tuple(f"{grade}-{letter}" for grade in range(9, 13) for letter in "ABCDEF")
DEFAULT_DUTY_PLACES = (("Bahçe", 3), ("Zemin Kat", 1), ("1. Kat", 3), ("2. Kat", 2), ("3. Kat", 2))
_DUTY_PLACE_ORDER = {name.casefold(): index for index, (name, _) in enumerate(DEFAULT_DUTY_PLACES)}


def duty_place_order(name: str) -> tuple[int, str]:
    key = name.strip().casefold()
    return _DUTY_PLACE_ORDER.get(key, len(_DUTY_PLACE_ORDER)), key


class TermCreate(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    start_date: date
    end_date: date


class TermRead(TermCreate):
    model_config = ConfigDict(from_attributes=True)
    id: int


class SectionCounts(BaseModel):
    grade_9: int = Field(ge=0, le=26)
    grade_10: int = Field(ge=0, le=26)
    grade_11: int = Field(ge=0, le=26)
    grade_12: int = Field(ge=0, le=26)


class TermSetup(TermCreate):
    section_counts: SectionCounts | None = None


class SlotInput(BaseModel):
    weekday: int = Field(ge=1, le=7)
    period_number: int = Field(ge=1, le=2_147_483_647)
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
def create_term(data: TermSetup, db: Database, use_default_lesson_slots: bool = True) -> TermRead:
    term = SchoolTerm(**term_values(TermCreate(name=data.name, start_date=data.start_date, end_date=data.end_date)))
    db.add(term)
    db.flush()
    names = DEFAULT_SECTION_NAMES
    if data.section_counts is not None:
        counts = data.section_counts.model_dump()
        names = tuple(f"{grade}-{chr(ord('A') + index)}"
                      for grade in range(9, 13) for index in range(counts[f"grade_{grade}"]))
    db.add_all(Section(term_id=term.id, name=name) for name in names)
    db.add_all(DutyPlace(term_id=term.id, name=name, required_teachers=count)
               for name, count in DEFAULT_DUTY_PLACES)
    if use_default_lesson_slots:
        db.add_all(LessonSlot(term_id=term.id, **slot.model_dump()) for slot in default_lesson_slots())
    result = TermRead.model_validate(term)
    db.commit()
    return result


@router.get("/default-lesson-slots")
def default_lesson_slots() -> list[SlotInput]:
    return [
        SlotInput(weekday=weekday, period_number=period, start_time=start, end_time=end)
        for weekday in range(1, 6)
        for period, (start, end) in enumerate(DEFAULT_LESSON_PERIODS, start=1)
    ]


@router.put("/{term_id}", dependencies=write_access)
def update_term(term_id: int, data: TermCreate, db: Database) -> TermRead:
    values = term_values(data)
    term = get_term(db, term_id, lock=True)
    term.name = values["name"]
    term.start_date = data.start_date
    term.end_date = data.end_date
    db.commit()
    return TermRead.model_validate(term)


@router.delete("/{term_id}", status_code=204, dependencies=write_access)
def delete_term(term_id: int, db: Database) -> None:
    term = get_term(db, term_id, lock=True)
    # These two foreign keys predate the cascading term references.
    db.execute(delete(Section).where(Section.term_id == term_id))
    db.execute(delete(LessonSlot).where(LessonSlot.term_id == term_id))
    db.delete(term)
    db.commit()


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
def save_lesson_slots(
    term_id: int, data: WeekInput, db: Database, only_if_empty: bool = False,
) -> list[SlotRead]:
    requested = validate_week(data.slots)
    get_term(db, term_id, lock=True)
    existing = {(slot.weekday, slot.period_number): slot for slot in term_slots(db, term_id)}
    if only_if_empty and existing:
        raise HTTPException(
            status_code=409,
            detail="Bu dönemin saatleri başka bir oturumda kaydedildi. Güncel saatleri görmek için sayfayı yenileyin.",
        )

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
