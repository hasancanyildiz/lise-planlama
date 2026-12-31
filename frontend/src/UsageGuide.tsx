import { useEffect, useRef, useState } from 'react'
import { topics } from './guideTopics'
import WorkspaceHeading from './WorkspaceHeading'
import './UsageGuide.css'

type Topic = (typeof topics)[number]
type GuidePage = Extract<Topic, { page: string }>['page']
const pictures = import.meta.glob<string>('./assets/guide/*.png', { eager: true, import: 'default' })
const oldLinks: Record<string, string> = {
  'guide-setup': 'takvim', 'guide-daily': 'nobet-duzeni', 'guide-management': 'dosyalar',
}

const demoRoutes: Record<string, string> = {
  ogretmenler: 'ogretmenler', subeler: 'subeler', 'ders-atama': 'program', program: 'program',
  programim: 'program/kisisel', 'nobet-duzeni': 'nobet', nobet: 'nobet', sayilar: 'nobet/sayilar',
  gorevlendirme: 'bos-dersler', mazeret: 'bos-dersler', rapor: 'bos-dersler',
}

function currentId() {
  const hash = window.location.hash.slice(1)
  return oldLinks[hash] ?? hash
}

function normalize(text: string) {
  return text.toLocaleLowerCase('tr').replaceAll('ı', 'i').normalize('NFD').replace(/\p{M}/gu, '')
}

export default function UsageGuide({ onOpenPage, pageOrder }: {
  onOpenPage?: (page: GuidePage) => void
  pageOrder?: readonly string[]
}) {
  const [id, setId] = useState(currentId)
  const [query, setQuery] = useState('')
  const [menuOpen, setMenuOpen] = useState(false)
  const [copied, setCopied] = useState('')
  const heading = useRef<HTMLHeadingElement>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  const available = topics.filter(item => !pageOrder || !('page' in item) || pageOrder.includes(item.page))
  const index = Math.max(0, available.findIndex(item => item.id === id))
  const topic = available[index]
  const demoRoute = demoRoutes[topic.id]
  const sample = demoRoute?.split('/')[0]
  const exampleHref = sample && ['program', 'nobet', 'bos-dersler'].includes(sample)
    ? '/tanitim?konu=' + sample + '#ornek' : '/tanitim#ornek'
  const image = pictures['./assets/guide/' + topic.image + '.png']
  const words = normalize(query.trim()).split(/\s+/)
  const matches = available.filter(item => {
    const text = normalize([item.title, ...item.steps, item.tip, item.caption].join(' '))
    return words.every(word => text.includes(word))
  })

  useEffect(() => {
    function update() {
      setId(currentId())
      setMenuOpen(false)
      setQuery('')
      setCopied('')
      dialog.current?.close()
      heading.current?.focus({ preventScroll: true })
      heading.current?.scrollIntoView({ block: 'start' })
    }
    window.addEventListener('hashchange', update)
    return () => window.removeEventListener('hashchange', update)
  }, [])

  async function copyLink() {
    const url = new URL('/ogretici', window.location.origin)
    url.hash = topic.id
    try {
      await navigator.clipboard.writeText(url.href)
      setCopied('Konu bağlantısı kopyalandı.')
    } catch {
      setCopied(url.href)
    }
  }

  return (
    <main className="workspace ledger-workspace guide" aria-labelledby="guide-heading">
      <WorkspaceHeading title="Kullanım Rehberi" id="guide-heading"
        description="Okul kurulumundan günlük görevlendirmelere kadar işlemleri örnek ekranlarla izleyin." />
      <div className="guide-layout">
        <nav aria-label="Rehber konuları">
          <label>Konu Ara
            <input type="search" placeholder="Örn. nöbet, Excel, mazeret" value={query}
              onChange={event => { setQuery(event.target.value); setMenuOpen(true) }} />
          </label>
          <button className="secondary guide-menu" aria-expanded={menuOpen} aria-controls="guide-options"
            onClick={() => setMenuOpen(!menuOpen)}>{menuOpen ? 'Konuları Kapat' : 'Tüm Konular'} · {available.length}</button>
          <div id="guide-options" className={'guide-options' + (menuOpen ? ' is-open' : '')}>
              {matches.map(item => <a key={item.id} href={'#' + item.id}
                aria-current={topic === item ? 'location' : undefined}
                onClick={() => {
                  setQuery('')
                  setMenuOpen(false)
                  if (topic === item) heading.current?.focus()
                }}>{item.title}</a>)}
              {!matches.length && <p role="status">Konu bulunamadı. Daha kısa bir sözcük deneyin.</p>}
          </div>
        </nav>
        <article className="card">
          <div className="guide-tools">
            <span className="muted">Konu {index + 1} / {available.length}</span>
            <button className="text-button" onClick={copyLink}>Bağlantıyı Kopyala</button>
          </div>
          {copied && <p role="status">{copied}</p>}
          <h2 ref={heading} tabIndex={-1}>{topic.title}</h2>
          <ol>{topic.steps.map(step => <li key={step}>{step}</li>)}</ol>
          <figure>
            <button className="guide-picture" aria-label="Ekran görüntüsünü büyüt" onClick={() => dialog.current?.showModal()}>
              <img src={image} alt={topic.caption} />
            </button>
            <figcaption>{topic.caption} Görseli büyütmek için seçin.</figcaption>
          </figure>
          <dialog ref={dialog} aria-label={topic.title + ' ekran görüntüsü'}>
            <button className="secondary" onClick={() => dialog.current?.close()}>Kapat</button>
            <div><img src={image} alt={topic.caption} /></div>
          </dialog>
          <p className="guide-tip">{topic.tip}</p>
          <div className="actions">
            {onOpenPage && 'page' in topic && <button className="primary" onClick={() => onOpenPage(topic.page)}>İlgili Ekranı Aç</button>}
            <a href={exampleHref}>Örnek Çizelgeler</a>
            <a href={demoRoute ? "/demo#" + demoRoute : "/demo"}>Demoyu Dene</a>
          </div>
          <nav className="guide-tools" aria-label="Konu geçişleri">
            {index > 0 && <a href={'#' + available[index - 1].id}>← Önceki Konu</a>}
            {index < available.length - 1 && <a href={'#' + available[index + 1].id}>Sonraki Konu →</a>}
          </nav>
        </article>
      </div>
    </main>
  )
}
