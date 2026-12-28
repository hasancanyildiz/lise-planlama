import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { api, downloadFile, errorMessage, HttpError, post, put, remove, uploadFile } from './api'
import type { Teacher } from './api'
import { formatSchoolDate, weekdays } from './calendarData'
import type { Term } from './calendarData'
import { DutyNotes, WeekTable } from './DutyDraft'
import DutyCountImport from './DutyCountImport'

type Person = { id: number; full_name: string; locked: boolean }
type Post = { place_id: number; place_name: string; required_teachers: number; teachers: Person[] }
type Day = {
  date: string
  weekday: number
  start_time: string
  end_time: string
  deputy_principal: string | null
  deputy_teacher_id: number | null
  cancelled: boolean
  posts: Post[]
}
type Week = { starts_on: string; partial: boolean; days: Day[]; edit_revision: number; duty_notes: string[] }
type Publication = { version: number; draft_revision: number; published_at: string }
type Details = { week: Week; saved: boolean; draft_revision: number | null; published: Publication | null; published_matches: boolean }
type PlaceTotal = {
  place_id: number
  place_name: string
  assignments: number
  published_assignments: number
  adjustment: number
}
type RosterTotal = {
  teacher: { id: number; full_name: string }
  assignments: number
  published_assignments: number
  adjustment: number
  duty_exempt: boolean
  is_deputy_principal: boolean
  allowed_weekdays: number[]
  places: PlaceTotal[]
}
type Index = {
  drafts: string[]
  published: string[]
  totals: RosterTotal[]
  reference_available: boolean
}
type RosterIssue = { day: string; place_id: number | null; place_name: string; teacher_name: string; message: string }
type Preview = { week: Week; issues: string[]; unresolved: RosterIssue[] }
type SuggestionPreview = Preview & { suggestions: {
  day: string
  place_name: string
  teacher: { id: number; full_name: string }
  total_before: number
  place_before: number
  reasons: string[]
}[] }
type Candidate = { id: number; full_name: string; reason: string | null }
type DutyStatus = 'included' | 'exempt' | 'deputy'
type TotalColumn = 'name' | 'total' | 'published' | 'adjustment' | `place-${number}`
type TotalSort = { column: TotalColumn; direction: 'asc' | 'desc' }

function dutySortValue(item: RosterTotal, column: TotalColumn) {
  switch (column) {
    case 'name': return item.teacher.full_name
    case 'total': return item.assignments
    case 'published': return item.published_assignments
    case 'adjustment': return item.adjustment
    default: return item.places.find((place) => `place-${place.place_id}` === column)?.assignments ?? 0
  }
}

function DutySortHeader({ label, column, sort, onSort }: {
  label: string
  column: TotalColumn
  sort: TotalSort
  onSort: (column: TotalColumn) => void
}) {
  const active = sort.column === column
  return <th scope="col" aria-sort={active ? (sort.direction === 'asc' ? 'ascending' : 'descending') : undefined}>
    <button type="button" className="duty-sort-heading" onClick={() => onSort(column)}>
      {label}<span aria-hidden="true">{active ? (sort.direction === 'asc' ? '↑' : '↓') : '↕'}</span>
    </button>
  </th>
}

function dateAfter(iso: string, offset: number) {
  const date = new Date(iso + 'T00:00:00Z')
  date.setUTCDate(date.getUTCDate() + offset)
  return date.toISOString().slice(0, 10)
}

function mondayOf(iso: string) {
  return dateAfter(iso, -((new Date(iso + 'T00:00:00Z').getUTCDay() + 6) % 7))
}

function dayName(iso: string) {
  return weekdays[(new Date(iso + 'T00:00:00Z').getUTCDay() + 6) % 7]
}

function initialWeek(term: Term) {
  const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Istanbul' })
  return mondayOf(today < term.start_date ? term.start_date : today > term.end_date ? term.end_date : today)
}

