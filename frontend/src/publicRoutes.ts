export const pages = [
  { path: '/tanitim', title: 'Tanıtım' },
  { path: '/demo', title: 'Demo' },
  { path: '/ogretici', title: 'Öğretici' },
]

export const publicPage = pages.find(page => page.path === window.location.pathname.replace(/\/$/, ''))
