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
type DayProps = TermProps & { date: string }
type CoverageRecord = {
  absence_reason: string | null
  absence_note: string | null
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
type Candidate = {
  teacher_id: number; full_name: string; place_name: string | null
  previous_assignments: number; assignments_on_date: number
}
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

function dateAfter(date: string, days: number): string {
  const value = new Date(date + 'T00:00:00Z')
  value.setUTCDate(value.getUTCDate() + days)
  return value.toISOString().slice(0, 10)
}

function useRequestError(onSessionExpired: () => void) {
  const [error, setError] = useState('')
  const reportError = useCallback((failure: unknown) => {
    if (failure instanceof HttpError && failure.status === 401) onSessionExpired()
    else setError(errorMessage(failure))
  }, [onSessionExpired])
  return { error, setError, reportError }
}

type AssignTeacher = (teacherId: number, selection: AssignmentSelection, continueToNext: boolean) => Promise<void>

function CoverageDutyCandidates({ path, pending, onAssign, onSessionExpired, hasNext,
  headingId = 'coverage-duty-candidates-heading', reassign = false }: Props & {
  path: string
  pending: boolean
  headingId?: string
  reassign?: boolean
  hasNext: boolean
  onAssign: AssignTeacher
}) {
  const [result, setResult] = useState<DutyCandidates | null>(null)
  const [refresh, setRefresh] = useState(0)
  const [teacherId, setTeacherId] = useState<number | null>(null)
  const [search, setSearch] = useState('')
  const { error, setError, reportError } = useRequestError(onSessionExpired)
  const loading = result === null && !error
  const manual = result?.candidates.length === 0
  const candidates = (manual ? result.manual_candidates : result?.candidates) ?? []
  const visible = candidates.filter((teacher) => teacher.full_name.toLocaleLowerCase('tr').includes(search.trim().toLocaleLowerCase('tr')))
  const selected = visible.find((teacher) => teacher.teacher_id === teacherId)

  useEffect(() => {
    const controller = new AbortController()
    void api<DutyCandidates>(path, { signal: controller.signal })
      .then((next) => {
        setResult(next)
        setTeacherId((next.candidates[0] ?? next.manual_candidates[0])?.teacher_id ?? null)
      })
      .catch((failure: unknown) => { if (!controller.signal.aborted) reportError(failure) })
    return () => controller.abort()
  }, [path, refresh, reportError])

  async function assign(continueToNext: boolean) {
    if (!selected || pending) return
    setError('')
    try {
      await onAssign(selected.teacher_id, manual ? 'manual' : 'duty', continueToNext)
    } catch (failure) {
      reportError(failure)
    }
  }

  return (
    <section className="section-lessons timetable-issues" aria-labelledby={headingId}>
      <h3 id={headingId}>{reassign ? 'Yeni Öğretmen Seç' : 'Uygun Öğretmenler'}</h3>
      {loading && <p role="status">Yayımlanmış nöbet ve ders programı kontrol ediliyor…</p>}
      {error && <p className="message error" role="alert">{error}</p>}
      {result?.message && <p className="message warning" role="status">{result.message}</p>}
      {result && !candidates.length && <p className="muted">Bu kayıt için atanabilecek öğretmen bulunamadı.</p>}
      {candidates.length > 0 && (
        <form onSubmit={(event) => { event.preventDefault(); void assign(false) }}>
          <fieldset className="calendar-day" disabled={pending}>
            <legend>{manual ? 'Elle Atama' : 'Uygun Nöbetçiler'} · {candidates.length} aday</legend>
            <p className="muted">Önce dönem toplamı, eşitlikte bu tarihteki görevlendirme sayısı az olanlar sıralanır. Kaydedilmiş günlük rapor beklenmeden mevcut atamalar sayılır.</p>
            {candidates.length > 6 && <label>Aday Ara<input type="search" value={search}
              onChange={(event) => setSearch(event.target.value)} /></label>}
            {visible.length === 0 && <p className="muted" role="status">Aramayla eşleşen aday yok.</p>}
            <ul className="coverage-candidate-list">
              {visible.map((teacher) => (
                <li key={teacher.teacher_id}>
                  <label className="checkbox-label">
                    <input type="radio" name="coverage-teacher" checked={teacherId === teacher.teacher_id}
                      onChange={() => setTeacherId(teacher.teacher_id)} />
                    <span>
                      <strong>{teacher.full_name}</strong>{teacher.place_name && ' · ' + teacher.place_name}
                      {teacher === candidates[0] && <span className="ui-status ui-status-success coverage-recommended">Önerilen</span>}
                      <small className="coverage-candidate-count muted">Dönemde {teacher.previous_assignments} görev · Bu tarihte {teacher.assignments_on_date} görev</small>
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          </fieldset>
          <div className="actions roster-footer">
            {hasNext && <button className="secondary" type="button" disabled={pending || !selected}
              onClick={() => void assign(true)}>Ata Ve Sonrakine Geç</button>}
            <button className="primary" disabled={pending || !selected}>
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
          setSearch('')
          setRefresh((value) => value + 1)
        }}>Adayları Yenile</button>
      </div>
    </section>
  )
}

function ReportLesson({ term, date, changes, onChanged, onSessionExpired }: DayProps) {
  const [teachers, setTeachers] = useState<Teacher[] | null>(null)
  const [teacherId, setTeacherId] = useState<number | null>(null)
  const [options, setOptions] = useState<Options | null>(null)
  const [refresh, setRefresh] = useState(0)
  const [pending, setPending] = useState(false)
  const [notice, setNotice] = useState('')
  const { error, setError, reportError } = useRequestError(onSessionExpired)
  const path = '/api/terms/' + term.id + '/lesson-coverages'
  const loading = Boolean(date && teacherId !== null && options === null && !error)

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
        ...Object.fromEntries(new FormData(event.currentTarget)),
        lesson_date: date, timetable_version: options.timetable_version, teacher_id: teacherId,
      })
      setTeacherId(null)
      setOptions(null)
      setNotice(result.created > 0
        ? result.created + ' ders günlük listeye eklendi.'
        : 'Bu öğretmenin dersleri günlük listede zaten kayıtlı.')
      onChanged()
    } catch (failure) {
      if (failure instanceof HttpError && failure.status === 409) setRefresh((value) => value + 1)
      reportError(failure)
    } finally {
      setPending(false)
    }
  }

  return (
    <section className="card section-lessons vacant-entry-card" aria-labelledby="report-lesson-heading">
      <h2 id="report-lesson-heading">İzinli Öğretmen Ekle</h2>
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
        </div>
        {loading && <p role="status">Öğretmenin yayımlanmış dersleri yükleniyor…</p>}
        {error && <p className="message error" role="alert">{error}</p>}
        {notice && <p className="message success" role="status">{notice}</p>}
        {options && !options.lessons.length && <p className="muted">Bu öğretmenin seçili tarihte yayımlanmış dersi yok.</p>}
        {!!options?.lessons.length && <>
          <AbsenceFields key={teacherId} />
          <small className="muted">Neden ve açıklama yalnızca bu öğretmenin yeni eklenen derslerine uygulanır.</small>
          <div className="table-scroll">
            <table aria-label="İzinli öğretmenin günlük dersleri">
              <thead><tr>
                <th scope="col">Ders Saati</th><th scope="col">Şube</th><th scope="col">Ders</th>
                <th scope="col">Durum</th>
              </tr></thead>
              <tbody>{options.lessons.map((lesson) => (
                <tr key={lesson.section_id + ':' + lesson.slot_id}>
                  <th scope="row">
                    {lesson.period_number}. ders · {lesson.start_time.slice(0, 5)}–{lesson.end_time.slice(0, 5)}
                  </th>
                  <td>{lesson.section_name}</td><td>{lesson.lesson_name}</td>
                  <td>{lesson.assigned_teacher_name ?? (lesson.status ? statusLabel[lesson.status] : 'Henüz bildirilmedi')}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
          <div className="actions">
            <button className="primary" disabled={pending}>
              {pending ? 'İşlem Sürüyor…' : 'Öğretmeni Güne Ekle'}
            </button>
          </div>
        </>}
      </form>
    </section>
  )
}

const reasons = ['Raporlu', 'İzinli', 'Görevli', 'Toplantı', 'Hizmet içi eğitim', 'Geç gelme', 'Erken ayrılma', 'Diğer']

function AbsenceFields({ record }: { record?: CoverageRecord }) {
  return (
    <div className="absence-fields">
      <label>Boş Ders Nedeni
        <select name="absence_reason" required defaultValue={record?.absence_reason ?? ''}>
          <option value="">Neden seçin</option>
          {reasons.map(reason => <option key={reason}>{reason}</option>)}
        </select>
      </label>
      <label>Açıklama (İsteğe Bağlı)
        <textarea name="absence_note" rows={2} maxLength={500} defaultValue={record?.absence_note ?? ''} />
        <small className="muted">En fazla 500 karakter. Tanı veya özel sağlık bilgisi yazmayın.</small>
      </label>
    </div>
  )
}

function CoverageEditDialog({ record, path, pending, hasNext, onAssign, onClose, onSessionExpired }: Props & {
  record: CoverageRecord
  path: string
  pending: boolean
  hasNext: boolean
  onAssign: AssignTeacher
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
        headingId="coverage-edit-candidates-heading" reassign={reassign} pending={pending} hasNext={hasNext}
        onAssign={onAssign} onSessionExpired={onSessionExpired} />
      <div className="actions roster-footer"><button className="secondary" type="button" disabled={pending} onClick={onClose}>Vazgeç</button></div>
    </dialog>
  )
}

function CoverageList({ term, date, changes, onChanged, onSessionExpired }: DayProps) {
  const [rows, setRows] = useState<CoverageRecord[] | null>(null)
  const [deleted, setDeleted] = useState<CoverageRecord[]>([])
  const [undoIds, setUndoIds] = useState<number[]>([])
  const [filter, setFilter] = useState<CoverageStatus | ''>('')
  const [absence, setAbsence] = useState<CoverageRecord | null>(null)
  const [editing, setEditing] = useState<CoverageRecord | null>(null)
  const [pending, setPending] = useState(false)
  const [notice, setNotice] = useState('')
  const { error, setError, reportError } = useRequestError(onSessionExpired)
  const path = '/api/terms/' + term.id + '/lesson-coverages'
  const dayQuery = '?' + new URLSearchParams({ lesson_date: date })
  const visible = rows?.filter((row) => !filter || row.status === filter)
  const waiting = rows?.filter((row) => row.status === 'pending') ?? []
  const editingIndex = waiting.findIndex((row) => row.id === editing?.id)
  const nextWaiting = editingIndex >= 0 && waiting.length > 1 ? waiting[(editingIndex + 1) % waiting.length] : null

  useEffect(() => {
    const controller = new AbortController()
    const options = { signal: controller.signal }
    void Promise.all([api<CoverageRecord[]>(path + dayQuery, options), api<CoverageRecord[]>(path + dayQuery + '&deleted=true', options)])
      .then(([active, removed]) => {
        if (controller.signal.aborted) return
        setRows(active)
        setDeleted(removed)
      })
      .catch((failure: unknown) => { if (!controller.signal.aborted) reportError(failure) })
    return () => controller.abort()
  }, [path, dayQuery, changes, reportError])

  function saved(record: CoverageRecord, message: string) {
    setRows((current) => current?.map((row) => row.id === record.id ? record : row) ?? null)
    setNotice(message)
    onChanged()
  }

  async function saveAbsence(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!absence || pending) return
    setPending(true)
    setError('')
    setNotice('')
    try {
      const result = await put<CoverageRecord>(path + '/' + absence.id + '/absence', {
        ...Object.fromEntries(new FormData(event.currentTarget)), revision: absence.revision,
      })
      setAbsence(null)
      saved(result, 'Boş ders nedeni ve açıklama güncellendi.')
    } catch (failure) {
      reportError(failure)
    } finally {
      setPending(false)
    }
  }

  async function assign(row: CoverageRecord, teacherId: number, selection: AssignmentSelection, continueToNext: boolean) {
    setPending(true)
    try {
      const result = await put<CoverageRecord>(path + '/' + row.id + '/assignment', {
        teacher_id: teacherId, selection, revision: row.revision,
      })
      saved(result, `${result.assigned_teacher_name ?? 'Öğretmen'} · ${row.section_name} ${row.lesson_name} dersine atandı.`)
      setEditing(continueToNext ? nextWaiting : null)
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
      : formatSchoolDate(date) + ' gününün tüm boş ders kayıtları çöp kutusuna taşınsın mı?'
    if (!window.confirm(prompt)) return
    void changeTrash(async () => {
      let ids: number[]
      if (row) {
        await remove(path + '/' + row.id + '?revision=' + row.revision)
        ids = [row.id]
      } else {
        ids = await api<number[]>(path + dayQuery, { method: 'DELETE', headers: { 'X-Lise-Request': '1' } })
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
    if (!window.confirm('Seçili günün çöp kutusundaki kayıtlar kalıcı olarak silinsin mi? Bu işlem geri alınamaz.')) return
    void changeTrash(async () => {
      const removed = await api<number[]>(path + '/trash' + dayQuery, { method: 'DELETE', headers: { 'X-Lise-Request': '1' } })
      const ids = new Set(removed)
      setDeleted((current) => current.filter((row) => !ids.has(row.id)))
      setUndoIds((current) => current.filter((id) => !ids.has(id)))
      setNotice(removed.length ? removed.length + ' kayıt kalıcı olarak silindi.' : 'Çöp kutusu zaten boş.')
    })
  }

  return (
    <section className="card section-lessons vacant-coverage-card" aria-labelledby="coverage-list-heading">
      <h2 id="coverage-list-heading">Günün Görevlendirmeleri</h2>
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
          onClick={() => deleteRecord()}>Günün Kayıtlarını Sil</button>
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
            <thead><tr><th scope="col">Ders Saati</th><th scope="col">Şube Ve Ders</th><th scope="col">İzinli Öğretmen</th>
              <th scope="col">Görevlendirilen Öğretmen</th>
              <th scope="col">Durum</th><th scope="col">İşlem</th></tr></thead>
            <tbody>
              {visible.map((row) => (
                <tr key={row.id}>
                  <th scope="row">{row.period_number}. ders · {row.start_time.slice(0, 5)}–{row.end_time.slice(0, 5)}</th>
                  <td>{row.section_name} · {row.lesson_name}</td>
                  <td>{row.original_teacher_name}
                    <div><small>{row.absence_reason ?? 'Belirtilmemiş'}</small></div>
                    {row.absence_note && <details>
                      <summary>Açıklama</summary>
                      <p className="absence-note">{row.absence_note}</p>
                    </details>}
                    {row.status !== 'cancelled' && <button type="button" className="text-button"
                      disabled={pending} onClick={() => {
                        setError('')
                        setNotice('')
                        setAbsence(row)
                      }}>Nedeni Düzenle</button>}
                  </td>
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
                    <button className="text-button roster-danger" type="button" disabled={pending}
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
      {absence && (
        <dialog ref={node => { if (node && !node.open) node.showModal() }} className="card coverage-edit"
          aria-labelledby="absence-heading" onCancel={event => { event.preventDefault(); if (!pending) setAbsence(null) }}>
          <h2 id="absence-heading">Boş Ders Nedenini Düzenle</h2>
          <p>{absence.original_teacher_name} · {absence.section_name} · {absence.period_number}. ders</p>
          <form onSubmit={saveAbsence}>
            <AbsenceFields record={absence} />
            {error && <p className="message error" role="alert">{error}</p>}
            <div className="actions">
              <button className="secondary" type="button" disabled={pending} onClick={() => setAbsence(null)}>Vazgeç</button>
              <button className="primary" disabled={pending}>Kaydet</button>
            </div>
          </form>
        </dialog>
      )}
      {editing && (
        <CoverageEditDialog key={editing.id} record={editing} path={path + '/' + editing.id} pending={pending}
          hasNext={Boolean(nextWaiting)} onAssign={(teacherId, selection, continueToNext) => assign(editing, teacherId, selection, continueToNext)}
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
type ReportDay = { report: DailyReport | null; has_lessons: boolean; needs_update: boolean }

const reportTime = new Intl.DateTimeFormat('tr-TR', {
  dateStyle: 'short', timeStyle: 'short', timeZone: 'Europe/Istanbul',
})

function DailyCoverageReport({ term, date, changes, onSessionExpired, onReportsChanged }: Omit<DayProps, 'onChanged'> & {
  onReportsChanged: () => void
}) {
  const [day, setDay] = useState<ReportDay | null>(null)
  const [name, setName] = useState<string | null>(null)
  const [pending, setPending] = useState<'save' | 'delete' | null>(null)
  const [reload, setReload] = useState(0)
  const [notice, setNotice] = useState('')
  const { error, setError, reportError } = useRequestError(onSessionExpired)
  const [includeNotes, setIncludeNotes] = useState(false)
  const path = '/api/terms/' + term.id + '/coverage-reports/' + date
  const saved = day?.report
  const reportName = name ?? saved?.name ?? ''

  useEffect(() => {
    const controller = new AbortController()
    void api<ReportDay>(path, { signal: controller.signal })
      .then((result) => { if (!controller.signal.aborted) setDay(result) })
      .catch((failure: unknown) => { if (!controller.signal.aborted) reportError(failure) })
    return () => controller.abort()
  }, [path, changes, reload, reportError])

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending || (!day?.has_lessons && !saved)) return
    setPending('save')
    setError('')
    setNotice('')
    try {
      const report = await put<DailyReport>(path, { name: reportName })
      setDay({ report, has_lessons: report.lesson_count > 0, needs_update: false })
      setName(null)
      setNotice(saved ? 'Gün güncellendi.' : 'Gün kaydedildi.')
      setReload((value) => value + 1)
      onReportsChanged()
    } catch (failure) {
      reportError(failure)
    } finally {
      setPending(null)
    }
  }

  async function download(format: 'xlsx' | 'docx') {
    setError('')
    try {
      await downloadFile(path + '/download?format=' + format + (includeNotes ? '&include_notes=true' : ''))
    } catch (failure) {
      reportError(failure)
    }
  }

  async function deleteReport(report: DailyReport) {
    if (pending || !window.confirm(
      `"${report.name}" adlı ${formatSchoolDate(date)} raporu silinsin mi? Bu rapordaki atamalar toplamdan düşecek. Görevlendirme kayıtları korunacak.`,
    )) return
    setPending('delete')
    setError('')
    setNotice('')
    try {
      await remove(path + '?' + new URLSearchParams({ saved_at: report.saved_at }))
      setDay((current) => current && { ...current, report: null, needs_update: false })
      setName(null)
      setIncludeNotes(false)
      setNotice('Günlük rapor silindi.')
      setReload((value) => value + 1)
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
    <section className="card section-lessons vacant-report-card" aria-labelledby="coverage-reports-heading">
      <h2 id="coverage-reports-heading">Günlük Boş Ders Raporu</h2>
      <p className="muted">Günü kaydettiğinizde mazeret bilgileri rapora eklenir ve öğretmen toplamları güncellenir. Excel ve Word çıktılarında boş ders nedeni her zaman yer alır.</p>
      {!day && !error && <p role="status">Günlük rapor yükleniyor…</p>}
      {day && !day.has_lessons && !saved && <p className="muted">Raporu kaydetmek için önce güne boş ders ekleyin.</p>}
      {day?.needs_update && <p className="message warning" role="status">Rapor güncelleme bekliyor. Excel ve Word son kaydedilen raporu indirir.</p>}
      {saved && <p className="muted">Son kayıt {reportTime.format(new Date(saved.saved_at))} · {saved.lesson_count} ders</p>}
      <form onSubmit={(event) => void save(event)}>
        <div className="vacant-lesson-fields">
          <label>Dosya Adı (İsteğe Bağlı)
            <input type="text" value={reportName} maxLength={100} placeholder={date} disabled={pending !== null}
              onChange={(event) => setName(event.target.value)} />
          </label>
        </div>
        {saved && <label className="report-note-choice">
          <input type="checkbox" checked={includeNotes} onChange={event => setIncludeNotes(event.target.checked)} />
          Açıklamaları da Excel ve Word çıktılarına ekle
        </label>}
        <div className="actions">
          <button className="primary" disabled={pending !== null || (!day?.has_lessons && !saved)}>
            {pending === 'save' ? 'Kaydediliyor…' : saved ? 'Günü Güncelle' : 'Günü Kaydet'}
          </button>
          {saved && <>
            <button type="button" className="secondary" disabled={pending !== null}
              onClick={() => void download('xlsx')}>Excel</button>
            <button type="button" className="secondary" disabled={pending !== null}
              onClick={() => void download('docx')}>Word</button>
            <button type="button" className="secondary roster-danger" disabled={pending !== null}
              onClick={() => void deleteReport(saved)}>Raporu Sil</button>
          </>}
        </div>
      </form>
      {error && <p role="alert" className="message error">{error}</p>}
      {notice && <p role="status" className="message success">{notice}</p>}
    </section>
  )
}

function TermVacantLessons({ term, onSessionExpired }: Props & { term: Term }) {
  const [date, setDate] = useState(() => {
    const today = dateInIstanbul()
    return today >= term.start_date && today <= term.end_date ? today : term.start_date
  })
  const [changes, setChanges] = useState(0)
  const [reportChanges, setReportChanges] = useState(0)
  const onChanged = () => setChanges((value) => value + 1)

  function selectDate(next: string) {
    if (next >= term.start_date && next <= term.end_date) setDate(next)
  }

  return (
    <>
      <section className="card section-lessons vacant-day-card" aria-label="Boş Ders Günü">
        <h2>İşlem Tarihi</h2>
        <div className="actions coverage-list-tools vacant-day-toolbar">
          <button type="button" className="secondary" disabled={date <= term.start_date}
            onClick={() => selectDate(dateAfter(date, -1))}>Önceki Gün</button>
          <label>Gün
            <input type="date" value={date} min={term.start_date} max={term.end_date} required
              onChange={(event) => selectDate(event.target.value)} />
          </label>
          <button type="button" className="secondary" disabled={date >= term.end_date}
            onClick={() => selectDate(dateAfter(date, 1))}>Sonraki Gün</button>
        </div>
      </section>
      <ReportLesson key={'report-' + date} term={term} date={date} changes={changes}
        onChanged={onChanged} onSessionExpired={onSessionExpired} />
      <CoverageList key={'list-' + date} term={term} date={date} changes={changes}
        onChanged={onChanged} onSessionExpired={onSessionExpired} />
      <DailyCoverageReport key={'save-' + date} term={term} date={date} changes={changes}
        onSessionExpired={onSessionExpired} onReportsChanged={() => setReportChanges((value) => value + 1)} />
      <TeacherCoverageTotals term={term} changes={reportChanges} onSessionExpired={onSessionExpired} />
    </>
  )
}

export default function VacantLessons({ onSessionExpired, preferredTermId }: Props & { preferredTermId: number | null }) {
  const [terms, setTerms] = useState<Term[] | null>(null)
  const [selectedTerm, setSelectedTerm] = useState(preferredTermId)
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
    <main className="workspace calendar ledger-workspace ledger-planning">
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
