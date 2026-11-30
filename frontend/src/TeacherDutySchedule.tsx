import { useEffect, useState } from 'react'
import { api, errorMessage, HttpError } from './api'
import { formatSchoolDate, weekdays } from './calendarData'

type PersonalSchedule = {
  term_id: number
  term_name: string
  version: number
  assignments: {
    date: string
    place_name: string
    start_time: string
    end_time: string
  }[]
}

export default function TeacherDutySchedule({ onSessionExpired }: { onSessionExpired: () => void }) {
  const [schedules, setSchedules] = useState<PersonalSchedule[] | null>(null)
  const [selectedTerm, setSelectedTerm] = useState<number | null>(null)
  const [error, setError] = useState('')
  const selected = schedules?.find((item) => item.term_id === selectedTerm) ?? schedules?.[0]

  useEffect(() => {
    const controller = new AbortController()
    void api<PersonalSchedule[]>('/api/me/duty-schedules', { signal: controller.signal })
      .then(setSchedules)
      .catch((failure: unknown) => {
        if (controller.signal.aborted) return
        if (failure instanceof HttpError && failure.status === 401) onSessionExpired()
        else setError(errorMessage(failure))
      })
    return () => controller.abort()
  }, [onSessionExpired])

  return (
    <main className="workspace calendar">
      <h1>Programım</h1>
      <section className="card section-lessons">
        <h2>Nöbetlerim</h2>
        {error ? <p className="message error" role="alert">{error}</p>
          : schedules === null ? <p role="status">Nöbetler yükleniyor…</p>
          : !selected ? <p className="muted">Henüz yayımlanmış nöbetiniz yok.</p>
          : <>
              <label className="duty-draft-week">Dönem
                <select value={selected.term_id} onChange={(event) => setSelectedTerm(Number(event.target.value))}>
                  {schedules.map((item) => <option key={item.term_id} value={item.term_id}>{item.term_name}</option>)}
                </select>
              </label>
              <p className="muted">Yayımlanmış sürüm {selected.version}</p>
              <div className="table-scroll">
                <table aria-label="Nöbetlerim">
                  <thead><tr><th scope="col">Gün</th><th scope="col">Saat</th><th scope="col">Yer</th></tr></thead>
                  <tbody>
                    {selected.assignments.map((item) => {
                      const weekday = (new Date(item.date).getUTCDay() + 6) % 7
                      return (
                        <tr key={item.date}>
                          <th scope="row">{weekdays[weekday]}<br />{formatSchoolDate(item.date)}</th>
                          <td>{item.start_time.slice(0, 5)}–{item.end_time.slice(0, 5)}</td>
                          <td>{item.place_name}</td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            </>}
      </section>
    </main>
  )
}
