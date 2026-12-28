import { useCallback, useEffect, useState } from 'react'
import { api, errorMessage, HttpError, post, put, remove } from './api'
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
  manual?: boolean
  remaining_hours?: number | null
  fixed_placements?: [number, number][]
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

type InvalidPlacement = {
  lesson_id: number
  slot_id: number
  label: string
  reason: string
  kind: 'lesson' | 'calendar' | 'assignment' | 'availability'
}

type GenerationReadiness = {
  teacher_count: number
  missing_teachers: string[]
  invalid_placements: InvalidPlacement[]
  automatic_conflicts: InvalidPlacement[]
  validation_issue: string | null
}

const conflictTitles: Record<InvalidPlacement['kind'], string> = {
  lesson: 'Ders veya şube değişti',
  calendar: 'Ders saati değişti',
  assignment: 'Öğretmen ataması değişti',
  availability: 'Öğretmen uygun değil',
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
  const [deleting, setDeleting] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [editing, setEditing] = useState<{ item: TimetablePlacement; targets?: LessonSlot[] } | null>(null)
  const [savingEdit, setSavingEdit] = useState(false)
  const [editError, setEditError] = useState('')
  const [readiness, setReadiness] = useState<GenerationReadiness | null>(null)
  const [refresh, setRefresh] = useState(0)
  const path = '/api/terms/' + termId + '/timetable/draft'
  const blocked = !readiness || readiness.missing_teachers.length > 0 || readiness.invalid_placements.length > 0
  const busy = loading || generating || savingEdit || deleting
  const fixedConflicts = readiness?.invalid_placements ?? []
  const automaticConflicts = readiness?.automatic_conflicts ?? []
  const conflicts = [
    ...fixedConflicts.map((item) => ({ item, fixed: true })),
    ...automaticConflicts.map((item) => ({ item, fixed: false })),
  ]

  const reportError = useCallback((failure: unknown) => {
    if (failure instanceof HttpError && failure.status === 401) onSessionExpired()
    else setError(errorMessage(failure))
  }, [onSessionExpired])

  useEffect(() => {
    const controller = new AbortController()
    const options = { signal: controller.signal }
    void Promise.all([
      api<Draft | null>(path, options),
      api<GenerationReadiness>(path + '/readiness', options),
    ])
      .then(([nextDraft, nextReadiness]) => {
        setDraft(nextDraft)
        setReadiness(nextReadiness)
      })
      .catch((failure: unknown) => { if (!controller.signal.aborted) reportError(failure) })
      .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [path, refresh, reportError])

  function reloadDraft() {
    setLoading(true)
    setReadiness(null)
    setRefresh((value) => value + 1)
  }

  async function generate() {
    setGenerating(true)
    setError('')
    setNotice('')
    try {
      setDraft(await post<Draft>(path))
      reloadDraft()
      setNotice('Haftalık ders programı taslağı kaydedildi.')
    } catch (failure) {
      reportError(failure)
      if (failure instanceof HttpError && failure.status === 409) reloadDraft()
    } finally {
      setGenerating(false)
    }
  }

  async function deleteDraft() {
    if (!draft || busy || !window.confirm(
      `Taslak ve taslaktaki ${draft.placements.length} ders yerleşimi silinsin mi? Yayımlanmış program korunur. Taslağı geri alamazsınız.`,
    )) return
    setDeleting(true)
    setError('')
    setNotice('')
    try {
      await remove(path, { revision: draft.revision })
      setDraft(null)
      setEditing(null)
      setNotice('Taslak silindi.')
      reloadDraft()
    } catch (failure) {
      reportError(failure)
      if (failure instanceof HttpError && failure.status === 409) reloadDraft()
    } finally {
      setDeleting(false)
    }
  }

  async function removeInvalidPlacement(item: InvalidPlacement) {
    if (!draft || !window.confirm(`${item.label}\nBu yerleşim taslaktan kaldırılsın mı?`)) return
    setSavingEdit(true)
    setError('')
    setNotice('')
    try {
      setDraft(await put<Draft>(path + '/invalid-placement', {
        revision: draft.revision, lesson_id: item.lesson_id, slot_id: item.slot_id,
      }))
      setEditing(null)
      setNotice('Çakışan ders saati taslaktan kaldırıldı. Kalan dersleri otomatik yerleştirebilir veya saati elle ekleyebilirsiniz.')
      reloadDraft()
    } catch (failure) {
      reportError(failure)
      if (failure instanceof HttpError && failure.status === 409) reloadDraft()
    } finally {
      setSavingEdit(false)
    }
  }

  async function openConflictMove(conflict: InvalidPlacement) {
    const item = draft?.placements.find((entry) => entry.lesson_id === conflict.lesson_id && entry.slot_id === conflict.slot_id)
    if (!draft || !item || busy) return
    const params = new URLSearchParams({
      lesson_id: String(item.lesson_id), slot_id: String(item.slot_id), revision: String(draft.revision),
    })
    setSavingEdit(true)
    setError('')
    setEditError('')
    setNotice('')
    try {
      const targets = await api<LessonSlot[]>(path + '/move-options?' + params)
      if (!targets.length) setError('Bu ders için uygun bir hedef saat bulunamadı. Yerleşimi kaldırabilir veya taslağı yeniden üretebilirsiniz.')
      else setEditing({ item, targets })
    } catch (failure) {
      reportError(failure)
      if (failure instanceof HttpError && failure.status === 409) reloadDraft()
    } finally {
      setSavingEdit(false)
    }
  }

  async function saveEdit(change: TimetableChange) {
    if (!draft) return
    setSavingEdit(true)
    setEditError('')
    try {
      setDraft(await put<Draft>(path + '/placements', { ...change, revision: draft.revision }))
      reloadDraft()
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
      <div className="actions roster-heading">
        <h2 id="timetable-draft-heading">Haftalık Ders Taslağı</h2>
      </div>
      <div className="actions">
        <button className="primary" type="button" disabled={busy || !ready || blocked}
          onClick={() => void generate()}>
          {generating ? 'Taslak hazırlanıyor…' : draft?.manual ? 'Kalan dersleri otomatik yerleştir' : draft ? 'Taslağı yeniden üret' : 'Ders taslağı üret'}
        </button>
        <button className="secondary" type="button" disabled={busy}
          onClick={() => { setError(''); setEditing(null); reloadDraft() }}>Üretim kontrolünü yenile</button>
        {!busy && readiness && readiness.missing_teachers.length > 0 && <span className="ui-status ui-status-warning">
          {readiness.missing_teachers.length} öğretmenin uygunluk onayı bekleniyor
        </span>}
      </div>
      {error && <p className="message error timetable-draft-error" role="alert">{error}</p>}
      {(conflicts.length > 0 || readiness?.validation_issue) && <section className="timetable-conflicts"
        aria-labelledby="timetable-conflicts-heading">
        <h3 id="timetable-conflicts-heading">{conflicts.length > 0 ? `Taslakta ${conflicts.length} Çakışan Ders` : 'Taslak Güncel Kurallara Uymuyor'}</h3>
        <p className="muted">{fixedConflicts.length > 0
          ? 'Yeniden üretmeden önce çakışan sabit yerleşimleri kaldırın.'
          : 'Yayımlamadan önce çakışmayı giderin veya taslağı yeniden üretin.'}</p>
        {readiness?.validation_issue && <p className="message warning timetable-draft-error">{readiness.validation_issue}</p>}
        {conflicts.length > 0 && <ul>{conflicts.map(({ item, fixed }) => (
          <li key={item.lesson_id + '/' + item.slot_id}>
            <div>
              <strong>{conflictTitles[item.kind]}{fixed ? ' · Sabit Yerleşim' : ''}</strong>
              <p>{item.label}</p>
              <p className="muted">{item.reason}</p>
            </div>
            <div className="actions">
              {!fixed && conflicts.length === 1 && item.kind === 'availability' && <button className="primary" type="button"
                disabled={!ready || busy} onClick={() => void openConflictMove(item)}>Uygun Saat Bul</button>}
              <button className="secondary roster-danger" type="button" disabled={busy}
                aria-label={item.label + ' yerleşimini kaldır'} onClick={() => void removeInvalidPlacement(item)}>
                Yerleşimi Kaldır
              </button>
            </div>
          </li>
        ))}</ul>}
      </section>}
      {draft && <TimetableWeek slots={draft.slots} placements={draft.placements} editDisabled={!ready || busy}
        onEdit={(item) => { setEditing({ item }); setEditError(''); setNotice('') }} />}
      {readiness && readiness.teacher_count > 0 && (
        <details className="timetable-issues duty-panel">
          <summary>
            Öğretmen Uygunluk Onayı · {readiness.teacher_count - readiness.missing_teachers.length}/{readiness.teacher_count} öğretmen onaylandı
          </summary>
          {readiness.missing_teachers.length > 0 && <>
            <p>Öğretmenler ekranında aşağıdaki kişilerin Uygunluk düğmesini açıp saatlerini onaylayın.</p>
            <ul>{readiness.missing_teachers.map((name, index) => <li key={index}>{name}</li>)}</ul>
          </>}
          {readiness.missing_teachers.length === 0 && <p>Tüm öğretmenlerin uygunluğu onaylandı.</p>}
        </details>
      )}
      {draft?.manual && <p className="muted">
        Sabitlenen saatler yerinde kalır. Sistem kalan dersleri uygun saatlere yerleştirir.
        {(draft.remaining_hours ?? 0) > 0 && ` Yerleştirilmesi gereken ${draft.remaining_hours} ders saati var.`}
      </p>}
      {(draft?.fixed_placements?.length ?? 0) > 0 && <p className="muted">Sabit tutulan ders saati: {draft?.fixed_placements?.length}</p>}
      {loading && <p role="status">Kayıtlı taslak kontrol ediliyor…</p>}
      {generating && <p role="status">Zorunlu kurallar, öğretmen tercihleri ve ders boşlukları değerlendiriliyor…</p>}
      {notice && <p className="message success" role="status">{notice}</p>}
      {!draft && !loading && !error && <p className="muted">Bu dönem için kayıtlı ders taslağı yok.</p>}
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
          {editing && <TimetableEdit source={editing.item} verifiedTargets={editing.targets} slots={draft.slots} placements={draft.placements}
            pending={savingEdit} error={editError} onClose={() => setEditing(null)}
            onSave={(change) => void saveEdit(change)} />}
          {draft.unmet_preferences.length > 0 && (
            <section className="timetable-issues">
              <h3>Karşılanamayan Öğretmen Tercihleri</h3>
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
        </>
      )}
      <TimetablePublication termId={termId} revision={draft?.revision ?? null}
        onDeleteDraft={() => void deleteDraft()} deleteDisabled={busy} deleting={deleting}
        disabled={!ready || busy || !readiness || conflicts.length > 0 || Boolean(readiness.validation_issue)
          || (draft?.remaining_hours ?? 0) > 0} onSessionExpired={onSessionExpired} />
    </section>
  )
}
