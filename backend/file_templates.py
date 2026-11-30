from io import BytesIO

from fastapi import APIRouter, Depends, Response
from openpyxl import Workbook
from openpyxl.comments import Comment
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.worksheet.datavalidation import DataValidation

from accounts import require_admin


router = APIRouter(
    prefix="/api/files",
    dependencies=[Depends(require_admin)],
)

CONTENT_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
FILENAME = "lise-planlama-veri-sablonu.xlsx"
HEADER_FILL = PatternFill("solid", fgColor="245646")
HEADER_FONT = Font(color="FFFFFF", bold=True)
HELP_FILL = PatternFill("solid", fgColor="EAF2EC")


def add_data_sheet(
    workbook: Workbook,
    name: str,
    headers: list[tuple[str, str, int]],
) -> None:
    sheet = workbook.create_sheet(name)
    sheet.freeze_panes = "A2"
    sheet.auto_filter.ref = f"A1:{chr(64 + len(headers))}201"
    sheet.sheet_view.showGridLines = False
    for column, (title, explanation, width) in enumerate(headers, start=1):
        cell = sheet.cell(row=1, column=column, value=title)
        cell.fill = HEADER_FILL
        cell.font = HEADER_FONT
        cell.alignment = Alignment(vertical="center", wrap_text=True)
        cell.comment = Comment(explanation, "Lise Planlama")
        sheet.column_dimensions[cell.column_letter].width = width
    sheet.row_dimensions[1].height = 34
    for row in range(2, 202):
        for column in range(1, len(headers) + 1):
            sheet.cell(row=row, column=column).alignment = Alignment(vertical="top")


