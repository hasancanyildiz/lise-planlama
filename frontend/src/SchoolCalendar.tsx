import WorkspaceHeading from './WorkspaceHeading'
import { useCallback, useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { api, errorMessage, HttpError, post, put, remove } from './api'
import { formatSchoolDate, weekdays as days } from './calendarData'
import type { LessonSlotInput as Slot, Term } from './calendarData'

type DraftSlot = Slot & { key: string }
const grades = [9, 10, 11, 12] as const
type SectionCounts = Record<`grade_${typeof grades[number]}`, number>
type TermInput = Omit<Term, 'id'> & { section_counts?: SectionCounts }

function toDraft(slots: Slot[]): DraftSlot[] {
  return slots.map((slot) => ({ ...slot, key: slot.weekday + '-' + slot.period_number }))
}

function slotsForDay(slots: DraftSlot[], weekday: number) {
  return slots.filter((slot) => slot.weekday === weekday)
}

function copyTargets(weekday: number) {
  return [1, 2, 3, 4, 5].filter((day) => day !== weekday)
}

function TermForm({ term, busy, onSave, onChange, onCancel }: {
  term?: Term
  busy: boolean
  onSave: (data: TermInput) => Promise<void>
  onChange: () => void
  onCancel?: () => void
}) {
  const [sectionMode, setSectionMode] = useState('default')

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const data: TermInput = {
      name: String(form.get('name') ?? '').trim(),
      start_date: String(form.get('start_date') ?? ''),
      end_date: String(form.get('end_date') ?? ''),
    }
    if (!term && sectionMode !== 'default') {
      data.section_counts = {
        grade_9: Number(form.get('grade_9')),
        grade_10: Number(form.get('grade_10')),
        grade_11: Number(form.get('grade_11')),
        grade_12: Number(form.get('grade_12')),
      }
    }
    void onSave(data)
  }

  return (
    <section className="card">
      <h2>{term ? 'Dönemi Düzenle' : 'Yeni Dönem'}</h2>
      <form className="calendar-form" onSubmit={submit} onChange={onChange}>
        <label>Dönem Adı<input name="name" defaultValue={term?.name} maxLength={100} required disabled={busy} /></label>
        <label>Başlangıç Tarihi<input name="start_date" type="date" defaultValue={term?.start_date} required disabled={busy} /></label>
        <label>Bitiş Tarihi<input name="end_date" type="date" defaultValue={term?.end_date} required disabled={busy} /></label>
        {!term && <fieldset className="calendar-section-setup" disabled={busy}>
          <legend>Başlangıç Şubeleri</legend>
          <label>Şube Düzeni
            <select value={sectionMode} onChange={(event) => setSectionMode(event.target.value)}>
              <option value="default">Varsayılan · Her seviyede 6 şube (A–F)</option>
              <option value="custom">Sınıf seviyesine göre şube sayısı gir</option>
              <option value="empty">Şubesiz başla · Elle veya Excel’den ekle</option>
            </select>
          </label>
          {sectionMode === 'custom' && <>
            <p className="muted">Şubeler A’dan başlayarak oluşturulur. Kullanılmayan seviyelere 0 yazın.</p>
            <div className="calendar-section-counts">
              {grades.map((grade) => <label key={grade}>{grade}. Sınıf
                <input type="number" name={`grade_${grade}`} defaultValue={0} min={0} max={26} required />
              </label>)}
            </div>
          </>}
        </fieldset>}
        <div className="calendar-footer actions">
          {onCancel && <button type="button" className="secondary" onClick={onCancel} disabled={busy}>Vazgeç</button>}
          <button className="primary" disabled={busy}>
            {busy ? 'Kaydediliyor…' : term ? 'Dönemi Kaydet' : 'Dönemi Oluştur'}
          </button>
        </div>
      </form>
    </section>
  )
}

