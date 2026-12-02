import { useCallback, useEffect, useState } from 'react'
import { api, downloadFile, errorMessage, HttpError, post, put, remove, uploadFile } from './api'
import type { Teacher } from './api'
import { formatSchoolDate, weekdays } from './calendarData'
import type { Term } from './calendarData'
import { DutyNotes, WeekTable } from './DutyDraft'

type Person = { id: number; full_name: string; locked: boolean }
type Post = { place_id: number; place_name: string; required_teachers: number; teachers: Person[] }
type Day = {
  date: string
  weekday: number
  start_time: string
  end_time: string
  deputy_principal: string | null
  cancelled: boolean
  posts: Post[]
}
type Week = { starts_on: string; partial: boolean; days: Day[]; edit_revision: number; duty_notes: string[] }
type Publication = { version: number; draft_revision: number; published_at: string }
type Details = { week: Week; saved: boolean; draft_revision: number | null; published: Publication | null; published_matches: boolean }
type Index = {
  drafts: string[]
  published: string[]
  totals: { teacher: { id: number; full_name: string }; assignments: number }[]
  reference_available: boolean
}

function dateAfter(iso: string, offset: number) {
  const date = new Date(iso + 'T00:00:00Z')
  date.setUTCDate(date.getUTCDate() + offset)
  return date.toISOString().slice(0, 10)
}

function mondayOf(iso: string) {
  return dateAfter(iso, -((new Date(iso + 'T00:00:00Z').getUTCDay() + 6) % 7))
}

function initialWeek(term: Term) {
  const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Istanbul' })
  return mondayOf(today < term.start_date ? term.start_date : today > term.end_date ? term.end_date : today)
}

