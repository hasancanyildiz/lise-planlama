from datetime import UTC, datetime, timedelta
from hashlib import sha256
from math import ceil
from secrets import randbelow

from fastapi import HTTPException, Request
from sqlalchemy import case, delete, func
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from models import AuthAttempt, AuthAuditEvent


ATTEMPT_WINDOW = timedelta(minutes=10)
ACCOUNT_LIMIT = 8
ADDRESS_LIMIT = 180


def limit_auth_attempt(db: Session, request: Request, action: str, username: str) -> None:
    now = datetime.now(UTC)
    address = request.client.host if request.client else "unknown"
    keys = {
        sha256(f"{action}:account:{username.casefold()}".encode()).hexdigest(): ACCOUNT_LIMIT,
        sha256(f"{action}:address:{address}".encode()).hexdigest(): ADDRESS_LIMIT,
    }
    if randbelow(64) == 0:
        db.execute(delete(AuthAttempt).where(AuthAttempt.window_started_at < now - timedelta(days=1)))
    retry_after = 0
    for key, limit in sorted(keys.items()):
        expired = AuthAttempt.window_started_at <= now - ATTEMPT_WINDOW
        statement = insert(AuthAttempt).values(key=key, window_started_at=now, attempts=1)
        statement = statement.on_conflict_do_update(
            index_elements=[AuthAttempt.key],
            set_={
                "window_started_at": case((expired, now), else_=AuthAttempt.window_started_at),
                "attempts": case((expired, 1), else_=func.least(AuthAttempt.attempts + 1, limit + 1)),
            },
        ).returning(AuthAttempt.attempts, AuthAttempt.window_started_at)
        attempts, started = db.execute(statement).one()
        if attempts > limit:
            retry_after = max(retry_after, ceil((started + ATTEMPT_WINDOW - now).total_seconds()), 1)
    db.commit()
    if retry_after:
        raise HTTPException(429, "Çok fazla deneme yapıldı. Birkaç dakika sonra tekrar deneyin.",
                            headers={"Retry-After": str(retry_after)})


def audit_auth_action(db: Session, actor_id: int, action: str, affected_count: int) -> None:
    db.add(AuthAuditEvent(actor_id=actor_id, action=action, affected_count=affected_count, occurred_at=datetime.now(UTC)))
