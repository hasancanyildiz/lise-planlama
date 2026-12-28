import WorkspaceHeading from './WorkspaceHeading'
import { useEffect, useState } from 'react'
import { api, errorMessage, HttpError } from './api'
import type { LessonSlot } from './calendarData'
import TeacherDutySchedule from './TeacherDutySchedule'
import type { PersonalDutySchedule } from './TeacherDutySchedule'
import TeacherWeek from './TeacherWeek'

type PersonalTimetable = {
  term_id: number
  term_name: string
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
  const terms = new Map(lessons.map((item) => [item.term_id, item.term_name]))
  for (const duty of duties) {
    if (!terms.has(duty.term_id)) terms.set(duty.term_id, duty.term_name)
  }
  const term = selectedTerm !== null && terms.has(selectedTerm) ? selectedTerm : terms.keys().next().value
  const lesson = lessons.find((item) => item.term_id === term)
  const duty = duties.find((item) => item.term_id === term)
  const bySlot = new Map(lesson?.placements.map((item) => [item.slot_id, item]))
  const lessonError = program?.lessons.status === 'rejected' ? errorMessage(program.lessons.reason) : ''
  const dutyError = program?.duties.status === 'rejected' ? errorMessage(program.duties.reason) : ''

  return (
    <main className="workspace calendar">
      <WorkspaceHeading title="Programım">
        {!!terms.size && <label>Dönem
          <select value={term} onChange={(event) => setSelectedTerm(Number(event.target.value))}>
            {[...terms].map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </select>
        </label>}
        <button className="secondary" type="button" disabled={program === null} onClick={() => {
          setProgram(null)
          setRefresh((value) => value + 1)
        }}>Programı yenile</button>
      </WorkspaceHeading>
      {program === null ? <p role="status">Program yükleniyor…</p> : (
        <>
          <section className="card section-lessons">
            <h2>Derslerim</h2>
            {lessonError ? <p className="message error" role="alert">{lessonError}</p>
              : !lesson ? <p className="muted">Henüz yayımlanmış ders programınız yok.</p>
              : <>
                  <p className="muted">Yayımlanmış sürüm {lesson.version}</p>
                  <TeacherWeek slots={lesson.slots} label="Haftalık ders programım" tableClass="timetable-week"
                    slotClass={(slot) => bySlot.has(slot.id) ? 'timetable-lesson-cell' : undefined}
                    renderSlot={(slot) => {
                      const item = bySlot.get(slot.id)
                      return <>
                        <small className="timetable-slot-time">{slot.start_time.slice(0, 5)}–{slot.end_time.slice(0, 5)}</small>
                        {item ? <><strong>{item.lesson_name}</strong> <span className="muted">{item.section_name}</span></>
                          : <span className="muted">Boş</span>}
                      </>
                    }} />
                </>}
          </section>
          <TeacherDutySchedule schedule={duty} error={dutyError} />
        </>
      )}
    </main>
  )
}
