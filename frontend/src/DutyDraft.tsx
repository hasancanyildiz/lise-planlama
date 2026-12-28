import { useCallback, useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { api, errorMessage, HttpError, post, put } from './api'
import type { Teacher as TeacherProfile } from './api'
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
export type DutyWeek = { starts_on: string; partial: boolean; days: DutyDay[]; duty_notes?: string[] }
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
  reference_week?: boolean
  duty_notes?: string[]
}

type Publication = { version: number; draft_revision: number; published_at: string }
type PublishedSchedule = Publication & Pick<Draft, 'weeks' | 'totals' | 'overrides'>

export function DutyNotes({ notes }: { notes?: string[] }) {
  if (!notes?.length) return null
  return <details>
    <summary>Nöbetçi Öğretmenin Görevleri</summary>
    <ol>{notes.map((note) => <li key={note}>{note}</li>)}</ol>
  </details>
}

const dateTimeFormat = new Intl.DateTimeFormat('tr-TR', {
  dateStyle: 'short', timeStyle: 'short', timeZone: 'Europe/Istanbul',
})

type AssignmentOption = { teacher: Teacher; assignment: AssignmentKey; label: string; locked: boolean }

export function WeekTable({ week, pending = false, teachers = [], allowReplacement = false, onLock, onAssign }: {
  week: DutyWeek
  pending?: boolean
  teachers?: Teacher[]
  allowReplacement?: boolean
  onLock?: (assignment: AssignmentKey, locked: boolean) => void
  onAssign?: (assignment: AssignmentKey, teacherId: number, other?: AssignmentKey) => void
}) {
  const [editing, setEditing] = useState<AssignmentKey | null>(null)
  const [selected, setSelected] = useState('')
  const places = new Map<number, string>()
  const assignments: AssignmentOption[] = []
  for (const day of week.days) {
    for (const post of day.posts) {
      places.set(post.place_id, post.place_name)
      if (day.cancelled) continue
      for (const teacher of post.teachers) {
        assignments.push({
          teacher, locked: teacher.locked,
          assignment: { date: day.date, place_id: post.place_id, teacher_id: teacher.id },
          label: `${teacher.full_name} · ${weekdays[day.weekday - 1]} · ${post.place_name}`,
        })
      }
    }
  }

  const candidates = editing ? assignments.filter(({ assignment, locked }) =>
    !locked && (assignment.date !== editing.date || assignment.place_id !== editing.place_id),
  ) : []
  const free = week.partial || allowReplacement ? teachers.filter((teacher) =>
    !assignments.some((item) => item.teacher.id === teacher.id),
  ) : []
  const selection = candidates.find(({ teacher }) => String(teacher.id) === selected)
  const freeSelection = free.find((teacher) => String(teacher.id) === selected)

  return (
    <>
      {week.partial && <p className="muted">Bu hafta kısmi nöbet haftasıdır.</p>}
      <div className="table-scroll">
        <table className="duty-week-grid" aria-label={onAssign ? 'Haftalık nöbet taslağı' : 'Yayımlanmış haftalık nöbet çizelgesi'}>
          <thead><tr>
            <th scope="col">Nöbet yeri</th>
            {week.days.map((day) => <th key={day.date} scope="col">
              {weekdays[day.weekday - 1]}<br />{formatDate(day.date)}<br />
              {day.cancelled ? 'Nöbet iptal edildi' : `${day.start_time.slice(0, 5)}–${day.end_time.slice(0, 5)}`}
            </th>)}
          </tr></thead>
          <tbody>
            <tr>
              <th scope="row">Nöbetçi müdür yardımcısı</th>
              {week.days.map((day) => <td key={day.date}>{day.cancelled ? '—' : day.deputy_principal ?? '—'}</td>)}
            </tr>
            {[...places].map(([placeId, placeName]) => <tr key={placeId}>
              <th scope="row">{placeName}</th>
              {week.days.map((day) => {
                const post = day.cancelled ? undefined : day.posts.find((item) => item.place_id === placeId)
                return <td key={day.date}>
                  {!post?.teachers.length ? '—' : <ul className="duty-assignments">
                    {post.teachers.map((teacher) => {
                      const assignment = { date: day.date, place_id: placeId, teacher_id: teacher.id }
                      const active = editing?.date === day.date && editing.place_id === placeId && editing.teacher_id === teacher.id
                      const context = `${teacher.full_name} · ${weekdays[day.weekday - 1]} · ${placeName}`
                      return <li key={teacher.id}>
                        <span>{teacher.full_name}{onLock && teacher.locked && <small className="duty-lock-label">Sabit</small>}</span>
                        {onAssign && !teacher.locked && !active && <button type="button" className="text-button"
                          disabled={pending} aria-label={`${context} · Öğretmen değiştir`}
                          onClick={() => { setEditing(assignment); setSelected('') }}>Değiştir</button>}
                        {onLock && <button type="button" className="text-button" disabled={pending}
                          aria-label={`${context} · ${teacher.locked ? 'Sabitlemeyi kaldır' : 'Sabitle'}`}
                          onClick={() => onLock(assignment, !teacher.locked)}>
                          {teacher.locked ? 'Sabitlemeyi kaldır' : 'Sabitle'}
                        </button>}
                        {onAssign && active && !teacher.locked && <div className="duty-cell-editor">
                          <label>Yeni öğretmen
                            <select value={selected} disabled={pending} onChange={(event) => setSelected(event.target.value)}>
                              <option value="">Öğretmen seç</option>
                              {candidates.length > 0 && <optgroup label="Nöbeti takas edilecek öğretmenler">
                                {candidates.map((item) => <option key={item.teacher.id} value={item.teacher.id}>{item.label}</option>)}
                              </optgroup>}
                              {free.length > 0 && <optgroup label="Bu hafta nöbeti olmayan öğretmenler">
                                {free.map((item) => <option key={item.id} value={item.id}>{item.full_name}</option>)}
                              </optgroup>}
                            </select>
                          </label>
                          {!candidates.length && !free.length && <small>Seçilebilecek başka öğretmen yok.</small>}
                          <div className="actions roster-footer">
                            <button type="button" className="text-button" disabled={pending} onClick={() => setEditing(null)}>Vazgeç</button>
                            <button type="button" className="secondary" disabled={pending || (!selection && !freeSelection)}
                              onClick={() => onAssign(assignment, Number(selected), selection?.assignment)}>
                              {selection ? 'Takas et' : 'Ata'}
                            </button>
                          </div>
                        </div>}
                      </li>
                    })}
                  </ul>}
                </td>
              })}
            </tr>)}
          </tbody>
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
      <summary>Özel Gün Düzenle</summary>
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
      <h3>Yayımlama Ve Sürüm Geçmişi</h3>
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
          <summary>Yayımlanan Sürümleri İncele</summary>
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

export default function DutyDraft({ termPath, teachers, onSessionExpired, onReferenceSaved }: {
  termPath: string
  teachers: TeacherProfile[]
  onSessionExpired: () => void
  onReferenceSaved: () => void
}) {
  const [draft, setDraft] = useState<Draft | null>(null)
  const [loading, setLoading] = useState(true)
  const [pending, setPending] = useState<'generate' | 'reference' | 'empty' | 'assign' | 'lock' | 'special' | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [weekStart, setWeekStart] = useState('')
  const [referenceDate, setReferenceDate] = useState('')
  const path = termPath + '/duty-draft'
  const week = draft?.weeks.find((item) => item.starts_on === weekStart) ?? draft?.weeks[0]
  const hasLocks = draft?.weeks.some((week) => week.days.some((day) =>
    day.posts.some((post) => post.teachers.some((teacher) => teacher.locked))))
  const hasAssignments = draft?.weeks.some((week) => week.days.some((day) =>
    day.posts.some((post) => post.teachers.length > 0))) ?? false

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

  async function loadReference(start = referenceDate) {
    if (draft && !window.confirm('Mevcut nöbet taslağı kaynak haftayla değiştirilsin mi?')) return
    await update('reference', async () => {
      const result = await post<Draft>(path + '/reference-week', {
        week_start: start || null, revision: draft?.revision ?? null,
      })
      onReferenceSaved()
      return result
    }, 'Okulun nöbet çizelgesi taslak olarak kaydedildi.')
  }

  function emptyDraft() {
    if (draft && !window.confirm('Taslağın tüm haftalarındaki nöbetçi isimleri temizlensin mi?')) return
    void update('empty', () => post<Draft>(path + '/empty', { revision: draft?.revision ?? null }),
      draft ? 'Öğretmen atamaları silindi.' : 'Boş nöbet taslağı kaydedildi.')
  }

  return (
    <section className="card section-lessons">
      <h2>Nöbet Taslağı</h2>
      <p className="muted">Taslak, kaydedilen nöbet ve öğretmen ayarlarıyla üretilir. Yalnızca idare tarafından görülebilir.</p>
      <div className="actions">
        <label>Başlangıç haftası (isteğe bağlı)
          <input type="date" value={referenceDate} disabled={pending !== null}
            onChange={(event) => setReferenceDate(event.target.value)} />
        </label>
        <button className="secondary" type="button" disabled={loading || pending !== null}
          onClick={() => void loadReference()}>
          {pending === 'reference' ? 'Kaydediliyor…' : 'Okulun nöbet çizelgesini taslağa al'}
        </button>
      </div>
      <p className="muted">Tarih seçmezseniz PDF’deki 23–27 Kasım 2026 haftası kullanılır.</p>
      <div className="actions">
        <button className="primary" type="button" disabled={loading || pending !== null}
          onClick={() => {
            if (draft?.reference_week && week) {
              void loadReference(week.starts_on)
            } else {
              void update('generate', () => post<Draft>(path), 'Nöbet taslağı kaydedildi.')
            }
          }}>
          {pending === 'generate' ? 'Taslak üretiliyor…' : draft?.reference_week
            ? 'Bu Haftayı Yeniden Yükle' : draft ? 'Taslağı yeniden üret' : 'Nöbet taslağı üret'}
        </button>
        <button className="secondary" type="button" disabled={loading || pending !== null || Boolean(draft && !hasAssignments)}
          onClick={emptyDraft}>
          {pending === 'empty' ? 'Kaydediliyor…' : draft ? 'Tüm Atamaları Sil' : 'Boş Tablo Oluştur'}
        </button>
      </div>
      {hasLocks && <p className="muted">Yeniden üretimde sabit atamalar korunur.</p>}
      {loading && <p role="status">Taslak yükleniyor…</p>}
      {error && <p className="message error duty-draft-error" role="alert">{error}</p>}
      {notice && <p className="message success" role="status">{notice}</p>}
      {draft && week && (
        <>
          {!hasAssignments && <p className="muted">Taslakta öğretmen ataması yok.</p>}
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
          <WeekTable key={week.starts_on + '/' + draft.revision} week={week} pending={pending !== null}
            allowReplacement={draft.reference_week}
            teachers={teachers.filter((teacher) => !teacher.duty_exempt && !teacher.is_deputy_principal)}
            onAssign={(assignment, teacherId, other) => {
              const context = { week_start: week.starts_on, revision: draft.revision }
              void update('assign',
                () => other
                  ? put<Draft>(path + '/swap', { ...context, first: assignment, second: other })
                  : put<Draft>(path + '/assignment', { ...context, assignment, teacher_id: teacherId }),
                other ? 'Nöbetler takas edildi.' : 'Öğretmen nöbete atandı.')
            }}
            onLock={(assignment, locked) => void update('lock',
              () => put<Draft>(path + '/lock', { week_start: week.starts_on, assignment, locked }),
              locked ? 'Atama sabitlendi.' : 'Atamanın sabitlemesi kaldırıldı.')} />
          <DutyNotes notes={draft.duty_notes} />
          {hasAssignments && !draft.reference_week && <SpecialDayEditor key={'special-' + week.starts_on} week={week} draft={draft} pending={pending !== null}
            onSave={(date, change) => void update('special',
              () => put<Draft>(path + '/special-day', { date, change }),
              'Özel gün değişikliği taslağa kaydedildi.')} />}
          {hasAssignments && <details className="duty-draft-totals">
            <summary>Öğretmenlerin Dönemlik Nöbet Sayıları</summary>
            <table aria-label="Dönemlik nöbet sayıları">
              <thead><tr><th scope="col">Öğretmen</th><th scope="col">Toplam nöbet</th></tr></thead>
              <tbody>
                {draft.totals.map(({ teacher, assignments }) => (
                  <tr key={teacher.id}><th scope="row">{teacher.full_name}</th><td>{assignments}</td></tr>
                ))}
              </tbody>
            </table>
          </details>}
          <PublicationPanel path={termPath + '/duty-publications'} revision={draft.revision}
            disabled={pending !== null || !hasAssignments} onSessionExpired={onSessionExpired} />
        </>
      )}
    </section>
  )
}
