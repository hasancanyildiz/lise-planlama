from collections import defaultdict
from dataclasses import dataclass, replace
from datetime import UTC, datetime, time
from hashlib import sha256
from io import BytesIO
import re
import unicodedata

from fastapi import APIRouter, Depends, File, Form, HTTPException, Response, UploadFile
from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill
from pydantic import BaseModel
from sqlalchemy import select

from accounts import Database, require_management, require_app_header
from file_imports import read_upload
from models import Section, SectionLesson, Teacher, TimetableDraft
from school_calendar import SlotRead, get_term, term_slots, weekdays
from school_curriculum import school_lesson_key, school_lesson_name, school_section_key
from timetable_drafts import save_draft, stored_schedule
from timetable_edits import validate_timetable_placements
from timetable_imports import input_fingerprint, safe_workbook
from timetable_preflight import check_timetable_inputs, consecutive_slot_runs, load_timetable_inputs
from timetable_solver import TimetableConflict, TimetableSchedule, summarize


router = APIRouter(prefix="/api/teachers", dependencies=[Depends(require_management)])
MAX_ROWS = 5000
WEEKDAYS = weekdays[:5]
TEMPLATE_MARKER = "Lise Planlama · Öğretmen Programı Şablonu"
SECTION_PATTERN = re.compile(r"(?:9|10|11|12)\s*[-/]\s*[A-Za-zÇĞİÖŞÜçğıöşü]+")
PERIOD_PATTERN = re.compile(r"(\d+)\s+(\d{2}:\d{2})\s+(\d{2}:\d{2})")


class ReportLesson(BaseModel):
    section: str
    code: str
    name: str
    slot_id: int
    teachers: list[str]


class ReportPreview(BaseModel):
    teachers: list[str]
    sections: list[str]
    slots: list[SlotRead]
    lessons: list[ReportLesson]
    issues: list[str]
    warnings: list[str] = []
    can_confirm: bool = False
    review_token: str = ""
    changed_assignments: int = 0
    replacing_draft: bool = False
    needs_section_data: bool = False


@dataclass
class ReportPlan:
    preview: ReportPreview
    schedule: TimetableSchedule | None
    updates: list[tuple[SectionLesson, tuple[int, ...]]]
    draft: TimetableDraft | None
    limit_updates: list[tuple[SectionLesson, int, int]]
    empty_sections: list[Section]


def text_key(value: str) -> str:
    value = unicodedata.normalize("NFC", value).translate(str.maketrans("Iİ", "ıi"))
    return " ".join(value.split()).casefold()


