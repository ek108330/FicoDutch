import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'

if (window.location.pathname === import.meta.env.BASE_URL && import.meta.env.MODE === "android") {
  window.history.replaceState(window.history.state, "", "/");
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
