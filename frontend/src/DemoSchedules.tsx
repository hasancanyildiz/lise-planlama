import { useEffect, useRef, useState } from 'react'
import { days, times, places, deputies } from './demoSchool'
import { fillDuties, type DemoProps } from './demoModel'
import { DutyCounts } from './DemoRoster'

function DayPicker({ day, onChange }: { day: number; onChange: (day: number) => void }) {
  return <label className="demo-day">Gün
    <select value={day} onChange={e => onChange(Number(e.target.value))}>
      {days.map((name, index) => <option key={name} value={index}>{name}</option>)}
      <option value={-1}>Tüm Hafta</option>
    </select>
  </label>
}

export function DemoTimetable({ school, change, sectionKey }: DemoProps & { sectionKey: string }) {
  const [section, setSection] = useState(school.sections.find(name => encodeURIComponent(name) === sectionKey) ?? school.sections[0])
  const [teacher, setTeacher] = useState(school.teachers[0]?.id)
  const [view, setView] = useState(sectionKey === 'kisisel' ? 'personal' : 'section')
  const [dayIndex, setDayIndex] = useState(0)
  const [editing, setEditing] = useState<{ day: number; time: string } | null>(null)
  const personal = view === 'personal'
  const schedule = personal ? school.published : school.schedule
  const lessons = schedule.filter(l => view === 'section' ? l.section === section : l.teacherId === teacher)
  const people = school.teachers
  const unavailable = editing ? schedule.filter(l => l.day === editing.day && l.time === editing.time && l.section !== section) : []
  const current = lessons.find(l => l.day === editing?.day && l.time === editing?.time)
  if (!section || !people.length) return <p>Önce bir şube ve öğretmen ekleyin.</p>
  return <section className="card">
    <div className="demo-fields">
      <label>Görünüm<select value={view} onChange={e => { setView(e.target.value); setEditing(null) }}>
        <option value="section">Şube · Taslak</option>
        <option value="teacher">Öğretmen · Taslak</option>
        <option value="personal">Öğretmen · Yayımlanan</option>
      </select></label>
      {view === 'section' ? <label>Şube<select value={section} onChange={e => { setSection(e.target.value); setEditing(null) }}>
        {school.sections.map(name => <option key={name}>{name}</option>)}
      </select></label> : <label>Öğretmen<select value={teacher} onChange={e => setTeacher(Number(e.target.value))}>
        {people.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
      </select></label>}
      {!personal && <button className="primary" onClick={() => {
        if (confirm('Tüm şubelerin taslak programı demoda yayımlansın mı? Boş ders listesi de güncellenir.')) {
          change(s => { s.published = structuredClone(s.schedule) }, 'Ders programı demoda yayımlandı.')
          setEditing(null)
        }
      }}>Taslağı Yayımla</button>}
    </div>
    <p>{view === 'section' ? 'Bir ders saatini seçin. Değişiklikler taslağa kaydedilir.' :
      'Düzenleme yapmak için Şube · Taslak görünümüne geçin.'}</p>
    <DayPicker day={dayIndex} onChange={day => { setDayIndex(day); setEditing(null) }} />
    {editing && <form className="demo-fields demo-edit" key={editing.day + editing.time} onSubmit={e => {
      e.preventDefault()
      const form = new FormData(e.currentTarget)
      const choice = form.get('teacher')
      const person = people.find(t => String(t.id) === choice)
      change(s => {
        s.schedule = s.schedule.filter(l => l.section !== section || l.day !== editing.day || l.time !== editing.time)
        if (person) s.schedule.push({ ...editing, section, teacherId: person.id,
          subject: String(form.get('subject')).trim() || person.subject })
      }, person ? 'Ders taslağa kaydedildi.' : 'Ders taslaktan kaldırıldı.')
      setEditing(null)
    }}>
      <strong>{section} · {days[editing.day]} {editing.time}</strong>
      <label>Öğretmen<select name="teacher" defaultValue={current?.teacherId ?? ''}>
        <option value="">Dersi kaldır</option>
        {people.map(t => {
          const clash = unavailable.find(l => l.teacherId === t.id)
          return <option key={t.id} value={t.id} disabled={!!clash}>{t.name} · {clash ? clash.section + ' dersinde' : t.subject}</option>
        })}
      </select></label>
      <label>Ders Adı<input name="subject" maxLength={55} defaultValue={current?.subject} placeholder="Boşsa öğretmenin branşı" /></label>
      <button className="primary">Kaydet</button>
      <button className="secondary" type="button" onClick={() => setEditing(null)}>Vazgeç</button>
    </form>}
    <div className="table-scroll"><table className="demo-grid" data-week={dayIndex === -1}>
      <thead><tr><th>Saat</th>{days.map((day,d) => <th key={day} data-active={dayIndex === d}>{day}</th>)}</tr></thead>
      <tbody>{times.map(time => <tr key={time}><th>{time}</th>{days.map((day,d) => {
        const lesson = lessons.find(l => l.time === time && l.day === d)
        const person = people.find(t => t.id === lesson?.teacherId)
        return <td key={day} data-active={dayIndex === d}>{view === 'section' ?
          <button className="secondary" aria-label={day + ' ' + time + ' ' + (lesson?.subject ?? 'Ders ekle')}
            onClick={() => {
              setEditing({ day: d, time })
              requestAnimationFrame(() => document.querySelector<HTMLSelectElement>('.demo-edit select')?.focus())
            }}>{lesson?.subject ?? '+ Ders'}<small>{person?.name}</small></button>
          : lesson ? lesson.section + ' · ' + lesson.subject : '—'}</td>
      })}</tr>)}</tbody>
    </table></div>
    {personal && <><h2>Yayımlanan Nöbetler</h2>
      <ul>{school.weeks.map(w => w.published?.map((row,d) => row.includes(teacher) &&
        <li key={w.start + d}>{w.start} haftası · {days[d]} · {places[row.indexOf(teacher)]}</li>))}</ul>
    </>}
  </section>
}

export function DemoDuty(props: DemoProps & { showCounts: boolean }) {
  const [dayIndex, setDayIndex] = useState(0)
  const counts = useRef<HTMLDetailsElement>(null)
  useEffect(() => {
    if (props.showCounts) counts.current?.scrollIntoView({ block: 'start' })
  }, [props.showCounts])
  const { school, change } = props
  const [index, setIndex] = useState(4)
  const week = school.weeks[index]
  const missing = week.grid.flat().filter(id => id === null).length
  return <section className="card">
    <div className="demo-fields">
      <label>Hafta Başlangıcı<select value={index} onChange={e => setIndex(Number(e.target.value))}>
        {school.weeks.map((w,i) => <option key={w.start} value={i}>{w.start} · {w.published ? 'Yayında' : 'Taslak'}</option>)}
      </select></label>
      <button className="secondary" disabled={!missing} onClick={() => change(s => fillDuties(s,index),
        'Uygun öğretmenler önerildi. Yayımlamadan önce kontrol edin.')}>Boş Hücreleri Doldur</button>
      <button className="primary" onClick={() => {
        if (confirm((missing ? missing + ' görev boş. ' : '') + 'Bu hafta demoda yayımlansın mı?')) {
          change(s => { s.weeks[index].published = structuredClone(week.grid) }, 'Hafta yayımlandı. Nöbet sayıları güncellendi.')
        }
      }}>Bu Haftayı Yayımla</button>
    </div>
    <p>{missing} boş görev · Aynı gün görevli bir öğretmen seçerseniz iki yer takas edilir.</p>
    <p className="muted">Öneriler, geçmiş görev sayılarıyla çalışan basit bir demo simülasyonudur.</p>
    <DayPicker day={dayIndex} onChange={setDayIndex} />
    <div className="table-scroll"><table className="demo-grid" data-week={dayIndex === -1}>
      <thead><tr><th>Nöbet Yeri</th>{days.map((day,d) => <th key={day} data-active={dayIndex === d}>{day}</th>)}</tr></thead>
      <tbody>
        <tr><th>Müdür Yardımcısı</th>{days.map((day,d) => <td key={day} data-active={dayIndex === d}>{deputies[d % deputies.length]}</td>)}</tr>
        {places.map((place,i) => <tr key={place}><th>{place}</th>{week.grid.map((row,d) =>
          <td key={d} data-active={dayIndex === d}><select aria-label={days[d] + ' ' + place} value={row[i] ?? ''} onChange={e => {
            const id = e.target.value === '' ? null : Number(e.target.value)
            change(s => {
              const target = s.weeks[index].grid[d]
              const other = id === null ? -1 : target.indexOf(id)
              if (other >= 0) target[other] = target[i]
              target[i] = id
            }, 'Nöbet taslağı kaydedildi.')
          }}>
            <option value="">Boş</option>
            {school.teachers.filter(t => t.dutyDay === d).map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select></td>)}</tr>)}
      </tbody>
    </table></div>
    <div className="actions">
      <button className="secondary" onClick={() => {
        if (confirm('Bu haftanın taslak atamaları temizlensin mi?')) {
          change(s => s.weeks[index].grid.forEach(row => row.fill(null)), 'Taslak temizlendi.')
        }
      }}>Taslağı Temizle</button>
      {week.published && <button className="secondary" onClick={() => change(s => {
        if (week.published) s.weeks[index].grid = week.published.map((row, day) =>
          row.map(id => s.teachers.some(t => t.id === id && t.dutyDay === day) ? id : null))
      }, 'Güncel nöbet günlerine uygun atamalar geri yüklendi.')}>Yayındaki Haftaya Dön</button>}
    </div>
    <details ref={counts} open={props.showCounts}><summary>Öğretmen Nöbet Sayıları</summary><DutyCounts {...props} /></details>
  </section>
}
