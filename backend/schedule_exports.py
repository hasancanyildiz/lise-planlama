import re
from datetime import date, datetime, time
from io import BytesIO
from typing import Literal
from urllib.parse import quote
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
from openpyxl.comments import Comment
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from accounts import Database, require_app_header, require_management
from duty_drafts import load_inputs
from duty_publications import latest_duty_publication
from duty_solver import DutySchedule, DutyWeek
from duty_weeks import DutyPlaceTotal, DutyRosterTotal, adjusted_roster_totals
from models import DutyPublication, LessonCoverage, Section, Teacher, TimetablePublication
from school_calendar import get_term, weekdays
from spreadsheet_layout import wrapped_row_height
from timetable_publications import latest_publication as latest_timetable_publication
from timetable_solver import TimetableSchedule


router = APIRouter(prefix="/api/terms", dependencies=[Depends(require_management)])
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


class TimetableExportVersion(ExportVersion):
    has_coverages: bool


class ExportVersions(BaseModel):
    term_id: int
    term_name: str
    duty: list[ExportVersion]
    timetable: list[TimetableExportVersion]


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


def duty_grid(week: DutyWeek) -> tuple[list[str], list[list[str]]]:
    headers = ["Nöbet Yeri"]
    deputies = ["Nöbetçi Müdür Yardımcısı"]
    places = {}
    cells = {}
    for day in week.days:
        timing = "İptal" if day.cancelled else f"{local_time(day.start_time)}–{local_time(day.end_time)}"
        headers.append(f"{weekdays[day.weekday - 1]}\n{local_date(day.date)}\n{timing}")
        deputies.append("—" if day.cancelled else day.deputy_principal or "—")
        for post in day.posts:
            places[post.place_id] = post.place_name
            if day.cancelled:
                continue
            lines = [teacher.full_name for teacher in post.teachers]
            if post.required_teachers is not None:
                lines.insert(0, f"{len(post.teachers)}/{post.required_teachers} öğretmen")
            cells[post.place_id, day.date] = "\n".join(lines) or "—"
    return headers, [deputies, *[
        [name, *(cells.get((place_id, day.date), "—") for day in week.days)]
        for place_id, name in places.items()
    ]]


def setup_excel_sheet(sheet, title: str, term_name: str, version: int, published_at: datetime,
                      headers: list[str], widths: list[int]) -> None:
    setup_excel_table(sheet, title, f"{term_name} · Yayımlanan sürüm {version} · {local_stamp(published_at)}",
                      headers, widths)


def setup_excel_table(sheet, title: str, subtitle: str, headers: list[str], widths: list[int]) -> None:
    sheet.sheet_view.showGridLines = False
    sheet.merge_cells(start_row=1, start_column=1, end_row=1, end_column=len(headers))
    sheet.cell(1, 1, title)
    sheet.cell(1, 1).data_type = "s"
    sheet.cell(1, 1).font = Font(name="Aptos Display", size=16, bold=True, color=GREEN)
    sheet.row_dimensions[1].height = 28
    sheet.merge_cells(start_row=2, start_column=1, end_row=2, end_column=len(headers))
    sheet.cell(2, 1, subtitle)
    sheet.cell(2, 1).data_type = "s"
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
            if isinstance(cell.value, str):
                cell.data_type = "s"
            cell.alignment = Alignment(vertical="center", wrap_text=True)
            if row_number % 2 == 0:
                cell.fill = PatternFill("solid", fgColor=PALE_GRAY)


