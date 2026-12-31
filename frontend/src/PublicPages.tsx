import { useRef, useState } from 'react'
import UsageGuide from './UsageGuide'
import './PublicPages.css'
import { pages, publicPage } from './publicRoutes'

export function BrandMark() {
  return <span className="brand-mark" aria-hidden="true">
    <span className="brand-schedule-grid"><span /><span /><span /><span /><span /><span /></span>
  </span>
}

export function PublicHeader() {
  const [open, setOpen] = useState(false)
  const toggle = useRef<HTMLButtonElement>(null)
  return (
    <header className="public-header" onKeyDown={event => {
      if (open && event.key === 'Escape') {
        setOpen(false)
        toggle.current?.focus()
      }
    }}>
      <div className="public-bar">
        <a className="brand" href="/"><BrandMark />Lise Planlama</a>
        <button ref={toggle} type="button" className="secondary public-toggle" aria-expanded={open}
          aria-controls="visitor-nav" onClick={() => setOpen(!open)}>{open ? 'Kapat' : 'Menü'}</button>
        <nav id="visitor-nav" aria-label="Ziyaretçi menüsü" className={open ? 'is-open' : ''}>
          {pages.map(page => <a key={page.path} href={page.path}
            aria-current={page === publicPage ? 'page' : undefined}>{page.title}</a>)}
          <a href="mailto:hyildiz955@gmail.com?subject=Lise%20Planlama%20%E2%80%94%20Okulumuz%20%C4%B0%C3%A7in%20Bilgi%20Talebi">İletişim</a>
          {publicPage && <a className="public-login" href="/">Giriş Yap</a>}
        </nav>
      </div>
    </header>
  )
}

export function PublicPage() {
  const demo = publicPage?.path === '/demo'
  return (
    <div className="page">
      <PublicHeader />
      {publicPage?.path === '/ogretici' ? <UsageGuide /> : (
        <main className="visitor-intro">
          <h1>{demo ? 'Örnek Okul Demosu' : 'Lise Planlama'}</h1>
          <p>{demo
            ? 'Etkileşimli demo hazırlanıyor. Bu sırada örnek bir okul gününün nasıl planlandığını kullanım rehberinden inceleyebilirsiniz.'
            : 'Okul idaresi ders programını ve nöbet çizelgesini hazırlar, boş kalan derslere uygun öğretmenleri atar. Öğretmenler yayımlanan programlarını telefondan veya bilgisayardan takip eder.'}</p>
          <a href="/ogretici">Kullanım Rehberini İncele →</a>
        </main>
      )}
    </div>
  )
}
