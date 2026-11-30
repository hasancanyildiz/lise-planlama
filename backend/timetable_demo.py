from models import LessonSlot, Section, SectionLesson, Teacher
from school_calendar import DEFAULT_LESSON_PERIODS
from timetable_preflight import TimetableInputs
from timetable_solver import TimetableSchedule, generate_timetable


DEMO_SUBJECTS = (
    ("Matematik", 6), ("Türk Dili ve Edebiyatı", 5), ("İngilizce", 4),
    ("Tarih", 3), ("Coğrafya", 3), ("Fizik", 3), ("Kimya", 3),
    ("Biyoloji", 3), ("Beden Eğitimi", 2),
)


def generate_demo_schedule() -> TimetableSchedule:
    slots = [
        LessonSlot(
            id=(day - 1) * len(DEFAULT_LESSON_PERIODS) + period, weekday=day, period_number=period,
            start_time=start, end_time=end,
        )
        for day in range(1, 6)
        for period, (start, end) in enumerate(DEFAULT_LESSON_PERIODS, start=1)
    ]
    sections = [Section(id=1, name="9-A"), Section(id=2, name="9-B")]
    teachers = {
        index: Teacher(id=index, full_name=f"Örnek Öğretmen {index}", branch=subject, max_weekly_lessons=24)
        for index, (subject, _) in enumerate(DEMO_SUBJECTS, start=1)
    }
    lessons = [
        SectionLesson(
            id=(section.id - 1) * len(DEMO_SUBJECTS) + index, section_id=section.id,
            name=subject, teacher_id=index, weekly_hours=hours, daily_limit=2, max_block_size=2,
        )
        for section in sections
        for index, (subject, hours) in enumerate(DEMO_SUBJECTS, start=1)
    ]
    return generate_timetable(TimetableInputs(
        slots=slots, sections=sections, lessons=lessons, teachers=teachers,
        slot_preferences={1: {1: "unavailable", 13: "preferred"}},
        day_preferences={2: {5: "required"}},
    ))
