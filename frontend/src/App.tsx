import SchoolOverview from './SchoolOverview'
import WorkspaceHeading from './WorkspaceHeading'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { FormEvent, MouseEvent } from 'react'
import { api, downloadFile, errorMessage, HttpError, post, put, remove } from './api'
import type { Account, Teacher, TeacherCredentials } from './api'
import SchoolCalendar from './SchoolCalendar'
import Sections from './Sections'
import DutySettings from './DutySettings'
import TeacherAvailability from './TeacherAvailability'
import type { TeacherPlanningTab } from './TeacherAvailability'
import TeacherAccountImport from './TeacherAccountImport'
import StaffAccounts from './StaffAccounts'
import TeacherProgram from './TeacherProgram'
import VacantLessons from './VacantLessons'
import Files from './Files'
import TimetablePreparation from './TimetablePreparation'
import type { TimetableSourcePage } from './TimetablePreparation'
import UsageGuide from './UsageGuide'
import './App.css'
import { BrandMark, PublicHeader } from './PublicPages'

function value(form: FormData, field: string) {
  return String(form.get(field) ?? '')
}

function Login({ onLogin, notice }: { onLogin: (account: Account) => void; notice: string }) {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    setError('')
    setPending(true)

    try {
      onLogin(await post<Account>('/api/auth/login', {
        username: value(form, 'username'),
        password: value(form, 'password'),
      }))
    } catch (error) {
      setError(errorMessage(error))
    } finally {
      setPending(false)
    }
  }

  return (
    <main className="login-layout">
      <div className="login-intro">
        <BrandMark />
        <h1>Lise Planlama</h1>
        <p>Okulunuzun ders programını, nöbet çizelgesini ve boş ders görevlendirmelerini tek yerden takip edin.</p>
        <nav className="login-links" aria-label="Uygulamayı keşfet">
          <a className="secondary" href="/tanitim">Tanıtım</a>
          <a className="secondary" href="/demo">Demo</a>
        </nav>
      </div>
      <section className="login-card" aria-labelledby="login-heading">
        <h2 id="login-heading">Giriş Yap</h2>
        {notice && <p className="message success" role="status">{notice}</p>}
        <form onSubmit={submit}>
          <label>
            Kullanıcı adı
            <input name="username" autoComplete="username" maxLength={50} required />
          </label>
          <label>
            Parola
            <input name="password" type="password" autoComplete="current-password" maxLength={128} required />
          </label>
          {error && <p className="message error" role="alert">{error}</p>}
          <button className="primary" disabled={pending}>
            {pending ? 'Giriş yapılıyor…' : 'Giriş yap'}
          </button>
        </form>
      </section>
    </main>
  )
}

function InitialTeacherPassword({ onSaved, onSessionExpired }: {
  onSaved: () => void
  onSessionExpired: () => void
}) {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    const newPassword = value(data, 'new_password')
    if (newPassword !== value(data, 'confirm_password')) {
      setError('Yeni parolalar eşleşmiyor.')
      return
    }
    setPending(true)
    setError('')
    try {
      await post<void>('/api/auth/change-password', {
        current_password: value(data, 'current_password'), new_password: newPassword,
      })
      onSaved()
    } catch (failure) {
      if (failure instanceof HttpError && failure.status === 401) onSessionExpired()
      else setError(errorMessage(failure))
    } finally {
      setPending(false)
    }
  }

  return <main className="workspace">
    <section className="card teacher-password-card" aria-labelledby="initial-password-heading">
      <h1 id="initial-password-heading">Kendi Parolanızı Belirleyin</h1>
      <p>İdarenin verdiği geçici parolayı girin ve en az 12 karakterli yeni bir parola seçin.</p>
      <form onSubmit={(event) => void submit(event)}>
        <label>Geçici parola<input name="current_password" type="password" autoComplete="current-password" maxLength={128} required /></label>
        <label>Yeni parola<input name="new_password" type="password" autoComplete="new-password" minLength={12} maxLength={128} required /></label>
        <label>Yeni parola tekrar<input name="confirm_password" type="password" autoComplete="new-password" minLength={12} maxLength={128} required /></label>
        {error && <p className="message error" role="alert">{error}</p>}
        <button className="primary" disabled={pending}>{pending ? 'Kaydediliyor…' : 'Parolayı Kaydet'}</button>
      </form>
    </section>
  </main>
}

type PasswordAction = 'show' | 'export' | 'reset'

const passwordActionLabel: Record<PasswordAction, string> = {
  show: 'Parolaları Göster',
  export: 'Parolaları Excel’e İndir',
  reset: 'Öğretmen Parolalarını Yenile',
}

function AdminPasswordDialog({ action, teacherCount, onConfirm, onCancel }: {
  action: PasswordAction
  teacherCount: number
  onConfirm: (password: string) => Promise<void>
  onCancel: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)

  useEffect(() => {
    const node = dialog.current
    node?.showModal()
    return () => node?.close()
  }, [])

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const password = value(new FormData(event.currentTarget), 'admin_password')
    setPending(true)
    setError('')
    try {
      await onConfirm(password)
      onCancel()
    } catch (failure) {
      setError(errorMessage(failure))
    } finally {
      setPending(false)
    }
  }

  return <dialog ref={dialog} className="card teacher-create-dialog" aria-labelledby="admin-password-heading"
    onCancel={(event) => { event.preventDefault(); if (!pending) onCancel() }}>
    <h2 id="admin-password-heading">{passwordActionLabel[action]}</h2>
    {action === 'reset' && <p>{teacherCount} öğretmen hesabı için yeni parola oluşturulacak.
      Eski parolalar geçersiz olacak ve açık öğretmen oturumları kapanacak.</p>}
    <form onSubmit={(event) => void submit(event)}>
      <label>Mevcut yönetici parolanız
        <input name="admin_password" type="password" autoComplete="current-password" maxLength={128} disabled={pending} required />
      </label>
      {error && <p className="message error" role="alert">{error}</p>}
      <div className="actions roster-footer">
        <button className="secondary" type="button" disabled={pending} onClick={onCancel}>Vazgeç</button>
        <button className="primary" disabled={pending}>{pending ? 'İşlem sürüyor…' : 'Onayla'}</button>
      </div>
    </form>
  </dialog>
}

