from datetime import date, datetime, time

from sqlalchemy import CheckConstraint, DateTime, ForeignKey, ForeignKeyConstraint, Index, String, UniqueConstraint, false, text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column


class Base(DeclarativeBase):
    pass


class User(Base):
    __tablename__ = "users"
    __table_args__ = (
        CheckConstraint("role IN ('admin', 'teacher', 'staff')", name="ck_users_role"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    username: Mapped[str] = mapped_column(String(50), unique=True)
    password_hash: Mapped[str] = mapped_column(String(255))
    role: Mapped[str] = mapped_column(String(20))
    display_name: Mapped[str | None] = mapped_column(String(120))
    disabled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    temporary_password_expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


DEFAULT_TEACHER_WEEKLY_LIMIT = 30


class Teacher(Base):
    __tablename__ = "teachers"
    __table_args__ = (
        CheckConstraint(
            "max_weekly_lessons >= 0", name="ck_teachers_max_weekly_lessons"
        ),
        CheckConstraint("target_weekly_lessons >= 0", name="ck_teachers_target_weekly_lessons"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    full_name: Mapped[str] = mapped_column(String(120))
    branch: Mapped[str] = mapped_column(String(80))
    phone: Mapped[str | None] = mapped_column(String(20))
    max_weekly_lessons: Mapped[int | None] = mapped_column()
    target_weekly_lessons: Mapped[int | None] = mapped_column()
    generated_password_token: Mapped[str | None] = mapped_column(String(255))
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    duty_exempt: Mapped[bool] = mapped_column(default=False, server_default=false())
    is_deputy_principal: Mapped[bool] = mapped_column(default=False, server_default=false())
    user_id: Mapped[int | None] = mapped_column(
        ForeignKey("users.id"), unique=True
    )

    @property
    def eligible_for_regular_duty(self) -> bool:
        return not (self.duty_exempt or self.is_deputy_principal)


class AuthSession(Base):
    __tablename__ = "auth_sessions"

    token_hash: Mapped[str] = mapped_column(String(64), primary_key=True)
    user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), index=True
    )
    expires_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), index=True
    )


class AuthAttempt(Base):
    __tablename__ = "auth_attempts"

    key: Mapped[str] = mapped_column(String(64), primary_key=True)
    window_started_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), index=True)
    attempts: Mapped[int] = mapped_column()


class AuthAuditEvent(Base):
    __tablename__ = "auth_audit_events"

    id: Mapped[int] = mapped_column(primary_key=True)
    actor_id: Mapped[int] = mapped_column()
    occurred_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), index=True)
    action: Mapped[str] = mapped_column(String(40))
    affected_count: Mapped[int] = mapped_column()


class SchoolTerm(Base):
    __tablename__ = "school_terms"
    __table_args__ = (
        CheckConstraint(
            "end_date >= start_date", name="ck_school_terms_date_order"
        ),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(100))
    start_date: Mapped[date] = mapped_column()
    end_date: Mapped[date] = mapped_column()
    timetable_draft_revision_floor: Mapped[int] = mapped_column(server_default="0")


