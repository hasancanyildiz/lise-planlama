from collections import defaultdict
from datetime import UTC, datetime
from hashlib import sha256
from io import BytesIO
import json
import re
from zipfile import ZipFile

from fastapi import APIRouter, Depends, File, Form, HTTPException, Response, UploadFile
from openpyxl import Workbook, load_workbook
from openpyxl.styles import Alignment, Font, PatternFill
from pydantic import BaseModel
from sqlalchemy import select

from accounts import Database, require_management, require_app_header
from models import Section, TimetableDraft
from school_calendar import get_term, term_slots, weekdays
from timetable_edits import validate_timetable_placements
from timetable_preflight import TimetableInputs, check_timetable_inputs, load_timetable_inputs
from timetable_solver import TimetableConflict, TimetableSchedule, summarize


router = APIRouter(prefix="/api/files", dependencies=[Depends(require_management)])
write_access = [Depends(require_app_header)]
CONTENT_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
MAX_FILE_BYTES = 5 * 1024 * 1024
MAX_UNCOMPRESSED_BYTES = 25 * 1024 * 1024
MAX_ARCHIVE_ITEMS = 200
GUIDE_SHEET = "Kullanim"
EXAMPLE_SHEET = "Örnek Program"
SHEET_PREFIX = "Sube "
HEADER_FILL = PatternFill("solid", fgColor="245646")
HEADER_FONT = Font(color="FFFFFF", bold=True)


class TimetableImportRow(BaseModel):
    sheet: str
    row: int
    section: str
    weekday: str
    period: int
    lesson: str
    teacher: str
    errors: list[str]


class TimetableImportCounts(BaseModel):
    total: int
    valid: int
    invalid: int


class TimetableImportPreview(BaseModel):
    filename: str
    term_id: int
    file_sha256: str
    data_fingerprint: str
    can_confirm: bool
    needs_review: bool = False
    counts: TimetableImportCounts
    issues: list[str]
    rows: list[TimetableImportRow]


class TimetableImportResult(BaseModel):
    status: str
    message: str
    preview: TimetableImportPreview | None = None
    revision: int | None = None


class ParsedTimetable:
    def __init__(self, preview: TimetableImportPreview, schedule: TimetableSchedule | None):
        self.preview = preview
        self.schedule = schedule


def normalized(value: str) -> str:
    return " ".join(value.split()).casefold()


