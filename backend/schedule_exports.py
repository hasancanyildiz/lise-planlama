from datetime import date, datetime, time
from io import BytesIO
from typing import Literal
from zoneinfo import ZoneInfo

from docx import Document
from docx.enum.section import WD_ORIENT
from docx.enum.table import WD_CELL_VERTICAL_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Inches, Pt, RGBColor
from fastapi import APIRouter, Depends, HTTPException, Query, Response
from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter
from pydantic import BaseModel, ConfigDict
from sqlalchemy import select
from sqlalchemy.orm import Session

from accounts import Database, require_admin
from duty_publications import latest_duty_publication
from duty_solver import DutySchedule
from models import DutyPublication, Section, Teacher, TimetablePublication
from school_calendar import get_term, weekdays
from timetable_publications import latest_publication as latest_timetable_publication
from timetable_solver import TimetableSchedule


router = APIRouter(prefix="/api/terms", dependencies=[Depends(require_admin)])
LOCAL_ZONE = ZoneInfo("Europe/Istanbul")
XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
DOCX_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
GREEN = "245646"
PALE_GREEN = "EAF2EC"
PALE_GRAY = "F4F6F5"
GRID = "D9E1DD"
DOCX_HEADER = "1F4E78"


class ExportVersion(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    version: int
    draft_revision: int
    published_at: datetime


class ExportVersions(BaseModel):
    term_id: int
    term_name: str
    duty: list[ExportVersion]
    timetable: list[ExportVersion]


def local_time(value: time) -> str:
    return value.strftime("%H:%M")


def local_date(value: date) -> str:
    return value.strftime("%d.%m.%Y")


def local_stamp(value: datetime) -> str:
    return value.astimezone(LOCAL_ZONE).strftime("%d.%m.%Y %H:%M")


def get_duty_version(db: Session, term_id: int, version: int | None) -> DutyPublication:
    published = (
        db.get(DutyPublication, (term_id, version))
        if version is not None
        else latest_duty_publication(db, term_id)
    )
    if published is None:
        raise HTTPException(404, "Bu dönem için yayımlanmış nöbet çizelgesi bulunamadı.")
    return published


def get_timetable_version(db: Session, term_id: int, version: int | None) -> TimetablePublication:
    published = (
        db.get(TimetablePublication, (term_id, version))
        if version is not None
        else latest_timetable_publication(db, term_id)
    )
    if published is None:
        raise HTTPException(404, "Bu dönem için yayımlanmış ders programı bulunamadı.")
    return published


def duty_rows(schedule: DutySchedule) -> list[list[str]]:
    result: list[list[str]] = []
    for week in schedule.weeks:
        for day in week.days:
            date_text = local_date(day.date)
            day_name = weekdays[day.weekday - 1]
            start, end = local_time(day.start_time), local_time(day.end_time)
            if day.cancelled:
                result.append([date_text, day_name, start, end, "İptal", "", "Nöbet iptal edildi"])
            else:
                for post in day.posts:
                    for teacher in post.teachers:
                        result.append([
                            date_text, day_name, start, end, "Öğretmen nöbeti",
                            post.place_name, teacher.full_name,
                        ])
            if day.deputy_principal:
                result.append([
                    date_text, day_name, start, end, "Müdür yardımcısı",
                    "Yönetim nöbeti", day.deputy_principal,
                ])
    return result


def setup_excel_sheet(sheet, title: str, term_name: str, version: int, published_at: datetime,
                      headers: list[str], widths: list[int]) -> None:
    sheet.sheet_view.showGridLines = False
    sheet.merge_cells(start_row=1, start_column=1, end_row=1, end_column=len(headers))
    sheet.cell(1, 1, title)
    sheet.cell(1, 1).font = Font(name="Aptos Display", size=16, bold=True, color=GREEN)
    sheet.row_dimensions[1].height = 28
    sheet.merge_cells(start_row=2, start_column=1, end_row=2, end_column=len(headers))
    sheet.cell(2, 1, f"{term_name} · Yayımlanan sürüm {version} · {local_stamp(published_at)}")
    sheet.cell(2, 1).font = Font(name="Aptos", size=10, color="52615A")
    for column, (header, width) in enumerate(zip(headers, widths), start=1):
        cell = sheet.cell(4, column, header)
        cell.fill = PatternFill("solid", fgColor=GREEN)
        cell.font = Font(name="Aptos", bold=True, color="FFFFFF")
        cell.alignment = Alignment(vertical="center", wrap_text=True)
        sheet.column_dimensions[get_column_letter(column)].width = width
    sheet.row_dimensions[4].height = 28
    sheet.freeze_panes = "A5"
    sheet.auto_filter.ref = f"A4:{get_column_letter(len(headers))}4"


def finish_excel_sheet(sheet, rows: list[list[object]], header_count: int) -> None:
    for row in rows:
        sheet.append(row)
    bottom = max(sheet.max_row, 4)
    sheet.auto_filter.ref = f"A4:{get_column_letter(header_count)}{bottom}"
    for row_number in range(5, bottom + 1):
        sheet.row_dimensions[row_number].height = 31
        for column in range(1, header_count + 1):
            cell = sheet.cell(row_number, column)
            cell.alignment = Alignment(vertical="center", wrap_text=True)
            if row_number % 2 == 0:
                cell.fill = PatternFill("solid", fgColor=PALE_GRAY)


def duty_excel(term_name: str, version: int, published_at: datetime,
               schedule: DutySchedule) -> bytes:
    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "Nöbet"
    headers = ["Tarih", "Gün", "Başlangıç", "Bitiş", "Görev türü", "Nöbet yeri", "Görevli"]
    setup_excel_sheet(sheet, "Nöbet çizelgesi", term_name, version, published_at,
                      headers, [15, 15, 13, 13, 22, 25, 30])
    rows = duty_rows(schedule)
    finish_excel_sheet(sheet, rows, len(headers))
    for row_number in range(5, sheet.max_row + 1):
        sheet.cell(row_number, 1).number_format = "dd.mm.yyyy"
    output = BytesIO()
    workbook.save(output)
    return output.getvalue()


def timetable_data(schedule: TimetableSchedule, view: str, target_id: int | None):
    slots = {slot.id: slot for slot in schedule.slots}
    placements = schedule.placements
    teachers = {id_: name for item in placements for id_, name in item.teacher_entries.items()}
    sections = {item.section_id: item.section_name for item in placements}
    if view == "teacher":
        if target_id is None or target_id not in teachers:
            raise HTTPException(404, "Bu sürümde seçilen öğretmenin programı bulunamadı.")
        placements = [item for item in placements if target_id in item.teacher_ids]
        title = teachers[target_id]
        label = "Öğretmen programı"
    elif view == "section":
        if target_id is None or target_id not in sections:
            raise HTTPException(404, "Bu sürümde seçilen şubenin programı bulunamadı.")
        placements = [item for item in placements if item.section_id == target_id]
        title = sections[target_id]
        label = "Şube programı"
    else:
        title = "Tüm okul"
        label = "Okul ders programı"
    days = sorted({slot.weekday for slot in schedule.slots})
    periods = sorted({slot.period_number for slot in schedule.slots})
    by_slot: dict[tuple[int, int], object] = {}
    for placement in placements:
        group_id = target_id if view == "teacher" else placement.section_id
        by_slot[(group_id, placement.slot_id)] = placement
    return slots, placements, teachers, sections, days, periods, by_slot, label, title


def timetable_grid_rows(schedule: TimetableSchedule, view: str, target_id: int | None,
                        groups: list[tuple[int, str]] | None = None) -> tuple[list[str], list[list[str]], str, str]:
    data = timetable_data(schedule, view, target_id)
    slots, placements, _teachers, _sections, days, periods, _by_slot, label, title = data
    days_headers = [weekdays[day - 1] for day in days]
    rows: list[list[str]] = []
    grouped = groups if groups is not None else [(target_id or 0, title)]
    placement_index = {}
    for placement in placements:
        group_ids = placement.teacher_ids if view == "teacher" else (placement.section_id,)
        for group_id in group_ids:
            placement_index[(group_id, placement.slot_id)] = placement
    for group_id, group_name in grouped:
        for period in periods:
            row = [group_name, str(period)] if groups is not None else [str(period)]
            for weekday in days:
                slot = next((slot for slot in slots.values()
                             if slot.weekday == weekday and slot.period_number == period), None)
                if slot is None:
                    row.append("")
                    continue
                placement = placement_index.get((group_id, slot.id))
                if placement is None:
                    row.append("")
                    continue
                cell = f"{local_time(slot.start_time)}–{local_time(slot.end_time)}\n{placement.lesson_name}"
                if view == "teacher":
                    cell += f"\n{placement.section_name}"
                else:
                    cell += f"\n{placement.teacher_label}"
                row.append(cell)
            rows.append(row)
    headers = (["Öğretmen", "Ders saati"] if groups is not None and view == "school" else
               ["Şube", "Ders saati"] if groups is not None else ["Ders saati"])
    return headers + days_headers, rows, label, title


def timetable_excel(term_name: str, version: int, published_at: datetime,
                    schedule: TimetableSchedule, view: str, target_id: int | None) -> bytes:
    workbook = Workbook()
    if view == "school":
        sheets = [
            ("Şube programı", "section", sorted({item.section_id: item.section_name for item in schedule.placements}.items(), key=lambda pair: pair[1])),
            ("Öğretmen programı", "teacher", sorted(
                {id_: name for item in schedule.placements for id_, name in item.teacher_entries.items()}.items(),
                key=lambda pair: pair[1],
            )),
        ]
        for index, (sheet_name, grid_view, groups) in enumerate(sheets):
            sheet = workbook.active if index == 0 else workbook.create_sheet()
            sheet.title = sheet_name
            sheet_view = "section" if grid_view == "section" else "teacher"
            rows = []
            slots = {slot.id: slot for slot in schedule.slots}
            days = sorted({slot.weekday for slot in schedule.slots})
            periods = sorted({slot.period_number for slot in schedule.slots})
            by_group_slot = {}
            for placement in schedule.placements:
                group_ids = (placement.section_id,) if sheet_view == "section" else placement.teacher_ids
                for group_id in group_ids:
                    by_group_slot[(group_id, placement.slot_id)] = placement
            for group_id, group_name in groups:
                for period in periods:
                    row = [group_name, str(period)]
                    for weekday in days:
                        slot = next((slot for slot in slots.values()
                                     if slot.weekday == weekday and slot.period_number == period), None)
                        placement = by_group_slot.get((group_id, slot.id)) if slot else None
                        if not placement:
                            row.append("")
                            continue
                        value = f"{local_time(slot.start_time)}–{local_time(slot.end_time)}\n{placement.lesson_name}"
                        value += f"\n{placement.teacher_label if sheet_view == 'section' else placement.section_name}"
                        row.append(value)
                    rows.append(row)
            headers = ["Şube" if sheet_view == "section" else "Öğretmen", "Ders saati"] + [weekdays[day - 1] for day in days]
            title = "Tüm şubelerin ders programı" if sheet_view == "section" else "Tüm öğretmenlerin ders programı"
            setup_excel_sheet(sheet, title, term_name, version, published_at, headers,
                              [24, 13] + [27] * len(days))
            finish_excel_sheet(sheet, rows, len(headers))
    else:
        sheet = workbook.active
        if view == "teacher":
            sheet.title = "Öğretmen programı"
            group_name = next(item.teacher_entries[target_id] for item in schedule.placements if target_id in item.teacher_entries)
            groups = None
            filter_view = "teacher"
        else:
            sheet.title = "Şube programı"
            group_name = next(item.section_name for item in schedule.placements if item.section_id == target_id)
            groups = None
            filter_view = "section"
        headers, rows, label, _ = timetable_grid_rows(schedule, filter_view, target_id, groups)
        setup_excel_sheet(sheet, f"{label} · {group_name}", term_name, version,
                          published_at, headers, [15] + [28] * (len(headers) - 1))
        finish_excel_sheet(sheet, rows, len(headers))
    output = BytesIO()
    workbook.save(output)
    return output.getvalue()


def set_cell_shading(cell, fill: str) -> None:
    properties = cell._tc.get_or_add_tcPr()
    shading = OxmlElement("w:shd")
    shading.set(qn("w:fill"), fill)
    properties.append(shading)


def set_cell_margins(cell, top: int = 90, start: int = 100, bottom: int = 90, end: int = 100) -> None:
    properties = cell._tc.get_or_add_tcPr()
    margins = properties.first_child_found_in("w:tcMar")
    if margins is None:
        margins = OxmlElement("w:tcMar")
        properties.append(margins)
    for side, value in (("top", top), ("start", start), ("bottom", bottom), ("end", end)):
        node = margins.find(qn(f"w:{side}"))
        if node is None:
            node = OxmlElement(f"w:{side}")
            margins.append(node)
        node.set(qn("w:w"), str(value))
        node.set(qn("w:type"), "dxa")


def set_repeat_table_header(row) -> None:
    properties = row._tr.get_or_add_trPr()
    repeat = OxmlElement("w:tblHeader")
    repeat.set(qn("w:val"), "true")
    properties.append(repeat)


def set_table_borders(table) -> None:
    properties = table._tbl.tblPr
    borders = properties.first_child_found_in("w:tblBorders")
    if borders is None:
        borders = OxmlElement("w:tblBorders")
        properties.append(borders)
    for edge in ("top", "left", "bottom", "right", "insideH", "insideV"):
        border = OxmlElement(f"w:{edge}")
        border.set(qn("w:val"), "single")
        border.set(qn("w:sz"), "4")
        border.set(qn("w:color"), GRID)
        borders.append(border)


def docx_table(document, headers: list[str], rows: list[list[str]], widths: list[float]) -> None:
    table = document.add_table(rows=1, cols=len(headers))
    table.autofit = False
    table.style = "Table Grid"
    set_table_borders(table)
    set_repeat_table_header(table.rows[0])
    for index, title in enumerate(headers):
        cell = table.rows[0].cells[index]
        cell.text = title
        cell.width = Inches(widths[index])
        cell.vertical_alignment = WD_CELL_VERTICAL_ALIGNMENT.CENTER
        set_cell_shading(cell, DOCX_HEADER)
        set_cell_margins(cell)
        for paragraph in cell.paragraphs:
            paragraph.alignment = WD_ALIGN_PARAGRAPH.CENTER
            for run in paragraph.runs:
                run.bold = True
                run.font.name = "Aptos"
                run.font.size = Pt(9)
                run.font.color.rgb = RGBColor(255, 255, 255)
    for row_number, values in enumerate(rows):
        cells = table.add_row().cells
        for index, value in enumerate(values):
            cells[index].text = value
            cells[index].width = Inches(widths[index])
            cells[index].vertical_alignment = WD_CELL_VERTICAL_ALIGNMENT.CENTER
            set_cell_margins(cells[index])
            if row_number % 2 == 1:
                set_cell_shading(cells[index], PALE_GRAY)
            for paragraph in cells[index].paragraphs:
                for run in paragraph.runs:
                    run.font.name = "Aptos"
                    run.font.size = Pt(8.5)


def new_word_document(title: str, term_name: str, version: int, published_at: datetime) -> Document:
    document = Document()
    section = document.sections[0]
    section.orientation = WD_ORIENT.LANDSCAPE
    section.page_width, section.page_height = section.page_height, section.page_width
    section.top_margin = Inches(0.55)
    section.bottom_margin = Inches(0.55)
    section.left_margin = Inches(0.55)
    section.right_margin = Inches(0.55)
    normal = document.styles["Normal"]
    normal.font.name = "Aptos"
    normal.font.size = Pt(9)
    normal.font.color.rgb = RGBColor(0, 0, 0)
    title_style = document.styles["Title"]
    title_style.font.name = "Aptos Display"
    title_style.font.size = Pt(22)
    title_style.font.bold = True
    title_style.font.color.rgb = RGBColor(0, 0, 0)
    heading = document.add_paragraph(style="Title")
    heading.add_run(title)
    detail = document.add_paragraph()
    detail.paragraph_format.space_after = Pt(10)
    detail.add_run(f"{term_name} · Yayımlanan sürüm {version} · {local_stamp(published_at)}")
    for run in detail.runs:
        run.font.name = "Aptos"
        run.font.size = Pt(9)
        run.font.color.rgb = RGBColor(70, 85, 77)
    document.core_properties.title = title
    document.core_properties.author = "Lise Planlama"
    return document


def duty_docx(term_name: str, version: int, published_at: datetime,
              schedule: DutySchedule) -> bytes:
    document = new_word_document("Nöbet çizelgesi", term_name, version, published_at)
    rows = duty_rows(schedule)
    docx_table(document,
               ["Tarih", "Gün", "Başlangıç", "Bitiş", "Görev türü", "Nöbet yeri", "Görevli"],
               rows, [1.05, 1.05, 0.8, 0.8, 1.35, 1.6, 2.1])
    output = BytesIO()
    document.save(output)
    return output.getvalue()


def timetable_docx(term_name: str, version: int, published_at: datetime,
                   schedule: TimetableSchedule, view: str,
                   target_id: int | None) -> bytes:
    data = timetable_data(schedule, view, target_id)
    _slots, placements, teachers, sections, _days, _periods, _by_slot, label, title = data
    document = new_word_document(f"{label} {title}", term_name, version, published_at)
    if view == "school":
        headers = ["Gün", "Ders saati", "Saat", "Şube", "Ders", "Öğretmen"]
        rows = []
        slot_map = {slot.id: slot for slot in schedule.slots}
        for item in sorted(placements, key=lambda item: (
            slot_map[item.slot_id].weekday, slot_map[item.slot_id].period_number,
            item.section_name, item.teacher_name,
        )):
            slot = slot_map[item.slot_id]
            rows.append([
                weekdays[slot.weekday - 1], str(slot.period_number),
                f"{local_time(slot.start_time)}–{local_time(slot.end_time)}",
                item.section_name, item.lesson_name, item.teacher_label,
            ])
        widths = [1.1, 0.9, 1.25, 1.0, 2.4, 1.9]
    elif view == "teacher":
        headers = ["Gün", "Ders saati", "Saat", "Ders", "Şube"]
        slot_map = {slot.id: slot for slot in schedule.slots}
        rows = []
        for item in sorted(placements, key=lambda item: (
            slot_map[item.slot_id].weekday, slot_map[item.slot_id].period_number,
        )):
            slot = slot_map[item.slot_id]
            rows.append([
                weekdays[slot.weekday - 1], str(slot.period_number),
                f"{local_time(slot.start_time)}–{local_time(slot.end_time)}",
                item.lesson_name, item.section_name,
            ])
        widths = [1.3, 1.0, 1.5, 3.0, 2.0]
    else:
        headers = ["Gün", "Ders saati", "Saat", "Ders", "Öğretmen"]
        slot_map = {slot.id: slot for slot in schedule.slots}
        rows = []
        for item in sorted(placements, key=lambda item: (
            slot_map[item.slot_id].weekday, slot_map[item.slot_id].period_number,
        )):
            slot = slot_map[item.slot_id]
            rows.append([
                weekdays[slot.weekday - 1], str(slot.period_number),
                f"{local_time(slot.start_time)}–{local_time(slot.end_time)}",
                item.lesson_name, item.teacher_label,
            ])
        widths = [1.3, 1.0, 1.5, 3.0, 2.0]
    docx_table(document, headers, rows, widths)
    output = BytesIO()
    document.save(output)
    return output.getvalue()


def downloadable(content: bytes, file_format: str, filename: str) -> Response:
    media_type = XLSX_TYPE if file_format == "xlsx" else DOCX_TYPE
    return Response(content=content, media_type=media_type, headers={
        "Content-Disposition": f'attachment; filename="{filename}"',
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
    })


@router.get("/{term_id}/exports/versions", response_model=ExportVersions)
def export_versions(term_id: int, db: Database, response: Response) -> ExportVersions:
    response.headers["Cache-Control"] = "no-store"
    term = get_term(db, term_id)
    duty_rows = db.scalars(
        select(DutyPublication).where(DutyPublication.term_id == term_id)
        .order_by(DutyPublication.version.desc())
    )
    timetable_rows = db.scalars(
        select(TimetablePublication).where(TimetablePublication.term_id == term_id)
        .order_by(TimetablePublication.version.desc())
    )
    return ExportVersions(
        term_id=term_id,
        term_name=term.name,
        duty=[ExportVersion.model_validate(row) for row in duty_rows],
        timetable=[ExportVersion.model_validate(row) for row in timetable_rows],
    )


@router.get("/{term_id}/exports/duty")
def export_duty(
    term_id: int,
    db: Database,
    version: int | None = Query(default=None, ge=1),
    file_format: Literal["xlsx", "docx"] = Query(default="xlsx", alias="format"),
) -> Response:
    published = get_duty_version(db, term_id, version)
    schedule = DutySchedule.model_validate(published.schedule)
    if file_format == "xlsx":
        content = duty_excel(published.term_name, published.version, published.published_at, schedule)
    else:
        content = duty_docx(published.term_name, published.version, published.published_at, schedule)
    return downloadable(content, file_format, f"nobet-term{term_id}-v{published.version}.{file_format}")


@router.get("/{term_id}/exports/timetable")
def export_timetable(
    term_id: int,
    db: Database,
    version: int | None = Query(default=None, ge=1),
    file_format: Literal["xlsx", "docx"] = Query(default="xlsx", alias="format"),
    view: Literal["school", "teacher", "section"] = Query(default="school"),
    target_id: int | None = Query(default=None, ge=1),
) -> Response:
    published = get_timetable_version(db, term_id, version)
    schedule = TimetableSchedule.model_validate(published.schedule)
    if view == "school" and target_id is not None:
        raise HTTPException(422, "Okul görünümünde hedef seçilmez.")
    if view != "school" and target_id is None:
        raise HTTPException(422, "Öğretmen veya şube görünümü için hedef seçin.")
    if file_format == "xlsx":
        content = timetable_excel(
            published.term_name, published.version, published.published_at,
            schedule, view, target_id,
        )
    else:
        content = timetable_docx(
            published.term_name, published.version, published.published_at,
            schedule, view, target_id,
        )
    suffix = "school" if view == "school" else f"{view}-{target_id}"
    return downloadable(content, file_format,
                        f"ders-programi-term{term_id}-v{published.version}-{suffix}.{file_format}")
