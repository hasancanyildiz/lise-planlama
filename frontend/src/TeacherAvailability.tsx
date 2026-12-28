import WorkspaceHeading from './WorkspaceHeading'
import { useEffect, useRef, useState } from 'react'
import { api, errorMessage, HttpError, put } from './api'
import type { Teacher } from './api'
import { weekdays } from './calendarData'
import type { LessonSlot, Term } from './calendarData'
import TeacherPlanning from './TeacherPlanning'
import TeacherWeek from './TeacherWeek'

type PreferenceStatus = 'preferred' | 'unavailable'
type Preference = { lesson_slot_id: number; status: PreferenceStatus }
type DayStatus = 'preferred' | 'required'
type DayPreference = { weekday: number; status: DayStatus }
type AvailabilityConfirmation = { confirmed: boolean }
export type TeacherPlanningTab = 'availability' | 'program'
type AvailabilityState = 'loading' | 'unavailable' | 'changed' | 'pending' | 'confirmed' | 'saving'
const availabilityLabels: Record<AvailabilityState, string> = {
  loading: 'Uygunluk Yükleniyor',
  unavailable: 'Uygunluk Görüntülenemiyor',
  changed: 'Kaydedilmemiş Değişiklik Var',
  pending: 'Onay Bekliyor',
  confirmed: 'Onaylandı',
  saving: 'Uygunluk Kaydediliyor',
}

function preferenceMap(preferences: Preference[]) {
  return new Map(preferences.map(({ lesson_slot_id, status }) => [lesson_slot_id, status]))
}

