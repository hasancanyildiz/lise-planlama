from collections import defaultdict
from hashlib import sha256
from io import BytesIO
import json
import re
from zipfile import ZipFile

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from openpyxl import load_workbook
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from accounts import Database, require_management, require_app_header
from models import DEFAULT_TEACHER_WEEKLY_LIMIT, SchoolTerm, Section, SectionLesson, Teacher
from school_curriculum import school_lesson_key, school_lesson_name, school_section_key
from teacher_workload import term_loads


router = APIRouter(
    prefix="/api/files",
    dependencies=[Depends(require_management)],
)
write_access = [Depends(require_app_header)]

MAX_FILE_BYTES = 5 * 1024 * 1024
MAX_UNCOMPRESSED_BYTES = 25 * 1024 * 1024
MAX_ARCHIVE_ITEMS = 200
MAX_IMPORT_ROWS = 1000
REQUIRED_SHEETS = {
    "Ogretmenler": [
        "Ad Soyad", "Branş", "Telefon", "Haftalık Ders Üst Sınırı", "Nöbet Muaf"
    ],
    "Subeler": ["Şube"],
    "Dersler": [
        "Şube", "Ders", "Haftalık Saat", "Günlük Üst Sınır",
        "Art Arda Blok Üst Sınırı", "Öğretmen Ad Soyad", "Öğretmen Branş"
    ],
}


class ImportRow(BaseModel):
    sheet: str
    row: int
    action: str
    values: dict[str, str]
    errors: list[str]
    previous_weekly_hours: int | None = None


class ImportCounts(BaseModel):
    total: int
    valid: int
    invalid: int
    new: int
    updates: int
    unchanged: int


class ImportPreview(BaseModel):
    filename: str
    term_id: int
    file_sha256: str
    data_fingerprint: str
    can_confirm: bool
    needs_review: bool = False
    counts: ImportCounts
    issues: list[str]
    rows: list[ImportRow]


class ImportConfirmResponse(BaseModel):
    status: str
    message: str
    preview: ImportPreview | None = None
    counts: ImportCounts | None = None


class RowState:
    def __init__(self, sheet: str, row: int, values: dict[str, object]):
        self.sheet = sheet
        self.row = row
        self.values = values
        self.action = "Kontrol ediliyor"
        self.errors: list[str] = []
        self.data: dict[str, object] = {}

    def error(self, field: str, message: str) -> None:
        self.errors.append(f"{field}: {message}")


def normalized(value: str) -> str:
    return " ".join(value.split()).casefold()


def text_value(row: RowState, field: str, *, required: bool, maximum: int) -> str:
    value = row.values.get(field)
    if value is None or (isinstance(value, str) and not value.strip()):
        if required:
            row.error(field, "Bu alan zorunludur.")
        return ""
    if not isinstance(value, str):
        row.error(field, "Bu alana metin girin.")
        return ""
    result = " ".join(value.split())
    if len(result) > maximum:
        row.error(field, f"En fazla {maximum} karakter olabilir.")
    return result


def integer_value(
    row: RowState,
    field: str,
    *,
    required: bool,
    default: int | None = None,
    minimum: int = 0,
    maximum: int = 2_147_483_647,
) -> int | None:
    value = row.values.get(field)
    if value is None or (isinstance(value, str) and not value.strip()):
        if required:
            row.error(field, "Bu alan zorunludur.")
        return default
    if isinstance(value, bool):
        row.error(field, "Tam sayı girin.")
        return None
    if isinstance(value, int):
        result = value
    elif isinstance(value, float) and value.is_integer():
        result = int(value)
    elif isinstance(value, str) and re.fullmatch(r"\d+", value.strip()):
        result = int(value.strip())
    else:
        row.error(field, "Tam sayı girin.")
        return None
    if result < minimum:
        row.error(field, f"Değer en az {minimum} olmalıdır.")
    if result > maximum:
        row.error(field, f"Değer en fazla {maximum} olabilir.")
    return result


def row_values(
    sheet, headers: list[str], sheet_name: str, issues: list[str], *, value_count: int | None = None
) -> list[RowState]:
    if sheet.max_row > MAX_IMPORT_ROWS + 1:
        issues.append(f"{sheet_name}: En fazla {MAX_IMPORT_ROWS} veri satırı kabul edilir.")
        return []
    if sheet.max_column != len(headers):
        issues.append(
            f"{sheet_name}: {len(headers)} sütun bekleniyor; dosyada {sheet.max_column} sütun var."
        )
        return []
    actual_headers = [sheet.cell(1, index).value for index in range(1, len(headers) + 1)]
    if actual_headers != headers:
        issues.append(f"{sheet_name}: Başlıklar şablondaki ad ve sırayla aynı olmalıdır.")
        return []

    headers = headers[:value_count]
    result = []
    for row_number, cells in enumerate(
        sheet.iter_rows(min_row=2, max_col=len(headers)), start=2
    ):
        values = {header: cell.value for header, cell in zip(headers, cells)}
        if all(value is None or (isinstance(value, str) and not value.strip()) for value in values.values()):
            continue
        state = RowState(sheet_name, row_number, values)
        for header, cell in zip(headers, cells):
            if cell.data_type == "f":
                state.error(header, "Formül hücreleri desteklenmez; değeri doğrudan yazın.")
        result.append(state)
    return result


