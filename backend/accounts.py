import os
from datetime import datetime, timedelta, timezone
from hashlib import sha256
from pathlib import Path
from secrets import token_urlsafe
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Header, HTTPException, Request, Response
from cryptography.fernet import Fernet, InvalidToken
from pydantic import BaseModel, Field, SecretStr, StringConstraints
from sqlalchemy import delete, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, load_only

from auth_guardrails import audit_auth_action, limit_auth_attempt
from database import PRODUCTION, get_db
from models import DEFAULT_TEACHER_WEEKLY_LIMIT, AuthSession, LessonCoverage, SectionLesson, Teacher, User
from security import hash_password, verify_password
from teacher_workload import check_teacher_limit


COOKIE_NAME = "lise_session"
COOKIE_PATH = "/api"
AccountRole = Literal["admin", "teacher", "staff"]
SESSION_LIFETIME = timedelta(hours=8)
TEMPORARY_PASSWORD_LIFETIME = timedelta(days=7)
SECURE_COOKIE = os.environ.get("SESSION_COOKIE_SECURE", "false").lower() == "true"
UNKNOWN_USER_HASH = hash_password(token_urlsafe(32))
Database = Annotated[Session, Depends(get_db)]

router = APIRouter(prefix="/api")


class LoginInput(BaseModel):
    username: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=50)]
    password: SecretStr = Field(min_length=1, max_length=128)


class NewAccount(LoginInput):
    username: Annotated[str, StringConstraints(strip_whitespace=True, min_length=3, max_length=50)]
    password: SecretStr = Field(min_length=12, max_length=128)


class TeacherAccountInput(BaseModel):
    username: Annotated[str, StringConstraints(strip_whitespace=True, min_length=3, max_length=50)]
    password: SecretStr | None = Field(default=None, min_length=12, max_length=128)


class NewTeacher(TeacherAccountInput):
    full_name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]
    branch: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]
    phone: Annotated[str, StringConstraints(strip_whitespace=True, max_length=20)] | None = None
    target_weekly_lessons: int | None = Field(default=None, ge=0, le=2_147_483_647)
    max_weekly_lessons: int | None = Field(default=None, ge=0, le=2_147_483_647)
    is_deputy_principal: bool = False


class AdminPasswordConfirmation(BaseModel):
    admin_password: SecretStr = Field(min_length=1, max_length=128)


class UsernameUpdate(AdminPasswordConfirmation):
    username: Annotated[str, StringConstraints(strip_whitespace=True, min_length=3, max_length=50)]


class ResetTeacherPassword(AdminPasswordConfirmation):
    password: SecretStr | None = Field(default=None, min_length=12, max_length=128)


class ChangeTeacherPassword(BaseModel):
    current_password: SecretStr = Field(min_length=1, max_length=128)
    new_password: SecretStr = Field(min_length=12, max_length=128)


class AccountView(BaseModel):
    username: str
    role: AccountRole
    full_name: str | None = None
    password_change_required: bool = False


class TeacherView(BaseModel):
    id: int
    full_name: str
    branch: str
    phone: str | None
    username: str | None
    max_weekly_lessons: int | None
    target_weekly_lessons: int | None
    duty_exempt: bool
    is_deputy_principal: bool


class TeacherCredentials(TeacherView):
    temporary_password: str | None


class TeacherWorkloadUpdate(BaseModel):
    max_weekly_lessons: int | None = Field(ge=0, le=2_147_483_647)
    target_weekly_lessons: int | None = Field(default=None, ge=0, le=2_147_483_647)


class TeacherUpdate(TeacherWorkloadUpdate):
    full_name: Annotated[
        str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)
    ]
    branch: Annotated[
        str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)
    ]
    phone: Annotated[str, StringConstraints(strip_whitespace=True, max_length=20)] | None
    duty_exempt: bool
    is_deputy_principal: bool | None = None


class TeacherDutyStatusUpdate(BaseModel):
    status: Literal["included", "exempt", "deputy"]

