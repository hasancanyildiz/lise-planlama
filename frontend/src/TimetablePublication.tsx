import { useCallback, useEffect, useState } from 'react'
import { api, errorMessage, HttpError, post } from './api'

type Publication = { version: number; draft_revision: number; published_at: string }

const publicationDate = new Intl.DateTimeFormat('tr-TR', {
  dateStyle: 'short', timeStyle: 'short', timeZone: 'Europe/Istanbul',
})

export default function TimetablePublication({
  termId, revision, disabled, onSessionExpired, onDeleteDraft, deleteDisabled, deleting,
}: {
  termId: number
  revision: number | null
  disabled: boolean
  onSessionExpired: () => void
  onDeleteDraft: () => void
  deleteDisabled: boolean
  deleting: boolean
}) {
  const [latest, setLatest] = useState<Publication | null>(null)
  const [loading, setLoading] = useState(true)
  const [publishing, setPublishing] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const path = '/api/terms/' + termId + '/timetable/publication'
  const current = latest?.draft_revision === revision

  const reportError = useCallback((failure: unknown) => {
    if (failure instanceof HttpError && failure.status === 401) onSessionExpired()
    else setError(errorMessage(failure))
  }, [onSessionExpired])

  useEffect(() => {
    const controller = new AbortController()
    void api<Publication | null>(path, { signal: controller.signal }).then(setLatest)
      .catch((failure: unknown) => { if (!controller.signal.aborted) reportError(failure) })
      .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [path, reportError])

  async function publish() {
    if (revision === null) return
    if (!window.confirm('Bu ders programı öğretmenlere yayımlansın mı?')) return
    setPublishing(true)
    setError('')
    setNotice('')
    try {
      const result = await post<Publication>(path, { revision })
      setLatest(result)
      setNotice('Ders programı yayımlandı. Sürüm ' + result.version + '.')
    } catch (failure) {
      reportError(failure)
    } finally {
      setPublishing(false)
    }
  }

  return (
    <section className="section-lessons timetable-issues" aria-labelledby="timetable-publication-heading">
      <h3 id="timetable-publication-heading">Yayımlama</h3>
      {latest && <p className="muted">Yayındaki ders programı · Sürüm {latest.version} · {
        publicationDate.format(new Date(latest.published_at))}</p>}
      {latest && revision !== null && !current && <p className="muted">
        Bu taslağı yayımlayana kadar öğretmenler {latest.version}. sürümü görür.
      </p>}
      {revision !== null && <div className="actions roster-footer">
        <button className="secondary roster-danger" type="button" disabled={deleteDisabled || publishing}
          onClick={onDeleteDraft}>{deleting ? 'Taslak siliniyor…' : 'Taslağı Sil'}</button>
        <button className="primary" type="button" disabled={disabled || loading || publishing || current}
          onClick={() => void publish()}>
          {publishing ? 'Yayımlanıyor…' : current ? 'Bu taslak yayımlandı' : latest ? 'Yeni sürümü yayımla' : 'Ders programını yayımla'}
        </button>
      </div>}
      {revision === null && !latest && !loading && !error && <p className="muted">Yayımlanmış program yok.</p>}
      {error && <p className="message error timetable-draft-error" role="alert">{error}</p>}
      {notice && current && <p className="message success" role="status">{notice}</p>}
    </section>
  )
}
