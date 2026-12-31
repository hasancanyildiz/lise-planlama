import { useEffect, useState } from 'react'
import { initialDemo, loadDemo, saveDemo } from './demoStore'
import type { DemoState } from './demoStore'
import { absent, days, deputies, lessons, sections, slots, teachers, weeks } from './demoSchool'
import './Demo.css'

function SchoolPreview() {
  const [section, setSection] = useState(sections[0])
  const [week, setWeek] = useState(0)
  const [day, setDay] = useState(0)
  const schedule = weeks[week].days[day]
  return (
    <div className="school-preview">
      <details>
        <summary>Öğretmenler ({teachers.length}) ve Müdür Yardımcıları ({deputies.length})</summary>
        <p>Müdür yardımcıları · {deputies.join(', ')}</p>
        <ul>{teachers.map(person => (
          <li key={person.id}>{person.name} · {person.subject} · {person.dutyDay === null ? 'Muaf' : days[person.dutyDay]}</li>
        ))}</ul>
      </details>
      <details>
        <summary>Haftalık Ders Programı · {sections.length} şube</summary>
        <label>Şube
          <select value={section} onChange={event => setSection(event.target.value)}>
            {sections.map(name => <option key={name}>{name}</option>)}
          </select>
        </label>
        {days.map((name, d) => (
          <details key={name}>
            <summary>{name}</summary>
            <ul>{lessons.filter(item => item.section === section && item.day === d).map(item =>
              <li key={item.time}>{item.time} · {item.teacher.subject} · {item.teacher.name}</li>)}</ul>
          </details>
        ))}
      </details>
      <details>
        <summary>Nöbet Çizelgeleri · 4 yayımlanmış hafta ve 1 taslak</summary>
        <div className="actions">
          <label>Hafta Başlangıcı
            <select value={week} onChange={event => setWeek(Number(event.target.value))}>
              {weeks.map((item, i) => <option key={item.start} value={i}>{item.start} · {item.draft ? 'Taslak' : 'Yayımlandı'}</option>)}
            </select>
          </label>
          <label>Gün
            <select value={day} onChange={event => setDay(Number(event.target.value))}>
              {days.map((name, i) => <option key={name} value={i}>{name}</option>)}
            </select>
          </label>
        </div>
        <p>Nöbetçi müdür yardımcısı · {schedule.deputy}</p>
        <ul>{schedule.duties.map(item => <li key={item.place}>{item.place} · {item.teacher.name}</li>)}</ul>
      </details>
    </div>
  )
}

export default function Demo() {
  const [data, setData] = useState<DemoState | null>(null)
  const [temporary, setTemporary] = useState(false)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')

  useEffect(() => {
    let active = true
    loadDemo().then(saved => {
      if (active) setData(saved)
    }).catch(() => {
      if (active) {
        setTemporary(true)
        setData(initialDemo())
      }
    })
    return () => { active = false }
  }, [])

  async function update(next: DemoState, message: string) {
    if (busy) return
    setBusy(true)
    setNotice('')
    try {
      await saveDemo(next)
      setTemporary(false)
    } catch {
      setTemporary(true)
    } finally {
      setData(next)
      setNotice(message)
      setBusy(false)
    }
  }

  function reset() {
    if (window.confirm('Bu tarayıcıdaki demo değişiklikleri silinsin ve örnek okul ilk haline dönsün mü?')) {
      void update(initialDemo(), 'Örnek okul ilk haline döndü.')
    }
  }

  if (!data) return <main className="visitor-intro" role="status">Örnek okul açılıyor…</main>

  const rows = slots.map(slot => {
    const original = slot.candidates.includes(slot.row[3]) ? slot.row[3] : ''
    const saved = data.assignments[slot.key]
    return { ...slot, selected: saved === '' || slot.candidates.includes(saved) ? saved : original }
  })
  const remaining = rows.filter(row => !row.selected).length

  return (
    <main className="workspace demo-school">
      <div className="demo-bar">
        <strong>Demo Modu · Okul İdaresi</strong>
        <div className="actions">
          <a href="/ogretici#gorevlendirme">Öğretici</a>
          <button className="secondary" disabled={busy} onClick={reset}>Demoyu Sıfırla</button>
          <a href="/tanitim">Demodan Çık</a>
        </div>
      </div>
      <h1>Örnek Anadolu Lisesi</h1>
      <p className="muted">Bu okul ve öğretmenler kurgusaldır. Yaptığınız değişiklikler gerçek okul kayıtlarını etkilemez.</p>
      <SchoolPreview />
      <section className="card" aria-labelledby="demo-coverages">
        <h2 id="demo-coverages">{weeks[0].start} Pazartesi · Boş Dersler</h2>
        <p>{absent.name} izinli. Atama bekleyen ders için bir nöbetçi seçin. O saatte dersi olan öğretmenler listede görünmez.</p>
        <table aria-label="Örnek boş ders görevlendirmeleri">
          <thead><tr>{['Saat', 'Şube', 'Ders', 'Görevli'].map(col => <th key={col} scope="col">{col}</th>)}</tr></thead>
          <tbody>{rows.map(({ key, row, candidates, selected }) => (
            <tr key={key}>
              {row.slice(0, 3).map((text, i) => <td key={i}>{text}</td>)}
              <td>
                <select aria-label={row.slice(0, 3).join(' · ') + ' görevlisi'} disabled={busy} value={selected}
                  onChange={event => {
                    const name = event.target.value
                    void update({ ...data, assignments: { ...data.assignments, [key]: name } },
                      row[1] + (name ? ' için ' + name + ' görevlendirildi.' : ' için görevli kaldırıldı.'))
                  }}>
                  <option value="">Atama bekliyor</option>
                  {candidates.map(name => <option key={name}>{name}</option>)}
                </select>
              </td>
            </tr>
          ))}</tbody>
        </table>
        <p role="status">{busy ? 'Kaydediliyor…' : notice} {remaining ? remaining + ' ders atama bekliyor.' : 'Tüm derslere görevli atandı.'}</p>
      </section>
      <p className="muted">{temporary
        ? 'Tarayıcı depolaması kullanılamıyor. Değişiklikler yalnızca bu sayfa açıkken geçerli.'
        : 'Değişiklikler bu tarayıcı profilinde otomatik saklanır. Ortak bilgisayarda çıkmadan önce demoyu sıfırlayın.'}</p>
    </main>
  )
}
