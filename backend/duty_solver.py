from collections import Counter, defaultdict
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import date, time, timedelta
from time import monotonic
from typing import Annotated

from ortools.graph.python.max_flow import SimpleMaxFlow
from ortools.sat.python import cp_model
from pydantic import BaseModel, Field, StringConstraints

from duty_settings import DutyDayInput, DutyPlaceRead
from school_calendar import weekdays


class DutyTeacher(BaseModel):
    id: int
    full_name: str


class DutyAssignment(DutyTeacher):
    locked: bool = False


class DutyPost(BaseModel):
    place_id: int
    place_name: str
    teachers: list[DutyAssignment]
    required_teachers: int | None = Field(default=None, ge=0)


class ScheduledDay(BaseModel):
    date: date
    weekday: int
    start_time: time
    end_time: time
    deputy_principal: str | None
    deputy_teacher_id: int | None = None
    posts: list[DutyPost]
    cancelled: bool = False


class DutyWeek(BaseModel):
    starts_on: date
    partial: bool
    days: list[ScheduledDay]
    edit_revision: int = Field(default=0, ge=0)
    duty_notes: list[str] = Field(default_factory=list)


class DutyTotal(BaseModel):
    teacher: DutyTeacher
    assignments: int


class DutyDateChange(BaseModel):
    cancelled: bool
    start_time: time | None = None
    end_time: time | None = None
    deputy_principal: Annotated[str, StringConstraints(strip_whitespace=True, max_length=120)] | None = None


class DutyDateOverride(DutyDateChange):
    date: date


class DutySchedule(BaseModel):
    weeks: list[DutyWeek]
    totals: list[DutyTotal]
    overrides: list[DutyDateOverride] = Field(default_factory=list)
    reference_week: bool = False
    duty_notes: list[str] = Field(default_factory=list)
    published_week_start: date | None = None
    withdrawn_week_start: date | None = None
    hidden_history_weeks: list[date] = Field(default_factory=list)


@dataclass(frozen=True)
class FixedDuty:
    date: date
    place_id: int
    place_name: str
    teacher: DutyAssignment

    def description(self) -> str:
        return f"{self.teacher.full_name} · {self.date:%d.%m.%Y} · {self.place_name}"


class DutyConflict(ValueError):
    pass


class DutySearchTimeout(RuntimeError):
    pass


def duty_calendar(
    start: date, end: date, days: list[DutyDayInput],
    overrides: Sequence[DutyDateOverride] = (),
) -> dict[date, list[tuple[date, DutyDayInput]]]:
    rules = {day.weekday: day for day in days}
    changes = {item.date: item for item in overrides}
    span = (end - start).days + 1
    if span > 366:
        raise DutyConflict("Nöbet taslağı için en fazla 366 günlük bir dönem seçin.")
    weeks = defaultdict(list)
    for offset in range(span):
        current = start + timedelta(days=offset)
        rule = rules.get(current.isoweekday())
        if rule is not None:
            change = changes.get(current)
            if change and not change.cancelled:
                rule = rule.model_copy(update={
                    "start_time": change.start_time,
                    "end_time": change.end_time,
                    "deputy_principal": change.deputy_principal,
                    "deputy_teacher_id": rule.deputy_teacher_id
                    if change.deputy_principal == rule.deputy_principal else None,
                })
            monday = current - timedelta(days=current.weekday())
            weeks[monday].append((current, rule))
    return dict(weeks)


def duty_candidates(
    dates: list[tuple[date, DutyDayInput]],
    places: list[DutyPlaceRead],
    teachers: list[DutyTeacher],
    blocked: set[tuple[int, int]],
    unavailable_slots: dict[int, list[tuple[int, time, time]]],
) -> dict[tuple[int, int], list[int]]:
    result = {}
    unavailable = {
        day.weekday: unavailable_for_day(day, blocked, unavailable_slots) for _, day in dates
    }
    for place in places:
        excluded = set(place.excluded_teacher_ids)
        for _, day in dates:
            result[day.weekday, place.id] = [
                teacher.id for teacher in teachers
                if teacher.id not in excluded and teacher.id not in unavailable[day.weekday]
            ]
    return result


def unavailable_for_day(
    day: DutyDayInput,
    blocked: set[tuple[int, int]],
    unavailable_slots: dict[int, list[tuple[int, time, time]]],
) -> set[int]:
    return {teacher_id for teacher_id, weekday in blocked if weekday == day.weekday} | {
        teacher_id for teacher_id, start, end in unavailable_slots.get(day.weekday, [])
        if start < day.end_time and end > day.start_time
    }