def display_value(value: object) -> str:
    if value is None:
        return ""
    if isinstance(value, bool):
        return "Evet" if value else "Hayır"
    if isinstance(value, float) and value.is_integer():
        return str(int(value))
    return str(value)


def school_report_rows(workbook, issues: list[str]) -> list[RowState]:
    """Read the first three columns of blank templates and printed class reports."""
    rows = []
    found = set()
    summaries = set()
    section_pattern = re.compile(r"Sınıf Kodu\s*:?\s*((?:9|10|11|12)\s*[/\-]\s*[A-ZÇĞİÖŞÜ]+)", re.IGNORECASE)
    for sheet in workbook.worksheets:
        if sheet.max_column is not None and sheet.max_column < 3:
            continue
        reported_rows = sheet.max_row or 0
        section = None
        in_summary = False
        for number, cells in enumerate(sheet.iter_rows(max_row=5001, max_col=3), start=1):
            first, lesson, hours = [cell.value for cell in cells]
            if number == 5001:
                if any(cell.value is not None for cell in cells) or reported_rows > 5000:
                    issues.append(f"{sheet.title}: Okul raporu en fazla 5000 satır olabilir.")
                break
            heading = first.strip() if isinstance(first, str) else ""
            if heading.rstrip(":").strip() == "Sınıf Kodu" and isinstance(lesson, str):
                heading = f"Sınıf Kodu: {lesson.strip()}"
            match = section_pattern.fullmatch(heading)
            if match:
                section = re.sub(r"\s+", "", match[1]).replace("/", "-").upper()
                if section in found:
                    issues.append(f"{sheet.title} · {number}. satır: {section} şubesi birden fazla kez geçiyor.")
                found.add(section)
                rows.append(RowState("Subeler", number, {"Şube": section, "Kaynak Sayfa": sheet.title}))
                in_summary = False
                continue
            if section is None:
                continue
            if (lesson, hours) == ("Ders", "HDS"):
                in_summary = True
                continue
            if not in_summary or not re.fullmatch(r"\d+(?:\.0)?", str(first)):
                continue
            if all(value is None or (isinstance(value, str) and not value.strip())
                   for value in (lesson, hours)):
                continue
            state = RowState("Dersler", number, {
                "Şube": section, "Ders": school_lesson_name(lesson) if isinstance(lesson, str) else lesson,
                "Haftalık Saat": hours, "Excel Ders Kodu": lesson,
                "Kaynak Sayfa": sheet.title,
            })
            if any(cell.data_type == "f" for cell in cells):
                state.error("Satır", "Formül hücreleri desteklenmez.")
            if lesson:
                summaries.add(section)
            rows.append(state)
    if not found:
        issues.append("Şablon sayfaları veya okul raporunda Sınıf Kodu başlığı bulunamadı.")
    if found - summaries:
        issues.append("Ders özeti bulunamayan şubeler: " + ", ".join(sorted(found - summaries)) + ".")
    if len(rows) > MAX_IMPORT_ROWS:
        issues.append(f"Okul raporunda en fazla {MAX_IMPORT_ROWS} şube ve ders kaydı kabul edilir.")
        return []
    return rows


def database_fingerprint(db: Database, term_id: int, sections_only: bool) -> str:
    teachers = db.execute(
        select(
            Teacher.id, Teacher.full_name, Teacher.branch, Teacher.phone,
            Teacher.max_weekly_lessons, Teacher.duty_exempt,
        ).where(Teacher.deleted_at.is_(None)).order_by(Teacher.id)
    ).all()
    sections = db.execute(
        select(Section.id, Section.name, Section.deleted_at.is_not(None))
        .where(Section.term_id == term_id)
        .order_by(Section.id)
    ).all()
    lessons = db.execute(
        select(
            SectionLesson.id, SectionLesson.section_id, SectionLesson.name,
            SectionLesson.weekly_hours, SectionLesson.daily_limit,
            SectionLesson.max_block_size, SectionLesson.teacher_id, SectionLesson.co_teacher_id, SectionLesson.third_teacher_id,
        )
        .join(Section, Section.id == SectionLesson.section_id)
        .where(Section.term_id == term_id, Section.deleted_at.is_(None))
        .order_by(SectionLesson.id)
    ).all()
    payload = {
        "sections_only": sections_only,
        "teachers": [list(row) for row in teachers],
        "sections": [list(row) for row in sections],
        "lessons": [list(row) for row in lessons],
    }
    encoded = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    return sha256(encoded).hexdigest()