export default function WeeklyDutyPlanner({ term, dutyDays, dutyPlaces, settingsVersion, onSessionExpired, onDutyStatusSaved, onDirtyChange, view }: {
  term: Term
  dutyDays: { weekday: number; deputy_principal: string | null; deputy_teacher_id: number | null }[]
  dutyPlaces: { id: number; required_teachers: number; weekday_requirements: Record<number, number> }[]
  settingsVersion: number
  onSessionExpired: () => void
  onDutyStatusSaved: (teacher: Teacher) => Promise<void>
  onDirtyChange: (dirty: boolean) => void
  view: 'schedule' | 'totals' | 'settings'
}) {
  const [monday, setMonday] = useState(() => initialWeek(term))
  const [details, setDetails] = useState<Details | null>(null)
  const [week, setWeek] = useState<Week | null>(null)
  const [suggestionPreview, setSuggestionPreview] = useState<SuggestionPreview | null>(null)
  const [index, setIndex] = useState<Index | null>(null)
  const [history, setHistory] = useState<Publication[]>([])
  const [historicalWeek, setHistoricalWeek] = useState<Week | null>(null)
  const [selectedVersion, setSelectedVersion] = useState('')
  const [activeCell, setActiveCell] = useState<{ day: string; placeId: number; resolving?: RosterIssue } | null>(null)
  const [candidates, setCandidates] = useState<Candidate[]>([])
  const cellDialog = useRef<HTMLDialogElement>(null)
  const [chosenTeacher, setChosenTeacher] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const [issues, setIssues] = useState<string[]>([])
  const [unresolved, setUnresolved] = useState<RosterIssue[]>([])
  const [settingsPreview, setSettingsPreview] = useState<Preview | null>(null)
  const [applySettings, setApplySettings] = useState(false)
  const [totalSearch, setTotalSearch] = useState('')
  const [wideTotals, setWideTotals] = useState(false)
  const wideTotalsButton = useRef<HTMLButtonElement>(null)
  const [totalSort, setTotalSort] = useState<TotalSort>({ column: 'total', direction: 'desc' })
  const [editingTotal, setEditingTotal] = useState<{ id: number; value: string; placeId: number | null } | null>(null)
  const [editingDays, setEditingDays] = useState<{ teacherId: number; days: number[] } | null>(null)
  const [totalsPending, setTotalsPending] = useState(false)
  const [totalsError, setTotalsError] = useState('')
  const [totalsNotice, setTotalsNotice] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [pending, setPending] = useState(false)
  const [loading, setLoading] = useState(true)
  const [showHelp, setShowHelp] = useState(false)
  const [loadVersion, setLoadVersion] = useState(0)
  useEffect(() => {
    if (!wideTotals || view !== 'totals') return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setWideTotals(false)
        wideTotalsButton.current?.focus()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [wideTotals, view])
  const lastSettingsVersion = useRef(settingsVersion)
  const base = '/api/terms/' + term.id + '/duty-weeks'
  const path = base + '/' + monday

  const handleError = useCallback((failure: unknown) => {
    if (failure instanceof HttpError && failure.status === 401) onSessionExpired()
    else setError(errorMessage(failure))
  }, [onSessionExpired])

  const refreshRecords = useCallback(async (options?: RequestInit) => {
    const [listing, versions] = await Promise.all([
      api<Index>(base + '/index', options), api<Publication[]>(path + '/history', options),
    ])
    if (options?.signal?.aborted) return
    setIndex(listing)
    setHistory(versions)
  }, [base, path])

  useEffect(() => {
    const controller = new AbortController()
    const options = { signal: controller.signal }
    void Promise.resolve().then(() => refreshRecords(options)).catch((failure: unknown) => {
      if (!controller.signal.aborted) handleError(failure)
    })
    void api<Details>(path, options).then((result) => {
      setDetails(result)
      setWeek(result.week)
    }).catch((failure: unknown) => {
      if (!controller.signal.aborted) handleError(failure)
    }).finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [path, handleError, refreshRecords, loadVersion])

  const changed = Boolean(week && (applySettings || unresolved.length || JSON.stringify(week) !== JSON.stringify(details?.week)))
  useLayoutEffect(() => {
    onDirtyChange(changed)
    return () => onDirtyChange(false)
  }, [changed, onDirtyChange])

  useEffect(() => {
    if (lastSettingsVersion.current === settingsVersion || pending) return
    lastSettingsVersion.current = settingsVersion
    if (!details?.saved && !details?.published && !changed) {
      void Promise.resolve().then(() => {
        setLoading(true)
        setError('')
        setLoadVersion((value) => value + 1)
      })
    }
  }, [settingsVersion, pending, details, changed])

  const deputies = new Map(dutyDays.map((day) => [day.weekday, day]))
  const deputiesChanged = week?.days.some((day) =>
    !day.cancelled && (day.deputy_principal !== (deputies.get(day.weekday)?.deputy_principal ?? null)
      || day.deputy_teacher_id !== (deputies.get(day.weekday)?.deputy_teacher_id ?? null)))
  const placeNames = new Map(week?.days.flatMap((day) => day.posts.map((post) => [post.place_id, post.place_name] as const)))
  const placesById = new Map(dutyPlaces.map((place) => [place.id, place]))
  const countsChanged = Boolean(week?.days.some((day) => !day.cancelled &&
    (day.posts.length !== dutyPlaces.length || day.posts.some((post) => {
      const place = placesById.get(post.place_id)
      return !place || post.required_teachers !== (place.weekday_requirements[day.weekday] ?? place.required_teachers)
    }))))
  const mismatchedCells = (week?.days ?? []).filter((day) => !day.cancelled).flatMap((day) =>
    day.posts.filter((post) => post.teachers.length !== post.required_teachers).map((post) => ({
      day, post, count: post.required_teachers - post.teachers.length,
    })))
  const missingCells = mismatchedCells.filter(({ count }) => count > 0)
  const hasAssignments = Boolean(week?.days.some((day) => !day.cancelled &&
    (day.deputy_teacher_id || day.posts.some((post) => post.teachers.length))))
  const selectedDay = week?.days.find((day) => day.date === activeCell?.day)
  const selectedPost = selectedDay?.posts.find((post) => post.place_id === activeCell?.placeId)
  const eligible = candidates.filter((candidate) => !candidate.reason)
  const totalPlaces = index?.totals[0]?.places ?? []
  const sort = totalSort.column.startsWith('place-') && !totalPlaces.some((place) => `place-${place.place_id}` === totalSort.column)
    ? { column: 'total', direction: 'desc' } as const : totalSort
  const totalQuery = totalSearch.trim().toLocaleLowerCase('tr')
  const totals = (index?.totals ?? []).filter((item) => item.teacher.full_name.toLocaleLowerCase('tr').includes(totalQuery))
    .sort((first, second) => {
      const firstValue = dutySortValue(first, sort.column)
      const secondValue = dutySortValue(second, sort.column)
      const byName = first.teacher.full_name.localeCompare(second.teacher.full_name, 'tr')
      const difference = typeof firstValue === 'number' && typeof secondValue === 'number' ? firstValue - secondValue : byName
      return (sort.direction === 'asc' ? difference : -difference) || byName
    })
  const exemptCount = index?.totals.filter((item) => item.duty_exempt && !item.is_deputy_principal).length ?? 0
  const deputyCount = index?.totals.filter((item) => item.is_deputy_principal).length ?? 0
  const weekStatus = details?.published ? 'Yayında' : details?.saved ? 'Taslak Kaydedildi' : 'Taslak Yok'
  const unpublishedChanges = details?.published && details.saved && (!details.published_matches || deputiesChanged)

  function sortByTotalColumn(column: TotalColumn) {
    if (sort.column === column) {
      setTotalSort({ column, direction: sort.direction === 'asc' ? 'desc' : 'asc' })
    } else {
      setTotalSort({ column, direction: column === 'name' ? 'asc' : 'desc' })
    }
  }

  async function downloadDutyTotals(format: 'xlsx' | 'docx') {
    if (totalsPending || !totals.length) return
    setTotalsPending(true)
    setTotalsError('')
    setTotalsNotice('')
    try {
      await downloadFile(`/api/terms/${term.id}/exports/duty-totals?format=${format}`, undefined, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Lise-Request': '1' },
        body: JSON.stringify({ teacher_ids: totals.map((item) => item.teacher.id) }),
      })
      setTotalsNotice('Nöbet sayıları indirildi.')
    } catch (failure) {
      if (failure instanceof HttpError && failure.status === 401) onSessionExpired()
      else setTotalsError(errorMessage(failure))
    } finally {
      setTotalsPending(false)
    }
  }

  async function saveDutyStatus(item: RosterTotal, status: DutyStatus) {
    if (totalsPending) return
    setTotalsPending(true)
    setTotalsError('')
    setTotalsNotice('')
    try {
      const updated = await put<Teacher>(`/api/teachers/${item.teacher.id}/duty-status`, { status })
      setIndex((current) => current ? { ...current, totals: current.totals.map((row) =>
        row.teacher.id === updated.id ? { ...row, duty_exempt: updated.duty_exempt,
          is_deputy_principal: updated.is_deputy_principal } : row) } : current)
      setTotalsNotice(`${updated.full_name} · Nöbet durumu kaydedildi.`)
      if (status !== 'included' && editingDays?.teacherId === updated.id) setEditingDays(null)
      await onDutyStatusSaved(updated)
    } catch (failure) {
      if (failure instanceof HttpError && failure.status === 401) onSessionExpired()
      else setTotalsError(errorMessage(failure))
    } finally {
      setTotalsPending(false)
    }
  }

  async function saveAllowedDays(item: RosterTotal, days: number[]) {
    if (totalsPending) return
    setTotalsPending(true)
    setTotalsError('')
    setTotalsNotice('')
    try {
      const saved = await put<number[]>(`${base}/totals/${item.teacher.id}/allowed-days`, { weekdays: days })
      setIndex((current) => current ? { ...current, totals: current.totals.map((row) =>
        row.teacher.id === item.teacher.id ? { ...row, allowed_weekdays: saved } : row) } : current)
      setEditingDays(null)
      setTotalsNotice(`${item.teacher.full_name} · Nöbet günleri kaydedildi.`)
    } catch (failure) {
      if (failure instanceof HttpError && failure.status === 401) onSessionExpired()
      else setTotalsError(errorMessage(failure))
    } finally {
      setTotalsPending(false)
    }
  }

  async function saveDutyTotal(item: RosterTotal, total: number | null, place?: PlaceTotal) {
    if (totalsPending) return
    setTotalsPending(true)
    setTotalsError('')
    setTotalsNotice('')
    try {
      const updated = await put<RosterTotal>(base + '/totals/' + item.teacher.id, {
        total, place_id: place?.place_id ?? null,
        expected_published: place?.published_assignments ?? item.places.reduce((sum, row) => sum + row.assignments, 0),
        expected_adjustment: place?.adjustment ?? item.adjustment,
      })
      setIndex((current) => current ? { ...current, totals: current.totals.map((row) =>
        row.teacher.id === updated.teacher.id ? updated : row) } : current)
      setEditingTotal(null)
      const savedPlace = updated.places.find((row) => row.place_id === place?.place_id)
      const label = savedPlace?.place_name ?? 'Genel toplam'
      setTotalsNotice(`${item.teacher.full_name} · ${label} · ${savedPlace?.assignments ?? updated.assignments} nöbet kaydedildi.`)
    } catch (failure) {
      if (failure instanceof HttpError && failure.status === 401) onSessionExpired()
      else {
        setTotalsError(errorMessage(failure))
        if (failure instanceof HttpError && failure.status === 409) {
          setEditingTotal(null)
          try { await refreshRecords() } catch (refreshError) { handleError(refreshError) }
        }
      }
    } finally {
      setTotalsPending(false)
    }
  }

  function changeWeek(date: string) {
    if (!date || date === monday) return
    if (changed && !window.confirm('Kaydedilmemiş değişiklikler var. Başka haftaya geçilsin mi?')) return
    setLoading(true)
    setDetails(null)
    setWeek(null)
    setActiveCell(null)
    setHistoricalWeek(null)
    setSelectedVersion('')
    setHistory([])
    setFile(null)
    setIssues([])
    setUnresolved([])
    setSettingsPreview(null)
    setApplySettings(false)
    setError('')
    setNotice('')
    setMonday(date)
  }

  async function run(task: () => Promise<void>) {
    setPending(true)
    setNotice('')
    setError('')
    try {
      await task()
    } catch (failure) {
      handleError(failure)
    } finally {
      setPending(false)
    }
  }

  function updatePost(dayDate: string, placeId: number, edit: (post: Post) => Post) {
    setWeek((current) => current ? { ...current, days: current.days.map((day) =>
      day.date === dayDate ? { ...day, posts: day.posts.map((post) => post.place_id === placeId ? edit(post) : post) } : day,
    ) } : current)
    setNotice('')
    setIssues([])
    setSettingsPreview(null)
  }

  function openCell(day: string, placeId: number, resolving?: RosterIssue) {
    if (!week || pending) return
    setActiveCell({ day, placeId, resolving })
    setCandidates([])
    setChosenTeacher('')
    cellDialog.current?.showModal()
    void run(async () => {
      const next = await post<Candidate[]>(path + '/candidates', { week, apply_settings: applySettings, day, place_id: placeId })
      setCandidates(next.sort((a, b) => a.full_name.localeCompare(b.full_name, 'tr')))
    })
  }

  function addTeacher() {
    const teacher = eligible.find((item) => item.id === Number(chosenTeacher))
    if (!activeCell || !selectedPost || !teacher || selectedPost.teachers.length >= selectedPost.required_teachers) return
    updatePost(activeCell.day, activeCell.placeId, (cell) => ({
      ...cell, teachers: [...cell.teachers, { id: teacher.id, full_name: teacher.full_name, locked: false }],
    }))
    if (activeCell.resolving) setUnresolved((current) => current.filter((issue) => issue !== activeCell.resolving))
    cellDialog.current?.close()
    setChosenTeacher('')
  }

  function clear() {
    if (!week || !window.confirm('Bu haftadaki öğretmen atamaları temizlensin mi?')) return
    setWeek({ ...week, days: week.days.map((day) => ({ ...day,
      posts: day.posts.map((post) => ({ ...post, teachers: [] })),
    })) })
    setActiveCell(null)
    setIssues([])
    setSettingsPreview(null)
    setNotice('İsimler temizlendi. Kaydetmeden önce gereken sayıda öğretmen atayın.')
  }

  function save() {
    if (!week || unresolved.length > 0 || countsChanged || mismatchedCells.length > 0) return
    void run(async () => {
      const saved = await put<Details>(path, { week, apply_settings: applySettings })
      setWeek(saved.week)
      setDetails({ ...saved, published: details?.published ?? null })
      setApplySettings(false)
      setIssues([])
      setNotice('Bu haftanın taslağı kaydedildi.')
      const current = await api<Details>(path)
      setDetails(current)
      setWeek(current.week)
      await refreshRecords()
    })
  }

  function publish() {
    if (!week || !hasAssignments || countsChanged || mismatchedCells.length > 0) return
    if (!window.confirm('Bu haftanın nöbet çizelgesi öğretmenlere yayımlansın mı?')) return
    void run(async () => {
      const published = await post<Publication>(path + '/publish', { edit_revision: week.edit_revision })
      const current = await api<Details>(path)
      setDetails(current)
      setWeek(current.week)
      setNotice('Hafta yayımlandı. Sürüm ' + published.version + '.')
      await refreshRecords()
    })
  }

  function deleteDraft() {
    if (!details?.saved || !week) return
    if (!window.confirm('Bu haftanın kayıtlı taslağı silinsin mi? Varsa yayımlanmış çizelge yayında kalır.')) return
    void run(async () => {
      await remove(path + '?edit_revision=' + week.edit_revision)
      const current = await api<Details>(path)
      setDetails(current)
      setWeek(current.week)
      setActiveCell(null)
      setIssues([])
      setUnresolved([])
      setApplySettings(false)
      setSettingsPreview(null)
      setNotice('Haftanın taslağı silindi.')
      await refreshRecords()
    })
  }

  function withdrawPublication() {
    if (!details?.published) return
    if (!window.confirm('Bu hafta öğretmenlerin ekranından kaldırılsın mı? Yayın geçmişi saklanır.')) return
    const version = details.published.version
    void run(async () => {
      await remove(path + '/publication?version=' + version)
      setDetails((current) => current ? { ...current, published: null, published_matches: false } : current)
      if (!changed) {
        const current = await api<Details>(path)
        setDetails(current)
        setWeek(current.week)
      }
      setNotice('Hafta yayından kaldırıldı.')
      await refreshRecords()
    })
  }

  function downloadSavedWeek(published: boolean) {
    const kind = published ? 'yayin' : 'taslak'
    void run(async () => {
      await downloadFile(path + '/export?published=' + String(published), 'nobet-' + kind + '-' + monday + '.xlsx')
    })
  }

  function previewExcel() {
    if (!file || (changed && !window.confirm('Excel önizlemesi kaydedilmemiş tabloyu değiştirsin mi?'))) return
    void run(async () => {
      const data = new FormData()
      data.set('file', file)
      const preview = await uploadFile<Preview>(path + '/excel-preview?apply_settings=' + String(applySettings), data)
      setWeek(preview.week)
      setIssues(preview.issues)
      setUnresolved(preview.unresolved)
      setActiveCell(null)
      setSettingsPreview(null)
      setNotice('Excel önizlemesi hazır. Kaydetmeden önce tabloyu ve işaretli hücreleri kontrol edin.')
    })
  }

  function previewExample() {
    if (changed && !window.confirm('Örnek hafta önizlemesi açık tablodaki değişikliklerin yerini alsın mı?')) return
    void run(async () => {
      const result = await post<Preview>(path + '/example-preview')
      setWeek(result.week)
      setUnresolved(result.unresolved)
      setIssues(result.issues)
      setSettingsPreview(null)
      setNotice('Örnek hafta önizlemesi hazır. Taslağı Kaydet ile uygulayabilirsiniz.')
    })
  }

  function previewSettings() {
    if (!week || unresolved.length) return
    void run(async () => {
      setSettingsPreview(await post<Preview>(path + '/settings-preview', { week }))
    })
  }

  function suggest() {
    if (!week || unresolved.length) return
    void run(async () => {
      const result = await post<SuggestionPreview>(path + '/suggestions', { week, apply_settings: applySettings })
      const after = result.week.days.filter((day) => !day.cancelled).flatMap((day) => day.posts)
        .reduce((sum, post) => sum + Math.max(0, post.required_teachers - post.teachers.length), 0)
      setWeek(result.week)
      setSuggestionPreview(result)
      setSettingsPreview(null)
      setIssues(result.issues)
      setNotice(!result.suggestions.length ? 'Yeni nöbet önerisi eklenmedi. Boş hücrelerin nedenlerini inceleyin.'
        : `${result.suggestions.length} nöbet önerisi eklendi. ${after ? after + ' yer boş kaldı.' : 'Tabloyu kontrol edip taslağı kaydedin.'}`)
    })
  }

  function viewVersion(version: string) {
    setSelectedVersion(version)
    setHistoricalWeek(null)
    if (!version) return
    void run(async () => {
      const result = await api<{ weeks: Week[] }>('/api/terms/' + term.id + '/duty-publications/' + version)
      setHistoricalWeek(result.weeks.find((item) => item.starts_on === monday) ?? null)
    })
  }

  function deleteVersion() {
    if (!selectedVersion || !historicalWeek) return
    const isLive = Number(selectedVersion) === details?.published?.version
    const message = isLive
      ? 'Bu sürüm yayın geçmişinden silinsin mi? Öğretmenler yayındaki çizelgeyi görmeye devam eder.'
      : 'Seçili sürüm yayın geçmişinden kalıcı olarak silinsin mi?'
    if (!window.confirm(message)) return
    void run(async () => {
      await remove(path + '/history/' + selectedVersion)
      setHistoricalWeek(null)
      setSelectedVersion('')
      const current = await api<Details>(path)
      setDetails(current)
      if (!changed) setWeek(current.week)
      setNotice(isLive ? 'Sürüm geçmişten silindi. Hafta yayında.' : 'Seçilen sürüm yayın geçmişinden silindi.')
      await refreshRecords()
    })
  }

  const savedWeeks = [...new Set([...(index?.drafts ?? []), ...(index?.published ?? [])])].sort()
  const maxWeek = mondayOf(term.end_date)
  const minWeek = mondayOf(term.start_date)

  return <>
    <section className="card section-lessons duty-schedule" hidden={view !== 'schedule'}>
    <div className="actions roster-heading duty-schedule-heading">
      <h2>Nöbet Taslağı</h2>
      <div className="actions">
      <button type="button" className="secondary" aria-expanded={showHelp} aria-controls="weekly-duty-help"
        onClick={() => setShowHelp((visible) => !visible)}>Nasıl Kullanılır?</button>
      {week && <>
        <button type="button" className="secondary" disabled={pending || unresolved.length > 0 || countsChanged
          || mismatchedCells.length > 0 || (details?.saved === true && !changed)}
          aria-describedby={mismatchedCells.length > 0 ? 'duty-count-help' : undefined}
          onClick={save}>Taslağı Kaydet</button>
        <button type="button" className="primary"
          disabled={pending || !details?.saved || changed || !hasAssignments || countsChanged
            || mismatchedCells.length > 0 || (details.published_matches && !deputiesChanged)}
          onClick={publish}>Bu Haftayı Yayımla</button>
      </>}
      </div>
    </div>
    <div id="weekly-duty-help" hidden={!showHelp}>
      <ol>
        <li>Haftanın pazartesi tarihini seçin veya Kayıtlı Haftalar listesinden bir hafta açın.</li>
        <li>Tablodan öğretmen ekleyin ya da boş Excel şablonunu doldurup Excel’i Önizle düğmesine basın.
          Excel’de aynı hücreye birden fazla öğretmen yazacaksanız her ismi ayrı satıra yazın.</li>
        <li>Nöbetçi müdür yardımcısını Haftalık Nöbet Düzeni bölümünde ayarlayın. İsimler tabloya otomatik gelir.</li>
        <li>Otomatik önerilerde önce nöbet sayısı ve yer dengesi, sonra boşlukları doldurma ve alışılan gün değerlendirilir.</li>
        <li>Her hücreye tam gereken sayıda öğretmen atayın, taslağı kaydedin ve haftayı yayımlayın.</li>
      </ol>
    </div>
    <div className="duty-week-controls duty-week-toolbar">
      <div className="actions duty-week-navigation">
      <label>Hafta Başlangıcı (Pazartesi)
        <input type="date" value={monday} min={minWeek} max={maxWeek} step={7}
          disabled={pending} onChange={(event) => changeWeek(event.target.value)} />
      </label>
      <button type="button" className="secondary" disabled={pending || monday <= minWeek}
        onClick={() => changeWeek(dateAfter(monday, -7))}>Önceki Hafta</button>
      <button type="button" className="secondary" disabled={pending || monday >= maxWeek}
        onClick={() => changeWeek(dateAfter(monday, 7))}>Sonraki Hafta</button>
      </div>
      {week && <div className="actions duty-week-status">
        <span className={'ui-status' + (details?.published ? ' ui-status-success' : '')}>{weekStatus}</span>
        {(changed || unpublishedChanges) && <span className="ui-status ui-status-warning">
          {changed ? 'Kaydedilmemiş Değişiklikler' : 'Yayımlanmamış Taslak'}
        </span>}
      </div>}
      <div className="duty-saved-weeks">
        {savedWeeks.length > 0 && <label>Kayıtlı Haftalar
          <select value={savedWeeks.includes(monday) ? monday : ''} disabled={pending}
            onChange={(event) => changeWeek(event.target.value)}>
            <option value="">Hafta seç</option>
            {savedWeeks.map((date) => <option key={date} value={date}>
              {formatSchoolDate(date)}{index?.published.includes(date) ? ' · Yayımlandı' : ' · Taslak'}
            </option>)}
          </select>
        </label>}
        {changed && <button type="button" className="secondary" disabled={pending || loading} onClick={() => {
          if (!window.confirm('Kaydedilmemiş değişiklikler geri alınsın mı?')) return
          setLoading(true)
          setWeek(null)
          setDetails(null)
          setHistoricalWeek(null)
          setSelectedVersion('')
          setActiveCell(null)
          setIssues([])
          setUnresolved([])
          setApplySettings(false)
          setSettingsPreview(null)
          setError('')
          setNotice('')
          setLoadVersion((value) => value + 1)
        }}>Kaydedilmemiş Değişiklikleri Geri Al</button>}
      </div>
    </div>
    {loading && <p role="status">Hafta yükleniyor…</p>}
    {error && <p className="message error duty-draft-error" role="alert">{error}</p>}
    {notice && <p className="message success" role="status">{notice}</p>}
    {week && <>
      <div className="actions roster-heading">
        <p className="muted">{formatSchoolDate(monday)} – {formatSchoolDate(dateAfter(monday, 6))}</p>
        <div className="actions">
          <button type="button" className="secondary" disabled={pending || countsChanged || !missingCells.length || unresolved.length > 0}
            onClick={suggest}>Boş Hücreleri Öneriyle Doldur</button>
          {(details?.saved || details?.published || changed || countsChanged) && <button type="button" className="secondary"
            disabled={pending || unresolved.length > 0} onClick={previewSettings}>Güncel Ayarları Bu Haftaya Uygula</button>}
          <details className="duty-excel-menu">
          <summary className="secondary">Excel <span aria-hidden="true">▾</span></summary>
          <div className="card duty-excel-options">
          <p className="muted">Excel’de yalnızca gün, nöbet yeri ve öğretmen isimlerini kullanın. Tarihler ve nöbet saatleri seçili haftadan alınır.</p>
          <div className="actions">
            <button className="secondary" type="button" disabled={pending || countsChanged} onClick={() => void run(async () => {
              await downloadFile(path + '/template?apply_settings=' + String(applySettings), 'nobet-' + monday + '.xlsx')
            })}>Boş Haftalık Excel Şablonunu İndir</button>
            {index?.reference_available && <button className="secondary" type="button" disabled={pending || applySettings || countsChanged} onClick={previewExample}>
              Örnek Haftayı Yükle
            </button>}
          </div>
          <form onSubmit={(event) => { event.preventDefault(); previewExcel() }}>
            {file ? <div className="teacher-import-file">
              <span>{file.name}</span>
              <button type="button" className="secondary teacher-import-remove" aria-label="Seçili Dosyayı Kaldır"
                disabled={pending} onClick={() => setFile(null)}>×</button>
            </div> : <label>Haftalık Nöbet Çizelgesi (.xlsx)
              <input type="file" accept=".xlsx" disabled={pending || countsChanged} onChange={(event) => setFile(event.target.files?.[0] ?? null)} />
            </label>}
            <button className="secondary" disabled={pending || !file || countsChanged}>Excel’i Önizle</button>
          </form>
          {(details?.saved || details?.published) && <div className="actions">
            {details.saved && <button className="secondary" type="button" disabled={pending}
              onClick={() => downloadSavedWeek(false)}>Kayıtlı Taslağı İndir</button>}
            {details.published && <button className="secondary" type="button" disabled={pending}
              onClick={() => downloadSavedWeek(true)}>Yayımlanan Haftayı İndir</button>}
          </div>}
          </div>
          </details>
        </div>
      </div>
      {settingsPreview && <section className="timetable-issues" aria-label="Nöbet ayarları önizlemesi">
        <h3>Güncel Ayarların Önizlemesi</h3>
        {settingsPreview.issues.length ? <ul>{settingsPreview.issues.map((issue, index) => <li key={index}>{issue}</li>)}</ul>
          : <p>Atamaları etkileyen ayar değişikliği yok.</p>}
        <div className="actions roster-footer">
          <button className="secondary" type="button" disabled={pending} onClick={() => setSettingsPreview(null)}>Vazgeç</button>
          <button className="primary" type="button" disabled={pending} onClick={() => {
            setWeek(settingsPreview.week)
            setApplySettings(true)
            setIssues([])
            setSettingsPreview(null)
            setNotice('Güncel ayarlar tabloya uygulandı. Değişiklikleri saklamak için taslağı kaydedin.')
          }}>Ayarlara Göre Tabloyu Güncelle</button>
        </div>
      </section>}
      {issues.length > 0 && <details open>
        <summary>Çizelge Kontrolü · {issues.length} uyarı</summary>
        <ul>{issues.map((issue, index) => <li key={index}>{issue}</li>)}</ul>
      </details>}
      {suggestionPreview?.week === week && suggestionPreview.suggestions.length > 0 && <details className="duty-suggestion-summary" open>
        <summary>Önerilen Nöbetler ({suggestionPreview.suggestions.length})</summary>
        <p className="muted">Önceki nöbet sayılarına elle yapılan düzeltmeler dahildir. Öneriler tabloyu kaydedene kadar taslakta görünür.</p>
        <ul>{suggestionPreview.suggestions.map((item) => <li key={item.teacher.id}>
          <strong>{item.teacher.full_name}</strong>
          <span>{dayName(item.day)} · {formatSchoolDate(item.day)} · {item.place_name}</span>
          <span className="muted">Önceki nöbet sayısı · Toplam {item.total_before} · Bu yerde {item.place_before}</span>
          <p>{item.reasons.length ? item.reasons.join(' ') : 'Bu gün ve yer için uygun bir aday.'}</p>
        </li>)}</ul>
      </details>}
      {unresolved.length > 0 && <section className="timetable-issues" aria-label="Düzeltilecek nöbetçiler">
        <h3>Düzeltilecek Nöbetçiler ({unresolved.length})</h3>
        <p className="muted">Taslağı kaydetmek için her ismi uygun bir öğretmenle değiştirin veya hatalı ismi önizlemeden çıkarın.</p>
        <ul className="duty-assignments">{unresolved.map((issue, index) => <li key={index}>
          <div>
            <strong>{dayName(issue.day)} · {formatSchoolDate(issue.day)} · {issue.place_name}</strong>
            <div>{issue.teacher_name} · {issue.message}</div>
          </div>
          <div className="actions">
            {issue.place_id !== null && <button type="button" className="secondary" disabled={pending}
              onClick={() => { if (issue.place_id !== null) openCell(issue.day, issue.place_id, issue) }}>İsmi Değiştir</button>}
            <button type="button" className="secondary" disabled={pending} onClick={() => {
              setUnresolved((current) => current.filter((item) => item !== issue))
            }}>Hatalı İsmi Çıkar</button>
          </div>
        </li>)}</ul>
      </section>}
      <div className="table-scroll">
        <table className="duty-week-grid" aria-label="Haftalık nöbet taslağı">
          <thead><tr><th scope="col">Nöbet yeri</th>{week.days.map((day) => <th scope="col" key={day.date}>
            {weekdays[day.weekday - 1]}<br />{formatSchoolDate(day.date)}<br />
            {day.cancelled ? 'İptal' : day.start_time.slice(0, 5) + '–' + day.end_time.slice(0, 5)}
          </th>)}</tr></thead>
          <tbody>
            <tr><th scope="row">Nöbetçi müdür yardımcısı<br /><small className="muted">Haftalık nöbet düzeninden</small></th>
              {week.days.map((day) => <td key={day.date}>
              {day.cancelled ? '—' : deputies.get(day.weekday)?.deputy_principal ?? '—'}
            </td>)}</tr>
            {[...placeNames].map(([id, name]) => <tr key={id}><th scope="row">{name}</th>{week.days.map((day) => {
              const cell = day.posts.find((post) => post.place_id === id)
              if (!cell || day.cancelled) return <td key={day.date}>—</td>
              if (cell.required_teachers === 0 && cell.teachers.length === 0) return <td key={day.date}>Kapalı</td>
              return <td key={day.date}>
                <small>{cell.teachers.length}/{cell.required_teachers} öğretmen</small>
                <ul className="duty-assignments">{cell.teachers.map((person, index) => <li key={person.id + '/' + index}>
                  <span>{person.full_name}</span>
                  <button type="button" className="text-button roster-danger" disabled={pending}
                    aria-label={person.full_name + ' nöbetini kaldır'}
                    onClick={() => updatePost(day.date, id, (post) => ({
                      ...post, teachers: post.teachers.filter((_, i) => i !== index),
                    }))}>Sil</button>
                </li>)}</ul>
                <button type="button" className="text-button" aria-haspopup="dialog" disabled={pending}
                  aria-label={weekdays[day.weekday - 1] + ' · ' + name + ' nöbet hücresini düzenle'}
                  onClick={() => openCell(day.date, id)}>{cell.teachers.length < cell.required_teachers ? 'Öğretmen Ekle' : 'Adayları Gör'}</button>
              </td>
            })}</tr>)}
          </tbody>
        </table>
      </div>
      {countsChanged && <p className="message warning" role="status">Nöbet yeri sayıları değişti. Devam etmek için güncel ayarları bu haftaya uygulayın.</p>}
      {mismatchedCells.length > 0 && <p className="message warning" role="status" id="duty-count-help">
        Kaydetmek ve yayımlamak için her hücrede gereken öğretmen sayısını tamamlayın.
      </p>}
      {mismatchedCells.length > 0 && <details className="roster-disclosure">
        <summary>Sayıları Uyuşmayan Hücreler ({mismatchedCells.length})</summary>
        <ul>{mismatchedCells.map(({ day, post, count }) => <li key={day.date + '/' + post.place_id}>
          {weekdays[day.weekday - 1]} · {post.place_name} · {Math.abs(count)} öğretmen {count > 0 ? 'eksik' : 'fazla'}
        </li>)}</ul>
      </details>}
      <div className="actions">
        {details?.saved && <button className="secondary roster-danger" type="button" disabled={pending}
          onClick={deleteDraft}>Hafta Taslağını Sil</button>}
        <button className="secondary roster-danger" type="button" disabled={pending || !week.days.some((day) => day.posts.some((post) => post.teachers.length))}
          onClick={clear}>Tablodaki Atamaları Temizle</button>
      </div>
    </>}
    {(history.length > 0 || details?.published) && <details className="roster-disclosure">
      <summary>Bu Haftanın Yayın Geçmişi</summary>
      {history.length > 0 && <label>Yayımlanan Sürüm<select value={selectedVersion} disabled={pending} onChange={(event) => viewVersion(event.target.value)}>
        <option value="">Sürüm seç</option>
        {history.map((version) => <option key={version.version} value={version.version}>Sürüm {version.version}</option>)}
      </select></label>}
      {historicalWeek && <>
        <WeekTable week={historicalWeek} />
        <button type="button" className="secondary roster-danger" disabled={pending} onClick={deleteVersion}>Sürümü Geçmişten Sil</button>
      </>}
      {details?.published && <div className="actions roster-trash-actions">
        <button className="secondary roster-danger" type="button" disabled={pending} onClick={withdrawPublication}>
          Haftayı Yayından Kaldır
        </button>
      </div>}
    </details>}
    </section>
    <section className={'card section-lessons duty-totals-panel' + (wideTotals ? ' duty-totals-wide' : '')} hidden={view !== 'totals'} aria-labelledby="duty-totals-heading">
      <div className="duty-ledger-heading">
        <div>
          <h2 id="duty-totals-heading">Öğretmen Nöbet Sayıları</h2>
          {index && <p className="muted">{index.published.length} yayımlanmış hafta</p>}
        </div>
      </div>
      {!index && <p role={error ? 'alert' : 'status'}>{error || 'Nöbet sayıları yükleniyor…'}</p>}
      {index && <>
      <details className="roster-disclosure duty-ledger-help">
        <summary>Nöbet Sayıları Nasıl Hesaplanır?</summary>
      <p className="muted">Her haftanın son sürümü sayılır.
        Yer bazındaki düzeltmeler genel toplama yansır. Ayrıca varsa mevcut genel düzeltme de toplama eklenir.</p>
      <p className="muted">Nöbet durumu seçildiğinde kaydedilir. Bu ayar tüm dönemlerde geçerlidir.</p>
      <p className="muted">Nöbet günleri seçili dönemde geçerlidir. Birden fazla gün seçebilirsiniz. Hiçbir gün seçilmezse öğretmen okulun tüm nöbet günlerinde değerlendirilebilir.</p>
      </details>
      <div className="duty-ledger-toolbar">
      <div className="actions duty-total-tools">
        <label>Öğretmen Ara<input type="search" value={totalSearch} onChange={(event) => setTotalSearch(event.target.value)} /></label>
        <label>Sırala
          <select value={sort.column === 'total' ? sort.direction : sort.column === 'name' && sort.direction === 'asc' ? 'name' : 'column'}
            onChange={(event) => {
              const value = event.target.value
              if (value === 'name') setTotalSort({ column: 'name', direction: 'asc' })
              if (value === 'asc' || value === 'desc') setTotalSort({ column: 'total', direction: value })
            }}>
            <option value="desc">Toplam · Çoktan Aza</option>
            <option value="asc">Toplam · Azdan Çoğa</option>
            <option value="name">Alfabetik</option>
            <option value="column" disabled hidden>Sütun Başlığına Göre</option>
          </select>
        </label>
      </div>
      <div className="actions duty-ledger-actions">
        <button ref={wideTotalsButton} type="button" className="secondary" aria-pressed={wideTotals}
          onClick={() => setWideTotals((current) => !current)}>{wideTotals ? 'Geniş Görünümü Kapat' : 'Geniş Tablo'}</button>
        <button type="button" className="secondary" disabled={totalsPending || !totals.length}
          onClick={() => void downloadDutyTotals('xlsx')}>Excel’e İndir</button>
        <button type="button" className="secondary" disabled={totalsPending || !totals.length}
          onClick={() => void downloadDutyTotals('docx')}>Word’e İndir</button>
      </div>
      <p className="muted duty-ledger-count" role="status">{totals.length} / {index.totals.length} öğretmen · {index.totals.length - exemptCount - deputyCount} dahil · {exemptCount} muaf · {deputyCount} müdür yardımcısı</p>
      </div>
      {totalsError && <p className="message error" role="alert">{totalsError}</p>}
      {totalsNotice && <p className="message success" role="status">{totalsNotice}</p>}
      <p className="muted duty-table-hint">Sütun başlıklarına basarak sıralayabilirsiniz. Tabloyu yatay kaydırdığınızda öğretmen adı görünür kalır.</p>
      <div className="table-scroll duty-ledger-scroll" role="region" aria-label="Yer Bazında Nöbet Sayıları" tabIndex={0}><table className="duty-totals-grid" aria-labelledby="duty-totals-heading">
        <thead><tr><DutySortHeader label="Öğretmen" column="name" sort={sort} onSort={sortByTotalColumn} />
          <th scope="col">Nöbet Durumu</th><th scope="col">Nöbet Günleri</th>
          {totalPlaces.map((place) => <DutySortHeader key={place.place_id} label={place.place_name} column={`place-${place.place_id}`} sort={sort} onSort={sortByTotalColumn} />)}
          <DutySortHeader label="Yayımlanan" column="published" sort={sort} onSort={sortByTotalColumn} />
          <DutySortHeader label="Genel Düzeltme" column="adjustment" sort={sort} onSort={sortByTotalColumn} />
          <DutySortHeader label="Toplam" column="total" sort={sort} onSort={sortByTotalColumn} />
          <th scope="col">İşlem</th></tr></thead>
        <tbody>{totals.map((item) => {
          const editing = editingTotal?.id === item.teacher.id ? editingTotal : null
          const dayEditor = editingDays?.teacherId === item.teacher.id ? editingDays : null
          const place = item.places.find((row) => row.place_id === editing?.placeId)
          return <tr key={item.teacher.id}>
          <th scope="row">{item.teacher.full_name}</th>
          <td><select aria-label={item.teacher.full_name + ' nöbet durumu'} disabled={totalsPending}
            value={item.is_deputy_principal ? 'deputy' : item.duty_exempt ? 'exempt' : 'included'}
            onChange={(event) => void saveDutyStatus(item, event.target.value as DutyStatus)}>
            <option value="included">Dahil</option>
            <option value="exempt">Muaf</option>
            <option value="deputy">Müdür Yardımcısı</option>
          </select></td>
          <td>
            {item.duty_exempt || item.is_deputy_principal ? '—' : dayEditor
              ? <form className="duty-total-form duty-day-editor" onSubmit={(event) => {
                event.preventDefault()
                void saveAllowedDays(item, dayEditor.days)
              }}>
                {weekdays.map((label, index) => {
                  const day = index + 1
                  const active = deputies.has(day)
                  const selected = dayEditor.days.includes(day)
                  if (!active && !selected) return null
                  return <label className="checkbox-label" key={day}>
                    <input type="checkbox" checked={selected} disabled={totalsPending} onChange={(event) => {
                      const days = event.target.checked ? [...dayEditor.days, day] : dayEditor.days.filter((entry) => entry !== day)
                      setEditingDays({ teacherId: item.teacher.id, days })
                    }} />
                    {label}{active ? '' : ' (Kapalı)'}
                  </label>
                })}
                <div className="actions roster-footer">
                  <button type="button" className="secondary" disabled={totalsPending} onClick={() => setEditingDays(null)}>Vazgeç</button>
                  <button className="primary" disabled={totalsPending}>Günleri Kaydet</button>
                </div>
              </form>
              : <div className="duty-day-editor">
                <span>{item.allowed_weekdays.length ? item.allowed_weekdays.map((day) => weekdays[day - 1]).join(', ') : 'Tüm Nöbet Günleri'}</span>
                <button type="button" className="text-button" disabled={totalsPending}
                  aria-label={item.teacher.full_name + ' nöbet günlerini düzenle'} onClick={() => {
                    setTotalsError('')
                    setTotalsNotice('')
                    setEditingDays({ teacherId: item.teacher.id, days: item.allowed_weekdays })
                  }}>Günleri Düzenle</button>
              </div>}
          </td>
          {totalPlaces.map(({ place_id }) => {
            const count = item.places.find((row) => row.place_id === place_id)
            return <td key={place_id} className="duty-total-number">
              {count?.assignments ?? '—'}
              {!!count?.adjustment && <small>{count.published_assignments} yayında</small>}
            </td>
          })}
          <td>{item.published_assignments}</td>
          <td>{item.adjustment > 0 ? '+' + item.adjustment : item.adjustment || '—'}</td>
          <td className="duty-ledger-total">{item.assignments}</td>
          <td>{editing ? <form className="duty-total-form" onSubmit={(event) => {
            event.preventDefault()
            void saveDutyTotal(item, Number(editing.value), place)
          }}>
            <label>Düzenlenecek Sayı
              <select value={editing.placeId ?? ''} disabled={totalsPending} onChange={(event) => {
                const selected = item.places.find((row) => row.place_id === Number(event.target.value))
                setEditingTotal({ id: item.teacher.id, placeId: selected?.place_id ?? null,
                  value: String(selected?.assignments ?? item.assignments) })
              }}>
                <option value="">Genel Toplam</option>
                {item.places.map((row) => <option key={row.place_id} value={row.place_id}>{row.place_name}</option>)}
              </select>
            </label>
            <label>Yeni Toplam
              <input type="number" min={0} max={2147483647} step={1} required value={editing.value} disabled={totalsPending}
                onChange={(event) => setEditingTotal({ ...editing, value: event.target.value })} />
            </label>
            <button className="secondary" type="button" disabled={totalsPending} onClick={() => setEditingTotal(null)}>Vazgeç</button>
            <button className="primary" disabled={totalsPending}>Kaydet</button>
            {(place?.adjustment ?? item.adjustment) !== 0 && <button className="text-button" type="button" disabled={totalsPending}
              onClick={() => void saveDutyTotal(item, null, place)}>Düzeltmeyi Kaldır</button>}
          </form> : <button className="secondary" type="button" disabled={totalsPending}
            aria-label={item.teacher.full_name + ' nöbet toplamını düzenle'} onClick={() => {
              setTotalsError('')
              setTotalsNotice('')
              setEditingTotal({ id: item.teacher.id, value: String(item.assignments), placeId: null })
            }}>Düzenle</button>}</td>
        </tr>})}{!totals.length && <tr><td colSpan={7 + totalPlaces.length} className="duty-ledger-empty">
          {index.totals.length ? 'Aramayla eşleşen öğretmen yok.' : 'Henüz öğretmen eklenmedi.'}
        </td></tr>}</tbody>
      </table></div>
      <DutyCountImport path={base + '/totals'} onSessionExpired={onSessionExpired} onSaved={refreshRecords} />
      </>}
    </section>
    <dialog ref={cellDialog} className="card timetable-edit" aria-labelledby="duty-cell-title"
      onCancel={(event) => { if (pending) event.preventDefault() }} onClose={() => { setActiveCell(null); setError('') }}>
      <h3 id="duty-cell-title">{selectedPost && selectedDay
        ? dayName(selectedDay.date) + ' · ' + selectedPost.place_name
        : 'Nöbet Hücresini Düzenle'}</h3>
      {activeCell && selectedDay && selectedPost && <form onSubmit={(event) => {
        event.preventDefault()
        addTeacher()
      }}>
        {activeCell.resolving && <p>Değiştirilecek isim · {activeCell.resolving.teacher_name}</p>}
        <p>Gerekli öğretmen sayısı <strong>{selectedPost.required_teachers}</strong></p>
        <label>Uygun Öğretmen
          <select value={chosenTeacher} disabled={pending || !eligible.length || selectedPost.teachers.length >= selectedPost.required_teachers}
            onChange={(event) => setChosenTeacher(event.target.value)}>
            <option value="">Öğretmen seç</option>
            {eligible.map((teacher) => <option key={teacher.id} value={teacher.id}>{teacher.full_name}</option>)}
          </select>
        </label>
        {pending && <p role="status">Öğretmen uygunluğu kontrol ediliyor…</p>}
        {!pending && !eligible.length && !error && <p className="muted">Bu hücreye atanabilecek öğretmen bulunamadı.</p>}
        {selectedPost.teachers.length >= selectedPost.required_teachers && <p className="muted">Hücre dolu. Öğretmeni değiştirmek için önce mevcut atamayı kaldırın.</p>}
        {error && <p className="message error" role="alert">{error}</p>}
        {candidates.some((teacher) => teacher.reason) && <details className="roster-disclosure">
          <summary>Atanamayan Öğretmenler</summary>
          <ul>{candidates.filter((teacher) => teacher.reason).map((teacher) => <li key={teacher.id}>{teacher.full_name} · {teacher.reason}</li>)}</ul>
        </details>}
        <div className="actions roster-footer">
          <button type="button" className="secondary" disabled={pending} onClick={() => cellDialog.current?.close()}>Kapat</button>
          <button className="primary" disabled={pending || !chosenTeacher || selectedPost.teachers.length >= selectedPost.required_teachers}>
            {activeCell.resolving ? 'İsmi Değiştir' : 'Öğretmeni Ekle'}
          </button>
        </div>
      </form>}
    </dialog>
    <DutyNotes notes={week?.duty_notes} />
  </>
}