def fixed_for_schedule(schedule: DutySchedule) -> list[FixedDuty]:
    return [
        FixedDuty(day.date, post.place_id, post.place_name, teacher)
        for week in schedule.weeks for day in week.days for post in day.posts
        for teacher in post.teachers if teacher.locked
    ]


def fixed_posts(
    weeks: dict[date, list[tuple[date, DutyDayInput]]],
    places: list[DutyPlaceRead],
    teachers: list[DutyTeacher],
    cancelled: set[date],
    fixed: list[FixedDuty],
    blocked: set[tuple[int, int]],
    unavailable_slots: dict[int, list[tuple[int, time, time]]],
) -> dict[date, dict[int, tuple[int, int]]]:
    days = {current: (monday, rule) for monday, dates in weeks.items() for current, rule in dates}
    assignments = defaultdict(dict)
    teacher_ids = {teacher.id for teacher in teachers}
    by_place = {place.id: place for place in places}
    counts = Counter()
    issues = []
    for entry in fixed:
        teacher_id = entry.teacher.id
        day = days.get(entry.date)
        place = by_place.get(entry.place_id)
        issue = None
        if day is None or entry.date in cancelled or place is None:
            issue = "tarih veya nöbet yeri güncel ayarlarda yok."
        elif teacher_id not in teacher_ids:
            issue = "öğretmen muaf veya artık kayıtlı değil."
        elif teacher_id in place.excluded_teacher_ids:
            issue = "öğretmen bu yere atanamaz."
        else:
            monday, rule = day
            counts[entry.date, entry.place_id] += 1
            if teacher_id in unavailable_for_day(rule, blocked, unavailable_slots):
                issue = "öğretmen o gün veya saatte uygun değil."
            elif teacher_id in assignments[monday]:
                issue = "aynı öğretmenin bu hafta başka bir sabit nöbeti var."
            elif counts[entry.date, entry.place_id] > place.required_on(rule.weekday):
                issue = "sabit atamalar yerin öğretmen ihtiyacını aşıyor."
            else:
                assignments[monday][teacher_id] = (rule.weekday, place.id)
        if issue:
            issues.append(f"{entry.description()}: {issue}")
    if issues:
        raise DutyConflict("\n".join(["Sabit atamaları kontrol edin.", *issues]))
    return dict(assignments)


def validate_week(
    rules: list[tuple[date, DutyDayInput]],
    places: list[DutyPlaceRead],
    teachers: list[DutyTeacher],
    candidates: dict[tuple[int, int], list[int]],
    partial: bool,
) -> None:
    daily_needs = {day.weekday: sum(place.required_on(day.weekday) for place in places) for _, day in rules}
    total_need = sum(daily_needs.values())
    issues = []
    if total_need > len(teachers) or (not partial and total_need != len(teachers)):
        issues.append(
            f"Haftada {total_need} nöbet görevi ve nöbete tabi {len(teachers)} öğretmen var. "
            "Her öğretmen haftada en fazla bir yer alabilir. Tam haftada sayılar eşit olmalı. "
            "Nöbet günü, yer ihtiyacı ve muafiyet ayarlarını kontrol edin."
        )
    eligible = set()
    for current, day in rules:
        daily_need = daily_needs[day.weekday]
        day_name = f"{current:%d.%m.%Y} {weekdays[day.weekday - 1]}"
        day_teachers = set()
        for place in places:
            required = place.required_on(day.weekday)
            if not required:
                continue
            available = candidates[day.weekday, place.id]
            day_teachers.update(available)
            if len(available) < required:
                issues.append(
                    f"{day_name} · {place.name}: {required} öğretmen gerekiyor, "
                    f"{len(available)} uygun öğretmen var."
                )
        if len(day_teachers) < daily_need:
            issues.append(f"{day_name}: toplam {daily_need} görev için {len(day_teachers)} farklı öğretmen uygun.")
        eligible.update(day_teachers)
    if not partial:
        unavailable = [teacher.full_name for teacher in teachers if teacher.id not in eligible]
        if unavailable:
            names = ", ".join(unavailable[:8])
            extra = f" ve {len(unavailable) - 8} öğretmen daha" if len(unavailable) > 8 else ""
            issues.append(f"Hiçbir gün ve yer için uygun olmayan öğretmenler: {names}{extra}.")
    if issues:
        prefix = f"{rules[0][0]:%d.%m.%Y} haftasında taslak üretilemedi."
        details = issues[:8]
        if len(issues) > 8:
            details.append(f"{len(issues) - 8} ek çakışma var.")
        raise DutyConflict("\n".join([prefix, *details]))


