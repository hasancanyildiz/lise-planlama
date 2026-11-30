import { useCallback, useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { api, errorMessage, HttpError, post, put } from './api'
import { formatSchoolDate } from './calendarData'
import type { Term } from './calendarData'

type CoverageStatus = 'pending' | 'assigned' | 'cancelled'

type LessonOption = {
  slot_id: number
  coverage_id: number | null
  section_id: number
  section_name: string
  lesson_name: string
  original_teacher_name: string
  period_number: number
  start_time: string
  end_time: string
  status: CoverageStatus | null
  assigned_teacher_name: string | null
}

type Options = { timetable_version: number; lessons: LessonOption[] }
type Props = { onSessionExpired: () => void }
type TermProps = Props & { term: Term; changes: number; onChanged: () => void }
type CoverageRecord = {
  id: number
  revision: number
  lesson_date: string
  section_name: string
  lesson_name: string
  start_time: string
  end_time: string
  period_number: number
  original_teacher_name: string
  assigned_teacher_name: string | null
  whatsapp_available: boolean
  status: CoverageStatus
}
type AssignmentSelection = 'duty' | 'manual'
type Candidate = { teacher_id: number; full_name: string; place_name: string | null; previous_assignments: number }
type DutyCandidates = {
  candidates: Candidate[]
  manual_candidates: Candidate[]
  message: string | null
}

const statusLabel: Record<CoverageStatus, string> = {
  pending: 'Atama bekliyor', assigned: 'Atandı', cancelled: 'İptal edildi',
}

const schoolDate = new Intl.DateTimeFormat('en', {
  year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'Europe/Istanbul',
})

function dateInIstanbul(): string {
  const parts = Object.fromEntries(schoolDate.formatToParts(new Date()).map(({ type, value }) => [type, value]))
  return parts.year + '-' + parts.month + '-' + parts.day
}

function useRequestError(onSessionExpired: () => void) {
  const [error, setError] = useState('')
  const reportError = useCallback((failure: unknown) => {
    if (failure instanceof HttpError && failure.status === 401) onSessionExpired()
    else setError(errorMessage(failure))
  }, [onSessionExpired])
  return { error, setError, reportError }
}

function CoverageDutyCandidates({ path, pending, onAssign, onSessionExpired,
  headingId = 'coverage-duty-candidates-heading', reassign = false }: Props & {
  path: string
  pending: boolean
  headingId?: string
  reassign?: boolean
  onAssign: (teacherId: number, selection: AssignmentSelection) => Promise<void>
}) {
  const [result, setResult] = useState<DutyCandidates | null>(null)
  const [refresh, setRefresh] = useState(0)
  const [teacherId, setTeacherId] = useState<number | null>(null)
  const { error, setError, reportError } = useRequestError(onSessionExpired)
  const loading = result === null && !error
  const manual = result?.candidates.length === 0
  const candidates = (manual ? result.manual_candidates : result?.candidates) ?? []

  useEffect(() => {
    const controller = new AbortController()
    void api<DutyCandidates>(path, { signal: controller.signal })
      .then(setResult)
      .catch((failure: unknown) => { if (!controller.signal.aborted) reportError(failure) })
    return () => controller.abort()
  }, [path, refresh, reportError])

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (teacherId === null || pending) return
    setError('')
    try {
      await onAssign(teacherId, manual ? 'manual' : 'duty')
    } catch (failure) {
      reportError(failure)
    }
  }

  return (
    <section className="section-lessons timetable-issues" aria-labelledby={headingId}>
      <h3 id={headingId}>{reassign ? 'Yeni öğretmen seç' : 'Uygun nöbetçiler'}</h3>
      {loading && <p role="status">Yayımlanmış nöbet ve ders programı kontrol ediliyor…</p>}
      {error && <p className="message error" role="alert">{error}</p>}
      {result?.message && <p className="muted" role="status">{result.message}</p>}
      {candidates.length > 0 && (
        <form onSubmit={(event) => void submit(event)}>
          <fieldset className="calendar-day" disabled={pending}>
            <legend>{manual ? 'Elle öğretmen seç' : 'Nöbetçi öğretmen seç'}</legend>
            <ul className="coverage-candidate-list">
              {candidates.map((teacher) => (
                <li key={teacher.teacher_id}>
                  <label className="checkbox-label">
                    <input type="radio" name="coverage-teacher" checked={teacherId === teacher.teacher_id}
                      onChange={() => setTeacherId(teacher.teacher_id)} />
                    <span>
                      {teacher.full_name}{teacher.place_name && ' · ' + teacher.place_name}
                      <small className="coverage-candidate-count muted">Dönemde {teacher.previous_assignments} görev</small>
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          </fieldset>
          <div>
            <button className="primary" disabled={pending || teacherId === null}>
              {pending ? 'Atama kaydediliyor…' : reassign ? 'Değişikliği onayla' : 'Atamayı onayla'}
            </button>
          </div>
        </form>
      )}
      <div>
        <button className="secondary" type="button" disabled={loading || pending} onClick={() => {
          setError('')
          setResult(null)
          setTeacherId(null)
          setRefresh((value) => value + 1)
        }}>Nöbetçileri yenile</button>
      </div>
    </section>
  )
}

function ReportLesson({ term, changes, onChanged, onSessionExpired }: TermProps) {
  const [date, setDate] = useState(() => {
    const today = dateInIstanbul()
    return today >= term.start_date && today <= term.end_date ? today : term.start_date
  })
  const [options, setOptions] = useState<Options | null>(null)
  const [sectionId, setSectionId] = useState<number | null>(null)
  const [slotId, setSlotId] = useState<number | null>(null)
  const [refresh, setRefresh] = useState(0)
  const [pending, setPending] = useState(false)
  const [notice, setNotice] = useState('')
  const { error, setError, reportError } = useRequestError(onSessionExpired)
  const path = '/api/terms/' + term.id + '/lesson-coverages'
  const sections = new Map(options?.lessons.map((lesson) => [lesson.section_id, lesson.section_name]))
  const section = sectionId ?? sections.keys().next().value
  const lessons = options?.lessons.filter((lesson) => lesson.section_id === section) ?? []
  const selected = lessons.find((lesson) => lesson.slot_id === slotId)
  const pendingCoverageId = selected?.status === 'pending' ? selected.coverage_id : null
  const loading = Boolean(date && options === null && !error)

  useEffect(() => {
    if (!date) return
    const controller = new AbortController()
    void api<Options>(path + '/options?' + new URLSearchParams({ lesson_date: date }), { signal: controller.signal })
      .then(setOptions)
      .catch((failure: unknown) => { if (!controller.signal.aborted) reportError(failure) })
    return () => controller.abort()
  }, [path, date, refresh, changes, reportError])

  function clearSelection() {
    setOptions(null)
    setSectionId(null)
    setSlotId(null)
    setError('')
    setNotice('')
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!selected || selected.status || !options) return
    setPending(true)
    setError('')
    setNotice('')
    try {
      const result = await post<{ id: number; status: CoverageStatus }>(path, {
        lesson_date: date, timetable_version: options.timetable_version,
        section_id: selected.section_id, slot_id: selected.slot_id,
      })
      setOptions({
        ...options,
        lessons: options.lessons.map((item) => item.section_id === selected.section_id && item.slot_id === selected.slot_id
          ? { ...item, coverage_id: result.id, status: result.status } : item),
      })
      setNotice('Boş ders kaydedildi. ' + statusLabel[result.status] + '.')
      onChanged()
    } catch (failure) {
      if (failure instanceof HttpError && failure.status === 409) {
        clearSelection()
        setRefresh((value) => value + 1)
      }
      reportError(failure)
    } finally {
      setPending(false)
    }
  }

  async function assign(coverageId: number, teacherId: number, selection: AssignmentSelection) {
    setPending(true)
    setNotice('')
    try {
      const result = await put<{ status: CoverageStatus; assigned_teacher_name: string | null }>(
        path + '/' + coverageId + '/assignment', { teacher_id: teacherId, selection },
      )
      setOptions((current) => current && ({
        ...current,
        lessons: current.lessons.map((item) => item.coverage_id === coverageId
          ? { ...item, status: result.status, assigned_teacher_name: result.assigned_teacher_name } : item),
      }))
      setNotice('Öğretmen görevlendirildi.')
      onChanged()
    } finally {
      setPending(false)
    }
  }

  return (
    <section className="card section-lessons" aria-labelledby="report-lesson-heading">
      <h2 id="report-lesson-heading">Boş ders bildir</h2>
      <form onSubmit={submit}>
        <div className="vacant-lesson-fields">
          <label>Ders tarihi
            <input type="date" value={date} min={term.start_date} max={term.end_date} required disabled={pending}
              onChange={(event) => { clearSelection(); setDate(event.target.value) }} />
          </label>
          <label>Şube
            <select value={section ?? ''} disabled={pending || !sections.size}
              onChange={(event) => { setSectionId(Number(event.target.value)); setSlotId(null); setNotice(''); setError('') }}>
              {sections.size === 0 && <option value="">Şube seç</option>}
              {[...sections].map(([id, name]) => <option key={id} value={id}>{name}</option>)}
            </select>
          </label>
          <label>Ders saati
            <select value={slotId ?? ''} disabled={pending || !lessons.length} required
              onChange={(event) => {
                setSlotId(event.target.value ? Number(event.target.value) : null)
                setNotice('')
                setError('')
              }}>
              <option value="">Ders saati seç</option>
              {lessons.map((lesson) => (
                <option key={lesson.slot_id} value={lesson.slot_id}>
                  {lesson.period_number}. ders · {lesson.start_time.slice(0, 5)}–{lesson.end_time.slice(0, 5)}
                  {lesson.status ? ' (' + statusLabel[lesson.status] + ')' : ''}
                </option>
              ))}
            </select>
          </label>
        </div>
        {loading && <p role="status">Yayımlanmış dersler yükleniyor…</p>}
        {error && <p className="message error" role="alert">{error}</p>}
        {options && options.lessons.length === 0 && <p className="muted">Bu tarihte yayımlanmış ders bulunamadı.</p>}
        {selected && (
          <dl className="vacant-lesson-details">
            <div><dt>Ders</dt><dd>{selected.lesson_name}</dd></div>
            <div><dt>Programdaki öğretmen</dt><dd>{selected.original_teacher_name}</dd></div>
            {selected.status && <div><dt>Kayıt durumu</dt><dd>{statusLabel[selected.status]}</dd></div>}
            {selected.assigned_teacher_name && <div><dt>Atanan öğretmen</dt><dd>{selected.assigned_teacher_name}</dd></div>}
          </dl>
        )}
        {notice && <p className="message success" role="status">{notice}</p>}
        <div className="actions">
          <button className="primary" disabled={pending || !selected || Boolean(selected.status)}>
            {pending ? 'Kaydediliyor…' : 'Boş ders kaydet'}
          </button>
          <button className="secondary" type="button" disabled={!date || loading || pending} onClick={() => {
            clearSelection()
            setRefresh((value) => value + 1)
          }}>Dersleri yenile</button>
        </div>
      </form>
      {pendingCoverageId !== null && (
        <CoverageDutyCandidates key={pendingCoverageId}
          path={path + '/' + pendingCoverageId + '/duty-candidates'} pending={pending}
          onAssign={(teacherId, selection) => assign(pendingCoverageId, teacherId, selection)}
          onSessionExpired={onSessionExpired} />
      )}
    </section>
  )
}

function CoverageEditDialog({ record, path, pending, onAssign, onClose, onSessionExpired }: Props & {
  record: CoverageRecord
  path: string
  pending: boolean
  onAssign: (teacherId: number, selection: AssignmentSelection) => Promise<void>
  onClose: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const reassign = record.status === 'assigned'

  useEffect(() => {
    const node = dialog.current
    node?.showModal()
    return () => node?.close()
  }, [])

  return (
    <dialog ref={dialog} className="card coverage-edit" aria-labelledby="coverage-edit-heading"
      onCancel={(event) => { event.preventDefault(); if (!pending) onClose() }}>
      <h2 id="coverage-edit-heading">{reassign ? 'Öğretmeni değiştir' : 'Öğretmen ata'}</h2>
      <p>{formatSchoolDate(record.lesson_date)} · {record.section_name} · {record.lesson_name} · {record.period_number}. ders</p>
      {record.assigned_teacher_name && <p className="muted">Mevcut görevli {record.assigned_teacher_name}</p>}
      <CoverageDutyCandidates
        path={path + '/duty-candidates' + (reassign ? '?reassign=true' : '')}
        headingId="coverage-edit-candidates-heading" reassign={reassign} pending={pending}
        onAssign={onAssign} onSessionExpired={onSessionExpired} />
      <div><button className="secondary" type="button" disabled={pending} onClick={onClose}>Vazgeç</button></div>
    </dialog>
  )
}

function CoverageList({ term, changes, onChanged, onSessionExpired }: TermProps) {
  const [rows, setRows] = useState<CoverageRecord[] | null>(null)
  const [filter, setFilter] = useState<CoverageStatus | ''>('')
  const [editing, setEditing] = useState<CoverageRecord | null>(null)
  const [pending, setPending] = useState(false)
  const [notice, setNotice] = useState('')
  const { error, setError, reportError } = useRequestError(onSessionExpired)
  const path = '/api/terms/' + term.id + '/lesson-coverages'
  const visible = rows?.filter((row) => !filter || row.status === filter)

  useEffect(() => {
    const controller = new AbortController()
    void api<CoverageRecord[]>(path, { signal: controller.signal })
      .then(setRows)
      .catch((failure: unknown) => { if (!controller.signal.aborted) reportError(failure) })
    return () => controller.abort()
  }, [path, changes, reportError])

  function saved(record: CoverageRecord, message: string) {
    setRows((current) => current?.map((row) => row.id === record.id ? record : row) ?? null)
    setNotice(message)
    onChanged()
  }

  async function assign(row: CoverageRecord, teacherId: number, selection: AssignmentSelection) {
    setPending(true)
    try {
      const result = await put<CoverageRecord>(path + '/' + row.id + '/assignment', {
        teacher_id: teacherId, selection, revision: row.revision,
      })
      saved(result, row.status === 'assigned' ? 'Görevli öğretmen değiştirildi.' : 'Öğretmen görevlendirildi.')
      setEditing(null)
    } finally {
      setPending(false)
    }
  }

  async function cancel(row: CoverageRecord) {
    if (!window.confirm(row.section_name + ' · ' + row.lesson_name + ' kaydı iptal edilsin mi?')) return
    setPending(true)
    setNotice('')
    setError('')
    try {
      const result = await put<CoverageRecord>(path + '/' + row.id + '/cancel', { revision: row.revision })
      saved(result, 'Boş ders kaydı iptal edildi.')
    } catch (failure) {
      reportError(failure)
    } finally {
      setPending(false)
    }
  }

  return (
    <section className="card section-lessons" aria-labelledby="coverage-list-heading">
      <h2 id="coverage-list-heading">Görevlendirme listesi</h2>
      <div className="timetable-view-controls">
        <label>Kayıt durumu
          <select value={filter} onChange={(event) => setFilter(event.target.value as CoverageStatus | '')}>
            <option value="">Tümü</option>
            {Object.entries(statusLabel).map(([status, label]) => <option key={status} value={status}>{label}</option>)}
          </select>
        </label>
        <button className="secondary" type="button" disabled={pending} onClick={() => {
          setError('')
          setNotice('')
          setRows(null)
          onChanged()
        }}>Listeyi yenile</button>
      </div>
      {error && <p className="message error" role="alert">{error}</p>}
      {notice && <p className="message success" role="status">{notice}</p>}
      {!visible && !error && <p role="status">Görevlendirmeler yükleniyor…</p>}
      {visible?.length === 0 && <p className="muted">Bu filtreye uyan boş ders kaydı yok.</p>}
      {visible && visible.length > 0 && (
        <div className="table-scroll coverage-list-scroll" role="region" aria-label="Görevlendirme tablosu" tabIndex={0}>
          <table aria-label="Boş ders görevlendirmeleri">
            <thead><tr><th scope="col">Tarih ve saat</th><th scope="col">Şube ve ders</th><th scope="col">Son atanan</th>
              <th scope="col">Durum</th><th scope="col">İşlem</th></tr></thead>
            <tbody>
              {visible.map((row) => (
                <tr key={row.id}>
                  <th scope="row">{formatSchoolDate(row.lesson_date)}<br />
                    {row.period_number}. ders · {row.start_time.slice(0, 5)}–{row.end_time.slice(0, 5)}</th>
                  <td>{row.section_name} · {row.lesson_name}<br /><small className="muted">{row.original_teacher_name}</small></td>
                  <td>{row.assigned_teacher_name ?? '—'}</td>
                  <td>{statusLabel[row.status]}</td>
                  <td>
                    {row.status !== 'cancelled' && <div className="actions">
                      <button className="secondary" type="button" disabled={pending} onClick={() => {
                        setNotice('')
                        setError('')
                        setEditing(row)
                      }}>{row.status === 'assigned' ? 'Öğretmeni değiştir' : 'Öğretmen ata'}</button>
                      <button className="secondary" type="button" disabled={pending} onClick={() => void cancel(row)}>Kaydı iptal et</button>
                    </div>}
                    {row.status === 'assigned' && (
                      row.whatsapp_available ? (
                        <a className="text-button coverage-whatsapp"
                          href={path + '/' + row.id + '/whatsapp?revision=' + row.revision}
                          target="_blank" rel="noopener noreferrer">WhatsApp’ta aç</a>
                      ) : <small className="muted coverage-whatsapp">WhatsApp için geçerli bir telefon numarası gerekli.</small>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {editing && (
        <CoverageEditDialog record={editing} path={path + '/' + editing.id} pending={pending}
          onAssign={(teacherId, selection) => assign(editing, teacherId, selection)}
          onClose={() => setEditing(null)} onSessionExpired={onSessionExpired} />
      )}
    </section>
  )
}

function TermVacantLessons({ term, onSessionExpired }: Props & { term: Term }) {
  const [changes, setChanges] = useState(0)
  const onChanged = () => setChanges((value) => value + 1)
  return (
    <>
      <ReportLesson term={term} changes={changes} onChanged={onChanged} onSessionExpired={onSessionExpired} />
      <CoverageList term={term} changes={changes} onChanged={onChanged} onSessionExpired={onSessionExpired} />
    </>
  )
}

export default function VacantLessons({ onSessionExpired }: Props) {
  const [terms, setTerms] = useState<Term[] | null>(null)
  const [selectedTerm, setSelectedTerm] = useState<number | null>(null)
  const { error, reportError } = useRequestError(onSessionExpired)
  const today = dateInIstanbul()
  const term = terms?.find((item) => item.id === selectedTerm)
    ?? terms?.find((item) => item.start_date <= today && today <= item.end_date) ?? terms?.[0]

  useEffect(() => {
    const controller = new AbortController()
    void api<Term[]>('/api/terms', { signal: controller.signal })
      .then(setTerms)
      .catch((failure: unknown) => { if (!controller.signal.aborted) reportError(failure) })
    return () => controller.abort()
  }, [reportError])

  return (
    <main className="workspace calendar">
      <h1>Boş dersler</h1>
      {error ? <p className="message error" role="alert">{error}</p>
        : terms === null ? <p role="status">Dönemler yükleniyor…</p>
        : term ? (
          <>
            <label>Dönem
              <select value={term.id} onChange={(event) => setSelectedTerm(Number(event.target.value))}>
                {terms.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
              </select>
            </label>
            <TermVacantLessons key={term.id} term={term} onSessionExpired={onSessionExpired} />
          </>
        ) : <p className="muted">Önce bir okul dönemi oluşturun.</p>}
    </main>
  )
}