def require_app_header(
    x_lise_request: Annotated[str | None, Header()] = None,
) -> None:
    # Cross-origin HTML forms cannot send this header.
    if x_lise_request != "1":
        raise HTTPException(status_code=403, detail="İstek doğrulanamadı.")


def digest_token(token: str) -> str:
    return sha256(token.encode("utf-8")).hexdigest()


def get_current_user(request: Request, db: Database) -> User:
    token = request.cookies.get(COOKIE_NAME)
    if token:
        user = db.scalar(
            select(User)
            .join(AuthSession, AuthSession.user_id == User.id)
            .where(
                AuthSession.token_hash == digest_token(token),
                AuthSession.expires_at > datetime.now(timezone.utc),
                User.disabled_at.is_(None),
            )
        )
        if user is not None:
            if user.temporary_password_expires_at is not None:
                if user.temporary_password_expires_at <= datetime.now(timezone.utc):
                    raise HTTPException(401, "Geçici parolanın süresi doldu. İdareden yeni parola isteyin.")
                if request.url.path not in {"/api/auth/me", "/api/auth/change-password"}:
                    raise HTTPException(403, "Devam etmek için önce kendi parolanızı belirleyin.")
            return user
    raise HTTPException(status_code=401, detail="Lütfen giriş yapın.")


CurrentUser = Annotated[User, Depends(get_current_user)]


def require_admin(user: CurrentUser) -> User:
    if user.role != "admin":
        raise HTTPException(status_code=403, detail="Bu işlem için yönetici yetkisi gerekir.")
    return user


def require_management(user: CurrentUser) -> User:
    if user.role not in {"admin", "staff"}:
        raise HTTPException(403, "Bu işlem için idare yetkisi gerekir.")
    return user


AdminUser = Annotated[User, Depends(require_admin)]
ManagementUser = Annotated[User, Depends(require_management)]
admin_access = [Depends(require_admin)]
management_access = [Depends(require_management)]
app_request = [Depends(require_app_header)]


def confirm_admin_password(db: Session, request: Request, admin: User, password: SecretStr) -> None:
    limit_auth_attempt(db, request, "admin-confirmation", admin.username)
    if not verify_password(password.get_secret_value(), admin.password_hash):
        raise HTTPException(403, "Yönetici parolası doğrulanamadı.")


def account_view(user: User, db: Session) -> AccountView:
    full_name = user.display_name
    if user.role == "teacher":
        full_name = db.scalar(select(Teacher.full_name).where(Teacher.user_id == user.id))
    return AccountView(username=user.username, role=user.role, full_name=full_name,
                       password_change_required=user.temporary_password_expires_at is not None)


@router.post("/auth/login", dependencies=app_request)
def login(data: LoginInput, request: Request, response: Response, db: Database) -> AccountView:
    limit_auth_attempt(db, request, "login", data.username)
    user = db.scalar(select(User).where(User.username == data.username))
    stored_hash = user.password_hash if user is not None else UNKNOWN_USER_HASH
    valid = verify_password(data.password.get_secret_value(), stored_hash)
    if user is None or not valid:
        raise HTTPException(status_code=401, detail="Kullanıcı adı veya parola yanlış.")

    # Serialize session creation with an administrator's password reset.
    user = db.get(User, user.id, with_for_update=True, populate_existing=True)
    if user is None or user.disabled_at is not None or user.password_hash != stored_hash:
        raise HTTPException(status_code=401, detail="Kullanıcı adı veya parola yanlış.")

    now = datetime.now(timezone.utc)
    temporary_expiry = user.temporary_password_expires_at
    if temporary_expiry is not None and temporary_expiry <= now:
        raise HTTPException(401, "Geçici parolanın süresi doldu. İdareden yeni parola isteyin.")
    db.execute(delete(AuthSession).where(AuthSession.expires_at <= now))
    previous_token = request.cookies.get(COOKIE_NAME)
    if previous_token:
        db.execute(
            delete(AuthSession).where(AuthSession.token_hash == digest_token(previous_token))
        )
    token = token_urlsafe(32)
    db.add(
        AuthSession(
            token_hash=digest_token(token), user_id=user.id,
            expires_at=min(now + SESSION_LIFETIME, temporary_expiry) if temporary_expiry else now + SESSION_LIFETIME,
        )
    )
    result = account_view(user, db)
    db.commit()
    response.set_cookie(
        COOKIE_NAME,
        token,
        max_age=int(SESSION_LIFETIME.total_seconds()),
        path=COOKIE_PATH,
        secure=SECURE_COOKIE,
        httponly=True,
        samesite="lax",
    )
    response.headers["Cache-Control"] = "no-store"
    return result


