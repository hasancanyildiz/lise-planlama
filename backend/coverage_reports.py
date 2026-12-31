import re
from collections import Counter
from datetime import UTC, date, datetime
from io import BytesIO
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Response
from openpyxl import Workbook
from pydantic import BaseModel, Field, field_serializer
from sqlalchemy import func, select

from accounts import Database, require_app_header, require_management
from lesson_coverages import coverages_on_date
from models import DailyCoverageReport, LessonCoverage, Teacher
from schedule_exports import (
    docx_table, downloadable, finish_excel_sheet, local_date, local_stamp, local_time,
    new_word_report, setup_excel_table,
)
from school_calendar import get_term
from spreadsheet_layout import wrapped_row_height


router = APIRouter(prefix="/api/terms/{term_id}/coverage-reports", dependencies=[Depends(require_management)])
HEADERS = ["Ders Saati", "Saat Aralığı", "Şube", "Ders", "İzinli Öğretmen", "Görevlendirilen Öğretmen", "Durum"]
FILE_NAME_CHARACTERS = re.compile(r'[<>:"/\\|?*\x00-\x1f\x7f]+')
WINDOWS_DEVICE_NAMES = re.compile(r"(?i)(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)")


class ReportCreate(BaseModel):
    name: str = Field(default="", max_length=100)


class ReportSummary(BaseModel):
    lesson_date: date
    name: str
    saved_at: datetime
    lesson_count: int

    @field_serializer("saved_at", when_used="json")
    def saved_at_utc(self, value: datetime) -> datetime:
        return value.astimezone(UTC)


class ReportDay(BaseModel):
    report: ReportSummary | None
    has_lessons: bool
    needs_update: bool


def report_filename(name: str, lesson_date: date, file_format: str) -> str:
    stem = FILE_NAME_CHARACTERS.sub("-", name).strip(" .")
    stem = re.sub(r"\.(xlsx|docx)$", "", stem, flags=re.IGNORECASE).rstrip(" .")
    if WINDOWS_DEVICE_NAMES.match(stem):
        stem = "_" + stem
    return f"{stem or lesson_date.isoformat()}.{file_format}"


@router.get("")
def list_reports(term_id: int, db: Database, response: Response) -> list[ReportSummary]:
    response.headers["Cache-Control"] = "no-store"
    get_term(db, term_id)
    report = DailyCoverageReport
    rows = db.execute(select(report.lesson_date, report.name, report.saved_at, func.jsonb_array_length(report.rows))
                      .where(report.term_id == term_id).order_by(report.lesson_date.desc()))
    return [ReportSummary(lesson_date=day, name=name, saved_at=saved_at, lesson_count=count)
            for day, name, saved_at, count in rows]


def saved_rows(report: DailyCoverageReport) -> list[list[str]]:
    # Reports saved before 0.25 have seven columns. Never reconstruct history from live records.
    return [[*row, "Belirtilmemiş", ""] if len(row) == 7 else row for row in report.rows]


def report_data(term_id: int, lesson_date: date, db: Database) -> tuple[list[list[str]], dict[str, int]]:
    query = (coverages_on_date(term_id, lesson_date)
             .add_columns(Teacher.full_name)
             .outerjoin(Teacher, Teacher.id == LessonCoverage.assigned_teacher_id)
             .where(LessonCoverage.status.in_(("pending", "assigned")))
             .order_by(LessonCoverage.start_time, LessonCoverage.section_name, LessonCoverage.id))
    rows = []
    counts: Counter[str] = Counter()
    for record, teacher_name in db.execute(query):
        rows.append([
            f"{record.period_number}. ders",
            f"{local_time(record.start_time)}–{local_time(record.end_time)}",
            record.section_name, record.lesson_name, record.original_teacher_name,
            teacher_name or "—", "Atandı" if record.status == "assigned" else "Atama bekliyor",
            record.absence_reason or "Belirtilmemiş", record.absence_note or "",
        ])
        if record.status == "assigned" and record.assigned_teacher_id is not None:
            counts[str(record.assigned_teacher_id)] += 1
    return rows, dict(counts)


