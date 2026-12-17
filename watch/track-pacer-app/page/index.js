/*
 * Track Pacer Run: standalone Zepp OS app (Amazfit Balance).
 *
 * Buttons (the watch's own):  top = Next   bottom = Pause / Resume
 *   Next: start the session -> (warm-up) -> 3-2-1-GO into rep 1 -> skip a rest (3-2-1-GO)
 *         -> after the last rep: cool-down -> finish.   Hold bottom = end the session.
 * The same actions are on screen as taps.
 *
 * If "Record" is on, it records GPS + heart rate once a second. Positions are left out
 * while you stand still (get-ready, rests, pauses), so rests add no distance. When you
 * finish, the run goes to the phone; open it from the Zepp app (Track Pacer Run settings)
 * and download a .tcx for strava.com/upload.
 *
 * The screen stays on during a session (Zepp closes an app ~10 s after the screen goes
 * off). Progress is saved every few seconds, so if the app is closed it carries on when
 * reopened.
 */
import { createWidget, widget, prop, align, text_style } from '@zos/ui'
import { Vibrator, Geolocation, HeartRate, VIBRATOR_SCENE_SHORT_STRONG, VIBRATOR_SCENE_DURATION, VIBRATOR_SCENE_STRONG_REMINDER } from '@zos/sensor'
import { onKey, offKey, KEY_UP, KEY_DOWN, KEY_SELECT, KEY_HOME, KEY_SHORTCUT, KEY_BACK, KEY_EVENT_CLICK, KEY_EVENT_LONG_PRESS } from '@zos/interaction'
import { setPageBrightTime, resetPageBrightTime, pauseDropWristScreenOff, resetDropWristScreenOff, pausePalmScreenOff, resetPalmScreenOff, setWakeUpRelaunch } from '@zos/display'
import { LocalStorage } from '@zos/storage'
import { writeFileSync, readFileSync, rmSync } from '@zos/fs'
import { px } from '@zos/utils'
import { BasePage } from '@zeppos/zml/base-page'
import { createRunner, decodeWorkout, totals, fmt, fmtPace, DEFAULT_SETTINGS } from '../shared/pacer-core'
import { packRun, unpackRun, cumulative } from '../shared/run-file'

const C = {
  bg: 0x0a1520, ring: 0x1a2c3a, pacer: 0x3be3c4, ink: 0xe7eef3, dim: 0x93a7b6,
  rest: 0xf5a524, red: 0xf97066, btn: 0x183044, btnPress: 0x24394b,
}
const DEFAULT_CODE = '12x400@2:00r1:00'
const GO_COUNT = 3
const RESUME_MAX_MS = 4 * 3600 * 1000 // reopen within 4 h = carry on the session
const CHUNK = 1800
const storage = new LocalStorage()
const safe = f => { try { return f() } catch (e) { return undefined } }

/* ---------- vibration ---------- */
const vib = new Vibrator()
const vtype = safe(() => vib.getType())
function buzz(kind) {
  try {
    if (vtype) {
      const S = { type: vtype.STRONG_SHORT }, P = ms => ({ type: vtype.PAUSE, duration: ms }), L = ms => ({ type: vtype.CONTINUOUS, duration: ms })
      const pat = {
        count: [S], mark: [L(450)], finish: [L(300), P(150), L(700)], go: [L(800)],
        ten: [{ type: vtype.GENTLE_SHORT }, P(150), { type: vtype.GENTLE_SHORT }],
        ready: [S, P(200), S, P(200), S], tick: [{ type: vtype.GENTLE_SHORT }],
      }[kind]
      if (pat) { vib.start(pat); return }
    }
  } catch (e) { /* older API below */ }
  const mode = { count: VIBRATOR_SCENE_SHORT_STRONG, mark: VIBRATOR_SCENE_DURATION, finish: VIBRATOR_SCENE_STRONG_REMINDER, go: VIBRATOR_SCENE_DURATION, ready: VIBRATOR_SCENE_STRONG_REMINDER, ten: VIBRATOR_SCENE_SHORT_STRONG, tick: VIBRATOR_SCENE_SHORT_STRONG }[kind]
  if (mode == null) return
  try { vib.stop(); vib.setMode(mode); vib.start() } catch (e) { try { vib.setMode({ mode }); vib.start() } catch (e2) {} }
}