def make_import_template() -> bytes:
    workbook = Workbook()
    guide = workbook.active
    guide.title = "Kullanim"
    guide.sheet_view.showGridLines = False
    guide.column_dimensions["A"].width = 32
    guide.column_dimensions["B"].width = 92
    guide.merge_cells("A1:B1")
    guide["A1"] = "Lise Planlama — Veri İçe Aktarma Şablonu"
    guide["A1"].fill = HEADER_FILL
    guide["A1"].font = Font(color="FFFFFF", bold=True, size=15)
    guide["A1"].alignment = Alignment(vertical="center")
    guide.row_dimensions[1].height = 32
    guide.append(["Adım", "Açıklama"])
    for cell in guide[2]:
        cell.fill = HEADER_FILL
        cell.font = HEADER_FONT
    instructions = [
        ("1. Dönemi seçin", "Dosyayı yüklerken verilerin ekleneceği okul dönemini uygulamada seçin."),
        ("2. Sayfaları doldurun", "Ogretmenler, Subeler ve Dersler sayfalarına verileri girin. Başlıkları, sayfa adlarını ve sütun sırasını değiştirmeyin."),
        ("3. İsteğe bağlı alanlar", "Boş bırakılan isteğe bağlı alanlar uygulamanın varsayılanlarıyla işlenir. Ders öğretmeni boş bırakılırsa sonradan uygulama içinden atanabilir."),
        ("4. Örnekleri inceleyin", "Aşağıdaki örnekler yalnızca açıklama içindir. Bu sayfadaki örnekleri içe aktarma sayfalarına kopyalamayın."),
        ("5. Önizlemeyi kontrol edin", "Uygulama dosyayı önce doğrular. Önizlemedeki hataları düzeltip dosyayı yeniden yükleyin. Önizleme bu aşamada kayıt yapmaz."),
        ("6. İçe aktarma onayı", "İçe aktarma ve son kayıt onayı uygulamanın bir sonraki dosya aşamasında sunulacaktır."),
        ("Hesap güvenliği", "Bu şablon kullanıcı adı veya parola almaz. Öğretmen hesapları uygulamada ayrı olarak oluşturulur."),
        ("Desteklenen dosya", ".xlsx. Makrolu .xlsm, eski .xls, CSV, PDF ve parola korumalı çalışma kitapları desteklenmez."),
    ]
    for row in instructions:
        guide.append(row)
    for row in guide.iter_rows(min_row=3, max_row=guide.max_row, min_col=1, max_col=2):
        row[0].font = Font(bold=True, color="245646")
        for cell in row:
            cell.alignment = Alignment(vertical="top", wrap_text=True)
    guide.append(["Örnek satırlar", "Aşağıdaki örnekleri yalnızca biçimi anlamak için kullanın."])
    for cell in guide[guide.max_row]:
        cell.fill = HELP_FILL
        cell.font = Font(bold=True)
    guide.append(["Ogretmenler", "Ad Soyad | Branş | Telefon | Haftalık Ders Üst Sınırı | Nöbet Muaf"])
    guide.append(["Örnek", "Ayşe Örnek | Matematik | 05XXXXXXXXX | 30 | Hayır"])
    guide.append(["Subeler", "Şube"])
    guide.append(["Örnek", "9-A"])
    guide.append(["Dersler", "Şube | Ders | Haftalık Saat | Günlük Üst Sınır | Art Arda Blok Üst Sınırı | Öğretmen Ad Soyad | Öğretmen Branş"])
    guide.append(["Örnek", "9-A | Matematik | 4 | 2 | 2 | Ayşe Örnek | Matematik"])
    for row in guide.iter_rows(min_row=guide.max_row - 5, max_row=guide.max_row, min_col=1, max_col=2):
        for cell in row:
            cell.alignment = Alignment(vertical="top", wrap_text=True)
    guide.freeze_panes = "A3"

    add_data_sheet(
        workbook,
        "Ogretmenler",
        [
            ("Ad Soyad", "Zorunlu. Öğretmen adı ve soyadı, en fazla 120 karakter.", 28),
            ("Branş", "Zorunlu. Öğretmenin branşı, en fazla 80 karakter.", 22),
            ("Telefon", "İsteğe bağlı. Telefon numarasının başındaki sıfırları korumak için hücreyi metin olarak doldurun.", 20),
            ("Haftalık Ders Üst Sınırı", "İsteğe bağlı. Boş bırakılırsa uygulama varsayılanı kullanılır.", 27),
            ("Nöbet Muaf", "İsteğe bağlı. Evet veya Hayır. Boş bırakılırsa Hayır kabul edilir.", 17),
        ],
    )
    add_data_sheet(
        workbook,
        "Subeler",
        [("Şube", "Zorunlu. Örneğin 9-A. Seçilen okul dönemine eklenir.", 22)],
    )
    add_data_sheet(
        workbook,
        "Dersler",
        [
            ("Şube", "Zorunlu. Subeler sayfasında bulunan şube adı.", 18),
            ("Ders", "Zorunlu. Ders adı, en fazla 100 karakter.", 22),
            ("Haftalık Saat", "Zorunlu. Pozitif tam sayı.", 18),
            ("Günlük Üst Sınır", "İsteğe bağlı. Boş bırakılırsa 2.", 20),
            ("Art Arda Blok Üst Sınırı", "İsteğe bağlı. Boş bırakılırsa 1.", 28),
            ("Öğretmen Ad Soyad", "İsteğe bağlı. Girilirse öğretmen eşleştirmesi yapılır.", 25),
            ("Öğretmen Branş", "İsteğe bağlı. Aynı adlı öğretmenleri ayırt etmek için kullanılır.", 22),
        ],
    )

    teachers = workbook["Ogretmenler"]
    duty_validation = DataValidation(type="list", formula1='"Evet,Hayır"', allow_blank=True)
    duty_validation.error = "Bu alana yalnızca Evet veya Hayır yazın."
    duty_validation.errorTitle = "Geçersiz değer"
    teachers.add_data_validation(duty_validation)
    duty_validation.add("E2:E201")
    workload_validation = DataValidation(
        type="whole", operator="greaterThanOrEqual", formula1="0", allow_blank=True
    )
    workload_validation.error = "Haftalık ders üst sınırı sıfır veya pozitif tam sayı olmalı."
    teachers.add_data_validation(workload_validation)
    workload_validation.add("D2:D201")
    for row in range(2, 202):
        teachers.cell(row=row, column=3).number_format = "@"

    lessons = workbook["Dersler"]
    for column, minimum in ((3, 1), (4, 1), (5, 1)):
        validation = DataValidation(
            type="whole", operator="greaterThanOrEqual", formula1=str(minimum), allow_blank=True
        )
        validation.error = "Bu alana pozitif bir tam sayı girin."
        validation.errorTitle = "Geçersiz ders saati"
        lessons.add_data_validation(validation)
        validation.add(f"{lessons.cell(row=2, column=column).column_letter}2:{lessons.cell(row=201, column=column).column_letter}201")

    output = BytesIO()
    workbook.save(output)
    return output.getvalue()


@router.get("/import-template")
def download_import_template() -> Response:
    response = Response(
        content=make_import_template(),
        media_type=CONTENT_TYPE,
        headers={
            "Content-Disposition": f'attachment; filename="{FILENAME}"',
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
        },
    )
    return response
