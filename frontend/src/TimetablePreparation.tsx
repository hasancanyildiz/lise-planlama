import { useCallback, useEffect, useState } from 'react'
import { api, errorMessage, HttpError } from './api'
import type { LessonSlot, Term } from './calendarData'
import TimetableDraft from './TimetableDraft'
import TimetableWeek from './TimetableWeek'
import TeacherTimetableImport from './TeacherTimetableImport'
import type { TimetablePlacement } from './TimetableWeek'

export type TimetableSourcePage = 'calendar' | 'sections' | 'teachers'

type PreflightReport = {
  ready: boolean
  slot_count: number
  section_count: number
  lesson_count: number
  teacher_count: number
  issues: { code: string; target: TimetableSourcePage; message: string }[]
}

type FeasibilityReport = {
  status: 'needs_data' | 'feasible' | 'infeasible' | 'timed_out'
  messages: string[]
}

const sources: { page: TimetableSourcePage; label: string }[] = [
  { page: 'calendar', label: 'Okul Takvimi' },
  { page: 'sections', label: 'Şubeler Ve Dersler' },
  { page: 'teachers', label: 'Öğretmenler' },
]

type PreparationProps = {
  onSessionExpired: () => void
  onOpenSource: (page: TimetableSourcePage, termId?: number) => void
}

function useRequestError(onSessionExpired: () => void) {
  const [error, setError] = useState('')
  const reportError = useCallback((failure: unknown) => {
    if (failure instanceof HttpError && failure.status === 401) onSessionExpired()
    else setError(errorMessage(failure))
  }, [onSessionExpired])
  return { error, setError, reportError }
}

function TimetableDemo({ onSessionExpired }: Pick<PreparationProps, 'onSessionExpired'>) {
  const [schedule, setSchedule] = useState<{ slots: LessonSlot[]; placements: TimetablePlacement[] } | null>(null)
  const [pending, setPending] = useState(false)
  const { error, setError, reportError } = useRequestError(onSessionExpired)

  async function showDemo() {
    setPending(true)
    setError('')
    try {
      setSchedule(await api('/api/terms/timetable-demo'))
    } catch (failure) {
      reportError(failure)
    } finally {
      setPending(false)
    }
  }

  return (
    <section className="card section-lessons" aria-labelledby="timetable-demo-heading">
      <h2 id="timetable-demo-heading">Deneme Programı</h2>
      <p className="muted">9-A ve 9-B için örnek verilerle haftalık program oluştur. Sonuç yalnızca bu ekranda gösterilir.</p>
      <div>
        <button className="secondary" type="button" disabled={pending}
          onClick={() => schedule ? setSchedule(null) : void showDemo()}>
          {pending ? 'Program oluşturuluyor…' : schedule ? 'Deneme programını kapat' : 'Deneme programını oluştur'}
        </button>
      </div>
      {error && <p className="message error" role="alert">{error}</p>}
      {schedule && <TimetableWeek slots={schedule.slots} placements={schedule.placements} />}
    </section>
  )
}

function TimetableFeasibility({ termId, onSessionExpired }: {
  termId: number
  onSessionExpired: () => void
}) {
  const [request, setRequest] = useState(0)
  const [report, setReport] = useState<FeasibilityReport | null>(null)
  const { error, setError, reportError } = useRequestError(onSessionExpired)
  const loading = request > 0 && report === null && !error

  useEffect(() => {
    if (!request) return
    const controller = new AbortController()
    void api<FeasibilityReport>('/api/terms/' + termId + '/timetable/feasibility', { signal: controller.signal })
      .then(setReport)
      .catch((failure: unknown) => {
        if (!controller.signal.aborted) reportError(failure)
      })
    return () => controller.abort()
  }, [termId, request, reportError])

  return (
    <section className="section-lessons timetable-issues" aria-labelledby="timetable-feasibility-heading">
      <h3 id="timetable-feasibility-heading">Zorunlu Kurallar</h3>
      <div>
        <button className="primary" type="button" disabled={loading} onClick={() => {
          setReport(null)
          setError('')
          setRequest((value) => value + 1)
        }}>{loading ? 'Kurallar sınanıyor…' : 'Zorunlu kuralları sına'}</button>
      </div>
      {loading && <p role="status">Öğretmen ve şube programları birlikte kontrol ediliyor…</p>}
      {error && <p className="message error" role="alert">{error}</p>}
      {report?.status === 'feasible' && (
        <p className="message success" role="status">Zorunlu kuralları karşılayan bir ders yerleşimi bulundu.</p>
      )}
      {report && report.status !== 'feasible' && (
        <div className="message error" role="status">
          {report.status === 'needs_data' && <p>Dönem verilerini güncelleyip ön kontrolü yenileyin.</p>}
          {report.messages.length === 1 ? <p>{report.messages[0]}</p> : (
            <ul>{report.messages.map((message, index) => <li key={index}>{message}</li>)}</ul>
          )}
        </div>
      )}
    </section>
  )
}