@router.post("/auth/logout", status_code=204, dependencies=app_request)
def logout(request: Request, db: Database) -> Response:
    token = request.cookies.get(COOKIE_NAME)
    if token:
        db.execute(delete(AuthSession).where(AuthSession.token_hash == digest_token(token)))
        db.commit()
    response = Response(status_code=204)
    response.delete_cookie(
        COOKIE_NAME, path=COOKIE_PATH, secure=SECURE_COOKIE, httponly=True, samesite="lax"
    )
    return response


@router.get("/auth/me")
def current_account(user: CurrentUser, response: Response, db: Database) -> AccountView:
    response.headers["Cache-Control"] = "no-store"
    return account_view(user, db)


@router.post("/auth/change-password", status_code=204, dependencies=app_request)
def change_teacher_password(
    data: ChangeTeacherPassword, request: Request, user: CurrentUser, db: Database,
) -> Response:
    if user.role not in {"teacher", "staff"}:
        raise HTTPException(403, "Bu işlem öğretmen ve idari personel hesaplarına açıktır.")
    user_id = user.id
    limit_auth_attempt(db, request, "change-password", user.username)
    teacher = (db.scalar(select(Teacher).where(Teacher.user_id == user_id).with_for_update())
               if user.role == "teacher" else None)
    current = db.get(User, user_id, with_for_update=True, populate_existing=True)
    token = request.cookies.get(COOKIE_NAME)
    session = db.get(AuthSession, digest_token(token)) if token else None
    now = datetime.now(timezone.utc)
    if (current is None or current.disabled_at is not None or session is None
            or session.user_id != user_id or session.expires_at <= now):
        raise HTTPException(401, "Lütfen tekrar giriş yapın.")
    if current.temporary_password_expires_at is not None and current.temporary_password_expires_at <= now:
        raise HTTPException(401, "Geçici parolanın süresi doldu. İdareden yeni parola isteyin.")
    previous, new = data.current_password.get_secret_value(), data.new_password.get_secret_value()
    if not verify_password(previous, current.password_hash):
        raise HTTPException(403, "Mevcut parola doğrulanamadı.")
    if new == previous:
        raise HTTPException(422, "Yeni parola mevcut paroladan farklı olmalı.")
    current.password_hash = hash_password(new)
    current.temporary_password_expires_at = None
    if teacher:
        teacher.generated_password_token = None
    db.execute(delete(AuthSession).where(AuthSession.user_id == user_id))
    audit_auth_action(db, user_id, f"{user.role}_password_changed", 1)
    db.commit()
    response = Response(status_code=204, headers={"Cache-Control": "no-store"})
    response.delete_cookie(COOKIE_NAME, path=COOKIE_PATH, secure=SECURE_COOKIE, httponly=True, samesite="lax")
    return response


def teacher_view(teacher: Teacher, username: str | None) -> TeacherView:
    return TeacherView(
        id=teacher.id,
        full_name=teacher.full_name,
        branch=teacher.branch,
        phone=teacher.phone,
        username=username,
        max_weekly_lessons=teacher.max_weekly_lessons,
        target_weekly_lessons=teacher.target_weekly_lessons,
        duty_exempt=teacher.duty_exempt,
        is_deputy_principal=teacher.is_deputy_principal,
    )


@router.get("/teachers", dependencies=management_access)
def list_teachers(db: Database, response: Response) -> list[TeacherView]:
    response.headers["Cache-Control"] = "no-store"
    return teacher_profiles(db)


