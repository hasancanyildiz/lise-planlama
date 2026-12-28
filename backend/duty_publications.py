from datetime import UTC, date, datetime, time

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, Field
from sqlalchemy import and_, func, select

from accounts import CurrentUser, Database, require_management, require_app_header
from duty_drafts import DutyInputs, destination_issue, load_inputs, week_rules
from duty_solver import DutyConflict, DutySchedule, DutyWeek, duty_calendar
from models import DutyDraft, DutyPublication, SchoolTerm, Teacher
from school_calendar import get_term


router = APIRouter(prefix="/api")
admin = [Depends(require_management)]
publish_access = admin + [Depends(require_app_header)]


class PublishInput(BaseModel):
    revision: int = Field(ge=1)


class PublicationInfo(BaseModel):
    version: int
    draft_revision: int
    published_at: datetime


class PublicationView(PublicationInfo, DutySchedule):
    term_name: str


class PersonalDuty(BaseModel):
    date: date
    place_name: str
    start_time: time
    end_time: time


class PersonalSchedule(BaseModel):
    term_id: int
    term_name: str
    start_date: date
    end_date: date
    version: int
    assignments: list[PersonalDuty]
    weekly_chart: list[DutyWeek] = Field(default_factory=list)
    duty_notes: list[str] = Field(default_factory=list)


def publication_info(row: DutyPublication) -> PublicationInfo:
    return PublicationInfo(
        version=row.version, draft_revision=row.draft_revision, published_at=row.published_at
    )


def latest_duty_publication(db: Database, term_id: int) -> DutyPublication | None:
    return db.scalar(
        select(DutyPublication).where(DutyPublication.term_id == term_id)
        .order_by(DutyPublication.version.desc()).limit(1)
    )


def personal_duty_week(week: DutyWeek, teacher_id: int) -> DutyWeek:
    own = week.model_copy(deep=True)
    for day in own.days:
        if day.cancelled or day.deputy_teacher_id != teacher_id:
            day.deputy_principal = None
            day.deputy_teacher_id = None
        for post in day.posts:
            post.teachers = [teacher for teacher in post.teachers if teacher.id == teacher_id and not day.cancelled]
    return own


def validate_publication(term: SchoolTerm, schedule: DutySchedule, inputs: DutyInputs) -> None:
    if not any(post.teachers for week in schedule.weeks for day in week.days for post in day.posts):
        raise HTTPException(422, "Boş nöbet taslağı yayımlanamaz. Önce öğretmen atamalarını oluşturun.")
    if schedule.reference_week:
        if len(schedule.weeks) != 1:
            raise HTTPException(422, "Yayımlanacak kaynak çizelgede bir hafta bulunmalı.")
        week = schedule.weeks[0]
        rules = week_rules(term, inputs, schedule, week)
        places = {place.id: place for place in inputs.places}
        seen = set()
        for day in week.days:
            for post in day.posts:
                place = places.get(post.place_id)
                if not day.cancelled and (place is None or len(post.teachers) != place.required_on(day.weekday)):
                    raise HTTPException(422, f"{day.date:%d.%m.%Y} · {post.place_name}: Nöbet sayısını güncel ayarlarla eşleştirin.")
                for teacher in post.teachers:
                    if teacher.id in seen:
                        raise HTTPException(422, f"{teacher.full_name} aynı haftada iki kez atanmış.")
                    seen.add(teacher.id)
                    issue = destination_issue(inputs.teachers.get(teacher.id), teacher.full_name, term, day,
                                              post, rules.get(day.date), places.get(post.place_id), inputs,
                                              reference_week=True)
                    if issue:
                        raise HTTPException(422, issue)
        return
    try:
        calendar = duty_calendar(term.start_date, term.end_date, inputs.days, schedule.overrides)
    except DutyConflict as error:
        raise HTTPException(422, str(error)) from error
    active_dates = {current for days in calendar.values() for current, _ in days}
    cancelled = {item.date for item in schedule.overrides if item.cancelled}
    scheduled_weeks = {week.starts_on: week for week in schedule.weeks}
    places = {place.id: place for place in inputs.places}
    eligible = {teacher.id for teacher in inputs.eligible_teachers()}
    stale = "Nöbet takvimi veya yer bilgileri değişmiş. Taslağı yeniden üretip kontrol edin."
    if (
        not calendar or not places or not eligible
        or len(scheduled_weeks) != len(schedule.weeks) or calendar.keys() != scheduled_weeks.keys()
        or any(item.date not in active_dates for item in schedule.overrides)
    ):
        raise HTTPException(422, stale)

    for monday, rules in calendar.items():
        week = scheduled_weeks[monday]
        expected_dates = dict(rules)
        days = {day.date: day for day in week.days}
        if len(week.days) != len(days) or days.keys() != expected_dates.keys():
            raise HTTPException(422, stale)
        assigned = set()
        for current, rule in rules:
            day = days[current]
            if (
                day.weekday != rule.weekday or day.cancelled != (current in cancelled)
                or (day.start_time, day.end_time, day.deputy_principal, day.deputy_teacher_id)
                != (rule.start_time, rule.end_time, rule.deputy_principal, rule.deputy_teacher_id)
            ):
                raise HTTPException(422, f"{current:%d.%m.%Y}: {stale}")
            posts = {post.place_id: post for post in day.posts}
            expected_places = set() if day.cancelled else places.keys()
            if len(day.posts) != len(posts) or posts.keys() != expected_places:
                raise HTTPException(422, f"{current:%d.%m.%Y}: {stale}")
            for place_id, post in posts.items():
                place = places[place_id]
                if len(post.teachers) != place.required_on(day.weekday) or post.place_name != place.name:
                    raise HTTPException(422, f"{current:%d.%m.%Y} · {post.place_name}: {stale}")
                for assignment in post.teachers:
                    if assignment.id in assigned:
                        raise HTTPException(
                            422, f"{assignment.full_name} aynı haftada birden fazla nöbete atanmış."
                        )
                    assigned.add(assignment.id)
                    issue = destination_issue(
                        inputs.teachers.get(assignment.id), assignment.full_name,
                        term, day, post, rule, place, inputs,
                    )
                    if issue:
                        raise HTTPException(422, issue)
        active_count = sum(current not in cancelled for current in days)
        partial = active_count < len(inputs.days)
        if week.partial != partial or (not partial and assigned != eligible):
            raise HTTPException(
                422, f"{monday:%d.%m.%Y} haftasının öğretmen listesi güncel değil. Taslağı yeniden üretin."
            )


