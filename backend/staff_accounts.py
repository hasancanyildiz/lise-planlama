from datetime import UTC, datetime
from secrets import token_urlsafe
from typing import Annotated, Literal

from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict, StringConstraints
from sqlalchemy import delete, select
from sqlalchemy.exc import IntegrityError

from accounts import (
    AdminPasswordConfirmation, AdminUser, Database, NewAccount,
    TEMPORARY_PASSWORD_LIFETIME, add_user, admin_access, app_request,
    UsernameUpdate, confirm_admin_password, duplicate_username, update_username,
)
from auth_guardrails import audit_auth_action
from models import AuthSession, User
from security import hash_password


router = APIRouter(prefix="/api/staff-accounts", dependencies=admin_access)


class StaffCreate(AdminPasswordConfirmation):
    display_name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]
    username: Annotated[str, StringConstraints(strip_whitespace=True, min_length=3, max_length=50)]


class StaffAccount(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: int
    display_name: str
    username: str
    disabled_at: datetime | None


class StaffCredentials(StaffAccount):
    temporary_password: str


class StaffDeletion(AdminPasswordConfirmation):
    confirmed: Literal[True]


def lock_staff(db: Database, staff_id: int) -> User:
    user = db.get(User, staff_id, with_for_update=True)
    if user is None or user.role != "staff":
        raise HTTPException(404, "İdari personel hesabı bulunamadı.")
    return user


@router.get("")
def list_staff(db: Database, response: Response) -> list[StaffAccount]:
    response.headers["Cache-Control"] = "no-store"
    users = db.scalars(select(User).where(User.role == "staff").order_by(User.display_name, User.id))
    return [StaffAccount.model_validate(user) for user in users]


@router.post("", status_code=201, dependencies=app_request)
def create_staff(
    data: StaffCreate, request: Request, admin: AdminUser, db: Database, response: Response,
) -> StaffCredentials:
    confirm_admin_password(db, request, admin, data.admin_password)
    password = token_urlsafe(18)
    try:
        user = add_user(db, NewAccount(username=data.username, password=password), "staff")
    except IntegrityError as error:
        db.rollback()
        if duplicate_username(error):
            raise HTTPException(409, "Bu kullanıcı adı zaten kullanılıyor.") from error
        raise
    user.display_name = data.display_name
    user.temporary_password_expires_at = datetime.now(UTC) + TEMPORARY_PASSWORD_LIFETIME
    result = StaffCredentials(**StaffAccount.model_validate(user).model_dump(), temporary_password=password)
    audit_auth_action(db, admin.id, "staff_account_created", 1)
    db.commit()
    response.headers["Cache-Control"] = "no-store"
    return result


@router.put("/{staff_id}/username", dependencies=app_request)
def change_staff_username(
    staff_id: int, data: UsernameUpdate, request: Request, admin: AdminUser, db: Database,
) -> StaffAccount:
    confirm_admin_password(db, request, admin, data.admin_password)
    user = lock_staff(db, staff_id)
    update_username(db, user, data.username, admin)
    result = StaffAccount.model_validate(user)
    db.commit()
    return result


@router.post("/{staff_id}/reset-password", dependencies=app_request)
def reset_staff_password(
    staff_id: int, data: AdminPasswordConfirmation, request: Request, admin: AdminUser, db: Database,
    response: Response,
) -> StaffCredentials:
    confirm_admin_password(db, request, admin, data.admin_password)
    user = lock_staff(db, staff_id)
    password = token_urlsafe(18)
    user.password_hash = hash_password(password)
    user.temporary_password_expires_at = datetime.now(UTC) + TEMPORARY_PASSWORD_LIFETIME
    user.disabled_at = None
    db.execute(delete(AuthSession).where(AuthSession.user_id == user.id))
    result = StaffCredentials(**StaffAccount.model_validate(user).model_dump(), temporary_password=password)
    audit_auth_action(db, admin.id, "staff_password_reset", 1)
    db.commit()
    response.headers["Cache-Control"] = "no-store"
    return result


@router.post("/{staff_id}/disable", status_code=204, dependencies=app_request)
def disable_staff(
    staff_id: int, data: AdminPasswordConfirmation, request: Request, admin: AdminUser, db: Database,
) -> Response:
    confirm_admin_password(db, request, admin, data.admin_password)
    user = lock_staff(db, staff_id)
    if user.disabled_at is None:
        user.disabled_at = datetime.now(UTC)
        db.execute(delete(AuthSession).where(AuthSession.user_id == user.id))
        audit_auth_action(db, admin.id, "staff_account_disabled", 1)
    db.commit()
    return Response(status_code=204)


@router.delete("/{staff_id}", status_code=204, dependencies=app_request)
def delete_staff(
    staff_id: int, data: StaffDeletion, request: Request, admin: AdminUser, db: Database,
) -> Response:
    confirm_admin_password(db, request, admin, data.admin_password)
    user = lock_staff(db, staff_id)
    db.delete(user)
    audit_auth_action(db, admin.id, "staff_account_deleted", 1)
    db.commit()
    return Response(status_code=204)