def teacher_profiles(db: Database, *, in_trash: bool = False) -> list[TeacherView]:
    rows = db.execute(
        select(Teacher, User.username)
        .options(load_only(
            Teacher.id, Teacher.full_name, Teacher.branch, Teacher.phone,
            Teacher.max_weekly_lessons, Teacher.target_weekly_lessons, Teacher.duty_exempt, Teacher.is_deputy_principal,
            raiseload=True,
        ))
        .outerjoin(User, Teacher.user_id == User.id)
        .where(Teacher.deleted_at.is_not(None) if in_trash else Teacher.deleted_at.is_(None))
        .order_by(Teacher.full_name, Teacher.id)
    )
    return [teacher_view(teacher, username) for teacher, username in rows]


def add_user(db: Session, data: NewAccount, role: AccountRole) -> User:
    user = User(
        username=data.username,
        password_hash=hash_password(data.password.get_secret_value()),
        role=role,
    )
    db.add(user)
    db.flush()
    return user


def duplicate_username(error: IntegrityError) -> bool:
    return getattr(error.orig, "sqlstate", None) == "23505"


def update_username(db: Session, user: User, username: str, actor: User) -> None:
    if user.username == username:
        return
    user.username = username
    try:
        db.flush()
    except IntegrityError as error:
        db.rollback()
        if duplicate_username(error):
            raise HTTPException(409, "Bu kullanıcı adı zaten kullanılıyor.") from error
        raise
    audit_auth_action(db, actor.id, f"{user.role}_username_updated", 1)


@router.put("/auth/username", dependencies=app_request)
def update_admin_username(data: UsernameUpdate, request: Request, admin: AdminUser, db: Database) -> AccountView:
    confirm_admin_password(db, request, admin, data.admin_password)
    db.refresh(admin, with_for_update=True)
    update_username(db, admin, data.username, admin)
    result = account_view(admin, db)
    db.commit()
    return result


def add_teacher_user(db: Session, data: NewAccount) -> User:
    try:
        return add_user(db, data, "teacher")
    except IntegrityError as error:
        db.rollback()
        if duplicate_username(error):
            raise HTTPException(status_code=409, detail="Bu kullanıcı adı zaten kullanılıyor.") from error
        raise


def provision_teacher_user(db: Session, data: TeacherAccountInput) -> tuple[User, str | None]:
    generated = token_urlsafe(18) if data.password is None else None
    account = NewAccount(username=data.username, password=data.password if generated is None else generated)
    user = add_teacher_user(db, account)
    user.temporary_password_expires_at = datetime.now(timezone.utc) + TEMPORARY_PASSWORD_LIFETIME
    return user, generated


def credential_view(teacher: Teacher, username: str, generated: str | None) -> TeacherCredentials:
    return TeacherCredentials(**teacher_view(teacher, username).model_dump(), temporary_password=generated)


def teacher_password_cipher() -> Fernet:
    try:
        key_path = os.environ.get("TEACHER_PASSWORD_KEY_FILE")
        if PRODUCTION and not key_path:
            raise ValueError("Production requires a key file")
        key = Path(key_path).read_bytes().strip() if key_path else os.environ["TEACHER_PASSWORD_KEY"].encode("ascii")
        return Fernet(key)
    except (KeyError, OSError, ValueError) as error:
        raise HTTPException(503, "Geçici parola saklama anahtarı yapılandırılmamış.") from error


def validate_production_security() -> None:
    if not PRODUCTION:
        return
    if not SECURE_COOKIE:
        raise RuntimeError("Production requires SESSION_COOKIE_SECURE=true.")
    try:
        teacher_password_cipher()
    except HTTPException as error:
        raise RuntimeError("Production requires a valid TEACHER_PASSWORD_KEY_FILE.") from error


def encrypted_teacher_password(password: str | None) -> str | None:
    return teacher_password_cipher().encrypt(password.encode()).decode("ascii") if password else None


