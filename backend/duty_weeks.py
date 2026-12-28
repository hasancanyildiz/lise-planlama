import json
from collections import Counter, defaultdict
from datetime import UTC, date, datetime, timedelta
from hashlib import sha256
from io import BytesIO
from typing import Annotated

from fastapi import APIRouter, Depends, File, Form, HTTPException, Response, UploadFile
from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill
from ortools.graph.python.max_flow import SimpleMaxFlow
from ortools.graph.python.min_cost_flow import SimpleMinCostFlow
from pydantic import BaseModel, Field
from sqlalchemy import select

from accounts import Database, require_management, require_app_header
from duty_count_imports import read_duty_count_rows
from duty_drafts import REFERENCE_PATH, DutyInputs, destination_issue, duty_name_key, load_inputs, save_draft
from duty_publications import PublicationInfo, publication_info
from duty_settings import DutyDayInput, list_days
from duty_solver import DutyAssignment, DutyPost, DutySchedule, DutyTeacher, DutyTotal, DutyWeek, ScheduledDay
from file_imports import read_upload
from models import DutyCountAdjustment, DutyDraft, DutyPublication, SchoolTerm, Teacher, TeacherDutyWeekday
from school_calendar import duty_place_order, get_term, weekdays
from spreadsheet_layout import wrapped_row_height
from timetable_imports import safe_workbook


router = APIRouter(prefix="/api/terms", dependencies=[Depends(require_management)])
write = [Depends(require_app_header)]
base = "/{term_id}/duty-weeks"
XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


class WeekDetails(BaseModel):
    week: DutyWeek
    saved: bool
    draft_revision: int | None
    published: PublicationInfo | None
    published_matches: bool = False


class WeekEdit(BaseModel):
    week: DutyWeek
    apply_settings: bool = False


class RosterIssue(BaseModel):
    day: date
    place_id: int | None
    place_name: str
    teacher_name: str
    message: str


class WeekPreview(BaseModel):
    week: DutyWeek
    issues: list[str] = Field(default_factory=list)
    unresolved: list[RosterIssue] = Field(default_factory=list)


class DutySuggestion(BaseModel):
    day: date
    place_name: str
    teacher: DutyTeacher
    total_before: int
    place_before: int
    reasons: list[str]


class DutySuggestionPreview(WeekPreview):
    suggestions: list[DutySuggestion] = Field(default_factory=list)


class CandidateRequest(WeekEdit):
    day: date
    place_id: int


class DutyCandidate(DutyTeacher):
    reason: str | None = None


class DutyPlaceTotal(BaseModel):
    place_id: int
    place_name: str
    published_assignments: int
    adjustment: int
    assignments: int


class DutyRosterTotal(DutyTotal):
    published_assignments: int
    adjustment: int
    duty_exempt: bool
    is_deputy_principal: bool = False
    allowed_weekdays: list[int] = Field(default_factory=list)
    places: list[DutyPlaceTotal]


class AdjustDutyTotal(BaseModel):
    total: int | None = Field(ge=0, le=2_147_483_647)
    expected_published: int = Field(ge=0)
    expected_adjustment: int
    place_id: int | None = Field(default=None, gt=0)


class DutyWeekdaySelection(BaseModel):
    weekdays: set[Annotated[int, Field(ge=1, le=7)]] = Field(max_length=7)


def term_draft(db: Database, term_id: int) -> tuple[DutyDraft | None, DutySchedule]:
    row = db.get(DutyDraft, term_id)
    return row, DutySchedule.model_validate(row.schedule) if row else DutySchedule(weeks=[], totals=[])


def publications(db: Database, term_id: int) -> list[DutyPublication]:
    query = select(DutyPublication).where(DutyPublication.term_id == term_id).order_by(DutyPublication.version.desc())
    return list(db.scalars(query))


def published_weeks(rows: list[DutyPublication]) -> dict[date, DutyWeek]:
    if not rows:
        return {}
    schedule = DutySchedule.model_validate(rows[0].schedule)
    return {week.starts_on: week for week in schedule.weeks}


def roster_totals(weeks: list[DutyWeek], inputs: DutyInputs) -> list[DutyTotal]:
    counts: Counter[int] = Counter()
    names = {teacher.id: teacher.full_name for teacher in inputs.teachers.values()}
    for week in weeks:
        for day in week.days:
            if not day.cancelled:
                for post in day.posts:
                    for teacher in post.teachers:
                        counts[teacher.id] += 1
                        names.setdefault(teacher.id, teacher.full_name)
    return [DutyTotal(teacher=DutyTeacher(id=id_, full_name=name), assignments=counts[id_])
            for id_, name in sorted(names.items(), key=lambda entry: (-counts[entry[0]], entry[1], entry[0]))]


def adjusted_roster_totals(db: Database, term_id: int, weeks: list[DutyWeek], inputs: DutyInputs) -> list[DutyRosterTotal]:
    edits = {row.teacher_id: row for row in db.scalars(select(DutyCountAdjustment)
             .where(DutyCountAdjustment.term_id == term_id))}
    names: dict[int, str] = {}
    counts: Counter[tuple[int, int]] = Counter()
    for week in sorted(weeks, key=lambda item: item.starts_on):
        for day in week.days:
            if day.cancelled:
                continue
            for post in day.posts:
                names[post.place_id] = post.place_name
                counts.update((teacher.id, post.place_id) for teacher in post.teachers)
    names.update((place.id, place.name) for place in inputs.places)
    ordered = sorted(names.items(), key=lambda item: duty_place_order(item[1]))
    totals = []
    for teacher in inputs.teachers.values():
        edit = edits.get(teacher.id)
        place_edits = edit.place_adjustments if edit else {}
        places = []
        for place_id, name in ordered:
            published = counts[teacher.id, place_id]
            delta = place_edits.get(str(place_id), 0)
            places.append(DutyPlaceTotal(place_id=place_id, place_name=name,
                                         published_assignments=published, adjustment=delta,
                                         assignments=max(0, published + delta)))
        delta = edit.adjustment if edit else 0
        totals.append(DutyRosterTotal(
            teacher=DutyTeacher(id=teacher.id, full_name=teacher.full_name),
            published_assignments=sum(place.published_assignments for place in places),
            adjustment=delta, assignments=max(0, sum(place.assignments for place in places) + delta),
            duty_exempt=teacher.duty_exempt, is_deputy_principal=teacher.is_deputy_principal,
            allowed_weekdays=sorted(inputs.allowed_days.get(teacher.id, set())), places=places,
        ))
    return totals


def validate_monday(term: SchoolTerm, monday: date) -> None:
    if monday.weekday() != 0 or monday > term.end_date or (term.start_date - monday).days > 6:
        raise HTTPException(422, "Seçili dönemle kesişen bir pazartesi tarihi girin.")