def preview_workbook(
    contents: bytes,
    filename: str,
    term_id: int,
    db: Database,
    *,
    sections_only: bool = False,
) -> ImportPreview:
    if db.get(SchoolTerm, term_id) is None:
        raise HTTPException(status_code=404, detail="Dönem bulunamadı.")
    file_digest = sha256(contents).hexdigest()
    data_digest = database_fingerprint(db, term_id, sections_only)
    issues: list[str] = []
    try:
        with ZipFile(BytesIO(contents)) as archive:
            items = archive.infolist()
            if len(items) > MAX_ARCHIVE_ITEMS:
                raise HTTPException(status_code=422, detail="Çalışma kitabında çok fazla bileşen var.")
            expanded = sum(item.file_size for item in items)
            if expanded > MAX_UNCOMPRESSED_BYTES:
                raise HTTPException(status_code=422, detail="Dosya açıldığında boyut sınırını aşıyor.")
            if any(item.filename.startswith("xl/externalLinks/") for item in items):
                raise HTTPException(status_code=422, detail="Dış bağlantı içeren Excel dosyaları desteklenmez.")
            if any(item.filename.lower().endswith("vbaproject.bin") for item in items):
                raise HTTPException(status_code=422, detail="Makro içeren çalışma kitapları desteklenmez.")
        workbook = load_workbook(BytesIO(contents), read_only=True, data_only=False, keep_links=False)
    except HTTPException:
        raise
    except Exception as error:
        raise HTTPException(status_code=422, detail="Dosya geçerli bir Excel çalışma kitabı değil.") from error

    expected = set(REQUIRED_SHEETS) | {"Kullanim"}
    missing = set(REQUIRED_SHEETS) - set(workbook.sheetnames)
    unknown = set(workbook.sheetnames) - expected
    states: list[RowState] = []
    try:
        if set(REQUIRED_SHEETS).isdisjoint(workbook.sheetnames):
            states = school_report_rows(workbook, issues)
        elif missing or unknown:
            if missing:
                issues.append("Eksik sayfalar: " + ", ".join(sorted(missing)) + ".")
            if unknown:
                issues.append("Şablonda bulunmayan sayfalar: " + ", ".join(sorted(unknown)) + ".")
        else:
            for name, headers in REQUIRED_SHEETS.items():
                if sections_only and name == "Ogretmenler":
                    continue
                value_count = len(headers) - 2 if sections_only and name == "Dersler" else None
                states.extend(row_values(workbook[name], headers, name, issues, value_count=value_count))
    finally:
        workbook.close()

    if issues:
        return build_response(filename, term_id, states, issues, file_digest, data_digest)

    teacher_rows = [row for row in states if row.sheet == "Ogretmenler"]
    section_rows = [row for row in states if row.sheet == "Subeler"]
    lesson_rows = [row for row in states if row.sheet == "Dersler"]
    if not states:
        issues.append("Çalışma kitabında aktarılacak veri satırı bulunamadı.")

    teachers = list(db.scalars(select(Teacher).where(Teacher.deleted_at.is_(None)).order_by(Teacher.id)))
    term_sections = list(db.scalars(select(Section).where(Section.term_id == term_id)))
    sections = [section for section in term_sections if section.deleted_at is None]
    archived_names = {school_section_key(section.name) for section in term_sections if section.deleted_at is not None}
    existing_lessons = list(db.scalars(
        select(SectionLesson)
        .join(Section, Section.id == SectionLesson.section_id)
        .where(Section.term_id == term_id, Section.deleted_at.is_(None))
    ))

    teacher_keys: dict[tuple[str, str], list[Teacher]] = defaultdict(list)
    for teacher in teachers:
        teacher_keys[(normalized(teacher.full_name), normalized(teacher.branch))].append(teacher)
    imported_teacher_rows: dict[tuple[str, str], list[RowState]] = defaultdict(list)
    for row in teacher_rows:
        name = text_value(row, "Ad Soyad", required=True, maximum=120)
        branch = text_value(row, "Branş", required=True, maximum=80)
        phone_value = row.values.get("Telefon")
        phone = ""
        if phone_value is not None and str(phone_value).strip():
            if not isinstance(phone_value, str):
                row.error("Telefon", "Başındaki sıfırların korunması için numarayı metin olarak girin.")
            else:
                phone = phone_value.strip()
                if len(phone) > 20:
                    row.error("Telefon", "En fazla 20 karakter olabilir.")
        max_lessons = integer_value(
            row, "Haftalık Ders Üst Sınırı", required=False, minimum=0
        )
        duty_value = row.values.get("Nöbet Muaf")
        if duty_value is None or (isinstance(duty_value, str) and not duty_value.strip()):
            duty_exempt = False
        elif isinstance(duty_value, str) and duty_value.strip().casefold() in {"evet", "hayır"}:
            duty_exempt = duty_value.strip().casefold() == "evet"
        else:
            duty_exempt = False
            row.error("Nöbet Muaf", "Yalnızca Evet veya Hayır girin.")
        row.data.update(name=name, branch=branch, phone=phone or None,
                        max_weekly_lessons=max_lessons, duty_exempt=duty_exempt)
        if name and branch:
            imported_teacher_rows[(normalized(name), normalized(branch))].append(row)

    for key, duplicates in imported_teacher_rows.items():
        if len(duplicates) > 1:
            for row in duplicates:
                row.error("Ad Soyad / Branş", "Bu öğretmen aynı dosyada birden fazla kez yer alıyor.")
        matches = teacher_keys.get(key, [])
        if len(matches) > 1:
            for row in duplicates:
                row.error("Ad Soyad / Branş", "Kayıtlı öğretmenler arasında bu ad ve branşla birden fazla eşleşme var.")
        for row in duplicates:
            row.action = "Güncellenecek" if matches else "Yeni kayıt"

    section_keys: dict[str, list[Section]] = defaultdict(list)
    for section in sections:
        section_keys[school_section_key(section.name)].append(section)
    imported_section_rows: dict[str, list[RowState]] = defaultdict(list)
    for row in section_rows:
        name = text_value(row, "Şube", required=True, maximum=40)
        row.data["name"] = name
        if school_section_key(name) in archived_names:
            row.error("Şube", "Bu şube çöp kutusunda. İçe aktarmadan önce geri yükleyin.")
        if name:
            imported_section_rows[school_section_key(name)].append(row)
    for key, duplicates in imported_section_rows.items():
        if len(duplicates) > 1:
            for row in duplicates:
                row.error("Şube", "Bu şube aynı dosyada birden fazla kez yer alıyor.")
        matches = section_keys.get(key, [])
        if len(matches) > 1:
            for row in duplicates:
                row.error("Şube", "Dönemde aynı şube adına sahip birden fazla kayıt var.")
        for row in duplicates:
            row.action = "Zaten var" if matches else "Yeni kayıt"

    section_ref: dict[str, tuple[str, int | str]] = {}
    for key, matching in section_keys.items():
        if len(matching) == 1:
            section_ref[key] = ("existing", matching[0].id)
    for key, matching in imported_section_rows.items():
        if len(matching) == 1:
            current = section_ref.get(key)
            if current is None:
                section_ref[key] = ("new", key)

    db_lesson_keys: dict[tuple[int, str], list[SectionLesson]] = defaultdict(list)
    section_by_id = {section.id: section for section in sections}
    for lesson in existing_lessons:
        section = section_by_id[lesson.section_id]
        db_lesson_keys[(section.id, school_lesson_key(lesson.name))].append(lesson)
    imported_lesson_keys: dict[tuple[str, str], list[RowState]] = defaultdict(list)
    teacher_name_index: dict[str, list[tuple[tuple[str, str], Teacher | None, RowState | None]]] = defaultdict(list)
    for key, matching in teacher_keys.items():
        if len(matching) == 1:
            teacher_name_index[key[0]].append((key, matching[0], None))
    for key, matching in imported_teacher_rows.items():
        if len(matching) == 1:
            existing = teacher_keys.get(key, [])
            teacher_name_index[key[0]].append((key, existing[0] if len(existing) == 1 else None, matching[0]))

    for row in lesson_rows:
        section_name = text_value(row, "Şube", required=True, maximum=40)
        lesson_name = text_value(row, "Ders", required=True, maximum=100)
        weekly_hours = integer_value(row, "Haftalık Saat", required=True, minimum=1)
        daily_limit = integer_value(row, "Günlük Üst Sınır", required=False, default=2, minimum=1)
        max_block = integer_value(row, "Art Arda Blok Üst Sınırı", required=False, default=1, minimum=1)
        teacher_name = text_value(row, "Öğretmen Ad Soyad", required=False, maximum=120)
        teacher_branch = text_value(row, "Öğretmen Branş", required=False, maximum=80)
        if teacher_branch and not teacher_name:
            row.error("Öğretmen Ad Soyad", "Branş girildiyse öğretmen adı da girilmelidir.")
        if max_block is not None and daily_limit is not None and weekly_hours is not None:
            if max_block > min(daily_limit, weekly_hours):
                row.error("Art Arda Blok Üst Sınırı", "Bu değer günlük sınırı ve haftalık saat sayısını aşamaz.")

        section_key = school_section_key(section_name)
        section_target = section_ref.get(section_key)
        if section_name and section_target is None:
            row.error("Şube", "Şube ne dosyada ne de seçilen dönemde bulunuyor.")
        teacher_target: tuple[tuple[str, str], Teacher | None, RowState | None] | None = None
        if teacher_name:
            candidates = teacher_name_index.get(normalized(teacher_name), [])
            if teacher_branch:
                candidates = [item for item in candidates if item[0][1] == normalized(teacher_branch)]
            unique = {item[0]: item for item in candidates}
            if not unique:
                row.error("Öğretmen Ad Soyad", "Öğretmen bulunamadı; önce Ogretmenler sayfasına ekleyin veya uygulamada oluşturun.")
            elif len(unique) > 1:
                row.error("Öğretmen Ad Soyad", "Birden fazla öğretmen eşleşiyor; doğru branşı da girin.")
            else:
                teacher_target = next(iter(unique.values()))
                teacher_row = teacher_target[2]
                if teacher_row is not None and teacher_row.errors:
                    row.error("Öğretmen Ad Soyad", "Eşleşen öğretmenin Ogretmenler satırındaki hatalar düzeltilmeli.")

        if section_target is not None and lesson_name:
            import_key = (section_key, school_lesson_key(lesson_name))
            imported_lesson_keys[import_key].append(row)
            if section_target[0] == "existing":
                matches = db_lesson_keys.get((int(section_target[1]), school_lesson_key(lesson_name)), [])
                if len(matches) > 1:
                    row.error("Ders", "Şubede aynı ders adına sahip birden fazla kayıt var.")
                if len(matches) == 1:
                    row.data["previous_weekly_hours"] = matches[0].weekly_hours
                row.action = "Güncellenecek" if matches else "Yeni kayıt"
            else:
                row.action = "Yeni kayıt"
        row.data.update(section=section_name, section_key=section_key, lesson=lesson_name,
                        weekly_hours=weekly_hours, daily_limit=daily_limit,
                        max_block_size=max_block, teacher_name=teacher_name,
                        teacher_branch=teacher_branch, teacher_target=teacher_target,
                        section_target=section_target)

    for duplicates in imported_lesson_keys.values():
        if len(duplicates) > 1:
            for row in duplicates:
                row.error("Şube / Ders", "Bu ders aynı şube için dosyada birden fazla kez yer alıyor.")

    teacher_ref_by_key: dict[tuple[str, str], tuple[str, int | tuple[str, str]]] = {}
    teacher_limit: dict[tuple[str, int | tuple[str, str]], int | None] = {}
    teacher_row_for_ref: dict[tuple[str, int | tuple[str, str]], RowState | None] = {}
    teacher_name_for_ref: dict[tuple[str, int | tuple[str, str]], str] = {}
    for key, matching in imported_teacher_rows.items():
        if len(matching) != 1 or matching[0].errors:
            continue
        row = matching[0]
        existing = teacher_keys.get(key, [])
        if len(existing) == 1:
            teacher = existing[0]
            ref = ("existing", teacher.id)
            teacher_limit[ref] = row.data["max_weekly_lessons"] or teacher.max_weekly_lessons
            if row.data["max_weekly_lessons"] == 0:
                teacher_limit[ref] = 0
        else:
            ref = ("new", key)
            limit = row.data["max_weekly_lessons"]
            teacher_limit[ref] = DEFAULT_TEACHER_WEEKLY_LIMIT if limit is None else limit
        teacher_ref_by_key[key] = ref
        teacher_row_for_ref[ref] = row
        teacher_name_for_ref[ref] = f'{row.data["name"]} ({row.data["branch"]})'
    for teacher in teachers:
        ref = ("existing", teacher.id)
        teacher_limit.setdefault(ref, teacher.max_weekly_lessons)
        teacher_row_for_ref.setdefault(ref, None)
        label = "Mevcut atamadaki öğretmen" if sections_only else f"{teacher.full_name} ({teacher.branch})"
        teacher_name_for_ref.setdefault(ref, label)

    def imported_teacher_ref(target) -> tuple[str, int | tuple[str, str]] | None:
        if target is None:
            return None
        key, teacher, _teacher_row = target
        if teacher is not None:
            return ("existing", teacher.id)
        return teacher_ref_by_key.get(key)

    load_by_teacher: dict[tuple[str, int | tuple[str, str]], int] = defaultdict(int)
    import_rows_by_teacher: dict[tuple[str, int | tuple[str, str]], list[RowState]] = defaultdict(list)
    consumed_lesson_rows: set[int] = set()
    for lesson in existing_lessons:
        section = section_by_id[lesson.section_id]
        section_key = school_section_key(section.name)
        lesson_key = (section_key, school_lesson_key(lesson.name))
        candidates = imported_lesson_keys.get(lesson_key, [])
        imported = candidates[0] if len(candidates) == 1 and not candidates[0].errors else None
        hours = lesson.weekly_hours
        ref = ("existing", lesson.teacher_id) if lesson.teacher_id is not None else None
        co_ref = ("existing", lesson.co_teacher_id) if lesson.co_teacher_id is not None else None
        third_ref = ("existing", lesson.third_teacher_id) if lesson.third_teacher_id is not None else None
        if imported is not None:
            consumed_lesson_rows.add(id(imported))
            hours = imported.data["weekly_hours"]
            target = imported.data["teacher_target"]
            if target is not None:
                ref = imported_teacher_ref(target)
                if ref is not None and ref in (co_ref, third_ref):
                    imported.error("Öğretmen", "Bu kişi zaten dersin ortak öğretmeni. Atamayı Öğretmenler ekranından güncelleyin.")
            for assignment in {ref, co_ref, third_ref} - {None}:
                import_rows_by_teacher[assignment].append(imported)
        for assignment in {ref, co_ref, third_ref} - {None}:
            load_by_teacher[assignment] += int(hours)

    for row in lesson_rows:
        if id(row) in consumed_lesson_rows or row.errors:
            continue
        section_target = row.data.get("section_target")
        is_existing_section = section_target is not None and section_target[0] == "existing"
        existing_lesson = None
        if is_existing_section:
            matches = db_lesson_keys.get((int(section_target[1]), school_lesson_key(str(row.data["lesson"]))), [])
            existing_lesson = matches[0] if len(matches) == 1 else None
        if existing_lesson is not None:
            # This row was retained above as part of the existing schedule.
            continue
        target = row.data["teacher_target"]
        ref = imported_teacher_ref(target)
        if ref is not None:
            load_by_teacher[ref] += int(row.data["weekly_hours"])
            import_rows_by_teacher[ref].append(row)

    for ref, total_hours in load_by_teacher.items():
        limit = teacher_limit.get(ref)
        if limit is None:
            message = f"{teacher_name_for_ref[ref]} için haftalık ders üst sınırı tanımlı değil; atamalı içe aktarma için bu sınır gereklidir."
        elif total_hours > limit:
            message = f"{teacher_name_for_ref[ref]} için dönem toplamı {total_hours} saat, üst sınır {limit} saat."
        else:
            continue
        relevant_rows = import_rows_by_teacher.get(ref, [])
        if relevant_rows:
            for row in relevant_rows:
                row.error("Öğretmen", message)
        elif teacher_row_for_ref.get(ref) is not None:
            teacher_row_for_ref[ref].error("Haftalık Ders Üst Sınırı", message)

    other_term_loads = db.execute(term_loads().where(Section.term_id != term_id)).all()
    highest_other_term_load: dict[int, int] = defaultdict(int)
    for teacher_id, _other_term_id, hours in other_term_loads:
        highest_other_term_load[teacher_id] = max(highest_other_term_load[teacher_id], hours)
    for key, matching in imported_teacher_rows.items():
        if len(matching) != 1 or matching[0].errors:
            continue
        new_limit = matching[0].data["max_weekly_lessons"]
        existing = teacher_keys.get(key, [])
        if new_limit is not None and len(existing) == 1:
            other_load = highest_other_term_load[existing[0].id]
            if other_load > new_limit:
                matching[0].error(
                    "Haftalık Ders Üst Sınırı",
                    f"Başka bir dönemde öğretmenin yükü {other_load} saat; sınır en az bu değer olmalıdır.",
                )

    return build_response(filename, term_id, states, issues, file_digest, data_digest)


