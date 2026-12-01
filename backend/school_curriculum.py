import json
import re
from pathlib import Path


with (Path(__file__).parent / "data" / "school_curriculum.json").open(encoding="utf-8") as source:
    curriculum = json.load(source)

SCHOOL_CURRICULUM: dict[str, dict[str, int]] = curriculum["sections"]
LESSON_NAMES: dict[str, str] = curriculum["lesson_names"]
_LESSON_NAMES_BY_CODE = {code.casefold(): name for code, name in LESSON_NAMES.items()}


def school_lesson_name(value: str) -> str:
    return _LESSON_NAMES_BY_CODE.get(value.strip().casefold(), value)


def school_lesson_key(value: str) -> str:
    return " ".join(school_lesson_name(value).split()).casefold()


def school_section_key(value: str) -> str:
    match = re.fullmatch(r"(9|10|11|12)\s*[-/]\s*([A-Za-zÇĞİÖŞÜçğıöşü]+)", value.strip())
    return f"{match[1]}-{match[2].casefold()}" if match else " ".join(value.split()).casefold()
