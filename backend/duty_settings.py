from datetime import time
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, ConfigDict, Field, StringConstraints
from sqlalchemy import delete, select

from accounts import Database, require_management, require_app_header
from models import DutyDay, DutyPlace, DutyPlaceExclusion, Teacher
from school_calendar import DEFAULT_DUTY_PLACES, duty_place_order, get_term, weekdays


router = APIRouter(prefix="/api/terms", dependencies=[Depends(require_management)])
write_access = [Depends(require_app_header)]
WeekdayRequirements = dict[Annotated[int, Field(ge=1, le=7)], Annotated[int, Field(ge=0, le=2_147_483_647)]]


class DutyDayInput(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    weekday: int = Field(ge=1, le=7)
    start_time: time
    end_time: time
    deputy_principal: Annotated[
        str, StringConstraints(strip_whitespace=True, max_length=120)
    ] | None = None
    deputy_teacher_id: int | None = Field(default=None, gt=0)


class DutyWeekInput(BaseModel):
    days: list[DutyDayInput] = Field(max_length=7)


class DutyPlaceInput(BaseModel):
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)]
    required_teachers: int = Field(ge=1, le=2_147_483_647)
    weekday_requirements: WeekdayRequirements | None = None
    excluded_teacher_ids: set[Annotated[int, Field(ge=1, le=2_147_483_647)]] = Field(
        default_factory=set
    )


class DutyPlaceRead(BaseModel):
    id: int
    name: str
    required_teachers: int
    excluded_teacher_ids: list[int]
    weekday_requirements: WeekdayRequirements = Field(default_factory=dict)

    def required_on(self, weekday: int) -> int:
        return self.weekday_requirements.get(weekday, self.required_teachers)


def default_duty_days() -> list[DutyDayInput]:
    return [DutyDayInput(weekday=weekday, start_time=time(8, 20), end_time=time(14, 55))
            for weekday in range(1, 6)]


def read_place(place: DutyPlace, excluded_ids: list[int]) -> DutyPlaceRead:
    return DutyPlaceRead(
        id=place.id, name=place.name, required_teachers=place.required_teachers,
        excluded_teacher_ids=excluded_ids, weekday_requirements=place.weekday_requirements,
    )


@router.get("/{term_id}/duty-days")
def list_days(term_id: int, db: Database) -> list[DutyDayInput]:
    get_term(db, term_id)
    query = select(DutyDay).where(DutyDay.term_id == term_id).order_by(DutyDay.weekday)
    days = list(db.scalars(query))
    ids = {day.deputy_teacher_id for day in days if day.deputy_teacher_id is not None}
    names = dict(db.execute(select(Teacher.id, Teacher.full_name).where(
        Teacher.id.in_(ids), Teacher.deleted_at.is_(None), Teacher.is_deputy_principal.is_(True),
    )).all()) if ids else {}
    return [
        DutyDayInput(weekday=day.weekday, start_time=day.start_time, end_time=day.end_time,
                     deputy_teacher_id=day.deputy_teacher_id if day.deputy_teacher_id in names else None,
                     deputy_principal=names.get(day.deputy_teacher_id, day.deputy_principal))
        for day in days
    ] or default_duty_days()


@router.put("/{term_id}/duty-days", dependencies=write_access)
def save_days(term_id: int, data: DutyWeekInput, db: Database) -> list[DutyDayInput]:
    requested = {}
    for day in data.days:
        name = weekdays[day.weekday - 1]
        if day.weekday in requested:
            raise HTTPException(422, f"{name} günü birden fazla girilmiş.")
        if day.start_time.tzinfo is not None or day.end_time.tzinfo is not None:
            raise HTTPException(422, f"{name} için yerel saat girin.")
        if day.end_time <= day.start_time:
            raise HTTPException(422, f"{name} günü bitiş saati başlangıçtan sonra olmalı.")
        requested[day.weekday] = day.model_copy(
            update={"deputy_principal": day.deputy_principal or None}
        )

    get_term(db, term_id, lock=True)
    query = select(DutyDay).where(DutyDay.term_id == term_id)
    existing = {day.weekday: day for day in db.scalars(query)}
    ids = {day.deputy_teacher_id for day in requested.values() if day.deputy_teacher_id is not None}
    deputies = set(db.scalars(select(Teacher.id).where(
        Teacher.id.in_(ids), Teacher.deleted_at.is_(None), Teacher.is_deputy_principal.is_(True),
    ).order_by(Teacher.id).with_for_update(read=True))) if ids else set()
    for weekday, day in requested.items():
        if day.deputy_teacher_id is not None and day.deputy_teacher_id not in deputies:
            raise HTTPException(422, f"{weekdays[weekday - 1]} için müdür yardımcısı olarak işaretlenmiş bir kişi seçin.")
        previous = existing.get(weekday)
        if day.deputy_teacher_id is not None:
            day.deputy_principal = None
        elif day.deputy_principal and (previous is None or previous.deputy_principal != day.deputy_principal):
            raise HTTPException(422, f"{weekdays[weekday - 1]} için listeden bir müdür yardımcısı seçin.")
    for weekday in existing.keys() - requested.keys():
        db.delete(existing[weekday])
    for weekday, day in requested.items():
        saved = existing.get(weekday)
        if saved is None:
            db.add(DutyDay(term_id=term_id, **day.model_dump()))
        else:
            saved.start_time = day.start_time
            saved.end_time = day.end_time
            saved.deputy_principal = day.deputy_principal
            saved.deputy_teacher_id = day.deputy_teacher_id
    db.flush()
    result = list_days(term_id, db)
    db.commit()
    return result


