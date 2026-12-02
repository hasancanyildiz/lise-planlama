from collections import Counter, defaultdict
from datetime import UTC, date, datetime, timedelta
from io import BytesIO

from fastapi import APIRouter, Depends, File, HTTPException, Response, UploadFile
from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill
from pydantic import BaseModel, Field
from sqlalchemy import select

from accounts import Database, require_admin, require_app_header
from duty_drafts import REFERENCE_PATH, DutyInputs, destination_issue, duty_name_key, load_inputs, save_draft
from duty_publications import PublicationInfo, publication_info
from duty_settings import DutyDayInput
from duty_solver import DutyAssignment, DutyPost, DutySchedule, DutyTeacher, DutyTotal, DutyWeek, ScheduledDay
from file_imports import read_upload
from models import DutyDraft, DutyPublication, SchoolTerm
from school_calendar import get_term, term_slots, weekdays
from timetable_imports import safe_workbook


router = APIRouter(prefix="/api/terms", dependencies=[Depends(require_admin)])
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


class ExcelPreview(BaseModel):
    week: DutyWeek
    issues: list[str]


def term_draft(db: Database, term_id: int) -> tuple[DutyDraft | None, DutySchedule]:
    row = db.get(DutyDraft, term_id)
    return row, DutySchedule.model_validate(row.schedule) if row else DutySchedule(weeks=[], totals=[])


def publications(db: Database, term_id: int) -> list[DutyPublication]:
    query = select(DutyPublication).where(DutyPublication.term_id == term_id).order_by(DutyPublication.version.desc())
    return list(db.scalars(query))


def published_weeks(rows: list[DutyPublication]) -> dict[date, DutyWeek]:
    result = {}
    withdrawn = set()
    for row in rows:
        schedule = DutySchedule.model_validate(row.schedule)
        if schedule.withdrawn_week_start is not None:
            withdrawn.add(schedule.withdrawn_week_start)
        for week in schedule.weeks:
            if week.starts_on not in withdrawn:
                result.setdefault(week.starts_on, week)
    return result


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


def validate_monday(term: SchoolTerm, monday: date) -> None:
    if monday.weekday() != 0 or monday > term.end_date or (term.start_date - monday).days > 6:
        raise HTTPException(422, "Seçili dönemle kesişen bir pazartesi tarihi girin.")


