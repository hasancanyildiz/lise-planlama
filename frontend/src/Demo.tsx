import { useEffect, useState } from 'react'
import { initialDemo, loadDemo, saveDemo } from './demoStore'
import type { DemoState } from './demoStore'
import { examples } from './sampleSchedules'
import './Demo.css'

const [lessons, duties, vacancies] = examples
const keyFor = (row: string[]) => row[0] + '/' + row[1]
const slots = vacancies.rows.map(row => ({
  key: keyFor(row),
  row,
  candidates: duties.rows.map(duty => duty[1]).filter(name =>
    !lessons.rows.some(lesson => lesson[0] === row[0] && lesson[3] === name)),
}))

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
      <section className="card" aria-labelledby="demo-coverages">
        <h2 id="demo-coverages">Pazartesi · Boş Dersler</h2>
        <p>Atama bekleyen ders için bir nöbetçi seçin. O saatte dersi olan öğretmenler listede görünmez.</p>
        <table aria-label="Örnek boş ders görevlendirmeleri">
          <thead><tr>{vacancies.columns.map(col => <th key={col} scope="col">{col}</th>)}</tr></thead>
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