@router.get("/{term_id}/duty-places")
def list_places(term_id: int, db: Database) -> list[DutyPlaceRead]:
    get_term(db, term_id)
    query = (
        select(DutyPlace, DutyPlaceExclusion.teacher_id)
        .outerjoin(DutyPlaceExclusion)
        .where(DutyPlace.term_id == term_id)
        .order_by(DutyPlace.name, DutyPlace.id, DutyPlaceExclusion.teacher_id)
    )
    places: dict[int, DutyPlaceRead] = {}
    for place, teacher_id in db.execute(query):
        if place.id not in places:
            places[place.id] = read_place(place, [])
        if teacher_id is not None:
            places[place.id].excluded_teacher_ids.append(teacher_id)
    return sorted(places.values(), key=lambda place: duty_place_order(place.name))


@router.post("/{term_id}/duty-places", status_code=201, dependencies=write_access)
def create_place(term_id: int, data: DutyPlaceInput, db: Database) -> DutyPlaceRead:
    return save_place(term_id, data, db)


@router.put("/{term_id}/duty-places/{place_id}", dependencies=write_access)
def update_place(term_id: int, place_id: int, data: DutyPlaceInput, db: Database) -> DutyPlaceRead:
    return save_place(term_id, data, db, place_id)


def get_place(db: Database, term_id: int, place_id: int) -> DutyPlace:
    place = db.get(DutyPlace, place_id)
    if place is None or place.term_id != term_id:
        raise HTTPException(404, "Nöbet yeri bu dönemde bulunamadı.")
    return place


def save_place(
    term_id: int, data: DutyPlaceInput, db: Database, place_id: int | None = None
) -> DutyPlaceRead:
    get_term(db, term_id, lock=True)
    place = DutyPlace(term_id=term_id) if place_id is None else get_place(db, term_id, place_id)
    names = select(DutyPlace.id, DutyPlace.name).where(DutyPlace.term_id == term_id)
    if any(key != place_id and name.casefold() == data.name.casefold()
           for key, name in db.execute(names)):
        raise HTTPException(409, "Bu dönemde aynı adlı bir nöbet yeri var.")
    if data.excluded_teacher_ids:
        teachers = (
            select(Teacher.id).where(Teacher.id.in_(data.excluded_teacher_ids), Teacher.deleted_at.is_(None))
            .order_by(Teacher.id).with_for_update(read=True, key_share=True)
        )
        if set(db.scalars(teachers)) != data.excluded_teacher_ids:
            raise HTTPException(422, "Seçilen öğretmenlerden biri bulunamadı.")

    place.name = data.name
    place.required_teachers = data.required_teachers
    if data.weekday_requirements is not None:
        place.weekday_requirements = {str(day): count for day, count in data.weekday_requirements.items()}
    db.add(place)
    db.flush()
    query = select(DutyPlaceExclusion).where(DutyPlaceExclusion.place_id == place.id)
    existing = {entry.teacher_id: entry for entry in db.scalars(query)}
    for teacher_id in existing.keys() - data.excluded_teacher_ids:
        db.delete(existing[teacher_id])
    for teacher_id in data.excluded_teacher_ids - existing.keys():
        db.add(DutyPlaceExclusion(place_id=place.id, teacher_id=teacher_id))
    result = read_place(place, sorted(data.excluded_teacher_ids))
    db.commit()
    return result


@router.post("/{term_id}/duty-places/defaults", dependencies=write_access)
def restore_default_places(term_id: int, db: Database) -> list[DutyPlaceRead]:
    get_term(db, term_id, lock=True)
    existing = {name.casefold() for name in db.scalars(
        select(DutyPlace.name).where(DutyPlace.term_id == term_id)
    )}
    db.add_all(
        DutyPlace(term_id=term_id, name=name, required_teachers=count)
        for name, count in DEFAULT_DUTY_PLACES if name.casefold() not in existing
    )
    db.flush()
    result = list_places(term_id, db)
    db.commit()
    return result


@router.delete("/{term_id}/duty-places", status_code=204, dependencies=write_access)
def delete_all_places(term_id: int, db: Database) -> Response:
    get_term(db, term_id, lock=True)
    db.execute(delete(DutyPlace).where(DutyPlace.term_id == term_id))
    db.commit()
    return Response(status_code=204)


@router.delete("/{term_id}/duty-places/{place_id}", status_code=204, dependencies=write_access)
def delete_place(term_id: int, place_id: int, db: Database) -> Response:
    get_term(db, term_id, lock=True)
    db.delete(get_place(db, term_id, place_id))
    db.commit()
    return Response(status_code=204)