function AvailabilityEditor({ teacherId, termId, onSessionExpired, onSaved, onStateChange, onOpenCalendar }: {
  teacherId: number
  termId: number
  onSessionExpired: () => void
  onSaved: () => void
  onStateChange: (state: AvailabilityState) => void
  onOpenCalendar: () => void
}) {
  const [slots, setSlots] = useState<LessonSlot[] | null>(null)
  const [preferences, setPreferences] = useState(new Map<number, PreferenceStatus>())
  const [dayPreferences, setDayPreferences] = useState(new Map<number, DayStatus>())
  const [loadError, setLoadError] = useState('')
  const [saveError, setSaveError] = useState('')
  const [changed, setChanged] = useState(false)
  const [notice, setNotice] = useState('')
  const [pending, setPending] = useState(false)
  const [confirmed, setConfirmed] = useState(false)
  const termPath = '/api/teachers/' + teacherId + '/terms/' + termId
  const path = termPath + '/availability'
  const dayPath = termPath + '/day-preferences'

  useEffect(() => {
    const controller = new AbortController()
    const options = { signal: controller.signal }
    void Promise.all([
      api<LessonSlot[]>('/api/terms/' + termId + '/lesson-slots', options),
      api<Preference[]>(path, options),
      api<DayPreference[]>(dayPath, options),
      api<AvailabilityConfirmation>(termPath + '/availability/confirmation', options),
    ])
      .then(([lessonSlots, overrides, dayRules, confirmation]) => {
        setPreferences(preferenceMap(overrides))
        setDayPreferences(new Map(dayRules.map(({ weekday, status }) => [weekday, status])))
        setConfirmed(confirmation.confirmed)
        setSlots(lessonSlots)
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return
        if (error instanceof HttpError && error.status === 401) onSessionExpired()
        else setLoadError(errorMessage(error))
      })
    return () => controller.abort()
  }, [path, dayPath, termPath, termId, onSessionExpired])

  const state = pending ? 'saving' : loadError || slots?.length === 0 ? 'unavailable'
    : !slots ? 'loading' : changed ? 'changed' : confirmed ? 'confirmed' : 'pending'

  useEffect(() => {
    onStateChange(state)
  }, [state, onStateChange])

  function markChanged() {
    setChanged(true)
    setNotice('')
    setConfirmed(false)
    setSaveError('')
  }

  function resetAvailability() {
    setPreferences(new Map())
    setDayPreferences(new Map())
    markChanged()
  }

  function change(slotId: number, status: string) {
    setPreferences((current) => {
      const next = new Map(current)
      if (status === 'available') next.delete(slotId)
      if (status === 'preferred' || status === 'unavailable') next.set(slotId, status)
      return next
    })
    markChanged()
  }

  function changeDay(weekday: number, status: string) {
    setDayPreferences((current) => {
      const next = new Map(current)
      if (status === 'none') next.delete(weekday)
      if (status === 'preferred' || status === 'required') next.set(weekday, status)
      return next
    })
    markChanged()
  }

  async function save(approve: boolean) {
    if (pending || (!changed && (!approve || confirmed))) return
    setPending(true)
    setSaveError('')
    setNotice('')
    try {
      if (changed) {
        const overrides = await put<Preference[]>(path, {
          preferences: Array.from(preferences, ([lesson_slot_id, status]) => ({ lesson_slot_id, status })),
          day_preferences: Array.from(dayPreferences, ([weekday, status]) => ({ weekday, status })),
          confirm: approve,
        })
        setPreferences(preferenceMap(overrides))
        setChanged(false)
        setConfirmed(approve)
        setNotice(approve ? 'Uygunluk kaydedildi ve onaylandı.' : 'Uygunluk kaydedildi. Onay bekliyor.')
        onSaved()
      } else {
        const result = await put<AvailabilityConfirmation>(termPath + '/availability/confirmation', {})
        setConfirmed(result.confirmed)
        setNotice('Uygunluk onaylandı.')
      }
    } catch (error) {
      if (error instanceof HttpError && error.status === 401) onSessionExpired()
      else setSaveError(errorMessage(error))
    } finally {
      setPending(false)
    }
  }

  if (loadError) return <p className="message error" role="alert">{loadError}</p>
  if (!slots) return <p className="muted" role="status">Ders saatleri yükleniyor…</p>
  if (slots.length === 0) return <>
    <p className="muted">Önce bu dönemin ders saatlerini kaydet.</p>
    <button className="secondary" type="button" onClick={onOpenCalendar}>Okul Takvimine Git</button>
  </>

  return (
    <div className="section-lessons">
      <p className="muted">“Derse Giremez” işaretli saatlere ve zorunlu boş günlere ders yerleştirilmez.</p>
      <TeacherWeek slots={slots} label="Haftalık Öğretmen Uygunluğu" tableClass="availability-table"
        renderDay={(day) => <select aria-label={weekdays[day - 1] + ' boş gün kuralı'}
          value={dayPreferences.get(day) ?? 'none'} disabled={pending}
          onChange={(event) => changeDay(day, event.target.value)}>
          <option value="none">Gün Kuralı Yok</option>
          <option value="preferred">Mümkünse Boş</option>
          <option value="required">Zorunlu Boş</option>
        </select>}
        slotClass={(slot) => dayPreferences.get(slot.weekday) === 'required' ? 'availability-empty' : undefined}
        renderSlot={(slot) => {
          const status = preferences.get(slot.id) ?? 'available'
          return <>
            <small className="timetable-slot-time">{slot.start_time.slice(0, 5)}–{slot.end_time.slice(0, 5)}</small>
            {dayPreferences.get(slot.weekday) === 'required' ? <span>Zorunlu Boş</span> :
              <select className={'availability-status availability-status-' + status}
                aria-label={weekdays[slot.weekday - 1] + ' ' + slot.period_number + '. ders uygunluğu'}
                value={status} disabled={pending} onChange={(event) => change(slot.id, event.target.value)}>
                <option value="available">Uygun</option>
                <option value="preferred">Tercih</option>
                <option value="unavailable">Derse Giremez</option>
              </select>}
          </>
        }} />
      {saveError && <p className="message error" role="alert">{saveError}</p>}
      {notice && <p className="message success" role="status">{notice}</p>}
      <div className="actions roster-heading">
        <button className="secondary" type="button" disabled={pending || (!preferences.size && !dayPreferences.size)}
          onClick={resetAvailability}>Uygunluğu Sıfırla</button>
        <div className="actions">
          {changed && <button className="secondary" type="button" disabled={pending}
            onClick={() => void save(false)}>Sadece Kaydet</button>}
          <button className="primary" type="button" disabled={pending || (!changed && confirmed)}
            onClick={() => void save(true)}>
            {pending ? 'Kaydediliyor…' : changed ? 'Kaydet Ve Onayla' : confirmed ? 'Uygunluk Onaylandı' : 'Uygunluğu Onayla'}
          </button>
        </div>
      </div>
      <p className="muted">Otomatik taslak için derse atanmış öğretmenlerin uygunluğu onaylanmalı. Takvim veya tercihler değiştiğinde yeniden onay gerekir.</p>
    </div>
  )
}