def template_book(term_name: str, inputs: TimetableInputs) -> bytes:
    if not inputs.sections:
        raise HTTPException(422, "Şablon oluşturmak için önce döneme şube ekleyin.")
    if not inputs.slots:
        raise HTTPException(422, "Şablon oluşturmak için önce okul takvimine ders saatleri ekleyin.")

    workbook = Workbook()
    guide = workbook.active
    guide.title = GUIDE_SHEET
    guide.sheet_view.showGridLines = False
    guide.column_dimensions["A"].width = 27
    guide.column_dimensions["B"].width = 96
    guide.merge_cells("A1:B1")
    guide["A1"] = "Lise Planlama — Haftalık Ders Programı İçe Aktarma"
    guide["A1"].fill = HEADER_FILL
    guide["A1"].font = Font(color="FFFFFF", bold=True, size=14)
    guide["A1"].alignment = Alignment(vertical="center")
    guide.row_dimensions[1].height = 30
    guide.append(["Konu", "Açıklama"])
    for cell in guide[2]:
        cell.fill = HEADER_FILL
        cell.font = HEADER_FONT
    guide_rows = [
        ("Dönem", term_name),
        ("Doldurulmuş örnek", "'Örnek Program' sayfasında hücrelerin nasıl doldurulacağını görebilirsiniz. Kendi programınızı 'Sube' sayfalarına girin."),
        ("Sayfalar", "Her şube için ayrı bir 'Sube 1', 'Sube 2' sayfası oluşturuldu. Sayfa adlarını değiştirmeyin."),
        ("Şube adı (B1)", "Her Sube sayfasının sol üstünde, A1 hücresindeki 'Şube' başlığının hemen sağında şube adı hazır yazılıdır (ör. B1: 9-A)."),
        ("Program hücresi", "Boş ders saatini boş bırakın. Dolu hücreye Ders Adı yazın; öğretmen adı eklemek isterseniz 'Ders Adı | Öğretmen Ad Soyad' biçimini kullanın."),
        ("Ders ve öğretmen adları", "Ders adları ve öğretmen adları uygulamadaki kayıtlarla eşleşmelidir. Öğretmen adı yazılırsa o ders için uygulamada atanmış öğretmenle aynı olmalıdır."),
        ("Başlıklar", "Gün ve ders saati başlıkları uygulama tarafından hazırlanmıştır; değiştirmeyin. Gün veya saat olmayan hücreleri boş bırakın."),
        ("Kontrol ve onay", "Yüklenen program önce kontrol edilir. Her dersin haftalık saati, öğretmen/sınıf çakışmaları ve uygunluk kuralları doğrulanır. Onay verilene kadar taslak kaydedilmez."),
        ("Taslak", "Onaylanan Excel programı yeni ders programı taslağı olur. Varsa mevcut taslağın yerini alır; yayımlanmış eski sürümler korunur."),
    ]
    for label, description in guide_rows:
        guide.append([label, description])
    for row in guide.iter_rows(min_row=3, max_row=guide.max_row, min_col=1, max_col=2):
        row[0].font = Font(bold=True, color="245646")
        for cell in row:
            cell.alignment = Alignment(vertical="top", wrap_text=True)

    example = workbook.create_sheet(EXAMPLE_SHEET)
    example.sheet_view.showGridLines = False
    example["A1"], example["B1"] = "Şube", "9-A"
    example["A1"].font = Font(bold=True, color="245646")
    example["B1"].font = Font(bold=True, color="245646")
    example.merge_cells("A2:D2")
    example["A2"] = "Örnek adlar gösterim içindir. Kendi programınızı ilgili Sube sayfasına yazın."
    example.append([])
    example.append(["Gün", "1. Ders", "2. Ders", "3. Ders"])
    example.append(["Pazartesi", "Matematik", "Fizik | Ayşe Yılmaz", None])
    example.append(["Salı", "İngilizce | Elif Demir", None, "Görsel Sanatlar / Müzik | Ece Kaya, Ali Can"])
    for column, width in [("A", 18), ("B", 27), ("C", 31), ("D", 43)]:
        example.column_dimensions[column].width = width
    for cell in example[4]:
        cell.fill = HEADER_FILL
        cell.font = HEADER_FONT
    for row in example.iter_rows(min_row=5, max_row=6, max_col=4):
        for cell in row:
            cell.alignment = Alignment(vertical="center", wrap_text=True)
        example.row_dimensions[row[0].row].height = 40
    workbook.active = example

    period_numbers = sorted({slot.period_number for slot in inputs.slots})
    days = sorted({slot.weekday for slot in inputs.slots})
    slots_by_day = {(slot.weekday, slot.period_number) for slot in inputs.slots}
    for index, section in enumerate(inputs.sections, start=1):
        sheet = workbook.create_sheet(f"{SHEET_PREFIX}{index}")
        sheet.sheet_view.showGridLines = False
        sheet.freeze_panes = "B5"
        sheet.column_dimensions["A"].width = 18
        for col in range(2, len(period_numbers) + 2):
            sheet.column_dimensions[sheet.cell(4, col).column_letter].width = 28
        sheet["A1"], sheet["B1"] = "Şube", section.name
        sheet["A1"].font = Font(bold=True, color="245646")
        sheet["B1"].font = Font(bold=True, color="245646")
        sheet["B1"].fill = PatternFill("solid", fgColor="E2F0E9")
        sheet["A2"], sheet["B2"] = "Dönem", term_name
        sheet["A4"] = "Gün"
        for col, period in enumerate(period_numbers, start=2):
            sheet.cell(4, col, f"{period}. Ders")
        for cell in sheet[4]:
            cell.fill = HEADER_FILL
            cell.font = HEADER_FONT
            cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
        sheet.row_dimensions[4].height = 28
        for row, weekday in enumerate(days, start=5):
            sheet.cell(row, 1, weekdays[weekday - 1])
            sheet.cell(row, 1).font = Font(bold=True, color="245646")
            for col, period in enumerate(period_numbers, start=2):
                cell = sheet.cell(row, col)
                cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
                if (weekday, period) not in slots_by_day:
                    cell.fill = PatternFill("solid", fgColor="E8ECEA")
            sheet.row_dimensions[row].height = 58
    output = BytesIO()
    workbook.save(output)
    return output.getvalue()


