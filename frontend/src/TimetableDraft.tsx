import { useCallback, useEffect, useState } from 'react'
import { api, errorMessage, HttpError, post, put } from './api'
import { weekdays } from './calendarData'
import type { LessonSlot } from './calendarData'
import TimetableWeek from './TimetableWeek'
import type { TimetablePlacement } from './TimetableWeek'
import TimetableEdit from './TimetableEdit'
import type { TimetableChange } from './TimetableEdit'
import TimetablePublication from './TimetablePublication'

type UnmetPreference = {
  kind: 'preferred_slot' | 'preferred_day_off'
  teacher_id: number
  teacher_name: string
  weekday: number
  period_number: number | null
}

type Draft = {
  generated_at: string
  edited_at: string | null
  revision: number
  slots: LessonSlot[]
  placements: TimetablePlacement[]
  unmet_preferences: UnmetPreference[]
  teacher_gaps: number
  section_gaps: number
  optimal: boolean
}

const generatedDate = new Intl.DateTimeFormat('tr-TR', {
  dateStyle: 'short', timeStyle: 'short', timeZone: 'Europe/Istanbul',
})

export default function TimetableDraft({ termId, ready, onSessionExpired }: {
  termId: number
  ready: boolean
  onSessionExpired: () => void
}) {
  const [draft, setDraft] = useState<Draft | null>(null)
  const [loading, setLoading] = useState(true)
  const [generating, setGenerating] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [editing, setEditing] = useState<TimetablePlacement | null>(null)
  const [savingEdit, setSavingEdit] = useState(false)
  const [editError, setEditError] = useState('')
  const path = '/api/terms/' + termId + '/timetable/draft'

  const reportError = useCallback((failure: unknown) => {
    if (failure instanceof HttpError && failure.status === 401) onSessionExpired()
    else setError(errorMessage(failure))
  }, [onSessionExpired])

  useEffect(() => {
    const controller = new AbortController()
    void api<Draft | null>(path, { signal: controller.signal })
      .then(setDraft)
      .catch((failure: unknown) => { if (!controller.signal.aborted) reportError(failure) })
      .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [path, reportError])

  async function generate() {
    setGenerating(true)
    setError('')
    setNotice('')
    try {
      setDraft(await post<Draft>(path))
      setNotice('Haftalık ders programı taslağı kaydedildi.')
    } catch (failure) {
      reportError(failure)
    } finally {
      setGenerating(false)
    }
  }

  async function saveEdit(change: TimetableChange) {
    if (!draft) return
    setSavingEdit(true)
    setEditError('')
    try {
      setDraft(await put<Draft>(path + '/placements', { ...change, revision: draft.revision }))
      setEditing(null)
      setNotice(change.operation === 'move' ? 'Ders yeni saatine taşındı.' : 'Derslerin saatleri takas edildi.')
    } catch (failure) {
      if (failure instanceof HttpError && failure.status === 401) onSessionExpired()
      else setEditError(errorMessage(failure))
    } finally {
      setSavingEdit(false)
    }
  }

  return (
    <section className="card section-lessons" aria-labelledby="timetable-draft-heading">
      <h2 id="timetable-draft-heading">Haftalık ders taslağı</h2>
      <div>
        <button className="primary" type="button" disabled={loading || generating || savingEdit || !ready}
          onClick={() => void generate()}>
          {generating ? 'Taslak hazırlanıyor…' : draft ? 'Taslağı yeniden üret' : 'Ders taslağı üret'}
        </button>
      </div>
      {loading && <p role="status">Kayıtlı taslak kontrol ediliyor…</p>}
      {generating && <p role="status">Zorunlu kurallar, öğretmen tercihleri ve ders boşlukları değerlendiriliyor…</p>}
      {error && <p className="message error timetable-draft-error" role="alert">{error}</p>}
      {notice && <p className="message success" role="status">{notice}</p>}
      {draft && (
        <>
          <p className="muted">Son üretim {generatedDate.format(new Date(draft.generated_at))}</p>
          {draft.edited_at
            ? <p className="muted">Son düzenleme {generatedDate.format(new Date(draft.edited_at))}</p>
            : !draft.optimal && <p className="muted">Arama süresi içinde bulunan en iyi geçerli taslak gösteriliyor.</p>}
          <dl className="timetable-counts">
            <div><dt>Yerleşen ders saati</dt><dd>{draft.placements.length}</dd></div>
            <div><dt>Öğretmen boşlukları</dt><dd>{draft.teacher_gaps}</dd></div>
            <div><dt>Şube boşlukları</dt><dd>{draft.section_gaps}</dd></div>
            <div><dt>Karşılanamayan tercihler</dt><dd>{draft.unmet_preferences.length}</dd></div>
          </dl>
          <TimetableWeek slots={draft.slots} placements={draft.placements} editDisabled={!ready || generating || savingEdit}
            onEdit={(item) => { setEditing(item); setEditError(''); setNotice('') }} />
          {editing && <TimetableEdit source={editing} slots={draft.slots} placements={draft.placements}
            pending={savingEdit} error={editError} onClose={() => setEditing(null)}
            onSave={(change) => void saveEdit(change)} />}
          {draft.unmet_preferences.length > 0 && (
            <section className="timetable-issues">
              <h3>Karşılanamayan öğretmen tercihleri</h3>
              <ul>
                {draft.unmet_preferences.map((item) => (
                  <li key={item.teacher_id + '/' + item.weekday + '/' + (item.period_number ?? 'day')}>
                    {item.teacher_name} · {weekdays[item.weekday - 1]} · {item.kind === 'preferred_day_off'
                      ? 'Boş gün isteği' : item.period_number + '. ders saati tercihi'}
                  </li>
                ))}
              </ul>
            </section>
          )}
          <TimetablePublication termId={termId} revision={draft.revision}
            disabled={!ready || generating || savingEdit} onSessionExpired={onSessionExpired} />
        </>
      )}
    </section>
  )
}
