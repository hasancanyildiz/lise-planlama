import os
import subprocess
import sys
import unittest
from io import BytesIO
from pathlib import Path
from urllib.parse import unquote
from uuid import uuid4

from docx import Document
from fastapi.testclient import TestClient
from openpyxl import Workbook, load_workbook
from sqlalchemy import create_engine, text
from sqlalchemy.orm import sessionmaker

from accounts import NewAccount, add_user
from database import engine, get_db
from duty_solver import DutyWeek
from duty_weeks import week_workbook
from main import app
from models import Teacher


BACKEND = Path(__file__).resolve().parents[1]
XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
HEADERS = {"X-Lise-Request": "1"}
PASSWORD = "temporary-pilot-password"
NEW_PASSWORD = "updated-pilot-test-password"
MONDAY = "2026-12-14"


def upload(workbook):
    buffer = BytesIO()
    workbook.save(buffer)
    workbook.close()
    return {"file": ("pilot.xlsx", buffer.getvalue(), XLSX)}


class PilotWorkflowTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        url = engine.url
        if url.host not in {"127.0.0.1", "localhost", "::1"} or url.query:
            raise RuntimeError("Pilot tests require a direct local PostgreSQL connection.")
        database_name = f"lise_pilot_test_{uuid4().hex}"
        maintenance = create_engine(url.set(database="postgres"), isolation_level="AUTOCOMMIT")
        cls.addClassCleanup(maintenance.dispose)
        with maintenance.connect() as connection:
            connection.execute(text(f'CREATE DATABASE "{database_name}"'))

        def drop_test_database():
            with maintenance.connect() as connection:
                connection.execute(text(f'DROP DATABASE "{database_name}"'))

        cls.addClassCleanup(drop_test_database)
        test_url = url.set(database=database_name)
        env = {**os.environ, "DATABASE_URL": test_url.render_as_string(hide_password=False)}
        result = subprocess.run(
            [sys.executable, "-m", "alembic", "upgrade", "head"],
            cwd=BACKEND, env=env, capture_output=True, text=True, timeout=60,
        )
        if result.returncode:
            raise RuntimeError(result.stderr)
        test_engine = create_engine(test_url)
        cls.addClassCleanup(test_engine.dispose)
        sessions = sessionmaker(bind=test_engine)

        def test_db():
            with sessions() as db:
                yield db

        app.dependency_overrides[get_db] = test_db
        cls.addClassCleanup(app.dependency_overrides.pop, get_db)
        with sessions.begin() as db:
            add_user(db, NewAccount(username="pilot-admin", password=PASSWORD), "admin")

    def client(self):
        client = TestClient(app, base_url="https://testserver", headers=HEADERS, follow_redirects=False)
        self.addCleanup(client.close)
        return client

    def request(self, client, method, path, status=200, **kwargs):
        response = client.request(method, path, **kwargs)
        detail = response.text if "application/json" in response.headers.get("content-type", "") else ""
        self.assertEqual(response.status_code, status, f"{method} {path}: {detail}")
        return response

    def login(self, client, username, password=PASSWORD, status=200):
        return self.request(client, "POST", "/api/auth/login", status,
                            json={"username": username, "password": password})

    def change_password(self, client, current_password=PASSWORD):
        self.request(client, "POST", "/api/auth/change-password", 204,
                     json={"current_password": current_password, "new_password": NEW_PASSWORD})

    def admin(self):
        client = self.client()
        self.login(client, "pilot-admin")
        return client

    def set_yard_duty_requirements(self, admin, term_path, requirements):
        places_path = f"{term_path}/duty-places"
        for place in self.request(admin, "GET", places_path).json():
            by_day = {str(day): requirements.get(day, 0) if place["name"] == "Bahçe" else 0
                      for day in range(1, 6)}
            self.request(admin, "PUT", f"{places_path}/{place['id']}", json={
                "name": place["name"], "required_teachers": place["required_teachers"],
                "excluded_teacher_ids": [], "weekday_requirements": by_day,
            })

    def test_school_week_from_excel_to_publication_and_coverage(self):
        admin = self.admin()
        term = self.request(admin, "POST", "/api/terms", 201, json={
            "name": "Pilot Test Dönemi", "start_date": MONDAY, "end_date": "2026-12-25",
        }).json()
        term_path = f"/api/terms/{term['id']}"
        slots = self.request(admin, "GET", f"{term_path}/lesson-slots").json()
        self.assertEqual(len(slots), 40)
        sections = {item["name"]: item for item in self.request(admin, "GET", f"{term_path}/sections").json()}
        for grade in (9, 10, 11, 12):
            section_id = sections[f"{grade}-A"]["id"]
            self.request(admin, "POST", f"/api/sections/{section_id}/lessons", 201,
                         json={"name": "Matematik", "weekly_hours": 1})
        teacher_names = ["Pilot Ada Akın", "Pilot Deniz Kaya"]
        teachers = [self.request(admin, "POST", "/api/teachers", 201, json={
            "full_name": name, "username": f"pilot-math-{index}", "branch": "Matematik",
            "password": PASSWORD, "phone": "05000000000", "max_weekly_lessons": 3,
        }).json() for index, name in enumerate(teacher_names)]

        teacher_api = "/api/teachers/timetable-report"
        template = self.request(admin, "GET", f"{teacher_api}-template", params={"term_id": term["id"]})
        workbook = load_workbook(BytesIO(template.content))
        first = workbook.active
        second = workbook.copy_worksheet(first)
        first["C3"], second["C3"] = teacher_names
        first["B5"], second["C5"], first["D5"], second["E5"] = [
            f"{grade}-A | Matematik" for grade in (9, 10, 11, 12)
        ]
        files = upload(workbook)
        params = {"term_id": term["id"]}
        self.request(admin, "POST", f"{teacher_api}-preview", 422, data=params,
                     files={"file": ("invalid.xlsx", b"invalid workbook", XLSX)})
        blocked = self.request(admin, "POST", f"{teacher_api}-preview", data=params, files=files).json()
        self.assertFalse(blocked["can_confirm"])
        self.assertTrue(any("9-B" in issue for issue in blocked["issues"]))
        params["apply_adjustments"] = "true"
        preview = self.request(admin, "POST", f"{teacher_api}-preview", data=params, files=files).json()
        self.assertTrue(preview["can_confirm"], preview["issues"])
        self.assertEqual(len(preview["lessons"]), 4)
        legacy_named_files = {"file": ("OgretmenElProgrami.XLS", files["file"][1], "application/vnd.ms-excel")}
        legacy_preview = self.request(admin, "POST", f"{teacher_api}-preview", data=params,
                                      files=legacy_named_files).json()
        self.assertEqual(legacy_preview, preview)
        self.request(admin, "POST", f"{teacher_api}-preview", 422, data=params,
                     files={"file": ("invalid.XLS", b"invalid workbook", "application/vnd.ms-excel")})
        draft_url = f"{term_path}/timetable/draft"
        self.assertIsNone(self.request(admin, "GET", draft_url).json())
        confirmation = {**params, "review_token": preview["review_token"], "approved": "true"}
        self.request(admin, "POST", f"{teacher_api}-confirm", 409,
                     data={**confirmation, "review_token": "stale"}, files=files)
        draft = self.request(admin, "POST", f"{teacher_api}-confirm", data=confirmation,
                             files=legacy_named_files).json()
        publication_url = f"{term_path}/timetable/publication"
        self.request(admin, "POST", publication_url, 409, json={"revision": draft["revision"] + 1})
        timetable = self.request(admin, "POST", publication_url, json=draft).json()

        self.set_yard_duty_requirements(admin, term_path, {1: 1, 2: 1})
        allowed_path = f"{term_path}/duty-weeks/totals/{teachers[0]['id']}/allowed-days"
        self.request(admin, "PUT", allowed_path, 422, json={"weekdays": [7]})
        self.assertEqual(self.request(admin, "PUT", allowed_path, json={"weekdays": [3, 2]}).json(), [2, 3])
        week_path = f"{term_path}/duty-weeks/{MONDAY}"
        week = self.request(admin, "GET", week_path).json()["week"]
        self.assertEqual(len(week["days"]), 5)
        self.assertEqual(week["days"][0]["start_time"], "08:20:00")
        self.assertEqual([day["posts"][0]["required_teachers"] for day in week["days"]], [1, 1, 0, 0, 0])
        self.request(admin, "PUT", week_path, 422, json={"week": week})
        proposal = self.request(admin, "POST", f"{week_path}/suggestions", json={"week": week}).json()["week"]
        suggested = [teacher["id"] for day in proposal["days"] for post in day["posts"] for teacher in post["teachers"]]
        self.assertCountEqual(suggested, [teacher["id"] for teacher in teachers])
        self.assertEqual(proposal["days"][1]["posts"][0]["teachers"][0]["id"], teachers[0]["id"])
        self.assertEqual(self.request(admin, "GET", week_path).json()["week"], week)
        duty_template = self.request(admin, "GET", f"{week_path}/template")
        workbook = load_workbook(BytesIO(duty_template.content))
        sheet = workbook["Nöbet Çizelgesi"]
        self.assertEqual([cell.value for cell in sheet["A"]][2:],
                         ["Bahçe", "Zemin Kat", "1. Kat", "2. Kat", "3. Kat"])
        monday_column = next(cell.column for cell in sheet[1] if cell.value == "Pazartesi")
        yard_row = next(cell.row for cell in sheet["A"] if cell.value == "Bahçe")
        sheet.cell(yard_row, monday_column, "Bilinmeyen Öğretmen")
        unknown = self.request(admin, "POST", f"{week_path}/excel-preview", files=upload(workbook)).json()
        self.assertEqual(unknown["unresolved"][0]["place_name"], "Bahçe")
        self.assertEqual(unknown["unresolved"][0]["day"], MONDAY)
        workbook = load_workbook(BytesIO(duty_template.content))
        workbook["Nöbet Çizelgesi"].cell(yard_row, monday_column, teacher_names[0])
        wrong_day = self.request(admin, "POST", f"{week_path}/excel-preview", files=upload(workbook)).json()
        self.assertIn("Salı, Çarşamba", wrong_day["unresolved"][0]["message"])
        workbook = load_workbook(BytesIO(duty_template.content))
        sheet = workbook["Nöbet Çizelgesi"]
        sheet.cell(yard_row, monday_column, teacher_names[1])
        week = self.request(admin, "POST", f"{week_path}/excel-preview", files=upload(workbook)).json()["week"]
        tuesday_post = week["days"][1]["posts"][0]
        tuesday_post["teachers"] = [{"id": teachers[0]["id"], "full_name": teacher_names[0]}]
        monday_post = week["days"][0]["posts"][0]
        monday_post["teachers"].append(tuesday_post["teachers"][0])
        self.request(admin, "PUT", week_path, 422, json={"week": week})
        monday_post["teachers"].pop()
        monday_post["teachers"], tuesday_post["teachers"] = tuesday_post["teachers"], monday_post["teachers"]
        invalid_day = self.request(admin, "PUT", week_path, 422, json={"week": week}).json()
        self.assertIn("Salı, Çarşamba", invalid_day["detail"])
        monday_post["teachers"], tuesday_post["teachers"] = tuesday_post["teachers"], monday_post["teachers"]
        saved = self.request(admin, "PUT", week_path, json={"week": week}).json()
        self.assertTrue(saved["saved"])
        self.request(admin, "PUT", week_path, 409, json={"week": week})
        duty = self.request(admin, "POST", f"{week_path}/publish",
                            json={"edit_revision": saved["week"]["edit_revision"]}).json()
        self.assertTrue(self.request(admin, "GET", week_path).json()["published_matches"])
        self.request(admin, "GET", f"{week_path}/export", params={"published": "true"})
        yard_path = f"{term_path}/duty-places/{monday_post['place_id']}"
        yard_settings = next(place for place in self.request(admin, "GET", f"{term_path}/duty-places").json()
                             if place["id"] == monday_post["place_id"])
        self.request(admin, "PUT", yard_path, json={
            **yard_settings, "weekday_requirements": {**yard_settings["weekday_requirements"], "1": 2},
        })
        self.request(admin, "POST", f"{week_path}/publish", 409,
                     json={"edit_revision": saved["week"]["edit_revision"]})
        updated_week = self.request(admin, "POST", f"{week_path}/settings-preview",
                                    json={"week": saved["week"]}).json()["week"]
        self.assertEqual(updated_week["days"][0]["posts"][0]["required_teachers"], 2)
        self.request(admin, "PUT", week_path, 422, json={"week": updated_week, "apply_settings": True})
        self.request(admin, "PUT", yard_path, json=yard_settings)

        index_url = f"{term_path}/duty-weeks/index"
        totals_url = f"{term_path}/duty-weeks/totals/{teachers[0]['id']}"
        totals = self.request(admin, "GET", index_url).json()["totals"]
        teacher_total = next(row for row in totals if row["teacher"]["id"] == teachers[0]["id"])
        self.assertEqual(teacher_total["allowed_weekdays"], [2, 3])
        yard = next(row for row in teacher_total["places"] if row["place_name"] == "Bahçe")
        self.assertEqual(yard["published_assignments"], 1)
        edit = {"place_id": yard["place_id"], "total": 3, "expected_published": 1, "expected_adjustment": 0}
        self.assertEqual(self.request(admin, "PUT", totals_url, json=edit).json()["assignments"], 3)
        self.request(admin, "PUT", totals_url, 409, json=edit)
        refreshed = self.request(admin, "GET", index_url).json()["totals"]
        teacher_total = next(row for row in refreshed if row["teacher"]["id"] == teachers[0]["id"])
        self.assertEqual(teacher_total["places"][0]["assignments"], 3)
        self.assertEqual(teacher_total["published_assignments"], 1)
        export_path = f"{term_path}/exports/duty-totals"
        export_teachers = {"teacher_ids": [teachers[1]["id"], teachers[0]["id"]]}
        xlsx_totals = self.request(admin, "POST", export_path, params={"format": "xlsx"}, json=export_teachers)
        workbook_totals = load_workbook(BytesIO(xlsx_totals.content))
        totals_sheet = workbook_totals.active
        self.assertEqual([totals_sheet[f"A{row}"].value for row in (5, 6)], list(reversed(teacher_names)))
        self.assertEqual([totals_sheet[f"{column}6"].value for column in "BCD"], ["Dahil", "Salı, Çarşamba", 3])
        self.assertIn("Yayımlanan 1", totals_sheet["D6"].comment.text)
        self.assertEqual(totals_sheet.cell(6, totals_sheet.max_column).value, 3)
        workbook_totals.close()
        docx_totals = self.request(admin, "POST", export_path, params={"format": "docx"},
                                   json={"teacher_ids": [teachers[0]["id"]]})
        totals_table = Document(BytesIO(docx_totals.content)).tables[0]
        self.assertEqual(len(totals_table.rows), 2)
        self.assertEqual(totals_table.cell(0, 3).text, "Bahçe")
        self.assertEqual(totals_table.cell(1, 3).text, "3\n1 yayında")
        self.assertEqual(totals_table.cell(1, len(totals_table.columns) - 1).text, "3")
        reset = {**edit, "total": None, "expected_adjustment": 2}
        self.assertEqual(self.request(admin, "PUT", totals_url, json=reset).json()["assignments"], 1)

        def duty_counts_file():
            workbook = Workbook()
            workbook.active.append(["Sıra", "Adı Soyadı", "BAHÇE", "ZEMİN", "TOPLAM NÖBET"])
            workbook.active.append([1, teacher_names[0], 4, 2, "=SUM(C5:D5)"])
            workbook.active.append([2, "Bilinmeyen Öğretmen", 3, 1, "=SUM(C3:D3)"])
            workbook.active.append([3, None, 4, 1])
            return upload(workbook)

        count_import = f"{term_path}/duty-weeks/totals"
        files = duty_counts_file()
        preview = self.request(admin, "POST", f"{count_import}/import-preview", files=files).json()
        self.assertEqual(len(preview["ready"]), 1)
        self.assertEqual([row["row"] for row in preview["issues"]], [3, 4])
        self.assertEqual(self.request(admin, "GET", index_url).json()["totals"], totals)
        self.request(admin, "POST", f"{count_import}/import-confirm", 409, files=files,
                     data={"review_token": "expired"})
        result = self.request(admin, "POST", f"{count_import}/import-confirm", files=files,
                              data={"review_token": preview["review_token"]}).json()
        self.assertEqual(result, {"updated": 1, "skipped": 2})
        refreshed = self.request(admin, "GET", index_url).json()["totals"]
        teacher_total = next(row for row in refreshed if row["teacher"]["id"] == teachers[0]["id"])
        self.assertEqual(teacher_total["assignments"], 6)
        self.assertEqual(teacher_total["published_assignments"], 1)

        coverage_url = f"{term_path}/lesson-coverages"
        options = self.request(admin, "GET", f"{coverage_url}/options", params={"lesson_date": MONDAY}).json()
        lesson = next(item for item in options["lessons"] if item["section_name"] == "9-A")
        absence = {"lesson_date": MONDAY, "timetable_version": timetable["version"],
                   "slot_id": lesson["slot_id"], "section_id": lesson["section_id"]}
        self.request(admin, "POST", coverage_url, 422, json=absence)
        absence["absence_reason"] = "İzinli"
        coverage = self.request(admin, "POST", coverage_url, 201, json=absence).json()
        self.request(admin, "POST", coverage_url, 409, json=absence)
        record_url = f"{coverage_url}/{coverage['id']}"
        candidates = self.request(admin, "GET", f"{record_url}/duty-candidates").json()["candidates"]
        self.assertEqual([candidate["teacher_id"] for candidate in candidates], [teachers[1]["id"]])
        assignment = {"teacher_id": teachers[1]["id"], "selection": "duty", "revision": coverage["revision"]}
        assigned = self.request(admin, "PUT", f"{record_url}/assignment", json=assignment).json()
        self.assertEqual(assigned["status"], "assigned")
        self.request(admin, "PUT", f"{record_url}/assignment", 409, json=assignment)
        edit_url = f"{record_url}/absence"
        changes = {"revision": assigned["revision"], "absence_reason": "Görevli", "absence_note": "  pilot-note  "}
        self.request(admin, "PUT", edit_url, 422, json={**changes, "absence_note": "a" * 501})
        assigned = self.request(admin, "PUT", edit_url, json=changes).json()
        self.assertEqual(assigned["absence_note"], "pilot-note")
        self.assertEqual(assigned["assigned_teacher_id"], teachers[1]["id"])
        self.request(admin, "PUT", edit_url, 409, json=changes)
        redirect = self.request(admin, "GET", f"{record_url}/whatsapp", 303,
                                params={"revision": assigned["revision"]})
        self.assertTrue(redirect.headers["location"].startswith("https://wa.me/"))
        self.assertNotIn("pilot-note", redirect.headers["location"])
        self.assertIn("9-A", redirect.headers["location"])
        self.request(admin, "DELETE", record_url, 204, params={"revision": assigned["revision"]})
        self.request(admin, "PUT", f"{coverage_url}/restore", json={"ids": [coverage["id"]]})
        self.assertEqual(self.request(admin, "GET", coverage_url).json()[0]["status"], "assigned")

        teacher_day_url = f"{coverage_url}/teacher-day"
        teacher_day = {"lesson_date": MONDAY, "timetable_version": timetable["version"], "teacher_id": teachers[0]["id"]}
        teacher_day.update(absence_reason="Toplantı", absence_note="İlçe toplantısı")
        preview_params = {"lesson_date": MONDAY, "teacher_id": teachers[0]["id"]}
        day_preview = self.request(admin, "GET", f"{coverage_url}/options", params=preview_params).json()
        self.assertEqual([item["section_name"] for item in day_preview["lessons"]], ["9-A", "11-A"])
        self.assertEqual([item["status"] for item in day_preview["lessons"]], ["assigned", None])
        self.request(admin, "POST", teacher_day_url, 409, json={**teacher_day, "timetable_version": timetable["version"] + 1})
        self.assertEqual(self.request(admin, "POST", teacher_day_url, json=teacher_day).json(), {"created": 1})
        self.assertEqual(self.request(admin, "POST", teacher_day_url, json=teacher_day).json(), {"created": 0})
        day_preview = self.request(admin, "GET", f"{coverage_url}/options", params=preview_params).json()
        details = {r["section_name"]: (r["absence_reason"], r["absence_note"])
                   for r in self.request(admin, "GET", coverage_url).json()}
        self.assertEqual(details, {"9-A": ("Görevli", "pilot-note"), "11-A": ("Toplantı", "İlçe toplantısı")})
        first_lesson, next_lesson = day_preview["lessons"]
        self.assertEqual((first_lesson["status"], first_lesson["assigned_teacher_name"]), ("assigned", teacher_names[1]))
        self.assertEqual(next_lesson["status"], "pending")
        next_record_url = f"{coverage_url}/{next_lesson['coverage_id']}"
        next_candidates = self.request(admin, "GET", f"{next_record_url}/duty-candidates").json()
        self.assertEqual([item["teacher_id"] for item in next_candidates["candidates"]], [teachers[1]["id"]])
        self.assertEqual(next_candidates["candidates"][0]["previous_assignments"], 1)
        self.assertEqual(next_candidates["candidates"][0]["assignments_on_date"], 1)
        next_assignment = self.request(admin, "PUT", f"{next_record_url}/assignment", json={
            "teacher_id": teachers[1]["id"], "selection": "duty",
        }).json()
        self.request(admin, "POST", teacher_day_url, 409, json={**teacher_day, "teacher_id": teachers[1]["id"]})
        other_lesson = next(item for item in options["lessons"] if item["section_name"] == "10-A")
        other = self.request(admin, "POST", coverage_url, 201, json={
            **absence, "section_id": other_lesson["section_id"], "slot_id": other_lesson["slot_id"],
        }).json()
        other_candidates = self.request(admin, "GET", f"{coverage_url}/{other['id']}/duty-candidates").json()
        self.assertEqual(other_candidates["candidates"], [])
        self.assertEqual(other_candidates["manual_candidates"], [])

        reports_url = f"{term_path}/coverage-reports"
        day_report_url = f"{reports_url}/{MONDAY}"
        xlsx_url = f"{day_report_url}/download?format=xlsx"
        docx_url = f"{day_report_url}/download?format=docx"

        def saved_total():
            totals = self.request(admin, "GET", f"{coverage_url}/teacher-totals").json()
            return next(item["assignments"] for item in totals if item["teacher_id"] == teachers[1]["id"])

        self.assertEqual(saved_total(), 0)
        self.assertEqual(self.request(admin, "GET", day_report_url).json(),
                         {"report": None, "has_lessons": True, "needs_update": False})
        self.request(admin, "GET", xlsx_url, 404)
        self.request(admin, "PUT", f"{reports_url}/2026-12-15", 422, json={})
        default_report = self.request(admin, "PUT", day_report_url, json={}).json()
        self.assertEqual((default_report["name"], default_report["lesson_count"]), (MONDAY, 3))
        self.assertFalse(self.request(admin, "GET", day_report_url).json()["needs_update"])
        self.assertEqual(saved_total(), 2)
        excel = self.request(admin, "GET", xlsx_url)
        self.assertIn(f'filename="{MONDAY}.xlsx"', excel.headers["content-disposition"])
        sheet = load_workbook(BytesIO(excel.content)).active
        self.assertEqual([sheet[f"C{row}"].value for row in range(5, 8)], ["9-A", "10-A", "11-A"])
        self.assertEqual([sheet[f"G{row}"].value for row in range(5, 8)], ["Atandı", "Atama bekliyor", "Atandı"])
        self.assertEqual(sheet.max_column, 8)
        self.assertEqual(sheet["H5"].value, "Görevli")
        report_row = next(row for row in self.request(admin, "GET", coverage_url).json() if row["id"] == coverage["id"])
        self.request(admin, "PUT", edit_url, json={
            "revision": report_row["revision"], "absence_reason": "Görevli", "absence_note": "=1+1",
        })
        self.assertTrue(self.request(admin, "GET", day_report_url).json()["needs_update"])
        detailed = "&include_notes=true"
        old_sheet = load_workbook(BytesIO(self.request(admin, "GET", xlsx_url + detailed).content)).active
        self.assertEqual(old_sheet["I5"].value, "pilot-note")
        self.request(admin, "PUT", day_report_url, json={})
        new_sheet = load_workbook(BytesIO(self.request(admin, "GET", xlsx_url + detailed).content)).active
        self.assertEqual((new_sheet["I5"].value, new_sheet["I5"].data_type), ("=1+1", "s"))
        word = Document(BytesIO(self.request(admin, "GET", docx_url + detailed).content))
        self.assertEqual(word.tables[0].cell(1, 8).text, "=1+1")
        self.assertEqual(word.tables[0].cell(3, 7).text, "Toplantı")
        self.request(admin, "PUT", f"{coverage_url}/{other['id']}/cancel", json={"revision": other["revision"]})
        self.request(admin, "PUT", f"{next_record_url}/cancel", json={"revision": next_assignment["revision"]})
        self.assertTrue(self.request(admin, "GET", day_report_url).json()["needs_update"])
        self.assertEqual(saved_total(), 2)
        saved_word = Document(BytesIO(self.request(admin, "GET", docx_url).content))
        self.assertEqual(len(saved_word.tables[0].rows), 4)
        self.assertEqual(len(saved_word.tables[0].columns), 8)
        self.assertEqual(saved_word.tables[0].cell(1, 7).text, "Görevli")
        self.assertEqual(saved_word.tables[0].cell(1, 5).text, teacher_names[1])
        renamed = self.request(admin, "PUT", day_report_url, json={"name": "Pazartesi – Görev Çizelgesi"}).json()
        self.assertFalse(self.request(admin, "GET", day_report_url).json()["needs_update"])
        self.assertEqual(renamed["lesson_count"], 1)
        self.assertEqual(saved_total(), 1)
        self.assertEqual(self.request(admin, "GET", reports_url).json(), [renamed])
        named_docx = self.request(admin, "GET", docx_url)
        self.assertIn("Pazartesi – Görev Çizelgesi.docx", unquote(named_docx.headers["content-disposition"]))
        self.assertEqual(len(Document(BytesIO(named_docx.content)).tables[0].rows), 2)
        self.request(admin, "DELETE", day_report_url, 409, params={"saved_at": default_report["saved_at"]})
        self.request(admin, "DELETE", day_report_url, 204, params={"saved_at": renamed["saved_at"]})
        self.assertEqual(saved_total(), 0)
        self.assertEqual(self.request(admin, "GET", reports_url).json(), [])
        self.assertEqual(len(self.request(admin, "GET", coverage_url).json()), 3)
        self.request(admin, "GET", docx_url, 404)

        next_monday = "2026-12-21"
        next_day_coverage = self.request(admin, "POST", coverage_url, 201, json={
            **absence, "lesson_date": next_monday,
        }).json()
        day_params = {"lesson_date": MONDAY}
        next_day_params = {"lesson_date": next_monday}
        self.assertEqual([row["id"] for row in self.request(admin, "GET", coverage_url, params=next_day_params).json()],
                         [next_day_coverage["id"]])
        self.request(admin, "PUT", day_report_url, json={})
        self.assertEqual(saved_total(), 1)
        removed = self.request(admin, "DELETE", coverage_url, params=day_params).json()
        self.assertEqual(len(removed), 3)
        self.assertEqual(self.request(admin, "GET", coverage_url, params=next_day_params).json(), [next_day_coverage])
        self.assertTrue(self.request(admin, "GET", day_report_url).json()["needs_update"])
        self.assertEqual(self.request(admin, "PUT", day_report_url, json={}).json()["lesson_count"], 0)
        self.assertEqual(saved_total(), 0)
        self.request(admin, "DELETE", coverage_url, params=next_day_params)
        self.assertCountEqual(self.request(admin, "DELETE", f"{coverage_url}/trash", params=day_params).json(), removed)
        self.assertEqual([row["id"] for row in self.request(
            admin, "GET", coverage_url, params={**next_day_params, "deleted": "true"},
        ).json()], [next_day_coverage["id"]])

        self.assert_exports(admin, term_path, timetable["version"], duty["version"], teachers[0]["id"],
                            sections["9-A"]["id"], teacher_names[1])
        teacher = self.client()
        self.login(teacher, "pilot-math-0")
        self.change_password(teacher)
        self.login(teacher, "pilot-math-0", NEW_PASSWORD)
        personal = self.request(teacher, "GET", "/api/me/timetables").json()
        self.assertEqual({item["section_name"] for item in personal[0]["placements"]}, {"9-A", "11-A"})
        self.assertEqual((personal[0]["start_date"], personal[0]["end_date"]), (MONDAY, "2026-12-25"))
        duty_personal = self.request(teacher, "GET", "/api/me/duty-schedules").json()
        self.assertEqual([item["date"] for item in duty_personal[0]["assignments"]], ["2026-12-15"])
        self.assertEqual((duty_personal[0]["start_date"], duty_personal[0]["end_date"]), (MONDAY, "2026-12-25"))
        self.request(teacher, "GET", f"{term_path}/exports/versions", 403)
        self.request(teacher, "GET", reports_url, 403)
        self.assert_automatic_timetable(admin, term_path, term["id"], teachers, draft["revision"])

    def assert_automatic_timetable(self, client, term_path, term_id, teachers, revision):
        draft_path = f"{term_path}/timetable/draft"
        self.request(client, "POST", draft_path, 409)
        for teacher in teachers:
            availability_path = f"/api/teachers/{teacher['id']}/terms/{term_id}/availability"
            self.request(client, "PUT", f"{availability_path}/confirmation")
        draft = self.request(client, "GET", draft_path).json()
        placement = draft["placements"][0]
        teacher_path = f"{term_path}/timetable/teachers/{placement['teacher_id']}"
        self.request(client, "PUT", f"{teacher_path}/slots/{placement['slot_id']}", json={
            "lesson_id": placement["lesson_id"], "revision": revision, "fixed": True,
        })
        generated = self.request(client, "POST", draft_path).json()
        self.assertIn([placement["lesson_id"], placement["slot_id"]], generated["fixed_placements"])
        self.assertEqual(len(generated["placements"]), 4)
        for field in ("teacher_id", "section_id"):
            self.assertEqual(len({(item[field], item["slot_id"]) for item in generated["placements"]}), 4)
        fixed_path = f"/api/teachers/{placement['teacher_id']}/terms/{term_id}/availability"
        self.request(client, "PUT", fixed_path, json={
            "preferences": [{"lesson_slot_id": placement["slot_id"], "status": "unavailable"}],
            "confirm": True,
        })
        check = self.request(client, "GET", draft_path + "/readiness").json()
        self.assertEqual(check["automatic_conflicts"], [])
        self.assertEqual([row["slot_id"] for row in check["invalid_placements"]], [placement["slot_id"]])
        self.request(client, "POST", draft_path, 409)
        self.request(client, "PUT", fixed_path, json={"preferences": [], "confirm": True})
        self.request(client, "DELETE", draft_path, 204, json={"revision": generated["revision"]})
        regenerated = self.request(client, "POST", draft_path).json()
        self.assertGreater(regenerated["revision"], generated["revision"])
        item = regenerated["placements"][0]
        path = f"/api/teachers/{item['teacher_id']}/terms/{term_id}/availability"
        self.request(client, "PUT", path, json={
            "preferences": [{"lesson_slot_id": item["slot_id"], "status": "unavailable"}],
            "confirm": True,
        })
        check = self.request(client, "GET", draft_path + "/readiness").json()
        self.assertEqual(check["invalid_placements"], [])
        self.assertEqual([row["slot_id"] for row in check["automatic_conflicts"]], [item["slot_id"]])
        self.assertEqual(check["automatic_conflicts"][0]["kind"], "availability")
        self.request(client, "POST", term_path + "/timetable/publication", 422,
                     json={"revision": regenerated["revision"]})
        source = {"lesson_id": item["lesson_id"], "slot_id": item["slot_id"]}
        options = self.request(client, "GET", draft_path + "/move-options", params={
            **source, "revision": regenerated["revision"],
        }).json()
        self.assertTrue(options)
        self.assertNotIn(item["slot_id"], [slot["id"] for slot in options])
        moved = self.request(client, "PUT", draft_path + "/placements", json={
            "operation": "move", "source": source, "target_slot_id": options[0]["id"],
            "revision": regenerated["revision"],
        }).json()
        self.assertEqual(self.request(client, "GET", draft_path + "/readiness").json()["automatic_conflicts"], [])
        blocked_slot = options[0]["id"]
        self.request(client, "PUT", path, json={
            "preferences": [{"lesson_slot_id": blocked_slot, "status": "unavailable"}], "confirm": True,
        })
        removed = self.request(client, "PUT", draft_path + "/invalid-placement", json={
            "lesson_id": item["lesson_id"], "slot_id": blocked_slot, "revision": moved["revision"],
        }).json()
        self.assertEqual(removed["remaining_hours"], 1)
        corrected = self.request(client, "POST", draft_path).json()
        self.assertNotIn((item["teacher_id"], blocked_slot),
                         [(row["teacher_id"], row["slot_id"]) for row in corrected["placements"]])
        self.assertEqual(self.request(client, "GET", draft_path + "/readiness").json()["automatic_conflicts"], [])

    def test_section_import_ignores_teacher_information_in_old_workbooks(self):
        admin = self.admin()
        term = self.request(admin, "POST", "/api/terms", 201, json={
            "name": "Şube Aktarım Testi", "start_date": MONDAY, "end_date": "2026-12-25",
        }).json()
        sections = self.request(admin, "GET", f"/api/terms/{term['id']}/sections").json()
        section = next(item for item in sections if item["name"] == "9-A")
        lesson_url = f"/api/sections/{section['id']}/lessons"
        params = {"term_id": term["id"], "sections_only": "true"}

        def import_workbook(workbook, ignored_name=None):
            files = upload(workbook)
            preview = self.request(admin, "POST", "/api/files/import-preview", data=params, files=files)
            if ignored_name is not None:
                self.assertNotIn(ignored_name, preview.text)
            result = preview.json()
            self.assertTrue(result["can_confirm"], result)
            confirmed = self.request(admin, "POST", "/api/files/import-confirm", files=files, data={
                **params, "approved": "true", "file_sha256": result["file_sha256"],
                "data_fingerprint": result["data_fingerprint"],
            }).json()
            self.assertEqual(confirmed["status"], "imported")

        template = self.request(admin, "GET", "/api/files/import-template")
        workbook = load_workbook(BytesIO(template.content))
        sheet = workbook.active
        self.assertEqual(sheet.max_column, 3)
        self.assertEqual([cell.value for cell in sheet[5]], ["Sıra", "Ders", "HDS"])
        sheet["B1"], sheet["B6"], sheet["C6"] = "9-A", "Matematik", 4
        import_workbook(workbook)
        lesson = self.request(admin, "GET", lesson_url).json()[0]
        self.assertIsNone(lesson["teacher_id"])
        teacher = self.request(admin, "POST", "/api/teachers", 201, json={
            "full_name": "Ataması Korunan Öğretmen", "username": "pilot-section-math", "branch": "Matematik",
            "password": PASSWORD, "max_weekly_lessons": 6,
        }).json()
        self.request(admin, "PUT", f"{lesson_url}/{lesson['id']}/teacher", json={"teacher_id": teacher["id"]})

        old_report = Workbook()
        old_report.active.append(["Sınıf Kodu: 9-A"])
        old_report.active.append(["Sıra", "Ders", "HDS", "Derslik", "Öğretmen Adı"])
        old_report.active.append([1, "Matematik", 5, "9-A", "Eski Rapordaki Öğretmen"])
        import_workbook(old_report, "Eski Rapordaki Öğretmen")

        old_data = Workbook()
        old_data.active.title = "Ogretmenler"
        old_data.active.append(["Ad Soyad", "Branş", "Telefon", "Haftalık Ders Üst Sınırı", "Nöbet Muaf"])
        old_data.active.append(["Dosyadaki Başka Öğretmen", "Matematik", None, 30, False])
        old_data.create_sheet("Subeler").append(["Şube"])
        old_lessons = old_data.create_sheet("Dersler")
        old_lessons.append(["Şube", "Ders", "Haftalık Saat", "Günlük Üst Sınır", "Art Arda Blok Üst Sınırı",
                            "Öğretmen Ad Soyad", "Öğretmen Branş"])
        old_lessons.append(["9-A", "Matematik", 6, 2, 1, "Dosyadaki Başka Öğretmen", "Matematik"])
        import_workbook(old_data, "Dosyadaki Başka Öğretmen")
        updated = self.request(admin, "GET", lesson_url).json()[0]
        self.assertEqual((updated["weekly_hours"], updated["teacher_id"]), (6, teacher["id"]))
        self.assertFalse(any(item["full_name"] == "Dosyadaki Başka Öğretmen"
                             for item in self.request(admin, "GET", "/api/teachers").json()))

    def assert_exports(self, client, term_path, timetable_version, duty_version, teacher_id, section_id, duty_teacher):
        grades = [f"{grade}. Sınıflar" for grade in (9, 10, 11, 12)]
        exports = f"{term_path}/exports"
        for view, target in (("school", None), ("teacher", teacher_id), ("section", section_id),
                             ("teachers", None), ("sections", None)):
            query = {"view": view, "version": timetable_version}
            if target is not None:
                query["target_id"] = target
            response = self.request(client, "GET", f"{exports}/timetable", params={**query, "format": "xlsx"})
            with self.subTest(view=view, file_format="xlsx"):
                workbook = load_workbook(BytesIO(response.content))
                if view in {"school", "sections"}:
                    self.assertEqual(workbook.sheetnames, [*grades, "Öğretmen programı"] if view == "school" else grades)
                    for grade, sheet in zip((9, 10, 11, 12), workbook.worksheets[:4], strict=True):
                        self.assertEqual({cell.value for cell in list(sheet.columns)[0][4:]}, {f"{grade}-A"})
                if view == "teachers":
                    self.assertEqual(workbook.sheetnames, ["Öğretmen programı"])
                    names = list(dict.fromkeys(cell.value for cell in workbook.active["A"][4:]))
                    self.assertEqual(names, ["Pilot Ada Akın", "Pilot Deniz Kaya"])
                self.assertGreater(max(row.height for row in workbook.active.row_dimensions.values()), 31)
                workbook.close()
            response = self.request(client, "GET", f"{exports}/timetable", params={**query, "format": "docx"})
            with self.subTest(view=view, file_format="docx"):
                document = Document(BytesIO(response.content))
                self.assertEqual(len(document.tables), {"school": 4, "sections": 4, "teachers": 2}.get(view, 1))
                if view == "teachers":
                    self.assertEqual([p.text for p in document.paragraphs if p.style.name == "Heading 1"],
                                     ["Pilot Ada Akın", "Pilot Deniz Kaya"])
                self.assertTrue(all(len(table.rows) == 9 for table in document.tables))
        xlsx = self.request(client, "GET", f"{exports}/duty", params={"version": duty_version, "format": "xlsx"})
        workbook = load_workbook(BytesIO(xlsx.content))
        self.assertTrue(any(duty_teacher in str(cell.value).splitlines() for row in workbook.active for cell in row))
        workbook.close()
        docx = self.request(client, "GET", f"{exports}/duty", params={"version": duty_version, "format": "docx"})
        self.assertTrue(any(duty_teacher in cell.text.splitlines() for table in Document(BytesIO(docx.content)).tables
                            for row in table.rows for cell in row.cells))

    def test_clear_teacher_assignments_keeps_shared_slots_and_rejects_fixed_slots(self):
        admin = self.admin()
        term = self.request(admin, "POST", "/api/terms", 201, json={
            "name": "Pilot Atama Temizleme", "start_date": MONDAY, "end_date": "2026-12-25",
        }).json()
        term_path = f"/api/terms/{term['id']}"
        teachers = [self.request(admin, "POST", "/api/teachers", 201, json={
            "full_name": f"Pilot Temizleme {i}", "username": f"pilot-clear-{i}",
            "branch": "Matematik", "password": PASSWORD,
        }).json()["id"] for i in range(3)]
        for teacher_id in teachers:
            self.addCleanup(self.request, admin, "DELETE", f"/api/teachers/{teacher_id}", 204)
        self.addCleanup(self.request, admin, "DELETE", term_path, 204)
        first, second, third = teachers
        section = self.request(admin, "GET", f"{term_path}/sections").json()[0]["id"]
        lessons_url = f"/api/sections/{section}/lessons"
        solo, shared = [self.request(admin, "POST", lessons_url, 201, json={
            "name": name, "weekly_hours": 1,
        }).json()["id"] for name in ("Matematik", "Seçmeli Matematik")]
        self.request(admin, "PUT", f"{lessons_url}/{solo}/teacher", json={"teacher_id": first})
        self.request(admin, "PUT", f"{lessons_url}/{shared}/teacher", json={
            "teacher_id": first, "co_teacher_id": second, "third_teacher_id": third,
        })
        planning = f"{term_path}/timetable/teachers/{first}"
        plan = self.request(admin, "GET", planning).json()
        solo_slot, shared_slot = [slot["id"] for slot in plan["slots"][:2]]
        for slot, lesson, fixed in ((solo_slot, solo, False), (shared_slot, shared, True)):
            plan = self.request(admin, "PUT", f"{planning}/slots/{slot}", json={
                "revision": plan["revision"], "lesson_id": lesson, "fixed": fixed,
            }).json()
        expected = {str(solo): [first], str(shared): teachers}
        clear = f"{planning}/assignments/clear"
        blocked = self.request(admin, "PUT", clear, 409, json={
            "revision": plan["revision"], "expected_assignments": expected,
        }).json()
        self.assertIn("Seçmeli Matematik", blocked["detail"])
        self.assertEqual(self.request(admin, "GET", planning).json(), plan)
        unlocked = self.request(admin, "PUT", f"{planning}/slots/{shared_slot}", json={
            "revision": plan["revision"], "lesson_id": shared, "fixed": False,
        }).json()
        self.request(admin, "PUT", clear, 409, json={
            "revision": unlocked["revision"], "expected_assignments": {str(solo): [first]},
        })
        cleared = self.request(admin, "PUT", clear, json={
            "revision": unlocked["revision"], "expected_assignments": expected,
        }).json()
        self.assertEqual(cleared["placements"], [])
        saved_lessons = {row["id"]: row for row in self.request(admin, "GET", lessons_url).json()}
        self.assertIsNone(saved_lessons[solo]["teacher_id"])
        self.assertEqual(saved_lessons[shared]["teacher_id"], second)
        self.assertEqual(saved_lessons[shared]["co_teacher_id"], third)
        shared_plan = self.request(admin, "GET", f"{term_path}/timetable/teachers/{second}").json()
        self.assertEqual([(row["lesson_id"], row["slot_id"]) for row in shared_plan["placements"]], [(shared, shared_slot)])

    def test_term_can_start_with_custom_sections_or_no_sections(self):
        admin = self.admin()
        terms_path = "/api/terms?use_default_lesson_slots=false"
        data = {"name": "Şube Düzeni Testi", "start_date": MONDAY, "end_date": "2026-12-25"}
        for counts, names in (
            (None, {f"{grade}-{letter}" for grade in range(9, 13) for letter in "ABCDEF"}),
            ({"grade_9": 2, "grade_10": 0, "grade_11": 1, "grade_12": 0}, {"9-A", "9-B", "11-A"}),
            ({"grade_9": 0, "grade_10": 0, "grade_11": 0, "grade_12": 0}, set()),
        ):
            term = self.request(admin, "POST", terms_path, 201, json=data | {"section_counts": counts}).json()
            term_path = f"/api/terms/{term['id']}"
            sections = self.request(admin, "GET", f"{term_path}/sections").json()
            self.assertEqual({section["name"] for section in sections}, names)
            self.assertEqual(self.request(admin, "GET", f"{term_path}/lesson-slots").json(), [])
            self.request(admin, "DELETE", term_path, 204)
        self.request(admin, "POST", terms_path, 422, json=data | {
            "section_counts": {"grade_9": 27, "grade_10": 0, "grade_11": 0, "grade_12": 0},
        })

    def test_anonymous_cannot_access_school_data(self):
        anonymous = self.client()
        self.request(anonymous, "GET", "/health")
        self.request(anonymous, "GET", "/api/terms", 401)
        self.request(anonymous, "POST", "/api/auth/login", 403, headers={"X-Lise-Request": ""},
                     json={"username": "pilot-admin", "password": PASSWORD})

    def test_staff_first_login_permissions_and_revocation(self):
        admin = self.admin()
        staff_api = "/api/staff-accounts"
        staff = self.request(admin, "POST", staff_api, 201, json={
            "display_name": "Pilot Personel", "username": "pilot-staff", "admin_password": PASSWORD,
        }).json()
        client = self.client()
        self.login(client, "pilot-staff", staff["temporary_password"])
        self.request(client, "GET", "/api/terms", 403)
        self.change_password(client, staff["temporary_password"])
        self.login(client, "pilot-staff", NEW_PASSWORD)
        self.request(client, "GET", "/api/terms")
        self.request(client, "GET", staff_api, 403)
        created = self.request(client, "POST", "/api/teachers", 201, json={
            "full_name": "Personel Ekledi", "branch": "Matematik", "username": "pilot-staff-created",
        }).json()
        self.assertTrue(created["temporary_password"])
        teacher = self.client()
        self.login(teacher, created["username"], created["temporary_password"])
        self.change_password(teacher, created["temporary_password"])
        self.login(teacher, created["username"], NEW_PASSWORD)
        self.request(teacher, "POST", "/api/teachers", 403, json={
            "full_name": "Yetkisiz Deneme", "branch": "Matematik", "username": "pilot-unauthorized",
        })
        self.request(client, "POST", "/api/teachers/generated-passwords", 403, json={"admin_password": NEW_PASSWORD})
        self.request(client, "DELETE", f"/api/teachers/{created['id']}", 403)

        dependency = app.dependency_overrides[get_db]()
        try:
            db = next(dependency)
            profile = Teacher(full_name="Bağlanacak Öğretmen", branch="Türkçe")
            db.add(profile)
            db.flush()
            profile_id = profile.id
            db.commit()
        finally:
            dependency.close()
        linked = self.request(client, "POST", f"/api/teachers/{profile_id}/account", 201,
                              json={"username": "pilot-staff-linked"}).json()
        self.assertTrue(linked["temporary_password"])
        self.request(client, "POST", f"/api/teachers/{profile_id}/account", 409,
                     json={"username": "pilot-staff-duplicate-link"})

        template = self.request(client, "GET", "/api/teachers/import-template")
        workbook = load_workbook(BytesIO(template.content))
        for column, value in enumerate(("Excel Öğretmeni", "Matematik", "pilot-staff-excel", 12), 1):
            workbook["Öğretmenler"].cell(2, column, value)
        files = upload(workbook)
        preview = self.request(client, "POST", "/api/teachers/import-preview", files=files).json()
        self.assertTrue(preview["can_confirm"], preview["rows"])
        [imported] = self.request(client, "POST", "/api/teachers/import-confirm",
                                  data={"file_sha256": preview["file_sha256"], "valid_rows": "2"}, files=files).json()
        self.assertEqual(imported["username"], "pilot-staff-excel")
        self.assertTrue(imported["temporary_password"])
        self.request(admin, "POST", f"{staff_api}/{staff['id']}/disable", 204, json={"admin_password": PASSWORD})
        self.request(client, "GET", "/api/terms", 401)

    def test_account_renames_and_teacher_workload(self):
        admin = self.admin()
        teacher = self.request(admin, "POST", "/api/teachers", 201, json={
            "full_name": "Pilot Program Öğretmeni", "branch": "Matematik",
            "username": "pilot-rename-teacher", "password": PASSWORD,
        }).json()
        teacher_path = f"/api/teachers/{teacher['id']}"
        self.addCleanup(self.request, admin, "DELETE", teacher_path, 204)
        staff = self.request(admin, "POST", "/api/staff-accounts", 201, json={
            "display_name": "Pilot Program Personeli", "username": "pilot-rename-staff", "admin_password": PASSWORD,
        }).json()
        staff_path = f"/api/staff-accounts/{staff['id']}"
        self.request(admin, "PUT", f"{teacher_path}/username", 409,
                     json={"username": "pilot-rename-staff", "admin_password": PASSWORD})
        renamed = self.request(admin, "PUT", f"{teacher_path}/username",
                               json={"username": "pilot-renamed-teacher", "admin_password": PASSWORD}).json()
        self.assertEqual(renamed["username"], "pilot-renamed-teacher")
        teacher_client = self.client()
        self.login(teacher_client, "pilot-rename-teacher", status=401)
        self.login(teacher_client, "pilot-renamed-teacher")
        self.request(teacher_client, "PUT", f"{teacher_path}/workload", 403,
                     json={"target_weekly_lessons": 18, "max_weekly_lessons": 22})
        self.request(admin, "PUT", f"{staff_path}/username",
                     json={"username": "pilot-renamed-staff", "admin_password": PASSWORD})
        staff_client = self.client()
        self.login(staff_client, "pilot-rename-staff", staff["temporary_password"], status=401)
        self.login(staff_client, "pilot-renamed-staff", staff["temporary_password"])
        self.change_password(staff_client, staff["temporary_password"])
        self.login(staff_client, "pilot-renamed-staff", NEW_PASSWORD)
        self.request(staff_client, "PUT", f"{teacher_path}/username", 403,
                     json={"username": "pilot-forbidden", "admin_password": PASSWORD})
        self.request(staff_client, "PUT", f"{teacher_path}/workload", 422,
                     json={"target_weekly_lessons": 24, "max_weekly_lessons": 22})
        result = self.request(staff_client, "PUT", f"{teacher_path}/workload",
                              json={"target_weekly_lessons": 18, "max_weekly_lessons": 22}).json()
        self.assertEqual(result, {**renamed, "target_weekly_lessons": 18, "max_weekly_lessons": 22})
        self.request(admin, "PUT", "/api/auth/username",
                     json={"username": "pilot-renamed-admin", "admin_password": PASSWORD})
        self.addCleanup(self.request, admin, "PUT", "/api/auth/username",
                        json={"username": "pilot-admin", "admin_password": PASSWORD})
        self.assertEqual(self.request(admin, "GET", "/api/auth/me").json()["username"], "pilot-renamed-admin")
        self.login(self.client(), "pilot-admin", status=401)
        self.login(self.client(), "pilot-renamed-admin")

    def test_deputy_principal_has_only_a_deputy_duty(self):
        admin = self.admin()
        term = self.request(admin, "POST", "/api/terms", 201, json={
            "name": "Pilot Müdür Yardımcısı", "start_date": MONDAY, "end_date": "2026-12-18",
        }).json()
        term_path = f"/api/terms/{term['id']}"
        self.set_yard_duty_requirements(admin, term_path, {})
        deputy = self.request(admin, "POST", "/api/teachers", 201, json={
            "full_name": "Pilot Müdür Yardımcısı", "username": "pilot-deputy",
            "branch": "Matematik", "target_weekly_lessons": 18, "password": PASSWORD, "is_deputy_principal": True,
        }).json()
        self.addCleanup(self.request, admin, "DELETE", f"/api/teachers/{deputy['id']}", 204)
        self.assertEqual(deputy["max_weekly_lessons"], 30)
        days_path = f"{term_path}/duty-days"
        days = self.request(admin, "GET", days_path).json()
        days[0]["deputy_teacher_id"] = 2_147_483_647
        self.request(admin, "PUT", days_path, 422, json={"days": days})
        days[0]["deputy_teacher_id"] = deputy["id"]
        self.request(admin, "PUT", days_path, json={"days": days})
        week_path = f"{term_path}/duty-weeks/{MONDAY}"
        week = self.request(admin, "GET", week_path).json()["week"]
        self.assertEqual(week["days"][0]["deputy_teacher_id"], deputy["id"])
        self.assertEqual(week["days"][0]["deputy_principal"], deputy["full_name"])
        proposed = self.request(admin, "POST", f"{week_path}/suggestions", json={"week": week}).json()["week"]
        self.assertNotIn(deputy["id"], {teacher["id"] for day in proposed["days"]
                                        for post in day["posts"] for teacher in post["teachers"]})
        week["days"][0]["posts"][0]["teachers"] = [{"id": deputy["id"], "full_name": deputy["full_name"]}]
        self.request(admin, "PUT", week_path, 422, json={"week": week})
        week["days"][0]["posts"][0]["teachers"] = []
        saved = self.request(admin, "PUT", week_path, json={"week": week}).json()["week"]
        self.request(admin, "POST", f"{week_path}/publish", json={"edit_revision": saved["edit_revision"]})
        client = self.client()
        self.login(client, "pilot-deputy")
        self.change_password(client)
        self.login(client, "pilot-deputy", NEW_PASSWORD)
        schedule = self.request(client, "GET", "/api/me/duty-schedules").json()[0]
        self.assertEqual([duty["place_name"] for duty in schedule["assignments"]], ["Nöbetçi Müdür Yardımcısı"])
        status_path = f"/api/teachers/{deputy['id']}/duty-status"
        self.request(client, "PUT", status_path, 403, json={"status": "included"})
        for status, roles in [("exempt", (True, False)), ("included", (False, False)), ("deputy", (False, True))]:
            updated = self.request(admin, "PUT", status_path, json={"status": status}).json()
            self.assertEqual((updated["duty_exempt"], updated["is_deputy_principal"]), roles)
            totals = self.request(admin, "GET", f"{term_path}/duty-weeks/index").json()["totals"]
            row = next(item for item in totals if item["teacher"]["id"] == deputy["id"])
            self.assertEqual((row["duty_exempt"], row["is_deputy_principal"]), roles)
            self.assertEqual(updated["max_weekly_lessons"], deputy["max_weekly_lessons"])

    def test_saved_duty_download_fits_long_teacher_names(self):
        names = [f"Pilot Öğretmen {index} Birden Fazla Uzun Soyadı" for index in range(4)]
        week = DutyWeek.model_validate({"starts_on": MONDAY, "partial": False, "days": [{
            "date": MONDAY, "weekday": 1, "start_time": "08:20", "end_time": "14:55",
            "deputy_principal": None, "posts": [{"place_id": 1, "place_name": "Bahçe",
                "required_teachers": 4, "teachers": [
                    {"id": index, "full_name": name} for index, name in enumerate(names, start=1)
                ],
            }],
        }]})
        response = week_workbook(week, filled=True, filename="pilot.xlsx")
        workbook = load_workbook(BytesIO(response.body))
        sheet = workbook.active
        cell = next(cell for cell in sheet["B"] if cell.value == "\n".join(names))
        self.assertTrue(cell.alignment.wrap_text)
        self.assertGreaterEqual(sheet.row_dimensions[cell.row].height, 130)
        workbook.close()
