import { useState } from 'react'
import type { FormEvent } from 'react'
import { downloadFile, errorMessage, HttpError, uploadFile } from './api'
import type { LessonSlot } from './calendarData'
import { TimetableGrid } from './TimetableWeek'

type Preview = {
  teachers: string[]
  sections: string[]
  slots: LessonSlot[]
  lessons: { section: string; code: string; name: string; slot_id: number; teachers: string[] }[]
  issues: string[]
  warnings: string[]
  can_confirm: boolean
  review_token: string
  changed_assignments: number
  replacing_draft: boolean
  needs_section_data: boolean
}

export default function TeacherTimetableImport({ termId, onSessionExpired, onOpenSections, onSaved }: {
  termId: number
  onSessionExpired: () => void
  onOpenSections: () => void
  onSaved: () => void
}) {
  const [file, setFile] = useState<File | null>(null)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [showAllWarnings, setShowAllWarnings] = useState(false)
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const [saving, setSaving] = useState(false)
  const [downloading, setDownloading] = useState(false)
  const [savedRevision, setSavedRevision] = useState<number | null>(null)
  const [applyAdjustments, setApplyAdjustments] = useState(false)
  const [view, setView] = useState<'teacher' | 'section'>('teacher')
  const [selected, setSelected] = useState('')

  async function inspect(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!file || !termId) return
    const data = new FormData()
    data.set('file', file)
    data.set('term_id', String(termId))
    data.set('apply_adjustments', String(applyAdjustments))
    setPending(true)
    setError('')
    setPreview(null)
    setShowAllWarnings(false)
    setSavedRevision(null)
    try {
      setPreview(await uploadFile<Preview>('/api/teachers/timetable-report-preview', data))
      setSelected('')
    } catch (failure) {
      if (failure instanceof HttpError && failure.status === 401) onSessionExpired()
      else setError(errorMessage(failure))
    } finally {
      setPending(false)
    }
  }

  async function downloadTemplate() {
    if (!termId) return
    setDownloading(true)
    setError('')
    try {
      await downloadFile('/api/teachers/timetable-report-template?term_id=' + termId, 'bos-ogretmen-programi.xlsx')
    } catch (failure) {
      if (failure instanceof HttpError && failure.status === 401) onSessionExpired()
      else setError(errorMessage(failure))
    } finally {
      setDownloading(false)
    }
  }

  async function confirmImport() {
    if (!file || !preview?.can_confirm || saving) return
    const message = preview.replacing_draft
      ? 'Bu program mevcut ders taslağının yerini alacak. Devam edilsin mi?'
      : 'Öğretmen atamaları ve ders programı taslak olarak kaydedilsin mi?'
    if (!window.confirm(message)) return
    const data = new FormData()
    data.set('term_id', String(termId))
    data.set('file', file)
    data.set('review_token', preview.review_token)
    data.set('approved', 'true')
    data.set('apply_adjustments', String(applyAdjustments))
    setSaving(true)
    setError('')
    try {
      const result = await uploadFile<{ revision: number }>('/api/teachers/timetable-report-confirm', data)
      setSavedRevision(result.revision)
      onSaved()
    } catch (failure) {
      if (failure instanceof HttpError && failure.status === 401) onSessionExpired()
      else {
        setError(errorMessage(failure))
        if (failure instanceof HttpError && failure.status === 409) setPreview(null)
      }
    } finally {
      setSaving(false)
    }
  }

  const options = preview ? (view === 'teacher' ? preview.teachers : preview.sections) : []
  const active = options.includes(selected) ? selected : options[0]
  const bySlot = new Map<number, { slot_id: number; lesson_name: string; detail: string }>()
  for (const item of preview?.lessons ?? []) {
    if (view === 'teacher' ? !item.teachers.includes(active) : item.section !== active) continue
    const existing = bySlot.get(item.slot_id)
    const detail = view === 'teacher' ? item.section : item.teachers.join(', ')
    bySlot.set(item.slot_id, {
      slot_id: item.slot_id,
      lesson_name: existing ? existing.lesson_name + ' / ' + item.name : item.name,
      detail: existing ? existing.detail + ' / ' + detail : detail,
    })
  }

  return (
    <details className="card file-template-card roster-disclosure">
      <summary>Öğretmen Ders Programını Excel’den Aktar</summary>
      <p>Okulun raporunu yükleyin. Öğretmen ve şube tablolarını kontrol ettikten sonra taslak olarak kaydedin.</p>
      <form onSubmit={(event) => void inspect(event)}>
        <button className="secondary" type="button" disabled={!termId || pending || saving || downloading}
          onClick={() => void downloadTemplate()}>
          {downloading ? 'Şablon hazırlanıyor…' : 'Boş 5×8 Excel şablonunu indir'}
        </button>
        <p className="muted">Şablonda tek boş tablo var. Öğretmenin adını C3 hücresine, dersleri <code>9-A | Matematik</code> biçiminde yazın.
          Birden fazla öğretmen için Excel sayfasını kopyalayın.</p>
        <p className="muted">.xlsx dosyalarını ve .XLS adıyla indirilen .xlsx biçimindeki okul raporlarını yükleyebilirsiniz.</p>
        <label>Öğretmen ders programı (.xlsx veya .xls)
          <input type="file" accept=".xlsx,.xls" required disabled={pending || saving} onChange={(event) => {
            setFile(event.currentTarget.files?.[0] ?? null)
            setPreview(null)
            setSavedRevision(null)
          }} />
        </label>
        <label className="checkbox-label">
          <input type="checkbox" checked={applyAdjustments} disabled={pending || saving} onChange={(event) => {
            setApplyAdjustments(event.target.checked)
            setPreview(null)
            setSavedRevision(null)
          }} />
          Onaylarken rapora göre ders sınırlarını artır ve rapor dışında kalan boş şubeleri çöp kutusuna taşı
        </label>
        <button className="primary" disabled={pending || saving || !termId || !file}>
          {pending ? 'Rapor okunuyor…' : 'Programı önizle'}
        </button>
      </form>
      {error && <p className="message error" role="alert">{error}</p>}
      {preview && <>
        <p role="status">{preview.teachers.length} öğretmen · {preview.sections.length} şube · {preview.lessons.length} şube ders hücresi.</p>
        {!preview.can_confirm && <p className="message error" role="alert">
          Taslağı kaydetmek için önizlemedeki sorunları giderip programı tekrar önizleyin.
        </p>}
        {preview.needs_section_data && <div className="actions">
          <button className="secondary" type="button" onClick={onOpenSections}>Şubeler Ve Derslere Git</button>
        </div>}
        {preview.warnings.length > 0 && <>
          <ul id="teacher-report-warnings">
            {(showAllWarnings ? preview.warnings : preview.warnings.slice(0, 5)).map((warning, index) =>
              <li key={index}>{warning}</li>)}
          </ul>
          {preview.warnings.length > 5 && <div>
            <button type="button" className="secondary" aria-expanded={showAllWarnings} aria-controls="teacher-report-warnings"
              onClick={() => setShowAllWarnings((show) => !show)}>
              {showAllWarnings ? 'İlk 5 Kaydı Göster' : 'Tüm Kayıtları Göster (' + preview.warnings.length + ')'}
            </button>
          </div>}
        </>}
        {preview.issues.length > 0 && <details>
          <summary>{preview.issues.length} Eşleşme Veya Rapor Kontrolü</summary>
          <ul>{preview.issues.map((issue, index) => <li key={index}>{issue}</li>)}</ul>
        </details>}
        <label>Görünüm<select value={view} onChange={(event) => {
          setView(event.target.value === 'teacher' ? 'teacher' : 'section')
          setSelected('')
        }}>
          <option value="teacher">Öğretmen</option>
          <option value="section">Şube</option>
        </select></label>
        <label>{view === 'teacher' ? 'Öğretmen' : 'Şube'}
          <select value={active ?? ''} onChange={(event) => setSelected(event.target.value)}>
            {options.map((name) => <option key={name}>{name}</option>)}
          </select>
        </label>
        {active && <TimetableGrid slots={preview.slots} lessons={[...bySlot.values()]} label={active + ' haftalık programı'} />}
        {savedRevision !== null
          ? <p className="message success" role="status">Taslak kaydedildi (revizyon {savedRevision}). Ders programı ekranından inceleyip yayımlayabilirsin.</p>
          : preview.can_confirm && <div>
            <p>{preview.changed_assignments} dersin öğretmen ataması değişecek. {preview.replacing_draft && 'Mevcut taslak güncellenecek.'}</p>
            <button className="primary" type="button" disabled={saving} onClick={() => void confirmImport()}>
              {saving ? 'Taslak kaydediliyor…' : 'Onayla Ve Taslak Oluştur'}
            </button>
          </div>}
      </>}
    </details>
  )
}
