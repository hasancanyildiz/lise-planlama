import os
from collections.abc import Iterator
from pathlib import Path

from dotenv import load_dotenv
from sqlalchemy import URL, create_engine
from sqlalchemy.engine import make_url
from sqlalchemy.exc import ArgumentError
from sqlalchemy.orm import Session, sessionmaker

proje_koku = Path(__file__).resolve().parent.parent
load_dotenv(proje_koku / ".env")

PRODUCTION = os.environ.get("APP_ENV", "").strip().lower() == "production"


def database_url() -> URL:
    configured = os.environ.get("DATABASE_URL", "").strip()
    if configured:
        try:
            url = make_url(configured)
        except (ArgumentError, ValueError):
            raise RuntimeError("DATABASE_URL geçerli bir PostgreSQL adresi olmalı.") from None
        if url.drivername not in {"postgres", "postgresql", "postgresql+psycopg"} or not url.database:
            raise RuntimeError("DATABASE_URL geçerli bir PostgreSQL adresi olmalı.")
        return url.set(drivername="postgresql+psycopg")
    if PRODUCTION:
        raise RuntimeError("Üretim ortamında DATABASE_URL gerekli.")
    return URL.create(
        drivername="postgresql+psycopg",
        username="lise_app",
        password=os.environ["POSTGRES_PASSWORD"],
        host="127.0.0.1",
        port=5433,
        database="lise_planlama",
    )


engine = create_engine(database_url(), pool_pre_ping=True)
SessionLocal = sessionmaker(bind=engine)


def get_db() -> Iterator[Session]:
    with SessionLocal() as db:
        yield db
