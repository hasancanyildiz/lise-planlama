from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError
from school_calendar import router as school_calendar_router

from accounts import router as accounts_router
from database import engine

app = FastAPI()
app.include_router(accounts_router)
app.include_router(school_calendar_router)


@app.exception_handler(RequestValidationError)
async def invalid_request(
    request: Request, error: RequestValidationError
) -> JSONResponse:
    return JSONResponse(
        status_code=422,
        content={"detail": "Lütfen formdaki alanları kontrol edin."},
    )


@app.get("/health")
def health():
    return {"status": "ok"}


@app.get("/health/db")
def health_db():
    try:
        with engine.connect() as baglanti:
            baglanti.execute(text("SELECT 1"))
    except SQLAlchemyError as hata:
        raise HTTPException(
            status_code=503, detail="Veritabanına ulaşılamadı"
        ) from hata

    return {"status": "ok"}