def blank_week(term: SchoolTerm, monday: date, inputs: DutyInputs) -> DutyWeek:
    if not inputs.places:
        raise HTTPException(422, "Önce seçili döneme nöbet yeri ekleyin.")
    rules = {rule.weekday: rule for rule in inputs.days}
    dates = [(monday + timedelta(days=day - 1), rule) for day, rule in sorted(rules.items())]
    days = [
        ScheduledDay(date=current, weekday=rule.weekday, start_time=rule.start_time, end_time=rule.end_time,
                     deputy_principal=rule.deputy_principal, deputy_teacher_id=rule.deputy_teacher_id, posts=[
                         DutyPost(place_id=place.id, place_name=place.name, teachers=[],
                                  required_teachers=place.required_on(rule.weekday))
                         for place in inputs.places
                     ])
        for current, rule in dates if term.start_date <= current <= term.end_date
    ]
    if not days:
        raise HTTPException(422, "Bu hafta için nöbet günü bulunamadı. Nöbet günlerini veya okul takvimini kontrol edin.")
    return DutyWeek(starts_on=monday, days=days, partial=len(days) < len(rules))


def editable_week(db: Database, term: SchoolTerm, monday: date, draft: DutySchedule,
                  inputs: DutyInputs) -> tuple[DutyWeek, bool]:
    validate_monday(term, monday)
    saved = next((item for item in draft.weeks if item.starts_on == monday), None)
    if saved is None:
        source = published_weeks(publications(db, term.id)).get(monday)
        if source is None:
            return blank_week(term, monday, inputs), False
        saved = source.model_copy(update={"edit_revision": 0}, deep=True)
        found = False
    else:
        found = True
    result = saved.model_copy(deep=True)
    result.duty_notes = result.duty_notes or draft.duty_notes
    places = {place.id: place for place in inputs.places}
    deputies = {rule.weekday: (rule.deputy_principal, rule.deputy_teacher_id) for rule in inputs.days}
    for day in result.days:
        day.deputy_principal, day.deputy_teacher_id = (None, None) if day.cancelled else deputies.get(day.weekday, (None, None))
        for post in day.posts:
            if post.required_teachers is None:
                place = places.get(post.place_id)
                post.required_teachers = place.required_on(day.weekday) if place else len(post.teachers)
    return result, found


def week_signature(week: DutyWeek) -> dict:
    return week.model_dump(mode="json", exclude={"edit_revision"})


def assignment_issue(teacher, day: ScheduledDay, post: DutyPost, term: SchoolTerm, inputs: DutyInputs) -> str | None:
    if day.cancelled:
        return "Bu gün için nöbet iptal edilmiş."
    place = next((place for place in inputs.places if place.id == post.place_id), None)
    rule = DutyDayInput(weekday=day.weekday, start_time=day.start_time, end_time=day.end_time,
                        deputy_principal=day.deputy_principal)
    return destination_issue(teacher, teacher.full_name, term, day, post, rule, place, inputs, reference_week=True)


def week_with_current_settings(term: SchoolTerm, monday: date,
                               inputs: DutyInputs, original: DutyWeek) -> DutyWeek:
    result = blank_week(term, monday, inputs)
    result.edit_revision = original.edit_revision
    result.duty_notes = original.duty_notes
    cancelled = {day.date for day in original.days if day.cancelled}
    for day in result.days:
        if day.date in cancelled:
            day.cancelled = True
            day.deputy_principal = None
            day.deputy_teacher_id = None
    return result


def week_edit_context(db: Database, term: SchoolTerm, monday: date, data: WeekEdit,
                      draft: DutySchedule, inputs: DutyInputs, *, complete: bool = False) -> tuple[DutyWeek, DutyWeek]:
    original, _ = editable_week(db, term, monday, draft, inputs)
    base_week = week_with_current_settings(term, monday, inputs, original) if data.apply_settings else original
    return original, validate_week(term, base_week, data.week, inputs, complete=complete)


def validate_week(
    term: SchoolTerm, original: DutyWeek, incoming: DutyWeek, inputs: DutyInputs, *, complete: bool = False,
) -> DutyWeek:
    if incoming.starts_on != original.starts_on:
        raise HTTPException(422, "Taslak haftası seçilen tarihle eşleşmiyor.")
    if incoming.edit_revision != original.edit_revision:
        raise HTTPException(409, "Bu hafta değişmiş. Güncel tabloyu yeniden açın.")
    if len(incoming.days) != len(original.days):
        raise HTTPException(422, "Haftanın günleri eksik veya fazla.")
    known_places = {place.id: place for place in inputs.places}
    seen = set()
    clean = original.model_copy(deep=True)
    clean.duty_notes = incoming.duty_notes
    for original_day, changed_day in zip(clean.days, incoming.days, strict=True):
        if (original_day.date, original_day.start_time, original_day.end_time, original_day.cancelled) != (
            changed_day.date, changed_day.start_time, changed_day.end_time, changed_day.cancelled,
        ) or len(original_day.posts) != len(changed_day.posts):
            raise HTTPException(409, "Haftanın gün, saat veya nöbet yeri ayarları değişmiş. Önizlemeyi yenileyin.")
        if not term.start_date <= original_day.date <= term.end_date:
            raise HTTPException(422, "Taslakta dönem dışında kalan bir gün var.")
        if not original_day.cancelled and {post.place_id for post in original_day.posts} != known_places.keys():
            raise HTTPException(409, "Nöbet yerleri değişmiş. Güncel ayarları bu haftaya uygulayın.")
        rule = DutyDayInput(weekday=original_day.weekday, start_time=original_day.start_time,
                            end_time=original_day.end_time, deputy_principal=original_day.deputy_principal)
        for post, changed_post in zip(original_day.posts, changed_day.posts, strict=True):
            if post.place_id != changed_post.place_id:
                raise HTTPException(422, "Nöbet yerlerini değiştirmek için nöbet ayarlarını kullanın.")
            place = known_places.get(post.place_id)
            if place is None:
                raise HTTPException(422, f"{post.place_name} artık nöbet yerleri listesinde yok.")
            if original_day.cancelled:
                if changed_post.teachers:
                    raise HTTPException(422, "İptal edilen güne nöbetçi atanamaz.")
                continue
            required = place.required_on(original_day.weekday)
            label = f"{original_day.date:%d.%m.%Y} · {weekdays[original_day.weekday - 1]} · {post.place_name}"
            if changed_post.required_teachers != required or post.required_teachers != required:
                raise HTTPException(409, f"{label}: Gereken sayı {required}. Güncel ayarları bu haftaya uygulayın.")
            post.required_teachers = required
            post.teachers = []
            assigned = len(changed_post.teachers)
            if assigned > required or (complete and assigned != required):
                raise HTTPException(422, f"{label}: Tam {required} öğretmen gerekiyor, {assigned} atanmış.")
            for assignment in changed_post.teachers:
                if assignment.id in seen:
                    raise HTTPException(422, f"{assignment.full_name} aynı haftada birden fazla nöbete atanmış.")
                teacher = inputs.teachers.get(assignment.id)
                issue = destination_issue(teacher, assignment.full_name, term, original_day, post,
                                          rule, place, inputs, reference_week=True)
                if issue:
                    raise HTTPException(422, issue)
                seen.add(assignment.id)
                post.teachers.append(DutyAssignment(id=teacher.id, full_name=teacher.full_name, locked=assignment.locked))
    return clean


