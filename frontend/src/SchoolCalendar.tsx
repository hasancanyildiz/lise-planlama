import { useCallback, useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { api, errorMessage, HttpError, post, put, remove } from './api'
import { weekdays as days } from './calendarData'
import type { LessonSlot as SavedSlot, LessonSlotInput as Slot, Term } from './calendarData'

type DraftSlot = Slot & { key: string }

function toDraft(slots: SavedSlot[]): DraftSlot[] {
  return slots.map((slot) => ({ ...slot, key: 'saved-' + slot.id }))
}

function TermForm({ term, onSaved, onDeleted, onError, clearError }: {
  term: Term | undefined
  onSaved: (term: Term) => void
  onDeleted: (termId: number) => void
  onError: (error: unknown) => void
  clearError: () => void
}) {
  const [pending, setPending] = useState<'save' | 'delete' | null>(null)

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const data = {
      name: String(form.get('name') ?? '').trim(),
      start_date: String(form.get('start_date') ?? ''),
      end_date: String(form.get('end_date') ?? ''),
    }
    clearError()
    setPending('save')
    try {
      onSaved(term ? await put<Term>('/api/terms/' + term.id, data) : await post<Term>('/api/terms', data))
    } catch (error) {
      onError(error)
    } finally {
      setPending(null)
    }
  }

  async function deleteSelectedTerm() {
    if (!term || pending) return
    const confirmed = window.confirm(
      `“${term.name}” dönemi silinsin mi? Bu döneme ait ders saatleri, şubeler, uygunluk tercihleri, ders ve nöbet çizelgeleri ile boş ders kayıtları silinir. Bu işlem geri alınamaz.`,
    )
    if (!confirmed) return
    clearError()
    setPending('delete')
    try {
      await remove('/api/terms/' + term.id)
      onDeleted(term.id)
    } catch (error) {
      onError(error)
    } finally {
      setPending(null)
    }
  }

  return (
    <section className="card">
      <h2>{term ? 'Dönem bilgileri' : 'Yeni dönem'}</h2>
      {!term && <p className="muted">Yeni dönem Pazartesi–Cuma, günde 8 ders saatiyle başlar. Saatleri daha sonra düzenleyebilirsiniz.</p>}
      <form onSubmit={save} className="calendar-form">
        <label>Dönem adı<input name="name" defaultValue={term?.name} maxLength={100} required /></label>
        <label>Başlangıç<input name="start_date" type="date" defaultValue={term?.start_date} required /></label>
        <label>Bitiş<input name="end_date" type="date" defaultValue={term?.end_date} required /></label>
        <button className="primary" disabled={pending !== null}>
          {pending === 'save' ? 'Kaydediliyor…' : term ? 'Dönemi güncelle' : 'Dönemi ekle'}
        </button>
      </form>
      {term && <div className="actions">
        <button className="secondary" type="button" disabled={pending !== null} onClick={() => void deleteSelectedTerm()}>
          {pending === 'delete' ? 'Siliniyor…' : 'Dönemi sil'}
        </button>
      </div>}
    </section>
  )
}

