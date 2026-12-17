/*
 * Track Pacer workout extension (Zepp OS 3.6+, e.g. Amazfit Balance).
 *
 * Runs as a page inside the watch's own workout (Outdoor Run), so the watch keeps
 * recording GPS and heart rate and Zepp still syncs the run to Strava.
 * Tap START at the line: it counts you in, then buzzes 5-4-3-2-1 into every
 * 100 m mark at your target pace, through every rep and rest.
 *
 * It starts by itself when you press GO on the workout, timed from the workout clock,
 * so rep 1 begins after the get-ready time. (An extension cannot start the workout.)
 * Tapping START starts the pacer by hand, e.g. after a warm-up in the same workout.
 *
 * Platform limits (Zepp docs): no physical buttons, no swipes inside the page;
 * taps work. Timers stop while this page is not on screen, so keep it showing.
 */
import { createWidget, widget, prop, align, text_style } from '@zos/ui'
import { Vibrator, VIBRATOR_SCENE_SHORT_STRONG, VIBRATOR_SCENE_DURATION, VIBRATOR_SCENE_STRONG_REMINDER } from '@zos/sensor'
import { getSportData } from '@zos/app-access'
import { LocalStorage } from '@zos/storage'
import { px } from '@zos/utils'
import { BasePage } from '@zeppos/zml/base-page'
import { createRunner, decodeWorkout, totals, fmt, fmtPace, DEFAULT_SETTINGS } from '../shared/pacer-core'

const C = {
  bg: 0x0a1520, ring: 0x1a2c3a, pacer: 0x3be3c4, ink: 0xe7eef3, dim: 0x93a7b6,
  rest: 0xf5a524, red: 0xf97066, btn: 0x183044, btnPress: 0x24394b,
}
const DEFAULT_CODE = '12x400@2:00r1:00'
const storage = new LocalStorage()

/* ---------- vibration ---------- */
const vib = new Vibrator()
let vtype = null
try { vtype = vib.getType() } catch (e) { vtype = null } // API 3.6+
function buzz(kind) {
  try {
    if (vtype) {
      const S = { type: vtype.STRONG_SHORT }, P = ms => ({ type: vtype.PAUSE, duration: ms }), L = ms => ({ type: vtype.CONTINUOUS, duration: ms })
      const pat = {
        count: [S],
        mark: [L(450)],
        finish: [L(300), P(150), L(700)],
        go: [L(800)],
        ten: [{ type: vtype.GENTLE_SHORT }, P(150), { type: vtype.GENTLE_SHORT }],
        ready: [S, P(200), S, P(200), S],
      }[kind]
      if (pat) { vib.start(pat); return }
    }
  } catch (e) { /* fall through to the older API */ }
  const mode = { count: VIBRATOR_SCENE_SHORT_STRONG, mark: VIBRATOR_SCENE_DURATION, finish: VIBRATOR_SCENE_STRONG_REMINDER, go: VIBRATOR_SCENE_DURATION, ready: VIBRATOR_SCENE_STRONG_REMINDER, ten: VIBRATOR_SCENE_SHORT_STRONG }[kind]
  if (mode == null) return
  try { vib.stop(); vib.setMode(mode); vib.start() } catch (e) {
    try { vib.setMode({ mode }); vib.start() } catch (e2) {}
  }
}

/* ---------- workout distance from the watch's own workout (km string) ---------- */
function readDistanceM(cb) {
  try {
    getSportData({ type: 'distance' }, r => {
      if (!r || r.code !== 0) return cb(null)
      try { const [{ distance }] = JSON.parse(r.data); const km = parseFloat(distance); cb(isFinite(km) ? km * 1000 : null) } catch (e) { cb(null) }
    })
  } catch (e) { cb(null) }
}

/* ---------- workout clock ("1:15:15" or "12:34"), in whole seconds ---------- */
function parseClock(str) {
  const parts = String(str).trim().split(':').map(Number)
  if (!parts.length || parts.some(n => !isFinite(n))) return null
  return parts.reduce((a, n) => a * 60 + n, 0)
}
function readWorkoutSec(cb) {
  try {
    getSportData({ type: 'duration' }, r => {
      if (!r || r.code !== 0) return cb(null)
      try { const [{ duration }] = JSON.parse(r.data); cb(parseClock(duration)) } catch (e) { cb(null) }
    })
  } catch (e) { cb(null) }
}
// Join the workout automatically only if it started this recently (else it's a warm-up: tap START).
const AUTO_JOIN_MAX_S = 60