def shared_candidate_conflict(
    rules: list[tuple[date, DutyDayInput]],
    places: list[DutyPlaceRead],
    candidates: dict[tuple[int, int], list[int]],
) -> str:
    summary = (
        f"{rules[0][0]:%d.%m.%Y} haftasında bazı görevler aynı uygun öğretmenlere kalıyor. "
        "Bu görevlerin yer kısıtlarını ve öğretmen uygunluklarını birlikte kontrol edin."
    )
    posts = [(day.weekday, place) for _, day in rules for place in places if place.required_on(day.weekday)]
    source, sink = 0, 1
    flow = SimpleMaxFlow()
    total_need = sum(place.required_on(weekday) for weekday, place in posts)
    teacher_nodes: dict[int, int] = {}
    for node, (weekday, place) in enumerate(posts, start=2):
        flow.add_arc_with_capacity(source, node, place.required_on(weekday))
        for teacher in candidates[weekday, place.id]:
            if teacher not in teacher_nodes:
                teacher_nodes[teacher] = len(posts) + 2 + len(teacher_nodes)
                flow.add_arc_with_capacity(teacher_nodes[teacher], sink, 1)
            flow.add_arc_with_capacity(node, teacher_nodes[teacher], total_need + 1)
    if flow.solve(source, sink) != flow.OPTIMAL:
        return summary

    # The source side of the cut identifies posts that share too few teachers.
    cut = set(flow.get_source_side_min_cut())
    affected = [(weekday, place) for node, (weekday, place) in enumerate(posts, start=2) if node in cut]
    need = sum(place.required_on(weekday) for weekday, place in affected)
    available = len({teacher for day, place in affected for teacher in candidates[day, place.id]})
    if need <= available:
        return summary
    examples = ", ".join(f"{weekdays[day - 1]} · {place.name}" for day, place in affected[:8])
    extra = f" ve {len(affected) - 8} yer daha" if len(affected) > 8 else ""
    return f"{summary}\n{examples}{extra}: {need} görev için yalnızca {available} farklı öğretmen uygun."


def solve_week(
    rules: list[tuple[date, DutyDayInput]],
    places: list[DutyPlaceRead],
    candidates: dict[tuple[int, int], list[int]],
    preferred_off: set[tuple[int, int]],
    loads: Counter[int],
    last_days: dict[int, int],
    recent_places: dict[int, tuple[int, int]],
    previous_places: dict[int, int],
    deadline: float,
    *,
    partial: bool,
    fixed: dict[int, tuple[int, int]],
    keep: set[tuple[int, int, int]],
) -> dict[tuple[int, int], list[int]]:
    model = cp_model.CpModel()
    by_teacher = defaultdict(list)
    by_post = {}
    costs = []
    # Each priority outweighs the sum of the lower priorities for this week.
    weight = len(last_days.keys() | {teacher for ids in candidates.values() for teacher in ids}) + 1
    for _, day in rules:
        for place in places:
            post = (day.weekday, place.id)
            assignments = {}
            for teacher_id in candidates[post]:
                variable = model.new_bool_var(f"d{day.weekday}_p{place.id}_t{teacher_id}")
                assignments[teacher_id] = variable
                by_teacher[teacher_id].append(variable)
                if fixed.get(teacher_id) == post:
                    model.add(variable == 1)
                same_place_twice = recent_places.get(teacher_id) == (place.id, place.id)
                changed_day = last_days.get(teacher_id, day.weekday) != day.weekday
                on_preferred_day_off = (teacher_id, day.weekday) in preferred_off
                repeated_place = previous_places.get(teacher_id) == place.id
                cost = (
                    (bool(keep) and (*post, teacher_id) not in keep) * weight**5
                    + (loads[teacher_id] * weight**4 if partial else 0)
                    + same_place_twice * weight**3
                    + changed_day * weight**2
                    + on_preferred_day_off * weight
                    + repeated_place
                )
                if cost:
                    costs.append(cost * variable)
            model.add(sum(assignments.values()) == place.required_on(day.weekday))
            by_post[post] = assignments
    for variables in by_teacher.values():
        model.add(sum(variables) <= 1)
    model.minimize(sum(costs))

    remaining = deadline - monotonic()
    if remaining <= 0:
        raise DutySearchTimeout()
    solver = cp_model.CpSolver()
    solver.parameters.num_search_workers = 1
    solver.parameters.linearization_level = 2
    solver.parameters.max_time_in_seconds = min(2, remaining)
    status = solver.solve(model)
    if status == cp_model.INFEASIBLE:
        raise DutyConflict(shared_candidate_conflict(rules, places, candidates))
    if status == cp_model.UNKNOWN:
        raise DutySearchTimeout()
    if status not in (cp_model.OPTIMAL, cp_model.FEASIBLE):
        raise RuntimeError(f"Nöbet çizelgeleme modeli geçersiz: {solver.status_name(status)}")
    return {
        post: [teacher_id for teacher_id, variable in assignments.items() if solver.boolean_value(variable)]
        for post, assignments in by_post.items()
    }


