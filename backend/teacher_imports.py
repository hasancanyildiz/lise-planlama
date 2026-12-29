from collections import Counter
from hashlib import sha256
from io import BytesIO

from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, Response, UploadFile
from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill
from pydantic import BaseModel, ValidationError
from sqlalchemy import select

from accounts import (
    AdminPasswordConfirmation, AdminUser, Database, ManagementUser, NewTeacher, TeacherCredentials, add_teacher_profile,
    confirm_admin_password, generated_teacher_credentials, require_management, require_app_header, teacher_profiles,
)
from auth_guardrails import audit_auth_action
from file_imports import read_upload
from models import DEFAULT_TEACHER_WEEKLY_LIMIT, User
from timetable_imports import safe_workbook


router = APIRouter(prefix="/api/teachers", dependencies=[Depends(require_management)])
write_access = [Depends(require_app_header)]
HEADERS = ("Ad soyad", "Branş", "Kullanıcı adı", "Haftalık hedef ders saati", "Telefon")
EXAMPLE_SHEET = "Örnek Öğretmenler"
MAX_TEACHERS = 100


class TeacherImportRow(BaseModel):
    number: int
    values: list[str]
    errors: list[str]


class TeacherImportPreview(BaseModel):
    file_sha256: str
    can_confirm: bool
    rows: list[TeacherImportRow]


def parse_teacher_list(contents: bytes, db: Database) -> tuple[TeacherImportPreview, list[NewTeacher]]:
    workbook = safe_workbook(contents)
    entries: list[tuple[TeacherImportRow, NewTeacher | None]] = []
    try:
        sheet_names = set(workbook.sheetnames)
        if "Öğretmenler" not in sheet_names or sheet_names - {"Öğretmenler", EXAMPLE_SHEET}:
            raise HTTPException(422, "Excel şablonundaki Öğretmenler sayfasını kullanın.")
        sheet = workbook["Öğretmenler"]
        if (sheet.max_row or 0) > MAX_TEACHERS + 1 or (sheet.max_column or 0) > len(HEADERS):
            raise HTTPException(422, f"Şablon sütunlarını koruyun ve bir dosyada en fazla {MAX_TEACHERS} öğretmen girin.")
        header = next(sheet.iter_rows(min_row=1, max_row=1, max_col=len(HEADERS), values_only=True), ())
        if tuple(header) != HEADERS:
            raise HTTPException(422, "Başlıklar indirilen Excel şablonundaki ad ve sırayla aynı olmalı.")
        for number, cells in enumerate(sheet.iter_rows(min_row=2, max_row=MAX_TEACHERS + 2, max_col=len(HEADERS)), 2):
            values = [cell.value for cell in cells]
            if all(item is None or not str(item).strip() for item in values):
                continue
            if number > MAX_TEACHERS + 1:
                raise HTTPException(422, f"En fazla {MAX_TEACHERS} öğretmen aktarılabilir.")
            row = TeacherImportRow(number=number, values=["" if item is None else str(item) for item in values], errors=[])
            data = None
            if any(cell.data_type == "f" for cell in cells):
                row.errors.append("Formüller yerine doğrudan değer girin.")
            elif values[4] is not None and not isinstance(values[4], str):
                row.errors.append("Telefonu baştaki sıfır korunacak şekilde metin olarak girin.")
            else:
                try:
                    if values[3] is None or isinstance(values[3], bool):
                        raise ValueError("Haftalık hedef ders saati zorunludur ve tam sayı olmalıdır.")
                    data = NewTeacher(
                        full_name=values[0], branch=values[1], username=values[2],
                        target_weekly_lessons=values[3], phone=values[4],
                    )
                except ValidationError as error:
                    labels = dict(zip(("full_name", "branch", "username", "target_weekly_lessons", "phone"), HEADERS))
                    row.errors.extend(f"{labels.get(item['loc'][0], 'Satır')}: Geçersiz veya eksik değer."
                                      for item in error.errors())
                except ValueError as error:
                    row.errors.append(str(error))
            entries.append((row, data))
    finally:
        workbook.close()
    if not entries:
        raise HTTPException(422, "Dosyada öğretmen satırı bulunamadı.")

    counts = Counter(data.username for _, data in entries if data is not None)
    occupied = set(db.scalars(select(User.username).where(User.username.in_(counts)))) if counts else set()
    for row, data in entries:
        if data is None:
            continue
        if data.target_weekly_lessons is not None and data.target_weekly_lessons > DEFAULT_TEACHER_WEEKLY_LIMIT:
            row.errors.append(f"Haftalık hedef, yeni öğretmenler için {DEFAULT_TEACHER_WEEKLY_LIMIT} saati aşamaz.")
        if counts[data.username] > 1:
            row.errors.append("Bu kullanıcı adı dosyada tekrarlanıyor.")
        if data.username in occupied:
            row.errors.append("Bu kullanıcı adı zaten kullanılıyor.")

    rows = [row for row, _ in entries]
    valid = [data for row, data in entries if data is not None and not row.errors]
    return TeacherImportPreview(
        file_sha256=sha256(contents).hexdigest(), can_confirm=bool(valid), rows=rows,
    ), valid