/* ---------- sensors ---------- */
const geo = safe(() => new Geolocation())
const hrs = safe(() => new HeartRate())
const fix = { lat: null, lon: null, at: 0 }
let sensorsOn = false
const onGeo = () => safe(() => {
  if (geo.getStatus() === 'A') {
    const lat = geo.getLatitude({ format: 'DD' }), lon = geo.getLongitude({ format: 'DD' })
    if (typeof lat === 'number' && typeof lon === 'number') { fix.lat = lat; fix.lon = lon; fix.at = Date.now() }
  }
})
const onHr = () => {}
function sensorsStart() {
  if (sensorsOn) return
  sensorsOn = true
  safe(() => { geo.start(); geo.onChange(onGeo) })
  safe(() => hrs.onCurrentChange(onHr))
}
function sensorsStop() {
  if (!sensorsOn) return
  sensorsOn = false
  safe(() => { geo.offChange(onGeo); geo.stop() })
  safe(() => hrs.offCurrentChange(onHr))
}
const gpsReady = () => fix.at && Date.now() - fix.at < 5000
const heartRate = () => { const v = safe(() => hrs.getCurrent()); return typeof v === 'number' && v > 0 && v < 250 ? Math.round(v) : 0 }

/* ---------- screen on during a session ---------- */
function screenOn(on) {
  if (on) {
    safe(() => setPageBrightTime({ brightTime: 2147483000 }))
    safe(() => pauseDropWristScreenOff({ duration: 0 }))
    safe(() => pausePalmScreenOff({ duration: 0 }))
  } else {
    safe(() => resetPageBrightTime()); safe(() => resetDropWristScreenOff()); safe(() => resetPalmScreenOff())
  }
}

/* ---------- storage ---------- */
const readFile = path => safe(() => readFileSync({ path, options: { encoding: 'utf8' } }))
const writeFile = (path, data) => safe(() => writeFileSync({ path, data, options: { encoding: 'utf8' } }))
function loadConfig() {
  let code = DEFAULT_CODE, settings = { ...DEFAULT_SETTINGS }
  code = safe(() => storage.getItem('workoutCode', DEFAULT_CODE)) || DEFAULT_CODE
  safe(() => { settings = { ...settings, ...JSON.parse(storage.getItem('settings', '{}') || '{}') } })
  return { code, settings }
}
function describe(blocks) {
  const t = totals(blocks)
  const allSame = blocks.every(b => b.pace === blocks[0].pace)
  const shape = blocks.length === 1 ? `${blocks[0].reps} × ${blocks[0].dist} m` : blocks.map(b => (b.reps > 1 ? `${b.reps}×` : '') + b.dist).join(' · ')
  const pace = allSame ? `@ ${fmtPace(blocks[0].pace * 0.4)} per 400 m` : 'mixed paces'
  return { shape, pace, total: `${(t.dist / 1000).toFixed(1)} km · about ${fmt(t.total)}` }
}
// top button = Next, bottom button = Pause / Resume (hold = end)
const keySide = key => (key === KEY_UP || key === KEY_SELECT || key === KEY_HOME ? 'next' : key === KEY_DOWN || key === KEY_SHORTCUT || key === KEY_BACK ? 'pause' : null)