def parse_teacher_report(contents: bytes) -> ReportPreview:
    workbook = safe_workbook(contents)
    names: dict[str, str] = {}
    slots: dict[int, SlotRead] = {}
    groups: dict[tuple[str, int, str], ReportLesson] = {}
    issues: list[str] = []
    try:
        for sheet in workbook.worksheets:
            if (sheet.max_row or 0) > MAX_ROWS:
                raise HTTPException(422, f"{sheet.title}: Rapor sayfası en fazla {MAX_ROWS} satır olabilir.")
            rows = list(sheet.iter_rows(max_col=10, values_only=True))
            is_template = bool(rows and rows[0][0] == TEMPLATE_MARKER)
            starts = [
                index for index, row in enumerate(rows)
                if text_key(str(row[0]).rstrip(": ").strip()) == text_key("Adı Soyadı")
            ]
            for start, end in zip(starts, starts[1:] + [len(rows)]):
                name = " ".join(str(rows[start][2] or "").split())
                location = f"{sheet.title} · {start + 1}. satır"
                if not name or text_key(name) in names:
                    issues.append(f"{location}: Öğretmen adı eksik veya yineleniyor ({name}).")
                    continue
                names[text_key(name)] = name
                monday = next((index for index in range(start + 1, end) if rows[index][0] == WEEKDAYS[0]), None)
                if monday is None or monday + 5 > end or tuple(
                    rows[monday + offset][0] for offset in range(5)
                ) != tuple(WEEKDAYS):
                    issues.append(f"{location} · {name}: Beş günlük program bulunamadı.")
                    continue
                periods = {}
                for column, header in enumerate(rows[monday - 1][1:9], 1):
                    match = PERIOD_PATTERN.fullmatch(str(header or "").strip())
                    if not match or int(match[1]) != column:
                        continue
                    try:
                        begins, ends = time.fromisoformat(match[2]), time.fromisoformat(match[3])
                    except ValueError:
                        continue
                    if begins < ends:
                        periods[column] = (begins, ends)
                if len(periods) != 8:
                    issues.append(f"{location} · {name}: Sekiz ders saatinin başlığı okunamadı.")
                    continue
                subject_names = {
                    text_key(row[5]): row[7].strip()
                    for row in rows[monday + 5:end]
                    if isinstance(row[0], int) and isinstance(row[5], str) and isinstance(row[7], str)
                }
                read_count = 0
                for weekday in range(1, 6):
                    row = rows[monday + weekday - 1]
                    for period, (begins, ends) in periods.items():
                        slot_id = (weekday - 1) * 8 + period
                        slot = SlotRead(id=slot_id, weekday=weekday, period_number=period, start_time=begins, end_time=ends)
                        stored = slots.setdefault(slot_id, slot)
                        if slot != stored:
                            issues.append(f"{name}: {row[0]} {period}. ders saati diğer öğretmenlerle uyuşmuyor.")
                        value = row[period]
                        if value is None or not str(value).strip():
                            continue
                        lines = [line.strip() for line in str(value).splitlines() if line.strip()]
                        if is_template and len(lines) == 1 and "|" in lines[0]:
                            lines = [part.strip() for part in lines[0].split("|", 1)]
                        if len(lines) != 2 or not SECTION_PATTERN.fullmatch(lines[0]) or lines[1].startswith("="):
                            issues.append(f"{name} · {row[0]} {period}. ders: Şube ve ders kodu okunamadı.")
                            continue
                        section, code = school_section_key(lines[0]).upper(), lines[1]
                        key = (section, slot_id, text_key(code))
                        group = groups.setdefault(key, ReportLesson(
                            section=section, code=code, name=subject_names.get(text_key(code), school_lesson_name(code)),
                            slot_id=slot_id, teachers=[],
                        ))
                        group.teachers.append(name)
                        read_count += 1
                total = next((row[2] for row in rows[monday + 5:end] if row[0] == "Toplam Saat:"), None)
                if (not is_template or total is not None) and total != read_count:
                    issues.append(f"{name}: {read_count} ders okundu. Rapordaki Toplam Saat: {total}.")
    finally:
        workbook.close()
    if not groups:
        raise HTTPException(422, "Dosyada öğretmen ders programı bulunamadı.")
    by_section_slot = defaultdict(list)
    for group in groups.values():
        by_section_slot[group.section, group.slot_id].append(group.code)
    for (section, slot_id), codes in by_section_slot.items():
        if len(codes) > 1:
            slot = slots[slot_id]
            issues.append(f"{section} · {weekdays[slot.weekday - 1]} {slot.period_number}. ders: {', '.join(codes)} kodları aynı saatte.")
    return ReportPreview(
        teachers=list(names.values()), sections=sorted({item.section for item in groups.values()}),
        slots=[slots[id_] for id_ in sorted(slots)], lessons=list(groups.values()), issues=issues,
    )