@router.post("/teachers/generated-passwords", dependencies=app_request)
def read_generated_passwords(
    data: AdminPasswordConfirmation, request: Request, admin: AdminUser, db: Database, response: Response,
) -> list[TeacherCredentials]:
    confirm_admin_password(db, request, admin, data.admin_password)
    response.headers["Cache-Control"] = "no-store"
    result = generated_teacher_credentials(db)
    audit_auth_action(db, admin.id, "teacher_passwords_viewed", len(result))
    db.commit()
    return result


def generated_teacher_credentials(db: Database) -> list[TeacherCredentials]:
    now = datetime.now(timezone.utc)
    rows = db.execute(
        select(Teacher, User.username).join(User, Teacher.user_id == User.id)
        .where(User.role == "teacher", Teacher.deleted_at.is_(None), Teacher.generated_password_token.is_not(None),
               or_(User.temporary_password_expires_at.is_(None), User.temporary_password_expires_at > now))
        .order_by(Teacher.full_name, Teacher.id)
    ).all()
    if not rows:
        return []
    cipher = teacher_password_cipher()
    result = []
    for teacher, username in rows:
        try:
            password = cipher.decrypt(teacher.generated_password_token.encode("ascii")).decode()
        except InvalidToken as error:
            raise HTTPException(503, "Geçici parola anahtarı kayıtlarla eşleşmiyor.") from error
        result.append(credential_view(teacher, username, password))
    return result


def validate_target(target: int | None, limit: int | None) -> None:
    if target is not None and limit is not None and target > limit:
        raise HTTPException(422, "Haftalık ders hedefi, haftalık üst sınırı aşamaz.")


def add_teacher_profile(data: NewTeacher, db: Session, *, reveal_password: bool = False) -> TeacherCredentials:
    limit = data.max_weekly_lessons if data.max_weekly_lessons is not None else DEFAULT_TEACHER_WEEKLY_LIMIT
    validate_target(data.target_weekly_lessons, limit)
    user, generated = provision_teacher_user(db, data)
    teacher = Teacher(
        full_name=data.full_name,
        branch=data.branch,
        phone=data.phone or None,
        target_weekly_lessons=data.target_weekly_lessons,
        max_weekly_lessons=limit,
        is_deputy_principal=data.is_deputy_principal,
        generated_password_token=encrypted_teacher_password(generated),
        user_id=user.id,
    )
    db.add(teacher)
    db.flush()
    return credential_view(teacher, user.username, generated if reveal_password else None)


@router.post("/teachers", status_code=201, dependencies=app_request)
def create_teacher(data: NewTeacher, actor: ManagementUser, db: Database, response: Response) -> TeacherCredentials:
    response.headers["Cache-Control"] = "no-store"
    result = add_teacher_profile(data, db, reveal_password=actor.role == "staff")
    audit_auth_action(db, actor.id, "teacher_account_created", 1)
    db.commit()
    return result


@router.post("/teachers/{teacher_id}/account", status_code=201, dependencies=app_request)
def link_teacher_account(
    teacher_id: int, data: TeacherAccountInput, actor: ManagementUser, db: Database, response: Response,
) -> TeacherCredentials:
    teacher = db.get(Teacher, teacher_id, with_for_update=True)
    if teacher is None or teacher.deleted_at is not None:
        raise HTTPException(status_code=404, detail="Öğretmen bulunamadı.")
    if teacher.user_id is not None:
        raise HTTPException(status_code=409, detail="Bu öğretmenin zaten bir hesabı var.")

    user, generated = provision_teacher_user(db, data)
    teacher.user_id = user.id
    teacher.generated_password_token = encrypted_teacher_password(generated)
    result = credential_view(teacher, user.username, generated if actor.role == "staff" else None)
    response.headers["Cache-Control"] = "no-store"
    audit_auth_action(db, actor.id, "teacher_account_linked", 1)
    db.commit()
    return result