def duty_excel(term_name: str, version: int, published_at: datetime,
               schedule: DutySchedule) -> bytes:
    workbook = Workbook()
    border_line = Side(style="thin", color=GRID)
    border = Border(left=border_line, right=border_line, top=border_line, bottom=border_line)
    for index, week in enumerate(schedule.weeks):
        sheet = workbook.active if index == 0 else workbook.create_sheet()
        date_label = local_date(week.starts_on)
        sheet.title = date_label
        headers, rows = duty_grid(week)
        widths = [25] + [24] * len(week.days)
        setup_excel_sheet(sheet, f"Nöbet çizelgesi · {date_label} haftası", term_name,
                          version, published_at, headers, widths)
        finish_excel_sheet(sheet, rows, len(headers))
        sheet.auto_filter.ref = None
        sheet.freeze_panes = "B5"
        sheet.row_dimensions[4].height = 48
        for row in sheet.iter_rows(min_row=4, max_col=len(headers)):
            if row[0].row > 4:
                sheet.row_dimensions[row[0].row].height = wrapped_row_height([cell.value for cell in row], widths)
            for cell in row:
                cell.border = border
                cell.alignment = Alignment(vertical="top", wrap_text=True)
                if cell.row == 4 or cell.column == 1:
                    cell.fill = PatternFill("solid", fgColor=PALE_GREEN)
                    cell.font = Font(name="Aptos", bold=True, color=GREEN)
        sheet.sheet_properties.pageSetUpPr.fitToPage = True
        sheet.page_setup.orientation = "landscape"
        sheet.page_setup.fitToWidth = 1
        sheet.page_setup.fitToHeight = 0
        sheet.print_title_rows = "1:4"
    if not schedule.weeks:
        sheet = workbook.active
        sheet.title = "Nöbet"
        setup_excel_sheet(sheet, "Nöbet çizelgesi", term_name, version, published_at, ["Durum"], [45])
        finish_excel_sheet(sheet, [["Bu sürümde yayımlanmış nöbet haftası yok."]], 1)
    output = BytesIO()
    workbook.save(output)
    return output.getvalue()


TURKISH_LETTER_ORDER = {letter: i for i, letter in enumerate(" abcçdefgğhıijklmnoöprsştuüvyz")}


def turkish_name_order(name: str) -> tuple[int, ...]:
    return tuple(TURKISH_LETTER_ORDER.get(letter, len(TURKISH_LETTER_ORDER) + ord(letter))
                 for letter in name.replace("I", "ı").replace("İ", "i").lower())


def timetable_grids(schedule: TimetableSchedule, view: str, target_id: int | None = None):
    slots = {slot.id: slot for slot in schedule.slots}
    days = sorted({slot.weekday for slot in slots.values()})
    periods = sorted({slot.period_number for slot in slots.values()})
    headers = ["Ders Saati"] + [weekdays[day - 1] for day in days]
    day_columns = {day: column for column, day in enumerate(days, start=1)}
    period_rows = {period: row for row, period in enumerate(periods)}
    names: dict[int, str] = {}
    grids: dict[int, list[list[str]]] = {}
    for item in schedule.placements:
        slot = slots[item.slot_id]
        if view in {"teacher", "teachers"}:
            entries = item.teacher_entries
            detail = item.section_name
        else:
            entries = {item.section_id: item.section_name}
            detail = "\n".join(item.teacher_entries.values()) or item.teacher_label
        value = f"{local_time(slot.start_time)}–{local_time(slot.end_time)}\n{item.lesson_name}\n{detail}"
        for group_id, name in entries.items():
            if target_id is not None and group_id != target_id:
                continue
            if group_id not in grids:
                names[group_id] = name
                grids[group_id] = [[str(period)] + [""] * len(days) for period in periods]
            grids[group_id][period_rows[slot.period_number]][day_columns[slot.weekday]] = value
    if target_id is not None and target_id not in grids:
        target = "öğretmenin" if view == "teacher" else "şubenin"
        raise HTTPException(404, f"Bu sürümde seçilen {target} programı bulunamadı.")
    ordered_ids = (sorted(grids, key=lambda id_: turkish_name_order(names[id_]))
                   if view == "teachers" else sorted(grids, key=names.__getitem__))
    return headers, [(names[group_id], grids[group_id]) for group_id in ordered_ids]


def timetable_grade_groups(groups: list[tuple[str, list[list[str]]]]):
    by_grade: dict[int | None, list[tuple[str, list[list[str]]]]] = {}
    for name, rows in groups:
        match = re.match(r"\s*(9|10|11|12)(?!\d)", name)
        grade = int(match[1]) if match else None
        by_grade.setdefault(grade, []).append((name, rows))
    return [
        (f"{grade}. Sınıflar" if grade is not None else "Diğer Şubeler", by_grade[grade])
        for grade in sorted(by_grade, key=lambda grade: grade if grade is not None else float("inf"))
    ]


