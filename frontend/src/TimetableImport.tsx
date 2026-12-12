import { useCallback, useState } from 'react'
import type { FormEvent } from 'react'
import { downloadFile, errorMessage, HttpError, uploadFile } from './api'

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

export default function TimetableImport({ termId, onSessionExpired, onImported }: {
  termId: number
  onSessionExpired: () => void
  onImported: () => void
}) {
  const [file, setFile] = useState<File | null>(null)
  const [preview, setPreview] = useState<TimetableImportPreview | null>(null)
  const [approved, setApproved] = useState(false)
  const [pending, setPending] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')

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
    data.set('term_id', String(termId))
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
        onImported()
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
      <p>Excel dosyasında her şube için doldurulacak bir haftalık tablo ve bir <strong>Örnek Program</strong> sayfası var.</p>
      <p><strong>Şube adı sol üstteki B1 hücresinde hazır yazılıdır.</strong> Örneğin A1’de <code>Şube</code>,
        hemen sağındaki B1’de <code>9-A</code> yazar. Dersleri aynı sayfada gün ve ders saatinin kesiştiği hücrelere girin.</p>
      <ul>
        <li>Örneğin 9-A sayfasında <strong>Pazartesi → 1. ders</strong> hücresine <code>Matematik</code> yazın. Öğretmen adıyla birlikte bir örnek <code>Matematik | Ayşe Yılmaz</code>.</li>
        <li>Ders ve öğretmen adlarını uygulamadaki kayıtlardan alın. Ders yoksa hücreyi boş bırakın. <strong>Örnek Program</strong> sayfası aktarımda atlanır.</li>
        <li>Dosya önce doğrulanır. Onaylanırsa program yeni taslak olur; mevcut taslağın yerini alır, yayımlanmış sürümler korunur.</li>
      </ul>
      <button className="secondary" type="button" onClick={() => void downloadTemplate()} disabled={pending}>
        {pending ? 'Hazırlanıyor…' : 'Örnekli haftalık program Excel dosyasını indir'}
      </button>
      <form onSubmit={(event) => void inspectFile(event)}>
        <label>Program dosyası (.xlsx)
          <input type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            disabled={pending}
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
