/*
 * Track Pacer Run: standalone Zepp OS app (Amazfit Balance).
 *
 * Buttons (the watch's own):
 *   top    = Play / Pause   (idle: start the session; hold = end the session)
 *   bottom = Lap            (warm-up -> 3-2-1-GO into rep 1, end a rep as you cross the line,
 *                            skip a rest with 3-2-1-GO, last rep done -> cool-down,
 *                            cool-down -> finish)
 * A rep runs past its target time until you press Lap, so your real time is recorded
 * (setting "Reps end": Lap; Auto ends the rep at the target time).
 * Swipe up / down: Pacer  <->  Heart rate & pace  <->  Settings (lane, workout menu, switches).
 * Cues, marks and times are always those of lane 1 (the runners you pace). Your own lane only
 * changes how far YOU run to stay level with them. Warm-up, reps and cool-down each have their
 * own lane and the app switches by itself; each change is logged with its time, so the run
 * page snaps each part of the run to the lane you were in.
 * Hold the bottom button within 10 s of a Lap press to undo it.
 *
 * If "Record" is on, it records GPS + heart rate once a second. Positions are left out
 * while you stand still (get-ready, rests, pauses), so rests add no distance. When you
 * finish, the run goes to the phone; open it from the Zepp app (Track Pacer Run settings)
 * and download a .tcx for strava.com/upload. Every run stays on the watch until the phone
 * confirms that it is stored.
 *
 * The screen stays on while the app is open, and may sleep after 10 minutes without a
 * touch outside a session (Zepp closes an app ~10 s after the screen goes off). Progress is saved as you go, so if the app is closed it carries on when
 * reopened.
 */
import { createWidget, widget, prop, align, text_style } from '@zos/ui'
import { Vibrator, Geolocation, HeartRate, Battery, VIBRATOR_SCENE_SHORT_STRONG, VIBRATOR_SCENE_DURATION, VIBRATOR_SCENE_STRONG_REMINDER } from '@zos/sensor'
import { onKey, offKey, onGesture, offGesture, onDigitalCrown, offDigitalCrown, KEY_UP, KEY_DOWN, KEY_SELECT, KEY_HOME, KEY_SHORTCUT, KEY_BACK, KEY_EVENT_CLICK, KEY_EVENT_LONG_PRESS, GESTURE_UP, GESTURE_DOWN, GESTURE_LEFT, GESTURE_RIGHT } from '@zos/interaction'
import { setPageBrightTime, resetPageBrightTime, pauseDropWristScreenOff, resetDropWristScreenOff, pausePalmScreenOff, resetPalmScreenOff, setWakeUpRelaunch, setBrightness, getBrightness, setAutoBrightness, getAutoBrightness } from '@zos/display'
import { LocalStorage } from '@zos/storage'
import { getSystemMode } from '@zos/settings'
import { writeFileSync, readFileSync, rmSync } from '@zos/fs'
import { px } from '@zos/utils'
import { BasePage } from '@zeppos/zml/base-page'
import { createRunner, decodeWorkout, shiftLap, encodeWorkout, totals, fmt, fmtPace, DEFAULT_SETTINGS } from '../shared/pacer-core'
import { packRun, unpackRun, cumulative, haversine, lapStats, levelDist, laneLap } from '../shared/run-file'
import { PRESETS, presetBlocks, presetTitle } from '../shared/presets'

const C = {
  bg: 0x000000, ring: 0x2b4254, pacer: 0x3bf5d2, ink: 0xffffff, dim: 0xc8d6e0, // strong contrast, for sunlight
  rest: 0xffb52e, red: 0xff8075, btn: 0x23445e, btnPress: 0x35607f, heart: 0xff8075,
}
const DEFAULT_CODE = '12x400@2:00r1:00'
const MAX_PIPS = 40
const GO_COUNT = 3
const LOW_BATTERY = 30 // %, with GPS and a bright screen: say so before the start
const BRIGHT = 85 // screen brightness while the app is open, %
const SAVE_MS = 20000 // how often progress is saved between presses
const CHUNK_PTS = 60 // recorded points per file
const ptsFile = n => `session-pts-${n}.txt`
const RESUME_MAX_MS = 4 * 3600 * 1000 // reopen within 4 h = carry on the session
const IDLE_MS = 10 * 60 * 1000 // no session and no touch for 10 min = let the screen and GPS go off
const CHUNK = 1800
const VIEWS = ['main', 'stats', 'settings'] // swipe order; 'sum' (the reps) replaces 'stats' when done
const UNDO_MS = 10000
const SUM_ROWS = 7
const LANES = ['laneWarm', 'lane', 'laneCool'] // settings keys; unset warm-up / cool-down = the reps' lane
const LANE_NAMES = { laneWarm: 'WARM-UP', lane: 'REPS', laneCool: 'COOL-DOWN' }
const laneKey = phase => (phase === 'warmup' ? 'laneWarm' : phase === 'cooldown' ? 'laneCool' : 'lane')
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
/* The watch may stop reporting changes (e.g. while you stand still in a rest) although it still
   has a position. Ask for it, so the first metres of the next rep aren't lost. */
let polledAt = 0
function pollGeo() {
  const now = Date.now()
  if (!sensorsOn || now - fix.at < 1500 || now - polledAt < 1000) return
  polledAt = now
  safe(() => {
    if (geo.getStatus() !== 'A') return
    const lat = geo.getLatitude({ format: 'DD' }), lon = geo.getLongitude({ format: 'DD' })
    if (typeof lat === 'number' && typeof lon === 'number') { fix.lat = lat; fix.lon = lon; fix.at = Date.now() }
  })
}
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

/* A low battery can end a session early, or freeze the app behind the watch's warning. */
const battery = safe(() => new Battery())
let battAt = -1e9, battNow = null
function lowBattery() {
  const now = Date.now()
  if (now - battAt > 30000) { battAt = now; const v = safe(() => battery.getCurrent()); battNow = typeof v === 'number' ? v : null }
  return battNow != null && battNow <= LOW_BATTERY ? battNow : null
}

/* ---------- screen on during a session ---------- */
/* Apps can't turn on Do Not Disturb, only read it: remind the runner on the start screen. */
let dndAt = -1e9, dndOn = true
function dndOff() {
  const now = Date.now()
  if (now - dndAt > 5000) { dndAt = now; const m = safe(() => getSystemMode()); dndOn = !m || m.DND == null || !!m.DND }
  return !dndOn
}

/* A bright screen while the app is in use. This changes the watch's own setting, so what it was
   is kept in storage (also in case the app is killed) and put back afterwards. */
