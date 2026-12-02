import { useCallback, useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { api, downloadFile, errorMessage, HttpError, post, put, remove } from './api'
import type { Account, Teacher, TeacherCredentials } from './api'
import SchoolCalendar from './SchoolCalendar'
import Sections from './Sections'
import DutySettings from './DutySettings'
import TeacherAvailability from './TeacherAvailability'
import TeacherAccountImport from './TeacherAccountImport'
import TeacherTimetableImport from './TeacherTimetableImport'
import StaffAccounts from './StaffAccounts'
import TeacherProgram from './TeacherProgram'
import VacantLessons from './VacantLessons'
import Files from './Files'
import TimetablePreparation from './TimetablePreparation'
import type { TimetableSourcePage } from './TimetablePreparation'
import './App.css'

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
        <h1>Lise Planlama</h1>
        <p>Öğretmen hesapları, ders ve nöbet programları için okulunuzun çalışma alanı.</p>
      </div>
      <section className="card login-card" aria-labelledby="login-heading">
        <h2 id="login-heading">Hesabınıza giriş yapın</h2>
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
      <h1 id="initial-password-heading">Kendi parolanızı belirleyin</h1>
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
      <div className="actions">
        <button className="primary" disabled={pending}>{pending ? 'İşlem sürüyor…' : 'Onayla'}</button>
        <button className="secondary" type="button" disabled={pending} onClick={onCancel}>Vazgeç</button>
      </div>
    </form>
  </dialog>
}

type TeacherFormProps = {
  teacher: Teacher | null
  resetPassword: boolean
  onSaved: (teacher: Teacher) => void
  onCancel: () => void
}