def input_fingerprint(inputs: TimetableInputs) -> str:
    payload = {
        "slots": [(slot.id, slot.weekday, slot.period_number, slot.start_time.isoformat(), slot.end_time.isoformat())
                  for slot in inputs.slots],
        "sections": [(section.id, section.name) for section in inputs.sections],
        "lessons": [(lesson.id, lesson.section_id, lesson.name, lesson.weekly_hours,
                     lesson.daily_limit, lesson.max_block_size, lesson.teacher_ids)
                    for lesson in inputs.lessons],
        "teachers": [(teacher.id, teacher.full_name) for teacher in inputs.teachers.values()],
        "slot_preferences": sorted((teacher_id, slot_id, value)
                                   for teacher_id, preferences in inputs.slot_preferences.items()
                                   for slot_id, value in preferences.items()),
        "day_preferences": sorted((teacher_id, weekday, value)
                                  for teacher_id, preferences in inputs.day_preferences.items()
                                  for weekday, value in preferences.items()),
    }
    encoded = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    return sha256(encoded).hexdigest()


def safe_workbook(contents: bytes):
    try:
        with ZipFile(BytesIO(contents)) as archive:
            items = archive.infolist()
            if len(items) > MAX_ARCHIVE_ITEMS:
                raise HTTPException(422, "Çalışma kitabında çok fazla bileşen var.")
            if sum(item.file_size for item in items) > MAX_UNCOMPRESSED_BYTES:
                raise HTTPException(422, "Dosya açıldığında boyut sınırını aşıyor.")
            if any(item.filename.startswith("xl/externalLinks/") for item in items):
                raise HTTPException(422, "Dış bağlantı içeren Excel dosyaları desteklenmez.")
            if any(item.filename.lower().endswith("vbaproject.bin") for item in items):
                raise HTTPException(422, "Makro içeren Excel dosyaları desteklenmez.")
        return load_workbook(BytesIO(contents), read_only=True, data_only=False, keep_links=False)
    except HTTPException:
        raise
    except Exception as error:
        raise HTTPException(422, "Dosya geçerli bir Excel çalışma kitabı değil.") from error


def parse_cell(value: object) -> tuple[str, str]:
    if not isinstance(value, str):
        return "", ""
    text = value.strip()
    if not text:
        return "", ""
    parts = [part.strip() for part in (text.split("|", 1) if "|" in text else text.splitlines())]
    if len(parts) == 1:
        return parts[0], ""
    return parts[0], parts[1]