@router.post("/terms/{term_id}/duty-publications", dependencies=publish_access)
def publish_duty_schedule(term_id: int, data: PublishInput, db: Database) -> PublicationInfo:
    term = get_term(db, term_id, lock=True)
    draft = db.get(DutyDraft, term_id)
    if draft is None:
        raise HTTPException(404, "Önce bir nöbet taslağı oluşturun.")
    if draft.revision != data.revision:
        raise HTTPException(409, "Taslak değişmiş. Sayfayı yenileyip son taslağı kontrol edin.")
    latest = latest_duty_publication(db, term_id)
    if latest and latest.draft_revision == data.revision:
        return publication_info(latest)
    schedule = DutySchedule.model_validate(draft.schedule)
    if any(week.edit_revision for week in schedule.weeks):
        raise HTTPException(409, "Hafta bazında düzenlenen taslaklar Bu Haftayı Yayımla işlemiyle yayımlanır.")
    validate_publication(term, schedule, load_inputs(db, term_id))
    publication = DutyPublication(
        term_id=term_id,
        version=latest.version + 1 if latest else 1,
        draft_revision=draft.revision,
        term_name=term.name,
        published_at=datetime.now(UTC),
        schedule=schedule.model_dump(mode="json"),
    )
    db.add(publication)
    result = publication_info(publication)
    db.commit()
    return result


@router.get("/terms/{term_id}/duty-publications", dependencies=admin)
def duty_publication_history(term_id: int, db: Database, response: Response) -> list[PublicationInfo]:
    response.headers["Cache-Control"] = "no-store"
    get_term(db, term_id)
    query = (select(DutyPublication).where(DutyPublication.term_id == term_id)
             .order_by(DutyPublication.version.desc()))
    return [publication_info(row) for row in db.scalars(query)]


@router.get("/terms/{term_id}/duty-publications/{version}", dependencies=admin)
def duty_publication_version(
    term_id: int, version: int, db: Database, response: Response
) -> PublicationView:
    response.headers["Cache-Control"] = "no-store"
    published = db.get(DutyPublication, (term_id, version))
    if published is None:
        raise HTTPException(404, "Yayımlanmış sürüm bulunamadı.")
    return PublicationView(
        **publication_info(published).model_dump(), term_name=published.term_name, **published.schedule
    )


@router.get("/me/duty-schedules")
def personal_duty_schedules(user: CurrentUser, db: Database, response: Response) -> list[PersonalSchedule]:
    response.headers["Cache-Control"] = "no-store"
    if user.role != "teacher":
        raise HTTPException(403, "Bu görünüm öğretmen hesaplarına açıktır.")
    teacher_id = db.scalar(select(Teacher.id).where(Teacher.user_id == user.id))
    if teacher_id is None:
        return []
    latest = (
        select(DutyPublication.term_id, func.max(DutyPublication.version).label("version"))
        .group_by(DutyPublication.term_id).subquery()
    )
    query = (
        select(DutyPublication, SchoolTerm.start_date, SchoolTerm.end_date)
        .join(SchoolTerm, SchoolTerm.id == DutyPublication.term_id).join(latest, and_(
            DutyPublication.term_id == latest.c.term_id, DutyPublication.version == latest.c.version
        )).order_by(DutyPublication.published_at.desc())
    )
    result = []
    for published, start_date, end_date in db.execute(query):
        schedule = DutySchedule.model_validate(published.schedule)
        assignments = [
            PersonalDuty(
                date=day.date, place_name=post.place_name, start_time=day.start_time, end_time=day.end_time
            )
            for week in schedule.weeks for day in week.days for post in day.posts
            if not day.cancelled and any(teacher.id == teacher_id for teacher in post.teachers)
        ]
        assignments.extend(
            PersonalDuty(date=day.date, place_name="Nöbetçi Müdür Yardımcısı",
                         start_time=day.start_time, end_time=day.end_time)
            for week in schedule.weeks for day in week.days
            if not day.cancelled and day.deputy_teacher_id == teacher_id
        )
        assignments.sort(key=lambda assignment: assignment.date)
        show_chart = bool(schedule.weeks) and (
            schedule.reference_week or schedule.published_week_start is not None or schedule.withdrawn_week_start is not None
        )
        if assignments:
            result.append(PersonalSchedule(
                term_id=published.term_id, term_name=published.term_name,
                start_date=start_date, end_date=end_date,
                version=published.version, assignments=assignments,
                weekly_chart=[personal_duty_week(week, teacher_id) for week in schedule.weeks] if show_chart else [],
                duty_notes=schedule.duty_notes,
            ))
    return result
