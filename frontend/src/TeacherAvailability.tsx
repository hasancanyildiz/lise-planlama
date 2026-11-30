import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { api, errorMessage, HttpError, put } from './api'
import type { Teacher } from './api'
import { weekdays } from './calendarData'
import type { LessonSlot, Term } from './calendarData'

type PreferenceStatus = 'preferred' | 'unavailable'
type Preference = { lesson_slot_id: number; status: PreferenceStatus }
type DayStatus = 'preferred' | 'required'
type DayPreference = { weekday: number; status: DayStatus }

function preferenceMap(preferences: Preference[]) {
  return new Map(preferences.map(({ lesson_slot_id, status }) => [lesson_slot_id, status]))
}

function AvailabilityEditor({ teacherId, termId, onSessionExpired }: {
  teacherId: number
  termId: number
  onSessionExpired: () => void
}) {
  const [slots, setSlots] = useState<LessonSlot[] | null>(null)
  const [preferences, setPreferences] = useState(new Map<number, PreferenceStatus>())
  const [dayPreferences, setDayPreferences] = useState(new Map<number, DayStatus>())
  const [loadError, setLoadError] = useState('')
  const [saveError, setSaveError] = useState('')
  const [changed, setChanged] = useState(false)
  const [saved, setSaved] = useState(false)
  const [pending, setPending] = useState(false)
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
    ])
      .then(([lessonSlots, overrides, dayRules]) => {
        setPreferences(preferenceMap(overrides))
        setDayPreferences(new Map(dayRules.map(({ weekday, status }) => [weekday, status])))
        setSlots(lessonSlots)
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return
        if (error instanceof HttpError && error.status === 401) onSessionExpired()
        else setLoadError(errorMessage(error))
      })
    return () => controller.abort()
  }, [path, dayPath, termId, onSessionExpired])

  function markChanged() {
    setChanged(true)
    setSaved(false)
    setSaveError('')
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

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setPending(true)
    setSaveError('')
    try {
      const overrides = await put<Preference[]>(path, {
        preferences: Array.from(preferences, ([lesson_slot_id, status]) => ({ lesson_slot_id, status })),
        day_preferences: Array.from(dayPreferences, ([weekday, status]) => ({ weekday, status })),
      })
      setPreferences(preferenceMap(overrides))
      setChanged(false)
      setSaved(true)
    } catch (error) {
      if (error instanceof HttpError && error.status === 401) onSessionExpired()
      else setSaveError(errorMessage(error))
    } finally {
      setPending(false)
    }
  }

  if (loadError) return <p className="message error" role="alert">{loadError}</p>
  if (!slots) return <p className="muted" role="status">Ders saatleri yükleniyor…</p>
  if (slots.length === 0) return <p className="muted">Bu dönem için önce Okul takvimi ekranından ders saati ekle.</p>

  return (
    <form onSubmit={save}>
      <p className="muted">Hücreleri her öğretmenin uygunluk durumuna göre seç. “Derse giremez” işaretli saatlere programda ders konmaz.</p>
      <div className="table-scroll availability-table-scroll">
        <table className="availability-table" aria-label="Haftalık öğretmen uygunluk tablosu">
          <thead><tr><th scope="col">Gün / boş gün kuralı</th>
            {Array.from({ length: 8 }, (_, index) => <th scope="col" key={index}>{index + 1}. ders</th>)}
          </tr></thead>
          <tbody>{weekdays.slice(0, 5).map((day, index) => {
            const weekday = index + 1
            const dayRule = dayPreferences.get(weekday) ?? 'none'
            return <tr key={day}>
              <th scope="row">
                <span>{day}</span>
                <select aria-label={day + ' boş gün kuralı'} value={dayRule} disabled={pending}
                  onChange={(event) => changeDay(weekday, event.target.value)}>
                  <option value="none">Gün kuralı yok</option>
                  <option value="preferred">Mümkünse boş</option>
                  <option value="required">Zorunlu boş</option>
                </select>
              </th>
              {Array.from({ length: 8 }, (_, periodIndex) => {
                const period = periodIndex + 1
                const slot = slots.find((item) => item.weekday === weekday && item.period_number === period)
                if (!slot) return <td className="availability-empty" key={period}>—</td>
                const status = preferences.get(slot.id) ?? 'available'
                return <td key={slot.id}>
                  <small>{slot.start_time.slice(0, 5)}–{slot.end_time.slice(0, 5)}</small>
                  <select className={'availability-status availability-status-' + status}
                    aria-label={`${day} ${period}. ders uygunluğu`}
                    title={`${slot.start_time.slice(0, 5)}–${slot.end_time.slice(0, 5)}`}
                    value={status} disabled={pending || dayRule === 'required'}
                    onChange={(event) => change(slot.id, event.target.value)}>
                    <option value="available">Uygun</option>
                    <option value="preferred">Tercih</option>
                    <option value="unavailable">Derse giremez</option>
                  </select>
                </td>
              })}
            </tr>
          })}</tbody>
        </table>
      </div>
      {saveError && <p className="message error" role="alert">{saveError}</p>}
      {saved && <p className="message success" role="status">Uygunluk kaydedildi.</p>}
      <div><button className="primary" disabled={!changed || pending}>{pending ? 'Kaydediliyor…' : 'Uygunluğu kaydet'}</button></div>
    </form>
  )
}

export default function TeacherAvailability({ teacher, onBack, onSessionExpired }: {
  teacher: Teacher
  onBack: () => void
  onSessionExpired: () => void
}) {
  const [terms, setTerms] = useState<Term[] | null>(null)
  const [termId, setTermId] = useState<number | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    const controller = new AbortController()
    void api<Term[]>('/api/terms', { signal: controller.signal })
      .then((items) => {
        setTerms(items)
        setTermId(items[0]?.id ?? null)
      })
      .catch((failure: unknown) => {
        if (controller.signal.aborted) return
        if (failure instanceof HttpError && failure.status === 401) onSessionExpired()
        else setError(errorMessage(failure))
      })
    return () => controller.abort()
  }, [onSessionExpired])

  return (
    <main className="workspace calendar">
      <div><button className="secondary" type="button" onClick={onBack}>Öğretmenlere dön</button></div>
      <h1>Öğretmen uygunluğu</h1>
      <p className="muted">{teacher.full_name} · {teacher.branch}</p>
      {error ? <p className="message error" role="alert">{error}</p>
        : terms === null ? <p className="muted" role="status">Dönemler yükleniyor…</p>
        : terms.length === 0 ? <p className="muted">Önce Okul takvimi ekranından bir dönem oluştur.</p>
        : (
          <>
            <label>Dönem
              <select value={termId ?? ''} onChange={(event) => setTermId(Number(event.target.value))}>
                {terms.map((term) => <option key={term.id} value={term.id}>{term.name}</option>)}
              </select>
            </label>
            {termId !== null && (
              <section className="card">
                <h2>Haftalık ders uygunluğu</h2>
                <AvailabilityEditor key={termId} teacherId={teacher.id} termId={termId} onSessionExpired={onSessionExpired} />
              </section>
            )}
          </>
        )}
    </main>
  )
}