def preview_timetable_workbook(contents: bytes, filename: str, term_id: int, db: Database) -> ParsedTimetable:
    get_term(db, term_id)
    inputs = load_timetable_inputs(db, term_id)
    file_digest = sha256(contents).hexdigest()
    fingerprint = input_fingerprint(inputs)
    issues = [issue.message for issue in check_timetable_inputs(inputs).issues]
    rows: list[TimetableImportRow] = []
    selected: set[tuple[int, int]] = set()
    duplicate_assignments: dict[tuple[int, int], list[TimetableImportRow]] = defaultdict(list)
    try:
        workbook = safe_workbook(contents)
    except HTTPException:
        raise

    expected_sheets = {f"{SHEET_PREFIX}{index}" for index in range(1, len(inputs.sections) + 1)}
    missing = expected_sheets - set(workbook.sheetnames)
    unknown = set(workbook.sheetnames) - expected_sheets - {GUIDE_SHEET, EXAMPLE_SHEET}
    if missing:
        issues.append("Eksik şube sayfaları: " + ", ".join(sorted(missing)) + ".")
    if unknown:
        issues.append("Tanımadığım sayfalar: " + ", ".join(sorted(unknown)) + ".")

    section_by_name = {normalized(section.name): section for section in inputs.sections}
    lessons_by_section: dict[int, dict[str, object]] = defaultdict(dict)
    for lesson in inputs.lessons:
        key = normalized(lesson.name)
        if key in lessons_by_section[lesson.section_id]:
            issues.append(f"{lesson.name}: aynı şubede ders adı birden fazla kez kayıtlı.")
        lessons_by_section[lesson.section_id][key] = lesson
    slots = {(slot.weekday, slot.period_number): slot for slot in inputs.slots}
    seen_sections: set[int] = set()

    for sheet_name in sorted(expected_sheets):
        if sheet_name not in workbook.sheetnames:
            continue
        sheet = workbook[sheet_name]
        if sheet.max_row > 12 or sheet.max_column > 18:
            issues.append(f"{sheet_name}: Şablonda en fazla 8 gün satırı ve 17 ders saati sütunu olabilir.")
            continue
        section_name_value = sheet.cell(1, 2).value
        section_name = section_name_value.strip() if isinstance(section_name_value, str) else ""
        section = section_by_name.get(normalized(section_name))
        if section is None:
            issues.append(f"{sheet_name}: B1 hücresinde seçilen döneme ait geçerli şube adı olmalı.")
            continue
        if section.id in seen_sections:
            issues.append(f"{section.name}: aynı şube birden fazla sayfada yer alıyor.")
            continue
        seen_sections.add(section.id)

        header_periods: dict[int, int] = {}
        for column in range(2, sheet.max_column + 1):
            value = sheet.cell(4, column).value
            if value is None:
                continue
            match = re.fullmatch(r"\s*(\d+)\s*\.\s*Ders\s*", str(value), re.IGNORECASE)
            if not match:
                issues.append(f"{sheet_name} · {sheet.cell(4, column).coordinate}: ders saati başlığı şablonla eşleşmiyor.")
                continue
            period = int(match.group(1))
            if period in header_periods.values():
                issues.append(f"{sheet_name}: {period}. ders saati başlığı tekrar ediyor.")
            header_periods[column] = period
        if not header_periods:
            issues.append(f"{sheet_name}: ders saati başlıkları bulunamadı.")
            continue

        for row_number in range(5, sheet.max_row + 1):
            day_value = sheet.cell(row_number, 1).value
            day_name = day_value.strip() if isinstance(day_value, str) else ""
            try:
                weekday = weekdays.index(day_name) + 1
            except ValueError:
                if any(sheet.cell(row_number, column).value is not None for column in header_periods):
                    issues.append(f"{sheet_name} · {row_number}. satır: geçerli gün adı bulunamadı.")
                continue
            for column, period in header_periods.items():
                cell = sheet.cell(row_number, column)
                if cell.value is None or (isinstance(cell.value, str) and not cell.value.strip()):
                    continue
                row_errors: list[str] = []
                lesson_name, teacher_name = parse_cell(cell.value)
                if cell.data_type == "f":
                    row_errors.append("Formül hücreleri desteklenmez; ders bilgisini metin olarak yazın.")
                if not isinstance(cell.value, str):
                    row_errors.append("Dolu ders hücreleri metin olmalıdır.")
                slot = slots.get((weekday, period))
                if slot is None:
                    row_errors.append("Bu gün ve ders saati okul takviminde tanımlı değil.")
                lesson = lessons_by_section[section.id].get(normalized(lesson_name))
                if lesson is None:
                    row_errors.append("Ders adı bu şubenin kayıtlı dersleriyle eşleşmiyor.")
                elif not lesson.teacher_ids or any(id_ not in inputs.teachers for id_ in lesson.teacher_ids):
                    row_errors.append("Bu ders için uygulamada öğretmen atanmamış.")
                else:
                    names = [inputs.teachers[id_].full_name for id_ in lesson.teacher_ids]
                    expected = {normalized(name) for name in names}
                    stated = {normalized(name) for name in teacher_name.split(",") if name.strip()}
                    if stated and stated != expected:
                        row_errors.append(f"Öğretmenler mevcut atamayla eşleşmiyor ({', '.join(names)}).")
                    teacher_name = ", ".join(names)

                row = TimetableImportRow(
                    sheet=sheet_name, row=row_number, section=section.name,
                    weekday=day_name, period=period, lesson=lesson_name,
                    teacher=teacher_name, errors=row_errors,
                )
                rows.append(row)
                if row_errors:
                    continue
                key = (lesson.id, slot.id)
                selected.add(key)
                duplicate_assignments[key].append(row)

    for duplicates in duplicate_assignments.values():
        if len(duplicates) > 1:
            for row in duplicates:
                row.errors.append("Aynı ders aynı gün ve saatte birden fazla kez yazılmış.")
    try:
        if not issues and not any(row.errors for row in rows):
            validate_timetable_placements(inputs, selected)
    except TimetableConflict as error:
        issues.append(str(error))

    valid_rows = sum(not row.errors for row in rows)
    invalid_rows = len(rows) - valid_rows
    can_confirm = not issues and invalid_rows == 0 and len(selected) > 0
    schedule = summarize(inputs, selected) if can_confirm else None
    preview = TimetableImportPreview(
        filename=filename, term_id=term_id, file_sha256=file_digest,
        data_fingerprint=fingerprint, can_confirm=can_confirm,
        counts=TimetableImportCounts(total=len(rows), valid=valid_rows, invalid=invalid_rows),
        issues=issues, rows=rows,
    )
    workbook.close()
    return ParsedTimetable(preview, schedule)