type TeacherFormProps = {
  teacher: Teacher | null
  resetPassword: boolean
  showNewPassword?: boolean
  onSaved: (teacher: Teacher & { temporary_password?: string | null }) => void
  onCancel: () => void
}

function TeacherForm({ teacher, resetPassword, showNewPassword, onSaved, onCancel }: TeacherFormProps) {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [automaticPassword, setAutomaticPassword] = useState(true)
  const dialog = useRef<HTMLDialogElement>(null)

  useEffect(() => {
    const node = dialog.current
    node?.showModal()
    return () => node?.close()
  }, [])

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const fields = new FormData(form)
    const password = automaticPassword ? null : value(fields, 'password')
    const account = { username: value(fields, 'username'), password }
    setError('')
    setPending(true)

    try {
      const saved = teacher
        ? resetPassword
          ? await put<Teacher>('/api/teachers/' + teacher.id + '/password', {
              password, admin_password: value(fields, 'admin_password'),
            })
          : await post<TeacherCredentials>('/api/teachers/' + teacher.id + '/account', account)
        : await post<TeacherCredentials>('/api/teachers', {
            ...account,
            full_name: value(fields, 'full_name'),
            branch: value(fields, 'branch'),
            phone: value(fields, 'phone') || null,
            target_weekly_lessons: Number(value(fields, 'target_weekly_lessons')),
            is_deputy_principal: fields.has('is_deputy_principal'),
          })
      form.reset()
      onSaved(saved)
    } catch (error) {
      setError(errorMessage(error))
    } finally {
      setPending(false)
    }
  }

  const content = (
    <>
      <h2 id="teacher-form-heading">{resetPassword ? 'Parolayı Yenile' : teacher ? 'Hesap Bağla' : 'Yeni Öğretmen Hesabı'}</h2>
      {teacher && <p className="muted linked-teacher">{teacher.full_name} · {teacher.branch}</p>}
      <form onSubmit={submit} autoComplete="off">
        {!teacher && (
          <>
            <label>
              Ad Soyad
              <input name="full_name" maxLength={120} required />
            </label>
            <label>
              Branş
              <input name="branch" maxLength={80} required />
            </label>
            <label>
              Telefon (İsteğe Bağlı)
              <input name="phone" type="tel" maxLength={20} />
            </label>
            <label>Haftalık Hedef Ders Saati
              <input name="target_weekly_lessons" type="number" min={0} max={30} step={1} required />
              <small className="muted">Yeni öğretmenlerin haftalık ders sınırı 30 saattir.</small>
            </label>
            <label className="checkbox-label">
              <input name="is_deputy_principal" type="checkbox" /> Müdür Yardımcısı
            </label>
          </>
        )}
        {!resetPassword && <label>
          Kullanıcı Adı
          <input name="username" minLength={3} maxLength={50} required />
        </label>}
        <label className="checkbox-label">
          <input type="checkbox" checked={automaticPassword} disabled={pending}
            onChange={(event) => setAutomaticPassword(event.target.checked)} />
          Otomatik Parola Oluştur
        </label>
        {automaticPassword ? <p className="muted">{showNewPassword
          ? 'Oluşturulan parola bu işlemden sonra bir kez gösterilir ve 7 gün geçerlidir.'
          : 'Oluşturulan parola 7 gün geçerli. Geçici Parolalar bölümünden görüntüleyebilir veya indirebilirsin.'}</p> : (
          <label>
            Parola
            <input name="password" type="password" autoComplete="new-password" required
              minLength={12} maxLength={128} aria-describedby="password-help" />
            <small className="muted" id="password-help">En az 12 karakter kullan.</small>
          </label>
        )}
        {resetPassword && <label>Mevcut yönetici parolanız
          <input type="password" name="admin_password" autoComplete="current-password" maxLength={128} required />
        </label>}
        {error && <p className="message error" role="alert">{error}</p>}
        <div className="actions roster-footer">
          <button className="secondary" type="button" onClick={onCancel} disabled={pending}>Vazgeç</button>
          <button className="primary" disabled={pending}>
            {pending ? 'Kaydediliyor…' : resetPassword ? 'Parolayı Yenile' : 'Hesabı Oluştur'}
          </button>
        </div>
      </form>
    </>
  )

  if (teacher) return <section className="card" aria-labelledby="teacher-form-heading">{content}</section>

  return <dialog ref={dialog} className="card teacher-create-dialog" aria-labelledby="teacher-form-heading"
    onCancel={(event) => { event.preventDefault(); if (!pending) onCancel() }}>
    {content}
  </dialog>
}

function TeacherUsernameForm({ teacher, onSaved, onCancel, onSessionExpired }: {
  teacher: Teacher
  onSaved: (teacher: Teacher) => void
  onCancel: () => void
  onSessionExpired: () => void
}) {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const fields = new FormData(form)
    setPending(true)
    setError('')
    try {
      onSaved(await put<Teacher>(`/api/teachers/${teacher.id}/username`, {
        username: value(fields, 'username'),
        admin_password: value(fields, 'admin_password'),
      }))
    } catch (failure) {
      const passwordField = form.querySelector<HTMLInputElement>('[name="admin_password"]')
      if (passwordField) passwordField.value = ''
      if (failure instanceof HttpError && failure.status === 401) onSessionExpired()
      else setError(errorMessage(failure))
    } finally {
      setPending(false)
    }
  }

  return <section className="card">
    <h2>Kullanıcı Adını Değiştir</h2>
    <p>{teacher.full_name}</p>
    <form className="stack" onSubmit={submit}>
      <label>Yeni Kullanıcı Adı<input name="username" defaultValue={teacher.username ?? ''} minLength={3} maxLength={50} required /></label>
      <label>Kendi Yönetici Parolanız<input name="admin_password" type="password" autoComplete="current-password" maxLength={128} required /></label>
      {error && <p className="message error" role="alert">{error}</p>}
      <div className="actions roster-footer">
        <button className="secondary" type="button" disabled={pending} onClick={onCancel}>Vazgeç</button>
        <button className="primary" type="submit" disabled={pending}>{pending ? 'Kaydediliyor…' : 'Kullanıcı Adını Kaydet'}</button>
      </div>
    </form>
  </section>
}

