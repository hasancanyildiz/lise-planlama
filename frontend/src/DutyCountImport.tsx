import { useState } from 'react'
import { errorMessage, HttpError, uploadFile } from './api'

type ImportPreview = {
  ready: {
    row: number
    name: string
    places: { place_id: number; place_name: string; current: number; total: number }[]
  }[]
  issues: { row: number; name: string; message: string }[]
  review_token: string
}

export default function DutyCountImport({ path, onSessionExpired, onSaved }: {
  path: string
  onSessionExpired: () => void
  onSaved: () => Promise<void>
}) {
  const [file, setFile] = useState<File | null>(null)
  const [preview, setPreview] = useState<ImportPreview | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  async function upload(confirm: boolean) {
    if (!file || busy || (confirm && !preview?.ready.length)) return
    setBusy(true)
    setError('')
    setNotice('')
    const data = new FormData()
    data.set('file', file)
    try {
      if (confirm && preview) {
        data.set('review_token', preview.review_token)
        const result = await uploadFile<{ updated: number; skipped: number }>(path + '/import-confirm', data)
        setPreview(null)
        setNotice(`${result.updated} öğretmenin nöbet sayısı kaydedildi. ${result.skipped} satır atlandı.`)
        await onSaved()
      } else {
        setPreview(null)
        setPreview(await uploadFile<ImportPreview>(path + '/import-preview', data))
      }
    } catch (failure) {
      if (failure instanceof HttpError && failure.status === 401) onSessionExpired()
      else setError(errorMessage(failure))
    } finally {
      setBusy(false)
    }
  }

  return (
    <details className="roster-disclosure">
      <summary>Excel’den Nöbet Sayılarını Aktar</summary>
      <p className="muted">İlk satıra Adı Soyadı ve nöbet yeri başlıklarını yazın. ZEMİN, Zemin Kat olarak eşleştirilir.
        Uygulama toplamı yer sayılarına göre hesaplar. Boş hücreler mevcut sayıyı korur. Sıfırlamak için 0 yazın.</p>
      <p className="muted">Dosyadaki sayılar seçili dönemde ilgili yerin toplamı olur. Önizlemede sorunlu satırlar gösterilir ve kayıt sırasında atlanır.</p>
      <div className="actions">
        <label>Nöbet Sayıları Excel Dosyası (.xlsx)
          <input type="file" accept=".xlsx" disabled={busy} onChange={(event) => {
            setFile(event.target.files?.[0] ?? null)
            setPreview(null)
            setError('')
            setNotice('')
          }} />
        </label>
        <button className="secondary" type="button" disabled={!file || busy} onClick={() => void upload(false)}>Önizle</button>
      </div>
      {busy && <p role="status">Excel dosyası işleniyor…</p>}
      {error && <p className="message error" role="alert">{error}</p>}
      {notice && <p className="message success" role="status">{notice}</p>}
      {preview && <>
        <p role="status">{preview.ready.length} kayda hazır öğretmen · {preview.issues.length} sorunlu satır</p>
        {!!preview.ready.length && <details>
          <summary>Aktarılacak Sayıları Gör</summary>
          <ul>{preview.ready.map((entry) => <li key={entry.row}>
            <strong>{entry.name}</strong> · {entry.places.map((place) =>
              `${place.place_name} ${place.current} → ${place.total}`).join(' · ')}
          </li>)}</ul>
        </details>}
        {!!preview.issues.length && <details open={!preview.ready.length}>
          <summary>Sorunlu Satırları Gör ({preview.issues.length})</summary>
          <ul>{preview.issues.map((issue) => <li key={issue.row}>
            Satır {issue.row}{issue.name ? ' · ' + issue.name : ''} · {issue.message}
          </li>)}</ul>
        </details>}
        <button className="primary" type="button" disabled={busy || !preview.ready.length} onClick={() => void upload(true)}>
          {preview.issues.length ? 'Eşleşen Satırları Kaydet' : 'Nöbet Sayılarını Kaydet'}
        </button>
      </>}
    </details>
  )
}
