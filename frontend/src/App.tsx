import { useCallback, useEffect, useState } from 'react'
import type { Dispatch, FormEvent, SetStateAction } from 'react'
import { api, downloadFile, errorMessage, HttpError, post, put, remove } from './api'
import type { Account, Teacher, TeacherCredentials } from './api'
import SchoolCalendar from './SchoolCalendar'
import Sections from './Sections'
import DutySettings from './DutySettings'
import TeacherAvailability from './TeacherAvailability'
import TeacherAccountImport from './TeacherAccountImport'
import TeacherTimetableImport from './TeacherTimetableImport'
import TeacherProgram from './TeacherProgram'
import VacantLessons from './VacantLessons'
import Files from './Files'
import TimetablePreparation from './TimetablePreparation'
import type { TimetableSourcePage } from './TimetablePreparation'
import './App.css'

function value(form: FormData, field: string) {
  return String(form.get(field) ?? '')
}

function Login({ onLogin }: { onLogin: (account: Account) => void }) {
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

type TeacherFormProps = {
  teacher: Teacher | null
  resetPassword: boolean
  onSaved: (teacher: TeacherCredentials) => void
  onCancel: () => void
}

function TeacherForm({ teacher, resetPassword, onSaved, onCancel }: TeacherFormProps) {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const fields = new FormData(form)
    const password = value(fields, 'password') || null
    const account = { username: value(fields, 'username'), password }
    setError('')
    setPending(true)

    try {
      const saved = teacher
        ? resetPassword
          ? await put<TeacherCredentials>('/api/teachers/' + teacher.id + '/password', { password })
          : await post<TeacherCredentials>('/api/teachers/' + teacher.id + '/account', account)
        : await post<TeacherCredentials>('/api/teachers', {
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

  return (
    <section className="card" aria-labelledby="teacher-form-heading">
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
        <label>
          Parola
          <input name="password" type="password" autoComplete="new-password"
            minLength={12} maxLength={128} aria-describedby="password-help" />
          <small className="muted" id="password-help">Boş bırakırsan uygulama rastgele parola üretir. Kendi parolanı girersen en az 12 karakter kullan.</small>
        </label>
        {error && <p className="message error" role="alert">{error}</p>}
        <div className="actions">
          <button className="primary" disabled={pending}>
            {pending ? 'Kaydediliyor…' : resetPassword ? 'Parolayı yenile' : 'Hesabı oluştur'}
          </button>
          {teacher && <button className="secondary" type="button" onClick={onCancel} disabled={pending}>Vazgeç</button>}
        </div>
      </form>
    </section>
  )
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

function AdminPanel({ onSessionExpired, credentials, setCredentials }: {
  onSessionExpired: () => void
  credentials: TeacherCredentials[]
  setCredentials: Dispatch<SetStateAction<TeacherCredentials[]>>
}) {
  const [teachers, setTeachers] = useState<Teacher[] | null>(null)
  const [selection, setSelection] = useState<{ mode: 'edit' | 'link' | 'availability' | 'password'; teacher: Teacher } | null>(null)
  const [passwordsVisible, setPasswordsVisible] = useState(false)
  const [loadingPasswords, setLoadingPasswords] = useState(false)
  const [passwordError, setPasswordError] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [deleteError, setDeleteError] = useState('')
  const [deletingId, setDeletingId] = useState<number | null>(null)
  const [exportingTeachers, setExportingTeachers] = useState(false)
  const [exportError, setExportError] = useState('')
  const [showAllTeachers, setShowAllTeachers] = useState(false)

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

  function accountsSaved(accounts: TeacherCredentials[]) {
    const ids = new Set(accounts.map((teacher) => teacher.id))
    const profiles = accounts.map(({ temporary_password, ...profile }) => {
      void temporary_password
      return profile
    })
    setTeachers((previous) => [...(previous ?? []).filter((teacher) => !ids.has(teacher.id)), ...profiles]
      .sort((a, b) => a.full_name.localeCompare(b.full_name, 'tr')))
    setCredentials((current) => [
      ...current.filter((teacher) => !ids.has(teacher.id)),
      ...accounts.filter((teacher) => teacher.temporary_password !== null),
    ])
    if (accounts.some((teacher) => teacher.temporary_password !== null)) setPasswordsVisible(true)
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
      setCredentials((current) => current.filter((item) => item.id !== teacher.id))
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

  async function togglePasswords() {
    if (passwordsVisible) {
      setPasswordsVisible(false)
      return
    }
    setLoadingPasswords(true)
    setPasswordError('')
    try {
      setCredentials(await api<TeacherCredentials[]>('/api/teachers/generated-passwords', {
        headers: { 'X-Lise-Request': '1' },
      }))
      setPasswordsVisible(true)
    } catch (failure) {
      if (failure instanceof HttpError && failure.status === 401) onSessionExpired()
      else setPasswordError(errorMessage(failure))
    } finally {
      setLoadingPasswords(false)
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
      <section className="card section-lessons">
        <h2>Geçici parolalar</h2>
        {passwordsVisible && credentials.length === 0 && <p className="muted">
          Görüntülenebilen geçici parola yok. Bir öğretmen için Parolayı yenile seçeneğini kullanıp parola alanını boş bırakın.
        </p>}
        {credentials.length > 0 && passwordsVisible && <>
        <p className="muted">Uygulamanın oluşturduğu ve hâlâ geçerli olan geçici parolalar.</p>
        <div className="table-scroll"><table>
          <thead><tr><th scope="col">Öğretmen</th><th scope="col">Kullanıcı adı</th><th scope="col">Parola</th></tr></thead>
          <tbody>{credentials.map((item) => <tr key={item.id}>
            <td>{item.full_name}</td><td>{item.username}</td><td><code>{item.temporary_password}</code></td>
          </tr>)}</tbody>
        </table></div>
        </>}
        {passwordError && <p className="message error" role="alert">{passwordError}</p>}
        <div><button type="button" className="secondary" aria-expanded={passwordsVisible} disabled={loadingPasswords}
          onClick={() => void togglePasswords()}>
          {loadingPasswords ? 'Parolalar alınıyor…' : passwordsVisible ? 'Parolaları gizle' : 'Parolaları göster'}
        </button></div>
      </section>
      <div className="admin-grid">
        <section className="card roster" aria-labelledby="roster-heading">
          <h2 id="roster-heading">Öğretmenler</h2>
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
              <div className="table-scroll">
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
                          {teacher.username ?? (
                            <button className="secondary" type="button" onClick={() => {
                              setNotice('')
                              setSelection({ mode: 'link', teacher })
                            }}>
                              Hesap bağla
                            </button>
                          )}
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
                            {teacher.username && <button className="secondary" type="button"
                              onClick={() => { setNotice(''); setSelection({ mode: 'password', teacher }) }}>Parolayı yenile</button>}
                            <button className="secondary" type="button" disabled={deletingId !== null}
                              aria-label={teacher.full_name + ' kaydını sil'}
                              onClick={() => void removeTeacher(teacher)}>{deletingId === teacher.id ? 'Siliniyor…' : 'Sil'}</button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
        </section>
        {selection?.mode === 'edit' ? (
          <TeacherEditForm key={selection.teacher.id} teacher={selection.teacher}
            onSaved={(teacher) => saved(teacher, ' bilgileri güncellendi.')} onCancel={() => setSelection(null)} />
        ) : (
          <TeacherForm key={selection ? selection.mode + '/' + selection.teacher.id : 'new'} teacher={selection?.teacher ?? null}
            resetPassword={selection?.mode === 'password'}
            onSaved={(teacher) => accountsSaved([teacher])} onCancel={() => setSelection(null)} />
        )}
      </div>
      <TeacherAccountImport onSaved={accountsSaved} onSessionExpired={onSessionExpired} />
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
  const [credentials, setCredentials] = useState<TeacherCredentials[]>([])
  const [startupError, setStartupError] = useState('')
  const [logoutError, setLogoutError] = useState('')
  const [loggingOut, setLoggingOut] = useState(false)
  const [adminPage, setAdminPage] = useState<TimetableSourcePage | 'duty' | 'timetable' | 'vacant-lessons' | 'files'>('teachers')
  const handleExpired = useCallback(() => {
    setCredentials([])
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
          <Login onLogin={(signedIn) => {
            setStartupError('')
            setAdminPage('teachers')
            setAccount(signedIn)
          }} />
        </>
      ) : (
        <>
          <header className="topbar">
            <span className="brand">Lise Planlama</span>
            {account.role === 'admin' && (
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
          {account.role === 'admin'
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
                        : <AdminPanel onSessionExpired={handleExpired} credentials={credentials} setCredentials={setCredentials} />
            : <TeacherProgram onSessionExpired={handleExpired} />}
        </>
      )}
      <ServiceStatus />
    </div>
  )
}

export default App