function TeacherForm({ teacher, resetPassword, onSaved, onCancel }: TeacherFormProps) {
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
          : await post<Teacher>('/api/teachers/' + teacher.id + '/account', account)
        : await post<Teacher>('/api/teachers', {
            ...account,
            full_name: value(fields, 'full_name'),
            branch: value(fields, 'branch'),
            phone: value(fields, 'phone') || null,
            target_weekly_lessons: Number(value(fields, 'target_weekly_lessons')),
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
      <h2 id="teacher-form-heading">{resetPassword ? 'Parolayı yenile' : teacher ? 'Hesap bağla' : 'Yeni öğretmen hesabı'}</h2>
      {teacher && <p className="muted linked-teacher">{teacher.full_name} · {teacher.branch}</p>}
      <form onSubmit={submit} autoComplete="off">
        {!teacher && (
          <>
            <label>
              Ad soyad
              <input name="full_name" maxLength={120} required />
            </label>
            <label>
              Branş
              <input name="branch" maxLength={80} required />
            </label>
            <label>
              Telefon <span className="muted">(isteğe bağlı)</span>
              <input name="phone" type="tel" maxLength={20} />
            </label>
            <label>Haftalık hedef ders saati
              <input name="target_weekly_lessons" type="number" min={0} max={2_147_483_647} step={1} required />
              <small className="muted">İlk üst sınır bu hedefle aynı olur. Düzenle ekranından ayrı ayarlanabilir.</small>
            </label>
          </>
        )}
        {!resetPassword && <label>
          Kullanıcı adı
          <input name="username" minLength={3} maxLength={50} required />
        </label>}
        <label className="checkbox-label">
          <input type="checkbox" checked={automaticPassword} disabled={pending}
            onChange={(event) => setAutomaticPassword(event.target.checked)} />
          Otomatik parola oluştur
        </label>
        {automaticPassword ? <p className="muted">Oluşturulan parola 7 gün geçerli. Geçici Parolalar bölümünden görüntüleyebilir veya indirebilirsin.</p> : (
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
        <div className="actions">
          <button className="primary" disabled={pending}>
            {pending ? 'Kaydediliyor…' : resetPassword ? 'Parolayı yenile' : 'Hesabı oluştur'}
          </button>
          <button className="secondary" type="button" onClick={onCancel} disabled={pending}>Vazgeç</button>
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
        duty_exempt: fields.has('duty_exempt'),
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
      <h2 id="teacher-edit-heading">Öğretmeni düzenle</h2>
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
        <label className="checkbox-label">
          <input name="duty_exempt" type="checkbox" defaultChecked={teacher.duty_exempt} />
          Nöbetten muaf
        </label>
        {error && <p className="message error" role="alert">{error}</p>}
        <div className="actions">
          <button className="primary" disabled={pending}>{pending ? 'Kaydediliyor…' : 'Değişiklikleri kaydet'}</button>
          <button className="secondary" type="button" onClick={onCancel} disabled={pending}>Vazgeç</button>
        </div>
      </form>
    </section>
  )
}

function AdminPanel({ onSessionExpired, canManageAccounts }: {
  onSessionExpired: () => void
  canManageAccounts: boolean
}) {
  const accountForm = useRef<HTMLDivElement>(null)
  const [teachers, setTeachers] = useState<Teacher[] | null>(null)
  const [selection, setSelection] = useState<{ mode: 'edit' | 'link' | 'availability' | 'password'; teacher: Teacher } | null>(null)
  const [credentials, setCredentials] = useState<TeacherCredentials[] | null>(null)
  const [passwordAction, setPasswordAction] = useState<PasswordAction | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [deleteError, setDeleteError] = useState('')
  const [deletingId, setDeletingId] = useState<number | null>(null)
  const [exportingTeachers, setExportingTeachers] = useState(false)
  const [exportError, setExportError] = useState('')
  const [showAllTeachers, setShowAllTeachers] = useState(false)
  const [showCreateTeacher, setShowCreateTeacher] = useState(false)
  const teacherAccountCount = teachers?.filter((teacher) => teacher.username !== null).length ?? 0

  useEffect(() => {
    if (selection && selection.mode !== 'availability') {
      accountForm.current?.scrollIntoView({ block: 'nearest' })
    }
  }, [selection])

  useEffect(() => {
    const controller = new AbortController()
    void api<Teacher[]>('/api/teachers', { signal: controller.signal })
      .then(setTeachers)
      .catch((error: unknown) => {
        if (controller.signal.aborted) return
        if (error instanceof HttpError && error.status === 401) {
          onSessionExpired()
          return
        }
        setError(errorMessage(error))
      })
    return () => controller.abort()
  }, [onSessionExpired])

  function saved(teacher: Teacher, message: string) {
    setTeachers((previous) => [...(previous ?? []).filter((item) => item.id !== teacher.id), teacher]
      .sort((first, second) => first.full_name.localeCompare(second.full_name, 'tr')))
    setSelection(null)
    setNotice(teacher.full_name + message)
  }

  function accountsSaved(accounts: Teacher[]) {
    const ids = new Set(accounts.map((teacher) => teacher.id))
    setTeachers((previous) => [...(previous ?? []).filter((teacher) => !ids.has(teacher.id)), ...accounts]
      .sort((a, b) => a.full_name.localeCompare(b.full_name, 'tr')))
    setCredentials(null)
    setNotice(selection?.mode === 'password' ? 'Öğretmenin parolası yenilendi.' : `${accounts.length} öğretmen hesabı oluşturuldu.`)
    setSelection(null)
  }

  async function removeTeacher(teacher: Teacher) {
    if (deletingId !== null) return
    const account = teacher.username ? ' Bağlı hesabın erişimi de sona erecek.' : ''
    if (!window.confirm(`${teacher.full_name} silinsin mi?${account}`)) return
    setDeletingId(teacher.id)
    setDeleteError('')
    setNotice('')
    try {
      await remove('/api/teachers/' + teacher.id)
      setTeachers((current) => current?.filter((item) => item.id !== teacher.id) ?? null)
      setCredentials((current) => current?.filter((item) => item.id !== teacher.id) ?? null)
      setSelection((current) => current?.teacher.id === teacher.id ? null : current)
      setNotice(`${teacher.full_name} silindi.`)
    } catch (failure) {
      if (failure instanceof HttpError && failure.status === 401) onSessionExpired()
      else setDeleteError(errorMessage(failure))
    } finally {
      setDeletingId(null)
    }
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
          setTeachers(await api<Teacher[]>('/api/teachers'))
        }
        throw failure
      }
    }
  }

  if (selection?.mode === 'availability') {
    return <TeacherAvailability key={selection.teacher.id} teacher={selection.teacher}
      onBack={() => setSelection(null)} onSessionExpired={onSessionExpired} />
  }

  return (
    <main className="workspace">
      <h1>Öğretmen hesapları</h1>
      {notice && <p className="message success" role="status">{notice}</p>}
      {deleteError && <p className="message error" role="alert">{deleteError}</p>}
      {canManageAccounts && <section className="card section-lessons">
        <h2>Geçici parolalar</h2>
        {credentials?.length === 0 && <p className="muted">
          Görüntülenebilen geçici parola yok. Bir öğretmen için Parolayı yenile düğmesini kullanıp Otomatik parola oluştur seçeneğini işaretli bırakın.
        </p>}
        {credentials && credentials.length > 0 && <>
        <p className="muted">Uygulamanın oluşturduğu ve hâlâ geçerli olan geçici parolalar.</p>
        <div className="table-scroll"><table>
          <thead><tr><th scope="col">Öğretmen</th><th scope="col">Kullanıcı adı</th><th scope="col">Parola</th></tr></thead>
          <tbody>{credentials.map((item) => <tr key={item.id}>
            <td>{item.full_name}</td><td>{item.username}</td><td><code>{item.temporary_password}</code></td>
          </tr>)}</tbody>
        </table></div>
        </>}
        <div className="actions"><button type="button" className="secondary" aria-expanded={credentials !== null}
          onClick={() => credentials ? setCredentials(null) : setPasswordAction('show')}>
          {credentials ? 'Parolaları gizle' : 'Parolaları göster'}
        </button>
          <button type="button" className="secondary" aria-haspopup="dialog"
            onClick={() => setPasswordAction('export')}>
            Öğretmen Parolalarını Excel’e İndir
          </button>
          <button type="button" className="secondary" aria-haspopup="dialog" disabled={!teacherAccountCount}
            onClick={() => setPasswordAction('reset')}>
            Tüm Öğretmenlere Rastgele Parola Oluştur
          </button>
        </div>
      </section>}
      {passwordAction && <AdminPasswordDialog action={passwordAction} teacherCount={teacherAccountCount}
        onConfirm={confirmPasswordAction} onCancel={() => setPasswordAction(null)} />}
      <div className="admin-grid">
        <section className="card roster" aria-labelledby="roster-heading">
          <div className="actions roster-heading">
            <h2 id="roster-heading">Öğretmenler</h2>
            {canManageAccounts && <button type="button" className="primary" aria-haspopup="dialog"
              onClick={() => setShowCreateTeacher(true)}>Yeni Öğretmen Hesabı</button>}
          </div>
          <div className="actions">
            <button type="button" className="secondary" disabled={!teachers?.length || exportingTeachers || deletingId !== null}
              onClick={() => void exportTeachers()}>
              {exportingTeachers ? 'Excel hazırlanıyor…' : 'Öğretmen listesini Excel olarak indir'}
            </button>
            {(teachers?.length ?? 0) > 10 && (
              <button type="button" className="secondary" aria-expanded={showAllTeachers} aria-controls="teacher-roster-table"
                onClick={() => setShowAllTeachers((visible) => !visible)}>
                {showAllTeachers ? 'İlk 10 öğretmeni göster' : `Tüm öğretmenleri göster (${teachers?.length})`}
              </button>
            )}
          </div>
          {exportError && <p className="message error" role="alert">{exportError}</p>}
          {error ? <p className="message error" role="alert">{error}</p>
            : teachers === null ? <p className="muted" role="status">Yükleniyor…</p>
            : teachers.length === 0 ? <p className="muted empty">Henüz öğretmen kaydı yok.</p>
            : (
              <div className="table-scroll" role="region" aria-label="Öğretmen listesi" tabIndex={0}>
                <table id="teacher-roster-table">
                    <thead>
                      <tr>
                        <th scope="col">Ad soyad</th><th scope="col">Branş</th><th scope="col">Kullanıcı adı</th>
                        <th scope="col">Hedef saat</th><th scope="col">Ders sınırı</th><th scope="col">Nöbet</th><th scope="col">İşlem</th>
                      </tr>
                    </thead>
                  <tbody>
                    {(showAllTeachers ? teachers : teachers.slice(0, 10)).map((teacher) => (
                      <tr key={teacher.id}>
                        <td>{teacher.full_name}</td>
                        <td>{teacher.branch}</td>
                        <td>
                          {teacher.username ?? (canManageAccounts ? (
                            <button className="secondary" type="button" onClick={() => {
                              setNotice('')
                              setSelection({ mode: 'link', teacher })
                            }}>
                              Hesap bağla
                            </button>
                          ) : '—')}
                        </td>
                        <td>{teacher.target_weekly_lessons ?? '—'}</td>
                        <td>{teacher.max_weekly_lessons ?? 'Belirlenmedi'}</td>
                        <td>{teacher.duty_exempt ? 'Muaf' : 'Dahil'}</td>
                        <td>
                          <div className="actions">
                            <button className="secondary" type="button" aria-label={teacher.full_name + ' bilgilerini düzenle'}
                              onClick={() => { setNotice(''); setSelection({ mode: 'edit', teacher }) }}>Düzenle</button>
                            <button className="secondary" type="button" aria-label={teacher.full_name + ' programı ve uygunluğu'}
                              onClick={() => { setNotice(''); setSelection({ mode: 'availability', teacher }) }}>Program ve uygunluk</button>
                            {canManageAccounts && teacher.username && <button className="secondary" type="button"
                              onClick={() => { setNotice(''); setSelection({ mode: 'password', teacher }) }}>Parolayı yenile</button>}
                            {canManageAccounts && <button className="secondary" type="button" disabled={deletingId !== null}
                              aria-label={teacher.full_name + ' kaydını sil'}
                              onClick={() => void removeTeacher(teacher)}>{deletingId === teacher.id ? 'Siliniyor…' : 'Sil'}</button>}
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
          ) : (
            <TeacherForm key={selection.mode + '/' + selection.teacher.id} teacher={selection.teacher}
              resetPassword={selection.mode === 'password'}
              onSaved={(teacher) => accountsSaved([teacher])} onCancel={() => setSelection(null)} />
          )}
        </div>}
      </div>
      {showCreateTeacher && <TeacherForm teacher={null} resetPassword={false}
        onSaved={(teacher) => {
          setShowCreateTeacher(false)
          accountsSaved([teacher])
        }} onCancel={() => setShowCreateTeacher(false)} />}
      {canManageAccounts && <TeacherAccountImport onSaved={accountsSaved} onSessionExpired={onSessionExpired} />}
      <TeacherTimetableImport onSessionExpired={onSessionExpired} />
    </main>
  )
}

function ServiceStatus() {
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
    <footer className="footer">
      <button className="text-button" type="button" disabled={pending} onClick={check}>Backend’i kontrol et</button>
      <span className="muted" role="status">{status && 'Backend durumu: ' + status}</span>
    </footer>
  )
}

function App() {
  const [account, setAccount] = useState<Account | null | undefined>(undefined)
  const [loginNotice, setLoginNotice] = useState('')
  const [startupError, setStartupError] = useState('')
  const [logoutError, setLogoutError] = useState('')
  const [loggingOut, setLoggingOut] = useState(false)
  const [adminPage, setAdminPage] = useState<TimetableSourcePage | 'duty' | 'timetable' | 'vacant-lessons' | 'files' | 'staff'>('teachers')
  const canManageAccounts = account?.role === 'admin'
  const canPlan = (canManageAccounts || account?.role === 'staff') && !account?.password_change_required
  const handleExpired = useCallback(() => {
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

  return (
    <div className="page">
      {account === undefined ? (
        <main className="workspace"><p role="status">Oturum kontrol ediliyor…</p></main>
      ) : account === null ? (
        <>
          {startupError && <p className="startup-error message error" role="alert">{startupError}</p>}
          <Login notice={loginNotice} onLogin={(signedIn) => {
            setStartupError('')
            setLoginNotice('')
            setAdminPage('teachers')
            setAccount(signedIn)
          }} />
        </>
      ) : (
        <>
          <header className="topbar">
            <span className="brand">Lise Planlama</span>
            {canPlan && (
              <nav className="actions" aria-label="Yönetim">
                <button type="button" className={adminPage === 'teachers' ? 'primary' : 'secondary'}
                  aria-pressed={adminPage === 'teachers'} onClick={() => setAdminPage('teachers')}>Öğretmenler</button>
                <button type="button" className={adminPage === 'calendar' ? 'primary' : 'secondary'}
                  aria-pressed={adminPage === 'calendar'} onClick={() => setAdminPage('calendar')}>Okul Takvimi</button>
                <button type="button" className={adminPage === 'sections' ? 'primary' : 'secondary'}
                  aria-pressed={adminPage === 'sections'} onClick={() => setAdminPage('sections')}>Şubeler Ve Dersler</button>
                <button type="button" className={adminPage === 'timetable' ? 'primary' : 'secondary'}
                  aria-pressed={adminPage === 'timetable'} onClick={() => setAdminPage('timetable')}>Ders Programı</button>
                <button type="button" className={adminPage === 'duty' ? 'primary' : 'secondary'}
                  aria-pressed={adminPage === 'duty'} onClick={() => setAdminPage('duty')}>Nöbet Ayarları</button>
                <button type="button" className={adminPage === 'vacant-lessons' ? 'primary' : 'secondary'}
                  aria-pressed={adminPage === 'vacant-lessons'} onClick={() => setAdminPage('vacant-lessons')}>Boş Dersler</button>
                <button type="button" className={adminPage === 'files' ? 'primary' : 'secondary'}
                  aria-pressed={adminPage === 'files'} onClick={() => setAdminPage('files')}>Dosyalar</button>
                {canManageAccounts && <button type="button" className={adminPage === 'staff' ? 'primary' : 'secondary'}
                  aria-pressed={adminPage === 'staff'} onClick={() => setAdminPage('staff')}>İdari Personel</button>}
              </nav>
            )}
            <div className="topbar-account">
              <span>{account.full_name ?? account.username}</span>
              <button className="secondary" type="button" onClick={logout} disabled={loggingOut}>
                {loggingOut ? 'Çıkış Yapılıyor…' : 'Çıkış Yap'}
              </button>
            </div>
          </header>
          {logoutError && <p className="startup-error message error" role="alert">{logoutError}</p>}
          {canPlan
            ? adminPage === 'calendar'
              ? <SchoolCalendar onSessionExpired={handleExpired} />
              : adminPage === 'sections'
                ? <Sections onSessionExpired={handleExpired} />
                : adminPage === 'duty'
                  ? <DutySettings onSessionExpired={handleExpired} />
                  : adminPage === 'timetable'
                    ? <TimetablePreparation onSessionExpired={handleExpired} onOpenSource={setAdminPage} />
                    : adminPage === 'vacant-lessons'
                      ? <VacantLessons onSessionExpired={handleExpired} />
                      : adminPage === 'files'
                        ? <Files onSessionExpired={handleExpired} />
                        : adminPage === 'staff' && canManageAccounts
                          ? <StaffAccounts onSessionExpired={handleExpired} />
                          : <AdminPanel onSessionExpired={handleExpired} canManageAccounts={canManageAccounts} />
            : account.password_change_required ? <InitialTeacherPassword onSessionExpired={handleExpired}
              onSaved={() => {
                setLoginNotice('Parolanız güncellendi. Yeni parolanızla giriş yapın.')
                handleExpired()
              }} />
            : <TeacherProgram onSessionExpired={handleExpired} />}
        </>
      )}
      <ServiceStatus />
    </div>
  )
}

export default App

