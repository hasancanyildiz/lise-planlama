export const contactEmail = 'hyildiz955@gmail.com'
export const contactLink = `mailto:${contactEmail}?subject=${encodeURIComponent('Lise Planlama — Okulumuz İçin Bilgi Talebi')}`

export const pages = [
  { path: '/tanitim', title: 'Tanıtım' },
  { path: '/demo', title: 'Demo' },
  { path: '/ogretici', title: 'Öğretici' },
]

export const publicPage = pages.find(page => page.path === window.location.pathname.replace(/\/$/, ''))
