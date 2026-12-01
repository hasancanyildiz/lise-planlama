import { useCallback, useEffect, useState } from 'react'
import { api, downloadFile, errorMessage, HttpError } from './api'
import type { Teacher } from './api'
import type { Term } from './calendarData'

type ExportVersion = { version: number; draft_revision: number; published_at: string }
type ExportVersions = { term_id: number; term_name: string; duty: ExportVersion[]; timetable: ExportVersion[] }
type SectionOption = { id: number; term_id: number; name: string }
const NO_EXPORT_VERSIONS: ExportVersion[] = []

function ScheduleExports({ terms, onSessionExpired }: {
  terms: Term[]
  onSessionExpired: () => void
}) {
  const [selectedTermId, setSelectedTermId] = useState('')
  const [kind, setKind] = useState<'duty' | 'timetable'>('duty')
  const [fileFormat, setFileFormat] = useState<'xlsx' | 'docx'>('xlsx')
  const [view, setView] = useState<'school' | 'teacher' | 'section'>('school')
  const [targetId, setTargetId] = useState('')
  const [version, setVersion] = useState('')
  const [versions, setVersions] = useState<ExportVersions | null>(null)
  const [teachers, setTeachers] = useState<Teacher[]>([])
  const [sectionData, setSectionData] = useState<{ termId: number; rows: SectionOption[] } | null>(null)
  const [pending, setPending] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')

  const handleError = useCallback((cause: unknown) => {
    if (cause instanceof HttpError && cause.status === 401) onSessionExpired()
    else setError(errorMessage(cause))
  }, [onSessionExpired])

  const termId = selectedTermId || String(terms[0]?.id ?? '')

  useEffect(() => {
    if (!termId) return
    const controller = new AbortController()
    void Promise.all([
      api<ExportVersions>(`/api/terms/${termId}/exports/versions`, { signal: controller.signal }),
      api<Teacher[]>('/api/teachers', { signal: controller.signal }),
      api<SectionOption[]>(`/api/terms/${termId}/sections`, { signal: controller.signal }),
    ]).then(([meta, teacherRows, sectionRows]) => {
      setVersions(meta)
      setTeachers(teacherRows)
      setSectionData({ termId: Number(termId), rows: sectionRows })
    }).catch((cause: unknown) => {
      if (!controller.signal.aborted) handleError(cause)
    })
    return () => controller.abort()
  }, [handleError, termId])

  const currentVersions = versions?.term_id === Number(termId) ? versions : null
  const availableVersions = (kind === 'duty' ? currentVersions?.duty : currentVersions?.timetable)
    ?? NO_EXPORT_VERSIONS
  const selectedVersion = availableVersions.some((item) => String(item.version) === version)
    ? version
    : String(availableVersions[0]?.version ?? '')
  const sections = sectionData?.termId === Number(termId) ? sectionData.rows : []

  async function downloadSchedule() {
    if (!termId || !selectedVersion) return
    if (kind === 'timetable' && view !== 'school' && !targetId) {
      setError('Programını indireceğiniz öğretmen veya şubeyi seçin.')
      return
    }
    setPending(true)
    setError('')
    setMessage('')
    const query = new URLSearchParams({ version: selectedVersion, format: fileFormat })
    if (kind === 'timetable') {
      query.set('view', view)
      if (view !== 'school') query.set('target_id', targetId)
    }
    const suffix = kind === 'duty' ? 'nobet' : `ders-programi-${view}`
    const path = `/api/terms/${termId}/exports/${kind}?${query.toString()}`
    try {
      await downloadFile(path, `${suffix}-term${termId}-v${selectedVersion}.${fileFormat}`)
      setMessage('Yayımlanmış çizelge indirildi.')
    } catch (cause) {
      handleError(cause)
    } finally {
      setPending(false)
    }
  }

  return (
    <section className="card file-template-card" aria-labelledby="export-heading">
      <h2 id="export-heading">Yayımlanmış çizelgeyi indir</h2>
      <p>Nöbet veya ders programının yayımlanmış bir sürümünü Excel ya da yazdırılabilir Word belgesi olarak indirin.</p>
      {terms.length === 0 ? <p className="muted">Önce bir okul dönemi oluşturun.</p> : <>
        <div className="file-export-fields">
          <label>Dönem
            <select value={termId} onChange={(event) => {
              setSelectedTermId(event.target.value)
              setVersion('')
              setTargetId('')
            }}>
              {terms.map((term) => <option key={term.id} value={term.id}>{term.name}</option>)}
            </select>
          </label>
          <label>Çizelge türü
            <select value={kind} onChange={(event) => {
              setKind(event.target.value as 'duty' | 'timetable')
              setVersion('')
            }}>
              <option value="duty">Nöbet</option>
              <option value="timetable">Ders programı</option>
            </select>
          </label>
          <label>Dosya biçimi
            <select value={fileFormat} onChange={(event) => setFileFormat(event.target.value as 'xlsx' | 'docx')}>
              <option value="xlsx">Excel (.xlsx)</option>
              <option value="docx">Word (.docx)</option>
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
              {teachers.map((teacher) => <option key={teacher.id} value={teacher.id}>{teacher.full_name} · {teacher.branch}</option>)}
            </select>
          </label>}
          {kind === 'timetable' && view === 'section' && <label>Şube
            <select value={targetId} onChange={(event) => setTargetId(event.target.value)}>
              <option value="">Şube seçin</option>
              {sections.map((section) => <option key={section.id} value={section.id}>{section.name}</option>)}
            </select>
          </label>}
          <label>Yayımlanmış sürüm
            <select value={selectedVersion} onChange={(event) => setVersion(event.target.value)} disabled={!availableVersions.length}>
              {availableVersions.length === 0 && <option value="">Yayımlanmış sürüm yok</option>}
              {availableVersions.map((item) => <option key={item.version} value={item.version}>
                Sürüm {item.version} · {new Date(item.published_at).toLocaleString('tr-TR')}
              </option>)}
            </select>
          </label>
        </div>
        {error && <p className="message error" role="alert">{error}</p>}
        {message && <p className="message success" role="status">{message}</p>}
        <button className="primary" type="button" onClick={() => void downloadSchedule()}
          disabled={pending || !currentVersions || !availableVersions.length || (kind === 'timetable' && view !== 'school' && !targetId)}>
          {pending ? 'Dosya hazırlanıyor…' : 'Çizelgeyi indir'}
        </button>
      </>}
    </section>
  )
}

export default function Files({ onSessionExpired }: { onSessionExpired: () => void }) {
  const [terms, setTerms] = useState<Term[]>([])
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
    <main className="workspace calendar" aria-labelledby="files-heading">
      <h1 id="files-heading">Dosyalar</h1>
      {error && <p className="message error" role="alert">{error}</p>}
      <ScheduleExports terms={terms} onSessionExpired={onSessionExpired} />
    </main>
  )
}
