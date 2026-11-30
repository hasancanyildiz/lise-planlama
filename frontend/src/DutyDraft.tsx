import { useCallback, useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { api, errorMessage, HttpError, post, put } from './api'
import { formatSchoolDate as formatDate, weekdays } from './calendarData'

type Teacher = { id: number; full_name: string }
type Assignment = Teacher & { locked: boolean }
type AssignmentKey = { date: string; place_id: number; teacher_id: number }
type DutyPost = { place_id: number; place_name: string; teachers: Assignment[] }
type DutyDay = {
  date: string
  weekday: number
  start_time: string
  end_time: string
  deputy_principal: string | null
  posts: DutyPost[]
  cancelled: boolean
}
type DutyWeek = { starts_on: string; partial: boolean; days: DutyDay[] }
type DateChange = {
  cancelled: boolean
  start_time?: string
  end_time?: string
  deputy_principal?: string
}
type DateOverride = DateChange & { date: string }
type Draft = {
  generated_at: string
  revision: number
  weeks: DutyWeek[]
  totals: { teacher: Teacher; assignments: number }[]
  overrides: DateOverride[]
}

type Publication = { version: number; draft_revision: number; published_at: string }
type PublishedSchedule = Publication & Pick<Draft, 'weeks' | 'totals' | 'overrides'>

const dateTimeFormat = new Intl.DateTimeFormat('tr-TR', {
  dateStyle: 'short', timeStyle: 'short', timeZone: 'Europe/Istanbul',
})

function WeekTable({ week, pending = false, onLock }: {
  week: DutyWeek
  pending?: boolean
  onLock?: (assignment: AssignmentKey, locked: boolean) => void
}) {
  return (
    <>
      {week.partial && <p className="muted">Bu hafta kısmi nöbet haftasıdır.</p>}
      <div className="table-scroll">
        <table aria-label={onLock ? 'Haftalık nöbet taslağı' : 'Yayımlanmış haftalık nöbet çizelgesi'}>
          <thead><tr><th scope="col">Gün ve saat</th><th scope="col">Yer veya görev</th><th scope="col">Görevli</th></tr></thead>
          {week.days.map((day) => (
            <tbody key={day.date}>
              <tr>
                <th scope="rowgroup" rowSpan={day.posts.length + 1}>
                  {weekdays[day.weekday - 1]} {formatDate(day.date)}
                  {!day.cancelled && <><br />{day.start_time.slice(0, 5)}–{day.end_time.slice(0, 5)}</>}
                </th>
                {day.cancelled
                  ? <td colSpan={2}>Nöbet iptal edildi</td>
                  : <><th scope="row">Nöbetçi müdür yardımcısı</th><td>{day.deputy_principal ?? '—'}</td></>}
              </tr>
              {day.posts.map((item) => (
                <tr key={item.place_id}>
                  <th scope="row">{item.place_name}</th>
                  <td>
                    <ul className="duty-assignments">
                      {item.teachers.map((teacher) => (
                        <li key={teacher.id}>
                          <span>{teacher.full_name}{onLock && teacher.locked && <small className="duty-lock-label">Sabit</small>}</span>
                          {onLock && <button type="button" className="text-button" disabled={pending}
                            aria-label={teacher.full_name + (teacher.locked ? ' nöbetinin sabitlemesini kaldır' : ' nöbetini sabitle')}
                            onClick={() => onLock({
                              date: day.date, place_id: item.place_id, teacher_id: teacher.id,
                            }, !teacher.locked)}>
                            {teacher.locked ? 'Sabitlemeyi kaldır' : 'Sabitle'}
                          </button>}
                        </li>
                      ))}
                    </ul>
                  </td>
                </tr>
              ))}
            </tbody>
          ))}
        </table>
      </div>
    </>
  )
}

function SpecialDayForm({ day, custom, pending, onSave }: {
  day: DutyDay
  custom: boolean
  pending: boolean
  onSave: (change: DateChange | null) => void
}) {
  const [cancelled, setCancelled] = useState(day.cancelled)

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    onSave(cancelled ? { cancelled: true } : {
      cancelled: false,
      start_time: String(form.get('start_time')),
      end_time: String(form.get('end_time')),
      deputy_principal: String(form.get('deputy_principal')),
    })
  }

  return (
    <form onSubmit={submit} aria-label="Özel nöbet günü">
      <label className="checkbox-label">
        <input type="checkbox" checked={cancelled} disabled={pending}
          onChange={(event) => setCancelled(event.target.checked)} />
        Bu tarihte nöbeti iptal et
      </label>
      {!cancelled && (
        <div className="duty-special-fields">
          <label>Özel gün başlangıcı<input type="time" name="start_time" required
            defaultValue={day.start_time.slice(0, 5)} disabled={pending} /></label>
          <label>Özel gün bitişi<input type="time" name="end_time" required
            defaultValue={day.end_time.slice(0, 5)} disabled={pending} /></label>
          <label>Özel gün müdür yardımcısı<input type="text" name="deputy_principal" maxLength={120}
            defaultValue={day.deputy_principal ?? ''} disabled={pending} /></label>
        </div>
      )}
      <div className="actions">
        <button className="secondary" disabled={pending}>Özel günü taslağa kaydet</button>
        {custom && <button type="button" className="secondary" disabled={pending}
          onClick={() => onSave(null)}>Haftalık düzene dön</button>}
      </div>
    </form>
  )
}

