import re
from urllib.parse import quote

from models import LessonCoverage
from school_calendar import weekdays


def whatsapp_number(phone: str | None) -> str | None:
    if not phone:
        return None
    number = re.sub(r"[\s().-]", "", phone)
    if number.startswith("+"):
        number = number[1:]
    elif number.startswith("00"):
        number = number[2:]
    elif re.fullmatch(r"0?[1-9][0-9]{9}", number):
        number = "90" + number.removeprefix("0")
    elif not re.fullmatch(r"90[1-9][0-9]{9}", number):
        return None

    if not re.fullmatch(r"[1-9][0-9]{6,14}", number):
        return None
    if number.startswith("90") and not re.fullmatch(r"90[1-9][0-9]{9}", number):
        return None
    return number


def coverage_whatsapp_url(coverage: LessonCoverage, teacher_name: str, number: str) -> str:
    day = weekdays[coverage.lesson_date.weekday()]
    message = (
        f"Merhaba {teacher_name},\n"
        f"{coverage.lesson_date:%d.%m.%Y} {day} günü {coverage.period_number}. ders "
        f"({coverage.start_time:%H:%M}–{coverage.end_time:%H:%M}) için "
        f"{coverage.section_name} şubesinin {coverage.lesson_name} dersine görevlendirildiniz.\n"
        "Bilginize."
    )
    return f"https://wa.me/{number}?text={quote(message, safe='')}"