def timetable_excel(term_name: str, version: int, published_at: datetime,
                    schedule: TimetableSchedule, view: str, target_id: int | None) -> bytes:
    workbook = Workbook()
    combined = view in {"school", "teachers", "sections"}
    if combined:
        sheets = []
        if view in {"school", "sections"}:
            section_headers, sections = timetable_grids(schedule, "section")
            grade_groups = timetable_grade_groups(sections) or [("Şube programı", [])]
            sheets.extend((label, "Şube", section_headers, groups) for label, groups in grade_groups)
        if view in {"school", "teachers"}:
            teacher_headers, teachers = timetable_grids(schedule, "teachers" if view == "teachers" else "teacher")
            sheets.append(("Öğretmen programı", "Öğretmen", teacher_headers, teachers))
    else:
        headers, groups = timetable_grids(schedule, view, target_id)
        label = "Öğretmen programı" if view == "teacher" else "Şube programı"
        sheets = [(label, "", headers, groups)]
    border = Border(bottom=Side(style="thin", color=GRID), right=Side(style="thin", color=GRID))
    group_border = Border(top=Side(style="medium", color=GREEN), bottom=border.bottom, right=border.right)
    for index, (sheet_name, group_header, headers, groups) in enumerate(sheets):
        sheet = workbook.active if index == 0 else workbook.create_sheet()
        sheet.title = sheet_name
        widths = [13] + [29] * (len(headers) - 1)
        if combined:
            headers = [group_header, *headers]
            widths.insert(0, 26 if group_header == "Öğretmen" else 12)
            rows = [[name, *row] for name, grid in groups for row in grid]
            title = f"{sheet_name} · Ders Programı"
        else:
            name, rows = groups[0]
            title = f"{sheet.title} · {name}"
        setup_excel_sheet(sheet, title, term_name, version, published_at, headers, widths)
        finish_excel_sheet(sheet, rows, len(headers))
        sheet.freeze_panes = "C5" if combined else "B5"
        previous_group = None
        for row in sheet.iter_rows(min_row=5, max_row=4 + len(rows), max_col=len(headers)):
            starts_group = combined and row[0].value != previous_group
            previous_group = row[0].value
            sheet.row_dimensions[row[0].row].height = wrapped_row_height([cell.value for cell in row], widths)
            for cell in row:
                cell.border = group_border if starts_group else border
                cell.font = Font(name="Aptos", size=10, color="24382F")
                cell.alignment = Alignment(vertical="top", wrap_text=True)
        sheet.sheet_properties.pageSetUpPr.fitToPage = True
        sheet.page_setup.orientation = "landscape"
        sheet.page_setup.fitToWidth = 1
        sheet.page_setup.fitToHeight = 0
        sheet.print_title_rows = "1:4"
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


def docx_table(document, headers: list[str], rows: list[list[str]], widths: list[float], *,
               header_fill: str = DOCX_HEADER, header_text: str = "FFFFFF",
               body_font_size: float = 8.5) -> None:
    table = document.add_table(rows=1, cols=len(headers))
    table.autofit = False
    table.style = "Table Grid"
    for column, width in zip(table.columns, widths, strict=True):
        column.width = Inches(width)
    set_table_borders(table)
    set_repeat_table_header(table.rows[0])
    for index, title in enumerate(headers):
        cell = table.rows[0].cells[index]
        cell.text = title
        cell.width = Inches(widths[index])
        cell.vertical_alignment = WD_CELL_VERTICAL_ALIGNMENT.CENTER
        set_cell_shading(cell, header_fill)
        set_cell_margins(cell)
        for paragraph in cell.paragraphs:
            paragraph.alignment = WD_ALIGN_PARAGRAPH.CENTER
            for run in paragraph.runs:
                run.bold = True
                run.font.name = "Aptos"
                run.font.size = Pt(9)
                run.font.color.rgb = RGBColor.from_string(header_text)
    for row_number, values in enumerate(rows):
        row = table.add_row()
        row._tr.get_or_add_trPr().append(OxmlElement("w:cantSplit"))
        cells = row.cells
        for index, value in enumerate(values):
            cells[index].text = value
            cells[index].width = Inches(widths[index])
            cells[index].vertical_alignment = WD_CELL_VERTICAL_ALIGNMENT.CENTER
            set_cell_margins(cells[index])
            if row_number % 2 == 1:
                set_cell_shading(cells[index], PALE_GRAY)
            for paragraph in cells[index].paragraphs:
                paragraph.paragraph_format.space_after = Pt(0)
                for run in paragraph.runs:
                    run.font.name = "Aptos"
                    run.font.size = Pt(body_font_size)


def new_word_document(title: str, term_name: str, version: int, published_at: datetime) -> Document:
    return new_word_report(title, f"{term_name} · Yayımlanan sürüm {version} · {local_stamp(published_at)}")