function SpecialDayEditor({ week, draft, pending, onSave }: {
  week: DutyWeek
  draft: Draft
  pending: boolean
  onSave: (date: string, change: DateChange | null) => void
}) {
  const [selected, setSelected] = useState('')
  const day = week.days.find((item) => item.date === selected) ?? week.days[0]
  if (!day) return null
  const custom = draft.overrides.some((item) => item.date === day.date)

  return (
    <details className="duty-panel">
      <summary>Özel gün düzenle</summary>
      <label className="duty-draft-week">Değişecek tarih
        <select value={day.date} disabled={pending} onChange={(event) => setSelected(event.target.value)}>
          {week.days.map((item) => (
            <option key={item.date} value={item.date}>{formatDate(item.date)}{item.cancelled ? ' (iptal)' : ''}</option>
          ))}
        </select>
      </label>
      <SpecialDayForm key={day.date + '/' + draft.revision} day={day} custom={custom} pending={pending}
        onSave={(change) => onSave(day.date, change)} />
    </details>
  )
}

function PublicationPanel({ path, revision, disabled, onSessionExpired }: {
  path: string
  revision: number
  disabled: boolean
  onSessionExpired: () => void
}) {
  const [history, setHistory] = useState<Publication[] | null>(null)
  const [snapshot, setSnapshot] = useState<PublishedSchedule | null>(null)
  const [weekStart, setWeekStart] = useState('')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const latest = history?.[0]
  const week = snapshot?.weeks.find((item) => item.starts_on === weekStart) ?? snapshot?.weeks[0]
  const report = useCallback((failure: unknown) => {
    if (failure instanceof HttpError && failure.status === 401) onSessionExpired()
    else setError(errorMessage(failure))
  }, [onSessionExpired])

  useEffect(() => {
    const controller = new AbortController()
    void api<Publication[]>(path, { signal: controller.signal }).then(setHistory)
      .catch((failure: unknown) => { if (!controller.signal.aborted) report(failure) })
    return () => controller.abort()
  }, [path, report])

  async function publish() {
    if (!window.confirm('Bu taslak öğretmenlere yayımlansın mı?')) return
    setPending(true)
    setError('')
    setNotice('')
    try {
      const result = await post<Publication>(path, { revision })
      setHistory((items) => [result, ...(items ?? []).filter((item) => item.version !== result.version)])
      setNotice('Çizelge yayımlandı. Sürüm ' + result.version + '.')
    } catch (failure) {
      report(failure)
    } finally {
      setPending(false)
    }
  }

  async function showVersion(value: string) {
    if (!value) { setSnapshot(null); return }
    setPending(true)
    setError('')
    try {
      setSnapshot(await api<PublishedSchedule>(path + '/' + value))
      setWeekStart('')
    } catch (failure) {
      report(failure)
    } finally {
      setPending(false)
    }
  }

  return (
    <div className="duty-publication">
      <h3>Yayımlama ve sürüm geçmişi</h3>
      {latest && <p className="muted">Yayındaki sürüm {latest.version} · {dateTimeFormat.format(new Date(latest.published_at))}</p>}
      <div className="actions">
        <button type="button" className="primary"
          disabled={disabled || pending || history === null || latest?.draft_revision === revision}
          onClick={() => void publish()}>
          {latest?.draft_revision === revision ? 'Bu taslak yayımlandı' : 'Çizelgeyi yayımla'}
        </button>
      </div>
      {error && <p className="message error duty-draft-error" role="alert">{error}</p>}
      {notice && <p className="message success" role="status">{notice}</p>}
      {history && history.length > 0 && (
        <details className="duty-panel">
          <summary>Yayımlanan sürümleri incele</summary>
          <label className="duty-draft-week">Sürüm
            <select value={snapshot?.version ?? ''} disabled={pending}
              onChange={(event) => void showVersion(event.target.value)}>
              <option value="">Sürüm seç</option>
              {history.map((item) => (
                <option key={item.version} value={item.version}>
                  Sürüm {item.version} · {dateTimeFormat.format(new Date(item.published_at))}
                </option>
              ))}
            </select>
          </label>
          {snapshot && week && (
            <>
              <label className="duty-draft-week">Arşiv haftası
                <select value={week.starts_on} onChange={(event) => setWeekStart(event.target.value)}>
                  {snapshot.weeks.map((item) => (
                    <option key={item.starts_on} value={item.starts_on}>{formatDate(item.starts_on)} haftası</option>
                  ))}
                </select>
              </label>
              <WeekTable week={week} />
            </>
          )}
        </details>
      )}
    </div>
  )
}

