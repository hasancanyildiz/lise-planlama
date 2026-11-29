import os
from datetime import datetime, timedelta, timezone
from hashlib import sha256
from secrets import token_urlsafe
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Header, HTTPException, Request, Response
from pydantic import BaseModel, Field, SecretStr, StringConstraints
from sqlalchemy import delete, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from database import get_db
from models import AuthSession, Teacher, User
from security import hash_password, verify_password
from teacher_workload import check_teacher_limit


COOKIE_NAME = "lise_session"
COOKIE_PATH = "/api"
SESSION_LIFETIME = timedelta(hours=8)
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


class NewTeacher(NewAccount):
    full_name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]
    branch: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]
    phone: Annotated[str, StringConstraints(strip_whitespace=True, max_length=20)] | None = None


class AccountView(BaseModel):
    username: str
    role: Literal["admin", "teacher"]
    full_name: str | None = None


class TeacherView(BaseModel):
    id: int
    full_name: str
    branch: str
    phone: str | None
    username: str | None
    max_weekly_lessons: int | None
    duty_exempt: bool


class TeacherUpdate(BaseModel):
    full_name: Annotated[
        str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)
    ]
    branch: Annotated[
        str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)
    ]
    phone: Annotated[str, StringConstraints(strip_whitespace=True, max_length=20)] | None
    max_weekly_lessons: int | None = Field(ge=0, le=2_147_483_647)
    duty_exempt: bool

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
            )
        )
        if user is not None:
            return user
    raise HTTPException(status_code=401, detail="Lütfen giriş yapın.")


CurrentUser = Annotated[User, Depends(get_current_user)]


def require_admin(user: CurrentUser) -> User:
    if user.role != "admin":
        raise HTTPException(status_code=403, detail="Bu işlem için yönetici yetkisi gerekir.")
    return user


admin_access = [Depends(require_admin)]
app_request = [Depends(require_app_header)]


def account_view(user: User, db: Session) -> AccountView:
    full_name = None
    if user.role == "teacher":
        full_name = db.scalar(select(Teacher.full_name).where(Teacher.user_id == user.id))
    return AccountView(username=user.username, role=user.role, full_name=full_name)


@router.post("/auth/login", dependencies=app_request)
def login(data: LoginInput, request: Request, response: Response, db: Database) -> AccountView:
    user = db.scalar(select(User).where(User.username == data.username))
    stored_hash = user.password_hash if user is not None else UNKNOWN_USER_HASH
    valid = verify_password(data.password.get_secret_value(), stored_hash)
    if user is None or not valid:
        raise HTTPException(status_code=401, detail="Kullanıcı adı veya parola yanlış.")

    now = datetime.now(timezone.utc)
    db.execute(delete(AuthSession).where(AuthSession.expires_at <= now))
    previous_token = request.cookies.get(COOKIE_NAME)
    if previous_token:
        db.execute(
            delete(AuthSession).where(AuthSession.token_hash == digest_token(previous_token))
        )
    token = token_urlsafe(32)
    db.add(
        AuthSession(
            token_hash=digest_token(token), user_id=user.id, expires_at=now + SESSION_LIFETIME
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


def teacher_view(teacher: Teacher, username: str | None) -> TeacherView:
    return TeacherView(
        id=teacher.id,
        full_name=teacher.full_name,
        branch=teacher.branch,
        phone=teacher.phone,
        username=username,
        max_weekly_lessons=teacher.max_weekly_lessons,
        duty_exempt=teacher.duty_exempt,
    )


@router.get("/teachers", dependencies=admin_access)
def list_teachers(db: Database, response: Response) -> list[TeacherView]:
    response.headers["Cache-Control"] = "no-store"
    rows = db.execute(
        select(Teacher, User.username)
        .outerjoin(User, Teacher.user_id == User.id)
        .order_by(Teacher.full_name, Teacher.id)
    )
    return [teacher_view(teacher, username) for teacher, username in rows]


def add_user(db: Session, data: NewAccount, role: Literal["admin", "teacher"]) -> User:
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


def add_teacher_user(db: Session, data: NewAccount) -> User:
    try:
        return add_user(db, data, "teacher")
    except IntegrityError as error:
        db.rollback()
        if duplicate_username(error):
            raise HTTPException(status_code=409, detail="Bu kullanıcı adı zaten kullanılıyor.") from error
        raise


@router.post("/teachers", status_code=201, dependencies=admin_access + app_request)
def create_teacher(data: NewTeacher, db: Database) -> TeacherView:
    user = add_teacher_user(db, data)
    teacher = Teacher(
        full_name=data.full_name,
        branch=data.branch,
        phone=data.phone or None,
        user_id=user.id,
    )
    db.add(teacher)
    db.flush()
    result = teacher_view(teacher, user.username)
    db.commit()
    return result


@router.post("/teachers/{teacher_id}/account", status_code=201, dependencies=admin_access + app_request)
def link_teacher_account(teacher_id: int, data: NewAccount, db: Database) -> TeacherView:
    teacher = db.get(Teacher, teacher_id, with_for_update=True)
    if teacher is None:
        raise HTTPException(status_code=404, detail="Öğretmen bulunamadı.")
    if teacher.user_id is not None:
        raise HTTPException(status_code=409, detail="Bu öğretmenin zaten bir hesabı var.")

    user = add_teacher_user(db, data)
    teacher.user_id = user.id
    result = teacher_view(teacher, user.username)
    db.commit()
    return result


@router.put(
    "/teachers/{teacher_id}",
    dependencies=admin_access + app_request,
)
def update_teacher(
    teacher_id: int, data: TeacherUpdate, db: Database
) -> TeacherView:
    teacher = db.get(Teacher, teacher_id, with_for_update=True)

    if teacher is None:
        raise HTTPException(status_code=404, detail="Öğretmen bulunamadı.")

    check_teacher_limit(db, teacher_id, data.max_weekly_lessons)
    teacher.full_name = data.full_name
    teacher.branch = data.branch
    teacher.phone = data.phone or None
    teacher.max_weekly_lessons = data.max_weekly_lessons
    teacher.duty_exempt = data.duty_exempt

    db.commit()
    db.refresh(teacher)

    user = db.get(User, teacher.user_id) if teacher.user_id is not None else None
    return teacher_view(teacher, user.username if user is not None else None)