@router.put("/teachers/{teacher_id}/password", dependencies=app_request)
def reset_teacher_password(
    teacher_id: int, data: ResetTeacherPassword, request: Request, admin: AdminUser, db: Database, response: Response,
) -> TeacherView:
    confirm_admin_password(db, request, admin, data.admin_password)
    teacher = db.get(Teacher, teacher_id, with_for_update=True)
    user = db.get(User, teacher.user_id, with_for_update=True) if teacher and teacher.deleted_at is None and teacher.user_id else None
    if user is None or user.role != "teacher":
        raise HTTPException(404, "Öğretmenin bağlı hesabı bulunamadı.")
    generated = token_urlsafe(18) if data.password is None else None
    new_password = data.password.get_secret_value() if data.password is not None else generated
    user.password_hash = hash_password(new_password)
    user.temporary_password_expires_at = datetime.now(timezone.utc) + TEMPORARY_PASSWORD_LIFETIME
    teacher.generated_password_token = encrypted_teacher_password(generated)
    db.execute(delete(AuthSession).where(AuthSession.user_id == user.id))
    result = teacher_view(teacher, user.username)
    response.headers["Cache-Control"] = "no-store"
    audit_auth_action(db, admin.id, "teacher_password_reset", 1)
    db.commit()
    return result


class BulkTeacherPasswordReset(AdminPasswordConfirmation):
    confirmed: Literal[True]
    expected_count: int = Field(ge=1)


class BulkTeacherPasswordResetResult(BaseModel):
    updated_count: int


@router.post("/teachers/generated-passwords/reset-all", dependencies=app_request)
def reset_all_teacher_passwords(
    data: BulkTeacherPasswordReset, request: Request, admin: AdminUser, db: Database, response: Response,
) -> BulkTeacherPasswordResetResult:
    confirm_admin_password(db, request, admin, data.admin_password)
    response.headers["Cache-Control"] = "no-store"
    teachers = list(db.scalars(
        select(Teacher).join(User, Teacher.user_id == User.id)
        .where(User.role == "teacher", Teacher.deleted_at.is_(None)).order_by(Teacher.id).with_for_update(of=Teacher)
    ))
    if len(teachers) != data.expected_count:
        raise HTTPException(409, "Öğretmen hesabı sayısı değişti. Listeyi yenileyip yeniden onaylayın.")

    users = {
        user.id: user for user in db.scalars(
            select(User).where(User.id.in_([teacher.user_id for teacher in teachers]), User.role == "teacher")
            .order_by(User.id).with_for_update()
        )
    }
    cipher = teacher_password_cipher()
    expiration = datetime.now(timezone.utc) + TEMPORARY_PASSWORD_LIFETIME
    for teacher in teachers:
        user = users[teacher.user_id]
        password = token_urlsafe(18)
        user.password_hash = hash_password(password)
        user.temporary_password_expires_at = expiration
        teacher.generated_password_token = cipher.encrypt(password.encode()).decode("ascii")

    db.execute(delete(AuthSession).where(AuthSession.user_id.in_(users)))
    audit_auth_action(db, admin.id, "teacher_passwords_bulk_reset", len(teachers))
    db.commit()
    return BulkTeacherPasswordResetResult(updated_count=len(teachers))


@router.put(
    "/teachers/{teacher_id}",
    dependencies=management_access + app_request,
)
def update_teacher(
    teacher_id: int, data: TeacherUpdate, db: Database
) -> TeacherView:
    teacher = lock_active_teacher(db, teacher_id)
    apply_teacher_workload(db, teacher, data)
    teacher.full_name = data.full_name
    teacher.branch = data.branch
    teacher.phone = data.phone or None
    teacher.duty_exempt = data.duty_exempt
    if data.is_deputy_principal is not None:
        teacher.is_deputy_principal = data.is_deputy_principal

    return save_teacher_profile(db, teacher)


def lock_active_teacher(db: Session, teacher_id: int) -> Teacher:
    teacher = db.get(Teacher, teacher_id, with_for_update=True)
    if teacher is None or teacher.deleted_at is not None:
        raise HTTPException(404, "Öğretmen bulunamadı.")
    return teacher


