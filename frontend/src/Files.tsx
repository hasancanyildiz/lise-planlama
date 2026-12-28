import WorkspaceHeading from './WorkspaceHeading'
import { useCallback, useEffect, useState } from 'react'
import { api, downloadFile, errorMessage, HttpError, remove } from './api'
import type { Teacher } from './api'
import type { Term } from './calendarData'
import { schoolToday } from './calendarData'

type ExportVersion = { version: number; draft_revision: number; published_at: string }
type TimetableVersion = ExportVersion & { has_coverages: boolean }
type ExportVersions = { term_id: number; term_name: string; duty: ExportVersion[]; timetable: TimetableVersion[] }
type SectionOption = { id: number; term_id: number; name: string }
const NO_EXPORT_VERSIONS: ExportVersion[] = []
const ALL_PROGRAMS = 'all'
const versionDate = new Intl.DateTimeFormat('tr-TR', {
  dateStyle: 'short', timeStyle: 'short', timeZone: 'Europe/Istanbul',
})

function ScheduleExports({ terms, onSessionExpired }: {
  terms: Term[]
  onSessionExpired: () => void
}) {
  const [selectedTermId, setSelectedTermId] = useState('')
  const [kind, setKind] = useState<'duty' | 'timetable'>('duty')
  const [view, setView] = useState<'school' | 'teacher' | 'section'>('school')
  const [targetId, setTargetId] = useState('')
  const [version, setVersion] = useState('')
  const [versions, setVersions] = useState<ExportVersions | null>(null)
  const [teachers, setTeachers] = useState<Teacher[]>([])
  const [sectionData, setSectionData] = useState<{ termId: number; rows: SectionOption[] } | null>(null)
  const [pending, setPending] = useState<'xlsx' | 'docx' | null>(null)
  const [versionAttempt, setVersionAttempt] = useState(0)
  const [deletingVersion, setDeletingVersion] = useState<number | null>(null)
  const [historyError, setHistoryError] = useState('')
  const [historyNotice, setHistoryNotice] = useState('')
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')

  const handleError = useCallback((cause: unknown) => {
    if (cause instanceof HttpError && cause.status === 401) onSessionExpired()
    else setError(errorMessage(cause))
  }, [onSessionExpired])

  const today = schoolToday()
  const termId = selectedTermId || String((terms.find((term) => term.start_date <= today && today <= term.end_date)
    ?? terms[0])?.id ?? '')

  useEffect(() => {
    if (!termId) return
    const controller = new AbortController()
    void api<ExportVersions>(`/api/terms/${termId}/exports/versions`, { signal: controller.signal })
      .then(setVersions).catch((cause: unknown) => { if (!controller.signal.aborted) handleError(cause) })
    return () => controller.abort()
  }, [handleError, termId, versionAttempt])

  useEffect(() => {
    if (!termId || kind !== 'timetable' || view === 'school') return
    const controller = new AbortController()
    const options = { signal: controller.signal }
    const request = view === 'teacher'
      ? api<Teacher[]>('/api/teachers', options).then(setTeachers)
      : api<SectionOption[]>(`/api/terms/${termId}/sections`, options)
        .then((rows) => setSectionData({ termId: Number(termId), rows }))
    void request.catch((cause: unknown) => { if (!controller.signal.aborted) handleError(cause) })
    return () => controller.abort()
  }, [handleError, kind, termId, versionAttempt, view])

  const currentVersions = versions?.term_id === Number(termId) ? versions : null
  const availableVersions = (kind === 'duty' ? currentVersions?.duty : currentVersions?.timetable)
    ?? NO_EXPORT_VERSIONS
  const selectedVersion = availableVersions.some((item) => String(item.version) === version)
    ? version
    : String(availableVersions[0]?.version ?? '')
  const sections = sectionData?.termId === Number(termId) ? sectionData.rows : []
  const activeTimetableVersion = currentVersions?.timetable[0]?.version

  const downloadDisabled = Boolean(pending || deletingVersion !== null || !selectedVersion
    || (kind === 'timetable' && view !== 'school' && !targetId))

  async function downloadSchedule(fileFormat: 'xlsx' | 'docx') {
    if (!termId || !selectedVersion) return
    if (kind === 'timetable' && view !== 'school' && !targetId) {
      setError('Programını indireceğiniz öğretmen veya şubeyi seçin.')
      return
    }
    setPending(fileFormat)
    setError('')
    setMessage('')
    const query = new URLSearchParams({ version: selectedVersion, format: fileFormat })
    const exportView = targetId === ALL_PROGRAMS && view !== 'school' ? `${view}s` : view
    if (kind === 'timetable') {
      query.set('view', exportView)
      if (view !== 'school' && targetId !== ALL_PROGRAMS) query.set('target_id', targetId)
    }
    const suffix = kind === 'duty' ? 'nobet' : `ders-programi-${exportView}`
    const path = `/api/terms/${termId}/exports/${kind}?${query.toString()}`
    try {
      await downloadFile(path, `${suffix}-term${termId}-v${selectedVersion}.${fileFormat}`)
      setMessage('Yayımlanmış çizelge indirildi.')
    } catch (cause) {
      handleError(cause)
    } finally {
      setPending(null)
    }
  }

  async function deleteVersion(item: TimetableVersion) {
    if (deletingVersion !== null || pending || !currentVersions || item.has_coverages
        || item.version === activeTimetableVersion) return
    if (!window.confirm(
      `${currentVersions.term_name} döneminin yayımlanmış ${item.version}. ders programı sürümü kalıcı olarak silinsin mi? Bu işlem geri alınamaz.`,
    )) return
    setDeletingVersion(item.version)
    setHistoryError('')
    setHistoryNotice('')
    try {
      await remove(`/api/terms/${termId}/timetable/publications/${item.version}`)
      setVersions((current) => current?.term_id === Number(termId)
        ? { ...current, timetable: current.timetable.filter((entry) => entry.version !== item.version) }
        : current)
      setVersion((selected) => selected === String(item.version) ? '' : selected)
      setHistoryNotice(`Sürüm ${item.version} silindi.`)
    } catch (cause) {
      if (cause instanceof HttpError && cause.status === 401) onSessionExpired()
      else setHistoryError(errorMessage(cause))
    } finally {
      setDeletingVersion(null)
    }
  }

  return (
    <section className="card file-template-card file-export-panel ledger-file-export" aria-labelledby="export-heading">
      <h2 id="export-heading">Yayımlanmış Çizelgeyi İndir</h2>
      <p>Nöbet veya ders programının yayımlanmış bir sürümünü Excel ya da yazdırılabilir Word belgesi olarak indirin.</p>
      {kind === 'duty' && <p className="muted">Nöbet çizelgesi haftalık tablo olarak iner. Excel’de her hafta ayrı çalışma sayfasında, Word’de ayrı sayfada başlar.</p>}
      {terms.length === 0 ? <p className="muted">Önce bir okul dönemi oluşturun.</p> : <>
        <div className="file-export-fields">
          <label>Dönem
            <select value={termId} disabled={deletingVersion !== null} onChange={(event) => {
              setSelectedTermId(event.target.value)
              setVersion('')
              setTargetId('')
              setError('')
              setMessage('')
              setHistoryError('')
              setHistoryNotice('')
            }}>
              {terms.map((term) => <option key={term.id} value={term.id}>{term.name}</option>)}
            </select>
          </label>
          <label>Çizelge türü
            <select value={kind} onChange={(event) => {
              setKind(event.target.value as 'duty' | 'timetable')
              setVersion('')
              setError('')
              setMessage('')
            }}>
              <option value="duty">Nöbet</option>
              <option value="timetable">Ders programı</option>
            </select>
          </label>
          {kind === 'timetable' && <label>Program görünümü
            <select value={view} onChange={(event) => { setView(event.target.value as typeof view); setTargetId('') }}>
              <option value="school">Tüm okul</option>
              <option value="teacher">Öğretmen</option>
              <option value="section">Şube</option>
            </select>
          </label>}
          {kind === 'timetable' && view === 'teacher' && <label>Öğretmen
            <select value={targetId} onChange={(event) => setTargetId(event.target.value)}>
              <option value="">Öğretmen seçin</option>
              <option value={ALL_PROGRAMS}>Tüm Öğretmenler</option>
              {teachers.map((teacher) => <option key={teacher.id} value={teacher.id}>{teacher.full_name} · {teacher.branch}</option>)}
            </select>
          </label>}
          {kind === 'timetable' && view === 'section' && <label>Şube
            <select value={targetId} onChange={(event) => setTargetId(event.target.value)}>
              <option value="">Şube seçin</option>
              <option value={ALL_PROGRAMS}>Tüm Şubeler</option>
              {sections.map((section) => <option key={section.id} value={section.id}>{section.name}</option>)}
            </select>
          </label>}
          <label>Yayımlanmış sürüm
            <select value={selectedVersion} onChange={(event) => setVersion(event.target.value)} disabled={!availableVersions.length}>
              {availableVersions.length === 0 && <option value="">
                {currentVersions ? 'Yayımlanmış sürüm yok' : error ? 'Sürümler yüklenemedi' : 'Sürümler yükleniyor…'}
              </option>}
              {availableVersions.map((item) => <option key={item.version} value={item.version}>
                Sürüm {item.version} · {versionDate.format(new Date(item.published_at))}
              </option>)}
            </select>
          </label>
        </div>
        {error && <p className="message error" role="alert">{error}</p>}
        {message && <p className="message success" role="status">{message}</p>}
        <div className="actions file-download-actions ledger-file-actions">
        <button className="primary" type="button" disabled={downloadDisabled} onClick={() => void downloadSchedule('xlsx')}>
          {pending === 'xlsx' ? 'Excel hazırlanıyor…' : 'Excel’i İndir'}
        </button>
        <button className="secondary" type="button" disabled={downloadDisabled} onClick={() => void downloadSchedule('docx')}>
          {pending === 'docx' ? 'Word hazırlanıyor…' : 'Word’ü İndir'}
        </button>
        {!currentVersions && !error && <p className="muted" role="status">Yayımlanmış sürümler yükleniyor…</p>}
        {error && <button className="secondary" type="button" onClick={() => {
          setError('')
          setVersionAttempt((value) => value + 1)
        }}>Tekrar Dene</button>}
        {currentVersions && !availableVersions.length && <p className="muted" id="file-download-unavailable">
          Bu dönemde seçili çizelgenin yayımlanmış sürümü yok.
        </p>}
        </div>
        {currentVersions && <details className="roster-disclosure timetable-issues">
          <summary>Yayımlanmış Ders Programları ({currentVersions.timetable.length})</summary>
          {historyError && <p className="message error" role="alert">{historyError}</p>}
          {historyNotice && <p className="message success" role="status">{historyNotice}</p>}
          {currentVersions.timetable.length ? <div className="table-scroll">
            <table>
              <thead><tr><th scope="col">Sürüm</th><th scope="col">Yayım Tarihi</th><th scope="col">Durum</th><th scope="col">İşlem</th></tr></thead>
              <tbody>{currentVersions.timetable.map((item) => {
                const live = item.version === activeTimetableVersion
                return <tr key={item.version}>
                  <td>Sürüm {item.version}</td>
                  <td>{versionDate.format(new Date(item.published_at))}</td>
                  <td>{live ? 'Yayında' : 'Eski Sürüm'}</td>
                  <td>{live ? '—' : item.has_coverages ? 'Bağlı boş ders kayıtları var' :
                    <button type="button" className="secondary roster-danger" disabled={Boolean(pending) || deletingVersion !== null}
                      aria-label={`Sürüm ${item.version} kaydını sil`}
                      onClick={() => void deleteVersion(item)}>{deletingVersion === item.version ? 'Siliniyor…' : 'Sürümü Sil'}</button>}
                  </td>
                </tr>
              })}</tbody>
            </table>
          </div> : <p className="muted">Bu dönemde yayımlanmış ders programı yok.</p>}
        </details>}
      </>}
    </section>
  )
}

export default function Files({ onSessionExpired }: { onSessionExpired: () => void }) {
  const [terms, setTerms] = useState<Term[] | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    const controller = new AbortController()
    void api<Term[]>('/api/terms', { signal: controller.signal })
      .then(setTerms)
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return
        if (cause instanceof HttpError && cause.status === 401) onSessionExpired()
        else setError(errorMessage(cause))
      })
    return () => controller.abort()
  }, [onSessionExpired])

  return (
    <main className="workspace calendar ledger-workspace ledger-planning ledger-files" aria-labelledby="files-heading">
      <WorkspaceHeading title="Dosyalar" id="files-heading" />
      {error && <p className="message error" role="alert">{error}</p>}
      {terms ? <ScheduleExports terms={terms} onSessionExpired={onSessionExpired} />
        : !error && <p role="status">Okul dönemleri yükleniyor…</p>}
    </main>
  )
}