def build_response(
    filename: str,
    term_id: int,
    states: list[RowState],
    issues: list[str],
    file_digest: str,
    data_digest: str,
) -> ImportPreview:
    rows = [
        ImportRow(
            sheet=state.sheet,
            row=state.row,
            action=state.action,
            values={key: display_value(value) for key, value in state.values.items()},
            errors=state.errors,
            previous_weekly_hours=state.data.get("previous_weekly_hours"),
        )
        for state in states
    ]
    invalid = sum(bool(state.errors) for state in states)
    counts = ImportCounts(
        total=len(states),
        valid=len(states) - invalid,
        invalid=invalid,
        new=sum(state.action == "Yeni kayıt" and not state.errors for state in states),
        updates=sum(state.action == "Güncellenecek" and not state.errors for state in states),
        unchanged=sum(state.action == "Zaten var" and not state.errors for state in states),
    )
    return ImportPreview(
        filename=filename,
        term_id=term_id,
        file_sha256=file_digest,
        data_fingerprint=data_digest,
        can_confirm=bool(states) and invalid == 0 and not issues,
        counts=counts,
        issues=issues,
        rows=rows,
    )


@router.post("/import-preview", dependencies=write_access)
def import_preview(
    db: Database,
    term_id: int = Form(..., gt=0),
    file: UploadFile = File(...),
    sections_only: bool = Form(False),
) -> ImportPreview:
    filename, contents = read_upload(file)
    return preview_workbook(contents, filename, term_id, db, sections_only=sections_only)