@router.get(base + "/index")
def list_week_index(term_id: int, db: Database, response: Response) -> dict:
    response.headers["Cache-Control"] = "no-store"
    get_term(db, term_id)
    _, draft = term_draft(db, term_id)
    rows = publications(db, term_id)
    published = published_weeks(rows)
    return {
        "drafts": [week.starts_on for week in draft.weeks],
        "published": sorted(published),
        "totals": adjusted_roster_totals(db, term_id, list(published.values()), load_inputs(db, term_id)),
        "reference_available": REFERENCE_PATH.is_file(),
    }


@router.put(base + "/totals/{teacher_id}/allowed-days", dependencies=write)
def update_duty_weekdays(term_id: int, teacher_id: int, data: DutyWeekdaySelection, db: Database) -> list[int]:
    get_term(db, term_id, lock=True)
    teacher = db.get(Teacher, teacher_id, with_for_update=True)
    if teacher is None or teacher.deleted_at is not None:
        raise HTTPException(404, "Öğretmen bulunamadı.")
    if not teacher.eligible_for_regular_duty:
        raise HTTPException(422, "Nöbet günü yalnızca nöbete dahil öğretmenlere atanabilir.")
    active_days = {day.weekday for day in list_days(term_id, db)}
    if not data.weekdays <= active_days:
        raise HTTPException(422, "Yalnızca haftalık nöbet düzeninde açık olan günleri seçin.")
    records = {record.weekday: record for record in db.scalars(select(TeacherDutyWeekday).where(
        TeacherDutyWeekday.term_id == term_id, TeacherDutyWeekday.teacher_id == teacher_id,
    ))}
    for weekday in records.keys() - data.weekdays:
        db.delete(records[weekday])
    db.add_all(TeacherDutyWeekday(term_id=term_id, teacher_id=teacher_id, weekday=weekday)
               for weekday in data.weekdays - records.keys())
    db.commit()
    return sorted(data.weekdays)


@router.put(base + "/totals/{teacher_id}", dependencies=write)
def adjust_duty_total(term_id: int, teacher_id: int, data: AdjustDutyTotal, db: Database) -> DutyRosterTotal:
    get_term(db, term_id, lock=True)
    inputs = load_inputs(db, term_id)
    if teacher_id not in inputs.teachers:
        raise HTTPException(404, "Öğretmen bulunamadı.")
    weeks = list(published_weeks(publications(db, term_id)).values())
    item = next(item for item in adjusted_roster_totals(db, term_id, weeks, inputs) if item.teacher.id == teacher_id)
    place = next((row for row in item.places if row.place_id == data.place_id), None)
    if data.place_id is not None and place is None:
        raise HTTPException(404, "Nöbet yeri bulunamadı.")
    baseline = place.published_assignments if place else sum(row.assignments for row in item.places)
    previous_adjustment = place.adjustment if place else item.adjustment
    if (baseline, previous_adjustment) != (data.expected_published, data.expected_adjustment):
        raise HTTPException(409, "Nöbet sayısı değişti. Güncel sayıyı kontrol edip tekrar deneyin.")
    adjustment = 0 if data.total is None else data.total - baseline
    if not -2_147_483_648 <= adjustment <= 2_147_483_647:
        raise HTTPException(422, "Nöbet sayısı düzeltmesi izin verilen aralığı aşıyor.")
    existing = db.get(DutyCountAdjustment, (term_id, teacher_id))
    place_edits = dict(existing.place_adjustments) if existing else {}
    overall_adjustment = item.adjustment
    if place is None:
        overall_adjustment = adjustment
    elif adjustment:
        place_edits[str(place.place_id)] = adjustment
    else:
        place_edits.pop(str(place.place_id), None)
    store_duty_adjustments(db, term_id, teacher_id, existing, overall_adjustment, place_edits)
    db.flush()
    result = next(row for row in adjusted_roster_totals(db, term_id, weeks, inputs) if row.teacher.id == teacher_id)
    db.commit()
    return result


def store_duty_adjustments(db: Database, term_id: int, teacher_id: int, existing: DutyCountAdjustment | None,
                           overall_adjustment: int, place_edits: dict[str, int]) -> None:
    if overall_adjustment or place_edits:
        if existing is None:
            existing = DutyCountAdjustment(term_id=term_id, teacher_id=teacher_id)
            db.add(existing)
        existing.adjustment = overall_adjustment
        existing.place_adjustments = place_edits
    elif existing is not None:
        db.delete(existing)


def duty_count_import_plan(db: Database, term_id: int, contents: bytes, *, lock: bool = False) -> dict:
    get_term(db, term_id, lock=lock)
    inputs = load_inputs(db, term_id)
    weeks = list(published_weeks(publications(db, term_id)).values())
    totals = adjusted_roster_totals(db, term_id, weeks, inputs)
    names = defaultdict(list)
    for total in totals:
        names[duty_name_key(total.teacher.full_name)].append(total)
    rows = read_duty_count_rows(contents, {place.id: place.name for place in inputs.places})
    place_names = {place.id: place.name for place in inputs.places}
    ready, issues = [], []
    for row in rows:
        matches = names[duty_name_key(row.name)]
        if row.issue or len(matches) != 1:
            reason = row.issue or ("Birden fazla öğretmen eşleşti." if matches else "Öğretmen bulunamadı.")
            issues.append({"row": row.row, "name": row.name, "message": reason})
            continue
        item = matches[0]
        counts = {place.place_id: place for place in item.places}
        ready.append({
            "row": row.row, "name": item.teacher.full_name, "teacher_id": item.teacher.id,
            "places": [
                {"place_id": key, "place_name": place_names[key], "total": value,
                 "current": counts[key].assignments, "published": counts[key].published_assignments,
                 "adjustment": counts[key].adjustment}
                for key, value in row.counts.items()
            ],
        })
    payload = {"ready": ready, "issues": issues}
    token = sha256(json.dumps([term_id, sha256(contents).hexdigest(), payload], sort_keys=True).encode()).hexdigest()
    return {**payload, "review_token": token}


@router.post(base + "/totals/import-preview", dependencies=write)
def preview_duty_count_import(term_id: int, db: Database, response: Response, file: UploadFile = File(...)) -> dict:
    response.headers["Cache-Control"] = "no-store"
    _, contents = read_upload(file)
    return duty_count_import_plan(db, term_id, contents)


