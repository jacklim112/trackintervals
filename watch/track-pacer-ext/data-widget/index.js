/*
 * Track Pacer workout extension (Zepp OS 3.6+, e.g. Amazfit Balance).
 *
 * Runs as a page inside the watch's own workout (Outdoor Run), so the watch keeps
 * recording GPS and heart rate and Zepp still syncs the run to Strava.
 * Tap START at the line: it counts you in, then buzzes 5-4-3-2-1 into every
 * 100 m mark at your target pace, through every rep and rest.
 *
 * An extension can't see the watch buttons, laps or training-template steps, only the
 * workout clock. So the pacer follows the workout's pause / resume:
 *   GO            -> warm-up (or the get-ready countdown if warm-up is off)
 *   pause, resume -> warm-up over: 3-2-1-GO into rep 1
 *   pause in a rep -> pacer pauses; resume -> it carries on
 *   pause in a rest -> nothing is recorded, the rest still counts down;
 *                     resume -> 3-2-1-GO into the next rep (early resume = skip the rest);
 *                     rest over while paused -> "ready" buzz, waits for resume
 *   after the last rep: pause, resume (or tap) -> cool-down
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
// Without warm-up: join the workout automatically only if it started this recently.
const AUTO_JOIN_MAX_S = 60
const GO_COUNT = 3 // countdown after a resume (a resume is only seen up to ~1 s late)
const PAUSED_AFTER_MS = 1300 // workout clock not ticking this long = paused

/* Watches the workout's net clock and reports start / pause / resume.
   Pausing usually takes the watch to its own pause screen, and Zepp freezes this page
   while it is not showing, so a pause is often not seen while it happens. It is still
   caught afterwards: the workout clock is then behind real time by the length of the
   pause (on.gap). */
