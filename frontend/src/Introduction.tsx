import { useEffect, useState } from 'react'
import { contactEmail, contactLink } from './publicRoutes'
import './Introduction.css'
import { examples } from './sampleSchedules'

const questions = [
  ['Bilgisayara program kurmam gerekiyor mu?', 'Hayır. Okul hesabınızla internet tarayıcısından giriş yapabilirsiniz.'],
  ['Mevcut ders programımı aktarabilir miyim?', 'Evet. Öğretmenler ekranından desteklenen Excel şablonunu veya okul raporunu yükleyin. Eşleşmeleri önizlemede kontrol edip taslağı kaydedin.'],
  ['Öğretmenler telefondan ne görebilir?', 'Öğretmenler kendi hesaplarından yayımlanmış ders ve nöbet programlarını takip edebilir.'],
  ['Çizelgeleri yazdırabilir miyim?', 'Evet. Dosyalar ekranından yayımlanan ders ve nöbet çizelgelerini Excel veya Word olarak indirip yazdırabilirsiniz.'],
]

const examplesByPage = ['program', 'nobet', 'bos-dersler']

function ScheduleExample() {
  const [active, setActive] = useState(0)
  const sample = examples[active]
  useEffect(() => {
    function showExample() {
      if (location.hash !== '#ornek') return
      const index = examplesByPage.indexOf(new URLSearchParams(location.search).get('konu') ?? '')
      if (index >= 0) setActive(index)
      document.getElementById('ornek')?.scrollIntoView({ block: 'center' })
    }
    showExample()
    window.addEventListener('hashchange', showExample)
    return () => window.removeEventListener('hashchange', showExample)
  }, [])
  return (
    <section className="intro-sample" id="ornek" tabIndex={-1} aria-labelledby="sample-school">
      <div className="intro-caption">
        <h2 id="sample-school">Örnek Anadolu Lisesi</h2>
        <small>Pazartesi · Örnek veriler</small>
      </div>
      <div className="intro-switch" role="group" aria-label="Örnek çizelgeler">
        {examples.map(({ title }, index) => (
          <button key={title} aria-pressed={active === index} onClick={() => setActive(index)}>{title}</button>
        ))}
      </div>
      <table aria-label={sample.title}>
        <thead><tr>{sample.columns.map(column => <th scope="col" key={column}>{column}</th>)}</tr></thead>
        <tbody>{sample.rows.map(row => (
          <tr key={row[0]}>{row.map((cell, i) => <td key={sample.columns[i]}>{cell}</td>)}</tr>
        ))}</tbody>
      </table>
      <div className="intro-example-actions">
        <small role="status">{sample.note}</small>
        <a href={'/demo#' + examplesByPage[active]}>Demoda Dene →</a>
      </div>
    </section>
  )
}

export default function Introduction() {
  const [message, setMessage] = useState('')

  async function copyEmail() {
    try {
      await navigator.clipboard.writeText(contactEmail)
      setMessage('E-posta adresi kopyalandı.')
    } catch {
      setMessage('Adresi seçerek elle kopyalayabilirsiniz.')
    }
  }

  return (
    <main className="intro">
      <div className="intro-hero">
        <div>
          <h1>Okulun haftası<br /><span>tek ekranda.</span></h1>
          <p>Ders programını hazırlayın, nöbetleri dengeli dağıtın ve boş kalan derslere uygun öğretmenleri bulun.</p>
          <div className="intro-links">
            <a className="primary" href="/demo">Demoyu Dene →</a>
            <a href="/ogretici">Nasıl Kullanılır? →</a>
          </div>
        </div>
        <ScheduleExample />
      </div>
      <section className="intro-features" aria-label="Planlama araçları">
        {examples.map(({ title, description }) => (
          <div key={title}><h2>{title}</h2><p>{description}</p></div>
        ))}
      </section>
      <section className="intro-block">
        <h2>Nasıl Başlanır?</h2>
        <ol>
          <li>Okul takvimini ve zil saatlerini belirleyin.</li>
          <li>Şubeleri, dersleri ve öğretmenleri ekleyin.</li>
          <li>Programı Excel’den aktarın veya bir taslak oluşturun.</li>
          <li>Çizelgeleri kontrol edip öğretmenlerle paylaşmak için yayımlayın.</li>
        </ol>
      </section>
      <section className="intro-block">
        <h2>Sık Sorulan Sorular</h2>
        <div>{questions.map(([question, answer]) => (
          <details key={question}><summary>{question}</summary><p>{answer}</p></details>
        ))}</div>
      </section>
      <section className="intro-block">
        <h2>Okulunuzda Deneyin</h2>
        <div>
          <p>Okulunuzda kullanım hakkında bilgi almak için bize yazın.</p>
          <div className="intro-links">
            <a href={contactLink}>{contactEmail}</a>
            <button className="secondary" onClick={copyEmail}>Adresi Kopyala</button>
          </div>
          <small role="status">{message}</small>
        </div>
      </section>
    </main>
  )
}
