import { formatSchoolDate, weekdays } from './calendarData'

export type PersonalDutySchedule = {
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

export default function TeacherDutySchedule({ schedule, error }: {
  schedule: PersonalDutySchedule | undefined
  error: string
}) {
  return (
    <section className="card section-lessons">
      <h2>Nöbetlerim</h2>
      {error ? <p className="message error" role="alert">{error}</p>
        : !schedule ? <p className="muted">Henüz yayımlanmış nöbetiniz yok.</p>
        : <>
            <p className="muted">Yayımlanmış sürüm {schedule.version}</p>
            <div className="table-scroll">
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
            </div>
          </>}
    </section>
  )
}