def blank_week(db: Database, term: SchoolTerm, monday: date, inputs: DutyInputs) -> DutyWeek:
    if not inputs.places:
        raise HTTPException(422, "Önce seçili döneme nöbet yeri ekleyin.")
    rules = {rule.weekday: rule for rule in inputs.days}
    if not rules:
        slots = defaultdict(list)
        for slot in term_slots(db, term.id):
            slots[slot.weekday].append(slot)
        rules = {day: DutyDayInput(
            weekday=day, start_time=min(slot.start_time for slot in periods),
            end_time=max(slot.end_time for slot in periods),
        ) for day, periods in slots.items() if day <= 5}
    dates = [(monday + timedelta(days=day - 1), rule) for day, rule in sorted(rules.items())]
    days = [
        ScheduledDay(date=current, weekday=rule.weekday, start_time=rule.start_time, end_time=rule.end_time,
                     deputy_principal=rule.deputy_principal, posts=[
                         DutyPost(place_id=place.id, place_name=place.name, teachers=[],
                                  required_teachers=place.required_teachers)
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
            return blank_week(db, term, monday, inputs), False
        saved = source.model_copy(update={"edit_revision": 0}, deep=True)
        found = False
    else:
        found = True
    result = saved.model_copy(deep=True)
    result.duty_notes = result.duty_notes or draft.duty_notes
    counts = {place.id: place.required_teachers for place in inputs.places}
    deputies = {rule.weekday: rule.deputy_principal for rule in inputs.days}
    for day in result.days:
        day.deputy_principal = None if day.cancelled else deputies.get(day.weekday)
        for post in day.posts:
            if post.required_teachers is None:
                post.required_teachers = ((len(post.teachers) or counts.get(post.place_id, 1)) if draft.reference_week
                                          else counts.get(post.place_id, len(post.teachers) or 1))
    return result, found


def week_signature(week: DutyWeek) -> dict:
    return week.model_dump(mode="json", exclude={"edit_revision"})


def validate_week(term: SchoolTerm, original: DutyWeek, incoming: DutyWeek, inputs: DutyInputs,
                  *, complete: bool = False) -> DutyWeek:
    if incoming.starts_on != original.starts_on:
        raise HTTPException(422, "Taslak haftası seçilen tarihle eşleşmiyor.")
    if incoming.edit_revision != original.edit_revision:
        raise HTTPException(409, "Bu hafta değişmiş. Güncel tabloyu yeniden açın.")
    if len(incoming.days) != len(original.days):
        raise HTTPException(422, "Haftanın günleri eksik veya fazla.")
    known_places = {place.id: place for place in inputs.places}
    seen = set()
    clean = original.model_copy(deep=True)
    placed_count = 0
    for original_day, changed_day in zip(clean.days, incoming.days, strict=True):
        if original_day.date != changed_day.date or len(original_day.posts) != len(changed_day.posts):
            raise HTTPException(422, "Taslağın tarihleri veya nöbet yerleri değişmiş.")
        if not term.start_date <= original_day.date <= term.end_date:
            raise HTTPException(422, "Taslakta dönem dışında kalan bir gün var.")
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
            required = changed_post.required_teachers
            if required is None or required > max(1, len(inputs.teachers), place.required_teachers):
                raise HTTPException(422, f"{post.place_name}: geçerli bir öğretmen sayısı girin.")
            post.required_teachers = required
            post.teachers = []
            if len(changed_post.teachers) > required or (complete and len(changed_post.teachers) != required):
                raise HTTPException(422, f"{original_day.date:%d.%m.%Y} · {post.place_name}: "
                                          f"{required} öğretmen gerekiyor, {len(changed_post.teachers)} atanmış.")
            for assignment in changed_post.teachers:
                if assignment.id in seen:
                    raise HTTPException(422, f"{assignment.full_name} aynı haftada birden fazla nöbete atanmış.")
                teacher = inputs.teachers.get(assignment.id)
                issue = destination_issue(teacher, assignment.full_name, term, original_day, post,
                                          rule, place, inputs, reference_week=True)
                if issue:
                    raise HTTPException(422, issue)
                seen.add(assignment.id)
                placed_count += 1
                post.teachers.append(DutyAssignment(id=teacher.id, full_name=teacher.full_name, locked=assignment.locked))
    if complete and not placed_count:
        raise HTTPException(422, "Boş hafta yayımlanamaz.")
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
        "totals": roster_totals(list(published.values()), load_inputs(db, term_id)),
        "reference_available": REFERENCE_PATH.is_file(),
    }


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
    original, _ = editable_week(db, term, monday, draft, inputs)
    week = validate_week(term, original, data.week, inputs)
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
        if schedule.withdrawn_week_start == monday:
            previous = None
        week = next((item for item in schedule.weeks if item.starts_on == monday), None)
        if week is None:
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
    return {post.place_id: post.place_name for day in week.days for post in day.posts}


@router.get(base + "/{monday}/template")
def download_week_template(term_id: int, monday: date, db: Database) -> Response:
    term = get_term(db, term_id)
    _, draft = term_draft(db, term_id)
    week, _ = editable_week(db, term, monday, draft, load_inputs(db, term_id))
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
    sheet.freeze_panes = "B5"
    rows = excel_rows(week)
    rows[3][1:] = [day.deputy_principal for day in week.days]
    for row in rows:
        sheet.append(row)
    for place_id, name in week_place_names(week).items():
        values = []
        for day in week.days:
            post = next((item for item in day.posts if item.place_id == place_id), None)
            values.append("\n".join(teacher.full_name for teacher in post.teachers) if filled and post else None)
        sheet.append([name, *values])
        sheet.row_dimensions[sheet.max_row].height = 58
    sheet.column_dimensions["A"].width = 32
    for column in range(2, len(week.days) + 2):
        sheet.column_dimensions[sheet.cell(1, column).column_letter].width = 28
    for cell in sheet[1]:
        cell.fill = PatternFill("solid", fgColor="245646")
        cell.font = Font(bold=True, color="FFFFFF")
    for row in sheet.iter_rows(min_row=4, max_col=len(week.days) + 1):
        for cell in row:
            if isinstance(cell.value, str):
                cell.data_type = "s"
            cell.alignment = Alignment(wrap_text=True, vertical="top")
            cell.number_format = "@"
    guide = workbook.create_sheet("Kullanım")
    guide.column_dimensions["A"].width = 105
    guide.append(["Her nöbetçi öğretmeni hücreye ayrı satırda yazın (Alt+Enter)."])
    guide.append(["Gün, tarih, saat ve nöbet yeri başlıklarını koruyun. Boş hücreler önizlemede eksik görünür."])
    guide.append(["Nöbetçi müdür yardımcıları Haftalık nöbet düzeninden alınır."])
    guide.append(["Örnek hücre: Ayşe Yılmaz, satır sonu, Ali Demir."])
    output = BytesIO()
    workbook.save(output)
    workbook.close()
    return Response(output.getvalue(), media_type=XLSX, headers={
        "Content-Disposition": f'attachment; filename="{filename}"', "Cache-Control": "no-store",
    })


@router.post(base + "/{monday}/excel-preview", dependencies=write)
def preview_week_excel(term_id: int, monday: date, db: Database, response: Response,
                       file: UploadFile = File(...)) -> ExcelPreview:
    response.headers["Cache-Control"] = "no-store"
    term = get_term(db, term_id)
    _, draft = term_draft(db, term_id)
    inputs = load_inputs(db, term_id)
    week, _ = editable_week(db, term, monday, draft, inputs)
    _, contents = read_upload(file)
    workbook = safe_workbook(contents)
    try:
        if "Nöbet Çizelgesi" not in workbook.sheetnames:
            raise HTTPException(422, "Excel’de Nöbet Çizelgesi sayfası bulunamadı.")
        sheet = workbook["Nöbet Çizelgesi"]
        width = len(week.days) + 1
        places = week_place_names(week)
        height = 4 + len(places)
        if (sheet.max_column or 0) > width or (sheet.max_row or 0) > height:
            raise HTTPException(422, "Excel’de gün veya nöbet yeri sayısı seçili haftayla eşleşmiyor.")
        cells = list(sheet.iter_rows(max_row=height, max_col=width))
        if any(cell.data_type == "f" for row in cells for cell in row):
            raise HTTPException(422, "Excel hücreleri formül içermemeli.")
        values = [[cell.value for cell in row] for row in cells]
    finally:
        workbook.close()
    if values[:3] != excel_rows(week)[:3] or values[3][0] != "Nöbetçi müdür yardımcısı":
        raise HTTPException(422, "Excel’in gün, tarih ve saat başlıkları seçili haftayla eşleşmiyor.")
    place_matches = {duty_name_key(name): id_ for id_, name in places.items()}
    teacher_matches = defaultdict(list)
    for teacher in inputs.teachers.values():
        teacher_matches[duty_name_key(teacher.full_name)].append(teacher)
    issues = []
    seen_places = set()
    seen_teachers = set()
    for day, deputy in zip(week.days, values[3][1:], strict=True):
        if deputy is not None and str(deputy).strip() != (day.deputy_principal or ""):
            issues.append(f"{day.date:%d.%m.%Y}: Müdür yardımcısı için Haftalık nöbet düzenindeki isim kullanıldı.")
        for post in day.posts:
            post.teachers = []
    for row in values[4:]:
        place_id = place_matches.get(duty_name_key(str(row[0] or "")))
        if place_id is None or place_id in seen_places:
            raise HTTPException(422, f"Tanımsız veya yinelenen nöbet yeri: {row[0] or 'boş'}.")
        seen_places.add(place_id)
        for day, cell in zip(week.days, row[1:], strict=True):
            names = [name.strip() for name in str(cell or "").splitlines() if name.strip()]
            post = next((item for item in day.posts if item.place_id == place_id), None)
            if post is None:
                if names:
                    issues.append(f"{day.date:%d.%m.%Y} · {places[place_id]}: Bu hücre nöbete açık değil.")
                continue
            label = f"{day.date:%d.%m.%Y} · {post.place_name}"
            if len(names) != post.required_teachers:
                issues.append(f"{label}: {len(names)}/{post.required_teachers} öğretmen yazılmış.")
            for name in names:
                matches = teacher_matches[duty_name_key(name)]
                if len(matches) != 1:
                    issues.append(f"{label}: {name} tek bir öğretmen hesabıyla eşleşmedi.")
                    continue
                teacher = matches[0]
                if teacher.id in seen_teachers:
                    issues.append(f"{label}: {name} bu hafta birden fazla yazılmış.")
                seen_teachers.add(teacher.id)
                post.teachers.append(DutyAssignment(id=teacher.id, full_name=teacher.full_name))
    try:
        validate_week(term, week, week, inputs)
    except HTTPException as error:
        issues.append(str(error.detail))
    return ExcelPreview(week=week, issues=issues)
