import { useState } from 'react'
import type { FormEvent } from 'react'
import { downloadFile, errorMessage, HttpError, uploadFile } from './api'
import type { TeacherCredentials } from './api'

type Preview = {
  file_sha256: string
  can_confirm: boolean
  rows: { number: number; values: string[]; errors: string[] }[]
}

const path = '/api/teachers/import-'

export default function TeacherAccountImport({ onSaved, onSessionExpired }: {
  onSaved: (accounts: TeacherCredentials[]) => void
  onSessionExpired: () => void
}) {
  const [file, setFile] = useState<File | null>(null)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const ready = preview?.rows.filter((row) => row.errors.length === 0) ?? []

  async function run(action: () => Promise<void>) {
    setPending(true)
    setError('')
    try {
      await action()
    } catch (failure) {
      if (failure instanceof HttpError && failure.status === 401) onSessionExpired()
      else setError(errorMessage(failure))
    } finally {
      setPending(false)
    }
  }

  function inspect(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!file) return
    setPreview(null)
    const data = new FormData()
    data.set('file', file)
    void run(async () => setPreview(await uploadFile<Preview>(path + 'preview', data)))
  }

  function clearFile() {
    setFile(null)
    setPreview(null)
    setError('')
  }

  function confirm() {
    if (!file || !preview?.can_confirm) return
    const data = new FormData()
    data.set('file', file)
    data.set('file_sha256', preview.file_sha256)
    data.set('valid_rows', ready.map((row) => row.number).join(','))
    void run(async () => {
      try {
        onSaved(await uploadFile<TeacherCredentials[]>(path + 'confirm', data))
        clearFile()
      } finally {
        setPreview(null)
      }
    })
  }

  return (
    <section className="card file-template-card">
      <h2>Excel'den Öğretmen Hesabı Aç</h2>
      <p>Nasıl doldurulacağını <strong>Örnek Öğretmenler</strong> sayfasında görebilirsiniz. Kendi listenizi
        <strong> Öğretmenler</strong> sayfasında 2. satırdan başlayarak yazın. Telefon isteğe bağlıdır.</p>
      <p>Örnek satırlar içe aktarılmaz. Bir dosyada en fazla 100 öğretmen eklenebilir. Uygulama parolaları oluşturur ve haftalık ders sınırını 30 saat olarak kaydeder.</p>
      <div><button className="secondary" type="button" disabled={pending}
        onClick={() => void run(() => downloadFile(path + 'template', 'ogretmen-listesi.xlsx'))}>Örnekli Excel Şablonunu İndir</button></div>
      <form onSubmit={inspect}>
        {file ? (
          <div>
            <span>Öğretmen listesi (.xlsx)</span>
            <div className="teacher-import-file">
              <span>{file.name}</span>
              <button className="secondary teacher-import-remove" type="button" disabled={pending}
                aria-label="Seçili Dosyayı Kaldır" onClick={clearFile}>×</button>
            </div>
          </div>
        ) : (
          <label>Öğretmen listesi (.xlsx)
            <input type="file" accept=".xlsx" required disabled={pending}
              onChange={(event) => {
                setPreview(null)
                setError('')
                setFile(event.target.files?.[0] ?? null)
              }} />
          </label>
        )}
        <div><button className="primary" disabled={pending || !file}>{pending ? 'İşleniyor…' : 'Önizle'}</button></div>
      </form>
      {error && <p className="message error" role="alert">{error}</p>}
      {preview && <>
        <p role="status">{ready.length} hazır · {preview.rows.length - ready.length} sorunlu satır</p>
        {ready.length !== preview.rows.length && <p className="muted">Onayladığınızda yalnızca hazır satırlar eklenir. Sorunlu satırları düzeltip ayrı bir dosyada yükleyebilirsiniz.</p>}
        <div className="table-scroll">
          <table>
            <thead><tr>{['Satır', 'Ad soyad', 'Branş', 'Kullanıcı adı', 'Hedef saat', 'Telefon', 'Kontrol'].map((title) =>
              <th scope="col" key={title}>{title}</th>)}</tr></thead>
            <tbody>{preview.rows.map((row) => <tr key={row.number}>
              <td>{row.number}</td>{row.values.map((value, index) => <td key={index}>{value || '—'}</td>)}
              <td>{row.errors.join(' ') || 'Hazır'}</td>
            </tr>)}</tbody>
          </table>
        </div>
        <div className="actions roster-footer"><button className="primary" type="button" disabled={pending || !preview.can_confirm}
          onClick={confirm}>Hesapları Oluştur ({ready.length})</button></div>
      </>}
    </section>
  )
}