@router.get("/timetable-report-template")
def download_teacher_report_template(term_id: int, db: Database) -> Response:
    get_term(db, term_id)
    slots = {(slot.weekday, slot.period_number): slot for slot in term_slots(db, term_id)}
    weekday_slots = [slots.get((1, period)) for period in range(1, 9)]
    if any(slot is None for slot in weekday_slots):
        raise HTTPException(422, "Önce okul takviminde pazartesi için sekiz ders saati tanımlayın.")
    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "Öğretmen Programı"
    sheet.append([TEMPLATE_MARKER])
    sheet.append(["Dolu hücreye şube ve ders yazın. Örnek: 9-A | BDN veya 9-A | Matematik."])
    sheet.merge_cells("A1:I1")
    sheet.merge_cells("A2:I2")
    sheet["A1"].font = Font(bold=True, size=14)
    sheet.freeze_panes = "B3"
    for column in "ABCDEFGHI":
        sheet.column_dimensions[column].width = 21
    sheet.append(["Adı Soyadı:"])
    sheet.merge_cells("C3:E3")
    sheet["B3"] = "C3’e yazın →"
    sheet["C3"].fill = PatternFill("solid", fgColor="E2F0E9")
    sheet["C3"].number_format = "@"
    sheet.append(["Gün", *[
        f"{slot.period_number}\n{slot.start_time:%H:%M} {slot.end_time:%H:%M}" for slot in weekday_slots if slot
    ]])
    for cell in sheet[4]:
        cell.fill = PatternFill("solid", fgColor="245646")
        cell.font = Font(bold=True, color="FFFFFF")
        cell.alignment = Alignment(wrap_text=True)
    sheet.row_dimensions[4].height = 31
    for day in WEEKDAYS:
        sheet.append([day])
        row = sheet.max_row
        sheet.row_dimensions[row].height = 32
        for period in range(1, 9):
            cell = sheet.cell(row, period + 1)
            cell.number_format = "@"
            cell.alignment = Alignment(wrap_text=True, vertical="center")
            cell.fill = PatternFill("solid", fgColor="F1F6F3")
    sheet.merge_cells("A11:I11")
    sheet["A11"] = "Birden fazla öğretmen için bu Excel sayfasını kopyalayın ve her sayfaya bir öğretmen yazın."
    output = BytesIO()
    workbook.save(output)
    return Response(output.getvalue(),
                    media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    headers={"Content-Disposition": 'attachment; filename="bos-ogretmen-programi.xlsx"',
                             "Cache-Control": "no-store"})