@router.post(base + "/totals/import-confirm", dependencies=write)
def confirm_duty_count_import(term_id: int, db: Database, review_token: str = Form(...),
                              file: UploadFile = File(...)) -> dict:
    _, contents = read_upload(file)
    plan = duty_count_import_plan(db, term_id, contents, lock=True)
    if plan["review_token"] != review_token or not plan["ready"]:
        raise HTTPException(409, "Dosya veya nöbet sayıları değişti. Önizlemeyi yenileyin.")
    for row in plan["ready"]:
        teacher_id = row["teacher_id"]
        existing = db.get(DutyCountAdjustment, (term_id, teacher_id))
        place_edits = dict(existing.place_adjustments) if existing else {}
        for place in row["places"]:
            key = str(place["place_id"])
            delta = place["total"] - place["published"]
            if delta:
                place_edits[key] = delta
            else:
                place_edits.pop(key, None)
        store_duty_adjustments(db, term_id, teacher_id, existing, existing.adjustment if existing else 0, place_edits)
    db.commit()
    return {"updated": len(plan["ready"]), "skipped": len(plan["issues"])}


@router.get(base + "/{monday}")
def get_week(term_id: int, monday: date, db: Database, response: Response) -> WeekDetails:
    response.headers["Cache-Control"] = "no-store"
    term = get_term(db, term_id)
    saved, draft = term_draft(db, term_id)
    inputs = load_inputs(db, term_id)
    week, exists = editable_week(db, term, monday, draft, inputs)
    rows = publications(db, term_id)
    history = week_versions(rows, monday, include_hidden=True) if monday in published_weeks(rows) else []
    latest_row, published = history[0] if history else (None, None)
    return WeekDetails(week=week, saved=exists, draft_revision=saved.revision if saved else None,
                       published=publication_info(latest_row) if latest_row else None,
                       published_matches=published is not None and week_signature(published) == week_signature(week))


@router.put(base + "/{monday}", dependencies=write)
def save_week(term_id: int, monday: date, data: WeekEdit, db: Database) -> WeekDetails:
    term = get_term(db, term_id, lock=True)
    row, draft = term_draft(db, term_id)
    inputs = load_inputs(db, term_id)
    original, week = week_edit_context(db, term, monday, data, draft, inputs, complete=True)
    week.edit_revision = max(original.edit_revision, row.revision if row else 0) + 1
    if draft.reference_week:
        for other in draft.weeks:
            if other.starts_on != monday:
                previous, _ = editable_week(db, term, other.starts_on, draft, inputs)
                other.days = previous.days
                other.duty_notes = previous.duty_notes
    draft.weeks = sorted([item for item in draft.weeks if item.starts_on != monday] + [week],
                         key=lambda item: item.starts_on)
    draft.reference_week = False
    draft.totals = roster_totals(draft.weeks, inputs)
    if row is None:
        row = DutyDraft(term_id=term_id, generated_at=datetime.now(UTC))
        db.add(row)
    saved = save_draft(db, row, draft)
    return WeekDetails(week=week, saved=True, draft_revision=saved.revision, published=None)


@router.post(base + "/{monday}/settings-preview", dependencies=write)
def preview_week_settings(term_id: int, monday: date, data: WeekEdit, db: Database) -> WeekPreview:
    term = get_term(db, term_id)
    _, draft = term_draft(db, term_id)
    inputs = load_inputs(db, term_id)
    original, _ = editable_week(db, term, monday, draft, inputs)
    if data.week.edit_revision != original.edit_revision or data.week.starts_on != monday:
        raise HTTPException(409, "Hafta değişmiş. Güncel tabloyu açıp yeniden deneyin.")
    week = week_with_current_settings(term, monday, inputs, original)
    old_cells = {(day.date, post.place_id): (day, post) for day in data.week.days for post in day.posts}
    issues = []
    for day in week.days:
        for post in day.posts:
            previous = old_cells.pop((day.date, post.place_id), None)
            if previous is None:
                issues.append(f"{weekdays[day.weekday - 1]} · {post.place_name}: Nöbet hücresi eklenecek.")
                continue
            old_day, old_post = previous
            label = f"{weekdays[day.weekday - 1]} · {post.place_name}"
            if old_day.start_time != day.start_time or old_day.end_time != day.end_time:
                issues.append(f"{label}: Saat {day.start_time:%H:%M}–{day.end_time:%H:%M} olacak.")
            if old_post.required_teachers != post.required_teachers:
                issues.append(f"{label}: Gerekli öğretmen sayısı {old_post.required_teachers} → {post.required_teachers}.")
            for assignment in sorted(old_post.teachers, key=lambda item: not item.locked):
                teacher = inputs.teachers.get(assignment.id)
                reason = assignment_issue(teacher, day, post, term, inputs) if teacher else "Öğretmen artık listede yok."
                if reason or len(post.teachers) >= post.required_teachers:
                    issues.append(f"{label}: {assignment.full_name} kaldırılacak. {reason or 'Yeni kontenjan dolu.'}")
                else:
                    post.teachers.append(assignment)
    for day, post in old_cells.values():
        names = ", ".join(item.full_name for item in post.teachers)
        issues.append(f"{weekdays[day.weekday - 1]} · {post.place_name}: Hücre kaldırılacak."
                      + (f" Atamalar: {names}." if names else ""))
    return WeekPreview(week=week, issues=issues)


@router.post(base + "/{monday}/candidates", dependencies=write)
def week_candidates(term_id: int, monday: date, data: CandidateRequest, db: Database) -> list[DutyCandidate]:
    term = get_term(db, term_id)
    _, draft = term_draft(db, term_id)
    inputs = load_inputs(db, term_id)
    _, week = week_edit_context(db, term, monday, data, draft, inputs)
    cell = next(((day, post) for day in week.days for post in day.posts
                 if day.date == data.day and post.place_id == data.place_id), None)
    if cell is None:
        raise HTTPException(404, "Nöbet hücresi bulunamadı.")
    day, post = cell
    assigned = {teacher.id for day_ in week.days for post_ in day_.posts for teacher in post_.teachers}
    return [
        DutyCandidate(id=teacher.id, full_name=teacher.full_name,
                      reason="Bu hafta zaten nöbeti var." if teacher.id in assigned
                      else assignment_issue(teacher, day, post, term, inputs))
        for teacher in inputs.teachers.values()
        if not teacher.is_deputy_principal
    ]


def duty_suggestion_history(
    week: DutyWeek, published: list[DutyWeek],
) -> tuple[dict[int, int], dict[int, int]]:
    weekdays_by_teacher: dict[int, Counter[int]] = defaultdict(Counter)
    previous_places: dict[int, int] = {}
    previous_monday = week.starts_on - timedelta(days=7)
    # For equally frequent days, prefer the one used most recently.
    earlier = sorted((item for item in published if item.starts_on < week.starts_on),
                     key=lambda item: item.starts_on, reverse=True)
    for past in earlier:
        for day in past.days:
            if day.cancelled:
                continue
            for post in day.posts:
                for teacher in post.teachers:
                    weekdays_by_teacher[teacher.id][day.weekday] += 1
                    if past.starts_on == previous_monday:
                        previous_places[teacher.id] = post.place_id
    usual_days = {teacher_id: counts.most_common(1)[0][0] for teacher_id, counts in weekdays_by_teacher.items()}
    return usual_days, previous_places