export default function TeacherAvailability({ teacher, teachers, initialTab, onSelectTeacher,
  preferredTermId, onTermChange, onDirtyChange, onBack, onOpenCalendar, onTeacherUpdated, onSessionExpired }: {
  teacher: Teacher
  teachers: Teacher[]
  initialTab: TeacherPlanningTab
  onSelectTeacher: (teacher: Teacher) => void
  preferredTermId: number | null
  onTermChange: (termId: number) => void
  onDirtyChange: (dirty: boolean) => void
  onBack: () => void
  onOpenCalendar: () => void
  onTeacherUpdated: (teacher: Teacher) => void
  onSessionExpired: () => void
}) {
  const [terms, setTerms] = useState<Term[] | null>(null)
  const [termId, setTermId] = useState(preferredTermId)
  const [availabilityVersion, setAvailabilityVersion] = useState(0)
  const [activeTab, setActiveTab] = useState(initialTab)
  const [availabilityState, setAvailabilityState] = useState<AvailabilityState>('loading')
  const [error, setError] = useState('')
  const backButton = useRef<HTMLButtonElement>(null)

  useEffect(() => { backButton.current?.focus() }, [])

  useEffect(() => {
    const controller = new AbortController()
    void api<Term[]>('/api/terms', { signal: controller.signal })
      .then((items) => {
        setTerms(items)
        setTermId((current) => items.find((item) => item.id === current)?.id ?? items[0]?.id ?? null)
      })
      .catch((failure: unknown) => {
        if (controller.signal.aborted) return
        if (failure instanceof HttpError && failure.status === 401) onSessionExpired()
        else setError(errorMessage(failure))
      })
    return () => controller.abort()
  }, [onSessionExpired])

  const saving = availabilityState === 'saving'
  const dirty = availabilityState === 'changed' || saving
  useEffect(() => {
    onDirtyChange(dirty)
    return () => onDirtyChange(false)
  }, [dirty, onDirtyChange])

  function canLeave() {
    return !saving && (!dirty || window.confirm('Kaydedilmemiş uygunluk değişiklikleri var. Devam etmek istiyor musunuz?'))
  }

  const teacherIndex = teachers.findIndex((item) => item.id === teacher.id)
  const previous = teachers[teacherIndex - 1]
  const next = teachers[teacherIndex + 1]

  function switchTeacher(target: Teacher | undefined) {
    if (!target || target.id === teacher.id || !canLeave()) return
    setAvailabilityState('loading')
    onSelectTeacher(target)
  }

  return (
    <main className="workspace calendar ledger-workspace">
      <div><button ref={backButton} className="secondary" type="button" disabled={saving}
        onClick={() => { if (canLeave()) onBack() }}>Öğretmen Listesine Dön</button></div>
      <WorkspaceHeading title="Öğretmen Programı Ve Uygunluğu" description={`${teacher.full_name} · ${teacher.branch}`}>
        {!!terms?.length && <label>Dönem
          <select value={termId ?? ''} disabled={saving} onChange={(event) => {
            if (!canLeave()) return
            const next = Number(event.target.value)
            setAvailabilityState('loading')
            setTermId(next)
            onTermChange(next)
          }}>
            {terms.map((term) => <option key={term.id} value={term.id}>{term.name}</option>)}
          </select>
        </label>}
        {termId !== null && <span className={'teacher-availability-state teacher-availability-' + availabilityState}
          role="status">{availabilityLabels[availabilityState]}</span>}
      </WorkspaceHeading>
      {teachers.length > 1 && <div className="actions ledger-toolbar teacher-planning-switch">
        <label>Öğretmen Seç
          <select value={teacher.id} disabled={saving} onChange={(event) => {
            const id = Number(event.target.value)
            switchTeacher(teachers.find((item) => item.id === id))
          }}>
            {teachers.map((item) => <option key={item.id} value={item.id}>{item.full_name} · {item.branch}</option>)}
          </select>
        </label>
        <button className="secondary" type="button" disabled={!previous || saving}
          onClick={() => switchTeacher(previous)}>Önceki Öğretmen</button>
        <button className="secondary" type="button" disabled={!next || saving}
          onClick={() => switchTeacher(next)}>Sonraki Öğretmen</button>
      </div>}
      {error ? <p className="message error" role="alert">{error}</p>
        : terms === null ? <p className="muted" role="status">Dönemler yükleniyor…</p>
        : terms.length === 0 ? <section className="card">
          <p>Önce okul dönemi oluştur.</p>
          <button className="secondary" type="button" onClick={onOpenCalendar}>Okul Takvimine Git</button>
        </section>
        : (
          <>
            <div className="actions roster-heading">
              <nav className="workspace-view-nav" aria-label="Öğretmen Planlama Bölümleri">
                <button type="button"
                  aria-pressed={activeTab === 'program'} onClick={() => setActiveTab('program')}>Ders Programı</button>
                <button type="button"
                  aria-pressed={activeTab === 'availability'} onClick={() => setActiveTab('availability')}>Uygunluk</button>
              </nav>
            </div>
            {termId !== null && (
              <>
                <section className="card section-lessons teacher-planning-panel" hidden={activeTab !== 'availability'}>
                  <h2>Haftalık Ders Uygunluğu</h2>
                  <AvailabilityEditor key={teacher.id + '/' + termId} teacherId={teacher.id} termId={termId} onSessionExpired={onSessionExpired}
                    onStateChange={setAvailabilityState} onOpenCalendar={onOpenCalendar}
                    onSaved={() => setAvailabilityVersion((version) => version + 1)} />
                </section>
                <div hidden={activeTab !== 'program'}>
                  <TeacherPlanning key={teacher.id + '/' + termId} teacher={teacher} termId={termId} availabilityVersion={availabilityVersion}
                    onTeacherUpdated={onTeacherUpdated} onSessionExpired={onSessionExpired} />
                </div>
              </>
            )}
          </>
        )}
    </main>
  )
}
