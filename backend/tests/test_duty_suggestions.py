import unittest
from datetime import date, time, timedelta

from duty_drafts import DutyInputs, solve
from duty_settings import DutyDayInput, DutyPlaceRead
from duty_solver import DutyAssignment, DutyPost, DutyTeacher, DutyWeek, ScheduledDay
from duty_weeks import DutyPlaceTotal, DutyRosterTotal, suggest_assignments
from models import SchoolTerm, Teacher


MONDAY = date(2026, 12, 14)


class DutySuggestionTest(unittest.TestCase):
    def setUp(self):
        self.term = SchoolTerm(start_date=MONDAY - timedelta(days=28), end_date=MONDAY + timedelta(days=6))
        self.inputs = DutyInputs(
            days=[], places=[
                DutyPlaceRead(id=place_id, name=name, required_teachers=1, excluded_teacher_ids=[])
                for place_id, name in [(1, "Bahçe"), (2, "Zemin Kat"), (3, "1. Kat")]
            ],
            teachers={teacher_id: Teacher(id=teacher_id, full_name=name, duty_exempt=False)
                      for teacher_id, name in [(1, "Ada"), (2, "Bora"), (3, "Cem")]},
            blocked=set(), preferred_off=set(), slots={},
        )

    def week(self, monday, rows):
        days = []
        for weekday, entries in rows:
            posts = [DutyPost(
                place_id=place_id, place_name=self.inputs.places[place_id - 1].name, required_teachers=capacity,
                teachers=[DutyAssignment(id=teacher, full_name=self.inputs.teachers[teacher].full_name, locked=True)
                          for teacher in teachers],
            ) for place_id, capacity, teachers in entries]
            days.append(ScheduledDay(date=monday + timedelta(days=weekday - 1), weekday=weekday,
                                     start_time=time(8, 20), end_time=time(14, 55),
                                     deputy_principal=None, posts=posts))
        return DutyWeek(starts_on=monday, partial=False, days=days)

    def total(self, teacher_id, published_counts, corrections=None):
        corrections = corrections or {}
        places = [DutyPlaceTotal(
            place_id=place.id, place_name=place.name, published_assignments=published_counts.get(place.id, 0),
            adjustment=corrections.get(place.id, 0),
            assignments=published_counts.get(place.id, 0) + corrections.get(place.id, 0),
        ) for place in self.inputs.places]
        return DutyRosterTotal(
            teacher=DutyTeacher(id=teacher_id, full_name=self.inputs.teachers[teacher_id].full_name),
            published_assignments=sum(p.published_assignments for p in places),
            adjustment=0, assignments=sum(p.assignments for p in places), duty_exempt=False, places=places,
        )

    def suggest(self, week, totals=(), published=()):
        return suggest_assignments(week, self.term, self.inputs, list(totals), list(published)).week

    def assignments(self, week):
        return {teacher.id: (day.weekday, post.place_id)
                for day in week.days for post in day.posts for teacher in post.teachers}

    def test_fills_maximum_and_preserves_existing_assignment_and_restrictions(self):
        self.inputs.places[1].excluded_teacher_ids = [2]
        week = self.week(MONDAY, [(1, [(1, 2, [3]), (2, 1, [])]), (2, [(3, 1, [])])])
        self.inputs.slots[2] = [(1, time(9), time(10)), (2, time(9), time(10))]
        self.assertEqual(self.assignments(self.suggest(week)), {1: (1, 2), 2: (1, 1), 3: (1, 1)})
        self.assertTrue(week.days[0].posts[0].teachers[0].locked)
        self.assertFalse(week.days[1].posts[0].teachers)

    def test_lower_corrected_total_beats_another_teachers_usual_day(self):
        self.inputs.teachers[3].duty_exempt = True
        week = self.week(MONDAY, [(1, [(1, 1, [])])])
        previous = self.week(MONDAY - timedelta(days=7), [(1, [(1, 1, [1])]), (2, [(2, 1, [2])])])
        totals = [self.total(1, {1: 1}, {1: 3}), self.total(2, {2: 1})]
        self.assertEqual(self.assignments(self.suggest(week, totals, [previous])), {2: (1, 1)})

    def test_rotates_and_uses_corrected_place_counts(self):
        self.inputs.teachers[2].duty_exempt = True
        self.inputs.teachers[3].duty_exempt = True
        week = self.week(MONDAY, [(1, [(1, 1, []), (2, 1, []), (3, 1, [])]), (2, [(2, 1, [])])])
        last = self.week(MONDAY - timedelta(days=7), [(1, [(1, 1, [1])])])
        earlier = self.week(MONDAY - timedelta(days=14), [(1, [(3, 1, [1])])])
        totals = [self.total(1, {1: 1, 3: 2}, {2: 3})]
        preview = suggest_assignments(week, self.term, self.inputs, totals, [last, earlier])
        self.assertEqual(self.assignments(preview.week), {1: (1, 3)})
        [suggestion] = preview.suggestions
        self.assertEqual((suggestion.teacher.id, suggestion.place_name, suggestion.total_before, suggestion.place_before),
                         (1, "1. Kat", 6, 2))
        self.assertIn("Geçen haftadan farklı bir yer.", suggestion.reasons)
        self.assertIn("En sık nöbet tuttuğu gün.", suggestion.reasons)

    def test_avoiding_last_weeks_place_can_leave_a_cell_empty(self):
        self.inputs.teachers[3].duty_exempt = True
        self.inputs.places[0].excluded_teacher_ids = [2]
        week = self.week(MONDAY, [(1, [(1, 1, []), (2, 1, [])])])
        last = self.week(MONDAY - timedelta(days=7), [(1, [(1, 1, [1]), (2, 1, [2])])])
        totals = [self.total(1, {1: 1}), self.total(2, {2: 1})]
        preview = suggest_assignments(week, self.term, self.inputs, totals, [last])
        self.assertEqual(self.assignments(preview.week), {1: (1, 2)})
        self.assertIn("denge", preview.issues[0])
        self.assertIn("Pazartesi · Bahçe", preview.issues[1])

    def test_balance_between_places_can_leave_a_cell_empty(self):
        self.inputs.teachers[3].duty_exempt = True
        self.inputs.places[0].excluded_teacher_ids = [2]
        week = self.week(MONDAY, [(1, [(1, 1, []), (2, 1, [])])])
        totals = [self.total(1, {}, {1: 4}), self.total(2, {}, {2: 4})]
        self.assertEqual(self.assignments(self.suggest(week, totals)), {1: (1, 2)})

    def test_filling_slots_beats_usual_day_across_candidate_groups(self):
        self.inputs.teachers[3].duty_exempt = True
        self.inputs.allowed_days = {1: {1, 2}, 2: {1}}
        week = self.week(MONDAY, [(1, [(1, 1, [])]), (2, [(1, 1, [])])])
        last = self.week(MONDAY - timedelta(days=7), [(1, [(1, 1, [1])])])
        self.assertEqual(self.assignments(self.suggest(week, published=[last])), {1: (2, 1), 2: (1, 1)})

    def test_tied_usual_days_favor_the_most_recent_duty(self):
        self.inputs.teachers[2].duty_exempt = True
        self.inputs.teachers[3].duty_exempt = True
        week = self.week(MONDAY, [(1, [(1, 1, [])]), (2, [(1, 1, [])])])
        last = self.week(MONDAY - timedelta(days=7), [(2, [(1, 1, [1])])])
        earlier = self.week(MONDAY - timedelta(days=14), [(1, [(1, 1, [1])])])
        self.assertEqual(self.assignments(self.suggest(week, published=[earlier, last])), {1: (2, 1)})

    def test_same_place_balance_prefers_teacher_with_fewer_corrected_assignments_there(self):
        self.inputs.teachers[3].duty_exempt = True
        week = self.week(MONDAY, [(1, [(1, 1, [])])])
        previous = self.week(MONDAY - timedelta(days=7), [(1, [(1, 1, [1])]), (2, [(1, 1, [2])])])
        totals = [self.total(1, {1: 1}, {1: 5}), self.total(2, {1: 1, 2: 5})]

        self.assertEqual(self.assignments(self.suggest(week, totals, [previous])), {2: (1, 1)})

    def test_same_place_balance_still_solves_across_days_and_keeps_locked_assignment(self):
        self.inputs.allowed_days = {1: {1, 2}, 2: {1}}
        week = self.week(MONDAY, [(1, [(1, 1, []), (2, 1, [3])]), (2, [(1, 1, [])])])
        totals = [self.total(1, {2: 3}), self.total(2, {1: 3})]
        result = self.suggest(week, totals)

        self.assertEqual(self.assignments(result), {1: (2, 1), 2: (1, 1), 3: (1, 2)})
        self.assertTrue(result.days[0].posts[1].teachers[0].locked)

    def test_total_and_rotation_stay_ahead_of_same_place_balance(self):
        self.inputs.teachers[3].duty_exempt = True
        week = self.week(MONDAY, [(1, [(1, 1, []), (2, 1, [])])])
        previous = self.week(MONDAY - timedelta(days=7), [(1, [(2, 1, [1]), (1, 1, [2])])])
        totals = [self.total(1, {1: 3}), self.total(2, {2: 3})]
        self.assertEqual(self.assignments(self.suggest(week, totals, [previous])),
                         {1: (1, 1), 2: (1, 2)})

        week = self.week(MONDAY, [(1, [(1, 1, [])])])
        totals = [self.total(1, {1: 3}), self.total(2, {2: 4})]
        self.assertEqual(self.assignments(self.suggest(week, totals)), {1: (1, 1)})

    def test_leaves_all_cells_empty_when_no_candidate_is_eligible(self):
        self.inputs.blocked = {(teacher_id, 1) for teacher_id in self.inputs.teachers}
        week = self.week(MONDAY, [(1, [(1, 1, [])])])
        self.assertEqual(self.assignments(self.suggest(week)), {})

    def test_solver_fills_the_exact_requirement_for_each_weekday(self):
        yard = self.inputs.places[0].model_copy(update={"weekday_requirements": {1: 2, 2: 0}})
        self.inputs.days = [DutyDayInput(weekday=day, start_time=time(8, 20), end_time=time(14, 55)) for day in (1, 2, 3)]
        self.inputs.places = [yard]
        self.inputs.allowed_days = {1: {3}}
        schedule = solve(MONDAY, MONDAY + timedelta(days=2), self.inputs)
        posts = [day.posts[0] for day in schedule.weeks[0].days]
        self.assertEqual([post.required_teachers for post in posts], [2, 0, 1])
        self.assertEqual([len(post.teachers) for post in posts], [2, 0, 1])
        self.assertEqual([teacher.id for teacher in posts[2].teachers], [1])