def count_ranks(counts: list[int]) -> dict[int, int]:
    return {count: rank for rank, count in enumerate(sorted(set(counts)))}


def place_rewards_by_teacher(
    candidate_places: dict[int, set[int]], place_counts: dict[int, dict[int, int]],
) -> dict[tuple[int, int], int]:
    teachers_by_place: dict[int, list[int]] = defaultdict(list)
    for teacher_id, places in candidate_places.items():
        for place_id in places:
            teachers_by_place[place_id].append(teacher_id)

    rewards = {}
    for place_id, teacher_ids in teachers_by_place.items():
        counts = {teacher_id: place_counts[teacher_id].get(place_id, 0) for teacher_id in teacher_ids}
        ranks = count_ranks(list(counts.values()))
        for teacher_id, count in counts.items():
            rewards[teacher_id, place_id] = len(ranks) - 1 - ranks[count]
    return rewards


def suggest_assignments(
    week: DutyWeek, term: SchoolTerm, inputs: DutyInputs, totals: list[DutyRosterTotal],
    published: list[DutyWeek],
) -> DutySuggestionPreview:
    assigned = {teacher.id for day in week.days for post in day.posts for teacher in post.teachers}
    teachers = sorted(
        (teacher for teacher in inputs.teachers.values() if teacher.id not in assigned and teacher.eligible_for_regular_duty),
        key=lambda teacher: (duty_name_key(teacher.full_name), teacher.id),
    )
    cells = [(day, post, (post.required_teachers or 0) - len(post.teachers))
             for day in week.days if not day.cancelled for post in day.posts
             if len(post.teachers) < (post.required_teachers or 0)]
    if not cells:
        return DutySuggestionPreview(week=week)

    # Build candidates one day and duty place at a time. A teacher has one node
    # shared by all of their eligible cells, so the solution spans the whole week.
    candidates_by_teacher: dict[int, list[int]] = defaultdict(list)
    candidate_counts: Counter[int] = Counter()
    for cell_index, (day, post, _) in enumerate(cells):
        for teacher in teachers:
            if assignment_issue(teacher, day, post, term, inputs) is None:
                candidates_by_teacher[teacher.id].append(cell_index)
                candidate_counts[cell_index] += 1
    teachers = [teacher for teacher in teachers if teacher.id in candidates_by_teacher]
    limit = min(len(teachers), sum(capacity for _, _, capacity in cells))

    totals_by_teacher = {item.teacher.id: item for item in totals}
    overall_counts = {teacher.id: totals_by_teacher[teacher.id].assignments if teacher.id in totals_by_teacher else 0
                      for teacher in teachers}
    overall_ranks = count_ranks(list(overall_counts.values()))
    usual_days, previous_places = duty_suggestion_history(week, published)
    place_counts = {teacher.id: {
        place.place_id: place.assignments for place in totals_by_teacher[teacher.id].places
    } if teacher.id in totals_by_teacher else {} for teacher in teachers}
    candidate_places = {
        teacher.id: {cells[index][1].place_id for index in candidates_by_teacher[teacher.id]}
        for teacher in teachers
    }
    peer_rewards = place_rewards_by_teacher(candidate_places, place_counts)
    # Award positive scores only for actual preferences. A filler assignment
    # should not earn a fairness point merely because some cell is available.
    # Each weight exceeds the sum of all lower priorities for the whole week.
    fill_weight = limit + 1
    balance_weight = fill_weight**2
    max_place_rank = len({post.place_id for _, post, _ in cells}) - 1
    peer_weight = (limit * max_place_rank + 1) * balance_weight
    rotation_weight = (limit * max(peer_rewards.values(), default=0) + 1) * peer_weight
    total_weight = (limit + 1) * rotation_weight

    flow = SimpleMinCostFlow()
    source = 0
    first_cell = len(teachers) + 1
    sink = first_cell + len(cells)
    # The bypass allows the solver to leave slots empty when filling them would
    # give up a higher-priority preference.
    assignment_arcs = []
    suggested_count = 0
    suggestions: list[DutySuggestion] = []
    if limit:
        bypass = flow.add_arc_with_capacity_and_unit_cost(source, sink, limit, 0)
        for cell_node, (_, _, capacity) in enumerate(cells, start=first_cell):
            flow.add_arc_with_capacity_and_unit_cost(cell_node, sink, min(limit, capacity), 0)
        for teacher_node, teacher in enumerate(teachers, start=1):
            # Decreasing rank is equivalent to rewarding every cumulative
            # low-count group that includes this teacher.
            rank_reward = len(overall_ranks) - 1 - overall_ranks[overall_counts[teacher.id]]
            flow.add_arc_with_capacity_and_unit_cost(source, teacher_node, 1, -rank_reward * total_weight)
            counts = place_counts[teacher.id]
            indices = candidates_by_teacher[teacher.id]
            place_ids = candidate_places[teacher.id]
            previous_place = previous_places.get(teacher.id)
            rotation_possible = previous_place in place_ids and len(place_ids) > 1
            ranks = count_ranks([counts.get(place, 0) for place in place_ids])
            for cell_index in indices:
                day, post, _ = cells[cell_index]
                balance_reward = len(ranks) - 1 - ranks[counts.get(post.place_id, 0)]
                score = (
                    (rotation_possible and post.place_id != previous_place) * rotation_weight
                    + peer_rewards.get((teacher.id, post.place_id), 0) * peer_weight
                    + balance_reward * balance_weight
                    + fill_weight
                    + (usual_days.get(teacher.id) == day.weekday)
                )
                arc = flow.add_arc_with_capacity_and_unit_cost(teacher_node, first_cell + cell_index, 1, -score)
                assignment_arcs.append((arc, teacher_node, cell_index))
        flow.set_node_supply(source, limit)
        flow.set_node_supply(sink, -limit)
        if flow.solve() != flow.OPTIMAL:
            raise HTTPException(503, "Nöbet önerileri hesaplanamadı. Tekrar deneyin.")
        suggested_count = limit - flow.flow(bypass)
        for arc, teacher_node, cell_index in assignment_arcs:
            if flow.flow(arc):
                teacher = teachers[teacher_node - 1]
                day, post, _ = cells[cell_index]
                person = DutyAssignment(id=teacher.id, full_name=teacher.full_name)
                post.teachers.append(person)
                total = overall_counts[teacher.id]
                counts = place_counts[teacher.id]
                place_count = counts.get(post.place_id, 0)
                places = candidate_places[teacher.id]
                previous_place = previous_places.get(teacher.id)
                reasons = []
                if overall_ranks[total] < len(overall_ranks) - 1:
                    reasons.append("Toplam nöbeti bazı adaylardan daha az.")
                if previous_place in places and len(places) > 1 and post.place_id != previous_place:
                    reasons.append("Geçen haftadan farklı bir yer.")
                if peer_rewards.get((teacher.id, post.place_id), 0):
                    reasons.append("Bu yerde bazı uygun adaylardan daha az nöbet tuttu.")
                if any(counts.get(place, 0) > place_count for place in places):
                    reasons.append("Bu yerde kendi diğer nöbet yerlerinin bazılarına göre daha az nöbet tuttu.")
                if usual_days.get(teacher.id) == day.weekday:
                    reasons.append("En sık nöbet tuttuğu gün.")
                suggestions.append(DutySuggestion(day=day.date, place_name=post.place_name, teacher=person,
                                                  total_before=total, place_before=place_count, reasons=reasons))

    issues = []
    for cell_index, (day, post, capacity) in enumerate(cells):
        missing = (post.required_teachers or 0) - len(post.teachers)
        if missing:
            reason = ("Uygun adaylar vardı. Haftalık dağılımda bu yer boş kaldı."
                      if candidate_counts[cell_index] > capacity - missing
                      else "Boş kalan yerler için başka uygun öğretmen bulunamadı.")
            issues.append(f"{weekdays[day.weekday - 1]} · {post.place_name}: {missing} yer boş. {reason}")
    if issues and assignment_arcs:
        capacity_check = SimpleMaxFlow()
        for teacher_node in range(1, first_cell):
            capacity_check.add_arc_with_capacity(source, teacher_node, 1)
        for cell_node, (_, _, capacity) in enumerate(cells, start=first_cell):
            capacity_check.add_arc_with_capacity(cell_node, sink, min(limit, capacity))
        for _, teacher_node, cell_index in assignment_arcs:
            capacity_check.add_arc_with_capacity(teacher_node, first_cell + cell_index, 1)
        if capacity_check.solve(source, sink) == capacity_check.OPTIMAL:
            difference = capacity_check.optimal_flow() - suggested_count
            if difference > 0:
                issues.insert(0, f"Nöbet ve yer dengesi öncelikleri nedeniyle {difference} ek yer doldurulmadı.")
    suggestions.sort(key=lambda item: (item.day, duty_place_order(item.place_name), duty_name_key(item.teacher.full_name)))
    return DutySuggestionPreview(week=week, issues=issues, suggestions=suggestions)


