import os
from collections.abc import Iterator
from pathlib import Path

from dotenv import load_dotenv
from sqlalchemy import URL, create_engine
from sqlalchemy.orm import Session, sessionmaker

proje_koku = Path(__file__).resolve().parent.parent
load_dotenv(proje_koku / ".env")

baglanti_adresi = URL.create(
    drivername="postgresql+psycopg",
    username="lise_app",
    password=os.environ["POSTGRES_PASSWORD"],
    host="127.0.0.1",
    port=5433,
    database="lise_planlama",
)

engine = create_engine(baglanti_adresi)
SessionLocal = sessionmaker(bind=engine)


def get_db() -> Iterator[Session]:
    with SessionLocal() as db:
        yield db
