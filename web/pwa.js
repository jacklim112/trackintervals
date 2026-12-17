/*
 * Track Pacer: extras for the installable app (not used inside Claude).
 *
 * 1. Offline: registers the service worker so the app opens at a track with no signal.
 * 2. Watch and headphone buttons: while a session runs, the app plays a near-silent
 *    audio loop so Android treats it as media. The phone's media notification, your
 *    Amazfit watch's music controls and Bluetooth headphone buttons then control
 *    the session:
 *      play/pause -> pause or resume
 *      next       -> skip the rest (or start the rep in tap-to-start mode)
 *      previous   -> add 15 s of rest
 *    The track title shown on the watch is the live status, e.g. "Rep 3/12 · 400 m".
 *    Playing media also keeps Android from throttling the page when the screen is off.
 * 3. Install button: shows one when the browser offers to install the app.
 */
(() => {
  'use strict'
  const TP = window.TrackPacer
  if (!TP) return

  /* ---------- offline ---------- */
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => { navigator.serviceWorker.register('sw.js').catch(() => {}) })
  }

  /* ---------- media session bridge ---------- */
  const ms = navigator.mediaSession
  let audio = null, statusTimer = 0, lastTitle = ''

  // 10 s of 8 kHz mono PCM with one-bit dither: inaudible, but real audio,
  // which Android needs before it shows media controls.
  function silentLoopUrl() {
    const sr = 8000, n = sr * 10, buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf)
    const w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)) }
    w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVE'); w(12, 'fmt ')
    v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true)
    v.setUint32(24, sr, true); v.setUint32(28, sr * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true)
    w(36, 'data'); v.setUint32(40, n * 2, true)
    for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, (i & 1) ? 1 : -1, true)
    return URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }))
  }

  function updateStatus() {
    const st = TP.status()
    if (!st || !ms) return
    const title = st.title, artist = st.paused ? 'Paused · press play to resume' : st.detail
    if (title + artist === lastTitle) return
    lastTitle = title + artist
    try {
      ms.metadata = new MediaMetadata({
        title, artist, album: 'Track Pacer',
        artwork: [{ src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png' }],
      })
      ms.playbackState = st.paused ? 'paused' : 'playing'
    } catch (e) {}
  }

  function setHandlers(on) {
    if (!ms) return
    const h = (a, fn) => { try { ms.setActionHandler(a, on ? fn : null) } catch (e) {} }
    h('play', () => { if (TP.status()?.paused) TP.togglePause() })
    h('pause', () => { if (TP.status() && !TP.status().paused) TP.togglePause() })
    h('nexttrack', () => TP.goNow())
    h('previoustrack', () => TP.addRest(15))
    h('stop', null)
  }

  TP.on('start', () => {
    if (!audio) { audio = new Audio(silentLoopUrl()); audio.loop = true; audio.preload = 'auto' }
    audio.play().catch(() => {})
    setHandlers(true)
    lastTitle = ''
    updateStatus()
    clearInterval(statusTimer)
    statusTimer = setInterval(updateStatus, 1000)
  })
  TP.on('pause', () => { lastTitle = ''; updateStatus() })
  TP.on('segment', () => { lastTitle = ''; updateStatus() })
  TP.on('stop', () => {
    clearInterval(statusTimer)
    if (audio) audio.pause()
    setHandlers(false)
    if (ms) { try { ms.metadata = null; ms.playbackState = 'none' } catch (e) {} }
  })

  /* ---------- install button ---------- */
  let deferred = null
  window.addEventListener('beforeinstallprompt', e => {
    e.preventDefault()
    deferred = e
    if (document.getElementById('installBtn')) return
    const b = document.createElement('button')
    b.id = 'installBtn'; b.type = 'button'; b.className = 'btn'; b.textContent = 'Install app'
    b.addEventListener('click', async () => { b.hidden = true; deferred.prompt(); try { await deferred.userChoice } catch (e) {} deferred = null })
    document.querySelector('.masthead')?.appendChild(b)
  })
})()
