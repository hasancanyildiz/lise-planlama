from io import BytesIO

from fastapi import APIRouter, Depends, Response
from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill

from accounts import require_management


router = APIRouter(prefix="/api/files", dependencies=[Depends(require_management)])
CONTENT_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
FILENAME = "bos-sube-ve-ders-sablonu.xlsx"


def make_import_template() -> bytes:
    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "Şube ve Dersler"
    sheet.sheet_view.showGridLines = False
    sheet.freeze_panes = "B6"
    for column, width in zip("ABCDE", (17, 35, 14, 18, 32)):
        sheet.column_dimensions[column].width = width

    sheet["A1"] = "Sınıf Kodu"
    sheet["A1"].font = Font(bold=True)
    sheet["B1"].fill = PatternFill("solid", fgColor="E2F0E9")
    sheet["B1"].number_format = "@"
    sheet.merge_cells("A2:E2")
    sheet["A2"] = "B1’e şube kodunu yazın. HDS, dersin haftalık saat sayısıdır. Öğretmen adı isteğe bağlıdır."
    sheet.merge_cells("A3:E3")
    sheet["A3"] = "Örnek: B1’e 9-A, ders satırına Matematik ve HDS sütununa 4 yazın."
    sheet.row_dimensions[2].height = 22
    sheet.row_dimensions[3].height = 22
    sheet.append([])
    sheet.append(["Sıra", "Ders", "HDS", "Derslik", "Öğretmen Adı"])
    for cell in sheet[5]:
        cell.fill = PatternFill("solid", fgColor="245646")
        cell.font = Font(color="FFFFFF", bold=True)
        cell.alignment = Alignment(vertical="center")
    sheet.row_dimensions[5].height = 24
    for index in range(1, 26):
        row = index + 5
        sheet.cell(row, 1, index)
        for column in (2, 3, 5):
            sheet.cell(row, column).fill = PatternFill("solid", fgColor="F1F6F3")
        sheet.row_dimensions[row].height = 22
    sheet.column_dimensions["D"].hidden = True

    output = BytesIO()
    workbook.save(output)
    return output.getvalue()


@router.get("/import-template")
def download_import_template() -> Response:
    return Response(
        content=make_import_template(),
        media_type=CONTENT_TYPE,
        headers={
            "Content-Disposition": f'attachment; filename="{FILENAME}"',
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
        },
    )
