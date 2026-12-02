import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { api, errorMessage, HttpError, post, put, remove } from './api'
import type { Term } from './calendarData'
import SchoolDataImport from './SchoolDataImport'

type Section = { id: number; term_id: number; name: string }
type TrashedSection = Section & { deleted_at: string }
type CurriculumApplyResult = {
  sections: Section[]
  added_sections: number
  added_lessons: number
  skipped_archived: string[]
  preserved_hour_differences: number
}
type Lesson = {
  id: number
  section_id: number
  name: string
  weekly_hours: number
  daily_limit: number
  max_block_size: number
  teacher_id: number | null
  co_teacher_id: number | null
  third_teacher_id: number | null
}

type TeacherWorkload = {
  teacher_id: number
  full_name: string
  branch: string
  assigned_hours: number
  max_weekly_lessons: number | null
}

type SessionProps = { onSessionExpired: () => void }

function report(failure: unknown, setError: (message: string) => void, onSessionExpired: () => void) {
  if (failure instanceof HttpError && failure.status === 401) onSessionExpired()
  else setError(errorMessage(failure))
}

function LessonEditor({ section, sources, onSessionExpired }: SessionProps & {
  section: Section
  sources: Section[]
}) {
  const [lessons, setLessons] = useState<Lesson[] | null>(null)
  const [edited, setEdited] = useState<Lesson | null>(null)
  const [workloads, setWorkloads] = useState<TeacherWorkload[] | null>(null)
  const [workloadError, setWorkloadError] = useState('')
  const [workloadVersion, setWorkloadVersion] = useState(0)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const sectionPath = '/api/sections/' + section.id
  const lessonsPath = sectionPath + '/lessons'
  const workloadsPath = '/api/terms/' + section.term_id + '/teacher-workloads'

  useEffect(() => {
    const controller = new AbortController()
    void api<Lesson[]>(lessonsPath, { signal: controller.signal })
      .then(setLessons)
      .catch((failure: unknown) => {
        if (!controller.signal.aborted) report(failure, setError, onSessionExpired)
      })
    return () => controller.abort()
  }, [lessonsPath, onSessionExpired])

  useEffect(() => {
    const controller = new AbortController()
    void api<TeacherWorkload[]>(workloadsPath, { signal: controller.signal })
      .then((items) => { setWorkloads(items); setWorkloadError('') })
      .catch((failure: unknown) => {
        if (!controller.signal.aborted) report(failure, setWorkloadError, onSessionExpired)
      })
    return () => controller.abort()
  }, [workloadsPath, workloadVersion, onSessionExpired])

  async function changeLessons(action: () => Promise<void>) {
    setError('')
    setNotice('')
    setPending(true)
    try {
      await action()
    } catch (failure) {
      report(failure, setError, onSessionExpired)
    } finally {
      setPending(false)
    }
  }

  async function saveLesson(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const fields = new FormData(form)
    const data = {
      name: String(fields.get('name') ?? ''),
      weekly_hours: Number(fields.get('weekly_hours')),
      daily_limit: Number(fields.get('daily_limit')),
      max_block_size: Number(fields.get('max_block_size')),
    }
    await changeLessons(async () => {
      const saved = edited
        ? await put<Lesson>(lessonsPath + '/' + edited.id, data)
        : await post<Lesson>(lessonsPath, data)
      setLessons((previous) => [...(previous ?? []).filter((item) => item.id !== saved.id), saved]
        .sort((a, b) => a.name.localeCompare(b.name, 'tr')))
      form.reset()
      if (edited && (edited.teacher_id !== null || edited.co_teacher_id !== null)) setWorkloadVersion((version) => version + 1)
      setEdited(null)
      setNotice('Ders kaydedildi.')
    })
  }

  async function deleteLesson(lesson: Lesson) {
    if (!window.confirm(lesson.name + ' dersi bu şubenin listesinden kaldırılsın mı?')) return
    await changeLessons(async () => {
      await remove(lessonsPath + '/' + lesson.id)
      setLessons((previous) => previous?.filter((item) => item.id !== lesson.id) ?? null)
      if (edited?.id === lesson.id) setEdited(null)
      if (lesson.teacher_id !== null || lesson.co_teacher_id !== null) setWorkloadVersion((version) => version + 1)
      setNotice('Ders kaldırıldı.')
    })
  }

  async function copyLessons(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const fields = new FormData(event.currentTarget)
    await changeLessons(async () => {
      const result = await post<{ copied: number; lessons: Lesson[] }>(sectionPath + '/copy-lessons', {
        source_section_id: Number(fields.get('source_section_id')),
      })
      setLessons(result.lessons)
      setNotice(result.copied ? result.copied + ' ders kopyalandı.' : 'Kopyalanacak yeni ders bulunamadı.')
    })
  }

  return (
    <section className="card section-lessons">
      <h2>{section.name} ders ihtiyaçları</h2>
      <p className="muted">Öğretmen atamalarını Öğretmenler → Program ve uygunluk bölümünden yapabilirsin.</p>
      {error && <p className="message error" role="alert">{error}</p>}
      {notice && <p className="message success" role="status">{notice}</p>}
      {workloadError && <p className="message error" role="alert">{workloadError}</p>}
      {lessons === null ? (!error && <p role="status">Dersler yükleniyor…</p>) : (
        <>
          <form key={edited?.id ?? 'new'} className="lesson-form" onSubmit={saveLesson}>
            <label>Ders adı<input name="name" defaultValue={edited?.name} required maxLength={100} /></label>
            <label>Haftalık saat<input name="weekly_hours" type="number" min={1}
              defaultValue={edited?.weekly_hours} required /></label>
            <label>Günlük sınır<input name="daily_limit" type="number" min={1}
              defaultValue={edited?.daily_limit ?? 2} required /></label>
            <label>En uzun blok<input name="max_block_size" type="number" min={1}
              defaultValue={edited?.max_block_size ?? 1} required aria-describedby="block-help" /></label>
            <p id="block-help" className="muted lesson-help">Blok 1 ise ders tek saat yerleştirilir. Blok 2, art arda iki saate de izin verir.</p>
            <div className="actions lesson-help">
              <button className="primary" disabled={pending}>{edited ? 'Dersi güncelle' : 'Ders ekle'}</button>
              {edited && <button className="secondary" type="button" disabled={pending}
                onClick={() => setEdited(null)}>Vazgeç</button>}
            </div>
          </form>
          {lessons.length === 0 ? <p className="muted">Bu şubeye henüz ders eklenmedi.</p> : (
            <div className="table-scroll">
              <table>
                <thead><tr><th>Ders</th><th>Haftalık saat</th><th>Günlük sınır</th><th>En uzun blok</th><th>Öğretmen</th><th>İşlemler</th></tr></thead>
                <tbody>{lessons.map((lesson) => (
                  <tr key={lesson.id}>
                    <td>{lesson.name}</td><td>{lesson.weekly_hours}</td>
                    <td>{lesson.daily_limit}</td><td>{lesson.max_block_size}</td>
                    <td>{[lesson.teacher_id, lesson.co_teacher_id, lesson.third_teacher_id]
                      .filter((id) => id != null)
                      .map((id) => workloads?.find((teacher) => teacher.teacher_id === id)?.full_name ?? '—')
                      .join(', ') || 'Atanmadı'}</td>
                    <td><div className="actions">
                      <button className="secondary" type="button" disabled={pending}
                        aria-label={lesson.name + ' dersini düzenle'} onClick={() => {
                          setEdited(lesson)
                        }}>Düzenle</button>
                      <button className="secondary" type="button" disabled={pending}
                        aria-label={lesson.name + ' dersini kaldır'} onClick={() => void deleteLesson(lesson)}>Kaldır</button>
                    </div></td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          )}
          {sources.length > 0 && (
            <form className="section-copy" onSubmit={copyLessons}>
              <label>Dersleri kopyala
                <select name="source_section_id" defaultValue="" required>
                  <option value="" disabled>Kaynak şube seç</option>
                  {sources.map((source) => <option key={source.id} value={source.id}>{source.name}</option>)}
                </select>
              </label>
              <button className="secondary" disabled={pending}>Eksik dersleri kopyala</button>
              <p className="muted lesson-help">Aynı adlı dersler mevcut ayarlarıyla kalır.</p>
            </form>
          )}
        </>
      )}
    </section>
  )
}

function TermSections({ termId, onSessionExpired }: SessionProps & { termId: number }) {
  const [sections, setSections] = useState<Section[] | null>(null)
  const [lessonRefresh, setLessonRefresh] = useState(0)
  const [trash, setTrash] = useState<TrashedSection[]>([])
  const [selectedId, setSelectedId] = useState<number | null>(null)
  const [renaming, setRenaming] = useState(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const path = '/api/terms/' + termId + '/sections'
  const selected = sections?.find((section) => section.id === selectedId)
  const latestDeletion = trash[0]?.deleted_at
  const lastDeletedSections = trash.filter((section) => section.deleted_at === latestDeletion)

  useEffect(() => {
    const controller = new AbortController()
    const options = { signal: controller.signal }
    void Promise.all([api<Section[]>(path, options), api<TrashedSection[]>(path + '/trash', options)])
      .then(([items, deleted]) => {
        const ordered = sortSections(items)
        setSections(ordered)
        setTrash(deleted)
        setSelectedId(ordered[0]?.id ?? null)
      })
      .catch((failure: unknown) => {
        if (!controller.signal.aborted) report(failure, setError, onSessionExpired)
      })
    return () => controller.abort()
  }, [path, onSessionExpired])

  async function changeSections(action: () => Promise<void>) {
    setPending(true)
    setError('')
    setNotice('')
    try {
      await action()
    } catch (failure) {
      report(failure, setError, onSessionExpired)
    } finally {
      setPending(false)
    }
  }

  async function saveSection(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const data = { name: String(new FormData(form).get('section_name') ?? '') }
    await changeSections(async () => {
      const saved = renaming && selected
        ? await put<Section>('/api/sections/' + selected.id, data)
        : await post<Section>(path, data)
      setSections((previous) => sortSections([...(previous ?? []).filter((item) => item.id !== saved.id), saved]))
      setSelectedId(saved.id)
      setRenaming(false)
      form.reset()
    })
  }

  async function trashSections(section?: Section) {
    const affected = section ? [section] : sections ?? []
    if (!affected.length || !window.confirm(section
      ? `${section.name} şubesi dersleriyle birlikte çöp kutusuna taşınsın mı?`
      : `Bu dönemdeki ${affected.length} şubenin tamamı dersleriyle birlikte çöp kutusuna taşınsın mı?`)) return
    await changeSections(async () => {
      await remove(section ? '/api/sections/' + section.id : path)
      const remaining = section ? sections?.filter((item) => item.id !== section.id) ?? [] : []
      setSections(remaining)
      setSelectedId(remaining[0]?.id ?? null)
      setRenaming(false)
      setTrash(await api<TrashedSection[]>(path + '/trash'))
      setNotice(section ? `${section.name} çöp kutusuna taşındı.` : 'Tüm şubeler çöp kutusuna taşındı.')
    })
  }

  function applyRestoredSections(restored: Section[]) {
    const ids = new Set(restored.map((item) => item.id))
    setTrash((current) => current.filter((item) => !ids.has(item.id)))
    setSections((current) => sortSections([...(current ?? []).filter((item) => !ids.has(item.id)), ...restored]))
    if (restored[0]) setSelectedId(restored[0].id)
    setRenaming(false)
  }

  async function restore(section?: Section) {
    await changeSections(async () => {
      const restored = section
        ? [await post<Section>('/api/sections/' + section.id + '/restore')]
        : await post<Section[]>(path + '/restore')
      applyRestoredSections(restored)
      setNotice(section ? `${section.name} geri yüklendi.` : `${restored.length} şube geri yüklendi.`)
    })
  }

  async function undoLastDelete() {
    if (!latestDeletion) return
    await changeSections(async () => {
      try {
        const restored = await post<Section[]>(path + '/trash/undo', {
          deleted_at: latestDeletion, section_ids: lastDeletedSections.map((item) => item.id),
        })
        applyRestoredSections(restored)
        setNotice(`Son silme geri alındı. ${restored.length} şube geri yüklendi.`)
      } catch (failure) {
        if (failure instanceof HttpError && failure.status === 409) {
          setTrash(await api<TrashedSection[]>(path + '/trash'))
        }
        throw failure
      }
    })
  }

  async function emptyTrash() {
    if (!trash.length || !window.confirm(
      `Çöp kutusundaki ${trash.length} şube, dersleri ve öğretmen atamalarıyla birlikte kalıcı olarak silinsin mi? Bu işlem geri alınamaz.`,
    )) return
    await changeSections(async () => {
      try {
        const result = await post<{ deleted_count: number }>(path + '/trash/empty', {
          section_ids: trash.map((section) => section.id),
        })
        setTrash([])
        setNotice(`${result.deleted_count} şube kalıcı olarak silindi.`)
      } catch (failure) {
        if (failure instanceof HttpError && failure.status === 409) {
          const [active, deleted] = await Promise.all([api<Section[]>(path), api<TrashedSection[]>(path + '/trash')])
          const ordered = sortSections(active)
          setSections(ordered)
          setSelectedId((id) => ordered.some((item) => item.id === id) ? id : ordered[0]?.id ?? null)
          setTrash(deleted)
        }
        throw failure
      }
    })
  }

  async function addDefaults() {
    await changeSections(async () => {
      const items = sortSections(await post<Section[]>(path + '/defaults'))
      setSections(items)
      setSelectedId(selected?.id ?? items[0]?.id ?? null)
      setNotice(items.length > (sections?.length ?? 0) ? 'Eksik varsayılan şubeler eklendi.' : 'Eklenecek varsayılan şube yok.')
    })
  }

  async function applyCurriculum() {
    await changeSections(async () => {
      const result = await post<CurriculumApplyResult>(path + '/school-curriculum')
      const items = sortSections(result.sections)
      setSections(items)
      setSelectedId(items.some((item) => item.id === selectedId) ? selectedId : items[0]?.id ?? null)
      if (result.added_lessons > 0) setLessonRefresh((value) => value + 1)
      const messages = [
        result.added_sections || result.added_lessons
          ? `${result.added_sections} şube ve ${result.added_lessons} ders ihtiyacı eklendi.`
          : 'Eklenecek yeni şube veya ders ihtiyacı bulunamadı.',
      ]
      if (result.preserved_hour_differences) {
        messages.push(`Haftalık saati şablondan farklı olan ${result.preserved_hour_differences} mevcut ders korundu.`)
      }
      if (result.skipped_archived.length) {
        messages.push(`Çöp kutusundaki şubeler atlandı: ${result.skipped_archived.join(', ')}.`)
      }
      setNotice(messages.join(' '))
    })
  }

  function refreshAfterImport() {
    void changeSections(async () => {
      const items = sortSections(await api<Section[]>(path))
      setSections(items)
      setSelectedId((id) => items.some((item) => item.id === id) ? id : items[0]?.id ?? null)
      setLessonRefresh((version) => version + 1)
    })
  }

  return (
    <>
      <section className="card section-lessons">
        <h2>Şubeler</h2>
        {error && <p className="message error" role="alert">{error}</p>}
        {notice && <p className="message success" role="status">{notice}</p>}
        {sections === null ? (!error && <p role="status">Şubeler yükleniyor…</p>) : (
          <>
            {sections.length > 0 && (
              <div className="section-copy">
                <label>Şube seç
                  <select value={selectedId ?? ''} disabled={pending} onChange={(event) => {
                    setSelectedId(Number(event.target.value))
                    setRenaming(false)
                    setError('')
                  }}>
                    {sections.map((section) => <option key={section.id} value={section.id}>{section.name}</option>)}
                  </select>
                </label>
                <button className="secondary" type="button" disabled={pending}
                  onClick={() => setRenaming(!renaming)}>{renaming ? 'Vazgeç' : 'Şube adını düzenle'}</button>
              </div>
            )}
            <form className="section-copy" key={renaming && selected ? selected.id : 'new'} onSubmit={saveSection}>
              <label>{renaming ? 'Şube adı' : 'Yeni şube adı'}
                <input name="section_name" defaultValue={renaming ? selected?.name : ''} placeholder="9-A" required maxLength={40} />
              </label>
              <button className="primary" disabled={pending}>{renaming ? 'Şubeyi güncelle' : 'Şube ekle'}</button>
            </form>
            <div className="actions">
              <button className="secondary" type="button" disabled={pending} onClick={() => void addDefaults()}>
                Varsayılan şubeleri ekle
              </button>
              {selected && <button className="secondary" type="button" disabled={pending}
                onClick={() => void trashSections(selected)}>Seçili şubeyi sil</button>}
              {sections.length > 0 && <button className="secondary" type="button" disabled={pending}
                onClick={() => void trashSections()}>Tüm şubeleri sil</button>}
              {latestDeletion && <button className="secondary" type="button" disabled={pending}
                onClick={() => void undoLastDelete()}>Son Silmeyi Geri Al ({lastDeletedSections.length})</button>}
            </div>
            <div className="section-lessons">
              <p className="muted">Örnek okul şablonu, 9–12. sınıflar için eksik şubeleri ve haftalık ders ihtiyaçlarını ekler. Mevcut ders saatleri korunur.</p>
              <div><button className="secondary" type="button" disabled={pending}
                onClick={() => void applyCurriculum()}>Örnek ders şablonunu uygula</button></div>
            </div>
            <details className="duty-panel">
              <summary>Şube çöp kutusu ({trash.length})</summary>
              {trash.length > 0 && <div className="actions">
                {trash.length > 1 && <button className="secondary" type="button" disabled={pending}
                  onClick={() => void restore()}>Tümünü geri yükle</button>}
                <button className="secondary" type="button" disabled={pending}
                  onClick={() => void emptyTrash()}>Şube Çöp Kutusunu Boşalt</button>
              </div>}
              {trash.length === 0 ? <p className="muted">Çöp kutusu boş.</p> : <ul className="duty-assignments">
                {trash.map((section) => <li key={section.id}>
                  <span>{section.name}</span>
                  <button className="text-button" type="button" disabled={pending}
                    aria-label={section.name + ' şubesini geri yükle'}
                    onClick={() => void restore(section)}>Geri yükle</button>
                </li>)}
              </ul>}
            </details>
          </>
        )}
      </section>
      <SchoolDataImport termId={termId} onImported={refreshAfterImport} onSessionExpired={onSessionExpired} />
      {selected && <LessonEditor key={selected.id + '/' + lessonRefresh} section={selected}
        sources={(sections ?? []).filter((section) => section.id !== selected.id)} onSessionExpired={onSessionExpired} />}
    </>
  )
}

function sortSections(items: Section[]) {
  return items.sort((a, b) => a.name.localeCompare(b.name, 'tr', { numeric: true }))
}

export default function Sections({ onSessionExpired }: SessionProps) {
  const [terms, setTerms] = useState<Term[] | null>(null)
  const [termId, setTermId] = useState<number | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    const controller = new AbortController()
    void api<Term[]>('/api/terms', { signal: controller.signal })
      .then((items) => { setTerms(items); setTermId(items[0]?.id ?? null) })
      .catch((failure: unknown) => {
        if (!controller.signal.aborted) report(failure, setError, onSessionExpired)
      })
    return () => controller.abort()
  }, [onSessionExpired])

  return (
    <main className="workspace calendar">
      <h1>Şubeler ve dersler</h1>
      {error ? <p className="message error" role="alert">{error}</p>
        : terms === null ? <p role="status">Dönemler yükleniyor…</p>
        : terms.length === 0 ? <p className="muted">Önce Okul takvimi ekranından bir dönem oluştur.</p>
        : <>
            <label>Dönem
              <select value={termId ?? ''} onChange={(event) => setTermId(Number(event.target.value))}>
                {terms.map((term) => <option key={term.id} value={term.id}>{term.name}</option>)}
              </select>
            </label>
            {termId !== null && <TermSections key={termId} termId={termId} onSessionExpired={onSessionExpired} />}
          </>}
    </main>
  )
}