@router.post(base + "/{monday}/suggestions", dependencies=write)
def suggest_week(term_id: int, monday: date, data: WeekEdit, db: Database) -> DutySuggestionPreview:
    term = get_term(db, term_id)
    _, draft = term_draft(db, term_id)
    inputs = load_inputs(db, term_id)
    _, week = week_edit_context(db, term, monday, data, draft, inputs)
    other_weeks = [item for start, item in published_weeks(publications(db, term_id)).items() if start != monday]
    totals = adjusted_roster_totals(db, term_id, other_weeks, inputs)
    return suggest_assignments(week, term, inputs, totals, other_weeks)


@router.delete(base + "/{monday}", status_code=204, dependencies=write)
def delete_week_draft(term_id: int, monday: date, edit_revision: int, db: Database) -> Response:
    term = get_term(db, term_id, lock=True)
    validate_monday(term, monday)
    row, draft = term_draft(db, term_id)
    week = next((item for item in draft.weeks if item.starts_on == monday), None)
    if row is None or week is None or week.edit_revision != edit_revision:
        raise HTTPException(409, "Haftanın taslağı değişmiş veya silinmiş. Güncel tabloyu açın.")
    draft.weeks = [item for item in draft.weeks if item.starts_on != monday]
    draft.overrides = [item for item in draft.overrides if not monday <= item.date <= monday + timedelta(days=6)]
    draft.totals = roster_totals(draft.weeks, load_inputs(db, term_id))
    if not draft.weeks:
        draft.reference_week = False
    save_draft(db, row, draft)
    return Response(status_code=204)


class PublishWeek(BaseModel):
    edit_revision: int = Field(ge=0)


@router.post(base + "/{monday}/publish", dependencies=write)
def publish_week(term_id: int, monday: date, data: PublishWeek, db: Database) -> PublicationInfo:
    term = get_term(db, term_id, lock=True)
    row, draft = term_draft(db, term_id)
    inputs = load_inputs(db, term_id)
    week, exists = editable_week(db, term, monday, draft, inputs)
    if not exists or row is None or data.edit_revision != week.edit_revision:
        raise HTTPException(409, "Yayımlamadan önce haftanın güncel taslağını kaydedin.")
    week = validate_week(term, week, week, inputs, complete=True)
    if not any(day.deputy_teacher_id is not None or any(post.teachers for post in day.posts)
               for day in week.days if not day.cancelled):
        raise HTTPException(422, "Yayımlamak için en az bir nöbetçi öğretmen atayın.")
    rows = publications(db, term_id)
    published = published_weeks(rows)
    if monday in published and week_signature(published[monday]) == week_signature(week):
        return publication_info(week_versions(rows, monday, include_hidden=True)[0][0])
    published[monday] = week
    return store_publication(db, term, row, rows, published, inputs, published_week_start=monday)


def store_publication(db: Database, term: SchoolTerm, row: DutyDraft, rows: list[DutyPublication],
                      published: dict[date, DutyWeek], inputs: DutyInputs, **change) -> PublicationInfo:
    weeks = [published[start] for start in sorted(published)]
    row.revision = (row.revision or 0) + 1
    snapshot = DutySchedule(weeks=weeks, totals=roster_totals(weeks, inputs), **change)
    publication = DutyPublication(term_id=term.id, version=rows[0].version + 1 if rows else 1,
                                  draft_revision=row.revision, term_name=term.name,
                                  published_at=datetime.now(UTC), schedule=snapshot.model_dump(mode="json"))
    db.add(publication)
    db.commit()
    return publication_info(publication)


@router.delete(base + "/{monday}/publication", status_code=204, dependencies=write)
def withdraw_week_publication(term_id: int, monday: date, version: int, db: Database) -> Response:
    term = get_term(db, term_id, lock=True)
    validate_monday(term, monday)
    rows = publications(db, term_id)
    published = published_weeks(rows)
    if monday not in published or week_versions(rows, monday, include_hidden=True)[0][0].version != version:
        raise HTTPException(409, "Haftanın yayındaki sürümü değişmiş. Güncel tabloyu açın.")
    del published[monday]
    save_week_withdrawal(db, term, monday, rows, published)
    return Response(status_code=204)


def save_week_withdrawal(db: Database, term: SchoolTerm, monday: date, rows: list[DutyPublication],
                         published: dict[date, DutyWeek]) -> None:
    term_id = term.id
    row, _ = term_draft(db, term_id)
    if row is None:
        row = DutyDraft(term_id=term_id, generated_at=datetime.now(UTC),
                        schedule=DutySchedule(weeks=[], totals=[]).model_dump(mode="json"))
        db.add(row)
    store_publication(db, term, row, rows, published, load_inputs(db, term_id), withdrawn_week_start=monday)