function WeeklySchedule({ termId, busy, onBusy, onDirty, onError, onOpenSections }: {
  termId: number
  busy: boolean
  onBusy: (pending: boolean) => void
  onDirty: (dirty: boolean) => void
  onError: (error: unknown) => void
  onOpenSections: () => void
}) {
  const [slots, setSlots] = useState<DraftSlot[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [preview, setPreview] = useState(false)
  const [edited, setEdited] = useState(false)
  const [weekday, setWeekday] = useState(1)
  const [targets, setTargets] = useState(copyTargets(1))
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const path = '/api/terms/' + termId + '/lesson-slots'

  useEffect(() => {
    const controller = new AbortController()
    const options = { signal: controller.signal }
    async function load() {
      try {
        const saved = await api<Slot[]>(path, options)
        const initial = saved.length ? saved : await api<Slot[]>('/api/terms/default-lesson-slots', options)
        if (controller.signal.aborted) return
        const day = initial[0]?.weekday ?? 1
        setSlots(toDraft(initial))
        setPreview(saved.length === 0)
        setWeekday(day)
        setTargets(copyTargets(day))
      } catch (failure) {
        if (controller.signal.aborted) return
        setFailed(true)
        onError(failure)
      }
    }
    void load()
    return () => controller.abort()
  }, [path, onError])

  const currentDay = slotsForDay(slots ?? [], weekday)
  const counts = days.map((_, index) => slotsForDay(slots ?? [], index + 1).length)
  const workdays = counts.filter(Boolean).length
  const weekSummary = counts.slice(0, 5).every((count) => count === 8) && workdays === 5
    ? 'Pazartesi–Cuma · Günde 8 Ders'
    : workdays + ' çalışma günü · Haftada ' + (slots?.length ?? 0) + ' ders saati'

  function selectDay(day: number) {
    setWeekday(day)
    setTargets(copyTargets(day))
  }

  function change(next: DraftSlot[]) {
    setSlots(next)
    setEdited(true)
    onDirty(true)
    setNotice('')
    setError('')
  }

  function addSlot() {
    if (!slots) return
    const last = Math.max(0, ...currentDay.map((slot) => slot.period_number))
    change([...slots, { key: crypto.randomUUID(), weekday, period_number: last + 1, start_time: '', end_time: '' }])
  }

  function updateSlot(key: string, changes: Partial<Slot>) {
    if (slots) change(slots.map((slot) => slot.key === key ? { ...slot, ...changes } : slot))
  }

  function copyHours() {
    if (!slots) return
    const copies = targets.flatMap((day) => currentDay.map((slot) => ({
      ...slot, weekday: day, key: crypto.randomUUID(),
    })))
    change([...slots.filter((slot) => !targets.includes(slot.weekday)), ...copies])
    setNotice('Saatler seçili günlere uygulandı. Kaydettiğinizde geçerli olacak.')
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!slots || busy) return
    const invalid = slots.find((slot) => !slot.period_number || !slot.start_time || !slot.end_time)
    if (invalid) {
      selectDay(invalid.weekday)
      setError(days[invalid.weekday - 1] + ' günündeki eksik ders bilgilerini tamamlayın.')
      return
    }
    onBusy(true)
    setError('')
    setNotice('')
    try {
      const data = slots.map(({ weekday, period_number, start_time, end_time }) => ({
        weekday, period_number, start_time, end_time,
      }))
      const saved = await put<Slot[]>(path + (preview ? '?only_if_empty=true' : ''), { slots: data })
      setSlots(toDraft(saved))
      setPreview(false)
      setEdited(false)
      onDirty(false)
      setNotice('Haftalık ders saatleri kaydedildi.')
    } catch (failure) {
      if (failure instanceof HttpError && failure.status === 401) onError(failure)
      else setError(errorMessage(failure))
    } finally {
      onBusy(false)
    }
  }

  return (
    <section className="card">
      <h2>Haftalık Ders Saatleri</h2>
      {slots === null ? <p className="muted">{failed ? 'Ders saatleri yüklenemedi.' : 'Yükleniyor…'}</p> : (
        <form onSubmit={save} className="calendar-week">
          {preview && <p className="muted">Hazır saatleri kontrol edin. Onayınızı verdiğinizde döneme kaydedilir.</p>}
          <div className="actions calendar-day-toolbar ledger-toolbar">
          <label className="calendar-day-picker">Gün Seç
            <select value={weekday} onChange={(event) => selectDay(Number(event.target.value))} disabled={busy}>
              {days.map((name, index) => <option key={name} value={index + 1}>{name}</option>)}
            </select>
          </label>
          <p className="calendar-week-summary muted">{weekSummary}</p>
          </div>
          <fieldset className="calendar-day" disabled={busy}>
            <legend>{days[weekday - 1]}</legend>
            {!currentDay.length && <p className="muted">Bu gün için ders saati yok.</p>}
            {currentDay.map((slot) => (
              <div className="calendar-slot" key={slot.key}>
                <label>Ders No<input type="number" min={1} max={2147483647} value={slot.period_number || ''}
                  onChange={(event) => updateSlot(slot.key, { period_number: Number(event.target.value) })} required /></label>
                <label>Başlangıç<input type="time" value={slot.start_time}
                  onChange={(event) => updateSlot(slot.key, { start_time: event.target.value })} required /></label>
                <label>Bitiş<input type="time" value={slot.end_time}
                  onChange={(event) => updateSlot(slot.key, { end_time: event.target.value })} required /></label>
                <button type="button" className="secondary roster-danger"
                  aria-label={slot.period_number + '. dersi kaldır'}
                  onClick={() => change(slots.filter((item) => item.key !== slot.key))}>Kaldır</button>
              </div>
            ))}
            <button className="secondary" type="button" onClick={addSlot}>Ders Saati Ekle</button>
          </fieldset>
          {currentDay.length > 0 && <details className="calendar-copy">
            <summary>Diğer Günlere Uygula</summary>
            <p className="muted">Seçtiğiniz günlerin ders saatleri {days[weekday - 1]} günündeki saatlerle değiştirilir.</p>
            <fieldset disabled={busy} className="calendar-targets">
              <legend>Hedef Günler</legend>
              {days.map((name, index) => {
                const day = index + 1
                if (day === weekday) return null
                return <label key={name}>
                  <input type="checkbox" checked={targets.includes(day)} onChange={(event) => {
                    setTargets(event.target.checked ? [...targets, day] : targets.filter((item) => item !== day))
                  }} />{name}
                </label>
              })}
            </fieldset>
            <button className="secondary" type="button" disabled={busy || !targets.length} onClick={copyHours}>Seçili Günlere Uygula</button>
          </details>}
          {error && <p className="message error" role="alert">{error}</p>}
          {notice && <p className="message success" role="status">{notice}</p>}
          {!slots.length && <p className="muted">Kaydetmek için haftaya en az bir ders saati ekleyin.</p>}
          <div className="calendar-footer actions">
            {edited && <span className="ui-status ui-status-warning" role="status">Kaydedilmemiş Değişiklikler</span>}
            {!preview && !edited && <button type="button" className="secondary" onClick={onOpenSections} disabled={busy}>Şubeler Ve Derslere Git</button>}
            <button className="primary" disabled={busy || !slots.length || (!preview && !edited)}>
              {busy ? 'Kaydediliyor…' : preview && !edited ? 'Bu Saatleri Kullan' : 'Ders Saatlerini Kaydet'}
            </button>
          </div>
        </form>
      )}
    </section>
  )
}

