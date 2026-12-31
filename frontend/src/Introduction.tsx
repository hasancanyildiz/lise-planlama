import { useState } from 'react'
import { contactEmail, contactLink } from './publicRoutes'
import './Introduction.css'

const examples = [
  {
    title: 'Ders Programı',
    columns: ['Saat', 'Şube', 'Ders', 'Öğretmen'],
    rows: [
      ['08.20', '9-A', 'Matematik', 'Ece Ada'],
      ['09.10', '9-A', 'Fizik', 'Can Deniz'],
      ['10.00', '9-A', 'Tarih', 'Ada Yel'],
      ['10.50', '9-A', 'Biyoloji', 'Ali Ekin'],
    ],
    note: '9-A şubesinin ilk dört dersi gösteriliyor.',
    description: 'Öğretmenlerin uygun saatlerini belirtin. Taslağı oluşturup şube ve öğretmen çakışmalarını yayımlamadan önce kontrol edin.',
  },
  {
    title: 'Nöbetler',
    columns: ['Görev Yeri', 'Öğretmen', 'Başlangıç', 'Bitiş'],
    rows: [
      ['Bahçe', 'Can Deniz', '08.20', '14.55'],
      ['Zemin Kat', 'Ece Ada', '08.20', '14.55'],
      ['1. Kat', 'Ada Yel', '08.20', '14.55'],
      ['2. Kat', 'Ali Ekin', '08.20', '14.55'],
    ],
    note: 'Pazartesi günü dört farklı yerde nöbet tutuluyor.',
    description: 'Öğretmenlerin uygun günlerini seçin. Geçmiş nöbet sayılarını ve görev yerlerini dikkate alan önerileri inceleyip haftayı yayımlayın.',
  },
  {
    title: 'Boş Dersler',
    columns: ['Saat', 'Şube', 'Ders', 'Görevli'],
    rows: [
      ['08.20', '10-A', 'Coğrafya', 'Can Deniz'],
      ['09.10', '11-B', 'Coğrafya', 'Ada Yel'],
      ['10.00', '10-C', 'Coğrafya', 'Ece Ada'],
      ['10.50', '11-A', 'Coğrafya', 'Bekliyor'],
    ],
    note: 'Dört boş dersin üçüne öğretmen atandı.',
    description: 'İzinli öğretmenin derslerini listeleyin. O saatte dersi olmayan nöbetçilerden birini görevlendirin ve günlük raporu indirin.',
  },
]

const questions = [
  ['Bilgisayara program kurmam gerekiyor mu?', 'Hayır. Okul hesabınızla internet tarayıcısından giriş yapabilirsiniz.'],
  ['Mevcut ders programımı aktarabilir miyim?', 'Evet. Öğretmenler ekranından desteklenen Excel şablonunu veya okul raporunu yükleyin. Eşleşmeleri önizlemede kontrol edip taslağı kaydedin.'],
  ['Öğretmenler telefondan ne görebilir?', 'Öğretmenler kendi hesaplarından yayımlanmış ders ve nöbet programlarını takip edebilir.'],
  ['Çizelgeleri yazdırabilir miyim?', 'Evet. Dosyalar ekranından yayımlanan ders ve nöbet çizelgelerini Excel veya Word olarak indirip yazdırabilirsiniz.'],
]

function ScheduleExample() {
  const [active, setActive] = useState(0)
  const sample = examples[active]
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
      <small role="status">{sample.note}</small>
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
            <a className="primary" href="#ornek">Örneği İncele ↓</a>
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