Page(
  BasePage({
    state: {
      w: {}, timer: null, blocks: null, settings: null, code: DEFAULT_CODE, error: '',
      phase: 'idle', // idle | warmup | intervals | cdPrompt | cooldown | done
      t0: 0, phaseAt: 0, runner: null, held: false, heldAt: 0, heldTotal: 0,
      laps: [], lapKey: null, pts: [], lastSec: -1, lastSave: 0, lastPtsSave: 0,
      flash: null, note: null, send: null, summary: null,
    },

    onInit() {
      this.applyConfig(loadConfig())
      this.request({ method: 'GET_WORKOUT' })
        .then(res => { if (res && res.code) this.saveConfig(res.code, res.settings) })
        .catch(() => {})
    },
    onCall(data) {
      if (data && data.method === 'WORKOUT') this.saveConfig(data.params.code, data.params.settings)
    },
    saveConfig(code, settings) {
      if (this.state.phase !== 'idle' && this.state.phase !== 'done') return
      try {
        decodeWorkout(code)
        storage.setItem('workoutCode', code)
        if (settings) storage.setItem('settings', JSON.stringify(settings))
        this.applyConfig(loadConfig())
        this.render()
      } catch (e) {}
    },
    applyConfig({ code, settings }) {
      const st = this.state
      try { st.blocks = decodeWorkout(code); st.code = code; st.error = '' } catch (e) { st.blocks = decodeWorkout(DEFAULT_CODE); st.code = DEFAULT_CODE; st.error = 'Code error, using 12x400' }
      st.settings = settings
    },
    opt(k) { return this.state.settings[k] !== false }, // warmup, cooldown, record: on unless turned off

    build() {
      const W = this.state.w
      createWidget(widget.FILL_RECT, { x: 0, y: 0, w: px(480), h: px(480), color: C.bg })
      W.ringBg = createWidget(widget.ARC, { x: px(6), y: px(6), w: px(468), h: px(468), radius: px(234), start_angle: -90, end_angle: 270, line_width: px(10), color: C.ring })
      W.ring = createWidget(widget.ARC, { x: px(6), y: px(6), w: px(468), h: px(468), radius: px(234), start_angle: -90, end_angle: -90, line_width: px(10), color: C.pacer })
      const T = (y, h, size, color) => createWidget(widget.TEXT, { x: px(40), y: px(y), w: px(400), h: px(h), text: '', text_size: px(size), color, align_h: align.CENTER_H, align_v: align.CENTER_V, text_style: text_style.ELLIPSIS })
      W.top = T(62, 40, 30, C.dim)
      W.phase = T(100, 36, 28, C.pacer)
      W.big = T(140, 140, 112, C.ink)
      W.line1 = T(282, 40, 32, C.ink)
      W.line2 = T(322, 36, 26, C.dim)
      const B = (x, w, text, color, normal, press, click, longpress) => createWidget(widget.BUTTON, {
        x: px(x), y: px(366), w: px(w), h: px(70), radius: px(35), text, text_size: px(30), color,
        normal_color: normal, press_color: press, click_func: click, ...(longpress ? { longpress_func: longpress } : {}),
      })
      W.btnL = B(88, 148, 'Pause', C.ink, C.btn, C.btnPress, () => this.togglePause(), () => this.finish())
      W.btnR = B(244, 148, 'Next', C.ink, C.btn, C.btnPress, () => this.next())
      W.start = B(110, 260, 'START', C.bg, C.pacer, 0x2bb39a, () => this.next())

      onKey({ callback: (key, ev) => this.onKey(key, ev) })
      safe(() => setWakeUpRelaunch({ relaunch: true }))
      if (!this.restoreSession()) {
        if (this.opt('record')) sensorsStart()
        if (safe(() => storage.getItem('pendingSend', '')) === '1') this.sendRun()
      }
      clearInterval(this.state.timer)
      this.state.timer = setInterval(() => this.loop(), 100)
      this.render()
    },

    /* ---------- buttons ---------- */
    onKey(key, ev) {
      const side = keySide(key), st = this.state
      if (!side) { st.note = { text: `Key ${key}: not used`, until: Date.now() + 2000 }; return false }
      const active = st.phase !== 'idle' && st.phase !== 'done'
      if (ev === KEY_EVENT_LONG_PRESS) {
        if (side === 'pause' && active) { this.finish(); return true }
        return active
      }
      if (ev !== KEY_EVENT_CLICK) return active
      if (side === 'next') { this.next(); return true }
      if (active) { this.togglePause(); return true }
      return false // idle / done: bottom button keeps its normal job
    },

    next() {
      const st = this.state, now = Date.now(), R = st.runner
      if (st.phase === 'idle') return this.begin()
      if (st.phase === 'done') return this.sendRun()
      if (st.held) this.togglePause()
      if (st.phase === 'warmup') return this.startIntervals(now, GO_COUNT)
      if (st.phase === 'cdPrompt') return this.startCooldown()
      if (st.phase === 'cooldown') return this.finish()
      if (st.phase === 'intervals' && R && !R.done) {
        const s = R.current()
        if (s.type === 'rep') { buzz('tick'); return }
        if (R.paused) R.resume(now)
        R.goNow(now, GO_COUNT)
        this.handle(R.tick(now))
        this.render()
      }
    },
    togglePause() {
      const st = this.state, now = Date.now(), R = st.runner
      if (st.phase === 'intervals' && R && !R.done) {
        if (R.paused) R.resume(now); else R.pause(now)
      } else if (st.phase === 'warmup' || st.phase === 'cooldown') {
        if (st.held) { st.heldTotal += now - st.heldAt; st.held = false } else { st.held = true; st.heldAt = now }
      } else return
      buzz('tick')
      this.saveSession(true)
      this.render()
    },

    /* ---------- session ---------- */
    begin() {
      const st = this.state, now = Date.now()
      st.t0 = now; st.laps = []; st.lapKey = null; st.pts = []; st.lastSec = -1; st.summary = null; st.send = null
      st.held = false; st.heldTotal = 0
      if (this.opt('record')) sensorsStart()
      screenOn(true)
      if (this.opt('warmup')) { this.setPhase('warmup'); buzz('go') } else this.startIntervals(now)
      this.saveSession(true)
      this.render()
    },
    setPhase(p) { const st = this.state; st.phase = p; st.phaseAt = Date.now(); st.held = false; st.heldTotal = 0 },
    startIntervals(at, goIn) {
      const st = this.state, now = Date.now()
      st.runner = createRunner(st.blocks, st.settings)
      this.setPhase('intervals')
      st.runner.start(at != null ? at : now)
      if (goIn) st.runner.goNow(now, goIn)
      this.handle(st.runner.tick(now))
      this.saveSession(true)
      this.render()
    },
    startCooldown() { this.setPhase('cooldown'); buzz('go'); this.saveSession(true); this.render() },

    finish() {
      const st = this.state
      if (st.phase === 'idle' || st.phase === 'done') return
      const now = Date.now()
      this.track(now, true)
      this.closeLap((now - st.t0) / 1000)
      const R = st.runner
      st.summary = { reps: R ? R.segs.filter((s, i) => s.type === 'rep' && (i < R.i || R.done)).length : 0, of: totals(st.blocks).reps }
      st.runner = null
      this.setPhase('done')
      screenOn(false)
      sensorsStop()
      safe(() => storage.removeItem('session'))
      safe(() => rmSync({ path: 'session-pts.txt' }))
      if (this.opt('record') && st.pts.length) {
        const run = { v: 1, start: st.t0, code: st.code, lane: st.settings.lane || 1, laps: st.laps, pts: st.pts }
        const cum = cumulative(st.pts)
        st.summary.km = (cum[cum.length - 1] || 0) / 1000
        st.summary.time = (now - st.t0) / 1000
        writeFile('lastrun.txt', packRun(run))
        safe(() => storage.setItem('pendingSend', '1'))
        this.sendRun()
      }
      buzz('finish')
      this.render()
    },

    /* Send the last run to the phone in chunks. */
    sendRun() {
      const st = this.state
      const packed = readFile('lastrun.txt')
      if (!packed || (st.send && st.send.busy)) return
      const id = String(Date.now())
      const parts = []
      for (let i = 0; i < packed.length; i += CHUNK) parts.push(packed.slice(i, i + CHUNK))
      st.send = { busy: true, done: 0, of: parts.length, ok: false }
      this.render()
      const step = i => {
        if (i >= parts.length) {
          st.send = { busy: false, ok: true }
          safe(() => storage.setItem('pendingSend', ''))
          this.render()
          return
        }
        this.request({ method: 'RUN_CHUNK', params: { id, i, n: parts.length, data: parts[i] } })
          .then(res => {
            if (!res || res.ok !== true) throw new Error('phone')
            st.send.done = i + 1; this.render(); step(i + 1)
          })
          .catch(() => { st.send = { busy: false, ok: false }; this.render() })
      }
      step(0)
    },

    /* ---------- recording ---------- */
    lapInfo() {
      const st = this.state, R = st.runner
      if (st.phase === 'warmup') return { key: 'warmup', type: 'warmup' }
      if (st.phase === 'cooldown') return { key: 'cooldown', type: 'cooldown' }
      if (st.phase === 'cdPrompt') return { key: 'after', type: 'rest' }
      if (st.phase === 'intervals' && R) {
        const s = R.current()
        const prev = st.laps[st.laps.length - 1]
        if (s.type === 'lead' && prev && prev.type === 'warmup') return { key: 'warmup', type: 'warmup' } // the 3-2-1 belongs to the warm-up
        const lap = { key: `s${R.i}`, type: s.type }
        if (s.type === 'rep') Object.assign(lap, { n: s.n, of: s.of, dist: s.dist, pace: s.pace })
        return lap
      }
      return null
    },
    closeLap(t) {
      const st = this.state, cur = st.laps[st.laps.length - 1]
      if (cur && cur.t1 == null) cur.t1 = Math.round(t * 10) / 10
    },
    track(now, force) {
      const st = this.state
      if (st.phase === 'idle' || st.phase === 'done') return
      const t = (now - st.t0) / 1000
      const info = this.lapInfo()
      if (info && info.key !== st.lapKey) {
        this.closeLap(t)
        const prev = st.laps[st.laps.length - 1]
        if (prev && prev.t1 - prev.t0 < 1) st.laps.pop() // e.g. cool-down pressed as the last rep ends
        const { key, ...lap } = info
        st.laps.push({ ...lap, t0: Math.round(t * 10) / 10 })
        st.lapKey = key
      }
      if (!this.opt('record')) return
      const sec = Math.floor(t)
      if (sec <= st.lastSec && !force) return
      st.lastSec = sec
      const R = st.runner
      const moving = info && (info.type === 'rep' || info.type === 'warmup' || info.type === 'cooldown') && !st.held && !(R && R.paused)
      const pos = moving && gpsReady()
      st.pts.push([sec, pos ? fix.lat : null, pos ? fix.lon : null, heartRate()])
    },

    /* ---------- save / restore (the watch may close the app) ---------- */
    saveSession(force) {
      const st = this.state, now = Date.now()
      if (st.phase === 'idle' || st.phase === 'done') return
      if (!force && now - st.lastSave < 3000) return
      st.lastSave = now
      safe(() => storage.setItem('session', JSON.stringify({
        savedAt: now, phase: st.phase, phaseAt: st.phaseAt, t0: st.t0, laps: st.laps, lapKey: st.lapKey,
        held: st.held, heldAt: st.heldAt, heldTotal: st.heldTotal, lastSec: st.lastSec,
        runner: st.runner ? st.runner.save() : null,
      })))
      if (force || now - st.lastPtsSave > 20000) {
        st.lastPtsSave = now
        writeFile('session-pts.txt', packRun({ pts: st.pts }))
      }
    },
    restoreSession() {
      const st = this.state
      const s = safe(() => JSON.parse(storage.getItem('session', '') || 'null'))
      if (!s) return false
      if (Date.now() - s.savedAt > RESUME_MAX_MS) { safe(() => storage.removeItem('session')); return false }
      Object.assign(st, { phase: s.phase, phaseAt: s.phaseAt, t0: s.t0, laps: s.laps, lapKey: s.lapKey, held: s.held, heldAt: s.heldAt, heldTotal: s.heldTotal, lastSec: s.lastSec })
      const p = readFile('session-pts.txt')
      st.pts = (p && safe(() => unpackRun(p).pts)) || []
      if (s.runner) st.runner = createRunner(st.blocks, st.settings).load(s.runner)
      if (this.opt('record')) sensorsStart()
      screenOn(true)
      st.note = { text: 'Session resumed', until: Date.now() + 3000 }
      return true
    },

    /* ---------- loop ---------- */
    loop() {
      const st = this.state, now = Date.now(), R = st.runner
      if (st.phase === 'intervals' && R) {
        this.handle(R.tick(now))
        if (R.done) {
          if (this.opt('cooldown')) { this.setPhase('cdPrompt') } else { this.finish(); return }
        }
      }
      this.track(now)
      this.saveSession()
      this.render()
    },

    handle(events) {
      const st = this.state
      for (const ev of events) {
        if (ev.stale) continue
        if (ev.kind === 'count') { buzz('count'); st.flash = { text: String(ev.k), until: Date.now() + 850 } }
        else if (ev.kind === 'mark') { buzz('mark'); st.flash = { text: `${ev.d}`, until: Date.now() + 1000 } }
        else if (ev.kind === 'finish') { buzz('finish'); st.flash = { text: `${ev.d}`, until: Date.now() + 1500 } }
        else if (ev.kind === 'go') { buzz('go'); st.flash = { text: 'GO', until: Date.now() + 1000 } }
        else if (ev.kind === 'ten' || ev.kind === 'ready') buzz(ev.kind)
      }
    },

    /* ---------- screen ---------- */
    setText(wd, text, color) { const o = { text }; if (color != null) o.color = color; wd.setProperty(prop.MORE, o) },
    setVis(wd, on) { wd.setProperty(prop.VISIBLE, on) },
    setRing(p, color) { this.state.w.ring.setProperty(prop.MORE, { start_angle: -90, end_angle: -90 + Math.max(0, Math.min(1, p)) * 360, color }) },
    buttons(mode, a, b) { // mode 'one' (a = big button text) | 'two' (a = left, b = right; b null hides right)
      const W = this.state.w
      this.setVis(W.start, mode === 'one'); this.setVis(W.btnL, mode === 'two'); this.setVis(W.btnR, mode === 'two' && b != null)
      if (mode === 'one') W.start.setProperty(prop.TEXT, a)
      if (mode === 'two') { W.btnL.setProperty(prop.TEXT, a); if (b != null) W.btnR.setProperty(prop.TEXT, b) }
    },
    texts(top, phase, phaseColor, big, bigColor, l1, l2) {
      const W = this.state.w
      this.setText(W.top, top, C.dim); this.setText(W.phase, phase, phaseColor)
      this.setText(W.big, big, bigColor); this.setText(W.line1, l1, C.ink); this.setText(W.line2, l2, C.dim)
    },

    render() {
      const st = this.state, W = st.w, R = st.runner
      if (!W.top) return
      const now = Date.now(), d = describe(st.blocks)
      const note = st.note && now < st.note.until ? st.note.text : null
      const gps = this.opt('record') ? (gpsReady() ? 'GPS ✓' : 'Finding GPS…') : 'Not recording'

      if (st.phase === 'idle') {
        const shortShape = d.shape.length <= 14
        this.texts('TRACK PACER', st.error || `Top button to start · ${gps}`, st.error ? C.red : C.pacer,
          shortShape ? d.shape.replace(' m', '') : '', C.ink, shortShape ? d.pace : d.shape, shortShape ? d.total : `${d.pace} · ${d.total}`)
        this.setRing(0, C.pacer)
        this.buttons('one', 'START')
        return
      }
      if (st.phase === 'done') {
        const s = st.summary || {}
        const send = st.send
        const sendText = !this.opt('record') ? 'Not recorded' : !send ? '' : send.busy ? `Sending to phone ${send.done}/${send.of}…` : send.ok ? 'On your phone: Zepp › Track Pacer Run' : 'Phone not reached: top button to retry'
        this.texts('SESSION COMPLETE', sendText, send && !send.ok && !send.busy ? C.rest : C.pacer, 'DONE', C.pacer,
          `${s.reps || 0}/${s.of || 0} reps${s.km != null ? ` · ${s.km.toFixed(2)} km` : ''}`, s.time ? `Total ${fmt(s.time)}` : d.shape)
        this.setRing(1, C.pacer)
        this.buttons('one', send && !send.ok && !send.busy ? 'SEND AGAIN' : 'NEW SESSION')
        if (send && send.ok) W.start.setProperty(prop.MORE, { click_func: () => this.reset() })
        return
      }
      const since = Math.max(0, (now - st.phaseAt - st.heldTotal - (st.held ? now - st.heldAt : 0)) / 1000)
      if (st.phase === 'warmup' || st.phase === 'cooldown') {
        const wu = st.phase === 'warmup'
        this.texts(wu ? 'WARM-UP' : 'COOL-DOWN', st.held ? 'PAUSED' : note || (wu ? 'Top: 3-2-1-GO into rep 1' : 'Top button to finish'), st.held ? C.rest : C.pacer,
          fmt(since), C.ink, wu ? `Next ${d.shape}` : `${d.shape} done`, gps)
        this.setRing(wu ? 0 : 1, C.pacer)
        this.buttons('two', st.held ? 'Resume' : 'Pause', wu ? 'Go' : 'Finish')
        return
      }
      if (st.phase === 'cdPrompt') {
        this.texts('INTERVALS DONE', 'Top button: cool-down', C.rest, 'DONE', C.pacer, d.shape, 'Hold bottom button to finish now')
        this.setRing(1, C.pacer)
        this.buttons('two', 'Finish', 'Cool-down')
        W.btnL.setProperty(prop.MORE, { click_func: () => this.finish() })
        return
      }
      if (!R) return
      W.btnL.setProperty(prop.MORE, { click_func: () => this.togglePause() })
      const v = R.view(), rep = v.rep
      const flashing = st.flash && now < st.flash.until
      const top = rep ? `REP ${rep.n}/${rep.of} · ${rep.dist} m` : 'TRACK PACER'
      if (v.type === 'rep') {
        this.texts(top, R.paused ? 'PAUSED' : note || `RUN · ${fmtPace(rep.pace * 0.4)}/400`, R.paused ? C.rest : C.pacer,
          flashing ? st.flash.text : fmt(v.vt), flashing ? C.pacer : C.ink,
          v.nextMark ? `${v.nextMark.d} m at ${fmt(v.nextMark.t, v.nextMark.t % 1 ? 1 : 0)}` : 'Finish', `Ghost ${Math.floor(v.ghost)} m`)
        this.setRing(v.progress, C.pacer)
        this.buttons('two', R.paused ? 'Resume' : 'Pause', null)
      } else {
        const waiting = v.waiting
        const phase = R.paused ? 'PAUSED' : v.type === 'lead' ? 'GET READY' : waiting ? 'READY: top = GO' : note || 'REST · top = GO'
        const rem = Math.max(0, Math.ceil(v.remaining - 1e-9))
        this.texts(top, phase, R.paused || waiting ? C.rest : C.ink,
          flashing ? st.flash.text : waiting ? `+${fmt(-v.remaining)}` : fmt(rem), flashing ? C.pacer : C.ink,
          rep ? `Next ${rep.dist} m @ ${fmtPace(rep.pace * 0.4)}` : '', 'Hold bottom button to end')
        this.setRing(v.progress, C.rest)
        this.buttons('two', R.paused ? 'Resume' : 'Pause', 'Go')
      }
    },
    reset() {
      const st = this.state
      st.summary = null; st.send = null
      this.setPhase('idle')
      st.w.start.setProperty(prop.MORE, { click_func: () => this.next() })
      if (this.opt('record')) sensorsStart()
      this.render()
    },

    onDestroy() {
      clearInterval(this.state.timer)
      this.saveSession(true)
      safe(() => offKey())
      if (this.state.phase === 'idle' || this.state.phase === 'done') { sensorsStop(); screenOn(false) }
      safe(() => vib.stop())
    },
  }),
)
