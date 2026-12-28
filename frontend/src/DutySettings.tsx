import WorkspaceHeading from './WorkspaceHeading'
import { useCallback, useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { api, errorMessage, HttpError, post, put, remove } from './api'
import type { Teacher } from './api'
import { weekdays } from './calendarData'
import type { Term } from './calendarData'
import WeeklyDutyPlanner from './WeeklyDutyPlanner'

type DutyDay = {
  weekday: number
  start_time: string
  end_time: string
  deputy_principal: string | null
  deputy_teacher_id: number | null
}

type DayDraft = DutyDay & { enabled: boolean }

type DutyPlace = {
  id: number
  name: string
  required_teachers: number
  weekday_requirements: Record<number, number>
  excluded_teacher_ids: number[]
}

type SessionProps = { onSessionExpired: () => void }

function useDutyError(onSessionExpired: () => void) {
  const [error, setError] = useState('')
  const report = useCallback((failure: unknown) => {
    if (failure instanceof HttpError && failure.status === 401) onSessionExpired()
    else setError(errorMessage(failure))
  }, [onSessionExpired])
  return { error, setError, report }
}

function dayDrafts(days: DutyDay[]): DayDraft[] {
  return weekdays.map((_, index) => {
    const weekday = index + 1
    const saved = days.find((day) => day.weekday === weekday)
    return saved ? { ...saved, enabled: true } : {
      weekday, start_time: '', end_time: '', deputy_principal: null, deputy_teacher_id: null, enabled: false,
    }
  })
}

function DutyWeek({ path, initialDays, teachers, onSessionExpired, onSaved }: SessionProps & {
  path: string
  initialDays: DutyDay[]
  teachers: Teacher[]
  onSaved: (days: DutyDay[]) => void
}) {
  const [days, setDays] = useState(() => dayDrafts(initialDays))
  const [pending, setPending] = useState(false)
  const [notice, setNotice] = useState('')
  const { error, setError, report } = useDutyError(onSessionExpired)
  const deputies = teachers.filter((teacher) => teacher.is_deputy_principal)
    .sort((first, second) => first.full_name.localeCompare(second.full_name, 'tr'))
  const deputyIds = new Set(deputies.map((teacher) => teacher.id))

  function changeDay(weekday: number, changes: Partial<DayDraft>) {
    setNotice('')
    setDays((current) => current.map((day) => day.weekday === weekday ? { ...day, ...changes } : day))
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setPending(true)
    setNotice('')
    setError('')
    const data = days.filter((day) => day.enabled).map(({
      weekday, start_time, end_time, deputy_principal, deputy_teacher_id,
    }) => ({
      weekday, start_time, end_time,
      deputy_principal: deputy_teacher_id === null ? deputy_principal : null,
      deputy_teacher_id: deputy_teacher_id !== null && deputyIds.has(deputy_teacher_id) ? deputy_teacher_id : null,
    }))
    try {
      const saved = await put<DutyDay[]>(path, { days: data })
      setDays(dayDrafts(saved))
      onSaved(saved)
      setNotice(data.length ? 'Haftalık nöbet düzeni kaydedildi.' : 'Varsayılan nöbet düzenine dönüldü.')
    } catch (error) {
      report(error)
    } finally {
      setPending(false)
    }
  }

  return (
    <details className="card section-lessons duty-panel duty-settings-card">
      <summary>Haftalık Nöbet Düzeni</summary>
      <p className="muted">Varsayılan düzen Pazartesi–Cuma 08:20–14:55. Günleri ve saatleri okulunuza göre değiştirebilirsiniz.</p>
      {deputies.length === 0 && <p className="muted">Listede kimse yoksa Öğretmenler ekranında ilgili kişiyi Müdür Yardımcısı olarak işaretleyin.</p>}
      <form onSubmit={save}>
        <div className="availability-days">
          {days.map((day) => (
            <fieldset className="calendar-day availability-day" key={day.weekday} disabled={pending}>
              <legend>{weekdays[day.weekday - 1]}</legend>
              <label className="checkbox-label">
                <input type="checkbox" checked={day.enabled}
                  onChange={(event) => changeDay(day.weekday, { enabled: event.target.checked })} />
                Nöbet günü
              </label>
              {day.enabled && <>
                <div className="duty-day-times">
                  <label>Başlangıç<input type="time" value={day.start_time} required
                    onChange={(event) => changeDay(day.weekday, { start_time: event.target.value })} /></label>
                  <label>Bitiş<input type="time" value={day.end_time} required
                    onChange={(event) => changeDay(day.weekday, { end_time: event.target.value })} /></label>
                </div>
                <button className="secondary" type="button" disabled={!day.start_time || !day.end_time || day.end_time <= day.start_time
                  || !days.some((target) => target.enabled && target.weekday !== day.weekday)} onClick={() => {
                  setNotice('')
                  setDays((current) => current.map((target) => target.enabled && target.weekday !== day.weekday
                    ? { ...target, start_time: day.start_time, end_time: day.end_time } : target))
                }}>Diğer Günlere Uygula</button>
                <label>Nöbetçi Müdür Yardımcısı
                  <select value={day.deputy_teacher_id === null ? (day.deputy_principal ? 'legacy' : '')
                    : deputyIds.has(day.deputy_teacher_id) ? day.deputy_teacher_id : ''}
                    onChange={(event) => changeDay(day.weekday, {
                      deputy_teacher_id: event.target.value ? Number(event.target.value) : null,
                      deputy_principal: null,
                    })}>
                    <option value="">Seçilmedi</option>
                    {!day.deputy_teacher_id && day.deputy_principal &&
                      <option value="legacy" disabled>{day.deputy_principal} (Önceki Kayıt)</option>}
                    {deputies.map((teacher) => <option key={teacher.id} value={teacher.id}>{teacher.full_name}</option>)}
                  </select>
                </label>
              </>}
            </fieldset>
          ))}
        </div>
        {error && <p className="message error" role="alert">{error}</p>}
        {notice && <p className="message success" role="status">{notice}</p>}
        <div className="actions roster-footer"><button className="primary" disabled={pending}>Nöbet Düzenini Kaydet</button></div>
      </form>
    </details>
  )
}

function DutyPlaces({ path, initialPlaces, teachers, onSessionExpired, onSaved }: SessionProps & {
  path: string
  initialPlaces: DutyPlace[]
  teachers: Teacher[]
  onSaved: (places: DutyPlace[]) => void
}) {
  const [places, setPlaces] = useState(initialPlaces)
  const [editing, setEditing] = useState<DutyPlace | null>(null)
  const [showForm, setShowForm] = useState(false)
  const [pending, setPending] = useState(false)
  const [notice, setNotice] = useState('')
  const { error, setError, report } = useDutyError(onSessionExpired)
  const teacherNames = new Map(teachers.map((teacher) => [teacher.id, teacher.full_name]))

  function updatePlaces(next: DutyPlace[]) {
    setPlaces(next)
    onSaved(next)
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const formData = new FormData(form)
    const weekday_requirements: Record<number, number> = {}
    weekdays.forEach((_, index) => {
      const day = index + 1
      const count = formData.get('weekday_' + day)
      if (typeof count === 'string' && count !== '') weekday_requirements[day] = Number(count)
    })
    const data = {
      name: String(formData.get('name') ?? ''),
      required_teachers: Number(formData.get('required_teachers')),
      weekday_requirements,
      excluded_teacher_ids: formData.getAll('excluded_teacher_ids').map(Number),
    }
    setNotice('')
    setError('')
    setPending(true)
    try {
      const place = editing
        ? await put<DutyPlace>(path + '/' + editing.id, data)
        : await post<DutyPlace>(path, data)
      updatePlaces([...places.filter((item) => item.id !== place.id), place]
        .sort((a, b) => a.name.localeCompare(b.name, 'tr')))
      setNotice(editing ? 'Nöbet yeri güncellendi.' : 'Nöbet yeri eklendi.')
      setEditing(null)
      setShowForm(false)
      form.reset()
    } catch (error) {
      report(error)
    } finally {
      setPending(false)
    }
  }

  async function deletePlace(place: DutyPlace) {
    if (!window.confirm(place.name + ' nöbet yeri silinsin mi?')) return
    setPending(true)
    setNotice('')
    setError('')
    try {
      await remove(path + '/' + place.id)
      updatePlaces(places.filter((item) => item.id !== place.id))
      if (editing?.id === place.id) setEditing(null)
      setNotice('Nöbet yeri silindi.')
    } catch (error) {
      report(error)
    } finally {
      setPending(false)
    }
  }

  async function deleteAllPlaces() {
    if (!window.confirm('Seçili dönemdeki tüm nöbet yerleri silinsin mi? Mevcut taslak yeniden düzenlenmeli.')) return
    setPending(true)
    setNotice('')
    setError('')
    try {
      await remove(path)
      updatePlaces([])
      setEditing(null)
      setShowForm(false)
      setNotice('Bu dönemdeki tüm nöbet yerleri silindi.')
    } catch (error) {
      report(error)
    } finally {
      setPending(false)
    }
  }

  async function restoreDefaults() {
    setPending(true)
    setNotice('')
    setError('')
    try {
      const updated = await post<DutyPlace[]>(path + '/defaults')
      updatePlaces(updated)
      setNotice('Varsayılan nöbet yerleri hazır.')
    } catch (error) {
      report(error)
    } finally {
      setPending(false)
    }
  }

  return (
    <details className="card section-lessons duty-panel duty-settings-card duty-places-card">
      <summary>Nöbet Yerleri</summary>
      <p className="muted">Her nöbet yeri için günlere göre gereken öğretmen sayısını belirleyin. 0 girilen gün yer kapalıdır.</p>
      <div className="actions roster-heading duty-places-actions">
        <button className="secondary" type="button" disabled={pending} onClick={() => void restoreDefaults()}>
          Varsayılan Yerleri Oluştur
        </button>
        <button className="primary" type="button" disabled={pending}
          onClick={() => { setEditing(null); setShowForm(true); setError(''); setNotice('') }}>+ Nöbet Yeri Ekle</button>
      </div>
      {places.length === 0 ? <p className="muted">Henüz nöbet yeri eklenmedi.</p> : (
        <div className="table-scroll duty-places-table" role="region" aria-label="Nöbet yerleri ve günlük öğretmen ihtiyaçları" tabIndex={0}>
          <table>
            <thead><tr><th scope="col">Yer</th>
              {weekdays.map((day) => <th scope="col" key={day}>{day}</th>)}
              <th scope="col">Bu yere atanamaz</th><th scope="col">İşlem</th></tr></thead>
            <tbody>
              {places.map((place) => (
                <tr key={place.id}>
                  <th scope="row">{place.name}</th>
                  {weekdays.map((day, index) => <td key={day}>
                    {place.weekday_requirements[index + 1] ?? place.required_teachers}
                  </td>)}
                  <td>{place.excluded_teacher_ids.map((id) => teacherNames.get(id)).filter(Boolean).join(', ') || '—'}</td>
                  <td><div className="actions">
                    <button className="secondary" type="button" disabled={pending}
                      aria-label={place.name + ' nöbet yerini düzenle'}
                      onClick={() => { setNotice(''); setError(''); setEditing(place); setShowForm(true) }}>Düzenle</button>
                    <button className="secondary roster-danger" type="button" disabled={pending}
                      aria-label={place.name + ' nöbet yerini sil'}
                      onClick={() => void deletePlace(place)}>Sil</button>
                  </div></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {showForm && <form key={editing?.id ?? 'new'} onSubmit={save}>
        <div className="duty-place-fields">
          <label>Nöbet yeri adı
            <input name="name" maxLength={100} defaultValue={editing?.name} required placeholder="Örn. Bahçe" />
          </label>
          <label>Varsayılan Öğretmen Sayısı
            <input name="required_teachers" type="number" min={1} max={2147483647}
              defaultValue={editing?.required_teachers ?? 1} required />
          </label>
        </div>
        <fieldset className="duty-place-weekdays">
          <legend>Günlere Göre Öğretmen Sayısı</legend>
          <div className="duty-place-weekday-fields">
            {weekdays.map((day, index) => <label key={day}>{day}
              <input name={'weekday_' + (index + 1)} type="number" min={0} max={2147483647} step={1}
                defaultValue={editing?.weekday_requirements[index + 1] ?? ''} placeholder="Varsayılan" />
            </label>)}
          </div>
          <small className="muted">Boş bıraktığınız günlerde varsayılan sayı kullanılır.</small>
        </fieldset>
        {teachers.length > 0 && (
          <details className="duty-exclusions" open={Boolean(editing?.excluded_teacher_ids.length) || undefined}>
            <summary>Bu Yere Atanamayacak Öğretmenler</summary>
            <div className="duty-exclusion-list">
              {teachers.map((teacher) => (
                <label className="checkbox-label" key={teacher.id}>
                  <input type="checkbox" name="excluded_teacher_ids" value={teacher.id}
                    defaultChecked={editing?.excluded_teacher_ids.includes(teacher.id)} />
                  <span>{teacher.full_name} <small className="muted">({teacher.branch})</small></span>
                </label>
              ))}
            </div>
          </details>
        )}
        <div className="actions roster-footer">
          <button className="secondary" type="button" disabled={pending}
            onClick={() => { setNotice(''); setError(''); setEditing(null); setShowForm(false) }}>Vazgeç</button>
          <button className="primary" disabled={pending}>{editing ? 'Nöbet Yerini Güncelle' : 'Nöbet Yeri Ekle'}</button>
        </div>
      </form>}
      {error && <p className="message error" role="alert">{error}</p>}
      {notice && <p className="message success" role="status">{notice}</p>}
      {places.length > 0 && <div className="actions roster-trash-actions">
        <button className="secondary roster-danger" type="button" disabled={pending}
          onClick={() => void deleteAllPlaces()}>Tüm Nöbet Yerlerini Sil</button>
      </div>}
    </details>
  )
}

type DutyEditorProps = SessionProps & { onDirtyChange: (dirty: boolean) => void }

function TermDutySettings({ term, onSessionExpired, onDirtyChange }: DutyEditorProps & { term: Term }) {
  const [settings, setSettings] = useState<{ days: DutyDay[]; places: DutyPlace[]; teachers: Teacher[] } | null>(null)
  const [settingsVersion, setSettingsVersion] = useState(0)
  const [view, setView] = useState<'schedule' | 'totals' | 'settings'>('schedule')
  const { error, report } = useDutyError(onSessionExpired)
  const path = '/api/terms/' + term.id

  useEffect(() => {
    const controller = new AbortController()
    const options = { signal: controller.signal }
    void Promise.all([
      api<DutyDay[]>(path + '/duty-days', options),
      api<DutyPlace[]>(path + '/duty-places', options),
      api<Teacher[]>('/api/teachers', options),
    ]).then(([days, places, teachers]) => setSettings({ days, places, teachers }))
      .catch((failure: unknown) => { if (!controller.signal.aborted) report(failure) })
    return () => controller.abort()
  }, [path, report])

  async function updateDutyStatus(teacher: Teacher) {
    setSettings((current) => current ? { ...current, teachers: current.teachers.map((row) =>
      row.id === teacher.id ? teacher : row) } : current)
    const days = await api<DutyDay[]>(path + '/duty-days')
    setSettings((current) => current ? { ...current, days } : current)
    setSettingsVersion((version) => version + 1)
  }

  return (
    <>
      {error && <p className="message error" role="alert">{error}</p>}
      {settings ? <>
        <nav className="workspace-view-nav" aria-label="Nöbet Görünümleri">
          {([
            ['schedule', 'Haftalık Çizelge'],
            ['totals', 'Nöbet Sayıları'],
            ['settings', 'Nöbet Düzeni Ve Yerleri'],
          ] as const).map(([id, title]) => <button type="button" key={id} aria-pressed={view === id}
            onClick={() => setView(id)}>{title}</button>)}
        </nav>
        <div className="duty-configuration" hidden={view !== 'settings'}>
        <DutyWeek path={path + '/duty-days'} initialDays={settings.days} teachers={settings.teachers} onSessionExpired={onSessionExpired}
          onSaved={(days) => {
            setSettings((current) => current ? { ...current, days } : current)
            setSettingsVersion((version) => version + 1)
          }} />
        <DutyPlaces path={path + '/duty-places'} initialPlaces={settings.places} teachers={settings.teachers}
          onSessionExpired={onSessionExpired} onSaved={(places) => {
            setSettings((current) => current ? { ...current, places } : current)
            setSettingsVersion((version) => version + 1)
          }} />
        </div>
        <WeeklyDutyPlanner term={term} dutyDays={settings.days} dutyPlaces={settings.places} settingsVersion={settingsVersion}
          onSessionExpired={onSessionExpired} onDutyStatusSaved={updateDutyStatus} onDirtyChange={onDirtyChange} view={view} />
      </> : !error && <p role="status">Nöbet ayarları yükleniyor…</p>}
    </>
  )
}

export default function DutySettings({ onSessionExpired, onDirtyChange, canLeave, preferredTermId }: DutyEditorProps & {
  preferredTermId: number | null
  canLeave: () => boolean
}) {
  const [terms, setTerms] = useState<Term[] | null>(null)
  const [termId, setTermId] = useState<number | null>(null)
  const { error, report } = useDutyError(onSessionExpired)
  const term = terms?.find((item) => item.id === termId)

  useEffect(() => {
    const controller = new AbortController()
    void api<Term[]>('/api/terms', { signal: controller.signal })
      .then((items) => { setTerms(items); setTermId(items.find((item) => item.id === preferredTermId)?.id ?? items[0]?.id ?? null) })
      .catch((failure: unknown) => { if (!controller.signal.aborted) report(failure) })
    return () => controller.abort()
  }, [report, preferredTermId])

  return (
    <main className="workspace calendar duty-workspace ledger-workspace ledger-planning">
      <WorkspaceHeading title="Nöbet Ayarları">
        {!!terms?.length && <label>Dönem
            <select value={termId ?? ''} onChange={(event) => {
              const nextTermId = Number(event.target.value)
              if (nextTermId !== termId && canLeave()) setTermId(nextTermId)
            }}>
              {terms.map((term) => <option key={term.id} value={term.id}>{term.name}</option>)}
            </select>
          </label>}
      </WorkspaceHeading>
      {error ? <p className="message error" role="alert">{error}</p>
        : terms === null ? <p role="status">Dönemler yükleniyor…</p>
        : terms.length === 0 && <p className="muted">Önce Okul takvimi ekranından bir dönem oluştur.</p>}
      {term && <TermDutySettings key={term.id} term={term} onSessionExpired={onSessionExpired} onDirtyChange={onDirtyChange} />}
    </main>
  )
}
