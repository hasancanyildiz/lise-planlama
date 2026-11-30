from datetime import UTC, datetime
from typing import Annotated

from fastapi import APIRouter, Body, Depends, HTTPException, Response

from accounts import Database, require_admin, require_app_header
from models import TimetableDraft
from school_calendar import get_term
from timetable_demo import generate_demo_schedule
from timetable_edits import MoveLesson, StaleTimetable, SwapLessons, edit_timetable
from timetable_preflight import load_timetable_inputs
from timetable_solver import TimetableConflict, TimetableSchedule, generate_timetable


router = APIRouter(prefix="/api/terms", dependencies=[Depends(require_admin)])
write_access = [Depends(require_app_header)]


@router.get("/timetable-demo")
def demo_timetable() -> TimetableSchedule:
    try:
        return generate_demo_schedule()
    except TimetableConflict as error:
        raise HTTPException(422, str(error)) from error
    except TimeoutError as error:
        raise HTTPException(503, str(error)) from error


class TimetableDraftRead(TimetableSchedule):
    generated_at: datetime
    edited_at: datetime | None
    revision: int


def draft_view(draft: TimetableDraft) -> TimetableDraftRead:
    return TimetableDraftRead(
        generated_at=draft.generated_at, edited_at=draft.edited_at,
        revision=draft.revision, **draft.schedule,
    )


def save_draft(db: Database, draft: TimetableDraft, schedule: TimetableSchedule) -> TimetableDraftRead:
    draft.revision = (draft.revision or 0) + 1
    draft.schedule = schedule.model_dump(mode="json")
    result = draft_view(draft)
    db.commit()
    return result


@router.get("/{term_id}/timetable/draft")
def read_timetable_draft(term_id: int, db: Database, response: Response) -> TimetableDraftRead | None:
    response.headers["Cache-Control"] = "no-store"
    get_term(db, term_id)
    draft = db.get(TimetableDraft, term_id)
    if draft is None:
        return None
    return draft_view(draft)


@router.post("/{term_id}/timetable/draft", dependencies=write_access)
def generate_timetable_draft(term_id: int, db: Database) -> TimetableDraftRead:
    get_term(db, term_id, lock=True)
    inputs = load_timetable_inputs(db, term_id, lock_sources=True)
    try:
        schedule = generate_timetable(inputs)
    except TimetableConflict as error:
        raise HTTPException(status_code=422, detail=str(error)) from error
    except TimeoutError as error:
        raise HTTPException(status_code=503, detail=str(error)) from error

    draft = db.get(TimetableDraft, term_id)
    if draft is None:
        draft = TimetableDraft(term_id=term_id)
        db.add(draft)
    draft.generated_at = datetime.now(UTC)
    draft.edited_at = None
    return save_draft(db, draft, schedule)


@router.put("/{term_id}/timetable/draft/placements", dependencies=write_access)
def update_timetable_placements(
    term_id: int,
    data: Annotated[MoveLesson | SwapLessons, Body(discriminator="operation")],
    db: Database,
) -> TimetableDraftRead:
    get_term(db, term_id, lock=True)
    draft = db.get(TimetableDraft, term_id)
    if draft is None:
        raise HTTPException(404, "Önce bu dönem için bir ders taslağı üretin.")
    if draft.revision != data.revision:
        raise HTTPException(409, "Taslak değişmiş. Sayfayı yenileyip güncel programı kontrol edin.")

    inputs = load_timetable_inputs(db, term_id, lock_sources=True)
    try:
        schedule = edit_timetable(inputs, TimetableSchedule.model_validate(draft.schedule), data)
    except StaleTimetable as error:
        raise HTTPException(409, str(error)) from error
    except TimetableConflict as error:
        raise HTTPException(422, str(error)) from error
    draft.edited_at = datetime.now(UTC)
    return save_draft(db, draft, schedule)
