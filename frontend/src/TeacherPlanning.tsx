import { useEffect, useState } from 'react'
import { api, errorMessage, HttpError, put } from './api'
import type { Teacher } from './api'
import { weekdays } from './calendarData'
import type { LessonSlot } from './calendarData'
import type { TimetablePlacement } from './TimetableWeek'

type Lesson = {
  id: number
  name: string
  section_id: number
  section_name: string
  teacher_ids: number[]
  teacher_names: string[]
  weekly_hours: number
  placed_hours: number
}

type PlanningView = {
  revision: number
  slots: LessonSlot[]
  unavailable_slot_ids: number[]
  preferred_slot_ids: number[]
  preferred_days_off: number[]
  placements: TimetablePlacement[]
  fixed_slot_ids: number[]
  lessons: Lesson[]
  obsolete_placements: number
}

const periods = Array.from({ length: 8 }, (_, i) => i + 1)

function matchesBranch(branch: string, lesson: string) {
  const key = (text: string) => text.toLocaleLowerCase('tr-TR').trim()
  const subject = key(branch)
  const name = key(lesson)
  if (!subject) return false
  if (name.includes(subject)) return true
  if (subject === 'ingilizce' && name === 'yabancı dil') return true
  if (subject === 'müzik' || subject === 'görsel sanatlar') return name.includes(subject) || name.includes('gsan')
  return key(subject.replace(/ öğretmenliği$/, '')).split(' ').filter((word) => word.length > 3)
    .some((word) => name.split(' ').includes(word))
}

