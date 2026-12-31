import { lazy, Suspense, useRef, useState } from 'react'
import UsageGuide from './UsageGuide'
import './PublicPages.css'
import { contactLink, pages, publicPage } from './publicRoutes'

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
          <a href={contactLink}>İletişim</a>
          {publicPage && <a className="public-login" href="/">Giriş Yap</a>}
        </nav>
      </div>
    </header>
  )
}

const Introduction = lazy(() => import('./Introduction'))

export function PublicPage() {
  return (
    <div className="page">
      <PublicHeader />
      {publicPage?.path === '/ogretici' ? <UsageGuide /> : publicPage?.path === '/tanitim' ? (
        <Suspense fallback={<main className="visitor-intro" role="status">Tanıtım yükleniyor…</main>}>
          <Introduction />
        </Suspense>
      ) : (
        <main className="visitor-intro">
          <h1>Örnek Okul Demosu</h1>
          <p>Etkileşimli demo hazırlanıyor. Bu sırada örnek çizelgeleri tanıtım sayfasında inceleyebilirsiniz.</p>
          <a href="/tanitim">Örnekleri İncele →</a>
        </main>
      )}
    </div>
  )
}
