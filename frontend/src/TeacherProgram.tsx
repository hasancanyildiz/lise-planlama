import WorkspaceHeading from './WorkspaceHeading'
import { useEffect, useState } from 'react'
import { api, errorMessage, HttpError } from './api'
import { formatSchoolDate, offsetSchoolDate, schoolToday, weekdays } from './calendarData'
import type { LessonSlot } from './calendarData'
import TeacherDutySchedule from './TeacherDutySchedule'
import type { PersonalDutySchedule } from './TeacherDutySchedule'
import { TimetableGrid } from './TimetableWeek'

type PersonalTimetable = {
  term_id: number
  term_name: string
  start_date: string
  end_date: string
  version: number
  slots: LessonSlot[]
  placements: { slot_id: number; lesson_name: string; section_name: string }[]
}

type ProgramResults = {
  lessons: PromiseSettledResult<PersonalTimetable[]>
  duties: PromiseSettledResult<PersonalDutySchedule[]>
}

export default function TeacherProgram({ onSessionExpired }: { onSessionExpired: () => void }) {
  const [program, setProgram] = useState<ProgramResults | null>(null)
  const [selectedTerm, setSelectedTerm] = useState<number | null>(null)
  const [refresh, setRefresh] = useState(0)
  const [selectedDate, setSelectedDate] = useState('')
  const [showWeekly, setShowWeekly] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    const options = { signal: controller.signal }
    void Promise.allSettled([
      api<PersonalTimetable[]>('/api/me/timetables', options),
      api<PersonalDutySchedule[]>('/api/me/duty-schedules', options),
    ]).then(([lessons, duties]) => {
      if (controller.signal.aborted) return
      if ([lessons, duties].some((item) =>
        item.status === 'rejected' && item.reason instanceof HttpError && item.reason.status === 401
      )) {
        onSessionExpired()
        return
      }
      setProgram({ lessons, duties })
    })
    return () => controller.abort()
  }, [onSessionExpired, refresh])

  const lessons = program?.lessons.status === 'fulfilled' ? program.lessons.value : []
  const duties = program?.duties.status === 'fulfilled' ? program.duties.value : []
  const today = schoolToday()
  const terms = new Map<number, PersonalTimetable | PersonalDutySchedule>(lessons.map((item) => [item.term_id, item]))
  for (const duty of duties) {
    if (!terms.has(duty.term_id)) terms.set(duty.term_id, duty)
  }
  const activeTerm = [...terms.values()].find((item) => item.start_date <= today && today <= item.end_date)
  const term = (selectedTerm === null ? undefined : terms.get(selectedTerm))
    ?? activeTerm ?? terms.values().next().value
  const termId = term?.term_id
  const date = term
    ? [selectedDate, today, term.start_date].find((value) => term.start_date <= value && value <= term.end_date) ?? today
    : today
  const weekday = (new Date(date).getUTCDay() + 6) % 7
  const lesson = lessons.find((item) => item.term_id === termId)
  const duty = duties.find((item) => item.term_id === termId)
  const bySlot = new Map(lesson?.placements.map((item) => [item.slot_id, item]))
  const lessonError = program?.lessons.status === 'rejected' ? errorMessage(program.lessons.reason) : ''
  const dutyError = program?.duties.status === 'rejected' ? errorMessage(program.duties.reason) : ''
  const dailyLessons = (lesson?.slots ?? []).filter((slot) => slot.weekday === weekday + 1 && bySlot.has(slot.id))
    .sort((a, b) => a.period_number - b.period_number)
  const dailyDuties = duty?.assignments.filter((item) => item.date === date) ?? []

  return (
    <main className="workspace calendar">
      <WorkspaceHeading title="Programım">
        {!!terms.size && <label>Dönem
          <select value={termId} onChange={(event) => {
            setSelectedDate('')
            setSelectedTerm(Number(event.target.value))
          }}>
            {[...terms].map(([id, item]) => <option key={id} value={id}>{item.term_name}</option>)}
          </select>
        </label>}
        <button className="secondary" type="button" disabled={program === null} onClick={() => {
          setProgram(null)
          setRefresh((value) => value + 1)
        }}>Programı yenile</button>
      </WorkspaceHeading>
      {program === null ? <p role="status">Program yükleniyor…</p> : (
        <>
          <nav className="workspace-view-nav teacher-mobile-nav" aria-label="Program Görünümleri">
            <button type="button" aria-pressed={!showWeekly} onClick={() => setShowWeekly(false)}>Günlük</button>
            <button type="button" aria-pressed={showWeekly} onClick={() => setShowWeekly(true)}>Haftalık</button>
          </nav>
          {!showWeekly && <section className="card section-lessons teacher-mobile-day" aria-labelledby="teacher-day-title">
            <h2 id="teacher-day-title">{weekdays[weekday]} · {formatSchoolDate(date)}</h2>
            {term && <div className="actions teacher-date-tools">
              <label><span>Gün Seç</span><input type="date" value={date} min={term.start_date} max={term.end_date}
                onChange={(event) => {
                  const value = event.currentTarget.value
                  if (value >= term.start_date && value <= term.end_date) setSelectedDate(value)
                }} /></label>
              <button className="secondary" type="button" disabled={date <= term.start_date}
                onClick={() => setSelectedDate(offsetSchoolDate(date, -1))}>Önceki Gün</button>
              <button className="secondary" type="button" disabled={date >= term.end_date}
                onClick={() => setSelectedDate(offsetSchoolDate(date, 1))}>Sonraki Gün</button>
              <button className="secondary" type="button" disabled={date === today || today < term.start_date || today > term.end_date}
                onClick={() => setSelectedDate(today)}>Bugün</button>
            </div>}
            <section className="teacher-agenda" aria-labelledby="teacher-daily-lessons">
              <h3 id="teacher-daily-lessons">Derslerim</h3>
              {lessonError ? <p className="message error" role="alert">{lessonError}</p>
                : !lesson ? <p className="muted">Bu dönemde yayımlanmış ders programınız yok.</p>
                : dailyLessons.length === 0 ? <p className="muted">Bu gün dersiniz yok.</p>
                : <ul>{dailyLessons.map((slot) => {
                  const item = bySlot.get(slot.id)
                  return <li key={slot.id}>
                    <span>{slot.start_time.slice(0, 5)}–{slot.end_time.slice(0, 5)}<small>{slot.period_number}. ders</small></span>
                    <span><strong>{item?.lesson_name}</strong><small>{item?.section_name}</small></span>
                  </li>
                })}</ul>}
            </section>
            <section className="teacher-agenda" aria-labelledby="teacher-daily-duty">
              <h3 id="teacher-daily-duty">Nöbetim</h3>
              {dutyError ? <p className="message error" role="alert">{dutyError}</p>
                : dailyDuties.length === 0 ? <p className="muted">Bu gün için yayımlanmış nöbet göreviniz yok.</p>
                : <ul>{dailyDuties.map((item) => <li key={item.place_name + item.start_time}>
                  <span>{item.start_time.slice(0, 5)}–{item.end_time.slice(0, 5)}</span><strong>{item.place_name}</strong>
                </li>)}</ul>}
            </section>
          </section>}
          <div className="teacher-weekly-program" data-mobile-visible={showWeekly}>
          <section className="card section-lessons">
            <h2>Derslerim</h2>
            {lessonError ? <p className="message error" role="alert">{lessonError}</p>
              : !lesson ? <p className="muted">Henüz yayımlanmış ders programınız yok.</p>
              : <>
                  <p className="muted">Yayımlanmış sürüm {lesson.version}</p>
                  <TimetableGrid slots={lesson.slots} label="Haftalık ders programım"
                    lessons={lesson.placements.map((item) => ({ ...item, detail: item.section_name }))} />
                </>}
          </section>
          <TeacherDutySchedule key={termId} schedule={duty} error={dutyError} focusDate={date} />
          </div>
        </>
      )}
    </main>
  )
}
