import { absent, lessons, sections, slots, teachers, weeks } from './demoSchool'

export type Teacher = typeof teachers[number]
export type Lesson = { section: string; day: number; time: string; teacherId: number; subject: string }
export type DutyGrid = (number | null)[][]
export type School = {
  version: 2
  teachers: Teacher[]
  sections: string[]
  schedule: Lesson[]
  published: Lesson[]
  weeks: { start: string; grid: DutyGrid; published: DutyGrid | null }[]
  assignments: Record<string, number>
}

export function initialDemo(previous: Record<string, string> = {}): School {
  const schedule = lessons.map(({ teacher, ...slot }) => ({ ...slot, teacherId: teacher.id, subject: teacher.subject }))
  const school: School = {
    version: 2, teachers: structuredClone(teachers), sections: [...sections],
    schedule, published: structuredClone(schedule),
    weeks: weeks.map(week => {
      const grid = week.days.map(day => day.duties.map(duty => duty.teacher.id))
      return { start: week.start, grid, published: week.draft ? null : structuredClone(grid) }
    }),
    assignments: {},
  }
  for (const slot of slots) {
    const teacher = teachers.find(person => person.name === (previous[slot.key] ?? slot.row[3]))
    if (teacher) school.assignments[slot.row[0]] = teacher.id
  }
  return school
}

export type DemoProps = {
  school: School
  change: (edit: (next: School) => void, notice: string) => void
}

export function vacancies(school: School) {
  const duty = school.weeks[0].published?.[0] ?? []
  return school.published.filter(l => l.day === 0 && l.teacherId === absent.id)
    .sort((a,b) => a.time.localeCompare(b.time))
    .map(lesson => ({
      ...lesson,
      candidates: school.teachers.filter(t => t.id !== absent.id && duty.includes(t.id) &&
        !school.published.some(l => l.day === 0 && l.time === lesson.time && l.teacherId === t.id)),
    }))
}

export function reconcileAssignments(school: School) {
  const rows = vacancies(school)
  for (const [time, id] of Object.entries(school.assignments)) {
    if (!rows.some(row => row.time === time && row.candidates.some(t => t.id === id))) {
      delete school.assignments[time]
    }
  }
}

export function fillDuties(school: School, week: number) {
  const grid = school.weeks[week].grid
  const used = new Set(grid.flat())
  const history = school.weeks.filter((w,i) => i !== week && w.published)
  const totals = (id: number, place?: number) => history.filter(w =>
    w.published?.some(row => place === undefined ? row.includes(id) : row[place] === id)).length
  grid.forEach((row, day) => row.forEach((id, place) => {
    if (id !== null) return
    const candidate = school.teachers.filter(t => t.dutyDay === day && !used.has(t.id))
      .sort((a,b) => totals(a.id) - totals(b.id) || totals(a.id, place) - totals(b.id, place))[0]
    if (candidate) {
      row[place] = candidate.id
      used.add(candidate.id)
    }
  }))
}