export default function WeeklyDutyPlanner({ term, teachers, dutyDays, onSessionExpired, onReferenceSaved }: {
  term: Term
  teachers: Teacher[]
  dutyDays: { weekday: number; deputy_principal: string | null }[]
  onSessionExpired: () => void
  onReferenceSaved: () => void
}) {
  const [monday, setMonday] = useState(() => initialWeek(term))
  const [details, setDetails] = useState<Details | null>(null)
  const [week, setWeek] = useState<Week | null>(null)
  const [index, setIndex] = useState<Index | null>(null)
  const [history, setHistory] = useState<Publication[]>([])
  const [historicalWeek, setHistoricalWeek] = useState<Week | null>(null)
  const [selectedVersion, setSelectedVersion] = useState('')
  const [activeCell, setActiveCell] = useState<string | null>(null)
  const [chosenTeacher, setChosenTeacher] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const [issues, setIssues] = useState<string[]>([])
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [pending, setPending] = useState(false)
  const [loading, setLoading] = useState(true)
  const [showHelp, setShowHelp] = useState(false)
  const [loadVersion, setLoadVersion] = useState(0)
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

  const changed = week !== null && JSON.stringify(week) !== JSON.stringify(details?.week)
  const deputies = new Map(dutyDays.map((day) => [day.weekday, day.deputy_principal]))
  const deputiesChanged = week?.days.some((day) =>
    !day.cancelled && day.deputy_principal !== (deputies.get(day.weekday) ?? null))
  const placeNames = new Map(week?.days.flatMap((day) => day.posts.map((post) => [post.place_id, post.place_name] as const)))
  const assigned = new Set(week?.days.flatMap((day) => day.posts.flatMap((post) => post.teachers.map((teacher) => teacher.id))))
  const candidates = teachers.filter((teacher) => !teacher.duty_exempt && !assigned.has(teacher.id))
  const full = Boolean(week?.days.some((day) => !day.cancelled && day.posts.length > 0) &&
    week.days.every((day) => day.cancelled || day.posts.every((post) => post.teachers.length === post.required_teachers)))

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
  }

  function addTeacher(dayDate: string, post: Post) {
    const teacher = candidates.find((item) => item.id === Number(chosenTeacher))
    if (!teacher || post.teachers.length >= post.required_teachers) return
    updatePost(dayDate, post.place_id, (cell) => ({
      ...cell, teachers: [...cell.teachers, { id: teacher.id, full_name: teacher.full_name, locked: false }],
    }))
    setChosenTeacher('')
  }

  function clear() {
    if (!week || !window.confirm('Bu haftadaki öğretmen atamaları temizlensin mi?')) return
    setWeek({ ...week, days: week.days.map((day) => ({ ...day,
      posts: day.posts.map((post) => ({ ...post, teachers: [] })),
    })) })
    setActiveCell(null)
    setIssues([])
    setNotice('İsimler temizlendi. Değişikliği saklamak için Taslağı Kaydet düğmesine basın.')
  }

  function save() {
    if (!week) return
    if (issues.length && !window.confirm('Excel önizlemesinde uyarılar vardı. Tablodaki mevcut atamalar taslak olarak kaydedilsin mi?')) return
    void run(async () => {
      const saved = await put<Details>(path, { week })
      setWeek(saved.week)
      setDetails({ ...saved, published: details?.published ?? null })
      setIssues([])
      setNotice('Bu haftanın taslağı kaydedildi.')
      await refreshRecords()
    })
  }

  function publish() {
    if (!week || !window.confirm('Bu haftanın nöbet çizelgesi öğretmenlere yayımlansın mı?')) return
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
      const preview = await uploadFile<{ week: Week; issues: string[] }>(path + '/excel-preview', data)
      setWeek(preview.week)
      setIssues(preview.issues)
      setActiveCell(null)
      setNotice('Excel önizlemesi hazır. Tabloyu inceleyip Taslağı Kaydet düğmesine basın.')
    })
  }

  function usePdf() {
    if ((details?.saved || changed) && !window.confirm('Bu haftanın taslağı PDF örneğiyle değiştirilsin mi?')) return
    void run(async () => {
      await post('/api/terms/' + term.id + '/duty-draft/reference-week', {
        week_start: monday, revision: details?.draft_revision ?? null, preserve_weeks: true,
      })
      onReferenceSaved()
      const result = await api<Details>(path)
      setDetails(result)
      setWeek(result.week)
      setIssues([])
      setNotice('PDF’deki örnek, seçili haftaya taslak olarak kaydedildi.')
      await refreshRecords()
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

  return <section className="card section-lessons">
    <h2>Nöbet Taslağı</h2>
    <div>
      <button type="button" className="secondary" aria-expanded={showHelp} aria-controls="weekly-duty-help"
        onClick={() => setShowHelp((visible) => !visible)}>Nasıl Kullanılır?</button>
    </div>
    <div id="weekly-duty-help" hidden={!showHelp}>
      <ol>
        <li>Haftanın pazartesi tarihini seçin veya Kayıtlı Haftalar listesinden bir hafta açın.</li>
        <li>Tablodan öğretmen ekleyin ya da boş Excel şablonunu doldurup Excel’i Önizle düğmesine basın.
          Excel’de aynı hücreye birden fazla öğretmen yazacaksanız her ismi ayrı satıra yazın.</li>
        <li>Nöbetçi müdür yardımcısını Haftalık Nöbet Düzeni bölümünde ayarlayın. İsimler tabloya otomatik gelir.</li>
        <li>Taslağı Kaydet düğmesi tabloyu saklar. Tüm nöbet hücreleri dolduğunda Bu Haftayı Yayımla
          düğmesi çizelgeyi öğretmenlere açar.</li>
      </ol>
    </div>
    <div className="actions duty-week-controls">
      <label>Haftanın pazartesi tarihini seçiniz
        <input type="date" value={monday} min={minWeek} max={maxWeek} step={7}
          disabled={pending} onChange={(event) => changeWeek(event.target.value)} />
      </label>
      <button type="button" className="secondary" disabled={pending || monday <= minWeek}
        onClick={() => changeWeek(dateAfter(monday, -7))}>Önceki Hafta</button>
      <button type="button" className="secondary" disabled={pending || monday >= maxWeek}
        onClick={() => changeWeek(dateAfter(monday, 7))}>Sonraki Hafta</button>
      <div className="duty-saved-weeks">
        {savedWeeks.length > 0 && <label>Kayıtlı haftalar
          <select value={savedWeeks.includes(monday) ? monday : ''} disabled={pending}
            onChange={(event) => changeWeek(event.target.value)}>
            <option value="">Hafta seç</option>
            {savedWeeks.map((date) => <option key={date} value={date}>
              {formatSchoolDate(date)}{index?.published.includes(date) ? ' · Yayımlandı' : ' · Taslak'}
            </option>)}
          </select>
        </label>}
        <button type="button" className="secondary" disabled={pending || loading} onClick={() => {
          if (changed && !window.confirm('Kaydedilmemiş değişiklikler silinsin mi?')) return
          setLoading(true)
          setWeek(null)
          setDetails(null)
          setHistoricalWeek(null)
          setSelectedVersion('')
          setActiveCell(null)
          setIssues([])
          setError('')
          setNotice('')
          setLoadVersion((value) => value + 1)
        }} title="Seçili haftayı kayıttan yeniden açar.">Kayıtlı Haftadaki Değişiklikleri Geri Al</button>
      </div>
    </div>
    <p className="muted">Bu işlem kaydedilmemiş değişiklikleri geri alır ve haftanın son kaydedilen hâlini yükler.</p>
    {loading && <p role="status">Hafta yükleniyor…</p>}
    {error && <p className="message error duty-draft-error" role="alert">{error}</p>}
    {notice && <p className="message success" role="status">{notice}</p>}
    {week && <>
      <p className="muted">{details?.published ? 'Yayında bir sürüm var. ' : ''}
        {changed ? 'Kaydedilmemiş değişiklikler var.' : details?.saved ? 'Taslak kaydedildi.' : 'Bu hafta için henüz taslak kaydedilmedi.'}</p>
      <section aria-labelledby="duty-template-actions">
      <h3 id="duty-template-actions">Şablon Oluşturma ve Silme</h3>
      <div className="actions">
        <button className="secondary" type="button" disabled={pending} onClick={() => void run(async () => {
          await downloadFile(path + '/template', 'nobet-' + monday + '.xlsx')
        })}>Boş Haftalık Excel Şablonunu İndir</button>
        {details?.published && <button className="secondary" type="button" disabled={pending}
          onClick={() => downloadSavedWeek(true)}>Yayımlanan Haftayı Excel’e İndir</button>}
        {index?.reference_available && <button className="secondary" type="button" disabled={pending} onClick={usePdf}>
          Örnek Haftayı Yükle
        </button>}
        <button className="secondary" type="button" disabled={pending} onClick={clear}>Tüm Atamaları Sil</button>
      </div>
      <form onSubmit={(event) => { event.preventDefault(); previewExcel() }}>
        <label>Haftalık nöbet çizelgesi (.xlsx)
          <input key={monday} type="file" accept=".xlsx" disabled={pending} onChange={(event) => setFile(event.target.files?.[0] ?? null)} />
        </label>
        <button className="secondary" disabled={pending || !file}>Excel’i Önizle</button>
      </form>
      </section>
      {issues.length > 0 && <details open>
        <summary>Excel kontrolü · {issues.length} uyarı</summary>
        <ul>{issues.map((issue, index) => <li key={index}>{issue}</li>)}</ul>
      </details>}
      <div className="table-scroll">
        <table className="duty-week-grid" aria-label="Haftalık nöbet taslağı">
          <thead><tr><th scope="col">Nöbet yeri</th>{week.days.map((day) => <th scope="col" key={day.date}>
            {weekdays[day.weekday - 1]}<br />{formatSchoolDate(day.date)}<br />
            {day.cancelled ? 'İptal' : day.start_time.slice(0, 5) + '–' + day.end_time.slice(0, 5)}
          </th>)}</tr></thead>
          <tbody>
            <tr><th scope="row">Nöbetçi müdür yardımcısı<br /><small className="muted">Haftalık nöbet düzeninden</small></th>
              {week.days.map((day) => <td key={day.date}>
              {day.cancelled ? '—' : deputies.get(day.weekday) ?? '—'}
            </td>)}</tr>
            {[...placeNames].map(([id, name]) => <tr key={id}><th scope="row">{name}</th>{week.days.map((day) => {
              const cell = day.posts.find((post) => post.place_id === id)
              if (!cell || day.cancelled) return <td key={day.date}>—</td>
              const key = day.date + '/' + id
              return <td key={day.date}>
                <small>{cell.teachers.length}/{cell.required_teachers} öğretmen</small>
                <ul className="duty-assignments">{cell.teachers.map((person, index) => <li key={person.id + '/' + index}>
                  <span>{person.full_name}</span>
                  <button type="button" className="text-button" disabled={pending}
                    aria-label={person.full_name + ' nöbetini kaldır'}
                    onClick={() => updatePost(day.date, id, (post) => ({
                      ...post, teachers: post.teachers.filter((_, i) => i !== index),
                    }))}>Sil</button>
                </li>)}</ul>
                <button type="button" className="text-button" disabled={pending} onClick={() => {
                  setActiveCell(activeCell === key ? null : key)
                  setChosenTeacher('')
                }}>{activeCell === key ? 'Kapat' : 'Öğretmen Ekle / Sayıyı Düzenle'}</button>
                {activeCell === key && <div className="duty-cell-editor">
                  <label>Gerekli öğretmen
                    <input type="number" min={Math.max(1, cell.teachers.length)} value={cell.required_teachers} disabled={pending}
                      onChange={(event) => {
                        const count = event.target.valueAsNumber
                        if (Number.isInteger(count) && count >= Math.max(1, cell.teachers.length)) {
                          updatePost(day.date, id, (post) => ({ ...post, required_teachers: count }))
                        }
                      }} />
                  </label>
                  <label>Öğretmen
                    <select value={chosenTeacher} disabled={pending || cell.teachers.length >= cell.required_teachers}
                      onChange={(event) => setChosenTeacher(event.target.value)}>
                      <option value="">Öğretmen seç</option>
                      {candidates.map((teacher) => <option key={teacher.id} value={teacher.id}>{teacher.full_name}</option>)}
                    </select>
                  </label>
                  <button type="button" className="secondary" disabled={pending || !chosenTeacher || cell.teachers.length >= cell.required_teachers}
                    onClick={() => addTeacher(day.date, cell)}>Ekle</button>
                </div>}
              </td>
            })}</tr>)}
          </tbody>
        </table>
      </div>
      <div className="actions duty-save-actions">
        <div className="duty-save-stack">
          <button type="button" className="primary" disabled={pending || (details?.saved === true && !changed)} onClick={save}>Taslağı Kaydet</button>
          {details?.saved && <button className="secondary" type="button" disabled={pending} onClick={deleteDraft}>
            Hafta Taslağını Sil
          </button>}
        </div>
        <button type="button" className="secondary"
          disabled={pending || !details?.saved || changed || !full || (details.published_matches && !deputiesChanged)}
          onClick={publish}>Bu Haftayı Yayımla</button>
        {details?.saved && <button className="secondary" type="button" disabled={pending}
          onClick={() => downloadSavedWeek(false)}>Kayıtlı Taslağı Excel’e İndir</button>}
      </div>
      {!full && <p className="muted">Yayımlamak için her nöbet hücresinde gereken sayıda öğretmen olmalı.</p>}
    </>}
    {history.length > 0 && <details>
      <summary>Bu haftanın yayın geçmişi</summary>
      <label>Yayımlanan sürüm<select value={selectedVersion} disabled={pending} onChange={(event) => viewVersion(event.target.value)}>
        <option value="">Sürüm seç</option>
        {history.map((version) => <option key={version.version} value={version.version}>Sürüm {version.version}</option>)}
      </select></label>
      {historicalWeek && <>
        <WeekTable week={historicalWeek} />
        <button type="button" className="secondary" disabled={pending} onClick={deleteVersion}>Sürümü Geçmişten Sil</button>
      </>}
    </details>}
    {index && <details>
      <summary>Öğretmen Nöbet Sayıları</summary>
      <p className="muted">{index.published.length} yayımlanmış hafta. Her haftanın son sürümü sayılır.</p>
      <div className="table-scroll"><table>
        <thead><tr><th scope="col">Öğretmen</th><th scope="col">Yayımlanan nöbet</th></tr></thead>
        <tbody>{index.totals.map((item) => <tr key={item.teacher.id}>
          <th scope="row">{item.teacher.full_name}</th><td>{item.assignments}</td>
        </tr>)}</tbody>
      </table></div>
    </details>}
    {details?.published && <div className="actions">
      <button className="secondary" type="button" disabled={pending} onClick={withdrawPublication}>
        Haftayı Yayından Kaldır
      </button>
    </div>}
    <DutyNotes notes={week?.duty_notes} />
  </section>
}
