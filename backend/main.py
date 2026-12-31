from pathlib import Path

from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from starlette.middleware.httpsredirect import HTTPSRedirectMiddleware
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError

from accounts import router as accounts_router, validate_production_security
from database import PRODUCTION, engine
from duty_drafts import router as duty_drafts_router
from duty_publications import router as duty_publications_router
from duty_settings import router as duty_settings_router
from duty_weeks import router as duty_weeks_router
from error_monitoring import configure_error_monitoring
from file_templates import router as file_templates_router
from file_imports import router as file_imports_router
from lesson_coverages import router as lesson_coverages_router
from coverage_reports import router as coverage_reports_router
from school_calendar import router as school_calendar_router
from school_overview import router as school_overview_router
from schedule_exports import router as schedule_exports_router
from sections import router as sections_router
from staff_accounts import router as staff_accounts_router
from teacher_availability import router as teacher_availability_router
from teacher_imports import router as teacher_imports_router
from teacher_timetable_imports import router as teacher_timetable_imports_router
from timetable_constraints import router as timetable_constraints_router
from timetable_imports import router as timetable_imports_router
from timetable_drafts import router as timetable_drafts_router
from timetable_preflight import router as timetable_preflight_router
from timetable_publications import router as timetable_publications_router

validate_production_security()
configure_error_monitoring(production=PRODUCTION)
app = FastAPI(
    docs_url=None if PRODUCTION else "/docs",
    redoc_url=None if PRODUCTION else "/redoc",
    openapi_url=None if PRODUCTION else "/openapi.json",
)
if PRODUCTION:
    app.add_middleware(HTTPSRedirectMiddleware)
app.include_router(accounts_router)
app.include_router(staff_accounts_router)
app.include_router(duty_settings_router)
app.include_router(file_templates_router)
app.include_router(file_imports_router)
app.include_router(duty_drafts_router)
app.include_router(duty_publications_router)
app.include_router(duty_weeks_router)
app.include_router(lesson_coverages_router)
app.include_router(coverage_reports_router)
app.include_router(school_calendar_router)
app.include_router(school_overview_router)
app.include_router(schedule_exports_router)
app.include_router(sections_router)
app.include_router(teacher_availability_router)
app.include_router(teacher_imports_router)
app.include_router(teacher_timetable_imports_router)
app.include_router(timetable_preflight_router)
app.include_router(timetable_constraints_router)
app.include_router(timetable_imports_router)
app.include_router(timetable_drafts_router)
app.include_router(timetable_publications_router)


@app.exception_handler(RequestValidationError)
async def invalid_request(
    request: Request, error: RequestValidationError
) -> JSONResponse:
    return JSONResponse(
        status_code=422,
        content={"detail": "Lütfen formdaki alanları kontrol edin."},
    )


if PRODUCTION:
    @app.middleware("http")
    async def secure_transport_headers(request: Request, call_next):
        response = await call_next(request)
        if request.url.scheme == "https":
            response.headers["Strict-Transport-Security"] = "max-age=31536000"
        return response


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


frontend_dist = Path(__file__).resolve().parent.parent / "frontend" / "dist"
frontend_index = frontend_dist / "index.html"
if PRODUCTION and not frontend_index.is_file():
    raise RuntimeError("Üretim için derlenmiş React arayüzü bulunamadı.")

if frontend_index.is_file():
    app.mount("/assets", StaticFiles(directory=frontend_dist / "assets"), name="frontend-assets")

    @app.get("/tanitim", include_in_schema=False)
    @app.get("/demo", include_in_schema=False)
    @app.get("/ogretici", include_in_schema=False)
    @app.get("/", include_in_schema=False)
    def frontend_page(request: Request):
        headers = {"Cache-Control": "no-cache"}
        if request.url.path == "/demo":
            headers["Content-Security-Policy"] = "connect-src 'none'; form-action 'none'"
        return FileResponse(frontend_index, headers=headers)

    @app.get("/favicon.svg", include_in_schema=False)
    def favicon():
        return FileResponse(frontend_dist / "favicon.svg")