function WeekSwap({ week, pending, onSwap }: {
  week: DutyWeek
  pending: boolean
  onSwap: (first: AssignmentKey, second: AssignmentKey) => void
}) {
  const [firstKey, setFirstKey] = useState('')
  const [secondKey, setSecondKey] = useState('')
  const options = week.days.flatMap((day) => day.posts.flatMap((post) => (
    post.teachers.filter((teacher) => !teacher.locked).map((teacher) => {
      const postKey = day.date + '/' + post.place_id
      return {
        key: postKey + '/' + teacher.id,
        postKey,
        assignment: { date: day.date, place_id: post.place_id, teacher_id: teacher.id },
        label: teacher.full_name + ' · ' + weekdays[day.weekday - 1] + ' · ' + post.place_name,
      }
    })
  )))
  const first = options.find((item) => item.key === firstKey)
  const destinations = first ? options.filter((item) => item.postKey !== first.postKey) : []
  const second = destinations.find((item) => item.key === secondKey)

  function swap(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (first && second) onSwap(first.assignment, second.assignment)
  }

  return (
    <form onSubmit={swap}>
      <h3>Nöbet takası</h3>
      {options.some((item) => item.postKey !== options[0]?.postKey) ? (
        <>
          <div className="duty-swap-fields">
            <label>Birinci atama
              <select required value={first?.key ?? ''} disabled={pending} onChange={(event) => {
                setFirstKey(event.target.value)
                setSecondKey('')
              }}>
                <option value="">Atama seç</option>
                {options.map((item) => <option key={item.key} value={item.key}>{item.label}</option>)}
              </select>
            </label>
            <label>İkinci atama
              <select required value={second?.key ?? ''} disabled={pending || !first}
                onChange={(event) => setSecondKey(event.target.value)}>
                <option value="">Atama seç</option>
                {destinations.map((item) => <option key={item.key} value={item.key}>{item.label}</option>)}
              </select>
            </label>
          </div>
          <div><button className="secondary" disabled={pending || !first || !second}>Nöbetleri takas et</button></div>
        </>
      ) : <p className="muted">Takas için farklı nöbetlerde sabitlenmemiş iki atama gerekir.</p>}
    </form>
  )
}