def build_report_plan(
    db: Database, term_id: int, contents: bytes, *, locked: bool = False, apply_adjustments: bool = False,
) -> ReportPlan:
    get_term(db, term_id, lock=locked)
    preview = parse_teacher_report(contents)
    teacher_matches = defaultdict(list)
    for teacher_id, name in db.execute(select(Teacher.id, Teacher.full_name)
                                      .where(Teacher.deleted_at.is_(None)).order_by(Teacher.id)):
        teacher_matches[text_key(name)].append(teacher_id)
    matched = {}
    for name in preview.teachers:
        ids = teacher_matches[text_key(name)]
        if len(ids) != 1:
            detail = "öğretmen kaydı bulunamadı" if not ids else "birden fazla öğretmen kaydı bulundu"
            preview.issues.append(f"{name}: {detail}.")
        else:
            matched[name] = ids[0]
    if locked:
        db.scalars(select(Section.id).where(Section.term_id == term_id, Section.deleted_at.is_(None))
                   .order_by(Section.id).with_for_update()).all()
    inputs = load_timetable_inputs(db, term_id, lock_sources=locked, extra_teacher_ids=set(matched.values()))
    draft = db.get(TimetableDraft, term_id)
    preview.replacing_draft = draft is not None
    sections = {school_section_key(section.name): section for section in inputs.sections}
    missing_sections = [name for name in preview.sections if school_section_key(name) not in sections]
    if missing_sections:
        preview.needs_section_data = True
        preview.issues.append("Dönemde bulunmayan şubeler: " + ", ".join(missing_sections))
    lessons = defaultdict(list)
    for lesson in inputs.lessons:
        lessons[lesson.section_id].append(lesson)
    lesson_issues = set()
    report_slots = {slot.id: slot for slot in preview.slots}
    calendar = {(slot.weekday, slot.period_number): slot for slot in inputs.slots}
    selected: set[tuple[int, int]] = set()
    proposed: dict[int, tuple[int, ...]] = {}
    source_keys: dict[int, str] = {}
    for item in preview.lessons:
        section = sections.get(school_section_key(item.section))
        raw_slot = report_slots[item.slot_id]
        slot = calendar.get((raw_slot.weekday, raw_slot.period_number))
        if slot is None:
            lesson_issues.add(f"Takvimde {weekdays[raw_slot.weekday - 1]} {raw_slot.period_number}. ders yok.")
        if section is None:
            continue
        primary_key = school_lesson_key(item.code)
        matches = [lesson for lesson in lessons[section.id] if school_lesson_key(lesson.name) == primary_key]
        if not matches:
            matches = [lesson for lesson in lessons[section.id]
                       if school_lesson_key(lesson.name) == school_lesson_key(item.name)]
        label = f"{item.section} · {item.code}"
        if len(matches) != 1:
            preview.needs_section_data = True
            lesson_issues.add(f"{label}: {'Birden fazla eşleşen ders var.' if matches else 'Dönemde eşleşen ders yok.'}")
            continue
        lesson = matches[0]
        if source_keys.setdefault(lesson.id, text_key(item.code)) != text_key(item.code):
            lesson_issues.add(f"{label}: Farklı rapor kodları aynı ders kaydıyla eşleşiyor.")
        if len(item.teachers) > 3:
            lesson_issues.add(f"{label}: En fazla üç ortak öğretmen desteklenir.")
        if slot is None or any(name not in matched for name in item.teachers) or len(item.teachers) > 3:
            continue
        ids = tuple(sorted(matched[name] for name in item.teachers))
        if set(ids) == set(lesson.teacher_ids):
            ids = lesson.teacher_ids
        if proposed.setdefault(lesson.id, ids) != ids:
            lesson_issues.add(f"{label}: Öğretmen grubu ders saatlerine göre değişiyor.")
        selected.add((lesson.id, slot.id))
    preview.issues.extend(sorted(lesson_issues))
    sections_with_lessons = set(lessons)
    report_section_keys = {school_section_key(name) for name in preview.sections}
    empty_sections = [section for section in inputs.sections if section.id not in sections_with_lessons
                      and school_section_key(section.name) not in report_section_keys]
    if empty_sections:
        preview.warnings.append("Rapor dışında kalan boş şubeler: " + ", ".join(section.name for section in empty_sections)
                                + ". Uyarlama seçilirse bu boş şubeler çöp kutusuna taşınır.")
    current_slots = {slot.id: slot for slot in inputs.slots}
    by_day = defaultdict(list)
    for lesson_id, slot_id in selected:
        slot = current_slots[slot_id]
        by_day[lesson_id, slot.weekday].append(slot)
    observed: dict[int, tuple[int, int]] = {}
    for (lesson_id, _), day_slots in by_day.items():
        previous_daily, previous_block = observed.get(lesson_id, (0, 0))
        day_slots.sort(key=lambda slot: slot.period_number)
        block = max(map(len, consecutive_slot_runs(day_slots)))
        observed[lesson_id] = (max(previous_daily, len(day_slots)), max(previous_block, block))
    section_names = {section.id: section.name for section in inputs.sections}
    limit_updates = []
    for lesson in inputs.lessons:
        daily, block = observed.get(lesson.id, (0, 0))
        daily, block = max(daily, lesson.daily_limit), max(block, lesson.max_block_size)
        if (daily, block) == (lesson.daily_limit, lesson.max_block_size):
            continue
        preview.warnings.append(f"{section_names[lesson.section_id]} · {lesson.name}: "
                                f"günlük sınır {lesson.daily_limit} → {daily}, blok {lesson.max_block_size} → {block}.")
        limit_updates.append((lesson, daily, block))
    differences = sum(
        (slot.start_time, slot.end_time) != (report_slot.start_time, report_slot.end_time)
        for report_slot in preview.slots
        if (slot := calendar.get((report_slot.weekday, report_slot.period_number))) is not None
    )
    if differences:
        preview.warnings.append(
            f"{differences} ders saatinde zaman farkı var. Aktarımda gün ve ders sırası eşleşir, okul takvimindeki saatler kullanılır."
        )
    updates = [(lesson, proposed[lesson.id]) for lesson in inputs.lessons
               if lesson.id in proposed and proposed[lesson.id] != lesson.teacher_ids]
    preview.changed_assignments = len(updates)
    preview.review_token = sha256(repr((
        term_id, sha256(contents).hexdigest(), input_fingerprint(inputs), sorted(matched.items()),
        sorted((id_, teacher.max_weekly_lessons) for id_, teacher in inputs.teachers.items()),
        draft.revision if draft else 0, apply_adjustments,
    )).encode()).hexdigest()
    schedule = None
    if not preview.issues:
        adjusted = {lesson.id: (daily, block) for lesson, daily, block in limit_updates} if apply_adjustments else {}
        archived = {section.id for section in empty_sections} if apply_adjustments else set()
        candidates = []
        for lesson in inputs.lessons:
            ids = proposed.get(lesson.id, lesson.teacher_ids)
            teacher_id, co_teacher_id, third_teacher_id = (ids + (None, None, None))[:3]
            daily_limit, max_block_size = adjusted.get(lesson.id, (lesson.daily_limit, lesson.max_block_size))
            candidates.append(SectionLesson(
                id=lesson.id, section_id=lesson.section_id, name=lesson.name, weekly_hours=lesson.weekly_hours,
                daily_limit=daily_limit, max_block_size=max_block_size, teacher_id=teacher_id,
                co_teacher_id=co_teacher_id, third_teacher_id=third_teacher_id,
            ))
        used = {id_ for lesson in candidates for id_ in lesson.teacher_ids}
        next_inputs = replace(inputs, lessons=candidates,
                              sections=[section for section in inputs.sections if section.id not in archived],
                              teachers={id_: t for id_, t in inputs.teachers.items() if id_ in used})
        preview.issues.extend(issue.message for issue in check_timetable_inputs(next_inputs).issues)
        if not preview.issues:
            try:
                validate_timetable_placements(next_inputs, selected)
                schedule = summarize(next_inputs, selected)
            except TimetableConflict as error:
                preview.issues.append(str(error))
        if draft and schedule:
            old = stored_schedule(draft)
            previous_by_key = {(item.lesson_id, item.slot_id): item for item in old.placements}
            next_by_key = {(item.lesson_id, item.slot_id): item for item in schedule.placements}
            old_slots = {slot.id: slot for slot in old.slots}
            new_slots = {slot.id: slot for slot in schedule.slots}
            for pair in old.fixed_placements:
                previous, incoming = previous_by_key.get(pair), next_by_key.get(pair)
                if (previous is None or incoming is None or previous.teacher_ids != incoming.teacher_ids
                        or old_slots.get(pair[1]) != new_slots.get(pair[1])):
                    label = f"{previous.section_name} · {previous.lesson_name}" if previous else f"Ders #{pair[0]}"
                    preview.issues.append(f"{label}: İçe aktarma mevcut sabit yerleşimi değiştirecek. Önce sabitlemeyi kaldırın.")
            schedule.fixed_placements = old.fixed_placements
    preview.can_confirm = schedule is not None and not preview.issues
    return ReportPlan(preview, schedule, updates, draft,
                      limit_updates if apply_adjustments else [], empty_sections if apply_adjustments else [])