def clean_value(row: ImportRow, field: str) -> str:
    return " ".join(row.values.get(field, "").split())


def apply_import(preview: ImportPreview, db: Database, *, sections_only: bool = False) -> None:
    term_id = preview.term_id
    teachers = list(db.scalars(select(Teacher).where(Teacher.deleted_at.is_(None)).order_by(Teacher.id).with_for_update()))
    teacher_by_key: dict[tuple[str, str], Teacher] = {
        (normalized(teacher.full_name), normalized(teacher.branch)): teacher
        for teacher in teachers
    }

    for row in preview.rows:
        if row.sheet != "Ogretmenler":
            continue
        name = clean_value(row, "Ad Soyad")
        branch = clean_value(row, "Branş")
        key = (normalized(name), normalized(branch))
        teacher = teacher_by_key.get(key)
        if teacher is None:
            teacher = Teacher(
                full_name=name,
                branch=branch,
                phone=clean_value(row, "Telefon") or None,
                max_weekly_lessons=(int(clean_value(row, "Haftalık Ders Üst Sınırı") or "0")
                                    if clean_value(row, "Haftalık Ders Üst Sınırı") else DEFAULT_TEACHER_WEEKLY_LIMIT),
                duty_exempt=clean_value(row, "Nöbet Muaf").casefold() == "evet",
            )
            db.add(teacher)
            db.flush()
            teacher_by_key[key] = teacher
        else:
            teacher.full_name = name
            teacher.branch = branch
            phone = clean_value(row, "Telefon")
            if phone:
                teacher.phone = phone
            max_lessons = clean_value(row, "Haftalık Ders Üst Sınırı")
            if max_lessons:
                teacher.max_weekly_lessons = int(max_lessons)
            duty_exempt = clean_value(row, "Nöbet Muaf")
            if duty_exempt:
                teacher.duty_exempt = duty_exempt.casefold() == "evet"

    sections = list(db.scalars(
        select(Section).where(Section.term_id == term_id, Section.deleted_at.is_(None)).order_by(Section.id).with_for_update()
    ))
    section_by_key = {school_section_key(section.name): section for section in sections}
    for row in preview.rows:
        if row.sheet != "Subeler":
            continue
        name = clean_value(row, "Şube")
        key = school_section_key(name)
        if key not in section_by_key:
            section = Section(term_id=term_id, name=name)
            db.add(section)
            db.flush()
            section_by_key[key] = section

    existing_lessons = list(db.scalars(
        select(SectionLesson)
        .join(Section, Section.id == SectionLesson.section_id)
        .where(Section.term_id == term_id, Section.deleted_at.is_(None))
        .order_by(SectionLesson.id)
        .with_for_update(of=SectionLesson)
    ))
    lesson_by_key = {
        (lesson.section_id, school_lesson_key(lesson.name)): lesson
        for lesson in existing_lessons
    }

    for row in preview.rows:
        if row.sheet != "Dersler":
            continue
        section_name = clean_value(row, "Şube")
        section = section_by_key[school_section_key(section_name)]
        lesson_name = clean_value(row, "Ders")
        key = (section.id, school_lesson_key(lesson_name))
        lesson = lesson_by_key.get(key)
        is_new = lesson is None
        weekly_hours = int(clean_value(row, "Haftalık Saat"))
        daily_value = clean_value(row, "Günlük Üst Sınır")
        block_value = clean_value(row, "Art Arda Blok Üst Sınırı")
        if is_new:
            lesson = SectionLesson(
                section_id=section.id,
                name=lesson_name,
                weekly_hours=weekly_hours,
                daily_limit=int(daily_value or "2"),
                max_block_size=int(block_value or "1"),
            )
            db.add(lesson)
            lesson_by_key[key] = lesson
        else:
            lesson.name = lesson_name
            lesson.weekly_hours = weekly_hours
            if daily_value:
                lesson.daily_limit = int(daily_value)
            if block_value:
                lesson.max_block_size = int(block_value)

        teacher_name = clean_value(row, "Öğretmen Ad Soyad")
        teacher_branch = clean_value(row, "Öğretmen Branş")
        if teacher_name:
            teacher_candidates = [
                teacher for teacher in teacher_by_key.values()
                if normalized(teacher.full_name) == normalized(teacher_name)
                and (not teacher_branch or normalized(teacher.branch) == normalized(teacher_branch))
            ]
            # The preview rejects zero or ambiguous matches; keep this guard at the write boundary.
            if len(teacher_candidates) != 1:
                raise HTTPException(
                    status_code=409,
                    detail="Öğretmen eşleşmesi kayıt sırasında değişti; dosyayı yeniden doğrulayın.",
                )
            lesson.teacher_id = teacher_candidates[0].id
        elif is_new:
            lesson.teacher_id = None

    db.flush()
    loads = db.execute(term_loads()).all()
    teacher_by_id = {teacher.id: teacher for teacher in teacher_by_key.values()}
    for teacher_id, _assigned_term_id, assigned_hours in loads:
        teacher = teacher_by_id[teacher_id]
        if teacher.max_weekly_lessons is None or assigned_hours > teacher.max_weekly_lessons:
            label = "Mevcut atamadaki öğretmen" if sections_only else teacher.full_name
            raise HTTPException(
                status_code=409,
                detail=f"{label} için ders yükü sınırı aşılıyor; hiçbir kayıt uygulanmadı.",
            )