def week_versions(rows: list[DutyPublication], monday: date,
                  *, include_hidden: bool = False) -> list[tuple[DutyPublication, DutyWeek]]:
    matches = []
    previous = None
    for row in reversed(rows):
        schedule = DutySchedule.model_validate(row.schedule)
        week = next((item for item in schedule.weeks if item.starts_on == monday), None)
        if week is None:
            previous = None
            continue
        signature = week_signature(week)
        if signature != previous or schedule.published_week_start == monday:
            if include_hidden or monday not in schedule.hidden_history_weeks:
                matches.append((row, week))
            previous = signature
    return list(reversed(matches))


@router.get(base + "/{monday}/history")
def week_history(term_id: int, monday: date, db: Database, response: Response) -> list[PublicationInfo]:
    response.headers["Cache-Control"] = "no-store"
    get_term(db, term_id)
    return [publication_info(row) for row, _ in week_versions(publications(db, term_id), monday)]


@router.delete(base + "/{monday}/history/{version}", status_code=204, dependencies=write)
def delete_week_version(term_id: int, monday: date, version: int, db: Database) -> Response:
    term = get_term(db, term_id, lock=True)
    rows = publications(db, term_id)
    history = week_versions(rows, monday, include_hidden=True)
    versions = [row.version for row, _ in history]
    if not any(row.version == version for row, _ in week_versions(rows, monday)):
        raise HTTPException(404, "Bu haftanın seçilen yayın sürümü bulunamadı.")
    index = versions.index(version)
    if index == 0 and monday in published_weeks(rows):
        row = history[index][0]
        snapshot = DutySchedule.model_validate(row.schedule)
        snapshot.hidden_history_weeks.append(monday)
        row.schedule = snapshot.model_dump(mode="json")
        db.commit()
        return Response(status_code=204)
    next_version = versions[index - 1] if index > 0 else None
    removed = week_signature(history[index][1])

    # Publication rows hold cumulative term snapshots. Remove only this week's
    # selected revision from each snapshot that inherited it.
    for row in rows:
        if row.version < version or (next_version is not None and row.version >= next_version):
            continue
        snapshot = DutySchedule.model_validate(row.schedule)
        remaining = [
            week for week in snapshot.weeks
            if week.starts_on != monday or week_signature(week) != removed
        ]
        if len(remaining) == len(snapshot.weeks):
            continue
        snapshot.weeks = remaining
        counts = Counter(assignment.id for week in remaining for day in week.days
                         if not day.cancelled for post in day.posts for assignment in post.teachers)
        for total in snapshot.totals:
            total.assignments = counts[total.teacher.id]
        snapshot.overrides = [
            item for item in snapshot.overrides if not monday <= item.date <= monday + timedelta(days=6)
        ]
        if snapshot.published_week_start == monday:
            snapshot.published_week_start = None
        row.schedule = snapshot.model_dump(mode="json")

    db.commit()
    return Response(status_code=204)


def excel_rows(week: DutyWeek) -> list[list[str | None]]:
    return [
        ["Nöbet yeri", *[weekdays[day.weekday - 1] for day in week.days]],
        ["Tarih", *[day.date.isoformat() for day in week.days]],
        ["Nöbet saati", *[f"{day.start_time:%H:%M}–{day.end_time:%H:%M}" for day in week.days]],
        ["Nöbetçi müdür yardımcısı", *[None for _ in week.days]],
    ]


def week_place_names(week: DutyWeek) -> dict[int, str]:
    names = {post.place_id: post.place_name for day in week.days for post in day.posts}
    return dict(sorted(names.items(), key=lambda item: duty_place_order(item[1])))


@router.get(base + "/{monday}/template")
def download_week_template(term_id: int, monday: date, db: Database, apply_settings: bool = False) -> Response:
    term = get_term(db, term_id)
    _, draft = term_draft(db, term_id)
    inputs = load_inputs(db, term_id)
    week, _ = editable_week(db, term, monday, draft, inputs)
    if apply_settings:
        week = week_with_current_settings(term, monday, inputs, week)
    return week_workbook(week, filled=False, filename=f"nobet-sablonu-{monday.isoformat()}.xlsx")


@router.get(base + "/{monday}/export")
def download_saved_week(term_id: int, monday: date, db: Database, published: bool = False) -> Response:
    term = get_term(db, term_id)
    validate_monday(term, monday)
    if published:
        week = published_weeks(publications(db, term_id)).get(monday)
    else:
        _, draft = term_draft(db, term_id)
        week = next((item for item in draft.weeks if item.starts_on == monday), None)
        if week is not None:
            week, _ = editable_week(db, term, monday, draft, load_inputs(db, term_id))
    if week is None:
        raise HTTPException(404, "İndirilecek nöbet çizelgesi bulunamadı.")
    kind = "yayin" if published else "taslak"
    return week_workbook(week, filled=True, filename=f"nobet-{kind}-{monday.isoformat()}.xlsx")


def week_workbook(week: DutyWeek, *, filled: bool, filename: str) -> Response:
    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "Nöbet Çizelgesi"
    rows = excel_rows(week)
    if filled:
        rows[3][1:] = [day.deputy_principal for day in week.days]
    else:
        rows = [rows[0], rows[3]]
    sheet.freeze_panes = f"B{len(rows) + 1}"
    widths = [32] + [28] * len(week.days)
    for row in rows:
        sheet.append(row)
    for place_id, name in week_place_names(week).items():
        values = []
        for day in week.days:
            post = next((item for item in day.posts if item.place_id == place_id), None)
            values.append("\n".join(teacher.full_name for teacher in post.teachers) if filled and post else None)
        row = [name, *values]
        sheet.append(row)
        sheet.row_dimensions[sheet.max_row].height = wrapped_row_height(row, widths)
    for column, width in enumerate(widths, start=1):
        sheet.column_dimensions[sheet.cell(1, column).column_letter].width = width
    for cell in sheet[1]:
        cell.fill = PatternFill("solid", fgColor="245646")
        cell.font = Font(bold=True, color="FFFFFF")
    for row in sheet.iter_rows(min_row=2, max_col=len(week.days) + 1):
        for cell in row:
            if isinstance(cell.value, str):
                cell.data_type = "s"
            cell.alignment = Alignment(wrap_text=True, vertical="top")
            cell.number_format = "@"
    guide = workbook.create_sheet("Kullanım")
    guide.column_dimensions["A"].width = 105
    guide.append(["Her nöbetçi öğretmeni hücreye ayrı satırda yazın (Alt+Enter)."])
    guide.append(["Gün ve nöbet yeri başlıklarını koruyun. Boş hücreler önizlemede eksik görünür."])
    guide.append(["Aktarımda uygulamada seçilen hafta ve nöbet saatleri kullanılır."])
    guide.append(["Nöbetçi müdür yardımcıları Haftalık nöbet düzeninden alınır."])
    guide.append(["Örnek hücre: Ayşe Yılmaz, satır sonu, Ali Demir."])
    output = BytesIO()
    workbook.save(output)
    workbook.close()
    return Response(output.getvalue(), media_type=XLSX, headers={
        "Content-Disposition": f'attachment; filename="{filename}"', "Cache-Control": "no-store",
    })


