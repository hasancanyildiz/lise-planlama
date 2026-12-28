import { formatSchoolDate, weekdays } from './calendarData'
import { useState } from 'react'
import { DutyNotes, WeekTable } from './DutyDraft'
import type { DutyWeek } from './DutyDraft'

export type PersonalDutySchedule = {
  term_id: number
  term_name: string
  start_date: string
  end_date: string
  version: number
  weekly_chart?: DutyWeek[]
  duty_notes?: string[]
  assignments: {
    date: string
    place_name: string
    start_time: string
    end_time: string
  }[]
}

export default function TeacherDutySchedule({ schedule, error, focusDate }: {
  schedule: PersonalDutySchedule | undefined
  error: string
  focusDate: string
}) {
  const [selectedWeek, setSelectedWeek] = useState('')
  const charts = schedule?.weekly_chart ?? []
  const chart = charts.find((week) => week.starts_on === selectedWeek)
    ?? charts.find((week) => week.days.some((day) => day.date === focusDate))
    ?? charts.at(-1)
  return (
    <section className="card section-lessons">
      <h2>Nöbetlerim</h2>
      {error ? <p className="message error" role="alert">{error}</p>
        : !schedule ? <p className="muted">Henüz yayımlanmış nöbetiniz yok.</p>
        : <>
            <p className="muted">Yayımlanmış sürüm {schedule.version}</p>
            {schedule.assignments.length === 0
              ? <p className="muted">Bu çizelgede size atanmış nöbet yok.</p>
              : <div className="table-scroll">
              <table aria-label="Nöbetlerim">
                <thead><tr><th scope="col">Gün</th><th scope="col">Saat</th><th scope="col">Yer</th></tr></thead>
                <tbody>
                  {schedule.assignments.map((item) => {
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
            </div>}
            {chart && <details>
              <summary>Haftalık Nöbet Görünümüm</summary>
              <label>Hafta<select value={chart.starts_on} onChange={(event) => setSelectedWeek(event.target.value)}>
                {charts.map((week) => <option key={week.starts_on} value={week.starts_on}>{formatSchoolDate(week.starts_on)}</option>)}
              </select></label>
              <WeekTable week={chart} />
              <DutyNotes notes={chart.duty_notes} />
            </details>}
            <DutyNotes notes={schedule.duty_notes} />
          </>}
    </section>
  )
}
