import { useCallback, useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { api, downloadFile, errorMessage, HttpError, uploadFile } from './api'
import type { Teacher } from './api'
import type { Term } from './calendarData'

type PreviewRow = {
  sheet: string
  row: number
  action: string
  values: Record<string, string>
  errors: string[]
}

type ImportPreview = {
  filename: string
  term_id: number
  file_sha256: string
  data_fingerprint: string
  can_confirm: boolean
  needs_review: boolean
  counts: { total: number; valid: number; invalid: number; new: number; updates: number; unchanged: number }
  issues: string[]
  rows: PreviewRow[]
}

type ImportConfirmResponse = {
  status: 'imported' | 'review_required' | 'validation_failed'
  message: string
  preview: ImportPreview | null
  counts: ImportPreview['counts'] | null
}

type TimetableImportPreview = {
  filename: string
  term_id: number
  file_sha256: string
  data_fingerprint: string
  can_confirm: boolean
  needs_review: boolean
  counts: { total: number; valid: number; invalid: number }
  issues: string[]
  rows: Array<{
    sheet: string
    row: number
    section: string
    weekday: string
    period: number
    lesson: string
    teacher: string
    errors: string[]
  }>
}

type TimetableImportResult = {
  status: 'imported' | 'review_required' | 'validation_failed'
  message: string
  preview: TimetableImportPreview | null
  revision: number | null
}

type ExportVersion = { version: number; draft_revision: number; published_at: string }
type ExportVersions = { term_id: number; term_name: string; duty: ExportVersion[]; timetable: ExportVersion[] }
type SectionOption = { id: number; term_id: number; name: string }
const NO_EXPORT_VERSIONS: ExportVersion[] = []

function TimetableImport({ terms, onSessionExpired }: {
  terms: Term[]
  onSessionExpired: () => void
}) {
  const [selectedTermId, setSelectedTermId] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const [preview, setPreview] = useState<TimetableImportPreview | null>(null)
  const [approved, setApproved] = useState(false)
  const [pending, setPending] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const termId = selectedTermId || String(terms[0]?.id ?? '')

  const handleError = useCallback((cause: unknown) => {
    if (cause instanceof HttpError && cause.status === 401) onSessionExpired()
    else setError(errorMessage(cause))
  }, [onSessionExpired])

  async function downloadTemplate() {
    if (!termId) return
    setPending(true)
    setError('')
    setMessage('')
    try {
      await downloadFile(`/api/files/timetable-template?term_id=${termId}`, `haftalik-program-sablonu-donem-${termId}.xlsx`)
      setMessage('Haftalık program şablonu indirildi.')
    } catch (cause) {
      handleError(cause)
    } finally {
      setPending(false)
    }
  }

  async function inspectFile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!file || !termId) return
    setPending(true)
    setError('')
    setMessage('')
    setPreview(null)
    setApproved(false)
    const data = new FormData()
    data.set('term_id', termId)
    data.set('file', file)
    try {
      setPreview(await uploadFile<TimetableImportPreview>('/api/files/timetable-import-preview', data))
    } catch (cause) {
      handleError(cause)
    } finally {
      setPending(false)
    }
  }

  async function confirmImport() {
    if (!file || !preview?.can_confirm || !approved) return
    setPending(true)
    setError('')
    setMessage('')
    const data = new FormData()
    data.set('term_id', String(preview.term_id))
    data.set('approved', 'true')
    data.set('file_sha256', preview.file_sha256)
    data.set('data_fingerprint', preview.data_fingerprint)
    data.set('file', file)
    try {
      const result = await uploadFile<TimetableImportResult>('/api/files/timetable-import-confirm', data)
      if (result.status === 'imported') {
        setMessage(`${result.message} Taslak revizyonu: ${result.revision}.`)
        setPreview(null)
        setApproved(false)
      } else {
        setPreview(result.preview)
        setApproved(false)
        if (result.status === 'review_required') setMessage(result.message)
        else setError(result.message)
      }
    } catch (cause) {
      handleError(cause)
    } finally {
      setPending(false)
    }
  }

  return (
    <section className="card file-template-card" aria-labelledby="timetable-import-heading">
      <h2 id="timetable-import-heading">Mevcut haftalık programı Excel’den aktar</h2>
      <p>Örnekteki gibi günlerin satır, ders saatlerinin sütun olduğu bir şablon indirin. Her şube için ayrı sayfa hazırlanır.</p>
      <ul>
        <li>Dolu hücreye uygulamadaki ders adını yazın. Öğretmen adı ekleyecekseniz <code>Ders Adı | Öğretmen Ad Soyad</code> biçimini kullanın.</li>
        <li>Boş ders saatlerini boş bırakın. Ders ve öğretmen adları mevcut okul kayıtları ve atamalarıyla eşleşmeli.</li>
        <li>Dosya önce doğrulanır. Onaylanırsa program yeni taslak olur; mevcut taslağın yerini alır, yayımlanmış sürümler korunur.</li>
      </ul>
      {terms.length === 0 ? <p className="muted">Önce okul dönemi oluşturun.</p> : <>
        <label>Dönem
          <select value={termId} onChange={(event) => {
            setSelectedTermId(event.target.value)
            setPreview(null)
            setApproved(false)
            setMessage('')
            setError('')
          }}>
            {terms.map((term) => <option key={term.id} value={term.id}>{term.name}</option>)}
          </select>
        </label>
        <button className="secondary" type="button" onClick={() => void downloadTemplate()} disabled={pending}>
          {pending ? 'Hazırlanıyor…' : 'Haftalık program Excel şablonunu indir'}
        </button>
        <form onSubmit={(event) => void inspectFile(event)}>
          <label>Program dosyası (.xlsx)
            <input type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              onChange={(event) => {
                setFile(event.currentTarget.files?.[0] ?? null)
                setPreview(null)
                setApproved(false)
              }} required />
            <small className="muted">En fazla 5 MB.</small>
          </label>
          <button className="primary" disabled={pending || !file || !termId}>
            {pending ? 'Program kontrol ediliyor…' : 'Programı doğrula ve önizle'}
          </button>
        </form>
      </>}
      {error && <p className="message error" role="alert">{error}</p>}
      {message && <p className="message success" role="status">{message}</p>}
      {preview && <section className="file-preview" aria-label="Program önizlemesi">
        <h3>Önizleme: {preview.filename}</h3>
        {preview.needs_review && <p className="message error">İlk önizlemeden sonra dosya veya okul verileri değişti. Güncel sonucu inceleyin.</p>}
        <p className={'message ' + (preview.can_confirm ? 'success' : 'error')}>
          {preview.can_confirm ? 'Program doğrulandı; henüz taslağa kaydedilmedi.' : 'Aktarım engellendi. Aşağıdaki sorunları düzeltip yeniden yükleyin.'}
        </p>
        <dl className="file-preview-counts">
          <div><dt>Dolu ders hücresi</dt><dd>{preview.counts.total}</dd></div>
          <div><dt>Geçerli</dt><dd>{preview.counts.valid}</dd></div>
          <div><dt>Hatalı</dt><dd>{preview.counts.invalid}</dd></div>
        </dl>
        {preview.issues.length > 0 && <ul className="file-preview-issues">{preview.issues.map((item) => <li key={item}>{item}</li>)}</ul>}
        {preview.rows.length > 0 && <div className="table-scroll file-preview-table">
          <table><thead><tr><th>Şube</th><th>Gün / saat</th><th>Ders</th><th>Öğretmen</th><th>Kontrol</th></tr></thead>
            <tbody>{preview.rows.map((row, index) => <tr key={`${row.sheet}-${row.row}-${row.period}-${index}`}>
              <td>{row.section}</td><td>{row.weekday} · {row.period}. ders</td><td>{row.lesson}</td><td>{row.teacher || '—'}</td>
              <td>{row.errors.length ? row.errors.join(' ') : 'Uygun'}</td>
            </tr>)}</tbody>
          </table>
        </div>}
        {preview.can_confirm && <div className="file-approval">
          <label className="checkbox-label"><input type="checkbox" checked={approved} onChange={(event) => setApproved(event.target.checked)} />
            Bu programı yeni ders taslağı olarak kaydetmeyi ve varsa mevcut taslağın üzerine yazmayı onaylıyorum.</label>
          <button className="primary" type="button" disabled={!approved || pending} onClick={() => void confirmImport()}>
            {pending ? 'Taslak kaydediliyor…' : 'Onayla ve taslak oluştur'}
          </button>
        </div>}
      </section>}
    </section>
  )
}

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
  const [termId, setTermId] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const [preview, setPreview] = useState<ImportPreview | null>(null)
  const [approved, setApproved] = useState(false)
  const [importResult, setImportResult] = useState<ImportConfirmResponse | null>(null)
  const [pending, setPending] = useState(false)
  const [downloadMessage, setDownloadMessage] = useState('')
  const [downloadError, setDownloadError] = useState('')
  const [fileMessage, setFileMessage] = useState('')
  const [fileError, setFileError] = useState('')

  const handleError = useCallback((cause: unknown) => {
    if (cause instanceof HttpError && cause.status === 401) onSessionExpired()
    else setFileError(errorMessage(cause))
  }, [onSessionExpired])

  useEffect(() => {
    const controller = new AbortController()
    void api<Term[]>('/api/terms', { signal: controller.signal })
      .then((data) => {
        setTerms(data)
        setTermId(data[0] ? String(data[0].id) : '')
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) handleError(cause)
      })
    return () => controller.abort()
  }, [handleError])

  async function downloadTemplate() {
    setPending(true)
    setDownloadMessage('')
    setDownloadError('')
    try {
      await downloadFile('/api/files/import-template', 'lise-planlama-veri-sablonu.xlsx')
      setDownloadMessage('Excel şablonu indirildi.')
    } catch (cause) {
      if (cause instanceof HttpError && cause.status === 401) onSessionExpired()
      setDownloadError(errorMessage(cause))
    } finally {
      setPending(false)
    }
  }

  async function inspectFile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!file || !termId) {
      setFileError('Dönem ve Excel dosyası seçin.')
      return
    }
    setPending(true)
    setPreview(null)
    setApproved(false)
    setImportResult(null)
    setFileMessage('')
    setFileError('')
    const data = new FormData()
    data.set('term_id', termId)
    data.set('file', file)
    try {
      setPreview(await uploadFile<ImportPreview>('/api/files/import-preview', data))
    } catch (cause) {
      handleError(cause)
    } finally {
      setPending(false)
    }
  }

  async function confirmImport() {
    if (!file || !preview?.can_confirm || !approved) return
    setPending(true)
    setFileError('')
    setFileMessage('')
    const data = new FormData()
    data.set('term_id', String(preview.term_id))
    data.set('approved', 'true')
    data.set('file_sha256', preview.file_sha256)
    data.set('data_fingerprint', preview.data_fingerprint)
    data.set('file', file)
    try {
      const result = await uploadFile<ImportConfirmResponse>('/api/files/import-confirm', data)
      setImportResult(result)
      if (result.status === 'review_required' && result.preview) {
        setPreview(result.preview)
        setApproved(false)
        setFileMessage(result.message)
      } else if (result.status === 'validation_failed' && result.preview) {
        setPreview(result.preview)
        setApproved(false)
        setFileError(result.message)
      } else {
        setPreview(null)
        setApproved(false)
        setFileMessage(result.message)
      }
    } catch (cause) {
      handleError(cause)
    } finally {
      setPending(false)
    }
  }

  return (
    <main className="workspace calendar" aria-labelledby="files-heading">
      <h1 id="files-heading">Dosyalar</h1>
      <section className="card file-template-card" aria-labelledby="template-heading">
        <h2 id="template-heading">Okul verisi Excel şablonu</h2>
        <p>Öğretmenleri, şubeleri ve şube derslerini tek çalışma kitabında hazırlayın.</p>
        <ul>
          <li><strong>Ogretmenler:</strong> ad soyad, branş, telefon, haftalık ders üst sınırı ve nöbet muafiyeti.</li>
          <li><strong>Subeler:</strong> dönem içindeki şube adları.</li>
          <li><strong>Dersler:</strong> şube, ders adı, haftalık saat, ders sınırları ve isteğe bağlı öğretmen.</li>
        </ul>
        <p className="muted">Kullanım notları ve örnekler dosyada bulunur. Yüklediğiniz dosyayı aşağıda doğrulayabilirsiniz; kayıtları içe aktarma ve onaylama ayrı bir sonraki adımda eklenecek.</p>
        {downloadError && <p className="message error" role="alert">{downloadError}</p>}
        {downloadMessage && <p className="message success" role="status">{downloadMessage}</p>}
        <button className="primary" type="button" onClick={() => void downloadTemplate()} disabled={pending}>
          {pending ? 'Hazırlanıyor…' : 'Excel şablonunu indir'}
        </button>
      </section>
      <TimetableImport terms={terms} onSessionExpired={onSessionExpired} />
      <section className="card file-template-card" aria-labelledby="upload-heading">
        <h2 id="upload-heading">Excel dosyasını doğrula</h2>
        <p>Dosya seçildiğinde şablon, alanlar ve satırlar kontrol edilir. Bu önizleme veritabanına kayıt yapmaz.</p>
        {terms.length === 0 ? (
          <p className="muted">Önce Okul takvimi bölümünden bir dönem oluşturun.</p>
        ) : (
          <form onSubmit={(event) => void inspectFile(event)}>
            <label>
              Okul dönemi
              <select value={termId} onChange={(event) => {
                setTermId(event.target.value)
                setPreview(null)
                setApproved(false)
                setImportResult(null)
              }} required>
                <option value="">Dönem seçin</option>
                {terms.map((term) => <option key={term.id} value={term.id}>{term.name}</option>)}
              </select>
            </label>
            <label>
              Excel çalışma kitabı
              <input type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                onChange={(event) => {
                  setFile(event.currentTarget.files?.[0] ?? null)
                  setPreview(null)
                  setApproved(false)
                  setImportResult(null)
                }} required />
              <small className="muted">Yalnızca .xlsx, en fazla 5 MB.</small>
            </label>
            <button className="primary" disabled={pending || !file || !termId}>
              {pending ? 'Dosya kontrol ediliyor…' : 'Dosyayı doğrula ve önizle'}
            </button>
          </form>
        )}
        {fileError && <p className="message error" role="alert">{fileError}</p>}
        {fileMessage && <p className="message success" role="status">{fileMessage}</p>}
        {importResult?.status === 'imported' && importResult.counts && <p className="muted">
          Yeni {importResult.counts.new}, güncellenen {importResult.counts.updates}, mevcut {importResult.counts.unchanged} satır.
        </p>}
        {preview && (
          <section className="file-preview" aria-labelledby="preview-heading">
            <h3 id="preview-heading">Önizleme: {preview.filename}</h3>
            {preview.needs_review && <p className="message error" role="alert">Okul verileri veya dosya ilk önizlemeden sonra değişmiş. Aşağıdaki güncel önizlemeyi inceleyip yeniden onaylayın.</p>}
            <p role={preview.can_confirm ? 'status' : 'alert'} className={'message ' + (preview.can_confirm ? 'success' : 'error')}>
              {preview.can_confirm
                ? preview.needs_review
                  ? 'Güncel önizleme kontrolleri geçti. Bu son bilgileri inceleyip tekrar onaylayın.'
                  : 'Kontroller geçti. Bu aşamada hiçbir kayıt kaydedilmedi.'
                : 'Hataları düzeltip dosyayı yeniden yükleyin. Bu aşamada hiçbir kayıt kaydedilmedi.'}
            </p>
            <dl className="file-preview-counts">
              <div><dt>Satır</dt><dd>{preview.counts.total}</dd></div>
              <div><dt>Geçerli</dt><dd>{preview.counts.valid}</dd></div>
              <div><dt>Hatalı</dt><dd>{preview.counts.invalid}</dd></div>
              <div><dt>Yeni</dt><dd>{preview.counts.new}</dd></div>
              <div><dt>Güncellenecek</dt><dd>{preview.counts.updates}</dd></div>
              <div><dt>Mevcut</dt><dd>{preview.counts.unchanged}</dd></div>
            </dl>
            {preview.issues.length > 0 && <ul className="file-preview-issues">
              {preview.issues.map((issue) => <li key={issue}>{issue}</li>)}
            </ul>}
            {preview.rows.length > 0 && <div className="table-scroll file-preview-table">
              <table>
                <thead><tr><th>Sayfa / Satır</th><th>İşlem</th><th>Veri ve doğrulama sonucu</th></tr></thead>
                <tbody>{preview.rows.map((row) => (
                  <tr key={row.sheet + '-' + row.row}>
                    <td>{row.sheet} · {row.row}</td>
                    <td>{row.action}</td>
                    <td>
                      <details>
                        <summary>{row.errors.length ? `${row.errors.length} hata` : 'Alanları göster'}</summary>
                        <dl className="file-preview-values">
                          {Object.entries(row.values).map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{value || '—'}</dd></div>)}
                        </dl>
                        {row.errors.length > 0 && <ul className="file-preview-issues">
                          {row.errors.map((issue) => <li key={issue}>{issue}</li>)}
                        </ul>}
                      </details>
                    </td>
                  </tr>
                ))}</tbody>
              </table>
            </div>}
            {preview.can_confirm && <div className="file-approval">
              <label className="checkbox-label">
                <input type="checkbox" checked={approved} onChange={(event) => setApproved(event.target.checked)} />
                Önizlemedeki kayıtları seçilen döneme ekleme ve güncelleme işlemini onaylıyorum.
              </label>
              <button className="primary" type="button" disabled={!approved || pending} onClick={() => void confirmImport()}>
                {pending ? 'İçe aktarılıyor…' : 'Onayla ve içe aktar'}
              </button>
            </div>}
          </section>
        )}
      </section>
      <ScheduleExports terms={terms} onSessionExpired={onSessionExpired} />
    </main>
  )
}