export default function DutyDraft({ termPath, onSessionExpired }: {
  termPath: string
  onSessionExpired: () => void
}) {
  const [draft, setDraft] = useState<Draft | null>(null)
  const [loading, setLoading] = useState(true)
  const [pending, setPending] = useState<'generate' | 'swap' | 'lock' | 'special' | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [weekStart, setWeekStart] = useState('')
  const path = termPath + '/duty-draft'
  const week = draft?.weeks.find((item) => item.starts_on === weekStart) ?? draft?.weeks[0]
  const hasLocks = draft?.weeks.some((week) => week.days.some((day) =>
    day.posts.some((post) => post.teachers.some((teacher) => teacher.locked))))

  const report = useCallback((failure: unknown) => {
    if (failure instanceof HttpError && failure.status === 401) onSessionExpired()
    else setError(errorMessage(failure))
  }, [onSessionExpired])

  useEffect(() => {
    const controller = new AbortController()
    void api<Draft | null>(path, { signal: controller.signal })
      .then(setDraft)
      .catch((failure: unknown) => { if (!controller.signal.aborted) report(failure) })
      .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [path, report])

  async function update(
    operation: NonNullable<typeof pending>, request: () => Promise<Draft>, message: string,
  ) {
    setPending(operation)
    setError('')
    setNotice('')
    try {
      setDraft(await request())
      setNotice(message)
    } catch (failure) {
      report(failure)
    } finally {
      setPending(null)
    }
  }

  return (
    <section className="card section-lessons">
      <h2>Nöbet taslağı</h2>
      <p className="muted">Taslak, kaydedilen nöbet ve öğretmen ayarlarıyla üretilir. Yalnızca idare tarafından görülebilir.</p>
      <div className="actions">
        <button className="primary" type="button" disabled={loading || pending !== null}
          onClick={() => void update('generate', () => post<Draft>(path), 'Nöbet taslağı kaydedildi.')}>
          {pending === 'generate' ? 'Taslak üretiliyor…' : draft ? 'Taslağı yeniden üret' : 'Nöbet taslağı üret'}
        </button>
      </div>
      {hasLocks && <p className="muted">Yeniden üretimde sabit atamalar korunur.</p>}
      {loading && <p role="status">Taslak yükleniyor…</p>}
      {error && <p className="message error duty-draft-error" role="alert">{error}</p>}
      {notice && <p className="message success" role="status">{notice}</p>}
      {draft && week && (
        <>
          <p className="muted">Son üretim {dateTimeFormat.format(new Date(draft.generated_at))}</p>
          <label className="duty-draft-week">Gösterilen hafta
            <select value={week.starts_on} disabled={pending !== null}
              onChange={(event) => { setWeekStart(event.target.value); setError(''); setNotice('') }}>
              {draft.weeks.map((item) => (
                <option key={item.starts_on} value={item.starts_on}>
                  {formatDate(item.starts_on)} haftası{item.partial ? ' (kısmi)' : ''}
                </option>
              ))}
            </select>
          </label>
          <WeekSwap key={week.starts_on} week={week} pending={pending !== null}
            onSwap={(first, second) => void update('swap',
              () => put<Draft>(path + '/swap', { week_start: week.starts_on, first, second }),
              'Nöbetler takas edildi.')} />
          <WeekTable week={week} pending={pending !== null}
            onLock={(assignment, locked) => void update('lock',
              () => put<Draft>(path + '/lock', { week_start: week.starts_on, assignment, locked }),
              locked ? 'Atama sabitlendi.' : 'Atamanın sabitlemesi kaldırıldı.')} />
          <SpecialDayEditor key={'special-' + week.starts_on} week={week} draft={draft} pending={pending !== null}
            onSave={(date, change) => void update('special',
              () => put<Draft>(path + '/special-day', { date, change }),
              'Özel gün değişikliği taslağa kaydedildi.')} />
          <details className="duty-draft-totals">
            <summary>Öğretmenlerin dönemlik nöbet sayıları</summary>
            <table aria-label="Dönemlik nöbet sayıları">
              <thead><tr><th scope="col">Öğretmen</th><th scope="col">Toplam nöbet</th></tr></thead>
              <tbody>
                {draft.totals.map(({ teacher, assignments }) => (
                  <tr key={teacher.id}><th scope="row">{teacher.full_name}</th><td>{assignments}</td></tr>
                ))}
              </tbody>
            </table>
          </details>
          <PublicationPanel path={termPath + '/duty-publications'} revision={draft.revision}
            disabled={pending !== null} onSessionExpired={onSessionExpired} />
        </>
      )}
    </section>
  )
}