function TeacherEditForm({ teacher, onSaved, onCancel }: {
  teacher: Teacher
  onSaved: (teacher: Teacher) => void
  onCancel: () => void
}) {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const fields = new FormData(event.currentTarget)
    const limit = value(fields, 'max_weekly_lessons')
    const target = value(fields, 'target_weekly_lessons')
    setError('')
    setPending(true)
    try {
      const saved = await put<Teacher>('/api/teachers/' + teacher.id, {
        full_name: value(fields, 'full_name'),
        branch: value(fields, 'branch'),
        phone: value(fields, 'phone').trim() || null,
        max_weekly_lessons: limit === '' ? null : Number(limit),
        target_weekly_lessons: target === '' ? null : Number(target),
        duty_exempt: value(fields, 'duty_role') === 'exempt',
        is_deputy_principal: value(fields, 'duty_role') === 'deputy',
      })
      onSaved(saved)
    } catch (failure) {
      setError(errorMessage(failure))
    } finally {
      setPending(false)
    }
  }

  return (
    <section className="card" aria-labelledby="teacher-edit-heading">
      <h2 id="teacher-edit-heading">Öğretmeni Düzenle</h2>
      <form onSubmit={submit}>
        <label>Ad soyad<input name="full_name" defaultValue={teacher.full_name} maxLength={120} required /></label>
        <label>Branş<input name="branch" defaultValue={teacher.branch} maxLength={80} required /></label>
        <label>Telefon<input name="phone" type="tel" defaultValue={teacher.phone ?? ''} maxLength={20} /></label>
        <label>Haftalık hedef ders saati
          <input name="target_weekly_lessons" type="number" min={0} max={2_147_483_647} step={1}
            defaultValue={teacher.target_weekly_lessons ?? ''} />
        </label>
        <label>
          Haftalık ders sınırı
          <input name="max_weekly_lessons" type="number" min={0} max={2_147_483_647} step={1}
            defaultValue={teacher.max_weekly_lessons ?? ''} aria-describedby="weekly-limit-help" />
          <small id="weekly-limit-help" className="muted">Boş bırakırsan sınır belirlenmemiş olur. 0, ders atanamayacağı anlamına gelir.</small>
        </label>
        <label>Nöbet Rolü
          <select name="duty_role" defaultValue={teacher.is_deputy_principal ? 'deputy' : teacher.duty_exempt ? 'exempt' : 'teacher'}>
            <option value="teacher">Öğretmen</option>
            <option value="deputy">Müdür Yardımcısı</option>
            {teacher.duty_exempt && <option value="exempt">Nöbetten Muaf (Mevcut)</option>}
          </select>
        </label>
        {error && <p className="message error" role="alert">{error}</p>}
        <div className="actions roster-footer">
          <button className="secondary" type="button" onClick={onCancel} disabled={pending}>Vazgeç</button>
          <button className="primary" disabled={pending}>{pending ? 'Kaydediliyor…' : 'Değişiklikleri kaydet'}</button>
        </div>
      </form>
    </section>
  )
}

function compareTeachers(first: Teacher, second: Teacher) {
  return first.full_name.localeCompare(second.full_name, 'tr') || first.id - second.id
}

