import re
from collections import Counter

from fastapi import HTTPException
from pydantic import BaseModel

from duty_drafts import duty_name_key
from timetable_imports import safe_workbook


MAX_ROWS = 1000
MAX_COLUMNS = 100
MAX_COUNT = 2_147_483_647
NAME_HEADERS = {"adi soyadi", "ad soyad", "ogretmen adi", "ogretmen"}
EXTRA_HEADERS = {"sira", "sira no", "toplam", "toplam nobet"}


class CountImportRow(BaseModel):
    row: int
    name: str
    counts: dict[int, int]
    issue: str | None = None


def place_key(name: str) -> str:
    key = duty_name_key(name)
    if key == "zemin":
        return "zemin kat"
    return re.sub(r"^(\d+)\.?\s*kat$", r"\1. kat", key)


def parse_count(value: object) -> int | None:
    if type(value) in (int, float) and 0 <= value <= MAX_COUNT and int(value) == value:
        return int(value)
    if isinstance(value, str) and re.fullmatch(r"[0-9]{1,10}", value.strip()):
        number = int(value)
        return number if number <= MAX_COUNT else None
    return None


def read_duty_count_rows(contents: bytes, places: dict[int, str]) -> list[CountImportRow]:
    workbook = safe_workbook(contents)
    try:
        sheets = []
        for sheet in workbook:
            header = next(sheet.iter_rows(max_row=1, max_col=MAX_COLUMNS, values_only=True), ())
            if any(duty_name_key(str(cell or "")) in NAME_HEADERS for cell in header):
                sheets.append((sheet, header))
        if len(sheets) != 1:
            raise HTTPException(422, "İlk satırında Adı Soyadı başlığı olan tek bir sayfa bulunmalı.")
        sheet, header = sheets[0]
        if (sheet.max_column or 0) > MAX_COLUMNS or (sheet.max_row or 0) > MAX_ROWS + 1:
            raise HTTPException(422, "Nöbet sayıları tablosu en fazla 1.000 satır ve 100 sütun içerebilir.")
        columns: dict[int, int] = {}
        name_columns = []
        for index, cell in enumerate(header):
            label = duty_name_key(str(cell or ""))
            if label in NAME_HEADERS:
                name_columns.append(index)
            elif label and label not in EXTRA_HEADERS:
                matches = [place_id for place_id, name in places.items() if place_key(name) == place_key(label)]
                if len(matches) != 1 or matches[0] in columns.values():
                    raise HTTPException(422, f"‘{cell}’ sütunu seçili dönemde tek bir nöbet yeriyle eşleşmedi.")
                columns[index] = matches[0]
        if len(name_columns) != 1 or not columns:
            raise HTTPException(422, "Bir Adı Soyadı sütunu ve en az bir nöbet yeri sütunu gerekli.")
        parsed = []
        for number, cells in enumerate(sheet.iter_rows(min_row=2, max_row=MAX_ROWS + 1,
                                                       max_col=len(header), values_only=True), start=2):
            name = str(cells[name_columns[0]] or "").strip()
            values = {place_id: cells[index] for index, place_id in columns.items() if cells[index] not in (None, "")}
            if not name and not values:
                continue
            counts = {place_id: parse_count(value) for place_id, value in values.items()}
            issue = None
            if not name:
                issue = "Öğretmen adı boş."
            elif not values:
                issue = "Nöbet sayısı girilmemiş."
            elif any(count is None for count in counts.values()):
                issue = "Nöbet yeri sütunlarında sıfır veya pozitif tam sayı kullanın."
            parsed.append(CountImportRow(row=number, name=name,
                                         counts={key: count for key, count in counts.items() if count is not None},
                                         issue=issue))
        duplicates = Counter(duty_name_key(row.name) for row in parsed if row.name)
        for row in parsed:
            if row.name and duplicates[duty_name_key(row.name)] > 1:
                row.issue = "Öğretmen adı dosyada birden fazla satırda bulunuyor."
        return parsed
    finally:
        workbook.close()