def write_roster_header(sheet, headers=HEADERS, widths=(27, 22, 24, 30, 22)) -> None:
    sheet.append(headers)
    sheet.freeze_panes = "A2"
    for cell, width in zip(sheet[1], widths, strict=True):
        cell.font = Font(bold=True, color="FFFFFF")
        cell.fill = PatternFill("solid", fgColor="245646")
        sheet.column_dimensions[cell.column_letter].width = width


def roster_workbook_response(workbook: Workbook, filename: str) -> Response:
    output = BytesIO()
    workbook.save(output)
    return Response(output.getvalue(), media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    headers={"Content-Disposition": f'attachment; filename="{filename}"', "Cache-Control": "no-store"})


@router.get("/export")
def export_teacher_list(db: Database) -> Response:
    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "Öğretmenler"
    write_roster_header(sheet)
    for teacher in teacher_profiles(db):
        sheet.append([teacher.full_name, teacher.branch, teacher.username, teacher.target_weekly_lessons, teacher.phone])
        # Preserve text literally, including leading zeros and values beginning with "=".
        for column in (1, 2, 3, 5):
            cell = sheet.cell(sheet.max_row, column)
            if cell.value is not None:
                cell.data_type = "s"
                cell.number_format = "@"
    return roster_workbook_response(workbook, "kayitli-ogretmen-listesi.xlsx")


@router.post("/generated-passwords/export", dependencies=write_access)
def export_generated_teacher_passwords(
    data: AdminPasswordConfirmation, request: Request, admin: AdminUser, db: Database,
) -> Response:
    confirm_admin_password(db, request, admin, data.admin_password)
    credentials = generated_teacher_credentials(db)
    if not credentials:
        raise HTTPException(404, "İndirilebilen otomatik parola yok. Önce bir öğretmen için otomatik parola oluşturun.")
    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "Öğretmen Parolaları"
    write_roster_header(sheet, ("Ad soyad", "Kullanıcı adı", "Parola"), (34, 30, 36))
    for teacher in credentials:
        sheet.append((teacher.full_name, teacher.username, teacher.temporary_password))
        for cell in sheet[sheet.max_row]:
            cell.data_type = "s"
            cell.number_format = "@"
    response = roster_workbook_response(workbook, "ogretmen-parolalari.xlsx")
    workbook.close()
    audit_auth_action(db, admin.id, "teacher_passwords_exported", len(credentials))
    db.commit()
    return response


@router.get("/import-template")
def teacher_template() -> Response:
    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "Öğretmenler"
    example = workbook.create_sheet(EXAMPLE_SHEET)
    for page in (sheet, example):
        write_roster_header(page)
    example.append(["Ayşe Yılmaz", "Matematik", "ayse.yilmaz", 20, "05000000000"])
    example.append(["Ali Demir", "Fizik", "ali.demir", 18, None])
    example["E2"].number_format = "@"
    example.merge_cells("A5:E5")
    example["A5"] = "Kendi listenizi Öğretmenler sayfasında 2. satırdan itibaren doldurun."
    example.merge_cells("A6:E6")
    example["A6"] = "İlk dört sütun zorunludur. Hedef ders saatini tam sayı olarak yazın. Telefon isteğe bağlıdır."
    example.merge_cells("A7:E7")
    example["A7"] = "Her öğretmen için ayrı kullanıcı adı yazın. Parolayı uygulama oluşturur."
    workbook.active = example
    for number in range(2, MAX_TEACHERS + 2):
        sheet.cell(number, 5).number_format = "@"
    return roster_workbook_response(workbook, "ogretmen-listesi.xlsx")


@router.post("/import-preview", dependencies=write_access)
def preview_teachers(db: Database, response: Response, file: UploadFile = File(...)) -> TeacherImportPreview:
    response.headers["Cache-Control"] = "no-store"
    _, contents = read_upload(file)
    preview, _ = parse_teacher_list(contents, db)
    return preview


@router.post("/import-confirm", dependencies=write_access)
def import_teachers(
    actor: ManagementUser, db: Database, response: Response, file: UploadFile = File(...), file_sha256: str = Form(...),
    valid_rows: str | None = Form(None),
) -> list[TeacherCredentials]:
    response.headers["Cache-Control"] = "no-store"
    _, contents = read_upload(file)
    preview, teachers = parse_teacher_list(contents, db)
    ready_rows = ",".join(str(row.number) for row in preview.rows if not row.errors)
    if (file_sha256 != preview.file_sha256 or not preview.can_confirm
            or (valid_rows if valid_rows is not None else ",".join(str(row.number) for row in preview.rows)) != ready_rows):
        raise HTTPException(409, "Dosya veya hesaplar değişti. Dosyayı yeniden önizleyin.")
    credentials = [add_teacher_profile(teacher, db, reveal_password=actor.role == "staff") for teacher in teachers]
    audit_auth_action(db, actor.id, "teacher_accounts_imported", len(credentials))
    db.commit()
    return credentials