export default function SchoolCalendar({ onSessionExpired, preferredTermId, onOpenSections }: {
  onSessionExpired: () => void
  preferredTermId: number | null
  onOpenSections: (termId: number) => void
}) {
  const [terms, setTerms] = useState<Term[] | null>(null)
  const [termId, setTermId] = useState<number | null>(null)
  const [form, setForm] = useState<'new' | 'edit' | null>(null)
  const [formDirty, setFormDirty] = useState(false)
  const [hoursDirty, setHoursDirty] = useState(false)
  const [savingHours, setSavingHours] = useState(false)
  const [pending, setPending] = useState<'save' | 'delete' | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const term = terms?.find((item) => item.id === termId)
  const busy = pending !== null || savingHours
  const showNew = form === 'new' || terms?.length === 0

  const handleError = useCallback((failure: unknown) => {
    if (failure instanceof HttpError && failure.status === 401) onSessionExpired()
    else setError(errorMessage(failure))
  }, [onSessionExpired])

  useEffect(() => {
    const controller = new AbortController()
    void api<Term[]>('/api/terms', { signal: controller.signal })
      .then((data) => {
        if (controller.signal.aborted) return
        setTerms(data)
        setTermId(data.find((item) => item.id === preferredTermId)?.id ?? data[0]?.id ?? null)
      })
      .catch((failure: unknown) => {
        if (!controller.signal.aborted) handleError(failure)
      })
    return () => controller.abort()
  }, [handleError, preferredTermId])

  function discardConfirmed(dirty: boolean) {
    return !dirty || window.confirm('Kaydedilmemiş değişiklikler var. Değişiklikleri bırakıp devam etmek istiyor musunuz?')
  }

  function switchTerm(id: number) {
    if (!discardConfirmed(formDirty || hoursDirty)) return
    setTermId(id)
    setForm(null)
    setFormDirty(false)
    setHoursDirty(false)
    setError('')
    setNotice('')
  }

  async function saveTerm(data: TermInput) {
    setPending('save')
    setError('')
    setNotice('')
    try {
      const item = showNew
        ? await post<Term>('/api/terms?use_default_lesson_slots=false', data)
        : await put<Term>('/api/terms/' + termId, data)
      setTerms((previous) => [...(previous ?? []).filter((entry) => entry.id !== item.id), item]
        .sort((a, b) => b.start_date.localeCompare(a.start_date) || b.id - a.id))
      setTermId(item.id)
      setForm(null)
      setFormDirty(false)
      setNotice(showNew ? 'Dönem oluşturuldu. Haftalık ders saatlerini kontrol edip onaylayın.' : 'Dönem bilgileri kaydedildi.')
    } catch (failure) {
      handleError(failure)
    } finally {
      setPending(null)
    }
  }

  async function deleteSelectedTerm() {
    if (!term || busy) return
    if (!window.confirm('“' + term.name + '” dönemi silinsin mi? Bu döneme ait ders saatleri, şubeler ve ders ihtiyaçları, öğretmen uygunlukları, nöbet ayarları, ders ve nöbet çizelgeleri (taslaklar ve yayımlanmış sürümler) ile boş ders kayıtları silinir. Bu işlem geri alınamaz.')) return
    setError('')
    setNotice('')
    setPending('delete')
    try {
      await remove('/api/terms/' + term.id)
      const remaining = terms?.filter((item) => item.id !== term.id) ?? []
      setTerms(remaining)
      setTermId(remaining[0]?.id ?? null)
      setForm(null)
      setFormDirty(false)
      setHoursDirty(false)
      setNotice('Dönem silindi.')
    } catch (failure) {
      handleError(failure)
    } finally {
      setPending(null)
    }
  }

  return (
    <main className="workspace calendar ledger-workspace ledger-calendar">
      <WorkspaceHeading title="Okul Takvimi"
        description={term ? `${formatSchoolDate(term.start_date)} – ${formatSchoolDate(term.end_date)}` : undefined}>
        {term && <>
          <label>Dönem Seç
            <select value={term.id} disabled={busy} onChange={(event) => switchTerm(Number(event.target.value))}>
              {terms?.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          </label>
          <button type="button" className="primary" disabled={busy || showNew} onClick={() => {
            if (!discardConfirmed(hoursDirty || formDirty)) return
            setHoursDirty(false)
            setFormDirty(false)
            setError('')
            setNotice('')
            setForm('new')
          }}>Yeni Dönem</button>
          <button type="button" className="secondary" disabled={busy || form !== null}
            onClick={() => { setNotice(''); setError(''); setForm('edit') }}>Dönemi Düzenle</button>
        </>}
      </WorkspaceHeading>
      {error && <p className="message error" role="alert">{error}</p>}
      {notice && <p className="message success" role="status">{notice}</p>}
      {terms && (showNew || form === 'edit') && <TermForm key={showNew ? 'new' : termId}
        term={showNew ? undefined : term} busy={busy} onSave={saveTerm} onChange={() => setFormDirty(true)}
        onCancel={term ? () => {
          if (!discardConfirmed(formDirty)) return
          setFormDirty(false)
          setForm(null)
          setError('')
        } : undefined} />}
      {term && !showNew && <>
        <WeeklySchedule key={term.id} termId={term.id} busy={busy} onBusy={setSavingHours} onDirty={setHoursDirty}
          onError={handleError} onOpenSections={() => {
            if (discardConfirmed(formDirty)) onOpenSections(term.id)
          }} />
        <div className="calendar-delete">
          <button className="secondary roster-danger" type="button" disabled={busy} onClick={() => void deleteSelectedTerm()}>
            {pending === 'delete' ? 'Siliniyor…' : 'Dönemi Sil'}
          </button>
        </div>
      </>}
      {terms === null && !error && <p className="muted" role="status">Yükleniyor…</p>}
    </main>
  )
}