def new_word_report(title: str, subtitle: str) -> Document:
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
    detail.add_run(subtitle)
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
    section = document.sections[0]
    available = (section.page_width - section.left_margin - section.right_margin) / Inches(1)
    for index, week in enumerate(schedule.weeks):
        if index:
            document.add_page_break()
        document.add_heading(f"{local_date(week.starts_on)} Haftası", level=2)
        headers, rows = duty_grid(week)
        place_width = 2.05
        day_width = (available - place_width) / max(1, len(week.days))
        docx_table(document, headers, rows, [place_width] + [day_width] * len(week.days),
                   header_fill=PALE_GREEN, header_text=GREEN)
    if not schedule.weeks:
        document.add_paragraph("Bu sürümde yayımlanmış nöbet haftası yok.")
    output = BytesIO()
    document.save(output)
    return output.getvalue()


def timetable_docx(term_name: str, version: int, published_at: datetime,
                   schedule: TimetableSchedule, view: str,
                   target_id: int | None) -> bytes:
    grouped_sections = view in {"school", "sections"}
    headers, groups = timetable_grids(schedule, "section" if grouped_sections else view, target_id)
    if grouped_sections:
        title = "Okul Ders Programı" if view == "school" else "Tüm Şubelerin Ders Programı"
    elif view == "teachers":
        title = "Tüm Öğretmenlerin Ders Programı"
    else:
        label = "Öğretmen Programı" if view == "teacher" else "Şube Programı"
        title = f"{label} · {groups[0][0]}"
    document = new_word_document(title, term_name, version, published_at)
    section = document.sections[0]
    available = (section.page_width - section.left_margin - section.right_margin) / Inches(1)
    period_width = 0.85
    day_count = len(headers) - 1
    widths = [period_width] + [(available - period_width) / max(1, day_count)] * day_count
    grade_groups = timetable_grade_groups(groups) if grouped_sections else [("", groups)]
    for grade_index, (grade_label, grade_grids) in enumerate(grade_groups):
        if grade_label:
            heading = document.add_heading(grade_label, level=1)
            heading.paragraph_format.page_break_before = grade_index > 0
        for section_index, (name, rows) in enumerate(grade_grids):
            if grade_label or view == "teachers":
                heading = document.add_heading(name, level=2 if grade_label else 1)
                heading.paragraph_format.page_break_before = section_index > 0
            docx_table(document, headers, rows, widths,
                       header_fill=PALE_GREEN, header_text=GREEN, body_font_size=9.5)
    if not groups:
        document.add_paragraph("Bu sürümde ders yerleşimi yok.")
    output = BytesIO()
    document.save(output)
    return output.getvalue()


def downloadable(content: bytes, file_format: str, filename: str) -> Response:
    media_type = XLSX_TYPE if file_format == "xlsx" else DOCX_TYPE
    disposition = (f'attachment; filename="{filename}"' if filename.isascii()
                   else f"attachment; filename*=UTF-8''{quote(filename, safe='')}")
    return Response(content=content, media_type=media_type, headers={
        "Content-Disposition": disposition,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
    })


class DutyTotalsExport(BaseModel):
    teacher_ids: list[int] = Field(min_length=1)


def duty_total_identity(item: DutyRosterTotal) -> list[str]:
    if item.is_deputy_principal:
        return [item.teacher.full_name, "Müdür Yardımcısı", "—"]
    if item.duty_exempt:
        return [item.teacher.full_name, "Muaf", "—"]
    days = ", ".join(weekdays[day - 1] for day in item.allowed_weekdays)
    return [item.teacher.full_name, "Dahil", days or "Tüm Nöbet Günleri"]


def duty_totals_headers(places: list[DutyPlaceTotal]) -> list[str]:
    return ["Öğretmen", "Nöbet Durumu", "Nöbet Günleri", *(place.place_name for place in places),
            "Yayımlanan", "Genel Düzeltme", "Toplam"]


def duty_totals_excel(subtitle: str, places: list[DutyPlaceTotal], totals: list[DutyRosterTotal]) -> bytes:
    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "Nöbet Sayıları"
    headers = duty_totals_headers(places)
    widths = [28, 21, 27, *([16] * len(places)), 14, 17, 11]
    setup_excel_table(sheet, "Öğretmen Nöbet Sayıları", subtitle, headers, widths)
    rows: list[list[object]] = []
    for item in totals:
        rows.append([*duty_total_identity(item), *(place.assignments for place in item.places),
                     item.published_assignments, item.adjustment, item.assignments])
    finish_excel_sheet(sheet, rows, len(headers))
    for number, (row, item) in enumerate(zip(rows, totals, strict=True), start=5):
        sheet.row_dimensions[number].height = wrapped_row_height(row, widths)
        for column, place in enumerate(item.places, start=4):
            if place.adjustment:
                sheet.cell(number, column).comment = Comment(
                    f"Yayımlanan {place.published_assignments} · Düzeltme {place.adjustment:+d}", "Lise Planlama",
                )
    sheet.print_title_rows = "1:4"
    sheet.page_setup.orientation = "landscape"
    output = BytesIO()
    workbook.save(output)
    return output.getvalue()


