/* Track Pacer service worker: keeps the app usable at a track with no signal.
   Pages: network first (so updates arrive), cached copy if the network is slow or down.
   Everything else, including Google Fonts: cache first. */
const CACHE = 'track-pacer-__BUILD__'
const ASSETS = ['./', 'index.html', 'run.html', 'pwa.js', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/maskable-512.png']

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(ASSETS)).then(() => self.skipWaiting()))
})
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()))
})

const timeout = (ms, p) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))])

self.addEventListener('fetch', e => {
  const req = e.request
  if (req.method !== 'GET') return
  const url = new URL(req.url)
  const sameOrigin = url.origin === self.location.origin
  const fonts = /fonts\.(googleapis|gstatic)\.com$/.test(url.hostname)
  if (!sameOrigin && !fonts) return

  if (req.mode === 'navigate') {
    const page = /\/run\.html$/.test(url.pathname) ? 'run.html' : 'index.html'
    e.respondWith(
      timeout(3000, fetch(req))
        .then(res => { if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(page, copy)) } return res })
        .catch(() => caches.match(page)),
    )
    return
  }
  e.respondWith(
    caches.match(req).then(hit => hit || fetch(req).then(res => {
      if (res.ok || res.type === 'opaque') { const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)) }
      return res
    })),
  )
})
