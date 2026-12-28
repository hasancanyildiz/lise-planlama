import WorkspaceHeading from './WorkspaceHeading'
import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { api, errorMessage, HttpError, post, put, remove } from './api'
import type { Account } from './api'

type StaffAccount = {
  id: number
  display_name: string
  username: string
  disabled_at: string | null
}

type Credentials = StaffAccount & { temporary_password: string }
type Action = { kind: 'create' } | { kind: 'own-username' } | { kind: 'reset' | 'disable' | 'delete' | 'username'; account: StaffAccount }

export default function StaffAccounts({ adminUsername, onAccountUpdated, onSessionExpired }: {
  adminUsername: string
  onAccountUpdated: (account: Account) => void
  onSessionExpired: () => void
}) {
  const [accounts, setAccounts] = useState<StaffAccount[]>([])
  const [action, setAction] = useState<Action>({ kind: 'create' })
  const [showForm, setShowForm] = useState(false)
  const [credentials, setCredentials] = useState<Credentials | null>(null)
  const [loading, setLoading] = useState(true)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [search, setSearch] = useState('')
  const [status, setStatus] = useState<'all' | 'active' | 'disabled'>('all')
  const [loadError, setLoadError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const formHeading = useRef<HTMLHeadingElement>(null)
  const path = '/api/staff-accounts'
  const activeCount = accounts.filter((account) => !account.disabled_at).length
  const query = search.trim().toLocaleLowerCase('tr')
  const visible = accounts.filter((account) =>
    (status === 'all' || (status === 'disabled') === Boolean(account.disabled_at))
    && (account.display_name.toLocaleLowerCase('tr').includes(query)
      || account.username.toLocaleLowerCase('tr').includes(query)))

  useEffect(() => {
    const controller = new AbortController()
    void api<StaffAccount[]>(path, { signal: controller.signal })
      .then(setAccounts)
      .catch((failure: unknown) => {
        if (controller.signal.aborted) return
        if (failure instanceof HttpError && failure.status === 401) onSessionExpired()
        else setLoadError(errorMessage(failure))
      }).finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [attempt, onSessionExpired])

  useEffect(() => {
    if (showForm) formHeading.current?.focus()
  }, [showForm, action])

  function choose(next: Action) {
    setAction(next)
    setShowForm(true)
    setError('')
    setNotice('')
    setCredentials(null)
  }

  async function update(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const values = new FormData(form)
    const admin_password = String(values.get('admin_password') ?? '')
    setPending(true)
    setError('')
    setNotice('')
    setCredentials(null)
    try {
      if (action.kind === 'delete') {
        const confirmed = values.has('confirmed')
        await remove(path + '/' + action.account.id, { admin_password, confirmed })
        setAccounts((current) => current.filter((account) => account.id !== action.account.id))
        setNotice('Personel hesabı silindi. Açık oturumlar sonlandırıldı.')
      } else if (action.kind === 'disable') {
        await post<void>(path + '/' + action.account.id + '/disable', { admin_password })
        setAccounts((current) => current.map((account) =>
          account.id === action.account.id ? { ...account, disabled_at: new Date().toISOString() } : account,
        ))
        setNotice('Erişim kapatıldı. Açık oturumlar sonlandırıldı.')
      } else if (action.kind === 'username' || action.kind === 'own-username') {
        const body = { admin_password, username: values.get('username') }
        if (action.kind === 'username') {
          const updated = await put<StaffAccount>(path + '/' + action.account.id + '/username', body)
          setAccounts((current) => current.map((account) => account.id === updated.id ? updated : account))
        } else {
          onAccountUpdated(await put<Account>('/api/auth/username', body))
        }
        setNotice('Kullanıcı adı güncellendi.')
      } else {
        const result = await post<Credentials>(action.kind === 'create' ? path : path + '/' + action.account.id + '/reset-password',
          action.kind === 'create'
            ? { admin_password, display_name: values.get('display_name'), username: values.get('username') }
            : { admin_password })
        const { temporary_password, ...account } = result
        setAccounts((current) => [...current.filter((row) => row.id !== account.id), account]
          .sort((first, second) => first.display_name.localeCompare(second.display_name, 'tr')))
        setCredentials({ ...account, temporary_password })
      }
      form.reset()
      setAction({ kind: 'create' })
      setShowForm(false)
    } catch (failure) {
      const passwordField = form.querySelector<HTMLInputElement>('[name="admin_password"]')
      if (passwordField) passwordField.value = ''
      if (failure instanceof HttpError && failure.status === 401) onSessionExpired()
      else setError(errorMessage(failure))
    } finally {
      setPending(false)
    }
  }

  const title = action.kind === 'username' || action.kind === 'own-username' ? 'Kullanıcı Adını Değiştir'
    : action.kind === 'create' ? 'Yeni İdari Personel Hesabı'
    : action.kind === 'disable' ? 'Erişimi Kapat'
      : action.kind === 'delete' ? 'Hesabı Kalıcı Olarak Sil'
        : action.account.disabled_at ? 'Yeniden Etkinleştir' : 'Geçici Parola Oluştur'

  return (
    <main className="workspace calendar ledger-workspace">
      <WorkspaceHeading title="İdari Personel"
        description="Personel okul takvimini, ders ve nöbet programlarını ve boş dersleri kendi hesabından yönetebilir.">
        <button type="button" className="primary" disabled={pending} aria-expanded={showForm && action.kind === 'create'}
          onClick={() => choose({ kind: 'create' })}>+ Yeni İdari Personel Hesabı</button>
        <button type="button" className="secondary" disabled={pending} aria-expanded={showForm && action.kind === 'own-username'}
          onClick={() => choose({ kind: 'own-username' })}>Kendi Kullanıcı Adımı Değiştir</button>
      </WorkspaceHeading>
      {!showForm && error && <p className="message error" role="alert">{error}</p>}
      {notice && <p className="message success" role="status">{notice}</p>}
      {credentials && (
        <section className="card">
          <h2>{credentials.display_name} İçin Giriş Bilgileri</h2>
          <p>Kullanıcı adı <strong>{credentials.username}</strong></p>
          <p>Geçici parola <code>{credentials.temporary_password}</code></p>
          <p>Parola bu ekranda bir kez gösterilir ve 7 gün geçerlidir. Personel ilk girişte kendi parolasını belirler.</p>
          <button className="secondary" type="button" onClick={() => setCredentials(null)}>Parolayı gizle</button>
        </section>
      )}
      <div className={showForm ? 'staff-workspace staff-workspace-with-form' : 'staff-workspace'}>
      <section className="card section-lessons" aria-labelledby="staff-accounts-heading">
        <h2 id="staff-accounts-heading">Personel Hesapları</h2>
        {loading ? <p role="status">Personel hesapları yükleniyor…</p> : loadError ? <div className="actions">
          <p className="message error" role="alert">{loadError}</p>
          <button className="secondary" type="button" onClick={() => {
            setLoadError('')
            setLoading(true)
            setAttempt((value) => value + 1)
          }}>Tekrar Dene</button>
        </div> : accounts.length === 0 ? <p className="muted">Henüz idari personel hesabı yok.</p> : <>
          <div className="actions ledger-toolbar staff-account-tools">
            <label>Personel Ara<input type="search" value={search} onChange={(event) => setSearch(event.target.value)} /></label>
            <label>Erişim Durumu<select value={status} onChange={(event) => setStatus(event.target.value as typeof status)}>
              <option value="all">Tümü</option><option value="active">Etkin</option><option value="disabled">Erişimi kapalı</option>
            </select></label>
          </div>
          <p className="muted" role="status">{visible.length}/{accounts.length} hesap gösteriliyor · {activeCount} etkin · {accounts.length - activeCount} erişimi kapalı</p>
          {visible.length === 0 ? <p className="muted">Bu filtreye uyan hesap yok.</p> : (
          <div className="table-scroll ledger-table" role="region" aria-labelledby="staff-accounts-heading" tabIndex={0}><table>
            <thead><tr><th scope="col">Ad Soyad</th><th scope="col">Kullanıcı Adı</th><th scope="col">Durum</th><th scope="col">İşlemler</th></tr></thead>
            <tbody>{visible.map((account) => (
              <tr key={account.id}>
                <th scope="row">{account.display_name}</th><td>{account.username}</td>
                <td className={account.disabled_at ? 'muted' : 'ledger-active-status'}>{account.disabled_at ? 'Erişim kapalı' : 'Etkin'}</td>
                <td><div className="actions staff-row-actions">
                  <button className="secondary" type="button" disabled={pending} onClick={() => choose({ kind: 'reset', account })}>
                    {account.disabled_at ? 'Yeniden etkinleştir' : 'Parolayı yenile'}
                  </button>
                  <details className="roster-row-menu">
                    <summary aria-label={account.display_name + ' hesap işlemleri'}>İşlemler</summary>
                    <button className="secondary" type="button" disabled={pending}
                      onClick={(event) => { event.currentTarget.closest('details')?.removeAttribute('open'); choose({ kind: 'username', account }) }}>Kullanıcı Adını Değiştir</button>
                    {!account.disabled_at && <button className="secondary" type="button" disabled={pending}
                      onClick={(event) => { event.currentTarget.closest('details')?.removeAttribute('open'); choose({ kind: 'disable', account }) }}>Erişimi Kapat</button>}
                    <button className="secondary roster-danger" type="button" disabled={pending}
                      aria-label={account.display_name + ' hesabını sil'}
                      onClick={(event) => { event.currentTarget.closest('details')?.removeAttribute('open'); choose({ kind: 'delete', account }) }}>Sil</button>
                  </details>
                </div></td>
              </tr>
            ))}</tbody>
          </table></div>
          )}
        </>}
      </section>
      {showForm && <section className="card section-lessons" aria-labelledby="staff-form-heading">
        <h2 id="staff-form-heading" ref={formHeading} tabIndex={-1}>{title}</h2>
        <form className="stack" key={'account' in action ? action.kind + action.account.id : action.kind}
          onSubmit={(event) => void update(event)}>
          {action.kind === 'create' ? <>
            <label>Ad soyad<input name="display_name" maxLength={120} required /></label>
            <label>Kullanıcı adı<input name="username" minLength={3} maxLength={50} required /></label>
          </> : 'account' in action ? <p>{action.account.display_name} · {action.account.username}</p> : null}
          {(action.kind === 'username' || action.kind === 'own-username') &&
            <label>Yeni Kullanıcı Adı<input name="username"
              defaultValue={action.kind === 'username' ? action.account.username : adminUsername}
              minLength={3} maxLength={50} required /></label>}
          <label>Kendi yönetici parolanız<input name="admin_password" type="password" autoComplete="current-password"
            maxLength={128} required /></label>
          {action.kind === 'delete' && <label className="checkbox-label">
            <input type="checkbox" name="confirmed" required />
            <span>Bu hesabın kalıcı olarak silinmesini onaylıyorum.</span>
          </label>}
          {error && <p className="message error" role="alert">{error}</p>}
          <div className="actions roster-footer">
            <button className="secondary" type="button" disabled={pending} onClick={() => {
              setShowForm(false)
              setError('')
            }}>Vazgeç</button>
            <button className={action.kind === 'delete' ? 'primary roster-danger' : 'primary'} type="submit" disabled={pending}>{pending ? 'İşleniyor…' : title}</button>
          </div>
        </form>
      </section>}
      </div>
    </main>
  )
}