function TermPreflight({ term, onSessionExpired, onOpenSource }: PreparationProps & { term: Term }) {
  const [report, setReport] = useState<PreflightReport | null>(null)
  const [check, setCheck] = useState(0)
  const { error, setError, reportError } = useRequestError(onSessionExpired)
  const loading = report === null && error === ''

  useEffect(() => {
    const controller = new AbortController()
    void api<PreflightReport>('/api/terms/' + term.id + '/timetable/preflight', { signal: controller.signal })
      .then(setReport)
      .catch((failure: unknown) => {
        if (!controller.signal.aborted) reportError(failure)
      })
    return () => controller.abort()
  }, [term.id, check, reportError])

  return (
    <>
      <section className="card section-lessons" aria-labelledby="timetable-preflight-heading">
        <h2 id="timetable-preflight-heading">Program Verilerini Kontrol Et</h2>
        <div className="actions">
          <button className="secondary" type="button" disabled={loading} onClick={() => {
            setError('')
            setReport(null)
            setCheck((value) => value + 1)
          }}>Yeniden kontrol et</button>
        </div>
        {loading && <p role="status">Dönem verileri kontrol ediliyor…</p>}
        {error && <p className="message error" role="alert">{error}</p>}
        {report && (
          <>
            <dl className="timetable-counts">
              <div><dt>Haftalık ders saati</dt><dd>{report.slot_count}</dd></div>
              <div><dt>Şube</dt><dd>{report.section_count}</dd></div>
              <div><dt>Şube dersi</dt><dd>{report.lesson_count}</dd></div>
              <div><dt>Atanmış öğretmen</dt><dd>{report.teacher_count}</dd></div>
            </dl>
            {report.ready ? (
              <>
                <p className="message success" role="status">Temel veri kontrolleri geçti.</p>
                <TimetableFeasibility termId={term.id} onSessionExpired={onSessionExpired} />
              </>
            ) : (
              <>
                <p className="message error" role="status">{report.issues.length} sorun bulundu.</p>
                {sources.map(({ page, label }) => {
                  const issues = report.issues.filter((issue) => issue.target === page)
                  return issues.length > 0 && (
                    <section className="timetable-issues" key={page}>
                      <h3>{label}</h3>
                      <ul>{issues.map(({ code, message }, index) => <li key={code + '-' + index}>{message}</li>)}</ul>
                      <button className="text-button" type="button" onClick={() => onOpenSource(page, term.id)}>
                        {label} ekranını aç
                      </button>
                    </section>
                  )
                })}
              </>
            )}
          </>
        )}
      </section>
      <TimetableDraft termId={term.id} ready={report?.ready === true} onSessionExpired={onSessionExpired} />
    </>
  )
}

export default function TimetablePreparation({ preferredTermId, ...props }: PreparationProps & { preferredTermId: number | null }) {
  const [terms, setTerms] = useState<Term[] | null>(null)
  const [termId, setTermId] = useState(preferredTermId)
  const [importVersion, setImportVersion] = useState(0)
  const { error, reportError } = useRequestError(props.onSessionExpired)
  const term = terms?.find((item) => item.id === termId) ?? terms?.[0]

  useEffect(() => {
    const controller = new AbortController()
    void api<Term[]>('/api/terms', { signal: controller.signal })
      .then(setTerms)
      .catch((failure: unknown) => {
        if (!controller.signal.aborted) reportError(failure)
      })
    return () => controller.abort()
  }, [reportError])

  return (
    <main className="workspace calendar">
      <h1>Ders Programı</h1>
      <TimetableDemo onSessionExpired={props.onSessionExpired} />
      {error ? <p className="message error" role="alert">{error}</p>
        : terms === null ? <p role="status">Dönemler yükleniyor…</p>
        : term ? (
          <>
            <label>Dönem
              <select value={term.id} onChange={(event) => setTermId(Number(event.target.value))}>
                {terms.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
              </select>
            </label>
            <TeacherTimetableImport key={term.id} termId={term.id} onSessionExpired={props.onSessionExpired}
              onOpenSections={() => props.onOpenSource('sections', term.id)}
              onSaved={() => setImportVersion((version) => version + 1)} />
            <TermPreflight key={term.id + '/' + importVersion} term={term} {...props} />
          </>
        ) : (
          <section className="card section-lessons">
            <p>Önce bir okul dönemi oluşturun.</p>
            <div><button className="secondary" type="button" onClick={() => props.onOpenSource('calendar')}>
              Okul takvimi ekranını aç
            </button></div>
          </section>
        )}
    </main>
  )
}