@router.post("/timetable-report-preview", dependencies=[Depends(require_app_header)])
def preview_teacher_report(
    db: Database, response: Response, term_id: int = Form(...), file: UploadFile = File(...),
    apply_adjustments: bool = Form(False),
) -> ReportPreview:
    response.headers["Cache-Control"] = "no-store"
    _, contents = read_upload(file, allow_xlsx_alias=True)
    return build_report_plan(db, term_id, contents, apply_adjustments=apply_adjustments).preview


@router.post("/timetable-report-confirm", dependencies=[Depends(require_app_header)])
def confirm_teacher_report(
    db: Database, term_id: int = Form(...), review_token: str = Form(...),
    approved: bool = Form(...), file: UploadFile = File(...),
    apply_adjustments: bool = Form(False),
) -> dict[str, int]:
    if not approved:
        raise HTTPException(422, "Taslağı kaydetmek için yönetici onayı gerekir.")
    _, contents = read_upload(file, allow_xlsx_alias=True)
    plan = build_report_plan(db, term_id, contents, locked=True, apply_adjustments=apply_adjustments)
    if not plan.preview.can_confirm or review_token != plan.preview.review_token or plan.schedule is None:
        raise HTTPException(409, "Dosya veya dönem verileri değişti ya da doğrulamadan geçmedi. Önizlemeyi yenileyin.")
    for lesson, ids in plan.updates:
        lesson.teacher_id, lesson.co_teacher_id, lesson.third_teacher_id = (ids + (None, None, None))[:3]
    now = datetime.now(UTC)
    for lesson, daily, block in plan.limit_updates:
        lesson.daily_limit, lesson.max_block_size = daily, block
    for section in plan.empty_sections:
        section.deleted_at = now
    draft = plan.draft
    if draft is None:
        draft = TimetableDraft(term_id=term_id, generated_at=now)
        db.add(draft)
    draft.edited_at = now
    result = save_draft(db, draft, plan.schedule)
    return {"revision": result.revision}
