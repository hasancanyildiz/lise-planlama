import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { api, errorMessage, HttpError } from './api'
import { formatSchoolDate } from './calendarData'

type SetupPage = 'calendar' | 'sections' | 'teachers' | 'timetable' | 'duty' | 'vacant-lessons'

type Overview = {
  teacher_count: number
  today: string
  pending_coverage: number
  term: {
    id: number
    name: string
    start_date: string
    end_date: string
    slot_count: number
    section_count: number
    sections_without_lessons: number
    unassigned_lessons: number
    timetable_version: number | null
    duty_published: boolean
  } | null
}

export default function SchoolOverview({ children, onOpenPage, onSessionExpired }: {
  children: ReactNode
  onOpenPage: (page: SetupPage, termId?: number) => void
  onSessionExpired: () => void
}) {
  const [overview, setOverview] = useState<Overview | null>(null)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    void api<Overview>('/api/school-overview', { signal: controller.signal })
      .then(setOverview)
      .catch((failure: unknown) => {
        if (controller.signal.aborted) return
        if (failure instanceof HttpError && failure.status === 401) onSessionExpired()
        else setError(errorMessage(failure))
      })
    return () => controller.abort()
  }, [attempt, onSessionExpired])

  const term = overview?.term
  const steps: { page: SetupPage; title: string; action: string; help: string; done: boolean }[] = [
    { page: 'calendar', title: 'Okul Takvimi', action: term ? 'Ders Saatlerini Ayarla' : 'Dönem Oluştur',
      help: 'Dönemi oluşturun ve haftalık ders saatlerini kaydedin.', done: Boolean(term?.slot_count) },
    { page: 'sections', title: 'Şubeler Ve Dersler', action: 'Şube Derslerini Gir',
      help: term?.sections_without_lessons ? `${term.sections_without_lessons} şubede haftalık ders bilgisi eksik.`
        : 'Şubeleri ve haftalık ders saatlerini ekleyin.', done: Boolean(term?.section_count && !term.sections_without_lessons) },
    { page: 'teachers', title: 'Öğretmenler', action: 'Öğretmenlere Git',
      help: term?.unassigned_lessons ? `${term.unassigned_lessons} ders için öğretmen ataması eksik.`
        : 'Öğretmenleri ekleyin ve dersleri öğretmenlere dağıtın.',
      done: Boolean(overview?.teacher_count && term?.section_count && !term.sections_without_lessons && !term.unassigned_lessons) },
    { page: 'timetable', title: 'Ders Programı', action: 'Ders Programına Git',
      help: 'Öğretmen programını Excel’den aktarın veya taslak üretip yayımlayın.', done: term?.timetable_version != null },
    { page: 'duty', title: 'Nöbet Çizelgesi', action: 'Nöbet Ayarlarına Git',
      help: 'Nöbet yerlerini ve günlerini kontrol edin, ilk haftayı yayımlayın.', done: Boolean(term?.duty_published) },
  ]
  const completed = steps.filter((step) => step.done).length
  const next = steps.find((step) => !step.done)

  return <>
    {error && <div className="actions">
      <p className="message error" role="alert">{error}</p>
      <button className="secondary" type="button" onClick={() => { setError(''); setAttempt((value) => value + 1) }}>Tekrar Dene</button>
    </div>}
    {!overview && !error && <p className="muted" role="status">Okulun durumu yükleniyor…</p>}
    {overview && <>
      <section className="card school-overview" aria-labelledby="school-overview-title">
        <h2 id="school-overview-title">Okulun Durumu</h2>
        <p>{term ? <><strong>{term.name}</strong> · {formatSchoolDate(term.start_date)} – {formatSchoolDate(term.end_date)}</>
          : 'Henüz dönem oluşturulmadı.'}</p>
        {term && <dl>
          <div><dt>Öğretmen</dt><dd>{overview.teacher_count}</dd></div>
          <div><dt>Şube</dt><dd>{term.section_count}</dd></div>
          <div><dt>Ders Programı</dt><dd>{term.timetable_version == null ? 'Yayımlanmadı' : `Sürüm ${term.timetable_version} yayında`}</dd></div>
          <div><dt>Nöbet Çizelgesi</dt><dd>{term.duty_published ? 'Yayımlanmış hafta var' : 'Yayımlanmadı'}</dd></div>
        </dl>}
        {term?.timetable_version != null && <div className="actions school-overview-daily">
          <span>{formatSchoolDate(overview.today)} · {overview.pending_coverage} boş ders atama bekliyor</span>
          <button className="text-button" type="button" onClick={() => onOpenPage('vacant-lessons', term.id)}>Boş Derslere Git</button>
        </div>}
      </section>
      <details className="card school-setup" open={Boolean(next)}>
        <summary>Okul Kurulumu <span className="muted">{completed}/{steps.length} adım tamamlandı</span></summary>
        <ol>{steps.map((step) => <li key={step.page}>
          <div>
            <strong>{step.title}</strong>
            <span className={step.done ? 'school-step-done' : 'muted'}>{step.done ? 'Tamamlandı' : step.help}</span>
          </div>
          <button className={step === next ? 'primary' : 'secondary'} type="button" onClick={() => onOpenPage(step.page, term?.id)}>
            {step.done ? 'Aç' : step.action}<span className="school-visually-hidden">{step.done ? ` · ${step.title}` : ''}</span>
          </button>
        </li>)}</ol>
      </details>
    </>}
    <details className="school-shortcuts" open={!overview || !next}>
      <summary>Tüm Ekranlar</summary>
      {children}
    </details>
  </>
}