def duty_totals_docx(subtitle: str, places: list[DutyPlaceTotal], totals: list[DutyRosterTotal]) -> bytes:
    document = new_word_report("Öğretmen Nöbet Sayıları", subtitle)
    # Keep duty-place columns legible even when a school has many posts.
    for start in range(0, max(len(places), 1), 5):
        if start:
            document.add_page_break()
        group = places[start:start + 5]
        rows = []
        for item in totals:
            counts = [
                f"{place.assignments}\n{place.published_assignments} yayında" if place.adjustment else str(place.assignments)
                for place in item.places[start:start + 5]
            ]
            rows.append([*duty_total_identity(item), *counts, str(item.published_assignments),
                         f"{item.adjustment:+d}" if item.adjustment else "—", str(item.assignments)])
        widths = [1.86, 1.07, 1.35, *([0.7] * len(group)), 0.7, 0.84, 0.57]
        docx_table(document, duty_totals_headers(group), rows, widths, header_fill=GREEN)
    output = BytesIO()
    document.save(output)
    return output.getvalue()


@router.post("/{term_id}/exports/duty-totals", dependencies=[Depends(require_app_header)])
def export_duty_totals(
    term_id: int, data: DutyTotalsExport, db: Database, format: Literal["xlsx", "docx"],
) -> Response:
    term = get_term(db, term_id)
    publication = latest_duty_publication(db, term_id)
    weeks = DutySchedule.model_validate(publication.schedule).weeks if publication else []
    totals = adjusted_roster_totals(db, term_id, weeks, load_inputs(db, term_id))
    by_teacher = {item.teacher.id: item for item in totals}
    selected = [by_teacher[teacher_id] for teacher_id in dict.fromkeys(data.teacher_ids) if teacher_id in by_teacher]
    if not selected:
        raise HTTPException(404, "İndirilecek öğretmen kaydı bulunamadı. Nöbet Sayıları ekranını yenileyin.")
    subtitle = f"{term.name} · {len(weeks)} yayımlanmış hafta"
    builder = duty_totals_excel if format == "xlsx" else duty_totals_docx
    return downloadable(builder(subtitle, selected[0].places, selected), format,
                        f"ogretmen-nobet-sayilari-{term.id}.{format}")


@router.get("/{term_id}/exports/versions", response_model=ExportVersions)
def export_versions(term_id: int, db: Database, response: Response) -> ExportVersions:
    response.headers["Cache-Control"] = "no-store"
    term = get_term(db, term_id)
    duty_rows = db.scalars(
        select(DutyPublication).where(DutyPublication.term_id == term_id)
        .order_by(DutyPublication.version.desc())
    )
    has_coverages = select(LessonCoverage.id).where(
        LessonCoverage.term_id == TimetablePublication.term_id, LessonCoverage.timetable_version == TimetablePublication.version,
    ).exists()
    timetable_rows = db.execute(
        select(TimetablePublication, has_coverages).where(TimetablePublication.term_id == term_id)
        .order_by(TimetablePublication.version.desc())
    )
    return ExportVersions(
        term_id=term_id,
        term_name=term.name,
        duty=[ExportVersion.model_validate(row) for row in duty_rows],
        timetable=[TimetableExportVersion(version=row.version, draft_revision=row.draft_revision,
                                          published_at=row.published_at, has_coverages=linked)
                   for row, linked in timetable_rows],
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
    view: Literal["school", "teacher", "section", "teachers", "sections"] = Query(default="school"),
    target_id: int | None = Query(default=None, ge=1),
) -> Response:
    published = get_timetable_version(db, term_id, version)
    schedule = TimetableSchedule.model_validate(published.schedule)
    single = view in {"teacher", "section"}
    if not single and target_id is not None:
        raise HTTPException(422, "Toplu program görünümünde hedef seçilmez.")
    if single and target_id is None:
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
    suffix = f"{view}-{target_id}" if single else view
    return downloadable(content, file_format,
                        f"ders-programi-term{term_id}-v{published.version}-{suffix}.{file_format}")
