import { useState } from 'react'
import type { FormEvent } from 'react'
import { downloadFile, errorMessage, HttpError, uploadFile } from './api'

type PreviewRow = {
  sheet: string
  row: number
  action: string
  values: Record<string, string>
  errors: string[]
  previous_weekly_hours: number | null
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

const initialPreviewRows = 10

export default function SchoolDataImport({ termId, onImported, onSessionExpired }: {
  termId: number
  onImported: () => void
  onSessionExpired: () => void
}) {
  const [file, setFile] = useState<File | null>(null)
  const [preview, setPreview] = useState<ImportPreview | null>(null)
  const [approved, setApproved] = useState(false)
  const [importResult, setImportResult] = useState<ImportConfirmResponse | null>(null)
  const [pending, setPending] = useState(false)
  const [downloadMessage, setDownloadMessage] = useState('')
  const [downloadError, setDownloadError] = useState('')
  const [fileMessage, setFileMessage] = useState('')
  const [fileError, setFileError] = useState('')
  const [showAllRows, setShowAllRows] = useState(false)
  const rows = preview?.rows ?? []
  const invalidRows = rows.filter((row) => row.errors.length > 0)
  const validRows = rows.filter((row) => row.errors.length === 0)
  const orderedRows = [...invalidRows, ...validRows]
  const visibleRows = showAllRows ? orderedRows : orderedRows.slice(0, initialPreviewRows)
  const newSections = validRows.filter((row) => row.sheet === 'Subeler' && row.action === 'Yeni kayıt')
  const newLessons = validRows.filter((row) => row.sheet === 'Dersler' && row.action === 'Yeni kayıt')
  const hourChanges = validRows.filter((row) => row.previous_weekly_hours != null
    && row.previous_weekly_hours !== Number(row.values['Haftalık Saat']))

  function chooseFile(nextFile: File | null) {
    setFile(nextFile)
    setFileError('')
    setFileMessage('')
    setPreview(null)
    setShowAllRows(false)
    setApproved(false)
    setImportResult(null)
  }

  function handleError(cause: unknown) {
    if (cause instanceof HttpError && cause.status === 401) onSessionExpired()
    else setFileError(errorMessage(cause))
  }

  async function downloadTemplate() {
    setPending(true)
    setDownloadMessage('')
    setDownloadError('')
    try {
      await downloadFile('/api/files/import-template', 'bos-sube-ve-ders-sablonu.xlsx')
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
    if (!file) {
      setFileError('Excel dosyası seçin.')
      return
    }
    setPending(true)
    setPreview(null)
    setShowAllRows(false)
    setApproved(false)
    setImportResult(null)
    setFileMessage('')
    setFileError('')
    const data = new FormData()
    data.set('term_id', String(termId))
    data.set('sections_only', 'true')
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
    data.set('sections_only', 'true')
    data.set('approved', 'true')
    data.set('file_sha256', preview.file_sha256)
    data.set('data_fingerprint', preview.data_fingerprint)
    data.set('file', file)
    try {
      const result = await uploadFile<ImportConfirmResponse>('/api/files/import-confirm', data)
      setImportResult(result)
      if (result.status === 'review_required' && result.preview) {
        setPreview(result.preview)
        setShowAllRows(false)
        setApproved(false)
        setFileMessage(result.message)
      } else if (result.status === 'validation_failed' && result.preview) {
        setPreview(result.preview)
        setShowAllRows(false)
        setApproved(false)
        setFileError(result.message)
      } else {
        setFile(null)
        setPreview(null)
        setApproved(false)
        setFileMessage(result.message)
        onImported()
      }
    } catch (cause) {
      handleError(cause)
    } finally {
      setPending(false)
    }
  }

  return (
    <section className="card file-template-card" aria-labelledby="upload-heading">
      <h2 id="upload-heading">Excel'den Şube Ve Ders Yükle</h2>
      <div><button className="secondary" type="button" onClick={() => void downloadTemplate()} disabled={pending}>
        Boş Şube Ve Ders Şablonunu İndir
      </button></div>
      {downloadError && <p className="message error" role="alert">{downloadError}</p>}
      {downloadMessage && <p className="message success" role="status">{downloadMessage}</p>}
      <p>Şablonda tek bir şube için boş ders tablosu var. <strong>B1</strong> hücresine şube kodunu yazın ve dersleri listeleyin.
        Örneğin şube <strong>9-A</strong>, ders <strong>Matematik</strong>, haftalık ders saati (<strong>HDS</strong>) <strong>4</strong>.</p>
      <ul>
        <li>25 satırın tamamını doldurmanız gerekmez. Her ders için adını ve haftalık saatini yazın. Kullanmadığınız satırları boş bırakın.</li>
        <li>Birden fazla şubeyi tek dosyada yüklemek için her şubeye bir Excel sayfası kopyalayın ve <strong>B1</strong> hücresini değiştirin.
          Şubeler aynı sayfada alt altaysa her şube için <strong>Sınıf Kodu</strong> satırını ve ders tablosunun başlıklarını tekrarlayın.</li>
      </ul>
      <p className="muted">Eski sınıf programı raporlarını da yükleyebilirsiniz. Aktarımda şube, ders ve haftalık ders saati kullanılır.
        Öğretmen atamalarını Öğretmenler ekranından yapabilirsiniz.</p>
      <form onSubmit={(event) => void inspectFile(event)}>
        {file ? (
          <div>
            <span>Excel Çalışma Kitabı</span>
            <div className="teacher-import-file">
              <span>{file.name}</span>
              <button className="secondary teacher-import-remove" type="button" disabled={pending}
                aria-label="Seçili Dosyayı Kaldır" onClick={() => chooseFile(null)}>×</button>
            </div>
          </div>
        ) : (
          <label>Excel Çalışma Kitabı
            <input type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              disabled={pending} onChange={(event) => chooseFile(event.currentTarget.files?.[0] ?? null)} required />
            <small className="muted">Yalnızca .xlsx, en fazla 5 MB.</small>
          </label>
        )}
        <button className="primary" disabled={pending || !file}>
          {pending ? 'Dosya kontrol ediliyor…' : 'Dosyayı Doğrula Ve Önizle'}
        </button>
      </form>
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
              : 'Aktarım bekliyor. Aşağıdaki eksikleri ve hataları Excel’de düzeltip dosyayı yeniden önizleyin.'}
          </p>
          <dl className="file-preview-counts">
            <div><dt>Satır</dt><dd>{preview.counts.total}</dd></div>
            <div><dt>Geçerli</dt><dd>{preview.counts.valid}</dd></div>
            <div><dt>Hatalı</dt><dd>{preview.counts.invalid}</dd></div>
            <div><dt>Yeni Şube</dt><dd>{newSections.length}</dd></div>
            <div><dt>Yeni Ders</dt><dd>{newLessons.length}</dd></div>
            <div><dt>Saati Değişecek Ders</dt><dd>{hourChanges.length}</dd></div>
          </dl>
          {preview.issues.length > 0 && <ul className="file-preview-issues">
            {preview.issues.map((issue) => <li key={issue}>{issue}</li>)}
          </ul>}
          {rows.length > initialPreviewRows && <div className="actions roster-heading">
            <p className="muted">{rows.length} satırdan {visibleRows.length} tanesi gösteriliyor.</p>
            <button className="secondary" type="button" aria-expanded={showAllRows} aria-controls="school-import-preview-rows"
              onClick={() => setShowAllRows((all) => !all)}>
              {showAllRows ? 'İlk 10 Satırı Göster' : 'Tüm Satırları Göster'}
            </button>
          </div>}
          {rows.length > 0 && <div className="table-scroll file-preview-table" id="school-import-preview-rows">
            <table>
              <thead><tr><th>Sayfa / Satır</th><th>Şube Ve Ders</th><th>İşlem</th><th>Doğrulama Sonucu</th></tr></thead>
              <tbody>{visibleRows.map((row) => (
                <tr key={row.sheet + '-' + (row.values['Kaynak Sayfa'] ?? '') + '-' + row.row}>
                  <td>{row.values['Kaynak Sayfa'] ?? row.sheet} · {row.row}</td>
                  <td>{[row.values['Şube'], row.values['Ders']].filter(Boolean).join(' · ') || '—'}</td>
                  <td>{row.action}</td>
                  <td>
                    {row.errors.length > 0 && <ul className="file-preview-issues">
                      {row.errors.map((issue, index) => <li key={index}>{issue}</li>)}
                    </ul>}
                    {row.previous_weekly_hours != null && row.previous_weekly_hours !== Number(row.values['Haftalık Saat'])
                      && row.errors.length === 0 && <p>Haftalık saat {row.previous_weekly_hours} → {row.values['Haftalık Saat']}</p>}
                    <details>
                      <summary>Alanları Göster</summary>
                      <dl className="file-preview-values">
                        {Object.entries(row.values).map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{value || '—'}</dd></div>)}
                      </dl>
                    </details>
                  </td>
                </tr>
              ))}</tbody>
            </table>
          </div>}
          {preview.can_confirm && <div className="file-approval section-file-approval">
            <label className="checkbox-label">
              <input type="checkbox" checked={approved} onChange={(event) => setApproved(event.target.checked)} />
              Önizlemedeki kayıtları seçilen döneme ekleme ve güncelleme işlemini onaylıyorum.
            </label>
            <button className="primary" type="button" disabled={!approved || pending} onClick={() => void confirmImport()}>
              {pending ? 'İçe aktarılıyor…' : 'Onayla Ve İçe Aktar'}
            </button>
          </div>}
        </section>
      )}
    </section>
  )
}