function AdminPanel({ onSessionExpired, canManageAccounts, onOpenTimetable, preferredTermId,
  onTeacherTermChange, onTeacherDirtyChange, onOpenCalendar }: {
  onSessionExpired: () => void
  canManageAccounts: boolean
  onOpenTimetable: () => void
  preferredTermId: number | null
  onTeacherTermChange: (termId: number) => void
  onTeacherDirtyChange: (dirty: boolean) => void
  onOpenCalendar: () => void
}) {
  const accountForm = useRef<HTMLDivElement>(null)
  const importSection = useRef<HTMLDivElement>(null)
  const [teachers, setTeachers] = useState<Teacher[] | null>(null)
  const [selection, setSelection] = useState<{ mode: 'edit' | 'link' | 'availability' | 'password' | 'username'; teacher: Teacher } | null>(null)
  const [planningTab, setPlanningTab] = useState<TeacherPlanningTab>('program')
  const [credentials, setCredentials] = useState<TeacherCredentials[] | null>(null)
  const [newCredentials, setNewCredentials] = useState<TeacherCredentials[]>([])
  const [passwordAction, setPasswordAction] = useState<PasswordAction | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [deleteError, setDeleteError] = useState('')
  const [trash, setTrash] = useState<Teacher[] | null>(null)
  const [trashBusy, setTrashBusy] = useState(false)
  const [exportingTeachers, setExportingTeachers] = useState(false)
  const [exportError, setExportError] = useState('')
  const [showAllTeachers, setShowAllTeachers] = useState(false)
  const [showCreateTeacher, setShowCreateTeacher] = useState(false)
  const [showImport, setShowImport] = useState(false)
  const [rosterAttempt, setRosterAttempt] = useState(0)
  const [rosterSlow, setRosterSlow] = useState(false)
  const [search, setSearch] = useState('')
  const query = search.trim().toLocaleLowerCase('tr')
  const matching = (teachers ?? []).filter((teacher) => [teacher.full_name, teacher.branch, teacher.username ?? '']
    .some((field) => field.toLocaleLowerCase('tr').includes(query)))
  const teacherAccountCount = teachers?.filter((teacher) => teacher.username !== null).length ?? 0

  useEffect(() => {
    if (selection && selection.mode !== 'availability') {
      accountForm.current?.scrollIntoView({ block: 'nearest' })
    }
  }, [selection])

  useEffect(() => {
    if (showImport) importSection.current?.focus()
  }, [showImport])

  useEffect(() => {
    const controller = new AbortController()
    const slowTimer = window.setTimeout(() => setRosterSlow(true), 4000)
    const deadline = AbortSignal.timeout(75000)
    const signal = AbortSignal.any([controller.signal, deadline])
    void api<Teacher[]>('/api/teachers', { signal })
      .then((data) => setTeachers(data.sort(compareTeachers)))
      .catch((error: unknown) => {
        if (controller.signal.aborted) return
        if (error instanceof HttpError && error.status === 401) {
          onSessionExpired()
          return
        }
        setError(deadline.aborted
          ? 'Öğretmen listesi zamanında alınamadı. Tekrar deneyebilirsin.'
          : errorMessage(error))
      })
      .finally(() => window.clearTimeout(slowTimer))
    return () => {
      controller.abort()
      window.clearTimeout(slowTimer)
    }
  }, [onSessionExpired, rosterAttempt])

  function saved(teacher: Teacher, message: string) {
    setTeachers((previous) => [...(previous ?? []).filter((item) => item.id !== teacher.id), teacher]
      .sort(compareTeachers))
    setSelection(null)
    setNotice(teacher.full_name + message)
  }

  function accountsSaved(accounts: (Teacher & { temporary_password?: string | null })[]) {
    const ids = new Set(accounts.map((teacher) => teacher.id))
    setTeachers((previous) => [...(previous ?? []).filter((teacher) => !ids.has(teacher.id)),
      ...accounts.map(({ temporary_password: _password, ...teacher }) => teacher)]
      .sort(compareTeachers))
    setNewCredentials(accounts.flatMap(({ temporary_password, ...teacher }) =>
      temporary_password ? [{ ...teacher, temporary_password }] : []))
    setCredentials(null)
    setNotice(selection?.mode === 'password' ? 'Öğretmenin parolası yenilendi.' : `${accounts.length} öğretmen hesabı oluşturuldu.`)
    setSelection(null)
  }

  async function runTrashAction(action: () => Promise<void>) {
    setTrashBusy(true)
    setDeleteError('')
    setNotice('')
    try { await action() } catch (failure) {
      if (failure instanceof HttpError && failure.status === 401) onSessionExpired()
      else setDeleteError(errorMessage(failure))
    } finally {
      setTrashBusy(false)
    }
  }

  async function loadTrash() {
    setTrash((await api<Teacher[]>('/api/teachers/trash')).sort(compareTeachers))
  }

  function removeTeachers(teacher?: Teacher) {
    const selected = teacher ? [teacher] : teachers ?? []
    if (trashBusy || !selected.length) return
    const label = teacher ? teacher.full_name : selected.length + ' öğretmenin tamamı'
    if (!window.confirm(label + ' çöp kutusuna taşınsın mı? Bağlı hesapların oturumları kapanır ve erişimleri geri yüklenene kadar durur.')) return
    const ids = new Set(selected.map((item) => item.id))
    void runTrashAction(async () => {
      if (teacher) await remove('/api/teachers/' + teacher.id)
      else await post('/api/teachers/trash/all', { teacher_ids: [...ids] })
      setTeachers((current) => current?.filter((item) => !ids.has(item.id)) ?? null)
      setCredentials(null)
      setSelection((current) => current && ids.has(current.teacher.id) ? null : current)
      if (trash !== null) await loadTrash()
      setNotice(label + ' çöp kutusuna taşındı.')
    })
  }

  function restoreFromTrash(teacher?: Teacher) {
    if (trashBusy || !trash?.length) return
    void runTrashAction(async () => {
      const restored = teacher
        ? [await post<Teacher>('/api/teachers/' + teacher.id + '/restore')]
        : await post<Teacher[]>('/api/teachers/trash/restore-all', { teacher_ids: trash.map((item) => item.id) })
      const ids = new Set(restored.map((item) => item.id))
      setTeachers((current) => [...(current ?? []).filter((item) => !ids.has(item.id)), ...restored].sort(compareTeachers))
      setTrash((current) => current?.filter((item) => !ids.has(item.id)) ?? null)
      setNotice(teacher ? teacher.full_name + ' geri yüklendi.' : restored.length + ' öğretmen geri yüklendi.')
    })
  }

  function emptyTrash() {
    if (trashBusy || !trash?.length) return
    const count = trash.length
    if (!window.confirm(count + ' öğretmen kaydı ve bağlı öğretmen hesapları kalıcı olarak silinsin mi? Bu işlem geri alınamaz.')) return
    void runTrashAction(async () => {
      try {
        await post('/api/teachers/trash/empty', { teacher_ids: trash.map((item) => item.id) })
      } catch (failure) {
        if (failure instanceof HttpError && failure.status === 409) await loadTrash()
        throw failure
      }
      setTrash([])
      setNotice(count + ' öğretmen kaydı kalıcı olarak silindi.')
    })
  }

  async function exportTeachers() {
    setExportingTeachers(true)
    setExportError('')
    try {
      await downloadFile('/api/teachers/export', 'kayitli-ogretmen-listesi.xlsx')
    } catch (failure) {
      if (failure instanceof HttpError && failure.status === 401) onSessionExpired()
      else setExportError(errorMessage(failure))
    } finally {
      setExportingTeachers(false)
    }
  }

  async function confirmPasswordAction(password: string) {
    setNotice('')
    const path = '/api/teachers/generated-passwords'
    const confirmation = { admin_password: password }
    try {
      if (passwordAction === 'show') {
        setCredentials(await post<TeacherCredentials[]>(path, confirmation))
      } else if (passwordAction === 'export') {
        await downloadFile(path + '/export', 'ogretmen-parolalari.xlsx', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Lise-Request': '1' },
          body: JSON.stringify(confirmation),
        })
      } else if (passwordAction === 'reset') {
        const result = await post<{ updated_count: number }>(path + '/reset-all', {
          ...confirmation, confirmed: true, expected_count: teacherAccountCount,
        })
        setCredentials(null)
        setNotice(`${result.updated_count} öğretmenin parolası yenilendi. Yeni parolaları görüntüleyebilir veya Excel’e indirebilirsin.`)
      }
    } catch (failure) {
      if (failure instanceof HttpError && failure.status === 401) onSessionExpired()
      else {
        if (passwordAction === 'reset' && failure instanceof HttpError && failure.status === 409) {
          setTeachers((await api<Teacher[]>('/api/teachers')).sort(compareTeachers))
        }
        throw failure
      }
    }
  }

  function openTeacherPlanning(teacher: Teacher, tab: TeacherPlanningTab) {
    setNotice('')
    setPlanningTab(tab)
    setSelection({ mode: 'availability', teacher })
  }

  if (selection?.mode === 'availability') {
    return <TeacherAvailability teacher={selection.teacher} teachers={teachers ?? []} initialTab={planningTab}
      onSelectTeacher={(teacher) => setSelection({ mode: 'availability', teacher })}
      preferredTermId={preferredTermId} onTermChange={onTeacherTermChange} onDirtyChange={onTeacherDirtyChange}
      onTeacherUpdated={(teacher) => {
        setTeachers((previous) => previous?.map((item) => item.id === teacher.id ? teacher : item) ?? null)
        setSelection((current) => current?.teacher.id === teacher.id ? { ...current, teacher } : current)
      }}
      onOpenCalendar={onOpenCalendar} onBack={() => setSelection(null)} onSessionExpired={onSessionExpired} />
  }

  return (
    <main className="workspace calendar ledger-workspace">
      <WorkspaceHeading title="Öğretmenler">
          <button type="button" className="secondary" aria-expanded={showImport} aria-controls={showImport ? 'teacher-account-import' : undefined}
            onClick={() => setShowImport((open) => !open)}>Excel’den Öğretmen Ekle</button>
          <button type="button" className="primary" aria-haspopup="dialog" onClick={() => setShowCreateTeacher(true)}>
            + Yeni Öğretmen Hesabı
          </button>
      </WorkspaceHeading>
      {notice && <p className="message success" role="status">{notice}</p>}
      {newCredentials.length > 0 && <section className="card section-lessons" aria-labelledby="new-teacher-credentials">
        <h2 id="new-teacher-credentials">Yeni Öğretmenlerin Giriş Bilgileri</h2>
        <p>Geçici parolaları ilgili öğretmenlere özel olarak iletin. Ekrandan ayrıldığınızda bu liste kapanır. Parolalar 7 gün geçerlidir.</p>
        <div className="table-scroll">
          <table>
            <thead><tr><th scope="col">Öğretmen</th><th scope="col">Kullanıcı Adı</th><th scope="col">Geçici Parola</th></tr></thead>
            <tbody>{newCredentials.map((item) => <tr key={item.id}>
              <th scope="row">{item.full_name}</th><td>{item.username}</td><td><code>{item.temporary_password}</code></td>
            </tr>)}</tbody>
          </table>
        </div>
        <div><button type="button" className="secondary" onClick={() => setNewCredentials([])}>Parolaları Gizle</button></div>
      </section>}
      {deleteError && <p className="message error" role="alert">{deleteError}</p>}
      {passwordAction && <AdminPasswordDialog action={passwordAction} teacherCount={teacherAccountCount}
        onConfirm={confirmPasswordAction} onCancel={() => setPasswordAction(null)} />}
      <div className="admin-grid">
        <section className="card roster" aria-labelledby="roster-heading">
          <h2 id="roster-heading">Öğretmen Listesi</h2>
          {!!teachers?.length && <div className="actions roster-tools ledger-toolbar">
            <label>Öğretmen Ara<input type="search" value={search} placeholder="Ad soyad, branş veya kullanıcı adı"
              onChange={(event) => { setSearch(event.target.value); setShowAllTeachers(false) }} /></label>
            {matching.length > 10 && (
              <button type="button" className="secondary" aria-expanded={showAllTeachers} aria-controls="teacher-roster-table"
                onClick={() => setShowAllTeachers((visible) => !visible)}>
                {showAllTeachers ? 'İlk 10 Öğretmeni Göster' : `Tümünü Göster (${matching.length})`}
              </button>
            )}
            <button type="button" className="secondary" disabled={exportingTeachers || trashBusy}
              onClick={() => void exportTeachers()}>
              {exportingTeachers ? 'Excel hazırlanıyor…' : 'Öğretmen Listesini Excel’e İndir'}
            </button>
          </div>}
          {!!matching.length && <p className="muted roster-result" role="status">
            {query ? `${teachers?.length} öğretmenden ${matching.length} eşleşme · ` : ''}
            {matching.length} {query ? 'eşleşmeden' : 'öğretmenden'} {showAllTeachers ? matching.length : Math.min(10, matching.length)} kayıt gösteriliyor.
          </p>}
          {exportError && <p className="message error" role="alert">{exportError}</p>}
          {error ? <div className="actions">
              <p className="message error" role="alert">{error}</p>
              <button type="button" className="secondary" onClick={() => {
                setError('')
                setRosterSlow(false)
                setRosterAttempt((attempt) => attempt + 1)
              }}>Tekrar Dene</button>
            </div>
            : teachers === null ? <div className="message roster-loading" role="status">
                <strong>Öğretmenler yükleniyor…</strong>
                {rosterSlow && <p>Sunucu henüz yanıt vermedi. Liste hazır olduğunda burada görünecek.</p>}
              </div>
            : teachers.length === 0 ? <p className="muted empty">Henüz öğretmen kaydı yok.</p>
            : matching.length === 0 ? <p className="muted empty" role="status">Aramayla eşleşen öğretmen bulunamadı.</p>
            : (
              <div className="table-scroll ledger-table" role="region" aria-label="Öğretmen listesi" tabIndex={0}>
                <table id="teacher-roster-table">
                    <thead>
                      <tr>
                        <th scope="col">Ad Soyad</th><th scope="col">Branş</th><th scope="col">Kullanıcı Adı</th>
                        <th scope="col">Hedef Saat</th><th scope="col">Ders Sınırı</th><th scope="col">Nöbet</th><th scope="col">İşlem</th>
                      </tr>
                    </thead>
                  <tbody>
                    {(showAllTeachers ? matching : matching.slice(0, 10)).map((teacher) => (
                      <tr key={teacher.id}>
                        <th scope="row">{teacher.full_name}</th>
                        <td>{teacher.branch}</td>
                        <td>
                          {teacher.username ?? (
                            <button className="secondary" type="button" onClick={() => {
                              setNotice('')
                              setSelection({ mode: 'link', teacher })
                            }}>
                              Hesap Bağla
                            </button>
                          )}
                        </td>
                        <td className="ledger-number">{teacher.target_weekly_lessons ?? '—'}</td>
                        <td className="ledger-number">{teacher.max_weekly_lessons ?? 'Belirlenmedi'}</td>
                        <td>{teacher.is_deputy_principal ? 'Müdür Yardımcısı' : teacher.duty_exempt ? 'Muaf' : 'Dahil'}</td>
                        <td>
                          <div className="actions roster-row-actions">
                            <button className="secondary" type="button" aria-label={teacher.full_name + ' ders programı'}
                              onClick={() => openTeacherPlanning(teacher, 'program')}>Ders Programı</button>
                            <button className="secondary" type="button" aria-label={teacher.full_name + ' ders uygunluğu'}
                              onClick={() => openTeacherPlanning(teacher, 'availability')}>Uygunluk</button>
                            <details className="roster-row-menu">
                              <summary aria-label={teacher.full_name + ' işlemleri'}>İşlemler</summary>
                              <button className="secondary" type="button" onClick={(event) => {
                                event.currentTarget.closest('details')?.removeAttribute('open')
                                setNotice('')
                                setSelection({ mode: 'edit', teacher })
                              }}>Düzenle</button>
                              {canManageAccounts && teacher.username && <button className="secondary" type="button" onClick={(event) => {
                                event.currentTarget.closest('details')?.removeAttribute('open')
                                setNotice('')
                                setSelection({ mode: 'username', teacher })
                              }}>Kullanıcı Adını Değiştir</button>}
                              {canManageAccounts && teacher.username && <button className="secondary" type="button" onClick={(event) => {
                                event.currentTarget.closest('details')?.removeAttribute('open')
                                setNotice('')
                                setSelection({ mode: 'password', teacher })
                              }}>Parolayı Yenile</button>}
                              {canManageAccounts && <button className="secondary roster-danger" type="button" disabled={trashBusy}
                                aria-label={teacher.full_name + ' kaydını sil'} onClick={() => removeTeachers(teacher)}>Sil</button>}
                            </details>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
        </section>
        {selection && <div ref={accountForm}>
          {selection.mode === 'edit' ? (
            <TeacherEditForm key={selection.teacher.id} teacher={selection.teacher}
              onSaved={(teacher) => saved(teacher, ' bilgileri güncellendi.')} onCancel={() => setSelection(null)} />
          ) : selection.mode === 'username' ? (
            <TeacherUsernameForm key={selection.teacher.id} teacher={selection.teacher}
              onSaved={(teacher) => saved(teacher, ' kullanıcı adı güncellendi.')} onCancel={() => setSelection(null)}
              onSessionExpired={onSessionExpired} />
          ) : (
            <TeacherForm key={selection.mode + '/' + selection.teacher.id} teacher={selection.teacher}
              resetPassword={selection.mode === 'password'}
              showNewPassword={!canManageAccounts}
              onSaved={(teacher) => accountsSaved([teacher])} onCancel={() => setSelection(null)} />
          )}
        </div>}
      </div>
      {showCreateTeacher && <TeacherForm teacher={null} resetPassword={false} showNewPassword={!canManageAccounts}
        onSaved={(teacher) => {
          setShowCreateTeacher(false)
          accountsSaved([teacher])
        }} onCancel={() => setShowCreateTeacher(false)} />}
      {showImport && <div id="teacher-account-import" ref={importSection} tabIndex={-1}>
        <TeacherAccountImport onSaved={accountsSaved} onSessionExpired={onSessionExpired} />
      </div>}
      {canManageAccounts && <>
        <details className="card roster-disclosure" onToggle={(event) => {
          if (!event.currentTarget.open) setCredentials(null)
        }}>
          <summary>Geçici Parolalar</summary>
          <p className="muted">Geçici parolalar 7 gün geçerlidir. Öğretmen kendi parolasını belirlediğinde geçici parola burada görünmez.</p>
          {credentials?.length === 0 && <p className="muted">Görüntülenebilen geçici parola yok.</p>}
          {credentials && credentials.length > 0 && <div className="table-scroll"><table>
            <thead><tr><th scope="col">Öğretmen</th><th scope="col">Kullanıcı Adı</th><th scope="col">Parola</th></tr></thead>
            <tbody>{credentials.map((item) => <tr key={item.id}>
              <td>{item.full_name}</td><td>{item.username}</td><td><code>{item.temporary_password}</code></td>
            </tr>)}</tbody>
          </table></div>}
          <div className="actions">
            <button type="button" className="secondary" aria-expanded={credentials !== null}
              onClick={() => credentials ? setCredentials(null) : setPasswordAction('show')}>
              {credentials ? 'Parolaları Gizle' : 'Parolaları Göster'}
            </button>
            <button type="button" className="secondary" aria-haspopup="dialog"
              onClick={() => setPasswordAction('export')}>Excel’e İndir</button>
            <button type="button" className="secondary" aria-haspopup="dialog" disabled={!teacherAccountCount || trashBusy}
              onClick={() => setPasswordAction('reset')}>Tüm Parolaları Yenile</button>
          </div>
        </details>
        <section className="card">
          <details className="roster-disclosure" onToggle={(event) => {
            if (event.currentTarget.open && !trashBusy) void runTrashAction(loadTrash)
          }}>
            <summary>Öğretmen Çöp Kutusu{trash && (' (' + trash.length + ')')}</summary>
            {trash === null && <p className="muted">{trashBusy ? 'Yükleniyor…' : 'Çöp kutusunu yüklemek için yeniden açın.'}</p>}
            {trash?.length === 0 && <p className="muted">Çöp kutusu boş.</p>}
            {!!trash?.length && <>
              <div className="actions">
                <button type="button" className="secondary" disabled={trashBusy}
                  onClick={() => restoreFromTrash()}>Tümünü Geri Yükle</button>
                <button type="button" className="secondary roster-danger" disabled={trashBusy}
                  onClick={emptyTrash}>Çöp Kutusunu Boşalt</button>
              </div>
              <div className="table-scroll"><table>
                <thead><tr><th scope="col">Ad Soyad</th><th scope="col">Branş</th><th scope="col">Kullanıcı Adı</th><th scope="col">İşlem</th></tr></thead>
                <tbody>{trash.map((teacher) => <tr key={teacher.id}>
                  <td>{teacher.full_name}</td><td>{teacher.branch}</td><td>{teacher.username ?? '—'}</td>
                  <td><button type="button" className="secondary" disabled={trashBusy} onClick={() => restoreFromTrash(teacher)}
                    aria-label={teacher.full_name + ' kaydını geri yükle'}>Geri Yükle</button></td>
                </tr>)}</tbody>
              </table></div>
            </>}
          {!!teachers?.length && <div className="actions roster-trash-actions">
            <button type="button" className="secondary roster-danger" disabled={trashBusy}
              onClick={() => removeTeachers()}>Tüm Öğretmenleri Sil</button>
          </div>}
          </details>
        </section>
      </>}
      {!!teachers?.length && <div className="actions roster-footer">
        <button type="button" className="primary" onClick={onOpenTimetable}>Ders Programına Git</button>
      </div>}
    </main>
  )
}

function ServiceStatus({ inSidebar = false, showVersion = false }: { inSidebar?: boolean; showVersion?: boolean }) {
  const [status, setStatus] = useState('')
  const [pending, setPending] = useState(false)

  async function check() {
    setPending(true)
    setStatus('Kontrol ediliyor…')
    try {
      const result = await api<{ status: string }>('/health')
      setStatus(result.status === 'ok' ? 'ok' : 'Beklenmeyen yanıt')
    } catch (error) {
      setStatus(errorMessage(error))
    } finally {
      setPending(false)
    }
  }

  return (
    <footer className={inSidebar ? 'sidebar-status' : 'footer'}>
      <button className="text-button" type="button" disabled={pending} onClick={check}>Sistem Durumunu Kontrol Et</button>
      <span className="muted" role="status">{status && (status === 'ok' ? 'Sistem çalışıyor.' : status)}</span>
      {showVersion && <span className="muted login-version">Sürüm {appVersion}</span>}
    </footer>
  )
}

type AdminPage = TimetableSourcePage | 'home' | 'duty' | 'timetable' | 'vacant-lessons' | 'files' | 'staff' | 'guide'

const appVersion = '0.29'

const managementNavigation: { label: string; pages: [AdminPage, string][] }[] = [
  { label: 'Planlama', pages: [
    ['calendar', 'Okul Takvimi'], ['sections', 'Şubeler Ve Dersler'], ['teachers', 'Öğretmenler'],
    ['timetable', 'Ders Programı'], ['duty', 'Nöbet Ayarları'], ['vacant-lessons', 'Boş Dersler'],
  ] },
  { label: 'Yönetim', pages: [
    ['files', 'Dosyalar'], ['staff', 'İdari Personel'], ['guide', 'Kullanım Rehberi'],
  ] },
]

function pageHref(page: AdminPage) {
  return page === 'home' ? '/' : `/?page=${page}`
}

function pageFromLocation(): AdminPage {
  const requested = new URLSearchParams(window.location.search).get('page')
  return managementNavigation.flatMap(({ pages }) => pages).find(([page]) => page === requested)?.[0] ?? 'home'
}

function Brand({ onHome, isHome }: { onHome?: (event: MouseEvent<HTMLAnchorElement>) => void; isHome: boolean }) {
  if (!onHome) return <span className="brand">Lise Planlama</span>
  return (
    <a href={pageHref('home')} className="brand brand-home" aria-label="Lise Planlama Ana Ekran"
      aria-current={isHome ? 'page' : undefined} onClick={onHome}>
      <BrandMark />
      Lise Planlama
    </a>
  )
}

function App() {
  const [account, setAccount] = useState<Account | null | undefined>(undefined)
  const [loginNotice, setLoginNotice] = useState('')
  const [startupError, setStartupError] = useState('')
  const [logoutError, setLogoutError] = useState('')
  const [loggingOut, setLoggingOut] = useState(false)
  const [requestedPage, setRequestedPage] = useState(pageFromLocation)
  const [setupTermId, setSetupTermId] = useState<number | null>(null)
  const [navigationOpen, setNavigationOpen] = useState(false)
  const navigationToggle = useRef<HTMLButtonElement>(null)
  const teacherDirty = useRef(false)
  const setTeacherDirty = useCallback((dirty: boolean) => { teacherDirty.current = dirty }, [])
  const dutyDirty = useRef(false)
  const setDutyDirty = useCallback((dirty: boolean) => { dutyDirty.current = dirty }, [])
  const canLeaveDutyEditor = useCallback(() =>
    !dutyDirty.current || window.confirm('Kaydedilmemiş nöbet değişiklikleri var. Devam etmek istiyor musunuz?'), [])
  const canLeavePlanningPage = useCallback(() =>
    (!teacherDirty.current || window.confirm('Kaydedilmemiş uygunluk değişiklikleri var. Devam etmek istiyor musunuz?'))
    && canLeaveDutyEditor(), [canLeaveDutyEditor])
  const canManageAccounts = account?.role === 'admin'
  const canPlan = (canManageAccounts || account?.role === 'staff') && !account?.password_change_required
  const adminPage = requestedPage === 'staff' && !canManageAccounts ? 'home' : requestedPage
  const handleExpired = useCallback(() => {
    setNavigationOpen(false)
    setAccount(null)
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    void api<Account>('/api/auth/me', { signal: controller.signal })
      .then(setAccount)
      .catch((error: unknown) => {
        if (controller.signal.aborted) return
        if (!(error instanceof HttpError && error.status === 401)) {
          setStartupError(errorMessage(error))
        }
        setAccount(null)
      })
    return () => controller.abort()
  }, [])

  async function logout() {
    if (!canLeavePlanningPage()) return
    setLogoutError('')
    setLoggingOut(true)
    try {
      await post<void>('/api/auth/logout')
      handleExpired()
    } catch (error) {
      setLogoutError(errorMessage(error))
    } finally {
      setLoggingOut(false)
    }
  }

  useEffect(() => {
    function restorePage() {
      const next = pageFromLocation()
      if (next !== requestedPage && !canLeavePlanningPage()) {
        window.history.pushState(null, '', pageHref(requestedPage))
        return
      }
      setRequestedPage(next)
      setNavigationOpen(false)
    }
    window.addEventListener('popstate', restorePage)
    return () => window.removeEventListener('popstate', restorePage)
  }, [requestedPage, canLeavePlanningPage])

  function openPlanningPage(page: AdminPage, termId?: number) {
    if (page !== adminPage && !canLeavePlanningPage()) return
    if (termId !== undefined) setSetupTermId(termId)
    if (page !== pageFromLocation()) window.history.pushState(null, '', pageHref(page))
    setRequestedPage(page)
    if (navigationOpen) navigationToggle.current?.focus()
    setNavigationOpen(false)
  }

  function followPageLink(event: MouseEvent<HTMLAnchorElement>, page: AdminPage) {
    if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    openPlanningPage(page)
  }

  const isHome = canPlan && adminPage === 'home'
  const navigation = managementNavigation.map(({ label, pages }) => ({
    label, pages: pages.filter(([page]) => page !== 'staff' || canManageAccounts),
  }))
  const accountPanel = account && <div className="topbar-account">
    <span>{account.full_name ?? account.username}</span>
    <button className="secondary" type="button" onClick={logout} disabled={loggingOut}>
      {loggingOut ? 'Çıkış Yapılıyor…' : 'Çıkış Yap'}
    </button>
  </div>

  return (
    <div className={canPlan ? 'page management-shell' : 'page'}>
      {account === undefined ? (
        <main className="workspace"><p role="status">Oturum kontrol ediliyor…</p></main>
      ) : account === null ? (
        <>
          <PublicHeader />
          {startupError && <p className="startup-error message error" role="alert">{startupError}</p>}
          <Login notice={loginNotice} onLogin={(signedIn) => {
            setStartupError('')
            setLoginNotice('')
            setRequestedPage(pageFromLocation())
            setSetupTermId(null)
            setAccount(signedIn)
          }} />
        </>
      ) : (
        <>
          <header className={canPlan ? `management-sidebar${isHome ? ' management-sidebar-home' : ''}` : 'topbar'}
            onKeyDown={(event) => {
              if (event.key !== 'Escape' || !navigationOpen) return
              setNavigationOpen(false)
              navigationToggle.current?.focus()
            }}>
            {canPlan ? <div className="management-sidebar-heading">
              <Brand onHome={(event) => followPageLink(event, 'home')} isHome={isHome} />
              <button ref={navigationToggle} className="secondary management-nav-toggle" type="button"
                aria-expanded={navigationOpen} aria-controls="management-navigation"
                onClick={() => setNavigationOpen((open) => !open)}>Menü</button>
            </div> : <Brand isHome={false} />}
            {canPlan && (
              <nav id="management-navigation" className="management-nav" aria-label="Yönetim Menüleri"
                data-expanded={navigationOpen}>
                {navigation.map(({ label, pages }) => <div className="management-nav-group" key={label}>
                  <span>{label}</span>
                  {pages.map(([page, title]) =>
                    <a href={pageHref(page)} key={page} aria-current={adminPage === page ? 'page' : undefined}
                      onClick={(event) => followPageLink(event, page)}>{title}</a>)}
                </div>)}
              </nav>
            )}
            {!isHome && accountPanel}
            {canPlan && <ServiceStatus inSidebar />}
          </header>
          {logoutError && <p className="startup-error message error" role="alert">{logoutError}</p>}
          {canPlan
            ? adminPage === 'home'
              ? <main className="workspace management-home">
                  <WorkspaceHeading title="Ana Ekran">{accountPanel}</WorkspaceHeading>
                  <SchoolOverview onOpenPage={openPlanningPage} onSessionExpired={handleExpired}>
                    <div className="management-home-grid">
                      {navigation.map(({ label, pages }) => <section className="management-home-group" key={label} aria-label={label}>
                        <h2>{label}</h2>
                        <ul>{pages.map(([page, title]) => <li key={page}>
                          <a href={pageHref(page)} onClick={(event) => followPageLink(event, page)}>
                            {title}<span className="management-home-arrow" aria-hidden="true" />
                          </a>
                        </li>)}</ul>
                      </section>)}
                    </div>
                  </SchoolOverview>
                </main>
              : adminPage === 'guide'
              ? <UsageGuide onOpenPage={openPlanningPage} pageOrder={navigation.flatMap(({ pages }) =>
                  pages.map(([page]) => page))} />
              : adminPage === 'calendar'
              ? <SchoolCalendar onSessionExpired={handleExpired} preferredTermId={setupTermId}
                  onOpenSections={(termId) => openPlanningPage('sections', termId)} />
              : adminPage === 'sections'
                ? <Sections onSessionExpired={handleExpired} preferredTermId={setupTermId}
                    onOpenCalendar={() => openPlanningPage('calendar')} onOpenTeachers={(termId) => openPlanningPage('teachers', termId)} />
                : adminPage === 'duty'
                  ? <DutySettings onSessionExpired={handleExpired} onDirtyChange={setDutyDirty} canLeave={canLeaveDutyEditor} preferredTermId={setupTermId} />
                  : adminPage === 'timetable'
                    ? <TimetablePreparation onSessionExpired={handleExpired} preferredTermId={setupTermId} onOpenSource={openPlanningPage} />
                    : adminPage === 'vacant-lessons'
                      ? <VacantLessons onSessionExpired={handleExpired} preferredTermId={setupTermId} />
                      : adminPage === 'files'
                        ? <Files onSessionExpired={handleExpired} />
                        : adminPage === 'staff' && canManageAccounts
                          ? <StaffAccounts adminUsername={account.username} onAccountUpdated={setAccount} onSessionExpired={handleExpired} />
                          : <AdminPanel onSessionExpired={handleExpired} canManageAccounts={canManageAccounts}
                              preferredTermId={setupTermId} onTeacherTermChange={setSetupTermId}
                              onTeacherDirtyChange={setTeacherDirty} onOpenCalendar={() => openPlanningPage('calendar', setupTermId ?? undefined)}
                              onOpenTimetable={() => openPlanningPage('timetable')} />
            : account.password_change_required ? <InitialTeacherPassword onSessionExpired={handleExpired}
              onSaved={() => {
                setLoginNotice('Parolanız güncellendi. Yeni parolanızla giriş yapın.')
                handleExpired()
              }} />
            : <TeacherProgram onSessionExpired={handleExpired} />}
          {canPlan && <footer className="management-version">Sürüm {appVersion}</footer>}
        </>
      )}
      {!canPlan && <ServiceStatus showVersion={account === null} />}
    </div>
  )
}

export default App

