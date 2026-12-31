import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { publicPage } from './publicRoutes'
import { PublicPage } from './PublicPages'

if (publicPage) document.title = publicPage.title + ' · Lise Planlama'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {publicPage ? <PublicPage /> : <App />}
  </StrictMode>,
)