function fullBright(on) {
  let was = readJSON('brightWas', null)
  if (on && loadConfig().settings.bright !== false) {
    if (!was) {
      was = { auto: safe(() => getAutoBrightness()), level: safe(() => getBrightness()) }
      if (typeof was.level !== 'number') return // can't be put back: leave it alone
      safe(() => storage.setItem('brightWas', JSON.stringify(was)))
    }
    safe(() => setAutoBrightness({ autoBright: false }))
    safe(() => setBrightness({ brightness: BRIGHT }))
  } else if (was) {
    safe(() => setBrightness({ brightness: was.level }))
    safe(() => setAutoBrightness({ autoBright: !!was.auto }))
    safe(() => storage.removeItem('brightWas'))
  }
}
function screenOn(on) {
  fullBright(on)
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
const runFile = id => `run-${id}.txt`
const readJSON = (k, d) => { const v = safe(() => JSON.parse(storage.getItem(k, '') || 'null')); return v == null ? d : v }
function loadConfig() {
  const code = safe(() => storage.getItem('workoutCode', DEFAULT_CODE)) || DEFAULT_CODE
  const settings = { ...DEFAULT_SETTINGS, lane: 1, repEnd: 'lap', ...readJSON('settings', {}) }
  return { code, settings }
}
let described = null // the last answer: this is asked 10 times a second
function describe(blocks) {
  if (described && described.blocks === blocks) return described
  const t = totals(blocks)
  const allSame = blocks.every(b => b.pace === blocks[0].pace)
  const shape = blocks.length === 1 ? `${blocks[0].reps} × ${blocks[0].dist} m` : blocks.map(b => (b.reps > 1 ? `${b.reps}×` : '') + b.dist).join(' · ')
  const pace = allSame ? `@ ${fmtPace(blocks[0].pace * 0.4)}/400 · ${fmtPace(blocks[0].pace)}/km` : 'mixed paces'
  return described = { blocks, shape, pace, total: `${(t.dist / 1000).toFixed(1)} km · ~${fmt(t.total)}` }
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
      w: {}, g: { main: [], stats: [], settings: [], picker: [], pace: [], sum: [] }, timer: null, precise: null,
      blocks: null, settings: null, code: DEFAULT_CODE, error: '', view: 'main',
      phase: 'idle', // idle | warmup | intervals | cdPrompt | cooldown | done
      t0: 0, phaseAt: 0, runner: null, held: false, heldAt: 0, heldTotal: 0,
      laps: [], lapKey: null, lanes: [], pts: [], lastSec: -1, lastSave: 0, lastPtsSave: 0, dirty: false, dueAt: 0, chunk: { n: 0, from: 0 },
      lapDist: 0, lapPrev: null, lapT0: 0,
      flash: null, note: null, send: null, summary: null,
      tail: null, lagSum: 0, lagN: 0, // recording: see track()
      later: null, // a workout sent by the phone during a session
      touchedAt: 0, asleep: false,
      pick: { i: 0, lapSec: 120, reps: 12, restAdj: 0 },
      undo: [], spare: [], laneEdit: null, reps: [], sumPage: 0,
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
      const nowSeen = { code, settings: { ...(settings || {}) } }
      let changed = false
      if (code && (!seen || seen.code !== code)) {
        // mid-session the workout has to wait: finish() picks it up
        if (active) { nowSeen.code = seen ? seen.code : null; st.later = { code, settings } }
        else try { decodeWorkout(code); storage.setItem('workoutCode', code); changed = true } catch (e) {}
      }
      if (settings) {
        const cur = { ...readJSON('settings', {}) }
        for (const k of Object.keys(settings)) {
          if (!seen || JSON.stringify((seen.settings || {})[k]) !== JSON.stringify(settings[k])) {
            if (LANES.indexOf(k) >= 0 && active) { // mid-session the watch's lanes win; the new one is for the next session
              nowSeen.settings[k] = seen && seen.settings ? seen.settings[k] : null
              st.later = { code, settings }
              continue
            }
            cur[k] = settings[k]; changed = true
          }
        }
        storage.setItem('settings', JSON.stringify(cur))
      }
      storage.setItem('phoneSeen', JSON.stringify(nowSeen))
      if (changed) {
        const cfg = loadConfig()
        if (active) { st.settings = cfg.settings; if (st.runner) st.runner.st.repEnd = st.settings.repEnd }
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
    /* The lane you run in: in the current part of the session, or for a settings key. */
    lane(key = laneKey(this.state.phase)) { const s = this.state.settings; return clampLane(s[key] || s.lane || 1) },
    laneText() { // before the start: "Lane 2", or "Lanes 8-2-8" for warm-up, reps, cool-down
      const l = [this.opt('warmup') && this.lane('laneWarm'), this.lane('lane'), this.opt('cooldown') && this.lane('laneCool')].filter(Boolean)
      return l.every(x => x === l[0]) ? `Lane ${l[0]}` : `Lanes ${l.join('-')}`
    },
    /* Staying level with lane 1 in your lane: metres per rep and your own pace per 400 m. */
    own(dist, pace, lane = this.lane('lane')) {
      const m = levelDist(dist, lane)
      return { m, per400: dist * pace / 1000 / m * 400 }
    },
    active() { const p = this.state.phase; return p !== 'idle' && p !== 'done' },
    /* Any press, tap, swipe or turn: the screen (and, before a session, the GPS) stays on. */
    wake() {
      const st = this.state
      st.touchedAt = Date.now()
      if (!st.asleep) return
      st.asleep = false
      screenOn(true)
      if (this.opt('record') && st.phase === 'idle') sensorsStart()
    },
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
          color: opts.color || C.ink, normal_color: opts.normal || C.btn, press_color: opts.press || C.btnPress, click_func: () => { this.wake(); click() },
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
      // rests: three buttons
      W.r1 = B('main', 96, 364, 92, 62, 'Pause', () => this.leftButton(), { size: 25, long: () => this.finish() })
      W.r2 = B('main', 194, 364, 92, 62, '+15 s', () => this.moreRest(), { size: 25 })
      W.r3 = B('main', 292, 364, 92, 62, 'Go', () => this.lap(), { size: 25 })
      // rests: the pace of the reps to come, 1 s per 400 m at a time
      W.pcM = B('main', 34, 266, 64, 56, '−1', () => this.changePace(-1), { size: 26 })
      W.pcP = B('main', 382, 266, 64, 56, '+1', () => this.changePace(1), { size: 26 })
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
      W.cTitle = T('settings', 28, 36, 26, C.dim, 105, 270)
      W.cPart = T('settings', 64, 30, 22, C.pacer) // which part the lane is for
      B('settings', 80, 96, 90, 72, '−', () => this.changeLane(-1), { size: 44 })
      W.cLane = B('settings', 176, 96, 128, 72, '', () => this.nextLaneEdit(), { size: 24, color: C.pacer })
      B('settings', 310, 96, 90, 72, '+', () => this.changeLane(1), { size: 44 })
      W.cWorkout = B('settings', 52, 182, 376, 66, '', () => this.openPicker(), { size: 26 })
      W.cWarm = B('settings', 60, 260, 176, 62, '', () => this.toggleOpt('warmup'), { size: 24 })
      W.cCool = B('settings', 244, 260, 176, 62, '', () => this.toggleOpt('cooldown'), { size: 24 })
      W.cRec = B('settings', 60, 334, 176, 62, '', () => this.toggleOpt('record'), { size: 24 })
      W.cEnd = B('settings', 244, 334, 176, 62, '', () => this.toggleRepEnd(), { size: 24 })
      W.cHint = T('settings', 408, 30, 20, C.dim, 110, 260)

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
      // reps on the left, rest on the right (mixed sessions: rest only)
      W.pRepsM = B('picker', 38, 300, 58, 58, '−', () => this.pickReps(-1), { size: 36 })
      W.pReps = T('picker', 298, 36, 30, C.ink, 96, 76)
      W.pRepsC = T('picker', 332, 24, 18, C.dim, 96, 76)
      W.pRepsP = B('picker', 172, 300, 58, 58, '+', () => this.pickReps(1), { size: 36 })
      B('picker', 250, 300, 58, 58, '−15', () => this.pickRest(-15), { size: 22 })
      W.pRest = T('picker', 298, 36, 28, C.ink, 308, 76)
      T('picker', 332, 24, 18, C.dim, 308, 76).setProperty(prop.TEXT, 'rest')
      B('picker', 384, 300, 58, 58, '+15', () => this.pickRest(15), { size: 22 })
      B('picker', 96, 380, 150, 66, 'USE', () => this.pickUse(), { color: C.bg, normal: C.pacer, press: 0x2bb39a })
      B('picker', 254, 380, 130, 66, 'Back', () => this.show('settings'))

      // pace of the reps to come, during a session
      W.eTitle = T('pace', 56, 40, 28, C.dim)
      W.ePace = T('pace', 104, 90, 76, C.ink)
      W.eKm = T('pace', 194, 34, 26, C.pacer)
      W.eInfo = T('pace', 230, 32, 24, C.dim)
      ;[[-5, 40], [-1, 142], [1, 244], [5, 346]].forEach(([d, x]) => B('pace', x, 278, 94, 70, `${d < 0 ? '−' : '+'}${Math.abs(d)}`, () => this.changePace(d), { size: 32 }))
      B('pace', 150, 370, 180, 66, 'Done', () => this.show('main'), { color: C.bg, normal: C.pacer, press: 0x2bb39a })

      // the session's reps, on the done screen's second page: rep, time, against target, heart rate
      W.uTitle = T('sum', 50, 40, 28, C.dim)
      W.uRows = []
      for (let i = 0; i < SUM_ROWS; i++) W.uRows.push([[64, 120], [184, 106], [290, 78], [368, 60]].map(([x, w], c) => T('sum', 100 + i * 40, 38, 28, c === 3 ? C.heart : c ? C.ink : C.dim, x, w)))
      W.uFoot = T('sum', 390, 34, 22, C.dim, 90, 300)

      // page dots (pacer / heart rate / settings)
      W.dots = VIEWS.map((v, i) => createWidget(widget.CIRCLE, { center_x: px(444), center_y: px(222 + i * 18), radius: px(5), color: C.ring }))

      onKey({ callback: (key, ev) => this.onKey(key, ev) })
      safe(() => onGesture({ callback: ev => this.onGesture(ev) }))
      safe(() => onDigitalCrown({ callback: (key, degree) => this.onCrown(degree) }))
      safe(() => setWakeUpRelaunch({ relaunch: true }))
      this.adoptOldRun()
      if (!this.restoreSession() && this.opt('record')) sensorsStart()
      if (!this.active()) this.sendRuns()
      st.touchedAt = Date.now()
      screenOn(true)
      clearInterval(st.timer)
      st.timer = setInterval(() => this.loop(), 100)
      this.show('main')
    },

    show(view) {
      const st = this.state
      if (view !== st.view) st.laneEdit = null
      st.view = view
      for (const [grp, list] of Object.entries(st.g)) for (const w of list) this.setVis(w, grp === view)
      // (the workout menu uses the full width)
      st.w.dots.forEach((d, i) => { this.setVis(d, view !== 'picker' && view !== 'pace'); d.setProperty(prop.MORE, { color: i === this.viewIndex() ? C.pacer : C.ring }) })
      this.render()
    },

    views() { return this.state.phase === 'done' && this.state.reps.length ? ['main', 'sum', 'settings'] : VIEWS },
    viewIndex() { const v = this.state.view; return v === 'picker' || v === 'pace' ? 2 : v === 'sum' || v === 'stats' ? 1 : this.views().indexOf(v) },
    /* The next or previous page. A long list of reps has several pages of its own. */
    turn(dir) {
      const st = this.state, v = this.views(), i = this.viewIndex(), pages = Math.ceil(st.reps.length / SUM_ROWS)
      if (st.view === 'sum' && v[1] === 'sum' && st.sumPage + dir >= 0 && st.sumPage + dir < pages) { st.sumPage += dir; this.render(); return }
      const to = v[(i + dir + v.length) % v.length]
      if (to === 'sum') st.sumPage = dir > 0 ? 0 : pages - 1
      this.show(to)
    },

    /* ---------- buttons and gestures ---------- */
    onKey(key, ev) {
      this.wake()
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
        if (side === 'lap' && active) this.undo()
        return active
      }
      if (ev !== KEY_EVENT_CLICK) return active
      if (side === 'play') { this.play(); return true }
      if (active || this.unsent()) { this.lap(); return true }
      return false // idle / done: the bottom button keeps its normal job
    },
    /* Turning the crown steps through the pages like a swipe: one page per ~30° of turn,
       at most one every 0.35 s so a fast spin doesn't skip past the page you wanted. */
    onCrown(degree) {
      const st = this.state, now = Date.now()
      if (typeof degree !== 'number' || !degree) return
      this.wake()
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
      this.turn(dir)
      buzz('page')
      return true
    },
    onGesture(ev) {
      this.wake()
      const st = this.state
      if (ev === GESTURE_UP || ev === GESTURE_DOWN) {
        this.turn(ev === GESTURE_UP ? 1 : -1)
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
        if (this.unsent()) return this.sendRuns()
        return this.reset()
      }
      if (st.phase === 'cdPrompt') { st.note = { text: 'Lap button: cool-down', until: Date.now() + 2000 }; this.render(); return }
      this.togglePause()
    },
    /* The done screen, with a run the phone didn't take: top = send again, bottom = new session. */
    unsent() { const st = this.state; return st.phase === 'done' && !!st.send && !st.send.ok && !st.send.busy },
    /* On-screen left button: Pause / Resume, Finish after the last rep, or send again. */
    leftButton() { if (this.undoShown()) this.undo(); else if (this.state.phase === 'cdPrompt') this.finish(); else if (this.unsent()) this.sendRuns(); else this.togglePause() },

    /* Bottom button: the next part of the session. */
    lap() {
      const st = this.state, now = Date.now(), R = st.runner
      if (this.unsent()) return this.reset() // the run stays on the watch until the phone has it
      if (!this.active()) return
      if (st.held) this.togglePause()
      if (st.phase !== 'cooldown') this.rememberLap(now)
      if (st.phase === 'warmup') return this.startIntervals(now, GO_COUNT)
      if (st.phase === 'cdPrompt') return this.startCooldown()
      if (st.phase === 'cooldown') return this.finish()
      if (st.phase === 'intervals' && R && !R.done) {
        const s = R.current()
        if (s.type === 'rep') {
          const target = s.dur
          const evs = R.endRep(now) // sets s.dur to the real time
          const diff = Math.round((s.dur - target) * 10) / 10
          buzz('mark')
          st.note = { text: `Rep ${s.n}: ${fmt(s.dur, 1)} (${diff < 0 ? '−' : '+'}${Math.abs(diff).toFixed(1)} s)`, until: now + 4000 }
          this.handle(evs)
          this.loop() // moves on to the rest, or the cool-down / end after the last rep
          this.saveSoon()
          return
        }
        if (R.paused) R.resume(now)
        R.goNow(now, GO_COUNT)
        this.handle(R.tick(now))
        this.render()
      }
    },
    /* Undo a Lap press made by accident: hold Lap, or tap Undo (shown when you aren't running).
       Everything goes back to how it was, with the time since then counted. */
    rememberLap(now) {
      const st = this.state
      st.undo = st.undo.filter(u => now - u.at < UNDO_MS)
      if (!st.undo.length) st.spare = []
      st.undo.push({
        at: now, runner: st.runner ? st.runner.save() : null,
        keep: JSON.stringify({ phase: st.phase, phaseAt: st.phaseAt, heldTotal: st.heldTotal, laps: st.laps, lanes: st.lanes, lapKey: st.lapKey, lapDist: st.lapDist, lapT0: st.lapT0 }),
      })
    },
    canUndo() { const u = this.state.undo; return this.active() && u.length > 0 && Date.now() - u[u.length - 1].at < UNDO_MS },
    undoShown() { const st = this.state; return this.canUndo() && !(st.phase === 'intervals' && st.runner && st.runner.current().type === 'rep') && st.phase !== 'cooldown' },
    undo() {
      const st = this.state, now = Date.now()
      if (!this.canUndo()) { st.note = { text: 'Nothing to undo', until: now + 2000 }; this.render(); return }
      const u = st.undo.pop()
      Object.assign(st, JSON.parse(u.keep), { held: false, flash: null, tail: null, moving: false, lapPrev: null })
      st.runner = u.runner ? createRunner(st.blocks, st.settings).load({ ...u.runner, paces: st.runner ? st.runner.save().paces : u.runner.paces }) : null // a pace changed since then stays
      // positions of the seconds that looked like a rest
      for (const [pt, lat, lon] of st.spare) if (pt[1] == null) { pt[1] = lat; pt[2] = lon }
      st.spare = []
      buzz('tick')
      st.note = { text: 'Lap undone', until: now + 3000 }
      this.loop()
      this.saveSoon()
    },
    moreRest() {
      const st = this.state, now = Date.now(), R = st.runner
      if (st.phase !== 'intervals' || !R || R.done || R.current().type !== 'rest') return
      this.handle(R.tick(now))
      R.addRest(15, now)
      buzz('tick')
      st.note = { text: '+15 s of rest', until: now + 1500 }
      this.saveSoon()
      this.render()
    },
    togglePause() {
      const st = this.state, now = Date.now(), R = st.runner
      if (st.phase === 'intervals' && R && !R.done) {
        if (R.paused) R.resume(now); else R.pause(now)
      } else if (st.phase === 'warmup' || st.phase === 'cooldown') {
        if (st.held) { st.heldTotal += now - st.heldAt; st.held = false } else { st.held = true; st.heldAt = now }
      } else return
      buzz('tick')
      this.saveSoon()
      this.render()
    },

    /* ---------- settings on the watch ---------- */
    /* Which lane the − / + buttons change: this part of the session, or tap to choose another. */
    editKey() { return this.state.laneEdit || laneKey(this.state.phase) },
    nextLaneEdit() { this.state.laneEdit = LANES[(LANES.indexOf(this.editKey()) + 1) % LANES.length]; this.render() },
    changeLane(d) {
      const st = this.state, key = this.editKey(), lane = clampLane(this.lane(key) + d)
      if (lane === this.lane(key)) return
      const now = this.lane()
      this.setSetting(key, lane)
      if (this.active() && this.lane() !== now) this.logLane(true)
      buzz('tick')
      this.render()
    },
    /* Log the lane you are in now. byHand: taps in quick succession (8 → 7 → … → 2) count as
       one change, at the last tap. */
    logLane(byHand) {
      const st = this.state, lane = this.lane(), last = st.lanes[st.lanes.length - 1]
      const t = Math.round((Date.now() - st.t0) / 100) / 10
      if (byHand && last && t - last[0] < 10) { last[1] = lane; if (st.lanes.length > 1) last[0] = t } else st.lanes.push([t, lane])
      const prev = st.lanes[st.lanes.length - 2]
      if (prev && prev[1] === lane) st.lanes.pop()
      this.saveSoon()
    },
    toggleOpt(k) {
      this.setSetting(k, !this.opt(k))
      if (k === 'record') { if (this.opt('record')) sensorsStart(); else if (!this.active()) sensorsStop() }
      this.render()
    },
    toggleRepEnd() {
      const v = this.state.settings.repEnd === 'lap' ? 'auto' : 'lap', R = this.state.runner
      this.setSetting('repEnd', v)
      if (R) R.st.repEnd = v
      this.render()
    },
    openPicker() {
      if (this.active()) {
        if (this.nextRep()) return this.show('pace')
        this.state.note = { text: 'No reps left to change', until: Date.now() + 2000 }; this.render(); return
      }
      this.show('picker')
    },
    /* The first rep that hasn't started, or null. */
    nextRep() {
      const st = this.state, R = st.runner
      if (st.phase === 'warmup') { const b = st.blocks[0]; return { n: 1, of: totals(st.blocks).reps, dist: b.dist, pace: b.pace } }
      return st.phase === 'intervals' && R && !R.done ? R.segs.slice(R.i + 1).find(s => s.type === 'rep') || null : null
    },
    /* Every rep that hasn't started becomes `d` seconds per 400 m slower (or faster, below 0).
       For this session only: the workout in the menu stays as it was. */
    changePace(d) {
      const st = this.state
      if (!this.nextRep()) return
      if (st.phase === 'warmup') {
        st.blocks = st.blocks.map(b => ({ ...b, pace: shiftLap(b.pace, d) }))
        st.code = encodeWorkout(st.blocks)
      } else { this.handle(st.runner.tick(Date.now())); st.runner.shiftPace(d) }
      buzz('tick')
      this.saveSoon()
      this.render()
    },
    pickPreset() { return PRESETS[this.state.pick.i] || PRESETS[0] },
    pickMove(d) {
      const p = this.state.pick, n = PRESETS.length
      p.i = (p.i + d + n) % n
      p.reps = PRESETS[p.i].reps || p.reps
      p.restAdj = 0
      this.render()
    },
    pickPace(d) { const p = this.state.pick; p.lapSec = Math.max(40, Math.min(300, p.lapSec + d)); this.render() },
    pickReps(d) { const p = this.state.pick; if (!this.pickPreset().build) p.reps = Math.max(1, Math.min(40, p.reps + d)); this.render() },
    pickRest(d) { // the rest of a repeat session; for mixed sessions, a change to every rest
      const p = this.state.pick, base = this.pickPreset().build ? 60 : presetBlocks(this.pickPreset(), p.lapSec, 1)[0].rest
      p.restAdj = Math.max(-base, Math.min(600, (p.restAdj || 0) + d))
      this.render()
    },
    pickUse() {
      const st = this.state
      const code = encodeWorkout(presetBlocks(this.pickPreset(), st.pick.lapSec, st.pick.reps, st.pick.restAdj))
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
      st.tail = null; st.lagSum = 0; st.lagN = 0; st.later = null
      st.lanes = [[0, this.lane(this.opt('warmup') ? 'laneWarm' : 'lane')]]; st.undo = []; st.spare = []; st.reps = []; st.lapDist = 0; st.lapPrev = null; st.lapT0 = 0
      st.held = false; st.heldTotal = 0; st.chunk = { n: 0, from: 0 }; st.lastPtsSave = now
      if (this.opt('record')) sensorsStart()
      screenOn(true)
      if (this.opt('warmup')) { this.setPhase('warmup'); buzz('go') } else this.startIntervals(now)
      this.saveSoon()
      this.render()
    },
    setPhase(p) {
      const st = this.state
      st.phase = p; st.phaseAt = Date.now(); st.dirty = true; st.held = false; st.heldTotal = 0
      const last = st.lanes[st.lanes.length - 1]
      if (this.active() && last && last[1] !== this.lane()) this.logLane() // the next part has its own lane
    },
    startIntervals(at, goIn) {
      const st = this.state, now = Date.now()
      st.runner = createRunner(st.blocks, st.settings)
      this.setPhase('intervals')
      st.runner.start(at != null ? at : now)
      if (goIn) st.runner.goNow(now, goIn)
      this.handle(st.runner.tick(now))
      this.saveSoon()
      this.render()
    },
    startCooldown() { this.setPhase('cooldown'); buzz('go'); this.saveSoon(); this.render() },

    /* `at` (optional): the session really ended then, e.g. it was left on "INTERVALS DONE". */
    finish(at) {
      const st = this.state
      if (!this.active()) return
      const now = at || Date.now(), end = (now - st.t0) / 1000
      if (at) {
        if (st.laps.length > 1 && st.laps[st.laps.length - 1].t0 >= end - 0.3) st.laps.pop()
        st.laps[st.laps.length - 1].t1 = Math.round(end * 10) / 10
        st.pts = st.pts.filter(p => p[0] <= end + 2)
      } else this.track(now, true)
      this.closeLap(end)
      const R = st.runner
      st.summary = { reps: R ? R.segs.filter((s, i) => s.type === 'rep' && (i < R.i || R.done)).length : 0, of: totals(st.blocks).reps }
      st.runner = null; st.undo = []; st.sumPage = 0
      st.reps = lapStats({ laps: st.laps, pts: st.pts, lag: st.lagN ? st.lagSum / st.lagN : 0 }).filter(l => l.type === 'rep')
      clearTimeout(st.precise)
      this.setPhase('done')
      st.touchedAt = Date.now()
      sensorsStop()
      if (st.pts.length) {
        const cum = cumulative(st.pts)
        st.summary.km = (cum[cum.length - 1] || 0) / 1000
        st.summary.time = end
        this.keepRun({ code: st.code, start: st.t0, lanes: st.lanes, laps: st.laps, pts: st.pts, lagSum: st.lagSum, lagN: st.lagN })
      }
      // only now: until the run is stored, the saved session is the copy to recover it from
      this.clearSession()
      this.sendRuns()
      buzz('finish')
      if (st.later) { const l = st.later; st.later = null; this.fromPhone(l.code, l.settings) }
      this.show('main')
    },
    clearSession() {
      safe(() => storage.removeItem('session'))
      safe(() => rmSync({ path: 'session-pts.txt' }))
      for (let n = this.state.chunk.n; n >= 0; n--) safe(() => rmSync({ path: ptsFile(n) }))
      this.state.chunk = { n: 0, from: 0 }
    },

    /* ---------- finished runs: kept on the watch until the phone has stored them ---------- */
    queue() { return readJSON('unsent', []) },
    setQueue(q) { safe(() => storage.setItem('unsent', JSON.stringify(q))) },
    keepRun({ code, start, lanes, laps, pts, lagSum, lagN }) {
      const run = { v: 1, start, code, lane: lanes.length ? lanes[0][1] : this.lane('lane'), lanes, laps, pts }
      if (lagN) run.lag = Math.round(lagSum / lagN * 100) / 100
      const id = String(start)
      writeFile(runFile(id), packRun(run))
      this.setQueue(this.queue().filter(x => x !== id).concat(id))
    },
    /* A run waiting on the watch from version 0.5.7 or older, which kept only one. */
    adoptOldRun() {
      if (safe(() => storage.getItem('pendingSend', '')) !== '1') return
      const run = safe(() => unpackRun(readFile('lastrun.txt')))
      if (run && run.start) { writeFile(runFile(String(run.start)), packRun(run)); this.setQueue(this.queue().concat(String(run.start))) }
      safe(() => storage.removeItem('pendingSend'))
      safe(() => rmSync({ path: 'lastrun.txt' }))
    },
    /* Send every waiting run to the phone in chunks, oldest first. A run finished while this
       is busy is sent too. st.job outlives the done screen; st.send is what that shows. */
    sendRuns() {
      const st = this.state
      if (st.job && st.job.busy) { st.send = st.job; return }
      if (!this.queue().length) return
      const job = st.job = st.send = { busy: true, done: 0, of: 1, ok: false }
      const tried = []
      const end = ok => { job.busy = false; job.ok = ok; this.render() }
      const nextRun = () => {
        const id = this.queue().find(x => tried.indexOf(x) < 0)
        if (id == null) return end(!this.queue().length)
        tried.push(id)
        const packed = readFile(runFile(id))
        if (!packed) { this.setQueue(this.queue().filter(x => x !== id)); return nextRun() }
        const parts = []
        for (let i = 0; i < packed.length; i += CHUNK) parts.push(packed.slice(i, i + CHUNK))
        job.done = 0; job.of = parts.length
        this.render()
        let todo = parts.map((p, i) => i), rounds = 0
        const step = () => {
          const i = todo.shift()
          this.request({ method: 'RUN_CHUNK', params: { id, i, n: parts.length, data: parts[i] } })
            .then(res => {
              if (res && res.saved) {
                this.setQueue(this.queue().filter(x => x !== id))
                safe(() => rmSync({ path: runFile(id) }))
                return nextRun()
              }
              if (!res || res.ok !== true) return nextRun() // the phone can't store this one: keep it, try the others
              if (!todo.length) {
                // the phone restarted and lost some pieces: send those again
                todo = (res.missing || []).filter(k => k >= 0 && k < parts.length)
                if (!todo.length || ++rounds > 3) return nextRun()
              }
              job.done = parts.length - todo.length
              this.render(); step()
            })
            .catch(() => end(false)) // out of reach
        }
        step()
      }
      nextRun()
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
      pollGeo()
      const t = (now - st.t0) / 1000
      const info = this.lapInfo()
      const R = st.runner
      const moving = !!info && (info.type === 'rep' || info.type === 'warmup' || info.type === 'cooldown') && !st.held && !(R && R.paused)
      const sec = Math.floor(t), last = st.pts[st.pts.length - 1]
      if (info && info.key !== st.lapKey) {
        // the moment the part began, not the screen tick that noticed it
        const at = st.phase === 'intervals' && R && !R.done ? Math.max(st.lapT0, t - R.vt) : t
        this.closeLap(at)
        const prev = st.laps[st.laps.length - 1]
        if (prev && prev.t1 - prev.t0 < 1) st.laps.pop() // e.g. cool-down pressed as the last rep ends
        const { key, ...lap } = info
        st.laps.push({ ...lap, t0: Math.round(at * 10) / 10 })
        st.lapKey = key; st.dirty = true
        st.lapDist = 0; st.lapPrev = null; st.lapT0 = at
      }
      if (moving && !st.moving) {
        // off the line: the point already saved this second gets its position, so the first metres count
        st.tail = null
        if (this.opt('record') && gpsReady() && last && last[0] === sec && last[1] == null) { last[1] = fix.lat; last[2] = fix.lon; st.lapPrev = [fix.lat, fix.lon] }
      } else if (!moving && st.moving) {
        // over the line: keep the position until the fixes have caught up with the moment you stopped
        st.tail = t + (st.lagN ? Math.max(0, Math.min(2, st.lagSum / st.lagN)) : 0)
      }
      st.moving = moving
      if (!this.opt('record')) return
      if (sec <= st.lastSec && !force) return
      const tail = st.tail != null && st.lastSec < st.tail
      if (!tail) st.tail = null
      st.lastSec = sec
      const pos = (moving || tail) && gpsReady()
      const pt = [sec, pos ? fix.lat : null, pos ? fix.lon : null, heartRate()]
      st.pts.push(pt)
      if (!pos && gpsReady() && this.canUndo()) st.spare.push([pt, fix.lat, fix.lon])
      if (pos && moving) {
        st.lagSum += (now - fix.at) / 1000 - (t - sec); st.lagN++ // age of the fix at the saved second
        if (st.lapPrev) st.lapDist += haversine(st.lapPrev, [fix.lat, fix.lon])
        st.lapPrev = [fix.lat, fix.lon]
      } else st.lapPrev = null
    },

    /* ---------- save / restore (the watch may close the app) ---------- */
    /* Writing to storage freezes the app until it is done, so: small pieces only (never the whole
       run again), one per loop, after drawing, and never just before a cue or over a number. */
    saveSoon() { this.state.dirty = true },
    saveSession() {
      const st = this.state, now = Date.now()
      if (!this.active()) return
      const state = st.dirty || now - st.lastSave >= SAVE_MS, pts = now - st.lastPtsSave >= SAVE_MS
      if (!state && !pts) { st.dueAt = 0; return }
      if (!st.dueAt) st.dueAt = now
      const next = st.phase === 'intervals' && st.runner ? st.runner.nextEventIn() : null
      const quiet = (next == null || next > 2.5) && !(st.flash && now < st.flash.until)
      if (!quiet && now - st.dueAt < SAVE_MS) return
      st.dueAt = 0
      if (state) this.saveState(); else this.savePts()
    },
    saveState() {
      const st = this.state, now = Date.now()
      if (!this.active()) return
      st.lastSave = now; st.dirty = false
      safe(() => storage.setItem('session', JSON.stringify({
        savedAt: now, code: st.code, lagSum: st.lagSum, lagN: st.lagN, phase: st.phase, phaseAt: st.phaseAt, t0: st.t0, laps: st.laps, lapKey: st.lapKey, lanes: st.lanes,
        held: st.held, heldAt: st.heldAt, heldTotal: st.heldTotal, lastSec: st.lastSec, lapDist: st.lapDist, lapT0: st.lapT0,
        runner: st.runner ? st.runner.save() : null,
      })))
    },
    /* The recorded points go into numbered files of a minute each. Only the last file is written
       again; a full one is left alone once an undo can't change its points any more. */
    savePts() {
      const st = this.state, c = st.chunk
      if (!this.active()) return
      st.lastPtsSave = Date.now()
      if (!st.pts.length) return
      const put = pts => { try { writeFileSync({ path: ptsFile(c.n), data: packRun({ t0: st.t0, pts }), options: { encoding: 'utf8' } }); return true } catch (e) { return false } }
      const full = () => { const p = st.pts[c.from + CHUNK_PTS - 1]; return p && p[0] < st.lastSec - UNDO_MS / 1000 - 5 }
      while (full()) { if (!put(st.pts.slice(c.from, c.from + CHUNK_PTS))) return; c.from += CHUNK_PTS; c.n++ }
      put(st.pts.slice(c.from))
    },
    /* The points of the session that began at t0, and where to go on writing them. */
    readPts(t0) {
      const st = this.state, pts = []
      st.chunk = { n: 0, from: 0 }
      const old = safe(() => unpackRun(readFile('session-pts.txt')).pts) // version 0.6.2 and older: one file
      if (old && old.length) return old
      for (let n = 0; ; n++) {
        const part = safe(() => unpackRun(readFile(ptsFile(n))))
        if (!part || part.t0 !== t0) return pts
        st.chunk = { n, from: pts.length }
        for (const p of part.pts) pts.push(p)
      }
    },
    restoreSession() {
      const st = this.state
      const s = readJSON('session', null)
      if (!s) return false
      const pts = this.readPts(s.t0)
      if (Date.now() - s.savedAt > RESUME_MAX_MS) {
        // too old to carry on: keep what was recorded, up to when the app closed
        const laps = s.laps || [], last = laps[laps.length - 1]
        if (pts.length && last) {
          if (last.t1 == null) last.t1 = Math.round((s.savedAt - s.t0) / 100) / 10
          this.keepRun({ code: s.code || st.code, start: s.t0, lanes: s.lanes || [], laps, pts, lagSum: s.lagSum, lagN: s.lagN })
          st.note = { text: 'Your last run was saved', until: Date.now() + 6000 }
        }
        this.clearSession()
        return false
      }
      if (s.code) safe(() => { st.blocks = decodeWorkout(s.code); st.code = s.code })
      Object.assign(st, {
        phase: s.phase, phaseAt: s.phaseAt, t0: s.t0, laps: s.laps, lapKey: s.lapKey, lanes: s.lanes || [], held: s.held, heldAt: s.heldAt,
        heldTotal: s.heldTotal, lastSec: Math.max(s.lastSec, pts.length ? pts[pts.length - 1][0] : -1), lapDist: s.lapDist || 0, lapT0: s.lapT0 || 0, lapPrev: null,
        lagSum: s.lagSum || 0, lagN: s.lagN || 0, pts,
      })
      if (safe(() => readFileSync({ path: 'session-pts.txt', options: { encoding: 'utf8' } }))) { this.savePts(); safe(() => rmSync({ path: 'session-pts.txt' })) } // from an older version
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
      // walked away after the last rep: end the session where the intervals ended
      if (st.phase === 'cdPrompt' && now - Math.max(st.phaseAt, st.touchedAt) > IDLE_MS) { this.finish(st.phaseAt); return }
      if (!this.active() && !st.asleep && now - st.touchedAt > IDLE_MS && !(st.job && st.job.busy)) { st.asleep = true; sensorsStop(); screenOn(false) }
      this.track(now)
      this.render()
      this.scheduleCue()
      this.saveSession()
    },
    /* The loop runs every 100 ms; when a cue is due sooner than that, wake up exactly on it. */
    scheduleCue() {
      const st = this.state, R = st.runner
      clearTimeout(st.precise); st.precise = null
      const dt = st.phase === 'intervals' && R ? R.nextEventIn() : null
      if (dt != null && dt < 0.11) st.precise = setTimeout(() => this.loop(), Math.max(0, Math.ceil(dt * 1000)))
    },

    /* After a hiccup several cues can be due at once: only the newest counts. An old number is
       wrong by now, so it is dropped; a GO or a mark is still worth having a little late. */
    handle(events) {
      const st = this.state, now = Date.now()
      const ok = events.filter(ev => ev.late <= ({ count: 0.7, mark: 3, finish: 3, go: 3, ready: 3, ten: 1.5 }[ev.kind] || 0))
      const ev = ok[ok.length - 1]
      if (!ev) return
      buzz(ev.kind)
      if (ev.kind === 'count') st.flash = { text: String(ev.k), until: now + 850 }
      else if (ev.kind === 'mark') st.flash = { text: `${ev.d}`, until: now + 1000 }
      else if (ev.kind === 'finish') st.flash = { text: `${ev.d}`, until: now + 1500 }
      else if (ev.kind === 'go') st.flash = { text: 'GO', until: now + 1000 }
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
      const ring = this.state.w.ring, end = start + (p >= 1 ? 360 : Math.floor(Math.max(0, p) * 120) * 3) // in steps of 3°
      if (ring._end === end && ring._color === color && ring._start === start) return
      ring._end = end; ring._color = color; ring._start = start
      ring.setProperty(prop.MORE, { start_angle: start, end_angle: end, color })
    },
    buttons(mode, a, b) { // mode 'one' (a = big button text) | 'two' (a = left, b = right; b null hides right) | 'rest' (a, +15 s, Go)
      const W = this.state.w
      this.setVis(W.start, mode === 'one'); this.setVis(W.btnL, mode === 'two'); this.setVis(W.btnR, mode === 'two' && b != null)
      for (const w of [W.r1, W.r2, W.r3, W.pcM, W.pcP]) this.setVis(w, mode === 'rest')
      if (mode === 'rest') this.setLabel(W.r1, a)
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
      if (st.view === 'sum') return this.renderSum()
      if (st.view === 'settings') return this.renderSettings()
      if (st.view === 'picker') return this.renderPicker()
      if (st.view === 'pace') return this.renderPace()
      this.renderMain()
    },

    renderStats() {
      const st = this.state, W = st.w, now = Date.now()
      const hr = heartRate(), pace = livePace()
      this.setText(W.sTitle, 'HEART RATE · PACE')
      this.setText(W.sHr, hr ? String(hr) : '--')
      this.setText(W.sHrUnit, 'bpm')
      this.setText(W.sPace, pace ? `${fmt(pace * 0.4)} /400` : '--:-- /400')
      // what your watch should show to stay level with lane 1 (longer way round, so a bit faster)
      const v = st.phase === 'intervals' && st.runner && !st.runner.done ? st.runner.view() : null
      const aim = v && v.rep ? `aim ${fmt(this.own(v.rep.dist, v.rep.pace).per400, 1)} /400` : ''
      this.setText(W.sPaceKm, [pace ? `${fmt(pace)} /km` : aim ? '' : 'pace shows when moving', aim].filter(Boolean).join(' · '))
      if (this.active()) {
        const lapT = (now - st.t0) / 1000 - st.lapT0
        const avg = st.lapDist > 30 ? ` · ${fmt(lapT / st.lapDist * 400)}/400` : ''
        this.setText(W.sLap, `Lap ${fmt(lapT)} · ${Math.round(st.lapDist)} m${avg}`)
      } else this.setText(W.sLap, st.phase === 'done' ? 'Session complete' : 'Not started')
      this.setText(W.sGps, `${this.opt('record') ? (gpsReady() ? 'GPS ✓' : 'Finding GPS…') : 'Not recording'} · Lane ${this.lane()}`)
    },

    renderSum() {
      const st = this.state, W = st.w, reps = st.reps, pages = Math.ceil(reps.length / SUM_ROWS)
      const hr = reps.filter(l => l.avgHr)
      this.setText(W.uTitle, pages > 1 ? `REPS ${st.sumPage + 1}/${pages}` : 'REPS')
      W.uRows.forEach((row, i) => {
        const l = reps[st.sumPage * SUM_ROWS + i], d = l && Math.round((l.time - l.dist * l.pace / 1000) * 10) / 10
        const cells = l ? [`${l.n} · ${l.dist}`, fmt(l.time, 1), `${d < 0 ? '−' : '+'}${Math.abs(d).toFixed(1)}`, l.avgHr ? String(l.avgHr) : '–'] : ['', '', '', '']
        row.forEach((w, c) => this.setText(w, cells[c], c === 2 ? (Math.abs(d) <= 1 ? C.pacer : C.rest) : null))
      })
      this.setText(W.uFoot, hr.length ? `Average heart rate ${Math.round(hr.reduce((a, l) => a + l.avgHr, 0) / hr.length)}` : 'Time · against target · bpm')
    },

    renderSettings() {
      const st = this.state, W = st.w, now = Date.now()
      const note = st.note && now < st.note.until ? st.note.text : null
      this.setText(W.cTitle, 'SETTINGS')
      const key = this.editKey(), lane = this.lane(key)
      this.setLabel(W.cLane, `Lane ${lane}`)
      this.setText(W.cPart, note || LANE_NAMES[key], note ? C.rest : C.pacer)
      const up = this.nextRep(), d = describe(st.blocks), b = up || st.blocks[0], same = !!up || st.blocks.every(x => x.pace === b.pace)
      this.setLabel(W.cWorkout, this.active() ? up ? `Pace ${fmtPace(up.pace * 0.4)} from rep ${up.n} ›` : `${d.shape} (in progress)` : `${d.shape} ›`)
      this.setLabel(W.cWarm, `Warm-up ${this.opt('warmup') ? 'On' : 'Off'}`)
      this.setLabel(W.cCool, `Cool-down ${this.opt('cooldown') ? 'On' : 'Off'}`)
      this.setLabel(W.cRec, `Record ${this.opt('record') ? 'On' : 'Off'}`)
      this.setLabel(W.cEnd, `Reps end: ${st.settings.repEnd === 'lap' ? 'Lap' : 'Auto'}`)
      this.setText(W.cHint, lane > 1 && key === 'lane' ? `${Math.round(laneLap(lane))} m a lap${same ? ` · ${fmt(this.own(400, b.pace, lane).per400, 1)}/400` : ''}`
        : st.lastKey ? `Last key: ${st.lastKey}` : 'Tap the lane: warm-up, cool-down')
    },

    renderPace() {
      const W = this.state.w, r = this.nextRep()
      this.setText(W.eTitle, !r ? 'PACE' : r.n === r.of ? `LAST REP · ${r.dist} m` : `REPS ${r.n}–${r.of} · next ${r.dist} m`)
      this.setText(W.ePace, r ? `${fmtPace(r.pace * 0.4)} /400` : '–')
      this.setText(W.eKm, r ? `${fmt(r.pace)} /km · ${fmt(r.dist * r.pace / 1000)} per rep` : 'No reps left')
      this.setText(W.eInfo, r && this.lane('lane') > 1 ? `Lane ${this.lane('lane')}: you ${fmt(this.own(r.dist, r.pace).per400, 1)} /400` : '')
    },

    renderPicker() {
      const st = this.state, W = st.w, p = this.pickPreset(), k = st.pick
      const blocks = presetBlocks(p, k.lapSec, k.reps, k.restAdj), t = totals(blocks)
      this.setText(W.pTitle, `WORKOUT ${st.pick.i + 1}/${PRESETS.length}`)
      this.setText(W.pName, presetTitle(p, k.reps))
      this.setText(W.pDetail, p.detail || p.name)
      this.setText(W.pTotal, `${(t.dist / 1000).toFixed(1)} km · ~${fmt(t.total)}`)
      this.setText(W.pPace, `${fmt(k.lapSec)} /400`)
      this.setText(W.pPaceKm, `${fmt(k.lapSec / 0.4)} /km`)
      const single = !p.build
      for (const w of [W.pRepsM, W.pReps, W.pRepsC, W.pRepsP]) this.setVis(w, single)
      if (single) { this.setText(W.pReps, String(k.reps)); this.setText(W.pRepsC, 'reps') }
      const adj = k.restAdj || 0
      this.setText(W.pRest, single ? fmt(blocks[0].rest) : adj ? `${adj > 0 ? '+' : '−'}${fmt(Math.abs(adj))}` : 'usual')
    },

    renderMain() {
      const st = this.state, R = st.runner
      const now = Date.now(), d = describe(st.blocks)
      const note = st.note && now < st.note.until ? st.note.text : null
      const gps = this.opt('record') ? (gpsReady() ? 'GPS ✓' : 'Finding GPS…') : 'Not recording'
      const L = st.phase === 'idle' ? this.laneText() : `Lane ${this.lane()}`

      const low = st.phase === 'idle' ? lowBattery() : null
      this.setText(st.w.tip, low != null ? `Battery ${low}%: charge first?` : st.phase === 'idle' && dndOff() ? 'Tip: turn on Do Not Disturb' : '', low != null ? C.rest : C.dim)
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
        const sendText = !send ? (s.km == null ? 'Not recorded' : '') : send.busy ? `Sending to phone ${send.done}/${send.of}…` : send.ok ? 'On your phone · Zepp app' : 'No phone · saved on watch'
        this.texts('SESSION COMPLETE', sendText, send && !send.ok && !send.busy ? C.rest : C.pacer, 'DONE', C.pacer,
          `${s.reps || 0}/${s.of || 0} reps${s.km != null ? ` · ${s.km.toFixed(2)} km` : ''}`, s.time ? `Total ${fmt(s.time)}${st.reps.length ? ' · swipe for reps' : ''}` : d.shape)
        this.setRing(1, C.pacer)
        if (this.unsent()) this.buttons('two', 'Send', 'New'); else this.buttons('one', 'NEW SESSION')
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
        this.buttons('two', this.undoShown() ? 'Undo' : 'Finish', 'Cool-down')
        return
      }
      if (!R) return
      const v = R.view(), rep = v.rep
      const flashing = st.flash && now < st.flash.until
      const top = rep ? `REP ${rep.n}/${rep.of} · ${rep.dist} m` : 'TRACK PACER'
      if (v.type === 'rep' && v.over != null && !R.paused) {
        this.texts(top, 'LAP at the finish line', C.rest, flashing ? st.flash.text : fmt(v.vt), flashing ? C.pacer : C.ink,
          `+${Math.floor(v.over)} s over ${fmt(rep.dur, rep.dur % 1 ? 1 : 0)}`, L)
        this.setRing(1, C.rest)
        this.buttons('two', 'Pause', 'Lap')
      } else if (v.type === 'rep') {
        this.texts(top, R.paused ? 'PAUSED' : note || `RUN · ${fmtPace(rep.pace * 0.4)}/400`, R.paused ? C.rest : C.pacer,
          flashing ? st.flash.text : fmt(v.vt), flashing ? C.pacer : C.ink,
          v.nextMark ? `${v.nextMark.d} m at ${fmt(v.nextMark.t, v.nextMark.t % 1 ? 1 : 0)}` : 'Finish', `Ghost ${Math.floor(Math.min(rep.dist, Math.floor(v.vt + 0.05) / rep.spm))} m · ${L}`)
        this.setRing(v.progress, C.pacer)
        this.buttons('two', R.paused ? 'Resume' : 'Pause', null)
      } else {
        const waiting = v.waiting
        const phase = R.paused ? 'PAUSED' : v.type === 'lead' ? 'GET READY' : waiting ? 'READY: lap = GO' : note || 'REST · lap = GO'
        const rem = Math.max(0, Math.ceil(v.remaining - 1e-9))
        this.texts(top, phase, R.paused || waiting ? C.rest : C.ink,
          flashing ? st.flash.text : waiting ? `+${fmt(-v.remaining)}` : fmt(rem), flashing ? C.pacer : C.ink,
          rep ? `Next ${rep.dist} @ ${fmtPace(rep.pace * 0.4)}` : '',
          rep && this.lane() > 1 ? `${L}: you run ${Math.round(this.own(rep.dist, rep.pace).m)} m @ ${fmt(this.own(rep.dist, rep.pace).per400, 1)}` : `${L} · hold top to end`)
        this.setRing(v.progress, C.rest)
        const left = this.undoShown() ? 'Undo' : R.paused ? 'Resume' : 'Pause'
        if (v.type === 'rest') this.buttons('rest', left); else this.buttons('two', left, 'Go')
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
      const key = show && marks.length ? `${R.i} ${s.pace} ${next ? next.d : 'end'} ${!!next && next.t - v.vt <= 5}` : ''
      if (st.pipKey === key) return
      st.pipKey = key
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
      this.applyConfig(loadConfig()) // paces changed during the last session don't carry over
      if (this.opt('record')) sensorsStart()
      this.show('main')
    },

    onDestroy() {
      const st = this.state
      clearInterval(st.timer)
      clearTimeout(st.precise)
      this.saveState(); this.savePts()
      safe(() => offKey())
      safe(() => offGesture())
      safe(() => offDigitalCrown())
      if (!this.active()) sensorsStop()
      screenOn(false)
      safe(() => vib.stop())
    },
  }),
)