def read_upload(file: UploadFile, *, allow_xlsx_alias: bool = False) -> tuple[str, bytes]:
    filename = (file.filename or "").replace("\\", "/").split("/")[-1]
    accepted_extensions = (".xlsx", ".xls") if allow_xlsx_alias else (".xlsx",)
    if not filename.lower().endswith(accepted_extensions):
        raise HTTPException(status_code=415, detail="Yalnızca .xlsx dosyaları desteklenir.")
    contents = file.file.read(MAX_FILE_BYTES + 1)
    file.file.close()
    if len(contents) > MAX_FILE_BYTES:
        raise HTTPException(status_code=413, detail="Dosya en fazla 5 MB olabilir.")
    if not contents:
        raise HTTPException(status_code=422, detail="Dosya boş.")
    return filename, contents


def lock_import_data(db: Database, term_id: int) -> None:
    term = db.scalar(select(SchoolTerm).where(SchoolTerm.id == term_id).with_for_update())
    if term is None:
        raise HTTPException(status_code=404, detail="Dönem bulunamadı.")
    list(db.scalars(
        select(Section).where(Section.term_id == term_id).order_by(Section.id).with_for_update()
    ))
    list(db.scalars(select(Teacher).order_by(Teacher.id).with_for_update()))
    list(db.scalars(
        select(SectionLesson)
        .join(Section, Section.id == SectionLesson.section_id)
        .where(Section.term_id == term_id)
        .order_by(SectionLesson.id)
        .with_for_update(of=SectionLesson)
    ))