def build_schedule(
    start: date,
    end: date,
    days: list[DutyDayInput],
    places: list[DutyPlaceRead],
    teachers: list[DutyTeacher],
    blocked: set[tuple[int, int]],
    preferred_off: set[tuple[int, int]],
    *,
    slots: dict[int, list[tuple[int, time, time]]] | None = None,
    fixed: Sequence[FixedDuty] = (),
    overrides: Sequence[DutyDateOverride] = (),
    keep: set[tuple[date, int, int]] | None = None,
) -> DutySchedule:
    unavailable_slots = slots or {}
    weeks = duty_calendar(start, end, days, overrides)
    cancelled = {item.date for item in overrides if item.cancelled}
    fixed_by_week = fixed_posts(
        weeks, places, teachers, cancelled, list(fixed), blocked, unavailable_slots
    )
    missing = []
    if not days:
        missing.append("Nöbet ayarlarından en az bir nöbet günü ekleyin.")
    if not places:
        missing.append("Nöbet ayarlarından en az bir nöbet yeri ekleyin.")
    if not teachers:
        missing.append("Nöbete tabi öğretmen bulunamadı. Öğretmenleri ve muafiyetleri kontrol edin.")
    if missing:
        raise DutyConflict("\n".join(missing))
    if not weeks:
        raise DutyConflict("Dönem tarih aralığına tanımlanan nöbet günlerinden hiçbiri denk gelmiyor.")

    scheduled_dates = {current for dates in weeks.values() for current, _ in dates}
    stale_dates = sorted(item.date for item in overrides if item.date not in scheduled_dates)
    if stale_dates:
        dates = ", ".join(f"{item:%d.%m.%Y}" for item in stale_dates)
        raise DutyConflict(f"Özel gün ayarları güncel nöbet takviminde bulunamadı: {dates}.")

    teacher_by_id = {teacher.id: teacher for teacher in teachers}
    loads: Counter[int] = Counter()
    last_days: dict[int, int] = {}
    previous_places: dict[int, int] = {}
    older_places: dict[int, int] = {}
    result = []
    deadline = monotonic() + 12
    for monday, dates in weeks.items():
        active = [(current, day) for current, day in dates if current not in cancelled]
        partial = len(active) < len(days)
        pins = fixed_by_week.get(monday, {})
        candidates = duty_candidates(active, places, teachers, blocked, unavailable_slots)
        for post, available in candidates.items():
            candidates[post] = [teacher for teacher in available if pins.get(teacher, post) == post]
        recent_places = {
            teacher_id: (older_places[teacher_id], place_id)
            for teacher_id, place_id in previous_places.items()
            if teacher_id in older_places
        }
        assignments = {}
        if active:
            preferred = {(current.isoweekday(), place, teacher) for current, place, teacher in (keep or ())
                         if monday <= current and (current - monday).days < 7}
            try:
                validate_week(active, places, teachers, candidates, partial)
                assignments = solve_week(
                    active, places, candidates, preferred_off, loads, last_days,
                    recent_places, previous_places, deadline,
                    partial=partial, fixed=pins, keep=preferred,
                )
            except DutyConflict as error:
                if not pins:
                    raise
                pinned = [entry.description() for entry in fixed if entry.teacher.id in pins
                          and 0 <= (entry.date - monday).days < 7]
                raise DutyConflict(f"{error}\nBu haftanın sabit atamaları: {', '.join(pinned)}") from error
        scheduled_days = []
        current_places = {}
        for current, day in dates:
            if current in cancelled:
                scheduled_days.append(ScheduledDay(
                    date=current, cancelled=True, posts=[], **day.model_dump()
                ))
                continue
            posts = []
            for place in places:
                assigned = assignments[day.weekday, place.id]
                for teacher_id in assigned:
                    loads[teacher_id] += 1
                    last_days[teacher_id] = day.weekday
                    current_places[teacher_id] = place.id
                posts.append(DutyPost(
                    place_id=place.id, place_name=place.name,
                    required_teachers=place.required_on(day.weekday),
                    teachers=[
                        DutyAssignment(
                            **teacher_by_id[teacher_id].model_dump(), locked=teacher_id in pins
                        )
                        for teacher_id in assigned
                    ],
                ))
            scheduled_days.append(ScheduledDay(date=current, posts=posts, **day.model_dump()))
        older_places, previous_places = previous_places, current_places
        result.append(DutyWeek(starts_on=monday, partial=partial, days=scheduled_days))
    return DutySchedule(
        weeks=result,
        totals=[DutyTotal(teacher=teacher, assignments=loads[teacher.id]) for teacher in teachers],
        overrides=list(overrides),
    )