function WeeklySchedule({ termId, onError, clearError }: {
  termId: number
  onError: (error: unknown) => void
  clearError: () => void
}) {
  const [slots, setSlots] = useState<DraftSlot[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [pending, setPending] = useState(false)
  const [notice, setNotice] = useState('')
  const path = '/api/terms/' + termId + '/lesson-slots'

  useEffect(() => {
    const controller = new AbortController()
    void api<SavedSlot[]>(path, { signal: controller.signal })
      .then((result) => setSlots(toDraft(result)))
      .catch((error: unknown) => {
        if (controller.signal.aborted) return
        setFailed(true)
        onError(error)
      })
    return () => controller.abort()
  }, [path, onError])

  function addSlot(weekday: number) {
    setNotice('')
    const key = crypto.randomUUID()
    setSlots((previous) => {
      if (!previous) return previous
      const lastNumber = Math.max(0, ...previous.filter((slot) => slot.weekday === weekday).map((slot) => slot.period_number))
      return [...previous, {
        key, weekday, period_number: lastNumber + 1, start_time: '', end_time: '',
      }]
    })
  }

  function updateSlot(key: string, changes: Partial<Slot>) {
    setNotice('')
    setSlots((previous) => previous?.map((slot) => slot.key === key ? { ...slot, ...changes } : slot) ?? null)
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!slots) return
    clearError()
    setPending(true)
    setNotice('')
    try {
      const data = slots.map(({ weekday, period_number, start_time, end_time }) => ({
        weekday, period_number, start_time, end_time,
      }))
      setSlots(toDraft(await put<SavedSlot[]>(path, { slots: data })))
      setNotice('Haftalık ders saatleri kaydedildi.')
    } catch (error) {
      onError(error)
    } finally {
      setPending(false)
    }
  }

  return (
    <section className="card">
      <h2>Haftalık ders saatleri</h2>
      {slots === null ? <p className="muted">{failed ? 'Ders saatleri yüklenemedi.' : 'Yükleniyor…'}</p> : (
        <form onSubmit={save}>
          <p className="muted">En az bir ders saati olan günler çalışma günü olarak kaydedilir.</p>
          {days.map((name, index) => {
            const weekday = index + 1
            const daySlots = slots.filter((slot) => slot.weekday === weekday)
            return (
              <fieldset className="calendar-day" key={name} disabled={pending}>
                <legend>{name}</legend>
                {daySlots.map((slot) => (
                  <div className="calendar-slot" key={slot.key}>
                    <label>Ders no<input type="number" min={1} value={slot.period_number || ''}
                      onChange={(event) => updateSlot(slot.key, { period_number: Number(event.target.value) })} required /></label>
                    <label>Başlangıç<input type="time" value={slot.start_time}
                      onChange={(event) => updateSlot(slot.key, { start_time: event.target.value })} required /></label>
                    <label>Bitiş<input type="time" value={slot.end_time}
                      onChange={(event) => updateSlot(slot.key, { end_time: event.target.value })} required /></label>
                    <button type="button" className="secondary"
                      aria-label={name + ' ' + slot.period_number + '. dersi kaldır'}
                      onClick={() => { setNotice(''); setSlots((current) => current?.filter((item) => item.key !== slot.key) ?? null) }}>Kaldır</button>
                  </div>
                ))}
                <button className="secondary" type="button" onClick={() => addSlot(weekday)}
                  aria-label={name + ' gününe ders saati ekle'}>Ders saati ekle</button>
              </fieldset>
            )
          })}
          {notice && <p className="message success" role="status">{notice}</p>}
          <div><button className="primary" disabled={pending}>Haftayı kaydet</button></div>
        </form>
      )}
    </section>
  )
}

export default function SchoolCalendar({ onSessionExpired }: { onSessionExpired: () => void }) {
  const [terms, setTerms] = useState<Term[] | null>(null)
  const [termId, setTermId] = useState<number | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const term = terms?.find((item) => item.id === termId)

  const handleError = useCallback((failure: unknown) => {
    if (failure instanceof HttpError && failure.status === 401) onSessionExpired()
    else setError(errorMessage(failure))
  }, [onSessionExpired])

  function saved(item: Term) {
    setTerms((previous) => [...(previous ?? []).filter((entry) => entry.id !== item.id), item]
      .sort((a, b) => b.start_date.localeCompare(a.start_date) || b.id - a.id))
    setTermId(item.id)
    setError('')
    setNotice('Dönem kaydedildi.')
  }

  function deleted(id: number) {
    setTerms((previous) => previous?.filter((item) => item.id !== id) ?? null)
    setTermId((selected) => selected === id ? null : selected)
    setError('')
    setNotice('Dönem silindi.')
  }

  useEffect(() => {
    const controller = new AbortController()
    void api<Term[]>('/api/terms', { signal: controller.signal })
      .then((data) => { setTerms(data); setTermId(data[0]?.id ?? null) })
      .catch((failure: unknown) => {
        if (controller.signal.aborted) return
        handleError(failure)
      })
    return () => controller.abort()
  }, [handleError])

  return (
    <main className="workspace calendar">
      <h1>Okul takvimi</h1>
      {error && <p className="message error" role="alert">{error}</p>}
      {notice && <p className="message success" role="status">{notice}</p>}
      {terms && (
        <>
          <label>
            Dönem seç
            <select value={termId ?? ''} onChange={(event) => {
              setTermId(event.target.value ? Number(event.target.value) : null)
              setError('')
              setNotice('')
            }}>
              <option value="">Yeni dönem ekle</option>
              {terms.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          </label>
          <TermForm key={termId ?? 'new'} term={term} onSaved={saved} onDeleted={deleted} onError={handleError}
            clearError={() => { setError(''); setNotice('') }} />
          {term && <WeeklySchedule key={'weekly-' + term.id} termId={term.id} onError={handleError}
            clearError={() => setError('')} />}
        </>
      )}
      {terms === null && !error && <p className="muted" role="status">Yükleniyor…</p>}
    </main>
  )
}