@router.post("/import-confirm", dependencies=write_access)
def confirm_import(
    db: Database,
    term_id: int = Form(..., gt=0),
    approved: bool = Form(...),
    file_sha256: str = Form(...),
    data_fingerprint: str = Form(...),
    file: UploadFile = File(...),
    sections_only: bool = Form(False),
) -> ImportConfirmResponse:
    if not approved:
        raise HTTPException(status_code=400, detail="İçe aktarma için yönetici onayı gerekir.")
    if not re.fullmatch(r"[a-f0-9]{64}", file_sha256) or not re.fullmatch(r"[a-f0-9]{64}", data_fingerprint):
        raise HTTPException(status_code=422, detail="Önizleme bilgisi geçersiz; dosyayı yeniden doğrulayın.")
    filename, contents = read_upload(file)
    try:
        lock_import_data(db, term_id)
        preview = preview_workbook(contents, filename, term_id, db, sections_only=sections_only)
        if preview.file_sha256 != file_sha256 or preview.data_fingerprint != data_fingerprint:
            db.rollback()
            return ImportConfirmResponse(
                status="review_required",
                message="Dosya veya okul verileri önizlemeden sonra değişti. Güncel önizlemeyi inceleyip tekrar onaylayın.",
                preview=preview.model_copy(update={"needs_review": True}),
            )
        if not preview.can_confirm:
            db.rollback()
            return ImportConfirmResponse(
                status="validation_failed",
                message="Güncel dosya doğrulamasında hata bulundu. Hiçbir kayıt uygulanmadı.",
                preview=preview,
            )
        apply_import(preview, db, sections_only=sections_only)
        db.commit()
        return ImportConfirmResponse(
            status="imported",
            message="Dosya doğrulandı ve tüm kayıtlar tek işlemde içe aktarıldı.",
            counts=preview.counts,
        )
    except IntegrityError as error:
        db.rollback()
        raise HTTPException(
            status_code=409,
            detail="Kayıt sırasında bir çakışma oluştu. Hiçbir kayıt uygulanmadı; dosyayı yeniden doğrulayın.",
        ) from error
    except Exception:
        db.rollback()
        raise
