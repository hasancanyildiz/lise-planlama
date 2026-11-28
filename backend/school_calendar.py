from datetime import date

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select

from accounts import Database, require_admin, require_app_header
from models import SchoolTerm


router = APIRouter(
    prefix="/api/terms",
    dependencies=[Depends(require_admin)],
)


class TermRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    name: str
    start_date: date
    end_date: date


class TermCreate(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    start_date: date
    end_date: date


@router.get("")
def list_terms(db: Database) -> list[TermRead]:
    sorgu = select(SchoolTerm).order_by(
        SchoolTerm.start_date.desc(),
        SchoolTerm.id.desc(),
    )
    return [TermRead.model_validate(donem) for donem in db.scalars(sorgu)]


@router.post("", status_code=201, dependencies=[Depends(require_app_header)])
def create_term(data: TermCreate, db: Database) -> TermRead:
    name = data.name.strip()

    if not name:
        raise HTTPException(status_code=422, detail="Dönem adı boş olamaz.")

    if data.end_date < data.start_date:
        raise HTTPException(
            status_code=422,
            detail="Bitiş tarihi başlangıç tarihinden önce olamaz.",
        )

    donem = SchoolTerm(
        name=name,
        start_date=data.start_date,
        end_date=data.end_date,
    )
    db.add(donem)
    db.commit()
    db.refresh(donem)

    return TermRead.model_validate(donem)