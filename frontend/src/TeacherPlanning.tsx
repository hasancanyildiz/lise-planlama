import { useEffect, useRef, useState, type FormEvent } from 'react'
import { api, errorMessage, HttpError, put } from './api'
import type { Teacher } from './api'
import { weekdays } from './calendarData'
import type { LessonSlot } from './calendarData'
import type { TimetablePlacement } from './TimetableWeek'
import TeacherWeek from './TeacherWeek'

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

export default function TeacherPlanning({ teacher, termId, availabilityVersion, onTeacherUpdated, onSessionExpired }: {
  teacher: Teacher
  termId: number
  availabilityVersion: number
  onTeacherUpdated: (teacher: Teacher) => void
  onSessionExpired: () => void
}) {
  const [view, setView] = useState<PlanningView | null>(null)
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const [notice, setNotice] = useState('')
  const [editingWorkload, setEditingWorkload] = useState(false)
  const [allSubjects, setAllSubjects] = useState(false)
  const [sectionId, setSectionId] = useState('')
  const [lessonId, setLessonId] = useState('')
  const [slotId, setSlotId] = useState<number | null>(null)
  const [placementLesson, setPlacementLesson] = useState('')
  const [fixedSlot, setFixedSlot] = useState(true)
  const assignmentDialog = useRef<HTMLDialogElement>(null)
  const slotDialog = useRef<HTMLDialogElement>(null)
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
    && !lesson.teacher_ids.includes(teacher.id) && (allSubjects || matchesBranch(teacher.branch, lesson.name)))
    .sort((a, b) => Number(matchesBranch(teacher.branch, b.name)) - Number(matchesBranch(teacher.branch, a.name))) ?? []
  const choices = [...new Map(suggested.map((lesson) => [lesson.section_id, lesson.section_name]))]
    .sort((a, b) => a[1].localeCompare(b[1], 'tr', { numeric: true }))
  const chosen = suggested.find((lesson) => String(lesson.id) === lessonId && String(lesson.section_id) === sectionId)
  const selectedSlot = view?.slots.find((slot) => slot.id === slotId)
  const placed = new Map(view?.placements.map((item) => [item.slot_id, item]))
  const fixedSlots = new Set(view?.fixed_slot_ids)
  const closed = new Set(view?.unavailable_slot_ids)
  const preferred = new Set(view?.preferred_slot_ids)
  const preferredDaysOff = new Set(view?.preferred_days_off)
  const assignedHours = assigned.reduce((sum, lesson) => sum + lesson.weekly_hours, 0)
  const placedHours = assigned.reduce((sum, lesson) => sum + lesson.placed_hours, 0)

  function saveWorkload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const fields = new FormData(event.currentTarget)
    const target = fields.get('target')
    const limit = fields.get('limit')
    void act(async () => {
      onTeacherUpdated(await put<Teacher>(`/api/teachers/${teacher.id}/workload`, {
        target_weekly_lessons: target === '' ? null : Number(target),
        max_weekly_lessons: limit === '' ? null : Number(limit),
      }))
      setEditingWorkload(false)
      setNotice('Haftalık ders hedefi ve sınırı kaydedildi.')
    })
  }

  function changeAssignment(lesson: Lesson, remove = false) {
    const ids = remove ? lesson.teacher_ids.filter((id) => id !== teacher.id) : [...lesson.teacher_ids, teacher.id]
    void act(async () => {
      await put(`/api/sections/${lesson.section_id}/lessons/${lesson.id}/teacher`, {
        teacher_id: ids[0] ?? null, co_teacher_id: ids[1] ?? null, third_teacher_id: ids[2] ?? null,
        expected_teacher_ids: lesson.teacher_ids,
      })
      setView(await api<PlanningView>(path))
      setLessonId('')
      if (!remove) assignmentDialog.current?.close()
      setNotice(remove ? 'Ders ataması kaldırıldı.' : 'Ders öğretmene atandı.')
    })
  }

  function saveSlot(next: number | null) {
    if (!view || !selectedSlot) return
    void act(async () => {
      setView(await put<PlanningView>(path + '/slots/' + selectedSlot.id, {
        revision: view.revision, lesson_id: next, fixed: fixedSlot,
      }))
      slotDialog.current?.close()
      setNotice(next === null ? 'Ders saati kaldırıldı.' : 'Ders saati kaydedildi.')
    })
  }

  function clearAssignments() {
    if (!view || !assigned.length || pending) return
    if (!window.confirm(
      `${teacher.full_name} için bu dönemdeki ${assigned.length} ders ataması temizlensin mi? `
      + `${placedHours} yerleştirilmiş ders saati etkilenir. Ortak dersler diğer öğretmenlerin programında kalır.`,
    )) return
    void act(async () => {
      setView(await put<PlanningView>(path + '/assignments/clear', {
        revision: view.revision,
        expected_assignments: Object.fromEntries(assigned.map((lesson) => [lesson.id, lesson.teacher_ids])),
      }))
      setLessonId('')
      setSlotId(null)
      setPlacementLesson('')
      setNotice(`${assigned.length} ders ataması temizlendi.`)
    })
  }

  function resetProgram() {
    if (!view?.placements.length || pending) return
    const count = view.placements.length
    const shared = view.placements.some((item) => item.co_teacher_id != null || item.third_teacher_id != null)
    const detail = shared ? ' Ortak ders saatleri diğer öğretmenlerin tablolarından da kalkar.' : ''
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
      <div className="actions roster-heading">
        <h2>Haftalık Ders Programı</h2>
        {view && <div className="actions">
          <button type="button" className="secondary" disabled={pending}
            onClick={() => void act(async () => setView(await api<PlanningView>(path)))}>Programı Yenile</button>
          <button type="button" className="primary" aria-haspopup="dialog" disabled={pending} onClick={() => {
            setError('')
            setAllSubjects(false)
            setSectionId('')
            setLessonId('')
            assignmentDialog.current?.showModal()
          }}>+ Ders Ata</button>
        </div>}
      </div>
      {error && <p className="message error timetable-draft-error" role="alert">{error}</p>}
      {notice && <p className="message success" role="status">{notice}</p>}
      <div className="actions">
        <span>Haftalık hedef <strong>{teacher.target_weekly_lessons ?? 'Belirlenmedi'}</strong></span>
        <span>Haftalık sınır <strong>{teacher.max_weekly_lessons ?? 'Belirlenmedi'}</strong></span>
        <button type="button" className="secondary" disabled={pending} aria-expanded={editingWorkload}
          aria-controls={editingWorkload ? 'teacher-program-workload' : undefined}
          onClick={() => setEditingWorkload((open) => !open)}>Hedef Ve Sınırı Düzenle</button>
      </div>
      {editingWorkload && <form id="teacher-program-workload" className="stack" onSubmit={saveWorkload}>
        <div className="actions">
          <label>Haftalık Hedef Ders Saati
            <input name="target" type="number" min={0} max={2_147_483_647} step={1} defaultValue={teacher.target_weekly_lessons ?? ''} />
          </label>
          <label>Haftalık Ders Sınırı
            <input name="limit" type="number" min={0} max={2_147_483_647} step={1} defaultValue={teacher.max_weekly_lessons ?? ''} />
          </label>
        </div>
        <small className="muted">Boş bıraktığınız alan için değer tanımlanmaz. 0 sınırı ders atamayı engeller.</small>
        <div className="actions roster-footer">
          <button type="button" className="secondary" disabled={pending} onClick={() => setEditingWorkload(false)}>Vazgeç</button>
          <button type="submit" className="primary" disabled={pending}>Hedef Ve Sınırı Kaydet</button>
        </div>
      </form>}
      {!view ? (!error && <p role="status">Program yükleniyor…</p>) : <>
        <p className="teacher-program-summary">Atanan {assignedHours} Saat · Yerleştirilen {placedHours} Saat · Kalan {assignedHours - placedHours} Saat</p>
        {assigned.length > 0 ? <details className="roster-disclosure">
          <summary>Atanan Dersler ({assigned.length})</summary>
          <button type="button" className="secondary roster-danger" disabled={pending}
            onClick={clearAssignments}>Tüm Atamaları Temizle</button>
          <ul className="duty-assignments">
            {assigned.map((lesson) => <li key={lesson.id}>
              <span>{lesson.section_name} · {lesson.name} · {lesson.placed_hours}/{lesson.weekly_hours} saat
                {lesson.teacher_ids.length > 1 ? ' · Ortak ders' : ''}</span>
              <div>
                <button type="button" className="text-button roster-danger" disabled={pending || lesson.placed_hours > 0}
                  aria-label={lesson.section_name + ' ' + lesson.name + ' atamasını kaldır'}
                  onClick={() => changeAssignment(lesson, true)}>Atamayı Kaldır</button>
                {lesson.placed_hours > 0 && <small className="muted teacher-assignment-hint">Önce yerleştirilen saatleri kaldırın.</small>}
              </div>
            </li>)}
          </ul>
        </details> : <p className="muted">Programa ders yerleştirmek için önce öğretmene ders ata.</p>}
        {view.obsolete_placements > 0 && <p className="muted">
          Silinen ders veya saatlere ait {view.obsolete_placements} yerleşim sonraki kayıtta taslaktan çıkarılır.
        </p>}
        {!view.slots.length && <p className="muted">Programı düzenlemek için önce dönemin ders saatlerini kaydet.</p>}
        <TeacherWeek slots={view.slots} label="Öğretmen Ders Programı" tableClass="timetable-week"
          renderDay={(day) => preferredDaysOff.has(day) && <small className="timetable-day-preference">Mümkünse Boş</small>}
          slotClass={(slot) => placed.has(slot.id) ? 'timetable-lesson-cell' : closed.has(slot.id) ? 'availability-empty' : undefined}
          renderSlot={(slot) => {
            const item = placed.get(slot.id)
            const unavailable = closed.has(slot.id)
            const name = item?.lesson_name ?? (unavailable ? 'Derse Giremez' : 'Ders Seç')
            return <>
              <small className="timetable-slot-time">{slot.start_time.slice(0, 5)}–{slot.end_time.slice(0, 5)}</small>
              <button type="button" className="text-button timetable-lesson-button" aria-haspopup="dialog"
                disabled={pending || (!item && (unavailable || !assigned.length))}
                aria-label={weekdays[slot.weekday - 1] + ' ' + slot.period_number + '. ders · ' + name}
                onClick={() => {
                  setError('')
                  setSlotId(slot.id)
                  setPlacementLesson(item ? String(item.lesson_id) : '')
                  setFixedSlot(!item || fixedSlots.has(slot.id))
                  slotDialog.current?.showModal()
                }}>{name}</button>
              {item && <small>{item.section_name}{unavailable ? ' · Derse Giremez' : ''}</small>}
              {fixedSlots.has(slot.id) && <small>Sabit</small>}
              {preferred.has(slot.id) && <small className="muted">Tercih</small>}
            </>
          }} />
        <div className="actions roster-trash-actions">
          <button type="button" className="secondary roster-danger" disabled={pending || view.placements.length === 0}
            onClick={resetProgram}>Ders Saatlerini Sıfırla</button>
        </div>
      </>}
      <dialog ref={assignmentDialog} className="card timetable-edit" aria-labelledby="teacher-assignment-title"
        onCancel={(event) => { if (pending) event.preventDefault() }} onClose={() => setError('')}>
        <h3 id="teacher-assignment-title">Ders Ata</h3>
        <form onSubmit={(event) => { event.preventDefault(); if (chosen) changeAssignment(chosen) }}>
          <label>Şube<select value={sectionId} disabled={pending} onChange={(event) => {
            setSectionId(event.target.value)
            setLessonId('')
            setError('')
          }} required>
            <option value="">Şube seç</option>
            {choices.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </select></label>
          <label>Ders<select value={lessonId} disabled={pending || !sectionId} onChange={(event) => {
            setLessonId(event.target.value)
            setError('')
          }} required>
            <option value="">Ders seç</option>
            {suggested.filter((lesson) => String(lesson.section_id) === sectionId).map((lesson) =>
              <option key={lesson.id} value={lesson.id}>{lesson.name} · {lesson.weekly_hours} saat</option>)}
          </select></label>
          <label className="checkbox-label"><input type="checkbox" checked={allSubjects} disabled={pending}
            onChange={(event) => { setAllSubjects(event.target.checked); setSectionId(''); setLessonId(''); setError('') }} />
            Tüm Dersleri Göster
          </label>
          {!choices.length && <p className="muted">{allSubjects
            ? 'Atanabilecek ders bulunamadı. Şubeler Ve Dersler ekranındaki dersleri kontrol edin.'
            : 'Branşa uygun ders bulunamadı. Diğer dersler için Tüm Dersleri Göster’i seçin.'}</p>}
          {!!chosen?.teacher_names.length && <p className="muted">
            Mevcut öğretmenler: {chosen.teacher_names.join(', ')}. {teacher.full_name} ortak öğretmen olarak eklenecek.
          </p>}
          {error && <p className="message error" role="alert">{error}</p>}
          <div className="actions roster-footer">
            <button type="button" className="secondary" disabled={pending} onClick={() => assignmentDialog.current?.close()}>Vazgeç</button>
            <button className="primary" disabled={pending || !chosen}>{chosen?.teacher_ids.length ? 'Ortak Öğretmen Olarak Ata' : 'Dersi Ata'}</button>
          </div>
        </form>
      </dialog>
      <dialog ref={slotDialog} className="card timetable-edit" aria-labelledby="teacher-slot-title"
        onCancel={(event) => { if (pending) event.preventDefault() }} onClose={() => { setSlotId(null); setError('') }}>
        <h3 id="teacher-slot-title">{selectedSlot
          ? weekdays[selectedSlot.weekday - 1] + ' · ' + selectedSlot.period_number + '. Ders · '
            + selectedSlot.start_time.slice(0, 5) + '–' + selectedSlot.end_time.slice(0, 5)
          : 'Ders Saati'}</h3>
        {selectedSlot && <form onSubmit={(event) => {
          event.preventDefault()
          if (placementLesson) saveSlot(Number(placementLesson))
        }}>
          <label>Ders
            <select value={placementLesson} disabled={pending || closed.has(selectedSlot.id)}
              onChange={(event) => { setPlacementLesson(event.target.value); setError('') }} required>
              <option value="">Ders seç</option>
              {assigned.map((lesson) => <option key={lesson.id} value={lesson.id}
                disabled={lesson.placed_hours >= lesson.weekly_hours && placed.get(selectedSlot.id)?.lesson_id !== lesson.id}>
                {lesson.section_name} · {lesson.name} · {lesson.placed_hours}/{lesson.weekly_hours} saat
              </option>)}
            </select>
          </label>
          <label className="checkbox-label">
            <input type="checkbox" checked={fixedSlot} disabled={pending || closed.has(selectedSlot.id)}
              onChange={(event) => setFixedSlot(event.target.checked)} />
            Saati Sabitle
          </label>
          <p className="muted">Sabitlenen saat otomatik üretimde korunur.</p>
          {closed.has(selectedSlot.id) && <p className="muted">Bu saat uygunlukta kapalı. Mevcut dersi kaldırabilirsin.</p>}
          {error && <p className="message error" role="alert">{error}</p>}
          <div className="actions roster-heading">
            {placed.has(selectedSlot.id) && <button type="button" className="secondary roster-danger" disabled={pending}
              onClick={() => saveSlot(null)}>Saati Kaldır</button>}
            <div className="actions teacher-slot-save">
              <button type="button" className="secondary" disabled={pending} onClick={() => slotDialog.current?.close()}>Vazgeç</button>
              <button className="primary" disabled={pending || !placementLesson || closed.has(selectedSlot.id)}>Kaydet</button>
            </div>
          </div>
        </form>}
      </dialog>
    </section>
  )
}
