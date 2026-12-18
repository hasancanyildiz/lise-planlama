import WorkspaceHeading from './WorkspaceHeading'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { api, downloadFile, errorMessage, HttpError, post, put, remove } from './api'
import type { Teacher } from './api'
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
  headingId = 'coverage-duty-candidates-heading', reassign = false, dutyOnly = false }: Props & {
  path: string
  pending: boolean
  headingId?: string
  reassign?: boolean
  dutyOnly?: boolean
  onAssign: (teacherId: number, selection: AssignmentSelection) => Promise<void>
}) {
  const [result, setResult] = useState<DutyCandidates | null>(null)
  const [refresh, setRefresh] = useState(0)
  const [teacherId, setTeacherId] = useState<number | null>(null)
  const { error, setError, reportError } = useRequestError(onSessionExpired)
  const loading = result === null && !error
  const manual = !dutyOnly && result?.candidates.length === 0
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
      <h3 id={headingId}>{reassign ? 'Yeni Öğretmen Seç' : 'Uygun Nöbetçiler'}</h3>
      {loading && <p role="status">Yayımlanmış nöbet ve ders programı kontrol ediliyor…</p>}
      {error && <p className="message error" role="alert">{error}</p>}
      {result?.message && <p className="muted" role="status">{result.message}</p>}
      {candidates.length > 0 && (
        <form onSubmit={(event) => void submit(event)}>
          <fieldset className="calendar-day" disabled={pending}>
            <legend>{manual ? 'Elle Öğretmen Seç' : 'Nöbetçi Öğretmen Seç'}</legend>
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
  const [teachers, setTeachers] = useState<Teacher[] | null>(null)
  const [teacherId, setTeacherId] = useState<number | null>(null)
  const [options, setOptions] = useState<Options | null>(null)
  const [activeCoverage, setActiveCoverage] = useState<number | null>(null)
  const [refresh, setRefresh] = useState(0)
  const [pending, setPending] = useState(false)
  const [notice, setNotice] = useState('')
  const { error, setError, reportError } = useRequestError(onSessionExpired)
  const path = '/api/terms/' + term.id + '/lesson-coverages'
  const loading = Boolean(date && teacherId !== null && options === null && !error)
  const selected = options?.lessons.find((lesson) => lesson.coverage_id === activeCoverage)

  useEffect(() => {
    const controller = new AbortController()
    void api<Teacher[]>('/api/teachers', { signal: controller.signal })
      .then((items) => setTeachers(items.sort((a, b) => a.full_name.localeCompare(b.full_name, 'tr'))))
      .catch((failure: unknown) => { if (!controller.signal.aborted) reportError(failure) })
    return () => controller.abort()
  }, [reportError])

  useEffect(() => {
    if (!date || teacherId === null) return
    const controller = new AbortController()
    const query = new URLSearchParams({ lesson_date: date, teacher_id: String(teacherId) })
    void api<Options>(path + '/options?' + query, { signal: controller.signal })
      .then((items) => { if (!controller.signal.aborted) setOptions(items) })
      .catch((failure: unknown) => { if (!controller.signal.aborted) reportError(failure) })
    return () => controller.abort()
  }, [path, date, teacherId, refresh, changes, reportError])

  function clearPreview() {
    setOptions(null)
    setActiveCoverage(null)
    setError('')
    setNotice('')
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!options?.lessons.length || teacherId === null || pending) return
    setPending(true)
    setError('')
    setNotice('')
    try {
      const result = await post<{ created: number }>(path + '/teacher-day', {
        lesson_date: date, timetable_version: options.timetable_version, teacher_id: teacherId,
      })
      setNotice(result.created > 0
        ? result.created + ' boş ders kaydedildi. Tablodan nöbetçi seçebilirsiniz.'
        : 'Yeni kayıt açılmadı. Derslerin mevcut durumları tabloda gösteriliyor.')
      onChanged()
    } catch (failure) {
      if (failure instanceof HttpError && failure.status === 409) setRefresh((value) => value + 1)
      reportError(failure)
    } finally {
      setPending(false)
    }
  }

  async function assign(coverageId: number, teacher: number, selection: AssignmentSelection) {
    setPending(true)
    setNotice('')
    try {
      const result = await put<{ status: CoverageStatus; assigned_teacher_name: string | null }>(
        path + '/' + coverageId + '/assignment', { teacher_id: teacher, selection },
      )
      setOptions((current) => current && ({
        ...current,
        lessons: current.lessons.map((item) => item.coverage_id === coverageId
          ? { ...item, status: result.status, assigned_teacher_name: result.assigned_teacher_name } : item),
      }))
      setActiveCoverage(null)
      setNotice('Öğretmen görevlendirildi.')
      onChanged()
    } finally {
      setPending(false)
    }
  }

  return (
    <section className="card section-lessons" aria-labelledby="report-lesson-heading">
      <h2 id="report-lesson-heading">Öğretmene Göre Boş Ders Bildir</h2>
      <form onSubmit={(event) => void submit(event)}>
        <div className="vacant-lesson-fields">
          <label>İzinli Öğretmen
            <select value={teacherId ?? ''} required disabled={pending || !teachers?.length}
              onChange={(event) => {
                clearPreview()
                setTeacherId(event.target.value ? Number(event.target.value) : null)
              }}>
              <option value="">{teachers === null ? 'Öğretmenler yükleniyor…' : 'Öğretmen seç'}</option>
              {teachers?.map((teacher) => <option key={teacher.id} value={teacher.id}>{teacher.full_name}</option>)}
            </select>
          </label>
          <label>Ders Tarihi
            <input type="date" value={date} min={term.start_date} max={term.end_date} required disabled={pending}
              onChange={(event) => { clearPreview(); setDate(event.target.value) }} />
          </label>
        </div>
        {loading && <p role="status">Öğretmenin yayımlanmış dersleri yükleniyor…</p>}
        {error && <p className="message error" role="alert">{error}</p>}
        {notice && <p className="message success" role="status">{notice}</p>}
        {options && !options.lessons.length && <p className="muted">Bu öğretmenin seçili tarihte yayımlanmış dersi yok.</p>}
        {!!options?.lessons.length && <>
          <div className="table-scroll">
            <table aria-label="İzinli öğretmenin günlük dersleri">
              <thead><tr>
                <th scope="col">Ders Saati</th><th scope="col">Şube</th><th scope="col">Ders</th>
                <th scope="col">Durum</th><th scope="col">İşlem</th>
              </tr></thead>
              <tbody>{options.lessons.map((lesson) => (
                <tr key={lesson.section_id + ':' + lesson.slot_id}>
                  <th scope="row">
                    {lesson.period_number}. ders · {lesson.start_time.slice(0, 5)}–{lesson.end_time.slice(0, 5)}
                  </th>
                  <td>{lesson.section_name}</td><td>{lesson.lesson_name}</td>
                  <td>{lesson.assigned_teacher_name ?? (lesson.status ? statusLabel[lesson.status] : 'Henüz bildirilmedi')}</td>
                  <td>{lesson.status === 'pending' && <button className="secondary" type="button" disabled={pending}
                    aria-expanded={activeCoverage === lesson.coverage_id} onClick={() =>
                      setActiveCoverage(activeCoverage === lesson.coverage_id ? null : lesson.coverage_id)}>
                    {activeCoverage === lesson.coverage_id ? 'Nöbetçileri Kapat' : 'Uygun Nöbetçileri Göster'}
                  </button>}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
          <div className="actions">
            <button className="primary" disabled={pending}>
              {pending ? 'İşlem Sürüyor…' : 'Günün Boş Derslerini Bildir'}
            </button>
          </div>
        </>}
      </form>
      {selected && activeCoverage !== null && selected.status === 'pending' && <>
        <p className="muted">{selected.period_number}. ders · {selected.section_name} · {selected.lesson_name}</p>
        <CoverageDutyCandidates key={activeCoverage} dutyOnly
          path={path + '/' + activeCoverage + '/duty-candidates'} pending={pending}
          onAssign={(teacher, selection) => assign(activeCoverage, teacher, selection)}
          onSessionExpired={onSessionExpired} />
      </>}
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
      <h2 id="coverage-edit-heading">{reassign ? 'Öğretmeni Değiştir' : 'Öğretmen Ata'}</h2>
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
  const [deleted, setDeleted] = useState<CoverageRecord[]>([])
  const [undoIds, setUndoIds] = useState<number[]>([])
  const [filter, setFilter] = useState<CoverageStatus | ''>('')
  const [editing, setEditing] = useState<CoverageRecord | null>(null)
  const [pending, setPending] = useState(false)
  const [notice, setNotice] = useState('')
  const { error, setError, reportError } = useRequestError(onSessionExpired)
  const path = '/api/terms/' + term.id + '/lesson-coverages'
  const visible = rows?.filter((row) => !filter || row.status === filter)

  useEffect(() => {
    const controller = new AbortController()
    const options = { signal: controller.signal }
    void Promise.all([api<CoverageRecord[]>(path, options), api<CoverageRecord[]>(path + '?deleted=true', options)])
      .then(([active, removed]) => {
        if (controller.signal.aborted) return
        setRows(active)
        setDeleted(removed)
      })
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

  async function changeTrash(action: () => Promise<void>) {
    setPending(true)
    setNotice('')
    setError('')
    try {
      await action()
      onChanged()
    } catch (failure) {
      reportError(failure)
    } finally {
      setPending(false)
    }
  }

  function deleteRecord(row?: CoverageRecord) {
    const prompt = row
      ? row.section_name + ' · ' + row.lesson_name + ' kaydı çöp kutusuna taşınsın mı?'
      : 'Seçili dönemdeki tüm boş ders kayıtları çöp kutusuna taşınsın mı?'
    if (!window.confirm(prompt)) return
    void changeTrash(async () => {
      let ids: number[]
      if (row) {
        await remove(path + '/' + row.id + '?revision=' + row.revision)
        ids = [row.id]
      } else {
        ids = await api<number[]>(path, { method: 'DELETE', headers: { 'X-Lise-Request': '1' } })
      }
      const idSet = new Set(ids)
      setRows((current) => current?.filter((item) => !idSet.has(item.id)) ?? null)
      setUndoIds(ids)
      setNotice(ids.length ? ids.length + ' kayıt çöp kutusuna taşındı.' : 'Silinecek kayıt kalmadı.')
    })
  }

  function restoreRecords(ids: number[]) {
    if (!ids.length) return
    void changeTrash(async () => {
      const count = await put<number>(path + '/restore', { ids })
      const restored = new Set(ids)
      setDeleted((current) => current.filter((row) => !restored.has(row.id)))
      setUndoIds((current) => current.filter((id) => !restored.has(id)))
      setNotice(count + ' kayıt geri alındı.')
    })
  }

  function emptyTrash() {
    if (!window.confirm('Bu dönemin çöp kutusundaki tüm kayıtlar kalıcı olarak silinsin mi? Bu işlem geri alınamaz.')) return
    void changeTrash(async () => {
      const removed = await api<number[]>(path + '/trash', { method: 'DELETE', headers: { 'X-Lise-Request': '1' } })
      const ids = new Set(removed)
      setDeleted((current) => current.filter((row) => !ids.has(row.id)))
      setUndoIds((current) => current.filter((id) => !ids.has(id)))
      setNotice(removed.length ? removed.length + ' kayıt kalıcı olarak silindi.' : 'Çöp kutusu zaten boş.')
    })
  }

  return (
    <section className="card section-lessons" aria-labelledby="coverage-list-heading">
      <h2 id="coverage-list-heading">Görevlendirme Listesi</h2>
      <div className="actions coverage-list-tools">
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
        <button className="secondary roster-danger" type="button" disabled={pending || !rows?.length}
          onClick={() => deleteRecord()}>Tümünü Sil</button>
        {undoIds.length > 0 && <button className="secondary" type="button" disabled={pending}
          onClick={() => restoreRecords(undoIds)}>Son Silmeyi Geri Al</button>}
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
                  <td><span className={'ui-status ' + (row.status === 'pending' ? 'ui-status-warning'
                    : row.status === 'assigned' ? 'ui-status-success' : '')}>{statusLabel[row.status]}</span></td>
                  <td>
                    {row.status !== 'cancelled' && <div className="actions">
                      <button className="secondary" type="button" disabled={pending} onClick={() => {
                        setNotice('')
                        setError('')
                        setEditing(row)
                      }}>{row.status === 'assigned' ? 'Öğretmeni değiştir' : 'Öğretmen ata'}</button>
                      <button className="secondary" type="button" disabled={pending} onClick={() => void cancel(row)}>Kaydı iptal et</button>
                    </div>}
                    <button className="text-button" type="button" disabled={pending}
                      aria-label={row.section_name + ' · ' + row.lesson_name + ' kaydını sil'}
                      onClick={() => deleteRecord(row)}>Sil</button>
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
      {deleted.length > 0 && <details>
        <summary>Çöp Kutusu ({deleted.length})</summary>
        <button className="secondary" type="button" disabled={pending} onClick={emptyTrash}>Çöp Kutusunu Boşalt</button>
        <ul className="duty-assignments">
          {deleted.map((row) => <li key={row.id}>
            <span>{formatSchoolDate(row.lesson_date)} · {row.period_number}. ders · {row.section_name} · {row.lesson_name}</span>
            <button className="secondary" type="button" disabled={pending} onClick={() => restoreRecords([row.id])}>Geri Al</button>
          </li>)}
        </ul>
      </details>}
      {editing && (
        <CoverageEditDialog record={editing} path={path + '/' + editing.id} pending={pending}
          onAssign={(teacherId, selection) => assign(editing, teacherId, selection)}
          onClose={() => setEditing(null)} onSessionExpired={onSessionExpired} />
      )}
    </section>
  )
}

type TeacherCoverageTotal = {
  teacher_id: number
  full_name: string
  assignments: number
  duty_status: 'on_roster' | 'no_published_duty' | 'exempt' | 'deputy'
}

const dutyStatusLabel = {
  on_roster: 'Yayımlanmış nöbeti var',
  no_published_duty: 'Yayımlanmış nöbeti yok',
  exempt: 'Nöbetten muaf',
  deputy: 'Müdür Yardımcısı',
}

const coverageDutyOrder: Record<TeacherCoverageTotal['duty_status'], number> = {
  on_roster: 0,
  no_published_duty: 1,
  exempt: 2,
  deputy: 3,
}

function TeacherCoverageTotals({ term, changes, onSessionExpired }: Omit<TermProps, 'onChanged'>) {
  const [totals, setTotals] = useState<TeacherCoverageTotal[] | null>(null)
  const [sortOrder, setSortOrder] = useState('status')
  const { error, setError, reportError } = useRequestError(onSessionExpired)
  const sortedTotals = totals?.toSorted((first, second) => (
    sortOrder === 'status' ? coverageDutyOrder[first.duty_status] - coverageDutyOrder[second.duty_status]
      : sortOrder === 'desc' ? second.assignments - first.assignments
      : sortOrder === 'asc' ? first.assignments - second.assignments : 0
  ) || first.full_name.localeCompare(second.full_name, 'tr'))

  useEffect(() => {
    const controller = new AbortController()
    void api<TeacherCoverageTotal[]>('/api/terms/' + term.id + '/lesson-coverages/teacher-totals', { signal: controller.signal })
      .then((items) => {
        if (!controller.signal.aborted) {
          setError('')
          setTotals(items)
        }
      })
      .catch((failure: unknown) => { if (!controller.signal.aborted) reportError(failure) })
    return () => controller.abort()
  }, [term.id, changes, reportError, setError])

  return <details className="card section-lessons duty-panel">
    <summary>Öğretmenlerin Boş Ders Toplamları</summary>
    <p className="muted">Toplamlar, seçili dönemin kayıtlı günlük raporlarındaki atamalardan hesaplanır.
      Yeni atamalar rapor kaydedilince sayılır. Nöbet durumu yayımlanmış çizelgeye göre gösterilir.</p>
    {error && <p className="message error" role="alert">{error}</p>}
    {!totals && !error && <p role="status">Öğretmen listesi yükleniyor…</p>}
    {totals?.length === 0 && <p className="muted">Henüz öğretmen kaydı yok.</p>}
    {!!sortedTotals?.length && <>
      <div className="actions duty-total-tools">
        <label>Sırala
          <select value={sortOrder} onChange={(event) => setSortOrder(event.target.value)}>
            <option value="status">Nöbet Durumuna Göre</option>
            <option value="desc">Çoktan Aza</option>
            <option value="asc">Azdan Çoğa</option>
            <option value="name">Alfabetik</option>
          </select>
        </label>
      </div>
      <div className="table-scroll">
      <table aria-label="Öğretmenlerin boş ders görevlendirme sayıları">
        <thead><tr><th scope="col">Öğretmen</th><th scope="col">Boş Ders Toplamı</th><th scope="col">Nöbet Durumu</th></tr></thead>
        <tbody>{sortedTotals.map((item) => <tr key={item.teacher_id}>
          <th scope="row">{item.full_name}</th>
          <td>{item.assignments}</td>
          <td>{item.duty_status === 'on_roster' ? dutyStatusLabel.on_roster : <strong>{dutyStatusLabel[item.duty_status]}</strong>}</td>
        </tr>)}</tbody>
      </table>
      </div>
    </>}
  </details>
}

type DailyReport = { lesson_date: string; name: string; saved_at: string; lesson_count: number }

const reportTime = new Intl.DateTimeFormat('tr-TR', {
  dateStyle: 'short', timeStyle: 'short', timeZone: 'Europe/Istanbul',
})

function DailyCoverageReports({ term, onSessionExpired, onReportsChanged }: Props & {
  term: Term
  onReportsChanged: () => void
}) {
  const [date, setDate] = useState(() => {
    const today = dateInIstanbul()
    return today >= term.start_date && today <= term.end_date ? today : term.start_date
  })
  const [reports, setReports] = useState<DailyReport[] | null>(null)
  const [name, setName] = useState<string | null>(null)
  const [pending, setPending] = useState<'save' | 'delete' | null>(null)
  const [reload, setReload] = useState(0)
  const [notice, setNotice] = useState('')
  const { error, setError, reportError } = useRequestError(onSessionExpired)
  const path = '/api/terms/' + term.id + '/coverage-reports'
  const existing = reports?.find((report) => report.lesson_date === date)
  const reportName = name ?? existing?.name ?? ''

  useEffect(() => {
    const controller = new AbortController()
    void api<DailyReport[]>(path, { signal: controller.signal })
      .then((items) => { if (!controller.signal.aborted) setReports(items) })
      .catch((failure: unknown) => { if (!controller.signal.aborted) reportError(failure) })
    return () => controller.abort()
  }, [path, reload, reportError])

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!date || pending || !reports) return
    setPending('save')
    setError('')
    setNotice('')
    try {
      const report = await put<DailyReport>(path + '/' + date, { name: reportName })
      setReports((current) => [report, ...(current ?? []).filter((item) => item.lesson_date !== date)]
        .sort((first, second) => second.lesson_date.localeCompare(first.lesson_date)))
      setName(null)
      setNotice('Günlük rapor kaydedildi. Excel veya Word olarak indirebilirsiniz.')
      onReportsChanged()
    } catch (failure) {
      reportError(failure)
    } finally {
      setPending(null)
    }
  }

  async function download(report: DailyReport, format: 'xlsx' | 'docx') {
    setError('')
    try {
      await downloadFile(path + '/' + report.lesson_date + '/download?format=' + format)
    } catch (failure) {
      reportError(failure)
    }
  }

  async function deleteReport(report: DailyReport) {
    if (pending || !window.confirm(
      `"${report.name}" adlı ${formatSchoolDate(report.lesson_date)} raporu silinsin mi? Bu rapordaki atamalar toplamdan düşecek. Görevlendirme kayıtları korunacak.`,
    )) return
    setPending('delete')
    setError('')
    setNotice('')
    try {
      await remove(path + '/' + report.lesson_date + '?' + new URLSearchParams({ saved_at: report.saved_at }))
      setReports((current) => current?.filter((item) => item.lesson_date !== report.lesson_date) ?? [])
      if (date === report.lesson_date) setName(null)
      setNotice('Günlük rapor silindi.')
      onReportsChanged()
    } catch (failure) {
      if (failure instanceof HttpError && (failure.status === 404 || failure.status === 409)) {
        setReload((value) => value + 1)
        onReportsChanged()
      }
      reportError(failure)
    } finally {
      setPending(null)
    }
  }

  return (
    <section className="card section-lessons" aria-labelledby="coverage-reports-heading">
      <h2 id="coverage-reports-heading">Günlük Boş Ders Raporları</h2>
      <p className="muted">Tarihi seçip o günün boş derslerini kaydedin. Dosya adı boşsa tarih kullanılır.
        Aynı güne tekrar kaydedildiğinde rapor güncellenir.</p>
      <form onSubmit={(event) => void save(event)}>
        <div className="vacant-lesson-fields">
          <label>Rapor Tarihi
            <input type="date" value={date} min={term.start_date} max={term.end_date} required disabled={pending !== null}
              onChange={(event) => { setDate(event.target.value); setName(null); setNotice(''); setError('') }} />
          </label>
          <label>Dosya Adı (İsteğe Bağlı)
            <input type="text" value={reportName} maxLength={100} placeholder={date || 'Rapor tarihi'} disabled={pending !== null}
              onChange={(event) => setName(event.target.value)} />
          </label>
        </div>
        <div className="actions">
          <button className="primary" disabled={pending !== null || !reports || !date}>
            {pending === 'save' ? 'Kaydediliyor…' : existing ? 'Günlük Raporu Güncelle' : 'Günlük Raporu Kaydet'}
          </button>
        </div>
      </form>
      {error && <p role="alert" className="message error">{error}</p>}
      {notice && <p role="status" className="message success">{notice}</p>}
      {!reports && !error && <p role="status">Günlük raporlar yükleniyor…</p>}
      {reports?.length === 0 && <p className="muted">Henüz günlük rapor kaydedilmedi.</p>}
      {!!reports?.length && <div className="table-scroll coverage-list-scroll" role="region"
        aria-label="Kayıtlı günlük boş ders raporları" tabIndex={0}>
        <table aria-label="Günlük boş ders raporları">
          <thead><tr><th scope="col">Tarih</th><th scope="col">Dosya Adı</th><th scope="col">Ders Sayısı</th>
            <th scope="col">Son Kayıt</th><th scope="col">İşlemler</th></tr></thead>
          <tbody>{reports.map((report) => <tr key={report.lesson_date}>
            <th scope="row">{formatSchoolDate(report.lesson_date)}</th>
            <td>{report.name}</td><td>{report.lesson_count}</td><td>{reportTime.format(new Date(report.saved_at))}</td>
            <td><div className="actions">
              <button type="button" className="secondary" onClick={() => void download(report, 'xlsx')}>Excel</button>
              <button type="button" className="secondary" onClick={() => void download(report, 'docx')}>Word</button>
              <button type="button" className="secondary roster-danger" disabled={pending !== null}
                aria-label={formatSchoolDate(report.lesson_date) + ' günlük raporunu sil'}
                onClick={() => void deleteReport(report)}>Sil</button>
            </div></td>
          </tr>)}</tbody>
        </table>
      </div>}
    </section>
  )
}

function TermVacantLessons({ term, onSessionExpired }: Props & { term: Term }) {
  const [changes, setChanges] = useState(0)
  const [reportChanges, setReportChanges] = useState(0)
  const onChanged = () => setChanges((value) => value + 1)
  return (
    <>
      <ReportLesson term={term} changes={changes} onChanged={onChanged} onSessionExpired={onSessionExpired} />
      <CoverageList term={term} changes={changes} onChanged={onChanged} onSessionExpired={onSessionExpired} />
      <DailyCoverageReports term={term} onSessionExpired={onSessionExpired}
        onReportsChanged={() => setReportChanges((value) => value + 1)} />
      <TeacherCoverageTotals term={term} changes={reportChanges} onSessionExpired={onSessionExpired} />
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
      <WorkspaceHeading title="Boş Dersler">
        {term && terms && <label>Dönem
          <select value={term.id} onChange={(event) => setSelectedTerm(Number(event.target.value))}>
            {terms.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
        </label>}
      </WorkspaceHeading>
      {error ? <p className="message error" role="alert">{error}</p>
        : terms === null ? <p role="status">Dönemler yükleniyor…</p>
        : term ? <TermVacantLessons key={term.id} term={term} onSessionExpired={onSessionExpired} />
        : <p className="muted">Önce bir okul dönemi oluşturun.</p>}
    </main>
  )
}