def apply_teacher_workload(db: Session, teacher: Teacher, data: TeacherWorkloadUpdate) -> None:
    target = data.target_weekly_lessons if "target_weekly_lessons" in data.model_fields_set else teacher.target_weekly_lessons
    validate_target(target, data.max_weekly_lessons)
    check_teacher_limit(db, teacher.id, data.max_weekly_lessons)
    teacher.max_weekly_lessons = data.max_weekly_lessons
    teacher.target_weekly_lessons = target


def save_teacher_profile(db: Session, teacher: Teacher) -> TeacherView:
    user = db.get(User, teacher.user_id) if teacher.user_id is not None else None
    result = teacher_view(teacher, user.username if user is not None else None)
    db.commit()
    return result


@router.put("/teachers/{teacher_id}/workload", dependencies=management_access + app_request)
def update_teacher_workload(teacher_id: int, data: TeacherWorkloadUpdate, db: Database) -> TeacherView:
    teacher = lock_active_teacher(db, teacher_id)
    apply_teacher_workload(db, teacher, data)
    return save_teacher_profile(db, teacher)


@router.put("/teachers/{teacher_id}/duty-status", dependencies=management_access + app_request)
def update_teacher_duty_status(teacher_id: int, data: TeacherDutyStatusUpdate, db: Database) -> TeacherView:
    teacher = lock_active_teacher(db, teacher_id)
    teacher.duty_exempt = data.status == "exempt"
    teacher.is_deputy_principal = data.status == "deputy"
    return save_teacher_profile(db, teacher)


@router.put("/teachers/{teacher_id}/username", dependencies=app_request)
def update_teacher_username(
    teacher_id: int, data: UsernameUpdate, request: Request, admin: AdminUser, db: Database,
) -> TeacherView:
    confirm_admin_password(db, request, admin, data.admin_password)
    teacher = lock_active_teacher(db, teacher_id)
    user = db.get(User, teacher.user_id, with_for_update=True) if teacher.user_id is not None else None
    if user is None or user.role != "teacher":
        raise HTTPException(404, "Öğretmenin giriş hesabı bulunamadı.")
    update_username(db, user, data.username, admin)
    return save_teacher_profile(db, teacher)


@router.get("/teachers/trash", dependencies=admin_access)
def list_teacher_trash(db: Database, response: Response) -> list[TeacherView]:
    response.headers["Cache-Control"] = "no-store"
    return teacher_profiles(db, in_trash=True)


def ensure_teachers_unassigned(db: Session, teachers: list[Teacher]) -> None:
    ids = [teacher.id for teacher in teachers]
    assigned = db.execute(select(SectionLesson.teacher_id, SectionLesson.co_teacher_id, SectionLesson.third_teacher_id)
                          .where(or_(SectionLesson.teacher_id.in_(ids), SectionLesson.co_teacher_id.in_(ids),
                                     SectionLesson.third_teacher_id.in_(ids)))).all()
    assigned_ids = {teacher_id for lesson in assigned for teacher_id in lesson if teacher_id is not None}
    coverage_ids = set(db.scalars(select(LessonCoverage.assigned_teacher_id).where(
        LessonCoverage.assigned_teacher_id.in_(ids)
    )))
    for teacher in teachers:
        if teacher.id in assigned_ids:
            raise HTTPException(409, f"{teacher.full_name} için önce ders atamalarını kaldırın. Çöp kutusundaki şubeleri de kontrol edin.")
        if teacher.id in coverage_ids:
            raise HTTPException(409, f"{teacher.full_name} adına bağlı boş ders görevlendirmesi var.")


def move_teachers_to_trash(db: Session, teachers: list[Teacher]) -> None:
    ensure_teachers_unassigned(db, teachers)
    now = datetime.now(timezone.utc)
    for teacher in teachers:
        teacher.deleted_at = now
    user_ids = [teacher.user_id for teacher in teachers if teacher.user_id is not None]
    users = list(db.scalars(select(User).where(User.id.in_(user_ids), User.role == "teacher")
                            .order_by(User.id).with_for_update()))
    for user in users:
        user.disabled_at = now
    db.execute(delete(AuthSession).where(AuthSession.user_id.in_([user.id for user in users])))
    db.commit()


