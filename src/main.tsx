import React from 'react'
import ReactDOM from 'react-dom/client'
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

// The WebView's own menu (Back, Refresh, Print...) follows the OS language and means nothing here;
// text fields keep it for copy/paste, everything else either has its own menu or none
window.addEventListener('contextmenu', (e) => {
  const target = e.target as HTMLElement
  if (!target.closest('input, textarea, [contenteditable="true"]')) e.preventDefault()
})

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
)