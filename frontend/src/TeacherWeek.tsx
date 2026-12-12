import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { weekdays } from './calendarData'
import type { LessonSlot } from './calendarData'

const mobileQuery = '(max-width: 48rem)'

export default function TeacherWeek({ slots, label, tableClass, renderDay, renderSlot, slotClass }: {
  slots: LessonSlot[]
  label: string
  tableClass: string
  renderDay?: (weekday: number) => ReactNode
  renderSlot: (slot: LessonSlot) => ReactNode
  slotClass?: (slot: LessonSlot) => string | undefined
}) {
  const [mobile, setMobile] = useState(() => window.matchMedia(mobileQuery).matches)
  const [showWeek, setShowWeek] = useState(false)
  const [selectedDay, setSelectedDay] = useState(0)

  useEffect(() => {
    const query = window.matchMedia(mobileQuery)
    const update = () => setMobile(query.matches)
    query.addEventListener('change', update)
    update()
    return () => query.removeEventListener('change', update)
  }, [])

  const days = [...new Set(slots.map((slot) => slot.weekday))].sort((a, b) => a - b)
  const periods = [...new Set(slots.map((slot) => slot.period_number))].sort((a, b) => a - b)
  const day = days.includes(selectedDay) ? selectedDay : days[0]
  const slotsByTime = new Map(slots.map((slot) => [slot.weekday + '/' + slot.period_number, slot]))
  if (!day) return null

  return <>
    {mobile && <div className="actions teacher-week-controls">
      {!showWeek && <label>Gün Seç
        <select value={day} onChange={(event) => setSelectedDay(Number(event.target.value))}>
          {days.map((weekday) => <option value={weekday} key={weekday}>{weekdays[weekday - 1]}</option>)}
        </select>
      </label>}
      <button className="secondary" type="button" aria-pressed={showWeek} onClick={() => setShowWeek(!showWeek)}>
        {showWeek ? 'Tek Günü Göster' : 'Haftalık Tabloyu Göster'}
      </button>
    </div>}
    {mobile && !showWeek ? <section className="teacher-day-view" aria-label={label + ' · ' + weekdays[day - 1]}>
      <h3>{weekdays[day - 1]}</h3>
      {renderDay?.(day)}
      <ol>{slots.filter((slot) => slot.weekday === day).sort((a, b) => a.period_number - b.period_number).map((slot) => (
        <li key={slot.id} className={slotClass?.(slot)}>
          <strong>{slot.period_number}. Ders</strong>
          <div>{renderSlot(slot)}</div>
        </li>
      ))}</ol>
    </section> : <div className="table-scroll timetable-week-scroll" role="region" aria-label={label} tabIndex={0}>
      <table className={tableClass} aria-label={label}>
        <thead><tr><th scope="col">Gün</th>{periods.map((period) => <th key={period} scope="col">{period}. Ders</th>)}</tr></thead>
        <tbody>{days.map((weekday) => <tr key={weekday}>
          <th scope="row"><span>{weekdays[weekday - 1]}</span>{renderDay?.(weekday)}</th>
          {periods.map((period) => {
            const slot = slotsByTime.get(weekday + '/' + period)
            return slot
              ? <td key={period} className={slotClass?.(slot)}>{renderSlot(slot)}</td>
              : <td key={period} className="availability-empty">—</td>
          })}
        </tr>)}</tbody>
      </table>
    </div>}
  </>
}
