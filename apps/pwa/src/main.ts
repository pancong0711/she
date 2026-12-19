import { createApp } from 'vue'
import App from './App.vue'
import './style.css'
import { setPairingToken } from './api/http.js'

// Optional one-time pairing convenience. Prefer `#pairingToken=<token>` (a URL
// fragment is not sent to GitHub Pages or any HTTP access log); support the
// legacy `?pairingToken=` form for compatibility. Both are removed from the
// address bar immediately after the token is stored locally.
try {
  const url = new URL(window.location.href)
  const fragmentParams = new URLSearchParams(url.hash.startsWith('#') ? url.hash.slice(1) : '')
  const fragmentToken = fragmentParams.get('pairingToken')
  const queryToken = url.searchParams.get('pairingToken')
  const pairingToken = fragmentToken ?? queryToken
  if (pairingToken !== null && pairingToken.trim() !== '') {
    setPairingToken(pairingToken)
    url.searchParams.delete('pairingToken')
    if (fragmentToken !== null) url.hash = ''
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
