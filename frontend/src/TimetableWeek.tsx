import { useState } from 'react'
import { placementTeacherNames, weekdays } from './calendarData'
import type { LessonSlot } from './calendarData'

export type TimetablePlacement = {
  lesson_id: number
  lesson_name: string
  slot_id: number
  section_id: number
  section_name: string
  teacher_id: number
  teacher_name: string
  co_teacher_id?: number | null
  co_teacher_name?: string | null
  third_teacher_id?: number | null
  third_teacher_name?: string | null
}

type View = 'teacher' | 'section'
const labelOrder = new Intl.Collator('tr', { numeric: true })

type GridLesson = {
  slot_id: number
  lesson_name: string
  detail: string
  edit?: { label: string; run: () => void }
}

export function TimetableGrid({ slots, lessons, label, editDisabled }: {
  slots: LessonSlot[]
  lessons: GridLesson[]
  label: string
  editDisabled?: boolean
}) {
  const lessonsBySlot = new Map(lessons.map((item) => [item.slot_id, item]))
  const days = [...new Set([1, 2, 3, 4, 5, ...slots.map((slot) => slot.weekday)])]
    .sort((left, right) => left - right)
  const periods = [...new Set([1, 2, 3, 4, 5, 6, 7, 8, ...slots.map((slot) => slot.period_number)])]
    .sort((left, right) => left - right)
  const slotByDayAndPeriod = new Map(slots.map((slot) => [slot.weekday + '/' + slot.period_number, slot]))

  return (
    <div className="table-scroll timetable-week-scroll" role="region" aria-label="Haftalık ders programı tablosu" tabIndex={0}>
      <table className="timetable-week" aria-label={label}>
        <thead>
          <tr><th scope="col">Gün</th>{periods.map((period) => <th key={period} scope="col">{period}. ders</th>)}</tr>
        </thead>
        <tbody>
          {days.map((day) => (
            <tr key={day}>
              <th scope="row">{weekdays[day - 1]}</th>
              {periods.map((period) => {
                const slot = slotByDayAndPeriod.get(day + '/' + period)
                const item = slot && lessonsBySlot.get(slot.id)
                return (
                  <td key={period} className={item ? 'timetable-lesson-cell' : undefined}
                    aria-label={slot ? undefined : 'Ders saati tanımlı değil'}>
                    {slot ? (
                      <>
                        <small className="timetable-slot-time">{slot.start_time.slice(0, 5)}–{slot.end_time.slice(0, 5)}</small>
                        {item ? (
                          <>
                            {item.edit ? (
                              <button type="button" className="text-button timetable-lesson-button"
                                disabled={editDisabled} onClick={item.edit.run}
                                aria-label={item.edit.label + ' · ' + weekdays[day - 1] + ' · ' + period + '. dersini düzenle'}>
                                {item.lesson_name}
                              </button>
                            ) : <strong>{item.lesson_name}</strong>}
                            <span className="muted">{item.detail}</span>
                          </>
                        ) : <span className="muted">Boş</span>}
                      </>
                    ) : <span className="muted">—</span>}
                  </td>
                )
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export default function TimetableWeek({ slots, placements, onEdit, editDisabled }: {
  slots: LessonSlot[]
  placements: TimetablePlacement[]
  onEdit?: (placement: TimetablePlacement) => void
  editDisabled?: boolean
}) {
  const [view, setView] = useState<View>('teacher')
  const [selection, setSelection] = useState<Partial<Record<View, number>>>({})
  const resources = new Map<number, string>()
  for (const item of placements) {
    if (view === 'teacher') {
      resources.set(item.teacher_id, item.teacher_name)
      if (item.co_teacher_id != null && item.co_teacher_name) resources.set(item.co_teacher_id, item.co_teacher_name)
      if (item.third_teacher_id != null && item.third_teacher_name) resources.set(item.third_teacher_id, item.third_teacher_name)
    }
    else resources.set(item.section_id, item.section_name)
  }
  const options = [...resources].sort((left, right) => labelOrder.compare(left[1], right[1]) || left[0] - right[0])
  const requested = selection[view]
  const selected = requested !== undefined && resources.has(requested) ? requested : options[0]?.[0]
  const lessons = placements
    .filter((item) => view === 'teacher'
      ? [item.teacher_id, item.co_teacher_id, item.third_teacher_id].includes(selected)
      : item.section_id === selected)
    .map((item) => ({
      slot_id: item.slot_id,
      lesson_name: item.lesson_name,
      detail: view === 'teacher' ? item.section_name : placementTeacherNames(item),
      edit: onEdit ? { label: item.lesson_name + ' · ' + item.section_name, run: () => onEdit(item) } : undefined,
    }))

  if (selected === undefined || !slots.length) return null
  return (
    <section className="section-lessons timetable-issues" aria-labelledby="timetable-week-heading">
      <h3 id="timetable-week-heading">Haftalık program</h3>
      <div className="timetable-view-controls">
        <div className="actions" role="group" aria-label="Program görünümü">
          <button type="button" className={view === 'teacher' ? 'primary' : 'secondary'}
            aria-pressed={view === 'teacher'} onClick={() => setView('teacher')}>Öğretmen görünümü</button>
          <button type="button" className={view === 'section' ? 'primary' : 'secondary'}
            aria-pressed={view === 'section'} onClick={() => setView('section')}>Şube görünümü</button>
        </div>
        <label>{view === 'teacher' ? 'Öğretmen' : 'Şube'}
          <select value={selected} onChange={(event) => {
            const id = Number(event.target.value)
            setSelection((current) => ({ ...current, [view]: id }))
          }}>
            {options.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </select>
        </label>
      </div>
      <TimetableGrid slots={slots} lessons={lessons} label={resources.get(selected) + ' haftalık ders programı'}
        editDisabled={editDisabled} />
    </section>
  )
}