@router.get("/{lesson_date}")
def report_day(term_id: int, lesson_date: date, db: Database, response: Response) -> ReportDay:
    response.headers["Cache-Control"] = "no-store"
    get_term(db, term_id)
    saved = db.get(DailyCoverageReport, (term_id, lesson_date))
    rows, counts = report_data(term_id, lesson_date, db)
    summary = (ReportSummary(lesson_date=lesson_date, name=saved.name, saved_at=saved.saved_at,
                             lesson_count=len(saved.rows)) if saved is not None else None)
    return ReportDay(report=summary, has_lessons=bool(rows),
                     needs_update=saved is not None and (saved_rows(saved) != rows or saved.assigned_teacher_counts != counts))


@router.put("/{lesson_date}", dependencies=[Depends(require_app_header)])
def save_report(term_id: int, lesson_date: date, data: ReportCreate, db: Database) -> ReportSummary:
    term = get_term(db, term_id, lock=True)
    if not term.start_date <= lesson_date <= term.end_date:
        raise HTTPException(422, "Rapor tarihi seçili dönemin tarihleri arasında olmalı.")
    rows, counts = report_data(term_id, lesson_date, db)
    if not rows and db.get(DailyCoverageReport, (term_id, lesson_date)) is None:
        raise HTTPException(422, "Bu tarihte rapora alınacak boş ders kaydı yok.")

    name = data.name.strip()
    if any(ord(character) < 32 for character in name):
        raise HTTPException(422, "Dosya adı tek satır olmalı.")
    saved_at = datetime.now(UTC)
    name = name or lesson_date.isoformat()
    db.merge(DailyCoverageReport(term_id=term_id, lesson_date=lesson_date, name=name, saved_at=saved_at,
                                 rows=rows, assigned_teacher_counts=counts))
    db.commit()
    return ReportSummary(lesson_date=lesson_date, name=name, saved_at=saved_at, lesson_count=len(rows))


@router.delete("/{lesson_date}", status_code=204, dependencies=[Depends(require_app_header)])
def delete_report(term_id: int, lesson_date: date, saved_at: datetime, db: Database) -> Response:
    get_term(db, term_id, lock=True)
    report = db.get(DailyCoverageReport, (term_id, lesson_date))
    if report is None:
        raise HTTPException(404, "Bu tarihte kayıtlı boş ders raporu yok.")
    if report.saved_at != saved_at:
        raise HTTPException(409, "Rapor değişmiş. Güncel kaydı kontrol edip tekrar deneyin.")
    db.delete(report)
    db.commit()
    return Response(status_code=204)


@router.get("/{lesson_date}/download")
def download_report(
    term_id: int, lesson_date: date, format: Literal["xlsx", "docx"], db: Database, include_notes: bool = False,
) -> Response:
    term = get_term(db, term_id)
    report = db.get(DailyCoverageReport, (term_id, lesson_date))
    if report is None:
        raise HTTPException(404, "Bu tarihte kayıtlı boş ders raporu yok.")

    title = f"Boş Dersler · {report.name}"
    subtitle = f"{term.name} · Ders tarihi {local_date(lesson_date)} · Kayıt {local_stamp(report.saved_at)}"
    headers = [*HEADERS, "Boş Ders Nedeni"]
    if include_notes:
        headers.append("Açıklama")
    rows = [row[:len(headers)] for row in saved_rows(report)]
    if include_notes:
        for row in rows:
            # Remove characters forbidden in Office XML from free-form notes.
            row[-1] = re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]", "", row[-1])
    output = BytesIO()
    if format == "xlsx":
        workbook = Workbook()
        sheet = workbook.active
        sheet.title = "Boş Dersler"
        widths = [13, 18, 11, 36, 27, 31, 22, 23] + ([55] if include_notes else [])
        setup_excel_table(sheet, title, subtitle, headers, widths)
        finish_excel_sheet(sheet, rows, len(headers))
        for index, row in enumerate(rows, start=5):
            sheet.row_dimensions[index].height = wrapped_row_height(row, widths)
        workbook.save(output)
    else:
        document = new_word_report(title, subtitle)
        widths = ([0.64, 0.86, 0.55, 1.1, 1.23, 1.37, 0.81, 0.96, 1.96] if include_notes else
                  [0.72, 0.95, 0.58, 1.58, 1.58, 1.72, 1.05, 1.3])
        docx_table(document, headers, rows, widths)
        document.save(output)
    return downloadable(output.getvalue(), format, report_filename(report.name, lesson_date, format))