class LessonSlot(Base):
    __tablename__ = "lesson_slots"
    __table_args__ = (
        UniqueConstraint(
            "term_id", "weekday", "period_number", name="uq_lesson_slots_term_day_period"
        ),
        CheckConstraint("weekday BETWEEN 1 AND 7", name="ck_lesson_slots_weekday"),
        CheckConstraint("period_number >= 1", name="ck_lesson_slots_period_number"),
        CheckConstraint("end_time > start_time", name="ck_lesson_slots_time_order"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    term_id: Mapped[int] = mapped_column(ForeignKey("school_terms.id"))
    weekday: Mapped[int] = mapped_column()
    period_number: Mapped[int] = mapped_column()
    start_time: Mapped[time] = mapped_column()
    end_time: Mapped[time] = mapped_column()


class TeacherSlotPreference(Base):
    __tablename__ = "teacher_slot_preferences"
    __table_args__ = (
        CheckConstraint(
            "status IN ('preferred', 'unavailable')",
            name="ck_teacher_slot_preferences_status",
        ),
    )

    teacher_id: Mapped[int] = mapped_column(
        ForeignKey("teachers.id", ondelete="CASCADE"), primary_key=True
    )
    lesson_slot_id: Mapped[int] = mapped_column(
        ForeignKey("lesson_slots.id", ondelete="CASCADE"),
        primary_key=True,
        index=True,
    )
    status: Mapped[str] = mapped_column(String(16))


class TeacherDayPreference(Base):
    __tablename__ = "teacher_day_preferences"
    __table_args__ = (
        CheckConstraint("weekday BETWEEN 1 AND 7", name="ck_teacher_day_preferences_weekday"),
        CheckConstraint(
            "status IN ('preferred', 'required')",
            name="ck_teacher_day_preferences_status",
        ),
    )

    teacher_id: Mapped[int] = mapped_column(
        ForeignKey("teachers.id", ondelete="CASCADE"), primary_key=True
    )
    term_id: Mapped[int] = mapped_column(
        ForeignKey("school_terms.id", ondelete="CASCADE"), primary_key=True, index=True
    )
    weekday: Mapped[int] = mapped_column(primary_key=True)
    status: Mapped[str] = mapped_column(String(16))


class TeacherAvailabilityConfirmation(Base):
    __tablename__ = "teacher_availability_confirmations"

    teacher_id: Mapped[int] = mapped_column(
        ForeignKey("teachers.id", ondelete="CASCADE"), primary_key=True
    )
    term_id: Mapped[int] = mapped_column(
        ForeignKey("school_terms.id", ondelete="CASCADE"), primary_key=True
    )
    fingerprint: Mapped[str] = mapped_column(String(64))


class Section(Base):
    __tablename__ = "sections"
    __table_args__ = (
        UniqueConstraint("term_id", "name", name="uq_sections_term_name"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    term_id: Mapped[int] = mapped_column(ForeignKey("school_terms.id"))
    name: Mapped[str] = mapped_column(String(40))
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class SectionLesson(Base):
    __tablename__ = "section_lessons"
    __table_args__ = (
        UniqueConstraint("section_id", "name", name="uq_section_lessons_section_name"),
        CheckConstraint("weekly_hours >= 1", name="ck_section_lessons_weekly_hours"),
        CheckConstraint("daily_limit >= 1", name="ck_section_lessons_daily_limit"),
        CheckConstraint("teacher_id <> co_teacher_id", name="ck_section_lessons_distinct_teachers"),
        CheckConstraint("third_teacher_id <> teacher_id AND third_teacher_id <> co_teacher_id",
                        name="ck_section_lessons_distinct_third_teacher"),
        CheckConstraint(
            "max_block_size >= 1 AND max_block_size <= daily_limit AND max_block_size <= weekly_hours",
            name="ck_section_lessons_block_size",
        ),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    section_id: Mapped[int] = mapped_column(ForeignKey("sections.id", ondelete="CASCADE"))
    name: Mapped[str] = mapped_column(String(100))
    weekly_hours: Mapped[int] = mapped_column()
    daily_limit: Mapped[int] = mapped_column(default=2)
    max_block_size: Mapped[int] = mapped_column(default=1)
    teacher_id: Mapped[int | None] = mapped_column(
        ForeignKey("teachers.id", name="fk_section_lessons_teacher_id", ondelete="SET NULL"),
        index=True,
    )
    co_teacher_id: Mapped[int | None] = mapped_column(
        ForeignKey("teachers.id", name="fk_section_lessons_co_teacher_id", ondelete="SET NULL"),
        index=True,
    )
    third_teacher_id: Mapped[int | None] = mapped_column(
        ForeignKey("teachers.id", name="fk_section_lessons_third_teacher_id", ondelete="SET NULL"), index=True
    )

    @property
    def teacher_ids(self) -> tuple[int, ...]:
        return tuple(value for value in (self.teacher_id, self.co_teacher_id, self.third_teacher_id) if value is not None)


class DutyDay(Base):
    __tablename__ = "duty_days"
    __table_args__ = (
        CheckConstraint("weekday BETWEEN 1 AND 7", name="ck_duty_days_weekday"),
        CheckConstraint("end_time > start_time", name="ck_duty_days_time_order"),
    )

    term_id: Mapped[int] = mapped_column(
        ForeignKey("school_terms.id", ondelete="CASCADE"), primary_key=True
    )
    weekday: Mapped[int] = mapped_column(primary_key=True)
    start_time: Mapped[time] = mapped_column()
    end_time: Mapped[time] = mapped_column()
    deputy_principal: Mapped[str | None] = mapped_column(String(120))
    deputy_teacher_id: Mapped[int | None] = mapped_column(
        ForeignKey("teachers.id", name="fk_duty_days_deputy_teacher", ondelete="SET NULL")
    )


class DutyPlace(Base):
    __tablename__ = "duty_places"
    __table_args__ = (
        UniqueConstraint("term_id", "name", name="uq_duty_places_term_name"),
        CheckConstraint("required_teachers >= 1", name="ck_duty_places_required_teachers"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    term_id: Mapped[int] = mapped_column(
        ForeignKey("school_terms.id", ondelete="CASCADE"), index=True
    )
    name: Mapped[str] = mapped_column(String(100))
    required_teachers: Mapped[int] = mapped_column()
    weekday_requirements: Mapped[dict[str, int]] = mapped_column(JSONB, default=dict, server_default="{}")


class DutyPlaceExclusion(Base):
    __tablename__ = "duty_place_exclusions"

    place_id: Mapped[int] = mapped_column(
        ForeignKey("duty_places.id", ondelete="CASCADE"), primary_key=True
    )
    teacher_id: Mapped[int] = mapped_column(
        ForeignKey("teachers.id", ondelete="CASCADE"), primary_key=True, index=True
    )


class TeacherDutyWeekday(Base):
    __tablename__ = "teacher_duty_weekdays"
    __table_args__ = (CheckConstraint("weekday BETWEEN 1 AND 7", name="ck_teacher_duty_weekdays_weekday"),)

    term_id: Mapped[int] = mapped_column(ForeignKey("school_terms.id", ondelete="CASCADE"), primary_key=True)
    teacher_id: Mapped[int] = mapped_column(ForeignKey("teachers.id", ondelete="CASCADE"), primary_key=True, index=True)
    weekday: Mapped[int] = mapped_column(primary_key=True)


class DutyCountAdjustment(Base):
    __tablename__ = "duty_count_adjustments"

    term_id: Mapped[int] = mapped_column(
        ForeignKey("school_terms.id", ondelete="CASCADE"), primary_key=True
    )
    teacher_id: Mapped[int] = mapped_column(
        ForeignKey("teachers.id", ondelete="CASCADE"), primary_key=True
    )
    adjustment: Mapped[int] = mapped_column()
    place_adjustments: Mapped[dict[str, int]] = mapped_column(JSONB, default=dict, server_default="{}")


class DutyDraft(Base):
    __tablename__ = "duty_drafts"

    term_id: Mapped[int] = mapped_column(
        ForeignKey("school_terms.id", ondelete="CASCADE"), primary_key=True
    )
    generated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    schedule: Mapped[dict] = mapped_column(JSONB)
    revision: Mapped[int] = mapped_column(default=1, server_default="1")


class DutyPublication(Base):
    __tablename__ = "duty_publications"
    __table_args__ = (
        UniqueConstraint("term_id", "draft_revision", name="uq_duty_publications_draft_revision"),
    )

    term_id: Mapped[int] = mapped_column(
        ForeignKey("school_terms.id", ondelete="CASCADE"), primary_key=True
    )
    version: Mapped[int] = mapped_column(primary_key=True)
    draft_revision: Mapped[int] = mapped_column()
    term_name: Mapped[str] = mapped_column(String(100))
    published_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    schedule: Mapped[dict] = mapped_column(JSONB)


class TimetableDraft(Base):
    __tablename__ = "timetable_drafts"

    term_id: Mapped[int] = mapped_column(
        ForeignKey("school_terms.id", ondelete="CASCADE"), primary_key=True
    )
    generated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    schedule: Mapped[dict] = mapped_column(JSONB)
    revision: Mapped[int] = mapped_column(default=1, server_default="1")
    edited_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class TimetablePublication(Base):
    __tablename__ = "timetable_publications"
    __table_args__ = (
        UniqueConstraint("term_id", "draft_revision", name="uq_timetable_publications_draft_revision"),
    )

    term_id: Mapped[int] = mapped_column(
        ForeignKey("school_terms.id", ondelete="CASCADE"), primary_key=True
    )
    version: Mapped[int] = mapped_column(primary_key=True)
    draft_revision: Mapped[int] = mapped_column()
    term_name: Mapped[str] = mapped_column(String(100))
    published_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    schedule: Mapped[dict] = mapped_column(JSONB)


class LessonCoverage(Base):
    __tablename__ = "lesson_coverages"
    __table_args__ = (
        ForeignKeyConstraint(
            ["term_id", "timetable_version"],
            ["timetable_publications.term_id", "timetable_publications.version"],
            ondelete="CASCADE",
        ),
        Index(
            "uq_lesson_coverages_section_period_teacher", "term_id", "lesson_date", "section_id",
            "period_number", "original_teacher_id",
            unique=True, postgresql_where=text("deleted_at IS NULL"),
        ),
        CheckConstraint("end_time > start_time", name="ck_lesson_coverages_time_order"),
        CheckConstraint("period_number >= 1", name="ck_lesson_coverages_period_number"),
        CheckConstraint("status IN ('pending', 'assigned', 'cancelled')", name="ck_lesson_coverages_status"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    term_id: Mapped[int] = mapped_column()
    timetable_version: Mapped[int] = mapped_column()
    lesson_date: Mapped[date] = mapped_column()
    section_id: Mapped[int] = mapped_column()
    section_name: Mapped[str] = mapped_column(String(40))
    lesson_id: Mapped[int] = mapped_column()
    lesson_name: Mapped[str] = mapped_column(String(100))
    original_teacher_id: Mapped[int] = mapped_column()
    original_teacher_name: Mapped[str] = mapped_column(String(120))
    absence_reason: Mapped[str | None] = mapped_column(String(40))
    absence_note: Mapped[str | None] = mapped_column(String(500))
    whole_day_absence: Mapped[bool] = mapped_column(default=False, server_default=text("false"))
    period_number: Mapped[int] = mapped_column()
    start_time: Mapped[time] = mapped_column()
    end_time: Mapped[time] = mapped_column()
    status: Mapped[str] = mapped_column(String(12), default="pending", server_default="pending")
    reported_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    assigned_teacher_id: Mapped[int | None] = mapped_column(
        ForeignKey("teachers.id", name="fk_lesson_coverages_assigned_teacher"),
        index=True,
    )
    revision: Mapped[int] = mapped_column(default=1, server_default="1")


class DailyCoverageReport(Base):
    __tablename__ = "daily_coverage_reports"

    term_id: Mapped[int] = mapped_column(ForeignKey("school_terms.id", ondelete="CASCADE"), primary_key=True)
    lesson_date: Mapped[date] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(100))
    saved_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    rows: Mapped[list[list[str]]] = mapped_column(JSONB)
    assigned_teacher_counts: Mapped[dict[str, int]] = mapped_column(JSONB, default=dict, server_default="{}")
