import { createApp } from 'vue'
import App from './App.vue'
import './style.css'
import { setPairingToken } from './api/http.js'

// Optional one-time pairing convenience: `/…?pairingToken=<token>` stores the
// installation token locally, then removes it from the address bar.
try {
  const url = new URL(window.location.href)
  const pairingToken = url.searchParams.get('pairingToken')
  if (pairingToken !== null && pairingToken.trim() !== '') {
    setPairingToken(pairingToken)
    url.searchParams.delete('pairingToken')
    window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`)
  }
} catch {
  // History/localStorage can be unavailable in hardened contexts.
}

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    const swUrl = new URL('sw.js', document.baseURI).pathname
    void navigator.serviceWorker.register(swUrl).catch(() => undefined)
  })
}

createApp(App).mount('#app')