class TrashTeacherSelection(BaseModel):
    teacher_ids: list[int] = Field(min_length=1)


@router.post("/teachers/trash/empty", status_code=204, dependencies=app_request)
def empty_teacher_trash(data: TrashTeacherSelection, admin: AdminUser, db: Database) -> Response:
    teachers = list(db.scalars(select(Teacher).where(Teacher.deleted_at.is_not(None))
                               .order_by(Teacher.id).with_for_update()))
    if {teacher.id for teacher in teachers} != set(data.teacher_ids):
        raise HTTPException(409, "Çöp kutusu değişti. Güncel listeyi kontrol edip yeniden deneyin.")
    ensure_teachers_unassigned(db, teachers)
    user_ids = [teacher.user_id for teacher in teachers if teacher.user_id is not None]
    for teacher in teachers:
        db.delete(teacher)
    db.flush()
    db.execute(delete(User).where(User.id.in_(user_ids), User.role == "teacher"))
    audit_auth_action(db, admin.id, "teacher_trash_emptied", len(teachers))
    db.commit()
    return Response(status_code=204)


@router.post("/teachers/trash/all", status_code=204, dependencies=admin_access + app_request)
def trash_all_teachers(data: TrashTeacherSelection, db: Database) -> Response:
    teachers = list(db.scalars(select(Teacher).where(Teacher.deleted_at.is_(None))
                               .order_by(Teacher.id).with_for_update()))
    if {teacher.id for teacher in teachers} != set(data.teacher_ids):
        raise HTTPException(409, "Öğretmen listesi değişti. Sayfayı yenileyip yeniden deneyin.")
    move_teachers_to_trash(db, teachers)
    return Response(status_code=204)


@router.delete("/teachers/{teacher_id}", status_code=204, dependencies=admin_access + app_request)
def delete_teacher(teacher_id: int, db: Database) -> Response:
    teacher = db.get(Teacher, teacher_id, with_for_update=True)
    if teacher is None or teacher.deleted_at is not None:
        raise HTTPException(404, "Öğretmen bulunamadı.")
    move_teachers_to_trash(db, [teacher])
    return Response(status_code=204)


@router.post("/teachers/{teacher_id}/restore", dependencies=admin_access + app_request)
def restore_teacher(teacher_id: int, db: Database, response: Response) -> TeacherView:
    teacher = db.get(Teacher, teacher_id, with_for_update=True)
    if teacher is None or teacher.deleted_at is None:
        raise HTTPException(404, "Öğretmen çöp kutusunda bulunamadı.")
    response.headers["Cache-Control"] = "no-store"
    return restore_teachers(db, [teacher])[0]


@router.post("/teachers/trash/restore-all", dependencies=admin_access + app_request)
def restore_teacher_selection(data: TrashTeacherSelection, db: Database, response: Response) -> list[TeacherView]:
    teachers = list(db.scalars(select(Teacher).where(Teacher.id.in_(data.teacher_ids), Teacher.deleted_at.is_not(None))
                               .order_by(Teacher.id).with_for_update()))
    if {teacher.id for teacher in teachers} != set(data.teacher_ids):
        raise HTTPException(409, "Çöp kutusu değişti. Listeyi yenileyip yeniden deneyin.")
    response.headers["Cache-Control"] = "no-store"
    return restore_teachers(db, teachers)


def restore_teachers(db: Session, teachers: list[Teacher]) -> list[TeacherView]:
    user_ids = [teacher.user_id for teacher in teachers if teacher.user_id is not None]
    users = {user.id: user for user in db.scalars(select(User).where(User.id.in_(user_ids))
                                                 .order_by(User.id).with_for_update())}
    result = []
    for teacher in teachers:
        user = users.get(teacher.user_id)
        if user is not None and user.role == "teacher":
            user.disabled_at = None
        teacher.deleted_at = None
        result.append(teacher_view(teacher, user.username if user is not None else None))
    db.commit()
    return result