export default function TeacherPlanning({ teacher, termId, availabilityVersion, onSessionExpired }: {
  teacher: Teacher
  termId: number
  availabilityVersion: number
  onSessionExpired: () => void
}) {
  const [view, setView] = useState<PlanningView | null>(null)
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const [notice, setNotice] = useState('')
  const [allSubjects, setAllSubjects] = useState(false)
  const [sectionId, setSectionId] = useState('')
  const [lessonId, setLessonId] = useState('')
  const [slotId, setSlotId] = useState<number | null>(null)
  const [placementLesson, setPlacementLesson] = useState('')
  const [fixedSlot, setFixedSlot] = useState(true)
  const path = `/api/terms/${termId}/timetable/teachers/${teacher.id}`

  useEffect(() => {
    const controller = new AbortController()
    void api<PlanningView>(path, { signal: controller.signal }).then(setView).catch((failure: unknown) => {
      if (controller.signal.aborted) return
      if (failure instanceof HttpError && failure.status === 401) onSessionExpired()
      else setError(errorMessage(failure))
    })
    return () => controller.abort()
  }, [path, availabilityVersion, onSessionExpired])

  async function act(operation: () => Promise<void>) {
    setPending(true)
    setError('')
    setNotice('')
    try {
      await operation()
    } catch (failure) {
      if (failure instanceof HttpError && failure.status === 401) onSessionExpired()
      else setError(errorMessage(failure))
    } finally {
      setPending(false)
    }
  }

  const assigned = view?.lessons.filter((lesson) => lesson.teacher_ids.includes(teacher.id)) ?? []
  const suggested = view?.lessons.filter((lesson) => lesson.teacher_ids.length < 3
    && !lesson.teacher_ids.includes(teacher.id) && (allSubjects || matchesBranch(teacher.branch, lesson.name))) ?? []
  const choices = [...new Map(suggested.map((lesson) => [lesson.section_id, lesson.section_name]))]
    .sort((a, b) => a[1].localeCompare(b[1], 'tr', { numeric: true }))
  const chosen = suggested.find((lesson) => String(lesson.id) === lessonId && String(lesson.section_id) === sectionId)
  const selectedSlot = view?.slots.find((slot) => slot.id === slotId)
  const placed = new Map(view?.placements.map((item) => [item.slot_id, item]))
  const fixedSlots = new Set(view?.fixed_slot_ids)
  const slotsByTime = new Map(view?.slots.map((slot) => [`${slot.weekday}/${slot.period_number}`, slot]))
  const closed = new Set(view?.unavailable_slot_ids)
  const preferred = new Set(view?.preferred_slot_ids)
  const preferredDaysOff = new Set(view?.preferred_days_off)

  function changeAssignment(lesson: Lesson, remove = false) {
    const ids = remove ? lesson.teacher_ids.filter((id) => id !== teacher.id) : [...lesson.teacher_ids, teacher.id]
    void act(async () => {
      await put(`/api/sections/${lesson.section_id}/lessons/${lesson.id}/teacher`, {
        teacher_id: ids[0] ?? null, co_teacher_id: ids[1] ?? null, third_teacher_id: ids[2] ?? null,
        expected_teacher_ids: lesson.teacher_ids,
      })
      setView(await api<PlanningView>(path))
      setLessonId('')
      setNotice(remove ? 'Ders ataması kaldırıldı.' : 'Ders öğretmene atandı.')
    })
  }

  function saveSlot(next: number | null) {
    if (!view || !selectedSlot) return
    void act(async () => {
      setView(await put<PlanningView>(path + '/slots/' + selectedSlot.id, {
        revision: view.revision, lesson_id: next, fixed: fixedSlot,
      }))
      setSlotId(null)
      setNotice(next === null ? 'Ders saati kaldırıldı.' : 'Ders saati kaydedildi.')
    })
  }

  function resetProgram() {
    if (!view?.placements.length || pending) return
    const count = view.placements.length
    const shared = view.placements.some((item) => item.co_teacher_id != null)
    const detail = shared ? ' Ortak ders saatleri diğer öğretmenin tablosundan da kalkar.' : ''
    if (!window.confirm(`${teacher.full_name} için yerleştirilen ${count} ders saati kaldırılsın mı? Ders atamaları korunur.${detail}`)) return
    void act(async () => {
      setView(await put<PlanningView>(path + '/reset', { revision: view.revision }))
      setSlotId(null)
      setPlacementLesson('')
      setNotice(`${count} ders saati kaldırıldı.`)
    })
  }

  return (
    <section className="card section-lessons">
      <h2>Haftalık Ders Programı</h2>
      {error && <p className="message error timetable-draft-error" role="alert">{error}</p>}
      {notice && <p className="message success" role="status">{notice}</p>}
      {!view ? (!error && <p role="status">Program yükleniyor…</p>) : <>
        <p className="muted">Önce öğretmene şube ve ders ata. Ardından tablodaki bir saate tıklayıp dersi yerleştir.</p>
        <p className="muted">Otomatik üretimde yerinde kalmasını istediğin dersler için “Saati sabitle” seçeneğini kullan.</p>
        <div className="actions">
          <button type="button" className="secondary" disabled={pending}
            onClick={() => void act(async () => setView(await api<PlanningView>(path)))}>Programı yenile</button>
          <button type="button" className="secondary" disabled={pending || view.placements.length === 0}
            onClick={resetProgram}>Ders saatlerini sıfırla</button>
        </div>
        <div className="file-export-fields">
          <label className="checkbox-label"><input type="checkbox" checked={allSubjects} disabled={pending}
            onChange={(event) => { setAllSubjects(event.target.checked); setSectionId(''); setLessonId('') }} />
            Tüm dersleri göster
          </label>
          <label>Şube<select value={sectionId} disabled={pending} onChange={(event) => {
            setSectionId(event.target.value); setLessonId('')
          }}>
            <option value="">Şube seç</option>
            {choices.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </select></label>
          <label>Ders<select value={lessonId} disabled={pending || !sectionId} onChange={(event) => setLessonId(event.target.value)}>
            <option value="">Ders seç</option>
            {suggested.filter((lesson) => String(lesson.section_id) === sectionId).map((lesson) =>
              <option key={lesson.id} value={lesson.id}>{lesson.name} · {lesson.weekly_hours} saat{lesson.teacher_names.length ? ' · ' + lesson.teacher_names.join(', ') : ''}</option>)}
          </select></label>
          <button type="button" className="secondary" disabled={pending || !chosen}
            onClick={() => chosen && changeAssignment(chosen)}>{chosen?.teacher_ids.length ? 'Ortak öğretmen olarak ata' : 'Dersi ata'}</button>
        </div>
        {assigned.length > 0 && <ul className="duty-assignments">
          {assigned.map((lesson) => <li key={lesson.id}>
            <span>{lesson.section_name} · {lesson.name} · {lesson.placed_hours}/{lesson.weekly_hours} saat
              {lesson.teacher_ids.length > 1 ? ' · Ortak ders' : ''}</span>
            <button type="button" className="text-button" disabled={pending || lesson.placed_hours > 0}
              onClick={() => changeAssignment(lesson, true)}>Atamayı kaldır</button>
          </li>)}
        </ul>}
        {view.obsolete_placements > 0 && <p className="muted">
          Silinen ders veya saatlere ait {view.obsolete_placements} yerleşim sonraki kayıtta taslaktan çıkarılır.
        </p>}
        <div className="table-scroll timetable-week-scroll" role="region" aria-label="Öğretmen ders programı" tabIndex={0}>
          <table className="timetable-week">
            <thead><tr><th scope="col">Gün</th>{periods.map((period) => <th key={period} scope="col">{period}. ders</th>)}</tr></thead>
            <tbody>{weekdays.slice(0, 5).map((day, index) => <tr key={day}>
              <th scope="row">
                {day}
                {preferredDaysOff.has(index + 1) && <small className="timetable-day-preference">Mümkünse boş</small>}
              </th>
              {periods.map((period) => {
                const slot = slotsByTime.get(`${index + 1}/${period}`)
                const item = slot ? placed.get(slot.id) : undefined
                const unavailable = slot && closed.has(slot.id)
                return <td key={period} className={item ? 'timetable-lesson-cell' : undefined}>
                  {slot ? <>
                    <small className="timetable-slot-time">{slot.start_time.slice(0, 5)}–{slot.end_time.slice(0, 5)}</small>
                    <button type="button" className="text-button" disabled={pending || (!item && (unavailable || !assigned.length))}
                      aria-label={`${day} ${period}. ders · ${item?.lesson_name ?? (unavailable ? 'Derse giremez' : 'Ders seç')}`}
                      aria-pressed={slot.id === slotId}
                      onClick={() => {
                        setSlotId(slot.id)
                        setPlacementLesson(item ? String(item.lesson_id) : '')
                        setFixedSlot(!item || fixedSlots.has(slot.id))
                      }}>
                      {item?.lesson_name ?? (unavailable ? 'Derse giremez' : 'Ders seç')}
                    </button>
                    {item && <small>{item.section_name}{unavailable ? ' · Derse giremez' : ''}</small>}
                    {fixedSlots.has(slot.id) && <small>Sabit</small>}
                    {preferred.has(slot.id) && <small className="muted">Tercih</small>}
                  </> : <span className="muted">—</span>}
                </td>
              })}
            </tr>)}</tbody>
          </table>
        </div>
        {selectedSlot && <form className="section-copy" onSubmit={(event) => {
          event.preventDefault()
          if (placementLesson) saveSlot(Number(placementLesson))
        }}>
          <label>{weekdays[selectedSlot.weekday - 1]} · {selectedSlot.period_number}. ders
            <select value={placementLesson} disabled={pending || closed.has(selectedSlot.id)}
              onChange={(event) => setPlacementLesson(event.target.value)}>
              <option value="">Ders seç</option>
              {assigned.map((lesson) => <option key={lesson.id} value={lesson.id}
                disabled={lesson.placed_hours >= lesson.weekly_hours && placed.get(selectedSlot.id)?.lesson_id !== lesson.id}>
                {lesson.section_name} · {lesson.name} · {lesson.placed_hours}/{lesson.weekly_hours}
              </option>)}
            </select>
          </label>
          <label className="checkbox-label">
            <input type="checkbox" checked={fixedSlot} disabled={pending || closed.has(selectedSlot.id)}
              onChange={(event) => setFixedSlot(event.target.checked)} />
            Saati sabitle
          </label>
          <div className="actions">
            <button className="primary" disabled={pending || !placementLesson || closed.has(selectedSlot.id)}>Ders saatini kaydet</button>
            {placed.has(selectedSlot.id) && <button type="button" className="secondary" disabled={pending}
              onClick={() => saveSlot(null)}>Saati kaldır</button>}
            <button type="button" className="secondary" disabled={pending} onClick={() => setSlotId(null)}>Vazgeç</button>
          </div>
        </form>}
      </>}
    </section>
  )
}
