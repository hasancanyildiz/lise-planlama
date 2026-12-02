import { useState } from 'react'
import type { FormEvent } from 'react'
import { downloadFile, errorMessage, HttpError, uploadFile } from './api'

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
    setApproved(false)
    setImportResult(null)
    setFileMessage('')
    setFileError('')
    const data = new FormData()
    data.set('term_id', String(termId))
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
      <h2 id="upload-heading">Excel'den şube ve ders yükle</h2>
      <div><button className="secondary" type="button" onClick={() => void downloadTemplate()} disabled={pending}>
        Boş şube ve ders şablonunu indir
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
      <p className="muted">Sınıf programı raporundan şube, ders ve haftalık ders saati aktarılır. Rapordaki öğretmen adları önizlemede gösterilir. Atamaları Öğretmenler ekranından yapabilirsiniz.</p>
      <form onSubmit={(event) => void inspectFile(event)}>
        <label>
          Excel çalışma kitabı
          <input type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            disabled={pending}
            onChange={(event) => {
              setFile(event.currentTarget.files?.[0] ?? null)
                setFileError('')
                setFileMessage('')
              setPreview(null)
              setApproved(false)
              setImportResult(null)
            }} required />
          <small className="muted">Yalnızca .xlsx, en fazla 5 MB.</small>
        </label>
        <button className="primary" disabled={pending || !file}>
          {pending ? 'Dosya kontrol ediliyor…' : 'Dosyayı doğrula ve önizle'}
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
                <tr key={(row.values['Kaynak Sayfa'] ?? row.sheet) + '-' + row.row}>
                  <td>{row.values['Kaynak Sayfa'] ?? row.sheet} · {row.row}</td>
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
  )
}
