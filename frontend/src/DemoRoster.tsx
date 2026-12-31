import { useState, type FormEvent } from 'react'
import { days, places } from './demoSchool'
import type { DemoProps, Teacher } from './demoModel'

export function DemoTeachers({ school, change }: DemoProps) {
  const [edit, setEdit] = useState<Teacher | null>(null)
  const [search, setSearch] = useState('')
  const [error, setError] = useState('')
  const list = school.teachers.filter(t => (t.name + ' ' + t.subject).toLocaleLowerCase('tr').includes(search.toLocaleLowerCase('tr')))
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const name = String(form.get('name')).trim()
    const subject = String(form.get('subject')).trim()
    const day = form.get('day')
    if (!name || !subject) return setError('Ad soyad ve branş girin.')
    if (school.teachers.some(t => t.id !== edit?.id && t.name.localeCompare(name, 'tr', { sensitivity: 'accent' }) === 0)) {
      return setError('Bu ad listede var. Farklı bir örnek ad girin.')
    }
    const id = edit?.id ?? Math.max(30, ...school.teachers.map(t => t.id)) + 1
    const teacher = { id, name, subject, dutyDay: day === '' ? null : Number(day) }
    if (edit && edit.dutyDay !== teacher.dutyDay &&
      !confirm('Eski güne ait nöbetler taslaklardan kaldırılacak. Yayımlanmış haftalar korunacak. Devam edilsin mi?')) return
    change(s => {
      if (!edit) s.teachers.push(teacher)
      else {
        s.teachers = s.teachers.map(t => t.id === id ? teacher : t)
        if (edit.dutyDay !== teacher.dutyDay) {
          for (const week of s.weeks) week.grid = week.grid.map(row => row.map(value => value === id ? null : value))
        }
      }
    }, name + ' kaydedildi.')
    setEdit(null)
    setError('')
    setSearch('')
    event.currentTarget.reset()
  }

  function remove(t: Teacher) {
    if (!confirm(t.name + ' ve bu öğretmenin tüm örnek ders, nöbet ve görevlendirme kayıtları silinsin mi?')) return
    change(s => {
      s.teachers = s.teachers.filter(person => person.id !== t.id)
      s.schedule = s.schedule.filter(l => l.teacherId !== t.id)
      s.published = s.published.filter(l => l.teacherId !== t.id)
      for (const week of s.weeks) {
        for (const grid of [week.grid, week.published]) {
          grid?.forEach(row => row.forEach((value, i) => { if (value === t.id) row[i] = null }))
        }
      }
    }, 'Öğretmen kaldırıldı.')
    setEdit(null)
  }

  return <>
    <section className="card">
      <h2>{edit ? 'Öğretmeni Düzenle' : 'Örnek Öğretmen Ekle'}</h2>
      <form key={edit?.id ?? 'new'} className="demo-fields" onSubmit={submit}>
        <label>Ad Soyad<input name="name" maxLength={60} defaultValue={edit?.name} required /></label>
        <label>Branş<input name="subject" maxLength={60} defaultValue={edit?.subject} required /></label>
        <label>Nöbet Günü<select name="day" defaultValue={edit?.dutyDay ?? ''}>
          <option value="">Muaf</option>
          {days.map((day,i) => <option key={day} value={i}>{day}</option>)}
        </select></label>
        <button className="primary">{edit ? 'Kaydet' : 'Öğretmen Ekle'}</button>
        {edit && <button type="button" className="secondary" onClick={() => { setEdit(null); setError('') }}>Vazgeç</button>}
      </form>
      {error && <p role="alert">{error}</p>}
    </section>
    <section className="card">
      <label>Öğretmen Ara ({list.length})<input type="search" value={search} onChange={e => setSearch(e.target.value)} /></label>
      <div className="table-scroll"><table className="demo-roster">
        <thead><tr><th>Ad Soyad</th><th>Branş</th><th>Ders Saati</th><th>Nöbet Günü</th><th>İşlem</th></tr></thead>
        <tbody>{list.map(t => <tr key={t.id}>
          <td>{t.name}</td><td>{t.subject}</td><td data-label="Ders Saati">{school.schedule.filter(l => l.teacherId === t.id).length}</td>
          <td data-label="Nöbet Günü">{t.dutyDay === null ? 'Muaf' : days[t.dutyDay]}</td>
          <td><div className="actions">
            <button className="secondary" onClick={() => { setEdit(t); setError(''); window.scrollTo(0,0) }}>Düzenle</button>
            <button className="text-button" onClick={() => remove(t)}>Sil</button>
          </div></td>
        </tr>)}</tbody>
      </table></div>
    </section>
  </>
}

export function DemoSections({ school, change }: DemoProps) {
  const [section, setSection] = useState(school.sections[0] ?? '')
  const [error, setError] = useState('')
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const name = String(form.get('section')).trim().toLocaleUpperCase('tr')
    if (!name || school.sections.includes(name)) return setError('Yeni ve benzersiz bir şube adı girin.')
    const source = String(form.get('source'))
    change(s => {
      s.sections.push(name)
      if (source) {
        s.sections = s.sections.filter(n => n !== source)
        for (const lesson of [...s.schedule, ...s.published]) if (lesson.section === source) lesson.section = name
      }
    }, 'Şube kaydedildi.')
    event.currentTarget.reset()
    setSection(name)
    setError('')
  }
  const lessons = school.schedule.filter(l => l.section === section)
  return <section className="card">
    <form className="demo-fields" onSubmit={submit}>
      <label>İşlem<select name="source">
        <option value="">Yeni şube ekle</option>
        {school.sections.map(name => <option key={name} value={name}>{name} adını değiştir</option>)}
      </select></label>
      <label>Şube Adı<input name="section" placeholder="9-D" maxLength={12} required /></label>
      <button className="primary">Şubeyi Kaydet</button>
    </form>
    {error && <p role="alert">{error}</p>}
    {section && <>
      <div className="demo-fields">
        <label>Şube<select value={section} onChange={e => setSection(e.target.value)}>
          {school.sections.map(name => <option key={name}>{name}</option>)}
        </select></label>
        <a href={'#program/' + encodeURIComponent(section)}>Dersleri Düzenle →</a>
        <button className="text-button" onClick={() => {
          if (!confirm(section + ' ve tüm örnek dersleri silinsin mi?')) return
          change(s => {
            s.sections = s.sections.filter(name => name !== section)
            s.schedule = s.schedule.filter(l => l.section !== section)
            s.published = s.published.filter(l => l.section !== section)
          }, 'Şube silindi.')
          setSection(school.sections.find(name => name !== section) ?? '')
        }}>Şubeyi Sil</button>
      </div>
      <h2>{section} · Haftada {lessons.length} ders</h2>
      <ul>{[...new Set(lessons.map(l => l.subject))].map(subject =>
        <li key={subject}>{subject} · {lessons.filter(l => l.subject === subject).length} saat</li>)}</ul>
    </>}
  </section>
}

export function DutyCounts({ school }: DemoProps) {
  return <div className="table-scroll"><table>
    <thead><tr><th>Öğretmen</th>{places.map(place => <th key={place}>{place}</th>)}<th>Toplam</th></tr></thead>
    <tbody>{school.teachers.map(t => {
      const totals = places.map((_,i) => school.weeks.filter(w => w.published?.some(row => row[i] === t.id)).length)
      return <tr key={t.id}><td>{t.name}</td>{totals.map((n,i) => <td key={places[i]}>{n}</td>)}
        <td>{totals.reduce((a,b) => a+b,0)}</td></tr>
    })}</tbody>
  </table></div>
}
