import React from 'react'
import ReactDOM from 'react-dom/client'
import { getCurrentWindow } from '@tauri-apps/api/window'
import App from './App'
import './styles.css'

// Swallow F1 so the WebView does not open its help page
window.addEventListener(
  'keydown',
  (e) => {
    if (e.key === 'F1') e.preventDefault()
  },
  { capture: true },
)

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
)

// The window starts hidden; reveal it once the first frame is painted to avoid a blank flash
requestAnimationFrame(() => {
  getCurrentWindow().show().catch(() => {})
})