function loadConfig() {
  let code = DEFAULT_CODE, settings = { ...DEFAULT_SETTINGS }
  try { code = storage.getItem('workoutCode', DEFAULT_CODE) || DEFAULT_CODE } catch (e) {}
  try { settings = { ...settings, ...JSON.parse(storage.getItem('settings', '{}') || '{}') } } catch (e) {}
  return { code, settings }
}

function describe(blocks) {
  const t = totals(blocks)
  const allSame = blocks.every(b => b.pace === blocks[0].pace)
  const shape = blocks.length === 1 ? `${blocks[0].reps} × ${blocks[0].dist} m` : blocks.map(b => (b.reps > 1 ? `${b.reps}×` : '') + b.dist).join(' · ')
  const pace = allSame ? `@ ${fmtPace(blocks[0].pace * 0.4)} per 400 m` : 'mixed paces'
  return { shape, pace, total: `${(t.dist / 1000).toFixed(1)} km · about ${fmt(t.total)}` }
}

DataWidget(
  BasePage({
    state: {
      timer: null, runner: null, blocks: null, settings: null, w: {}, gpsAt: null, gpsNow: null, lastGps: 0, error: '',
      workoutSec: null, clockSeen: null, lastClockPoll: 0, autoDone: false, clockBusy: false,
    },

    onInit() {
      this.applyConfig(loadConfig())
      // Ask the phone (Zepp app) for the latest workout code. Works without the phone too.
      this.request({ method: 'GET_WORKOUT' })
        .then(res => { if (res && res.code) this.saveConfig(res.code, res.settings) })
        .catch(() => {})
    },
    // Pushed by the phone when you change the code in the Zepp app settings.
    onCall(data) {
      if (data && data.method === 'WORKOUT') this.saveConfig(data.params.code, data.params.settings)
    },
    saveConfig(code, settings) {
      if (this.state.runner && this.state.runner.running) return // never swap mid-session
      try {
        decodeWorkout(code)
        storage.setItem('workoutCode', code)
        if (settings) storage.setItem('settings', JSON.stringify(settings))
        this.applyConfig(loadConfig())
        this.showIdle()
      } catch (e) {}
    },
    applyConfig({ code, settings }) {
      try { this.state.blocks = decodeWorkout(code); this.state.error = '' } catch (e) { this.state.blocks = decodeWorkout(DEFAULT_CODE); this.state.error = 'Code error, using 12x400' }
      this.state.settings = settings
    },

    build() {
      const W = this.state.w
      createWidget(widget.FILL_RECT, { x: 0, y: 0, w: px(480), h: px(480), color: C.bg })
      W.ringBg = createWidget(widget.ARC, { x: px(6), y: px(6), w: px(468), h: px(468), radius: px(234), start_angle: -90, end_angle: 270, line_width: px(10), color: C.ring })
      W.ring = createWidget(widget.ARC, { x: px(6), y: px(6), w: px(468), h: px(468), radius: px(234), start_angle: -90, end_angle: -90, line_width: px(10), color: C.pacer })
      const T = (y, h, size, color, text = '') => createWidget(widget.TEXT, { x: px(40), y: px(y), w: px(400), h: px(h), text, text_size: px(size), color, align_h: align.CENTER_H, align_v: align.CENTER_V, text_style: text_style.ELLIPSIS })
      W.top = T(70, 40, 30, C.dim)
      W.phase = T(108, 36, 28, C.pacer)
      W.big = T(146, 140, 112, C.ink)
      W.line1 = T(288, 40, 32, C.ink)
      W.line2 = T(328, 36, 26, C.dim)
      W.btnL = createWidget(widget.BUTTON, {
        x: px(88), y: px(370), w: px(148), h: px(66), radius: px(33), text: 'Pause', text_size: px(30), color: C.ink,
        normal_color: C.btn, press_color: C.btnPress,
        click_func: () => this.onLeft(), longpress_func: () => this.endSession(),
      })
      W.btnR = createWidget(widget.BUTTON, {
        x: px(244), y: px(370), w: px(148), h: px(66), radius: px(33), text: 'Skip', text_size: px(30), color: C.ink,
        normal_color: C.btn, press_color: C.btnPress, click_func: () => this.onRight(),
      })
      W.start = createWidget(widget.BUTTON, {
        x: px(110), y: px(362), w: px(260), h: px(76), radius: px(38), text: 'START', text_size: px(36), color: C.bg,
        normal_color: C.pacer, press_color: 0x2bb39a, click_func: () => this.onStartTap(),
      })
      this.showIdle()
      clearInterval(this.state.timer)
      this.state.timer = setInterval(() => this.loop(), 100)
    },

    autoStartOn() { return this.state.settings.autoStart !== false },

    /* Watch the workout clock while idle. When the workout starts (GO), wait for the clock to
       tick over so we know the start to within ~0.1 s, then start the pacer backdated to GO. */
    idleTick(now) {
      const st = this.state
      if (st.clockBusy || now - st.lastClockPoll < (st.clockSeen ? 100 : 500)) return
      st.lastClockPoll = now; st.clockBusy = true
      readWorkoutSec(sec => {
        st.clockBusy = false
        const t = Date.now()
        const was = st.workoutSec
        st.workoutSec = sec
        if (st.runner || st.autoDone || !this.autoStartOn()) return this.idleHint()
        if (sec == null || sec <= 0) { st.clockSeen = null; return this.idleHint() }
        if (sec > AUTO_JOIN_MAX_S) { st.autoDone = true; return this.idleHint() }
        if (!st.clockSeen) { st.clockSeen = { sec, at: t }; return }
        if (sec !== st.clockSeen.sec || t - st.clockSeen.at > 1500) {
          // clock just ticked to `sec` (or is paused): GO was `sec` seconds ago
          st.autoDone = true; st.clockSeen = null
          this.startSession(t - sec * 1000)
        }
      })
    },
    idleHint() {
      const st = this.state, W = st.w
      if (st.runner || !W.phase || st.error) return
      const running = st.workoutSec != null && st.workoutSec > 0
      const msg = !this.autoStartOn() || running ? 'Tap START at the line' : 'Press GO: pacer starts with it'
      if (msg !== st.hint) { st.hint = msg; this.setText(W.phase, msg, C.pacer) }
    },

    setText(wd, text, color) { const o = { text }; if (color != null) o.color = color; wd.setProperty(prop.MORE, o) },
    setVis(wd, on) { wd.setProperty(prop.VISIBLE, on) },
    setRing(p, color) {
      this.state.w.ring.setProperty(prop.MORE, { start_angle: -90, end_angle: -90 + Math.max(0, Math.min(1, p)) * 360, color })
    },

    showIdle() {
      const W = this.state.w; if (!W.top) return
      const d = describe(this.state.blocks)
      this.setText(W.top, 'TRACK PACER', C.dim)
      this.state.hint = null
      this.setText(W.phase, this.state.error || 'Tap START at the line', this.state.error ? C.red : C.pacer)
      this.setText(W.big, d.shape.length > 14 ? '' : d.shape.replace(' m', ''), C.ink)
      this.setText(W.line1, d.shape.length > 14 ? d.shape : d.pace, C.ink)
      this.setText(W.line2, d.shape.length > 14 ? `${d.pace} · ${d.total}` : d.total, C.dim)
      this.setRing(0, C.pacer)
      this.setVis(W.btnL, false); this.setVis(W.btnR, false); this.setVis(W.start, true)
      this.idleHint()
    },

    onStartTap() {
      const st = this.state
      // Workout not started yet: the pacer would run but nothing would be recorded.
      if (this.autoStartOn() && st.workoutSec === 0) {
        st.hint = 'Press GO first'
        this.setText(st.w.phase, 'Press GO first: pacer starts with it', C.rest)
        buzz('ten')
        return
      }
      this.startSession()
    },
    startSession(at) {
      const st = this.state
      st.autoDone = true
      st.runner = createRunner(st.blocks, st.settings)
      const W = st.w
      this.setVis(W.start, false); this.setVis(W.btnL, true); this.setVis(W.btnR, true)
      st.runner.start(at != null ? at : Date.now())
      this.handle(st.runner.tick(Date.now()))
      this.render()
    },
    endSession() {
      this.state.runner = null
      try { vib.stop() } catch (e) {}
      this.showIdle()
    },
    onLeft() {
      const R = this.state.runner; if (!R) return
      const now = Date.now()
      if (R.done) return this.endSession()
      if (R.paused) R.resume(now); else R.pause(now)
      this.render()
    },
    onRight() {
      const R = this.state.runner; if (!R) return
      const now = Date.now(), s = R.current()
      if (s.type === 'rep') return
      R.goNow(now)
      this.handle(R.tick(now))
      this.render()
    },

    loop() {
      const R = this.state.runner, now = Date.now()
      if (!R) return this.idleTick(now)
      if (R.done) return
      this.handle(R.tick(now))
      if (now - this.state.lastGps > 1000) {
        this.state.lastGps = now
        readDistanceM(m => { if (m != null) this.state.gpsNow = m })
      }
      this.render()
    },

    handle(events) {
      for (const ev of events) {
        if (ev.kind === 'go') this.state.gpsAt = this.state.gpsNow // distance at rep start
        if (ev.stale) continue // the page was off screen when this cue was due
        if (ev.kind === 'count') { buzz('count'); this.state.flash = { text: String(ev.k), until: Date.now() + 850 } }
        else if (ev.kind === 'mark') { buzz('mark'); this.state.flash = { text: `${ev.d}`, until: Date.now() + 1000 } }
        else if (ev.kind === 'finish') { buzz('finish'); this.state.flash = { text: `${ev.d}`, until: Date.now() + 1500 } }
        else if (ev.kind === 'go') { buzz('go'); this.state.flash = { text: 'GO', until: Date.now() + 1000 } }
        else if (ev.kind === 'ten' || ev.kind === 'ready') buzz(ev.kind)
      }
    },

    render() {
      const R = this.state.runner, W = this.state.w
      if (!R || !W.top) return
      if (R.done) {
        const d = describe(this.state.blocks)
        this.setText(W.top, 'SESSION COMPLETE', C.dim); this.setText(W.phase, 'Nice work', C.pacer)
        this.setText(W.big, 'DONE', C.pacer); this.setText(W.line1, d.shape, C.ink); this.setText(W.line2, 'Stop the workout to save it', C.dim)
        this.setRing(1, C.pacer)
        this.setVis(W.btnR, false); W.btnL.setProperty(prop.TEXT, 'Close')
        return
      }
      const v = R.view(), rep = v.rep
      const flashing = this.state.flash && Date.now() < this.state.flash.until
      W.btnL.setProperty(prop.TEXT, R.paused ? 'Resume' : 'Pause')
      if (rep) this.setText(W.top, `REP ${rep.n}/${rep.of} · ${rep.dist} m`, C.dim)
      if (v.type === 'rep') {
        this.setVis(W.btnR, false)
        this.setText(W.phase, R.paused ? 'PAUSED' : `RUN · ${fmtPace(rep.pace * 0.4)}/400`, R.paused ? C.rest : C.pacer)
        this.setText(W.big, flashing ? this.state.flash.text : fmt(v.vt), flashing ? C.pacer : C.ink)
        this.setText(W.line1, v.nextMark ? `${v.nextMark.d} m at ${fmt(v.nextMark.t, v.nextMark.t % 1 ? 1 : 0)}` : 'Finish', C.ink)
        let gps = ''
        if (this.state.gpsAt != null && this.state.gpsNow != null) {
          const diff = Math.round((this.state.gpsNow - this.state.gpsAt - v.ghost) / 10) * 10
          gps = ` · GPS ${diff >= 0 ? '+' : '−'}${Math.abs(diff)} m`
        }
        this.setText(W.line2, `Ghost ${Math.floor(v.ghost)} m${gps}`, C.dim)
        this.setRing(v.progress, C.pacer)
      } else {
        this.setVis(W.btnR, true)
        const waiting = v.waiting
        W.btnR.setProperty(prop.TEXT, waiting ? 'Start' : 'Skip')
        this.setText(W.phase, R.paused ? 'PAUSED' : v.type === 'lead' ? 'GET READY' : waiting ? 'TAP START' : 'REST', R.paused || waiting ? C.rest : C.ink)
        const rem = Math.max(0, Math.ceil(v.remaining - 1e-9))
        this.setText(W.big, flashing ? this.state.flash.text : waiting ? `+${fmt(-v.remaining)}` : fmt(rem), flashing ? C.pacer : C.ink)
        this.setText(W.line1, rep ? `Next ${rep.dist} m @ ${fmtPace(rep.pace * 0.4)}` : '', C.ink)
        this.setText(W.line2, 'Hold Pause to end', C.dim)
        this.setRing(v.progress, C.rest)
      }
    },

    onResume() { this.state.lastClockPoll = 0; if (this.state.runner) this.render() },
    onPause() {},
    onDestroy() { clearInterval(this.state.timer); try { vib.stop() } catch (e) {} },
  }),
)
