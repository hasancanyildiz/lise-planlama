import WorkspaceHeading from './WorkspaceHeading'
import { useEffect, useRef, useState } from 'react'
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
  archived_empty_sections: TrashedSection[]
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
type CopyLesson = Pick<Lesson, 'name' | 'weekly_hours' | 'daily_limit' | 'max_block_size'>
type LessonCount = { section_id: number; lesson_count: number }

type SessionProps = { onSessionExpired: () => void }

function report(failure: unknown, setError: (message: string) => void, onSessionExpired: () => void) {
  if (failure instanceof HttpError && failure.status === 401) onSessionExpired()
  else setError(errorMessage(failure))
}

function LessonEditor({ section, sources, onSessionExpired, onLessonsChanged }: SessionProps & {
  section: Section
  sources: Section[]
  onLessonsChanged: () => void
}) {
  const copyDialog = useRef<HTMLDialogElement>(null)
  const [lessons, setLessons] = useState<Lesson[] | null>(null)
  const [edited, setEdited] = useState<Lesson | null>(null)
  const [showLessonForm, setShowLessonForm] = useState(false)
  const [copySourceId, setCopySourceId] = useState('')
  const [copyPreview, setCopyPreview] = useState<CopyLesson[] | null>(null)
  const [copyError, setCopyError] = useState('')
  const [copying, setCopying] = useState(false)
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

  useEffect(() => {
    if (!copySourceId) return
    const controller = new AbortController()
    void api<CopyLesson[]>(sectionPath + '/copy-lessons-preview?source_section_id=' + copySourceId, {
      signal: controller.signal,
    }).then((items) => {
      if (!controller.signal.aborted) setCopyPreview(items)
    }).catch((failure: unknown) => {
      if (!controller.signal.aborted) report(failure, setCopyError, onSessionExpired)
    })
    return () => controller.abort()
  }, [copySourceId, sectionPath, onSessionExpired])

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
      if (edited && [edited.teacher_id, edited.co_teacher_id, edited.third_teacher_id].some((id) => id !== null)) {
        setWorkloadVersion((version) => version + 1)
      }
      setEdited(null)
      setShowLessonForm(false)
      onLessonsChanged()
      setNotice('Ders kaydedildi.')
    })
  }

  async function deleteLesson(lesson: Lesson) {
    if (!window.confirm(lesson.name + ' dersi bu şubenin listesinden kaldırılsın mı?')) return
    await changeLessons(async () => {
      await remove(lessonsPath + '/' + lesson.id)
      setLessons((previous) => previous?.filter((item) => item.id !== lesson.id) ?? null)
      if (edited?.id === lesson.id) {
        setEdited(null)
        setShowLessonForm(false)
      }
      if ([lesson.teacher_id, lesson.co_teacher_id, lesson.third_teacher_id].some((id) => id !== null)) {
        setWorkloadVersion((version) => version + 1)
      }
      onLessonsChanged()
      setNotice('Ders kaldırıldı.')
    })
  }

  async function copyLessons(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!copySourceId || !copyPreview?.length || copying) return
    setCopying(true)
    setCopyError('')
    setNotice('')
    try {
      const result = await post<{ copied: number; lessons: Lesson[] }>(sectionPath + '/copy-lessons', {
        source_section_id: Number(copySourceId),
        expected_lessons: copyPreview,
      })
      setLessons(result.lessons)
      onLessonsChanged()
      setNotice(result.copied + ' ders kopyalandı.')
      copyDialog.current?.close()
    } catch (failure) {
      report(failure, setCopyError, onSessionExpired)
      setCopySourceId('')
      setCopyPreview(null)
    } finally {
      setCopying(false)
    }
  }

  return (
    <section className="card section-lessons">
      <div className="actions roster-heading">
        <div className="section-lesson-heading">
          <h2>{section.name} Dersleri</h2>
          {lessons && <p className="muted">{lessons.length} ders · Haftada {lessons.reduce((sum, lesson) => sum + lesson.weekly_hours, 0)} saat</p>}
        </div>
        <div className="actions">
          {sources.length > 0 && <button className="secondary" type="button" aria-haspopup="dialog"
            disabled={pending || lessons === null} onClick={() => {
              setCopySourceId('')
              setCopyPreview(null)
              setCopyError('')
              copyDialog.current?.showModal()
            }}>Dersleri Kopyala</button>}
          <button className="primary" type="button" disabled={pending || lessons === null}
            onClick={() => { setEdited(null); setShowLessonForm(true) }}>+ Ders Ekle</button>
        </div>
      </div>
      <p className="muted">Öğretmen atamalarını Öğretmenler → Program ve uygunluk bölümünden yapabilirsin.</p>
      {error && <p className="message error" role="alert">{error}</p>}
      {notice && <p className="message success" role="status">{notice}</p>}
      {workloadError && <p className="message error" role="alert">{workloadError}</p>}
      {lessons === null ? (!error && <p role="status">Dersler yükleniyor…</p>) : (
        <>
          {showLessonForm && <form key={edited?.id ?? 'new'} className="lesson-form section-lesson-form" onSubmit={saveLesson}>
            <label>Ders Adı<input name="name" defaultValue={edited?.name} required maxLength={100} /></label>
            <label>Haftalık Saat<input name="weekly_hours" type="number" min={1}
              defaultValue={edited?.weekly_hours} required /></label>
            <details className="lesson-help roster-disclosure" onInvalid={(event) => { event.currentTarget.open = true }}>
              <summary>Ders Kuralları</summary>
              <div className="section-lesson-rules">
                <label>Günlük Sınır<input name="daily_limit" type="number" min={1}
                  defaultValue={edited?.daily_limit ?? 2} required /></label>
                <label>En Uzun Blok<input name="max_block_size" type="number" min={1}
                  defaultValue={edited?.max_block_size ?? 1} required aria-describedby="block-help" /></label>
              </div>
              <p id="block-help" className="muted">Blok 1 ise ders tek saat yerleştirilir. Blok 2, art arda iki saate de izin verir.</p>
            </details>
            <div className="actions lesson-help roster-footer">
              <button className="secondary" type="button" disabled={pending}
                onClick={() => { setEdited(null); setShowLessonForm(false) }}>Vazgeç</button>
              <button className="primary" disabled={pending}>{edited ? 'Dersi Güncelle' : 'Ders Ekle'}</button>
            </div>
          </form>}
          {lessons.length === 0 ? <p className="muted">Bu şubeye henüz ders eklenmedi.</p> : (
            <div className="table-scroll">
              <table>
                <thead><tr><th>Ders</th><th>Haftalık Saat</th><th>Öğretmen</th><th>İşlemler</th></tr></thead>
                <tbody>{lessons.map((lesson) => (
                  <tr key={lesson.id}>
                    <td>{lesson.name}</td><td>{lesson.weekly_hours}</td>
                    <td>{[lesson.teacher_id, lesson.co_teacher_id, lesson.third_teacher_id]
                      .filter((id) => id != null)
                      .map((id) => workloads?.find((teacher) => teacher.teacher_id === id)?.full_name ?? '—')
                      .join(', ') || 'Atanmadı'}</td>
                    <td><div className="actions">
                      <button className="secondary" type="button" disabled={pending}
                        aria-label={lesson.name + ' dersini düzenle'} onClick={() => {
                          setEdited(lesson)
                          setShowLessonForm(true)
                        }}>Düzenle</button>
                      <button className="secondary" type="button" disabled={pending}
                        aria-label={lesson.name + ' dersini kaldır'} onClick={() => void deleteLesson(lesson)}>Kaldır</button>
                    </div></td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          )}
        </>
      )}
      <dialog className="card teacher-create-dialog" ref={copyDialog} aria-labelledby="copy-lessons-title"
        onCancel={(event) => { if (copying) event.preventDefault() }} onClose={() => setCopySourceId('')}>
        <h2 id="copy-lessons-title">{section.name} Şubesine Ders Kopyala</h2>
        <form onSubmit={(event) => void copyLessons(event)}>
          <label>Kaynak Şube
            <select value={copySourceId} required disabled={copying} onChange={(event) => {
              setCopyPreview(null)
              setCopyError('')
              setCopySourceId(event.target.value)
            }}>
              <option value="">Kaynak şube seç</option>
              {sources.map((source) => <option key={source.id} value={source.id}>{source.name}</option>)}
            </select>
          </label>
          {copyError && <p className="message error" role="alert">{copyError}</p>}
          {copySourceId && copyPreview === null && !copyError && <p role="status">Dersler kontrol ediliyor…</p>}
          {copyPreview && (copyPreview.length === 0 ? <p>Bu kaynaktan eklenecek eksik ders yok.</p> : <>
            <p>{copyPreview.length} ders eklenecek. Mevcut derslerin ayarları korunur.</p>
            <ul>{copyPreview.map((lesson) => <li key={lesson.name}>{lesson.name} · Haftada {lesson.weekly_hours} saat</li>)}</ul>
          </>)}
          <div className="actions roster-footer">
            <button className="secondary" type="button" disabled={copying} onClick={() => copyDialog.current?.close()}>Vazgeç</button>
            <button className="primary" disabled={copying || !copyPreview?.length}>Eksik Dersleri Kopyala</button>
          </div>
        </form>
      </dialog>
    </section>
  )
}

function sectionGrade(name: string) {
  return name.match(/^\s*(\d+)(?=\D|$)/)?.[1] ?? 'other'
}

function TermSections({ termId, onSessionExpired, onOpenTeachers }: SessionProps & {
  termId: number
  onOpenTeachers: (termId: number) => void
}) {
  const [sections, setSections] = useState<Section[] | null>(null)
  const [lessonRefresh, setLessonRefresh] = useState(0)
  const [lessonCountRefresh, setLessonCountRefresh] = useState(0)
  const [lessonCounts, setLessonCounts] = useState<LessonCount[] | null>(null)
  const [lessonCountError, setLessonCountError] = useState('')
  const [defaultsError, setDefaultsError] = useState('')
  const [trash, setTrash] = useState<TrashedSection[]>([])
  const [selectedId, setSelectedId] = useState<number | null>(null)
  const [sectionForm, setSectionForm] = useState<'new' | 'rename' | null>(null)
  const [gradeFilter, setGradeFilter] = useState('')
  const [showImport, setShowImport] = useState(false)
  const [undoNotice, setUndoNotice] = useState(false)
  const importSection = useRef<HTMLDivElement>(null)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const path = '/api/terms/' + termId + '/sections'
  const selected = sections?.find((section) => section.id === selectedId)
  const latestDeletion = trash[0]?.deleted_at
  const lastDeletedSections = trash.filter((section) => section.deleted_at === latestDeletion)
  const groups = new Map<string, Section[]>()
  for (const section of sections ?? []) {
    const grade = sectionGrade(section.name)
    const group = groups.get(grade)
    if (group) group.push(section)
    else groups.set(grade, [section])
  }
  const activeGrade = groups.has(gradeFilter) && (!selected || sectionGrade(selected.name) === gradeFilter) ? gradeFilter : ''
  const visibleGroups = [...groups].filter(([grade]) => !activeGrade || grade === activeGrade)
  const countedSections = new Map(lessonCounts?.map((item) => [item.section_id, item.lesson_count]))
  const emptySections = sections?.filter((section) => countedSections.get(section.id) === 0) ?? []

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

  useEffect(() => {
    if (sections === null) return
    const controller = new AbortController()
    void api<LessonCount[]>(path + '/lesson-counts', { signal: controller.signal })
      .then((items) => {
        if (!controller.signal.aborted) { setLessonCounts(items); setLessonCountError('') }
      })
      .catch((failure: unknown) => {
        if (!controller.signal.aborted) report(failure, setLessonCountError, onSessionExpired)
      })
    return () => controller.abort()
  }, [sections, lessonRefresh, lessonCountRefresh, path, onSessionExpired])

  useEffect(() => {
    if (showImport) importSection.current?.focus()
  }, [showImport])

  function selectSection(id: number) {
    setSelectedId(id)
    setSectionForm(null)
    setError('')
  }

  async function changeSections(action: () => Promise<void>) {
    setPending(true)
    setError('')
    setDefaultsError('')
    setNotice('')
    setUndoNotice(false)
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
      const saved = sectionForm === 'rename' && selected
        ? await put<Section>('/api/sections/' + selected.id, data)
        : await post<Section>(path, data)
      setSections((previous) => sortSections([...(previous ?? []).filter((item) => item.id !== saved.id), saved]))
      setSelectedId(saved.id)
      setSectionForm(null)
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
      setSectionForm(null)
      setTrash(await api<TrashedSection[]>(path + '/trash'))
      setNotice(section ? `${section.name} çöp kutusuna taşındı.` : 'Tüm şubeler çöp kutusuna taşındı.')
      setUndoNotice(true)
    })
  }

  function applyRestoredSections(restored: Section[]) {
    const ids = new Set(restored.map((item) => item.id))
    setTrash((current) => current.filter((item) => !ids.has(item.id)))
    setSections((current) => sortSections([...(current ?? []).filter((item) => !ids.has(item.id)), ...restored]))
    if (restored[0]) setSelectedId(restored[0].id)
    setSectionForm(null)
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
      try {
        const items = sortSections(await post<Section[]>(path + '/defaults'))
        setSections(items)
        setSelectedId((id) => items.some((item) => item.id === id) ? id : items[0]?.id ?? null)
        setNotice(items.length > (sections?.length ?? 0) ? 'Eksik varsayılan şubeler eklendi.' : 'Tüm varsayılan şubeler zaten listede.')
      } catch (failure) {
        report(failure, setDefaultsError, onSessionExpired)
      }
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
      if (result.archived_empty_sections.length) {
        const archived = result.archived_empty_sections
        const ids = new Set(archived.map((section) => section.id))
        setTrash((current) => [...archived, ...current.filter((section) => !ids.has(section.id))])
        setUndoNotice(true)
        messages.push(`Dersi olmayan ${archived.length} şube çöp kutusuna taşındı: ${archived.map((section) => section.name).join(', ')}.`)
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
        <div className="actions roster-heading">
          <h2>Şubeler</h2>
          <div className="actions">
            <button className="secondary" type="button" aria-expanded={showImport}
              aria-controls={showImport ? 'school-data-import' : undefined}
              onClick={() => setShowImport((open) => !open)}>Excel’den Şube Ve Ders Yükle</button>
            <button className="primary" type="button" disabled={pending || sections === null}
              onClick={() => setSectionForm('new')}>+ Şube Ekle</button>
          </div>
        </div>
        {error && <p className="message error" role="alert">{error}</p>}
        {notice && <div className="section-notice">
          <p className="message success" role="status">{notice}</p>
          {undoNotice && latestDeletion && <button type="button" className="secondary" disabled={pending}
            onClick={() => void undoLastDelete()}>Son Silmeyi Geri Al ({lastDeletedSections.length})</button>}
        </div>}
        {sectionForm && <form className="section-copy" key={sectionForm === 'rename' ? selectedId : 'new'} onSubmit={saveSection}>
          <label>{sectionForm === 'rename' ? 'Şube Adı' : 'Yeni Şube Adı'}
            <input name="section_name" defaultValue={sectionForm === 'rename' ? selected?.name : ''}
              placeholder="9-A" required maxLength={40} disabled={pending} />
          </label>
          <div className="actions">
            <button className="secondary" type="button" disabled={pending} onClick={() => setSectionForm(null)}>Vazgeç</button>
            <button className="primary" disabled={pending}>{sectionForm === 'rename' ? 'Şubeyi Güncelle' : 'Şube Ekle'}</button>
          </div>
        </form>}
        {sections === null && !error && <p role="status">Şubeler yükleniyor…</p>}
        {sections?.length === 0 && <p className="muted">Bu döneme henüz şube eklenmedi.</p>}
      </section>
      {selected && <div className="section-workspace">
        <aside className="card section-sidebar" aria-label="Şube Listesi">
          <label>Sınıf Seviyesi
            <select value={activeGrade} disabled={pending} onChange={(event) => {
              const grade = event.target.value
              setGradeFilter(grade)
              const first = groups.get(grade)?.[0]
              if (first && sectionGrade(selected.name) !== grade) selectSection(first.id)
            }}>
              <option value="">Tüm Sınıflar</option>
              {[...groups.keys()].map((grade) => <option key={grade} value={grade}>
                {grade === 'other' ? 'Diğer Şubeler' : grade + '. Sınıf'}
              </option>)}
            </select>
          </label>
          <nav className="section-group-list" aria-label="Şubeler">
            {visibleGroups.map(([grade, group]) => <div className="section-grade-group" key={grade}>
              <h3>{grade === 'other' ? 'Diğer Şubeler' : grade + '. Sınıf'}</h3>
              <div className="actions">
                {group.map((section) => <button type="button" key={section.id} disabled={pending}
                  className={selectedId === section.id ? 'primary' : 'secondary'}
                  aria-pressed={selectedId === section.id} onClick={() => selectSection(section.id)}>{section.name}</button>)}
              </div>
            </div>)}
          </nav>
          <label className="section-mobile-select">Şube Seç
            <select value={selectedId ?? ''} disabled={pending} onChange={(event) => selectSection(Number(event.target.value))}>
              {visibleGroups.map(([grade, group]) => <optgroup key={grade} label={grade === 'other' ? 'Diğer Şubeler' : grade + '. Sınıf'}>
                {group.map((section) => <option key={section.id} value={section.id}>{section.name}</option>)}
              </optgroup>)}
            </select>
          </label>
          <details className="roster-disclosure section-selection-actions">
            <summary aria-label={selected.name + ' şube işlemleri'}>İşlemler</summary>
            <div className="actions">
              <button className="secondary" type="button" disabled={pending} onClick={() => setSectionForm('rename')}>Şube Adını Düzenle</button>
              <button className="secondary roster-danger" type="button" disabled={pending}
                onClick={() => void trashSections(selected)}>Şubeyi Sil</button>
            </div>
          </details>
        </aside>
        <LessonEditor key={selected.id + '/' + lessonRefresh} section={selected}
          sources={(sections ?? []).filter((section) => section.id !== selected.id)} onSessionExpired={onSessionExpired}
          onLessonsChanged={() => setLessonCountRefresh((value) => value + 1)} />
      </div>}
      {showImport && <div id="school-data-import" ref={importSection} tabIndex={-1}>
        <SchoolDataImport termId={termId} onImported={refreshAfterImport} onSessionExpired={onSessionExpired} />
      </div>}
      {sections && <>
        <details className="card roster-disclosure">
          <summary>Hazır Şablonlar</summary>
          <div className="section-template-options">
            <div>
              <button className="secondary" type="button" disabled={pending} onClick={() => void addDefaults()}>
                Varsayılan Şubeleri Ekle
              </button>
              <p className="muted">9–12. sınıflar için eksik A–F şubelerini oluşturur. Bu şubeler çöp kutusundaysa önce Şube Çöp Kutusu’nu boşaltın.</p>
              {defaultsError && <p className="message error" role="alert">{defaultsError}</p>}
            </div>
            <div>
              <button className="secondary" type="button" disabled={pending} onClick={() => void applyCurriculum()}>
                Örnek Ders Şablonunu Uygula
              </button>
              <p className="muted">Örnek okulun eksik şubelerini ve haftalık ders ihtiyaçlarını ekler. Mevcut ders saatleri korunur. Şablon uygulandıktan sonra dersi olmayan şubeler çöp kutusuna taşınır.</p>
            </div>
          </div>
        </details>
        <section className="card">
          {sections.length > 0 && <div className="actions section-trash-toolbar">
            <button className="secondary roster-danger" type="button" disabled={pending}
              onClick={() => void trashSections()}>Tüm Şubeleri Sil</button>
          </div>}
          <details className="roster-disclosure">
            <summary>Şube Çöp Kutusu ({trash.length})</summary>
            {trash.length > 0 && <div className="actions">
              <button className="secondary" type="button" disabled={pending} onClick={() => void restore()}>Tümünü Geri Yükle</button>
              <button className="secondary roster-danger" type="button" disabled={pending}
                onClick={() => void emptyTrash()}>Şube Çöp Kutusunu Boşalt</button>
              {!undoNotice && latestDeletion && <button className="secondary" type="button" disabled={pending}
                onClick={() => void undoLastDelete()}>Son Silmeyi Geri Al ({lastDeletedSections.length})</button>}
            </div>}
            {trash.length === 0 ? <p className="muted">Çöp kutusu boş.</p> : <ul className="duty-assignments">
              {trash.map((section) => <li key={section.id}>
                <span>{section.name}</span>
                <button className="text-button" type="button" disabled={pending}
                  aria-label={section.name + ' şubesini geri yükle'} onClick={() => void restore(section)}>Geri Yükle</button>
              </li>)}
            </ul>}
          </details>
        </section>
        {sections.length > 0 && <div className="actions section-next">
          {lessonCountError && <p className="message error" role="alert">{lessonCountError}</p>}
          {emptySections.length > 0 && <p className="muted">{emptySections.length} şubede ders tanımlanmamış. {emptySections.map((section) => section.name).join(', ')}.</p>}
          <button className="primary" type="button" disabled={pending} onClick={() => onOpenTeachers(termId)}>Öğretmenlere Git</button>
        </div>}
      </>}
    </>
  )
}

function sortSections(items: Section[]) {
  return items.sort((a, b) => a.name.localeCompare(b.name, 'tr', { numeric: true }))
}

export default function Sections({ onSessionExpired, preferredTermId, onOpenCalendar, onOpenTeachers }: SessionProps & {
  preferredTermId: number | null
  onOpenCalendar: () => void
  onOpenTeachers: (termId: number) => void
}) {
  const [terms, setTerms] = useState<Term[] | null>(null)
  const [termId, setTermId] = useState<number | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    const controller = new AbortController()
    void api<Term[]>('/api/terms', { signal: controller.signal })
      .then((items) => {
        if (controller.signal.aborted) return
        setTerms(items)
        setTermId(items.find((item) => item.id === preferredTermId)?.id ?? items[0]?.id ?? null)
      })
      .catch((failure: unknown) => {
        if (!controller.signal.aborted) report(failure, setError, onSessionExpired)
      })
    return () => controller.abort()
  }, [onSessionExpired, preferredTermId])

  return (
    <main className="workspace calendar">
      <WorkspaceHeading title="Şubeler Ve Dersler">
        {!!terms?.length && <label>Dönem
          <select value={termId ?? ''} onChange={(event) => setTermId(Number(event.target.value))}>
            {terms.map((term) => <option key={term.id} value={term.id}>{term.name}</option>)}
          </select>
        </label>}
      </WorkspaceHeading>
      {error ? <p className="message error" role="alert">{error}</p>
        : terms === null ? <p role="status">Dönemler yükleniyor…</p>
        : terms.length === 0 ? <section className="card">
          <p>Şubeleri eklemek için önce bir dönem oluştur.</p>
          <button className="primary" type="button" onClick={onOpenCalendar}>Okul Takvimine Git</button>
        </section>
        : termId !== null && <TermSections key={termId} termId={termId} onSessionExpired={onSessionExpired}
            onOpenTeachers={onOpenTeachers} />}
    </main>
  )
}