def preview_roster_names(week: DutyWeek, term: SchoolTerm, inputs: DutyInputs,
                         rows: dict[int, list[list[str]]]) -> WeekPreview:
    places = week_place_names(week)
    names = defaultdict(list)
    for teacher in inputs.teachers.values():
        names[duty_name_key(teacher.full_name)].append(teacher)
    seen = set()
    unresolved = []
    for day_index, day in enumerate(week.days):
        for post in day.posts:
            post.teachers = []
        posts = {post.place_id: post for post in day.posts}
        for place_id, cells in rows.items():
            post = posts.get(place_id)
            for name in cells[day_index]:
                matches = names[duty_name_key(name)]
                reason = None
                if post is None or day.cancelled or post.required_teachers == 0:
                    reason = "Bu hücre nöbete açık değil."
                elif len(matches) != 1:
                    reason = "İsim tek bir öğretmen kaydıyla eşleşmedi."
                else:
                    teacher = matches[0]
                    if teacher.id in seen:
                        reason = "Öğretmene bu hafta zaten nöbet atanmış."
                    elif len(post.teachers) >= post.required_teachers:
                        reason = "Bu hücredeki kontenjan dolu."
                    else:
                        reason = assignment_issue(teacher, day, post, term, inputs)
                if reason:
                    unresolved.append(RosterIssue(day=day.date, place_id=post.place_id if post and not day.cancelled else None,
                                                   place_name=places[place_id], teacher_name=name, message=reason))
                else:
                    post.teachers.append(DutyAssignment(id=teacher.id, full_name=teacher.full_name))
                    seen.add(teacher.id)
    return WeekPreview(week=week, unresolved=unresolved)


@router.post(base + "/{monday}/example-preview", dependencies=write)
def preview_week_example(term_id: int, monday: date, db: Database, response: Response) -> WeekPreview:
    response.headers["Cache-Control"] = "no-store"
    if not REFERENCE_PATH.is_file():
        raise HTTPException(404, "Bu kurulumda örnek nöbet haftası bulunmuyor.")
    term = get_term(db, term_id)
    _, draft = term_draft(db, term_id)
    inputs = load_inputs(db, term_id)
    week, _ = editable_week(db, term, monday, draft, inputs)
    reference = json.loads(REFERENCE_PATH.read_text(encoding="utf-8"))
    places = {duty_name_key(name): place_id for place_id, name in week_place_names(week).items()}
    missing = [name for name in reference["places"] if duty_name_key(name) not in places]
    if missing:
        raise HTTPException(422, "Önce bu nöbet yerlerini oluşturun: " + ", ".join(missing) + ".")
    rows = {
        places[duty_name_key(name)]: [assignments[day.weekday - 1] if day.weekday <= len(assignments) else [] for day in week.days]
        for name, assignments in reference["places"].items()
    }
    week.duty_notes = reference.get("duties", [])
    return preview_roster_names(week, term, inputs, rows)


@router.post(base + "/{monday}/excel-preview", dependencies=write)
def preview_week_excel(term_id: int, monday: date, db: Database, response: Response,
                       file: UploadFile = File(...), apply_settings: bool = False) -> WeekPreview:
    response.headers["Cache-Control"] = "no-store"
    term = get_term(db, term_id)
    _, draft = term_draft(db, term_id)
    inputs = load_inputs(db, term_id)
    week, _ = editable_week(db, term, monday, draft, inputs)
    if apply_settings:
        week = week_with_current_settings(term, monday, inputs, week)
    _, contents = read_upload(file)
    workbook = safe_workbook(contents)
    try:
        if "Nöbet Çizelgesi" not in workbook.sheetnames:
            raise HTTPException(422, "Excel’de Nöbet Çizelgesi sayfası bulunamadı.")
        sheet = workbook["Nöbet Çizelgesi"]
        width = len(weekdays) + 1
        places = week_place_names(week)
        height = 4 + len(places)
        if (sheet.max_column or 0) > width or (sheet.max_row or 0) > height:
            raise HTTPException(422, "Excel’de desteklenenden fazla gün sütunu veya nöbet yeri satırı var.")
        cells = list(sheet.iter_rows(max_row=height, max_col=width))
        values = [[cell.value for cell in row] for row in cells]
    finally:
        workbook.close()
    if duty_name_key(str(values[0][0] or "")) != "nobet yeri":
        raise HTTPException(422, "Excel’in ilk satırı nöbet yeri ve gün başlıklarını içermeli.")
    day_keys = {duty_name_key(day): index for index, day in enumerate(weekdays, 1)}
    columns = {}
    for index, heading in enumerate(values[0][1:], 1):
        if heading is None and not any(row[index] is not None for row in values[1:]):
            continue
        weekday = day_keys.get(duty_name_key(str(heading or "")))
        if weekday is None or weekday in columns:
            raise HTTPException(422, f"Excel’de tanımsız veya yinelenen gün başlığı: {heading or 'boş'}.")
        columns[weekday] = index
    if not any(day.weekday in columns for day in week.days):
        raise HTTPException(422, "Excel’de seçili haftanın nöbet günlerinden hiçbiri bulunamadı.")
    place_matches = {duty_name_key(name): id_ for id_, name in places.items()}
    rows = {}
    deputies = None
    for row, source_cells in zip(values[1:], cells[1:], strict=True):
        key = duty_name_key(str(row[0] or ""))
        if key in {"tarih", "nobet saati"} or all(value is None for value in row):
            continue
        if key == "nobetci mudur yardimcisi":
            deputies = row
            continue
        if any(cell.data_type == "f" for cell in source_cells):
            raise HTTPException(422, "Öğretmen hücrelerine formül yerine isimleri yazın.")
        place_id = place_matches.get(key)
        if place_id is None or place_id in rows:
            raise HTTPException(422, f"Tanımsız veya yinelenen nöbet yeri: {row[0] or 'boş'}.")
        rows[place_id] = [
            [name.strip() for name in str(row[columns[day.weekday]] or "").splitlines() if name.strip()]
            if day.weekday in columns else []
            for day in week.days
        ]
    preview = preview_roster_names(week, term, inputs, rows)
    unused_days = columns.keys() - {day.weekday for day in week.days}
    if unused_days:
        preview.issues.append("Seçili haftada nöbet günü olmayan sütunlar atlandı: "
                              + ", ".join(weekdays[day - 1] for day in sorted(unused_days)) + ".")
    for day in week.days:
        deputy = deputies[columns[day.weekday]] if deputies and day.weekday in columns else None
        if deputy is not None and str(deputy).strip() != (day.deputy_principal or ""):
            preview.issues.append(f"{weekdays[day.weekday - 1]} · {day.date:%d.%m.%Y}: Müdür yardımcısı için haftalık nöbet düzenindeki isim kullanıldı.")
    return preview