async def read_upload(file: UploadFile) -> bytes:
    if not file.filename or not file.filename.lower().endswith(".xlsx"):
        raise HTTPException(422, "Yalnızca .xlsx Excel dosyaları desteklenir.")
    contents = await file.read(MAX_FILE_BYTES + 1)
    if len(contents) > MAX_FILE_BYTES:
        raise HTTPException(413, "Dosya en fazla 5 MB olabilir.")
    return contents


@router.get("/timetable-template")
def download_timetable_template(term_id: int, db: Database) -> Response:
    term = get_term(db, term_id)
    inputs = load_timetable_inputs(db, term_id)
    content = template_book(term.name, inputs)
    return Response(
        content=content, media_type=CONTENT_TYPE,
        headers={
            "Content-Disposition": f'attachment; filename="haftalik-program-sablonu-donem-{term_id}.xlsx"',
            "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
        },
    )


@router.post("/timetable-import-preview", response_model=TimetableImportPreview, dependencies=write_access)
async def timetable_import_preview(
    db: Database, term_id: int = Form(...), file: UploadFile = File(...),
) -> TimetableImportPreview:
    contents = await read_upload(file)
    parsed = preview_timetable_workbook(contents, file.filename or "program.xlsx", term_id, db)
    return parsed.preview


@router.post("/timetable-import-confirm", response_model=TimetableImportResult, dependencies=write_access)
async def timetable_import_confirm(
    db: Database,
    term_id: int = Form(...),
    approved: bool = Form(...),
    file_sha256: str = Form(...),
    data_fingerprint: str = Form(...),
    file: UploadFile = File(...),
) -> TimetableImportResult:
    if not approved:
        raise HTTPException(422, "Ders taslağını değiştirmek için yönetici onayı gereklidir.")
    contents = await read_upload(file)
    get_term(db, term_id, lock=True)
    inputs = load_timetable_inputs(db, term_id, lock_sources=True)
    parsed = preview_timetable_workbook(contents, file.filename or "program.xlsx", term_id, db)
    if parsed.preview.file_sha256 != file_sha256 or parsed.preview.data_fingerprint != data_fingerprint:
        parsed.preview.needs_review = True
        parsed.preview.can_confirm = False
        return TimetableImportResult(
            status="review_required",
            message="Dosya veya okul programı ilk önizlemeden sonra değişmiş. Güncel önizlemeyi inceleyin.",
            preview=parsed.preview,
        )
    if not parsed.preview.can_confirm or parsed.schedule is None:
        return TimetableImportResult(
            status="validation_failed", message="Programdaki hataları düzeltip yeniden önizleyin.",
            preview=parsed.preview,
        )

    draft = db.get(TimetableDraft, term_id, with_for_update=True)
    if draft is not None and (
        (draft.schedule.get("fixed_placements") or [])
        or (draft.schedule.get("manual") and draft.schedule.get("placements"))
    ):
        raise HTTPException(409, "Taslakta korunması gereken sabit ders saatleri var. Önce öğretmen programı ekranından bu saatleri kaldırın.")
    now = datetime.now(UTC)
    if draft is None:
        draft = TimetableDraft(term_id=term_id, generated_at=now, schedule=parsed.schedule.model_dump(mode="json"), revision=1, edited_at=now)
        db.add(draft)
    else:
        draft.generated_at = now
        draft.edited_at = now
        draft.revision = (draft.revision or 0) + 1
        draft.schedule = parsed.schedule.model_dump(mode="json")
    try:
        db.commit()
    except Exception:
        db.rollback()
        raise
    return TimetableImportResult(
        status="imported", message="Excel programı yeni taslak olarak kaydedildi. Yayımlamak için taslağı kontrol edin.",
        revision=draft.revision,
    )
