/*
 * Track Pacer Run: standalone Zepp OS app (Amazfit Balance).
 *
 * Buttons (the watch's own):
 *   top    = Play / Pause   (idle: start the session; hold = end the session)
 *   bottom = Lap            (warm-up -> 3-2-1-GO into rep 1, skip a rest with 3-2-1-GO,
 *                            last rep done -> cool-down, cool-down -> finish)
 * Swipe up / down: Pacer  <->  Heart rate & pace  <->  Settings (lane, workout menu, switches).
 * The lane can be changed at any time; each change is logged with its time, so the run page
 * snaps each part of the run to the lane you were in.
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
import { onKey, offKey, onGesture, offGesture, onDigitalCrown, offDigitalCrown, KEY_UP, KEY_DOWN, KEY_SELECT, KEY_HOME, KEY_SHORTCUT, KEY_BACK, KEY_EVENT_CLICK, KEY_EVENT_LONG_PRESS, GESTURE_UP, GESTURE_DOWN, GESTURE_LEFT, GESTURE_RIGHT } from '@zos/interaction'
import { setPageBrightTime, resetPageBrightTime, pauseDropWristScreenOff, resetDropWristScreenOff, pausePalmScreenOff, resetPalmScreenOff, setWakeUpRelaunch } from '@zos/display'
import { LocalStorage } from '@zos/storage'
import { getSystemMode } from '@zos/settings'
import { writeFileSync, readFileSync, rmSync } from '@zos/fs'
import { px } from '@zos/utils'
import { BasePage } from '@zeppos/zml/base-page'
import { createRunner, decodeWorkout, encodeWorkout, totals, fmt, fmtPace, DEFAULT_SETTINGS } from '../shared/pacer-core'
import { packRun, unpackRun, cumulative, haversine } from '../shared/run-file'
import { PRESETS, presetBlocks, presetTitle } from '../shared/presets'

const C = {
  bg: 0x0a1520, ring: 0x1a2c3a, pacer: 0x3be3c4, ink: 0xe7eef3, dim: 0x93a7b6,
  rest: 0xf5a524, red: 0xf97066, btn: 0x183044, btnPress: 0x24394b, heart: 0xf97066,
}
const DEFAULT_CODE = '12x400@2:00r1:00'
const MAX_PIPS = 40
const GO_COUNT = 3
const RESUME_MAX_MS = 4 * 3600 * 1000 // reopen within 4 h = carry on the session
const CHUNK = 1800
const VIEWS = ['main', 'stats', 'settings'] // swipe order
const storage = new LocalStorage()
const safe = f => { try { return f() } catch (e) { return undefined } }
const clampLane = n => Math.max(1, Math.min(8, Math.round(n) || 1))

/* ---------- vibration ---------- */
const vib = new Vibrator()
const vtype = safe(() => vib.getType())
let lastFinishBuzz = -1e9, lastCueBuzz = -1e9
function buzz(kind) {
  const now = Date.now()
  if (kind === 'finish') { if (now - lastFinishBuzz < 2500) return; lastFinishBuzz = now } // last rep + session end: one buzz
  // crown clicks are light and must never cut short a pacing cue
  if (kind === 'notch' || kind === 'page') { if (now - lastCueBuzz < 600) return } else lastCueBuzz = now
  try {
    if (vtype) {
      const S = { type: vtype.STRONG_SHORT }, P = ms => ({ type: vtype.PAUSE, duration: ms }), L = ms => ({ type: vtype.CONTINUOUS, duration: ms })
      const pat = {
        count: [S], mark: [L(450)], finish: [L(300), P(150), L(700)], go: [L(800)],
        ten: [{ type: vtype.GENTLE_SHORT }, P(150), { type: vtype.GENTLE_SHORT }],
        ready: [S, P(200), S, P(200), S], tick: [{ type: vtype.GENTLE_SHORT }],
        notch: [{ type: vtype.STANDARD_CROWN != null ? vtype.STANDARD_CROWN : vtype.GENTLE_SHORT }],
        page: [{ type: vtype.STRONG_CROWN != null ? vtype.STRONG_CROWN : vtype.GENTLE_SHORT }],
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
const fixes = [] // recent fixes for the live pace: { at, lat, lon }
let sensorsOn = false
const onGeo = () => safe(() => {
  if (geo.getStatus() === 'A') {
    const lat = geo.getLatitude({ format: 'DD' }), lon = geo.getLongitude({ format: 'DD' })
    if (typeof lat === 'number' && typeof lon === 'number') {
      const now = Date.now()
      fix.lat = lat; fix.lon = lon; fix.at = now
      fixes.push({ at: now, lat, lon })
      while (fixes.length && now - fixes[0].at > 15000) fixes.shift()
    }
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
/* A secure lock, like the native workouts wait for: a fresh fix and at least 4 fixes in the last 6 s. */
const gpsLocked = () => gpsReady() && fixes.filter(f => Date.now() - f.at <= 6000).length >= 4
const heartRate = () => { const v = safe(() => hrs.getCurrent()); return typeof v === 'number' && v > 0 && v < 250 ? Math.round(v) : 0 }
/* Live pace from the last ~8 s of GPS, in seconds per km (null when standing or no GPS). */
function livePace() {
  const now = Date.now()
  const recent = fixes.filter(f => now - f.at <= 8500)
  if (recent.length < 3 || now - recent[recent.length - 1].at > 3000) return null
  let d = 0
  for (let i = 1; i < recent.length; i++) d += haversine([recent[i - 1].lat, recent[i - 1].lon], [recent[i].lat, recent[i].lon])
  const t = (recent[recent.length - 1].at - recent[0].at) / 1000
  if (t < 2 || d / t < 1) return null // slower than 1 m/s: standing / walking
  return t / d * 1000
}

/* ---------- screen on during a session ---------- */
/* Apps can't turn on Do Not Disturb, only read it: remind the runner on the start screen. */
let dndAt = -1e9, dndOn = true
function dndOff() {
  const now = Date.now()
  if (now - dndAt > 5000) { dndAt = now; const m = safe(() => getSystemMode()); dndOn = !m || m.DND == null || !!m.DND }
  return !dndOn
}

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
const readJSON = (k, d) => { const v = safe(() => JSON.parse(storage.getItem(k, '') || 'null')); return v == null ? d : v }
function loadConfig() {
  const code = safe(() => storage.getItem('workoutCode', DEFAULT_CODE)) || DEFAULT_CODE
  const settings = { ...DEFAULT_SETTINGS, lane: 1, ...readJSON('settings', {}) }
  return { code, settings }
}
function describe(blocks) {
  const t = totals(blocks)
  const allSame = blocks.every(b => b.pace === blocks[0].pace)
  const shape = blocks.length === 1 ? `${blocks[0].reps} × ${blocks[0].dist} m` : blocks.map(b => (b.reps > 1 ? `${b.reps}×` : '') + b.dist).join(' · ')
  const pace = allSame ? `@ ${fmtPace(blocks[0].pace * 0.4)}/400 · ${fmtPace(blocks[0].pace)}/km` : 'mixed paces'
  return { shape, pace, total: `${(t.dist / 1000).toFixed(1)} km · about ${fmt(t.total)}` }
}
// top button = Play / Pause, bottom button = Lap
/* Amazfit Balance: the top button is the crown. Pressing it sends SELECT/HOME; turning it
   sends UP/DOWN key events (one per notch), so UP/DOWN change the page, never pause. */
const keySide = key => (key === KEY_SELECT || key === KEY_HOME ? 'play' : key === KEY_SHORTCUT || key === KEY_BACK ? 'lap' : key === KEY_UP ? 'prev' : key === KEY_DOWN ? 'next' : null)
const KEY_NAMES = { [KEY_UP]: 'UP', [KEY_DOWN]: 'DOWN', [KEY_SELECT]: 'SELECT', [KEY_HOME]: 'HOME', [KEY_SHORTCUT]: 'SHORTCUT', [KEY_BACK]: 'BACK' }
const EV_NAMES = { [KEY_EVENT_CLICK]: 'click', [KEY_EVENT_LONG_PRESS]: 'hold' }

Page(
  BasePage({
    state: {
      w: {}, g: { main: [], stats: [], settings: [], picker: [] }, timer: null, precise: null,
      blocks: null, settings: null, code: DEFAULT_CODE, error: '', view: 'main',
      phase: 'idle', // idle | warmup | intervals | cdPrompt | cooldown | done
      t0: 0, phaseAt: 0, runner: null, held: false, heldAt: 0, heldTotal: 0,
      laps: [], lapKey: null, lanes: [], pts: [], lastSec: -1, lastSave: 0, lastPtsSave: 0,
      lapDist: 0, lapPrev: null, lapT0: 0,
      flash: null, note: null, send: null, summary: null,
      pick: { i: 0, lapSec: 120, reps: 12 },
    },

    onInit() {
      this.applyConfig(loadConfig())
      const pick = readJSON('pick', null)
      if (pick && PRESETS[pick.i]) this.state.pick = pick
      this.request({ method: 'GET_WORKOUT' })
        .then(res => { if (res && res.code) this.fromPhone(res.code, res.settings) })
        .catch(() => {})
    },
    onCall(data) {
      if (data && data.method === 'WORKOUT') this.fromPhone(data.params.code, data.params.settings)
    },
    /* The phone only overrides what was changed on the phone since it last synced, so a
       lane or workout chosen on the watch is kept until you change it on the phone. */
    fromPhone(code, settings) {
      const seen = readJSON('phoneSeen', null)
      const st = this.state
      const active = this.active()
      let changed = false
      if (!active && code && (!seen || seen.code !== code)) {
        try { decodeWorkout(code); storage.setItem('workoutCode', code); changed = true } catch (e) {}
      }
      if (settings) {
        const cur = { ...readJSON('settings', {}) }
        for (const k of Object.keys(settings)) {
          if (!seen || JSON.stringify((seen.settings || {})[k]) !== JSON.stringify(settings[k])) {
            if (k === 'lane' && active) continue // mid-session the watch's lane wins
            cur[k] = settings[k]; changed = true
          }
        }
        storage.setItem('settings', JSON.stringify(cur))
      }
      storage.setItem('phoneSeen', JSON.stringify({ code, settings: settings || {} }))
      if (changed) {
        const cfg = loadConfig()
        if (active) st.settings = { ...cfg.settings, lane: this.lane() }
        else this.applyConfig(cfg)
        this.render()
      }
    },
    applyConfig({ code, settings }) {
      const st = this.state
      try { st.blocks = decodeWorkout(code); st.code = code; st.error = '' } catch (e) { st.blocks = decodeWorkout(DEFAULT_CODE); st.code = DEFAULT_CODE; st.error = 'Code error, using 12x400' }
      st.settings = settings
    },
    opt(k) { return this.state.settings[k] !== false }, // warmup, cooldown, record: on unless turned off
    lane() { return clampLane(this.state.settings.lane || 1) },
    active() { const p = this.state.phase; return p !== 'idle' && p !== 'done' },
    setSetting(k, v) {
      const st = this.state
      st.settings = { ...st.settings, [k]: v }
      safe(() => storage.setItem('settings', JSON.stringify({ ...readJSON('settings', {}), [k]: v })))
    },

    /* ---------- widgets ---------- */
    build() {
      const st = this.state, W = st.w, G = st.g
      createWidget(widget.FILL_RECT, { x: 0, y: 0, w: px(480), h: px(480), color: C.bg })
      const T = (grp, y, h, size, color, x = 40, w = 400) => {
        const t = createWidget(widget.TEXT, { x: px(x), y: px(y), w: px(w), h: px(h), text: '', text_size: px(size), color, align_h: align.CENTER_H, align_v: align.CENTER_V, text_style: text_style.ELLIPSIS })
        G[grp].push(t); return t
      }
      const B = (grp, x, y, w, h, text, click, opts = {}) => {
        const b = createWidget(widget.BUTTON, {
          x: px(x), y: px(y), w: px(w), h: px(h), radius: px(Math.min(h, w) / 2), text, text_size: px(opts.size || 30),
          color: opts.color || C.ink, normal_color: opts.normal || C.btn, press_color: opts.press || C.btnPress, click_func: click,
          ...(opts.long ? { longpress_func: opts.long } : {}),
        })
        G[grp].push(b); return b
      }

      // main (pacer)
      W.ringBg = createWidget(widget.ARC, { x: px(6), y: px(6), w: px(468), h: px(468), radius: px(234), start_angle: -90, end_angle: 270, line_width: px(10), color: C.ring })
      W.ring = createWidget(widget.ARC, { x: px(6), y: px(6), w: px(468), h: px(468), radius: px(234), start_angle: -90, end_angle: -90, line_width: px(10), color: C.pacer })
      G.main.push(W.ringBg, W.ring)
      // pips on the ring at every 100 m mark of the rep (a pool, placed per rep)
      W.pips = []
      for (let i = 0; i < MAX_PIPS; i++) {
        const c = createWidget(widget.CIRCLE, { center_x: px(240), center_y: px(11), radius: px(5), color: C.dim })
        c._vis = true; this.setVis(c, false); W.pips.push(c)
      }
      W.top = T('main', 62, 40, 30, C.dim)
      W.phase = T('main', 100, 36, 28, C.pacer)
      W.big = T('main', 140, 140, 112, C.ink)
      W.line1 = T('main', 282, 40, 32, C.ink)
      W.line2 = T('main', 322, 36, 26, C.dim)
      W.btnL = B('main', 88, 366, 148, 70, 'Pause', () => this.leftButton(), { long: () => this.finish() })
      W.btnR = B('main', 244, 366, 148, 70, 'Lap', () => this.lap())
      W.start = B('main', 110, 366, 260, 70, 'START', () => this.play(), { color: C.bg, normal: C.pacer, press: 0x2bb39a })
      W.tip = T('main', 440, 28, 18, C.dim, 132, 216)

      // stats (heart rate and pace)
      W.sTitle = T('stats', 52, 40, 28, C.dim)
      W.sHr = T('stats', 92, 110, 100, C.heart)
      W.sHrUnit = T('stats', 198, 30, 24, C.dim)
      W.sPace = T('stats', 234, 76, 66, C.ink)
      W.sPaceKm = T('stats', 308, 34, 28, C.dim)
      W.sLap = T('stats', 350, 36, 26, C.ink, 60, 360)
      W.sGps = T('stats', 392, 32, 22, C.dim, 100, 280)

      // settings
      W.cTitle = T('settings', 44, 40, 28, C.dim)
      B('settings', 80, 96, 90, 72, '−', () => this.changeLane(-1), { size: 44 })
      W.cLane = T('settings', 96, 72, 40, C.pacer, 170, 140)
      B('settings', 310, 96, 90, 72, '+', () => this.changeLane(1), { size: 44 })
      W.cWorkout = B('settings', 52, 182, 376, 66, '', () => this.openPicker(), { size: 26 })
      W.cWarm = B('settings', 60, 260, 176, 62, '', () => this.toggleOpt('warmup'), { size: 24 })
      W.cCool = B('settings', 244, 260, 176, 62, '', () => this.toggleOpt('cooldown'), { size: 24 })
      W.cRec = B('settings', 100, 334, 280, 62, '', () => this.toggleOpt('record'), { size: 24 })
      W.cHint = T('settings', 408, 30, 20, C.dim, 120, 240)

      // workout menu
      W.pTitle = T('picker', 40, 36, 26, C.dim)
      B('picker', 36, 84, 70, 100, '‹', () => this.pickMove(-1), { size: 48 })
      W.pName = T('picker', 84, 64, 46, C.ink, 106, 268)
      W.pTotal = T('picker', 146, 36, 22, C.dim, 106, 268)
      B('picker', 374, 84, 70, 100, '›', () => this.pickMove(1), { size: 48 })
      W.pDetail = T('picker', 188, 34, 22, C.pacer, 60, 360)
      // pace per 400 m: ±5 s on the outer buttons, ±1 s on the inner ones
      B('picker', 30, 222, 66, 58, '−5', () => this.pickPace(-5), { size: 26 })
      B('picker', 100, 222, 62, 58, '−1', () => this.pickPace(-1), { size: 26 })
      W.pPace = T('picker', 222, 34, 30, C.ink, 162, 156)
      W.pPaceKm = T('picker', 254, 26, 20, C.dim, 162, 156)
      B('picker', 318, 222, 62, 58, '+1', () => this.pickPace(1), { size: 26 })
      B('picker', 384, 222, 66, 58, '+5', () => this.pickPace(5), { size: 26 })
      W.pRepsM = B('picker', 64, 300, 90, 60, '−', () => this.pickReps(-1), { size: 40 })
      W.pReps = T('picker', 298, 64, 32, C.ink, 154, 172)
      W.pRepsP = B('picker', 326, 300, 90, 60, '+', () => this.pickReps(1), { size: 40 })
      B('picker', 96, 380, 150, 66, 'USE', () => this.pickUse(), { color: C.bg, normal: C.pacer, press: 0x2bb39a })
      B('picker', 254, 380, 130, 66, 'Back', () => this.show('settings'))

      // page dots (pacer / heart rate / settings)
      W.dots = VIEWS.map((v, i) => createWidget(widget.CIRCLE, { center_x: px(444), center_y: px(222 + i * 18), radius: px(5), color: C.ring }))

      onKey({ callback: (key, ev) => this.onKey(key, ev) })
      safe(() => onGesture({ callback: ev => this.onGesture(ev) }))
      safe(() => onDigitalCrown({ callback: (key, degree) => this.onCrown(degree) }))
      safe(() => setWakeUpRelaunch({ relaunch: true }))
      if (!this.restoreSession()) {
        if (this.opt('record')) sensorsStart()
        if (safe(() => storage.getItem('pendingSend', '')) === '1') this.sendRun()
      }
      screenOn(true) // the screen stays on for as long as the app is open
      clearInterval(st.timer)
      st.timer = setInterval(() => this.loop(), 100)
      this.show('main')
    },

    show(view) {
      const st = this.state
      st.view = view
      for (const [grp, list] of Object.entries(st.g)) for (const w of list) this.setVis(w, grp === view)
      st.w.dots.forEach((d, i) => d.setProperty(prop.MORE, { color: VIEWS[i] === view || (view === 'picker' && VIEWS[i] === 'settings') ? C.pacer : C.ring }))
      this.render()
    },

    /* ---------- buttons and gestures ---------- */
    onKey(key, ev) {
      const side = keySide(key), st = this.state, now = Date.now()
      st.lastKey = `${KEY_NAMES[key] || key} ${EV_NAMES[ev] || ev}`
      if (!side) { st.note = { text: `Key ${key}: not used`, until: now + 2000 }; this.render(); return false }
      if (side === 'prev' || side === 'next') {
        if (ev === KEY_EVENT_CLICK && !this.stepView(side === 'next' ? 1 : -1)) buzz('notch')
        return true
      }
      // a press reported while the crown is turning is part of the turn, not a tap
      if (now - (st.crownAt || -1e9) < 300) return true
      const active = this.active()
      if (ev === KEY_EVENT_LONG_PRESS) {
        if (side === 'play' && active) { this.finish(); return true }
        return active
      }
      if (ev !== KEY_EVENT_CLICK) return active
      if (side === 'play') { this.play(); return true }
      if (active) { this.lap(); return true }
      return false // idle / done: the bottom button keeps its normal job
    },
    /* Turning the crown steps through the pages like a swipe: one page per ~30° of turn,
       at most one every 0.35 s so a fast spin doesn't skip past the page you wanted. */
    onCrown(degree) {
      const st = this.state, now = Date.now()
      if (typeof degree !== 'number' || !degree) return
      if (now - (st.crownAt || 0) > 600) { st.crownAcc = 0; st.notchAcc = 0 } // a new turn
      st.crownAcc = (st.crownAcc || 0) + degree
      st.crownAt = now
      // a light click every ~10° of turn, so the crown feels like a dial
      st.notchAcc = (st.notchAcc || 0) + degree
      const notch = Math.abs(st.notchAcc) >= 10
      if (notch) st.notchAcc = 0
      if (Math.abs(st.crownAcc) < 30) { if (notch) buzz('notch'); return }
      const dir = st.crownAcc > 0 ? 1 : -1
      st.crownAcc = 0
      if (!this.stepView(dir) && notch) buzz('notch')
    },
    /* One page up or down (crown or keys). At most one page every 0.3 s, so a quick spin,
       or a watch that reports a turn both as a crown event and as a key, moves one page. */
    stepView(dir) {
      const st = this.state, now = Date.now()
      if (now - (st.stepAt || -1e9) < 300) return false
      st.stepAt = now
      const cur = st.view === 'picker' ? 'settings' : st.view
      const i = VIEWS.indexOf(cur), n = VIEWS.length
      this.show(VIEWS[(i + dir + n) % n])
      buzz('page')
      return true
    },
    onGesture(ev) {
      const st = this.state
      if (ev === GESTURE_UP || ev === GESTURE_DOWN) {
        const cur = st.view === 'picker' ? 'settings' : st.view
        const i = VIEWS.indexOf(cur), n = VIEWS.length
        this.show(VIEWS[(i + (ev === GESTURE_UP ? 1 : n - 1)) % n])
        return true
      }
      if (ev === GESTURE_RIGHT || ev === GESTURE_LEFT) {
        if (st.view !== 'main') { this.show('main'); return true }
        return this.active() // don't leave the app by accident mid-session
      }
      return false
    },

    /* Top button: start / pause / resume; on the done screen, send again or a new session. */
    play() {
      const st = this.state, now = Date.now()
      if (st.phase === 'idle') {
        // wait for a GPS lock first, like the native workouts; a second press starts anyway
        if (this.opt('record') && !gpsLocked() && !(st.noGpsAt && now - st.noGpsAt < 4000)) {
          st.noGpsAt = now
          buzz('tick')
          st.note = { text: 'No GPS yet · press again to go', until: now + 4000 }
          this.render()
          return
        }
        st.noGpsAt = 0
        return this.begin()
      }
      if (st.phase === 'done') {
        if (st.send && !st.send.ok && !st.send.busy) return this.sendRun()
        return this.reset()
      }
      if (st.phase === 'cdPrompt') { st.note = { text: 'Lap button: cool-down', until: Date.now() + 2000 }; this.render(); return }
      this.togglePause()
    },
    /* On-screen left button: Pause / Resume, or Finish after the last rep. */
    leftButton() { if (this.state.phase === 'cdPrompt') this.finish(); else this.togglePause() },

    /* Bottom button: the next part of the session. */
    lap() {
      const st = this.state, now = Date.now(), R = st.runner
      if (!this.active()) return
      if (st.held) this.togglePause()
      if (st.phase === 'warmup') return this.startIntervals(now, GO_COUNT)
      if (st.phase === 'cdPrompt') return this.startCooldown()
      if (st.phase === 'cooldown') return this.finish()
      if (st.phase === 'intervals' && R && !R.done) {
        const s = R.current()
        if (s.type === 'rep') {
          const t = R.view().vt
          const evs = R.endRep(now)
          buzz('mark')
          st.note = { text: `Rep ended at ${fmt(t)}`, until: now + 2500 }
          this.handle(evs)
          this.loop() // moves on to the rest, or the cool-down / end after the last rep
          this.saveSession(true)
          return
        }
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

    /* ---------- settings on the watch ---------- */
    changeLane(d) {
      const st = this.state, lane = clampLane(this.lane() + d)
      if (lane === this.lane()) return
      this.setSetting('lane', lane)
      if (this.active()) {
        const t = Math.round((Date.now() - st.t0) / 100) / 10
        // taps in quick succession (8 → 7 → … → 2) count as one change, at the last tap
        const last = st.lanes[st.lanes.length - 1]
        if (last && t - last[0] < 10) { last[1] = lane; if (st.lanes.length > 1) last[0] = t } else st.lanes.push([t, lane])
        const prev = st.lanes[st.lanes.length - 2]
        if (prev && prev[1] === st.lanes[st.lanes.length - 1][1]) st.lanes.pop()
        this.saveSession(true)
      }
      buzz('tick')
      this.render()
    },
    toggleOpt(k) {
      this.setSetting(k, !this.opt(k))
      if (k === 'record') { if (this.opt('record')) sensorsStart(); else if (!this.active()) sensorsStop() }
      this.render()
    },
    openPicker() {
      if (this.active()) { this.state.note = { text: 'End the session to change it', until: Date.now() + 2000 }; this.render(); return }
      this.show('picker')
    },
    pickPreset() { return PRESETS[this.state.pick.i] || PRESETS[0] },
    pickMove(d) {
      const p = this.state.pick, n = PRESETS.length
      p.i = (p.i + d + n) % n
      p.reps = PRESETS[p.i].reps || p.reps
      this.render()
    },
    pickPace(d) { const p = this.state.pick; p.lapSec = Math.max(40, Math.min(300, p.lapSec + d)); this.render() },
    pickReps(d) { const p = this.state.pick; if (!this.pickPreset().build) p.reps = Math.max(1, Math.min(40, p.reps + d)); this.render() },
    pickUse() {
      const st = this.state
      const code = encodeWorkout(presetBlocks(this.pickPreset(), st.pick.lapSec, st.pick.reps))
      safe(() => storage.setItem('workoutCode', code))
      safe(() => storage.setItem('pick', JSON.stringify(st.pick)))
      this.applyConfig(loadConfig())
      buzz('tick')
      this.show('main')
    },

    /* ---------- session ---------- */
    begin() {
      const st = this.state, now = Date.now()
      st.t0 = now; st.laps = []; st.lapKey = null; st.pts = []; st.lastSec = -1; st.summary = null; st.send = null
      st.lanes = [[0, this.lane()]]; st.lapDist = 0; st.lapPrev = null; st.lapT0 = 0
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
      if (!this.active()) return
      const now = Date.now()
      this.track(now, true)
      this.closeLap((now - st.t0) / 1000)
      const R = st.runner
      st.summary = { reps: R ? R.segs.filter((s, i) => s.type === 'rep' && (i < R.i || R.done)).length : 0, of: totals(st.blocks).reps }
      st.runner = null
      clearTimeout(st.precise)
      this.setPhase('done')
      sensorsStop()
      safe(() => storage.removeItem('session'))
      safe(() => rmSync({ path: 'session-pts.txt' }))
      if (st.pts.length) {
        const run = { v: 1, start: st.t0, code: st.code, lane: st.lanes.length ? st.lanes[0][1] : this.lane(), lanes: st.lanes, laps: st.laps, pts: st.pts }
        const cum = cumulative(st.pts)
        st.summary.km = (cum[cum.length - 1] || 0) / 1000
        st.summary.time = (now - st.t0) / 1000
        writeFile('lastrun.txt', packRun(run))
        safe(() => storage.setItem('pendingSend', '1'))
        this.sendRun()
      }
      buzz('finish')
      this.show('main')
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
      if (!this.active()) return
      const t = (now - st.t0) / 1000
      const info = this.lapInfo()
      if (info && info.key !== st.lapKey) {
        this.closeLap(t)
        const prev = st.laps[st.laps.length - 1]
        if (prev && prev.t1 - prev.t0 < 1) st.laps.pop() // e.g. cool-down pressed as the last rep ends
        const { key, ...lap } = info
        st.laps.push({ ...lap, t0: Math.round(t * 10) / 10 })
        st.lapKey = key
        st.lapDist = 0; st.lapPrev = null; st.lapT0 = t
      }
      if (!this.opt('record')) return
      const sec = Math.floor(t)
      if (sec <= st.lastSec && !force) return
      st.lastSec = sec
      const R = st.runner
      const moving = info && (info.type === 'rep' || info.type === 'warmup' || info.type === 'cooldown') && !st.held && !(R && R.paused)
      const pos = moving && gpsReady()
      st.pts.push([sec, pos ? fix.lat : null, pos ? fix.lon : null, heartRate()])
      if (pos) {
        if (st.lapPrev) st.lapDist += haversine(st.lapPrev, [fix.lat, fix.lon])
        st.lapPrev = [fix.lat, fix.lon]
      } else st.lapPrev = null
    },

    /* ---------- save / restore (the watch may close the app) ---------- */
    saveSession(force) {
      const st = this.state, now = Date.now()
      if (!this.active()) return
      if (!force && now - st.lastSave < 3000) return
      st.lastSave = now
      safe(() => storage.setItem('session', JSON.stringify({
        savedAt: now, phase: st.phase, phaseAt: st.phaseAt, t0: st.t0, laps: st.laps, lapKey: st.lapKey, lanes: st.lanes,
        held: st.held, heldAt: st.heldAt, heldTotal: st.heldTotal, lastSec: st.lastSec, lapDist: st.lapDist, lapT0: st.lapT0,
        runner: st.runner ? st.runner.save() : null,
      })))
      if (force || now - st.lastPtsSave > 20000) {
        st.lastPtsSave = now
        writeFile('session-pts.txt', packRun({ pts: st.pts }))
      }
    },
    restoreSession() {
      const st = this.state
      const s = readJSON('session', null)
      if (!s) return false
      if (Date.now() - s.savedAt > RESUME_MAX_MS) { safe(() => storage.removeItem('session')); return false }
      Object.assign(st, {
        phase: s.phase, phaseAt: s.phaseAt, t0: s.t0, laps: s.laps, lapKey: s.lapKey, lanes: s.lanes || [], held: s.held, heldAt: s.heldAt,
        heldTotal: s.heldTotal, lastSec: s.lastSec, lapDist: s.lapDist || 0, lapT0: s.lapT0 || 0, lapPrev: null,
      })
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
      this.scheduleCue()
    },
    /* The loop runs every 100 ms; when a cue is due sooner than that, wake up exactly on it. */
    scheduleCue() {
      const st = this.state, R = st.runner
      clearTimeout(st.precise); st.precise = null
      const dt = st.phase === 'intervals' && R ? R.nextEventIn() : null
      if (dt != null && dt < 0.11) st.precise = setTimeout(() => this.loop(), Math.max(0, Math.ceil(dt * 1000)))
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
    /* Widget updates only when something changed: redrawing every widget 10 times a second
       made taps feel slow on the watch. */
    setText(wd, text, color) {
      if (wd._text === text && (color == null || wd._color === color)) return
      const o = { text }; if (color != null) o.color = color
      wd._text = text; if (color != null) wd._color = color
      wd.setProperty(prop.MORE, o)
    },
    setLabel(wd, text) { if (wd._label !== text) { wd._label = text; wd.setProperty(prop.TEXT, text) } },
    setVis(wd, on) { on = !!on; if (wd._vis !== on) { wd._vis = on; wd.setProperty(prop.VISIBLE, on) } },
    setRing(p, color, start = -90) {
      const ring = this.state.w.ring, end = Math.round(start + Math.max(0, Math.min(1, p)) * 360)
      if (ring._end === end && ring._color === color && ring._start === start) return
      ring._end = end; ring._color = color; ring._start = start
      ring.setProperty(prop.MORE, { start_angle: start, end_angle: end, color })
    },
    buttons(mode, a, b) { // mode 'one' (a = big button text) | 'two' (a = left, b = right; b null hides right)
      const W = this.state.w
      this.setVis(W.start, mode === 'one'); this.setVis(W.btnL, mode === 'two'); this.setVis(W.btnR, mode === 'two' && b != null)
      if (mode === 'one') this.setLabel(W.start, a)
      if (mode === 'two') { this.setLabel(W.btnL, a); if (b != null) this.setLabel(W.btnR, b) }
    },
    texts(top, phase, phaseColor, big, bigColor, l1, l2) {
      const W = this.state.w
      this.setText(W.top, top, C.dim); this.setText(W.phase, phase, phaseColor)
      this.setText(W.big, big, bigColor); this.setText(W.line1, l1, C.ink); this.setText(W.line2, l2, C.dim)
    },

    render() {
      const st = this.state
      if (!st.w.top) return
      this.renderPips()
      if (st.view === 'stats') return this.renderStats()
      if (st.view === 'settings') return this.renderSettings()
      if (st.view === 'picker') return this.renderPicker()
      this.renderMain()
    },

    renderStats() {
      const st = this.state, W = st.w, now = Date.now()
      const hr = heartRate(), pace = livePace()
      this.setText(W.sTitle, 'HEART RATE · PACE')
      this.setText(W.sHr, hr ? String(hr) : '--')
      this.setText(W.sHrUnit, 'bpm')
      this.setText(W.sPace, pace ? `${fmt(pace * 0.4)} /400` : '--:-- /400')
      this.setText(W.sPaceKm, pace ? `${fmt(pace)} /km now` : 'pace shows when moving')
      if (this.active()) {
        const lapT = (now - st.t0) / 1000 - st.lapT0
        const avg = st.lapDist > 30 ? ` · ${fmt(lapT / st.lapDist * 400)}/400` : ''
        this.setText(W.sLap, `Lap ${fmt(lapT)} · ${Math.round(st.lapDist)} m${avg}`)
      } else this.setText(W.sLap, st.phase === 'done' ? 'Session complete' : 'Not started')
      this.setText(W.sGps, `${this.opt('record') ? (gpsReady() ? 'GPS ✓' : 'Finding GPS…') : 'Not recording'} · Lane ${this.lane()}`)
    },

    renderSettings() {
      const st = this.state, W = st.w, now = Date.now()
      const note = st.note && now < st.note.until ? st.note.text : null
      this.setText(W.cTitle, note || 'SETTINGS', note ? C.rest : C.dim)
      this.setText(W.cLane, `Lane ${this.lane()}`)
      const d = describe(st.blocks)
      this.setLabel(W.cWorkout, this.active() ? `${d.shape} (in progress)` : `${d.shape} ›`)
      this.setLabel(W.cWarm, `Warm-up ${this.opt('warmup') ? 'On' : 'Off'}`)
      this.setLabel(W.cCool, `Cool-down ${this.opt('cooldown') ? 'On' : 'Off'}`)
      this.setLabel(W.cRec, `Record GPS + HR: ${this.opt('record') ? 'On' : 'Off'}`)
      this.setText(W.cHint, st.lastKey ? `Last key: ${st.lastKey}` : 'Swipe or turn the crown')
    },

    renderPicker() {
      const st = this.state, W = st.w, p = this.pickPreset(), k = st.pick
      const blocks = presetBlocks(p, k.lapSec, k.reps), t = totals(blocks)
      this.setText(W.pTitle, `WORKOUT ${st.pick.i + 1}/${PRESETS.length}`)
      this.setText(W.pName, presetTitle(p, k.reps))
      this.setText(W.pDetail, p.detail || p.name)
      this.setText(W.pTotal, `${(t.dist / 1000).toFixed(1)} km · ~${fmt(t.total)}`)
      this.setText(W.pPace, `${fmt(k.lapSec)} /400`)
      this.setText(W.pPaceKm, `${fmt(k.lapSec / 0.4)} /km`)
      const single = !p.build
      for (const w of [W.pRepsM, W.pReps, W.pRepsP]) this.setVis(w, single)
      if (single) this.setText(W.pReps, `${k.reps} reps`)
    },

    renderMain() {
      const st = this.state, R = st.runner
      const now = Date.now(), d = describe(st.blocks)
      const note = st.note && now < st.note.until ? st.note.text : null
      const gps = this.opt('record') ? (gpsReady() ? 'GPS ✓' : 'Finding GPS…') : 'Not recording'
      const L = `Lane ${this.lane()}`

      this.setText(st.w.tip, st.phase === 'idle' && dndOff() ? 'Tip: turn on Do Not Disturb' : '')
      if (st.phase === 'idle') {
        const shortShape = d.shape.length <= 14
        const rec = this.opt('record'), locked = !rec || gpsLocked()
        if (rec && locked && !st.gpsLockBuzzed) { st.gpsLockBuzzed = true; buzz('count') } // one buzz when GPS locks
        if (rec && !gpsReady()) st.gpsLockBuzzed = false
        const status = !rec ? 'Top button to start' : locked ? 'GPS ready ✓ · top to start' : 'Finding GPS…'
        this.texts('TRACK PACER', st.error || note || status, st.error ? C.red : note ? C.pacer : locked ? C.pacer : C.rest,
          shortShape ? d.shape.replace(' m', '') : '', C.ink, shortShape ? d.pace : d.shape, shortShape ? `${d.total} · ${L}` : `${d.pace} · ${L}`)
        if (locked) this.setRing(rec ? 1 : 0, C.pacer)
        else this.setRing(0.2, C.rest, Math.round((now / 5) % 360) - 90) // spinning while it searches
        this.buttons('one', locked ? 'START' : 'GPS…')
        return
      }
      if (st.phase === 'done') {
        const s = st.summary || {}
        const send = st.send
        const sendText = !send ? (s.km == null ? 'Not recorded' : '') : send.busy ? `Sending to phone ${send.done}/${send.of}…` : send.ok ? 'On your phone: Zepp › Track Pacer Run' : 'Phone not reached: top button to retry'
        this.texts('SESSION COMPLETE', sendText, send && !send.ok && !send.busy ? C.rest : C.pacer, 'DONE', C.pacer,
          `${s.reps || 0}/${s.of || 0} reps${s.km != null ? ` · ${s.km.toFixed(2)} km` : ''}`, s.time ? `Total ${fmt(s.time)}` : d.shape)
        this.setRing(1, C.pacer)
        this.buttons('one', send && !send.ok && !send.busy ? 'SEND AGAIN' : 'NEW SESSION')
        return
      }
      const since = Math.max(0, (now - st.phaseAt - st.heldTotal - (st.held ? now - st.heldAt : 0)) / 1000)
      if (st.phase === 'warmup' || st.phase === 'cooldown') {
        const wu = st.phase === 'warmup'
        this.texts(wu ? 'WARM-UP' : 'COOL-DOWN', st.held ? 'PAUSED' : note || (wu ? 'Lap: 3-2-1-GO into rep 1' : 'Lap button to finish'), st.held ? C.rest : C.pacer,
          fmt(since), C.ink, wu ? `Next ${d.shape}` : `${d.shape} done`, `${gps} · ${L}`)
        this.setRing(wu ? 0 : 1, C.pacer)
        this.buttons('two', st.held ? 'Resume' : 'Pause', wu ? 'Go' : 'Finish')
        return
      }
      if (st.phase === 'cdPrompt') {
        this.texts('INTERVALS DONE', note || 'Lap button: cool-down', C.rest, 'DONE', C.pacer, d.shape, 'Hold top button to finish now')
        this.setRing(1, C.pacer)
        this.buttons('two', 'Finish', 'Cool-down')
        return
      }
      if (!R) return
      const v = R.view(), rep = v.rep
      const flashing = st.flash && now < st.flash.until
      const top = rep ? `REP ${rep.n}/${rep.of} · ${rep.dist} m` : 'TRACK PACER'
      if (v.type === 'rep') {
        this.texts(top, R.paused ? 'PAUSED' : note || `RUN · ${fmtPace(rep.pace * 0.4)}/400`, R.paused ? C.rest : C.pacer,
          flashing ? st.flash.text : fmt(v.vt), flashing ? C.pacer : C.ink,
          v.nextMark ? `${v.nextMark.d} m at ${fmt(v.nextMark.t, v.nextMark.t % 1 ? 1 : 0)}` : 'Finish', `Ghost ${Math.floor(v.ghost)} m · ${L}`)
        this.setRing(v.progress, C.pacer)
        this.buttons('two', R.paused ? 'Resume' : 'Pause', null)
      } else {
        const waiting = v.waiting
        const phase = R.paused ? 'PAUSED' : v.type === 'lead' ? 'GET READY' : waiting ? 'READY: lap = GO' : note || 'REST · lap = GO'
        const rem = Math.max(0, Math.ceil(v.remaining - 1e-9))
        this.texts(top, phase, R.paused || waiting ? C.rest : C.ink,
          flashing ? st.flash.text : waiting ? `+${fmt(-v.remaining)}` : fmt(rem), flashing ? C.pacer : C.ink,
          rep ? `Next ${rep.dist} m @ ${fmtPace(rep.pace * 0.4)}` : '', `${L} · hold top to end`)
        this.setRing(v.progress, C.rest)
        this.buttons('two', R.paused ? 'Resume' : 'Pause', 'Go')
      }
    },
    /* The 100 m marks of the current rep as pips on the ring: passed ones are cut into the
       green, the next one is big and white (amber in its last 5 s), the rest are small. */
    renderPips() {
      const st = this.state, R = st.runner, W = st.w
      const v = st.view === 'main' && st.phase === 'intervals' && R && !R.done ? R.view() : null
      const s = v && v.type === 'rep' ? v.seg : null
      const marks = s ? s.marks.filter(m => m.d < s.dist - 1e-6) : []
      const show = marks.length <= MAX_PIPS
      const next = v && v.nextMark
      W.pips.forEach((c, i) => {
        const m = show ? marks[i] : null
        this.setVis(c, !!m)
        if (!m) return
        const a = (m.d / s.dist) * 2 * Math.PI, cx = Math.round(240 + 229 * Math.sin(a)), cy = Math.round(240 - 229 * Math.cos(a))
        const passed = m.t <= v.vt + 1e-6, isNext = next && m === next
        const soon = isNext && next.t - v.vt <= 5
        const r = isNext ? 9 : passed ? 3 : 5, color = soon ? C.rest : isNext ? C.ink : passed ? C.bg : C.dim
        if (c._cx === cx && c._cy === cy && c._r === r && c._c === color) return
        c._cx = cx; c._cy = cy; c._r = r; c._c = color
        c.setProperty(prop.MORE, { center_x: px(cx), center_y: px(cy), radius: px(r), color })
      })
    },
    reset() {
      const st = this.state
      st.summary = null; st.send = null
      this.setPhase('idle')
      if (this.opt('record')) sensorsStart()
      this.show('main')
    },

    onDestroy() {
      const st = this.state
      clearInterval(st.timer)
      clearTimeout(st.precise)
      this.saveSession(true)
      safe(() => offKey())
      safe(() => offGesture())
      safe(() => offDigitalCrown())
      if (!this.active()) sensorsStop()
      screenOn(false)
      safe(() => vib.stop())
    },
  }),
)
