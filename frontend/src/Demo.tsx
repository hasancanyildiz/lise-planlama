import { useEffect, useState } from 'react'
import { BrandMark } from './PublicPages'
import { loadDemo, saveDemo } from './demoStore'
import { initialDemo, reconcileAssignments, vacancies, type DemoProps, type School } from './demoModel'
import { DemoTeachers, DemoSections } from './DemoRoster'
import { DemoDuty, DemoTimetable } from './DemoSchedules'
import './Demo.css'

const pages = [
  ['ogretmenler', 'Öğretmenler', 'ogretmenler'],
  ['subeler', 'Şubeler Ve Dersler', 'subeler'],
  ['program', 'Ders Programı', 'program'],
  ['nobet', 'Nöbet Ayarları', 'nobet'],
  ['bos-dersler', 'Boş Dersler', 'gorevlendirme'],
]

function Coverage({ school, change }: DemoProps) {
  const rows = vacancies(school)
  const person = school.teachers.find(t => t.id === 0)
  const remaining = rows.filter(row => school.assignments[row.time] === undefined).length
  return <section className="card">
    <h2>{school.weeks[0].start} Pazartesi</h2>
    {person && <p>{person.name} izinli. Yayımlanan programda o saatte dersi olmayan nöbetçiler seçilebilir.</p>}
    {!rows.length ? <p>Bu gün için örnek boş ders kalmadı.</p> :
      <div className="table-scroll"><table className="demo-coverage">
        <thead><tr><th>Saat</th><th>Şube</th><th>Ders</th><th>Görevli</th></tr></thead>
        <tbody>{rows.map(row => <tr key={row.time}>
          <td>{row.time}</td><td>{row.section}</td><td>{row.subject}</td>
          <td><select aria-label={row.time + ' ' + row.section + ' görevlisi'} value={school.assignments[row.time] ?? ''}
            onChange={e => {
              const value = e.target.value
              change(s => {
                if (value) s.assignments[row.time] = Number(value)
                else delete s.assignments[row.time]
              }, 'Görevlendirme güncellendi.')
            }}>
            <option value="">{row.candidates.length ? 'Atama bekliyor' : 'Uygun nöbetçi yok'}</option>
            {row.candidates.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select></td>
        </tr>)}</tbody>
      </table></div>}
    <p>{remaining} ders atama bekliyor.</p>
  </section>
}

export default function Demo() {
  const [school, setSchool] = useState<School | null>(null)
  const [route, setRoute] = useState(location.hash)
  const [menu, setMenu] = useState(false)
  const [temporary, setTemporary] = useState(false)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [page, sectionKey] = route.slice(1).split('/')
  const current = pages.find(([key]) => key === page)
  const title = current?.[1]
  const guide = route === '#program/kisisel' ? 'programim' : route === '#nobet/sayilar' ? 'sayilar' : current?.[2]
  const guideHref = guide ? '/ogretici#' + guide : '/ogretici'

  useEffect(() => {
    let active = true
    loadDemo().then(saved => {
      if (active) setSchool(saved)
    }).catch(() => {
      if (active) {
        setTemporary(true)
        setSchool(initialDemo())
      }
    })
    function navigate() {
      setRoute(location.hash)
      setMenu(false)
      setNotice('')
      window.scrollTo(0,0)
    }
    window.addEventListener('hashchange', navigate)
    return () => {
      active = false
      window.removeEventListener('hashchange', navigate)
    }
  }, [])

  async function update(next: School, message: string) {
    setBusy(true)
    setSchool(next)
    setNotice(message)
    try {
      await saveDemo(next)
      setTemporary(false)
    } catch {
      setTemporary(true)
    } finally {
      setBusy(false)
    }
  }

  if (!school) return <main className="visitor-intro" role="status">Örnek okul açılıyor…</main>

  const change: DemoProps['change'] = (edit, message) => {
    if (busy) return
    const next = structuredClone(school)
    edit(next)
    reconcileAssignments(next)
    void update(next, message)
  }
  const props = { school, change }
  const summaries = [
    school.teachers.length + ' öğretmen',
    school.sections.length + ' şube',
    school.schedule.length + ' ders saati',
    school.weeks.filter(w => w.published).length + ' yayımlanmış hafta',
    vacancies(school).filter(row => school.assignments[row.time] === undefined).length + ' atama bekliyor',
  ]

  return (
    <div className="page management-shell demo-panel">
      <header className="management-sidebar">
        <div className="management-sidebar-heading">
          <a href="#ana" className="brand brand-home"><BrandMark /> Lise Planlama</a>
          <button className="secondary management-nav-toggle" aria-expanded={menu} aria-controls="demo-nav"
            onClick={() => setMenu(!menu)}>Menü</button>
        </div>
        <nav id="demo-nav" className="management-nav" data-expanded={menu} aria-label="Demo menüsü">
          <div className="management-nav-group">
            <span>Planlama</span>
            <a href="#ana" onClick={() => setMenu(false)} aria-current={!title ? 'page' : undefined}>Ana Ekran</a>
            {pages.map(([key, label]) => <a key={key} href={'#' + key} aria-current={key === page ? 'page' : undefined}
              onClick={() => setMenu(false)}>{label}</a>)}
          </div>
          <div className="management-nav-group"><span>Yardım</span><a href={guideHref}>Kullanım Rehberi</a></div>
        </nav>
      </header>
      <main className="workspace ledger-workspace">
        <div className="demo-bar">
          <strong>Demo Modu · Okul İdaresi</strong>
          {guide && <a href={guideHref}>Nasıl Kullanılır?</a>}
          <div className="actions">
            <button className="secondary" disabled={busy} onClick={() => {
              if (confirm('Bu tarayıcıdaki tüm demo değişiklikleri silinsin mi?')) {
                location.hash = 'ana'
                void update(initialDemo(), 'Örnek okul sıfırlandı.')
              }
            }}>Demoyu Sıfırla</button>
            <a href="/tanitim">Demodan Çık</a>
          </div>
        </div>
        <h1>{title ?? 'Örnek Anadolu Lisesi'}</h1>
        <p className="muted">{temporary ? 'Tarayıcı depolaması kapalı. Değişiklikler yalnızca bu sayfada kalır.' :
          'Değişiklikler yalnızca bu tarayıcı profilinde saklanır. Gerçek kişi bilgisi girmeyin.'}</p>
        <div role="status">{busy ? 'Kaydediliyor…' : notice}</div>
        <fieldset disabled={busy} key={route}>
          {page === 'ogretmenler' ? <DemoTeachers {...props} />
            : page === 'subeler' ? <DemoSections {...props} />
            : page === 'program' ? <DemoTimetable {...props} sectionKey={sectionKey} />
            : page === 'nobet' ? <DemoDuty {...props} showCounts={sectionKey === 'sayilar'} />
            : page === 'bos-dersler' ? <Coverage {...props} />
            : <section className="management-home-group">
              <h2>Planlama</h2>
              <ul>{pages.map(([key,label],i) => <li key={key}>
                <a href={'#' + key}><span>{label}</span><small className="muted">{summaries[i]}</small>
                  <span className="management-home-arrow" /></a>
              </li>)}</ul>
            </section>}
        </fieldset>
      </main>
    </div>
  )
}