function createWorkoutMonitor(on) {
  const M = { sec: null, lastTickAt: 0, paused: false, started: false, busy: false, lastPoll: 0, firstAt: 0, lastReadAt: 0, refine: null, goAt: null }
  M.poll = now => {
    if (M.busy || now - M.lastPoll < 100) return
    M.lastPoll = now; M.busy = true
    readWorkoutSec(sec => { M.busy = false; M.update(sec, Date.now()) })
  }
  M.update = (sec, t) => {
    if (sec == null) return
    const prev = M.sec, readGap = t - M.lastReadAt
    M.sec = sec; M.lastReadAt = t
    if (sec <= 0) { M.started = false; M.paused = false; return }
    if (prev == null || prev <= 0) {
      // first sight of a running clock; wait for it to tick so the start is exact
      if (!M.started) { M.started = 'pending'; M.firstAt = t; M.lastTickAt = t }
      if (prev === 0 && sec > 0) { M.started = true; M.lastTickAt = t; M.goAt = t - sec * 1000; on.start(M.goAt, sec) }
      return
    }
    if (sec !== prev) {
      if (M.started === 'pending') { M.started = true; M.lastTickAt = t; M.goAt = t - sec * 1000; on.start(M.goAt, sec); return }
      const precise = readGap <= 250 // we saw this tick happen (to within one poll)
      if (M.started === true && !M.paused) {
        const unseen = (t - M.lastTickAt) - (sec - prev) * 1000
        if (unseen > PAUSED_AFTER_MS) {
          // the clock stood still while we weren't watching: a pause that has already ended
          const approx = Math.max(0, unseen - (precise ? 0 : 500))
          M.refine = precise ? null : { from: M.lastTickAt, prevSec: prev, approx, until: t + 5000 }
          M.lastTickAt = t
          on.gap(approx, t)
          return
        }
      }
      if (M.refine && precise) {
        const exact = (t - M.refine.from) - (sec - M.refine.prevSec) * 1000
        on.gapRefine(exact - M.refine.approx)
        M.refine = null
      } else if (M.refine && t > M.refine.until) M.refine = null
      M.lastTickAt = t
      if (M.paused) { on.resume(t); M.paused = false }
      return
    }
    if (M.started === 'pending' && t - M.firstAt > 1500) { M.started = true; M.paused = true; on.start(t - sec * 1000, sec); return }
    if (M.started === true && !M.paused && t - M.lastTickAt > PAUSED_AFTER_MS) {
      M.paused = true
      // Date the pause to the next tick that never came. A resume is likewise seen at the
      // next tick, so the pacer stops for exactly as long as the workout did.
      on.pause(t, M.lastTickAt + 1000)
    }
  }
  M.running = () => M.started === true && !M.paused
  M.pausedTotal = now => (M.goAt == null || M.sec == null ? null : Math.max(0, (M.lastTickAt - M.goAt) / 1000 - M.sec))
  return M
}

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
      phase: 'idle', // idle | warmup | intervals | cdPrompt | cooldown | done
      phaseAt: 0, autoDone: false, wPaused: false, hint: null, flash: null, mon: null,
    },

    onInit() {
      this.applyConfig(loadConfig())
      this.state.mon = createWorkoutMonitor({
        start: (at, sec) => this.onWorkoutStart(at, sec),
        pause: (now, at) => this.onWorkoutPause(now, at),
        resume: now => this.onWorkoutResume(now),
        gap: (ms, now) => this.onWorkoutGap(ms, now),
        gapRefine: delta => this.onGapRefine(delta),
      })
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
      if (this.state.phase !== 'idle') return // never swap mid-session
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
    opt(k) { return this.state.settings[k] !== false }, // autoStart, warmup, cooldown: on unless turned off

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

    setText(wd, text, color) { const o = { text }; if (color != null) o.color = color; wd.setProperty(prop.MORE, o) },
    setVis(wd, on) { wd.setProperty(prop.VISIBLE, on) },
    setRing(p, color) {
      this.state.w.ring.setProperty(prop.MORE, { start_angle: -90, end_angle: -90 + Math.max(0, Math.min(1, p)) * 360, color })
    },
    buttons(mode, startLabel) { // 'start' | 'run' | 'none'
      const W = this.state.w
      this.setVis(W.start, mode === 'start'); this.setVis(W.btnL, mode === 'run'); this.setVis(W.btnR, mode === 'run')
      if (startLabel) W.start.setProperty(prop.TEXT, startLabel)
    },
    setPhase(p) { this.state.phase = p; this.state.phaseAt = Date.now(); this.state.hint = null },

    showIdle() {
      const W = this.state.w; if (!W.top) return
      const d = describe(this.state.blocks)
      this.state.hint = null
      this.setText(W.top, 'TRACK PACER', C.dim)
      this.setText(W.phase, this.state.error || 'Tap START at the line', this.state.error ? C.red : C.pacer)
      this.setText(W.big, d.shape.length > 14 ? '' : d.shape.replace(' m', ''), C.ink)
      this.setText(W.line1, d.shape.length > 14 ? d.shape : d.pace, C.ink)
      this.setText(W.line2, d.shape.length > 14 ? `${d.pace} · ${d.total}` : d.total, C.dim)
      this.setRing(0, C.pacer)
      this.buttons('start', 'START')
      this.idleHint()
    },
    idleHint() {
      const st = this.state, W = st.w
      if (st.phase !== 'idle' || !W.phase || st.error) return
      const m = st.mon, running = m && m.sec != null && m.sec > 0
      const msg = !this.opt('autoStart') || running ? 'Tap START at the line'
        : this.opt('warmup') ? 'Press GO to start (warm-up)' : 'Press GO: pacer starts with it'
      if (msg !== st.hint) { st.hint = msg; this.setText(W.phase, msg, C.pacer) }
    },

    /* ---------- workout clock events ---------- */
    onWorkoutStart(at, sec) {
      const st = this.state
      if (st.phase !== 'idle' || st.autoDone || !this.opt('autoStart')) return this.idleHint()
      st.autoDone = true
      if (this.opt('warmup')) { this.setPhase('warmup'); st.phaseAt = at; this.render(); return }
      if (sec > AUTO_JOIN_MAX_S) return this.idleHint()
      this.startIntervals(at)
    },
    onWorkoutPause(now, at) {
      const st = this.state, R = st.runner
      st.wPaused = true
      if (st.phase !== 'intervals' || !R || R.done) return
      const s = R.current()
      if (s.type !== 'rest' && !R.paused) { R.pause(now, at); st.pausedByWorkout = true; this.render() }
    },
    onWorkoutResume(now) {
      const st = this.state, R = st.runner
      if (st.phase === 'warmup') { this.startIntervals(now, GO_COUNT) }
      else if (st.phase === 'cdPrompt') { this.startCooldown() }
      else if (st.phase === 'intervals' && R && !R.done) {
        const s = R.current()
        if (s.type === 'rest') { R.goNow(now, GO_COUNT) } // before wPaused clears, so a held rest stays held until forced
        else if (R.paused && st.pausedByWorkout) { R.resume(now); st.pausedByWorkout = false }
      }
      st.wPaused = false
      if (R) this.handle(R.tick(now))
      this.render()
    },

    // A pause that ended while this page was frozen (the watch showed its pause screen).
    onWorkoutGap(ms, now) {
      const st = this.state, R = st.runner
      st.gapShift = null
      if (st.phase === 'warmup') return this.startIntervals(now, GO_COUNT)
      if (st.phase === 'cdPrompt') return this.startCooldown()
      if (st.phase !== 'intervals' || !R || R.done) return
      const s = R.current()
      if (s.type === 'rest') {
        st.wPaused = true // rest kept counting; if it ran out, it is held, not started
        this.handle(R.tick(now))
        if (R.current().type === 'rest') R.goNow(now, GO_COUNT)
        st.wPaused = false
      } else if (!R.paused) {
        R.skipTime(ms) // the pacer stops for as long as the workout did
        st.gapShift = ms
      }
      this.handle(R.tick(now))
      this.render()
    },
    onGapRefine(delta) {
      const st = this.state, R = st.runner
      if (st.gapShift != null && R && !R.done && R.current().type !== 'rest') R.skipTime(delta)
      st.gapShift = null
    },

    /* ---------- session ---------- */
    startIntervals(at, goIn) {
      const st = this.state
      st.autoDone = true
      st.runner = createRunner(st.blocks, st.settings)
      st.runner.hold = () => st.wPaused
      this.setPhase('intervals')
      st.runner.start(at != null ? at : Date.now())
      const now = Date.now()
      if (goIn) st.runner.goNow(now, goIn)
      this.handle(st.runner.tick(now))
      this.render()
    },
    startCooldown() { this.setPhase('cooldown'); buzz('go'); this.render() },
    endSession() {
      const st = this.state
      st.runner = null
      this.setPhase('idle')
      try { vib.stop() } catch (e) {}
      this.showIdle()
    },
    onStartTap() {
      const st = this.state, m = st.mon
      if (st.phase === 'warmup') return this.startIntervals()
      if (st.phase === 'cdPrompt') return this.startCooldown()
      // Workout not started yet: the pacer would run but nothing would be recorded.
      if (this.opt('autoStart') && m && m.sec === 0) {
        st.hint = 'Press GO first'
        this.setText(st.w.phase, 'Press GO first', C.rest)
        buzz('ten')
        return
      }
      this.startIntervals()
    },
    onLeft() {
      const st = this.state, R = st.runner
      if (st.phase === 'cooldown' || st.phase === 'done') return this.endSession()
      if (!R) return
      const now = Date.now()
      if (R.paused) { R.resume(now); st.pausedByWorkout = false } else R.pause(now)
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
      const st = this.state, now = Date.now()
      // after the page was frozen, wait for a fresh workout-clock reading before moving the pacer
      if (st.lastLoop && now - st.lastLoop > 1000) st.frozeAt = now
      st.lastLoop = now
      if (st.mon) st.mon.poll(now)
      if (st.phase === 'idle') return this.idleHint()
      const R = st.runner
      const clockFresh = !st.frozeAt || !st.mon || st.mon.lastReadAt >= st.frozeAt
      if (st.phase === 'intervals' && R && clockFresh) {
        this.handle(R.tick(now))
        if (now - st.lastGps > 1000) {
          st.lastGps = now
          readDistanceM(m => { if (m != null) st.gpsNow = m })
        }
        if (R.done) {
          if (this.opt('cooldown')) { this.setPhase('cdPrompt') } else this.setPhase('done')
        }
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
      const st = this.state, R = st.runner, W = st.w
      if (!W.top || st.phase === 'idle') return
      const now = Date.now(), since = Math.max(0, (now - st.phaseAt) / 1000)
      const d = describe(st.blocks)
      if (st.phase === 'warmup') {
        this.setText(W.top, 'WARM-UP', C.dim)
        this.setText(W.phase, st.wPaused ? 'PAUSED: resume to start' : 'Then pause, resume at the line', st.wPaused ? C.rest : C.pacer)
        this.setText(W.big, fmt(since), C.ink)
        this.setText(W.line1, `Next ${d.shape}`, C.ink)
        const pt = st.mon && st.mon.pausedTotal(now)
        this.setText(W.line2, pt == null ? d.pace : `Workout ${fmt(st.mon.sec)} · paused ${fmt(pt)}`, C.dim)
        this.setRing(0, C.pacer)
        this.buttons('start', 'START')
        return
      }
      if (st.phase === 'cdPrompt' || st.phase === 'done') {
        this.setText(W.top, 'INTERVALS DONE', C.dim)
        this.setText(W.phase, st.phase === 'cdPrompt' ? (st.wPaused ? 'Resume for cool-down' : 'Pause, resume for cool-down') : 'Nice work', st.phase === 'cdPrompt' ? C.rest : C.pacer)
        this.setText(W.big, 'DONE', C.pacer); this.setText(W.line1, d.shape, C.ink)
        this.setText(W.line2, 'Stop the workout to save it', C.dim)
        this.setRing(1, C.pacer)
        if (st.phase === 'cdPrompt') this.buttons('start', 'COOL-DOWN')
        else { this.buttons('run'); this.setVis(W.btnR, false); W.btnL.setProperty(prop.TEXT, 'Close') }
        return
      }
      if (st.phase === 'cooldown') {
        this.setText(W.top, 'COOL-DOWN', C.dim)
        this.setText(W.phase, 'Easy running', C.pacer)
        this.setText(W.big, fmt(since), C.ink)
        this.setText(W.line1, `${d.shape} done`, C.ink)
        this.setText(W.line2, 'Stop the workout to save it', C.dim)
        this.setRing(1, C.pacer)
        this.buttons('run'); this.setVis(W.btnR, false); W.btnL.setProperty(prop.TEXT, 'End')
        return
      }
      if (!R) return
      this.buttons('run')
      const v = R.view(), rep = v.rep
      const flashing = st.flash && now < st.flash.until
      W.btnL.setProperty(prop.TEXT, R.paused ? 'Resume' : 'Pause')
      if (rep) this.setText(W.top, `REP ${rep.n}/${rep.of} · ${rep.dist} m`, C.dim)
      if (v.type === 'rep') {
        this.setVis(W.btnR, false)
        this.setText(W.phase, R.paused ? 'PAUSED' : `RUN · ${fmtPace(rep.pace * 0.4)}/400`, R.paused ? C.rest : C.pacer)
        this.setText(W.big, flashing ? st.flash.text : fmt(v.vt), flashing ? C.pacer : C.ink)
        this.setText(W.line1, v.nextMark ? `${v.nextMark.d} m at ${fmt(v.nextMark.t, v.nextMark.t % 1 ? 1 : 0)}` : 'Finish', C.ink)
        let gps = ''
        if (st.gpsAt != null && st.gpsNow != null) {
          const diff = Math.round((st.gpsNow - st.gpsAt - v.ghost) / 10) * 10
          gps = ` · GPS ${diff >= 0 ? '+' : '−'}${Math.abs(diff)} m`
        }
        this.setText(W.line2, `Ghost ${Math.floor(v.ghost)} m${gps}`, C.dim)
        this.setRing(v.progress, C.pacer)
      } else {
        this.setVis(W.btnR, true)
        const waiting = v.waiting
        W.btnR.setProperty(prop.TEXT, waiting ? 'Start' : 'Skip')
        const phase = R.paused ? 'PAUSED' : v.type === 'lead' ? 'GET READY'
          : waiting ? (st.wPaused ? 'RESUME TO START' : 'TAP START') : st.wPaused ? 'REST · resume = go' : 'REST'
        this.setText(W.phase, phase, R.paused || waiting ? C.rest : C.ink)
        const rem = Math.max(0, Math.ceil(v.remaining - 1e-9))
        this.setText(W.big, flashing ? st.flash.text : waiting ? `+${fmt(-v.remaining)}` : fmt(rem), flashing ? C.pacer : C.ink)
        this.setText(W.line1, rep ? `Next ${rep.dist} m @ ${fmtPace(rep.pace * 0.4)}` : '', C.ink)
        this.setText(W.line2, 'Hold Pause to end', C.dim)
        this.setRing(v.progress, C.rest)
      }
    },

    onResume() { if (this.state.mon) this.state.mon.lastPoll = 0; this.render() },
    onPause() {},
    onDestroy() { clearInterval(this.state.timer); try { vib.stop() } catch (e) {} },
  }),
)
