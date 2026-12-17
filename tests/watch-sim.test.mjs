/*
 * Runs the watch extension (watch/track-pacer-ext/data-widget/index.js) against stand-in
 * Zepp OS APIs on a simulated clock: taps START, then checks every buzz lands on time,
 * the screen text, Skip/Pause/End, settings pushed from the phone, and that cues missed
 * while the page was off screen do not buzz late.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const mocks = join(root, 'tests/zepp-mocks/index.js')

async function load() {
  const out = await build({
    stdin: {
      contents: `export { sim } from ${JSON.stringify(mocks)}\nimport ${JSON.stringify(join(root, 'watch/track-pacer-ext/data-widget/index.js'))}`,
      resolveDir: root, loader: 'js',
    },
    bundle: true, write: false, format: 'iife', globalName: 'Mod', platform: 'neutral',
    plugins: [{
      name: 'zepp-mocks',
      setup(b) {
        b.onResolve({ filter: /^@zos\/|^@zeppos\/zml/ }, () => ({ path: mocks }))
        b.onResolve({ filter: /shared\/pacer-core$/ }, () => ({ path: join(root, 'core/pacer-core.js') }))
      },
    }],
  })
  const timers = []
  const ctx = {
    console, JSON, Math, Promise, Error, Object, Array, String, Number, isFinite, parseFloat,
    DataWidget: def => { ctx.page = def },
    setInterval: (fn, ms) => { const t = { fn, ms, next: 0, on: true }; timers.push(t); return t },
    clearInterval: t => { if (t) t.on = false },
    Date: { now: () => ctx.Mod.sim.now },
  }
  vm.createContext(ctx)
  vm.runInContext(out.outputFiles[0].text, ctx)
  return { page: ctx.page, sim: ctx.Mod.sim, timers, ctx }
}

function harness({ page, sim, timers }) {
  const run = ms => {
    const end = sim.now + ms
    while (sim.now < end) {
      sim.now += 50
      for (const t of timers) if (t.on && sim.now >= t.next) { t.next = sim.now + t.ms; t.fn() }
    }
  }
  const W = () => page.state.w
  const text = name => W()[name].text
  return { run, W, text }
}

const NO_WU = { warmup: false, cooldown: false }

async function boot(phone, settings) {
  const env = await load()
  env.sim.phone = phone || null
  if (settings) env.sim.storage.set('settings', JSON.stringify(settings))
  env.page.onInit()
  env.page.build()
  await new Promise(r => setImmediate(r))
  return { ...env, ...harness(env) }
}

test('idle screen shows the workout; START begins a 10 s lead-in', async () => {
  const w = await boot()
  assert.equal(w.text('top'), 'TRACK PACER')
  assert.equal(w.text('big'), '12 × 400')
  assert.equal(w.W().start.visible, true)
  w.W().start.click_func()
  assert.equal(w.W().start.visible, false)
  w.run(1000)
  assert.equal(w.text('phase'), 'GET READY')
  assert.equal(w.text('top'), 'REP 1/12 · 400 m')
})

test('buzzes 5-4-3-2-1 into each 100 m mark at 2:00 per 400 m (25 s → 30 s, 55 s → 60 s …)', async () => {
  const w = await boot()
  w.W().start.click_func()
  const t0 = w.sim.now
  w.run(10_000 + 120_500)
  const rel = w.sim.buzzes.map(b => (b.at - t0 - 10_000) / 1000)
  const want = [-5, -4, -3, -2, -1, 0, 25, 26, 27, 28, 29, 30, 55, 56, 57, 58, 59, 60, 85, 86, 87, 88, 89, 90, 115, 116, 117, 118, 119, 120]
  assert.equal(rel.length, want.length)
  // every buzz within one 100 ms watch tick of its due time, never early
  rel.forEach((t, i) => assert.ok(t >= want[i] - 1e-9 && t - want[i] <= 0.1, `buzz ${i} at ${t}, due ${want[i]}`))
  assert.equal(w.text('phase'), 'REST')
})

test('screen during a rep: clock, next mark, ghost distance and GPS gap', async () => {
  const w = await boot()
  w.W().start.click_func()
  w.run(10_000)
  w.sim.distanceKm = 0.0
  w.run(18_000) // 18 s into rep 1 → ghost at 60 m
  w.sim.distanceKm = 0.05 // the runner's watch says 50 m
  w.run(1_200)
  assert.match(w.text('phase'), /^RUN · 2:00\/400$/)
  assert.equal(w.text('line1'), '100 m at 0:30')
  assert.match(w.text('line2'), /^Ghost 6\d m · GPS −10 m$/)
})

test('Skip ends the rest with a 5 s countdown; Pause freezes; hold Pause ends', async () => {
  const w = await boot()
  w.W().start.click_func()
  w.run(10_000 + 120_000 + 5_000) // 5 s into the 60 s rest
  assert.equal(w.text('phase'), 'REST')
  assert.equal(w.W().btnR.visible, true)
  w.W().btnR.click_func()
  w.run(5_200)
  assert.equal(w.text('top'), 'REP 2/12 · 400 m')
  assert.match(w.text('phase'), /^RUN/)
  w.W().btnL.click_func() // pause
  const n = w.sim.buzzes.length
  w.run(60_000)
  assert.equal(w.sim.buzzes.length, n, 'no buzzes while paused')
  assert.equal(w.text('phase'), 'PAUSED')
  w.W().btnL.click_func() // resume
  w.W().btnL.longpress_func() // end
  assert.equal(w.W().start.visible, true)
  assert.equal(w.text('top'), 'TRACK PACER')
})

test('workout from the phone: code and settings arrive and are kept for next time', async () => {
  const w = await boot({ code: '1x400@2:00r1:00, 2x1200@2:00r2:00', settings: { countLen: 3, cueEvery: 200, restMode: 'auto', leadIn: 10 } })
  assert.equal(w.sim.requests.map(r => r.method).join(), 'GET_WORKOUT')
  assert.equal(w.text('big'), '400 · 2×1200')
  assert.equal(w.text('line1'), '@ 2:00 per 400 m')
  assert.equal(w.sim.storage.get('workoutCode'), '1x400@2:00r1:00, 2x1200@2:00r2:00')
  w.page.onCall({ method: 'WORKOUT', params: { code: '6x800@1:55r2:00', settings: null } })
  assert.equal(w.text('big'), '6 × 800')
  // 3-second countdown into every 200 m: first rep 200 m mark at 57.5 s at 1:55/400
  w.W().start.click_func()
  const t0 = w.sim.now
  w.run(10_000 + 58_000)
  const rel = w.sim.buzzes.map(b => (b.at - t0 - 10_000) / 1000).filter(t => t >= 0.5)
  const want = [54.5, 55.5, 56.5, 57.5]
  assert.equal(rel.length, want.length)
  rel.forEach((t, i) => assert.ok(t >= want[i] - 1e-9 && t - want[i] <= 0.1, `buzz at ${t}, due ${want[i]}`))
})

test('a bad code from the phone is ignored', async () => {
  const w = await boot({ code: 'banana' })
  assert.equal(w.text('big'), '12 × 400')
})

test('cues missed while the page was off screen are not buzzed late', async () => {
  const w = await boot()
  w.W().start.click_func()
  w.run(10_000 + 20_000)
  const n = w.sim.buzzes.length
  // page loses focus: Zepp OS stops its timers for 20 s
  w.timers.forEach(t => (t.on = false))
  w.sim.now += 20_000
  w.timers.forEach(t => { t.on = true; t.next = 0 })
  w.run(200)
  assert.equal(w.sim.buzzes.length, n, 'the 25-29 s counts and 30 s mark are skipped, not buzzed at 40 s')
  w.run(15_000) // next cue: 55 s count
  assert.ok(w.sim.buzzes.length > n)
})

test('starts by itself when the workout starts (GO), timed from the workout clock', async () => {
  const w = await boot(null, NO_WU)
  w.run(3000)
  assert.equal(w.text('phase'), 'Press GO: pacer starts with it')
  w.sim.workoutStartedAt = w.sim.now + 37 // GO pressed between ticks
  const go = w.sim.workoutStartedAt
  w.run(4000)
  assert.equal(w.W().start.visible, false, 'pacer running')
  w.run(10_000 + 30_200 - 4000)
  const rel = w.sim.buzzes.map(b => (b.at - go - 10_000) / 1000)
  const want = [-5, -4, -3, -2, -1, 0, 25, 26, 27, 28, 29, 30]
  assert.equal(rel.length, want.length)
  rel.forEach((t, i) => assert.ok(Math.abs(t - want[i]) <= 0.15, `buzz ${i} at ${t}, due ${want[i]}`))
})

test('joins a workout started while the page was off screen, without late buzzes', async () => {
  const w = await boot(null, NO_WU)
  w.timers.forEach(t => (t.on = false))
  w.sim.workoutStartedAt = w.sim.now
  w.sim.now += 13_000 // page shown 13 s after GO: lead-in over, 3 s into rep 1
  w.timers.forEach(t => { t.on = true; t.next = 0 })
  w.run(2500)
  assert.equal(w.text('top'), 'REP 1/12 · 400 m')
  assert.match(w.text('phase'), /^RUN/)
  assert.equal(w.sim.buzzes.length, 0, 'missed lead-in cues are not buzzed')
})

test('a workout running for over a minute (warm-up) waits for START', async () => {
  const w = await boot(null, NO_WU)
  w.sim.workoutStartedAt = w.sim.now - 600_000
  w.run(3000)
  assert.equal(w.W().start.visible, true)
  assert.equal(w.text('phase'), 'Tap START at the line')
  w.W().start.click_func()
  w.run(1000)
  assert.equal(w.text('phase'), 'GET READY')
})

test('auto-start can be turned off from the phone', async () => {
  const w = await boot({ code: '12x400@2:00r1:00', settings: { autoStart: false } })
  w.sim.workoutStartedAt = w.sim.now
  w.run(5000)
  assert.equal(w.W().start.visible, true)
})

test('tapping START before GO asks for GO instead of running unrecorded', async () => {
  const w = await boot(null, NO_WU)
  w.run(1000)
  w.W().start.click_func()
  assert.equal(w.W().start.visible, true)
  assert.match(w.text('phase'), /^Press GO first/)
  w.sim.workoutStartedAt = w.sim.now
  w.run(3000)
  assert.equal(w.W().start.visible, false)
})

/* ---------- 0.3: watch pause / resume drive the pacer ---------- */
const relBuzz = (w, from) => w.sim.buzzes.filter(b => b.at >= from).map(b => (b.at - from) / 1000)
const near = (got, want, tol = 0.15) => {
  assert.equal(got.length, want.length, `got ${got.map(t => t.toFixed(2))} want ${want}`)
  got.forEach((t, i) => assert.ok(Math.abs(t - want[i]) <= tol, `buzz ${i} at ${t.toFixed(2)}, due ${want[i]}`))
}
async function warmedUp(settings) {
  const w = await boot(null, settings)
  w.run(1000)
  assert.equal(w.text('phase'), 'Press GO to start (warm-up)')
  w.sim.workoutStartedAt = w.sim.now
  w.run(300_000) // 5 min warm-up
  assert.equal(w.text('top'), 'WARM-UP')
  assert.equal(w.text('big'), '5:00')
  assert.equal(w.sim.buzzes.length, 0)
  return w
}

test('GO starts the warm-up; pause then resume gives 3-2-1-GO into rep 1, on time', async () => {
  const w = await warmedUp()
  w.sim.pauseWorkout(); w.run(20_000)
  assert.equal(w.text('top'), 'WARM-UP')
  assert.match(w.text('phase'), /^PAUSED/)
  w.sim.resumeWorkout()
  const r = w.sim.now
  w.run(1500) // resume is seen within ~1 s
  const seen = w.sim.buzzes[0].at
  assert.ok(seen - r <= 1100, 'resume noticed within about a second')
  w.run(34_000)
  // 3-2-1 then GO, then rep 1: counts 25-29 s and 100 m at 30 s after GO
  near(relBuzz(w, seen), [0, 1, 2, 3, 28, 29, 30, 31, 32, 33])
  assert.equal(w.text('top'), 'REP 1/12 · 400 m')
})

test('tapping START in the warm-up gives the 10 s get-ready instead', async () => {
  const w = await warmedUp()
  w.W().start.click_func()
  const t = w.sim.now
  w.run(10_500)
  near(relBuzz(w, t), [5, 6, 7, 8, 9, 10], 0.2)
  assert.match(w.text('phase'), /^RUN/)
})

test('pausing the workout in a rep pauses the pacer; resuming carries on', async () => {
  const w = await warmedUp()
  w.W().start.click_func()
  const go = w.sim.now + 10_000
  w.run(10_000 + 20_000) // 20 s into rep 1
  const p0 = w.sim.now
  w.sim.pauseWorkout(); w.run(1500)
  assert.equal(w.text('phase'), 'PAUSED')
  const n = w.sim.buzzes.length
  w.run(10_000)
  assert.equal(w.sim.buzzes.length, n, 'no cues while paused')
  const paused = (w.sim.now - p0) / 1000
  w.sim.resumeWorkout(); w.run(12_000)
  // the 100 m mark (30 s of running) comes exactly as late as the workout was paused
  const mark = w.sim.buzzes.filter(b => b.at > go + 20_000)[5]
  const late = (mark.at - go) / 1000 - 30
  assert.ok(Math.abs(late - paused) <= 0.15, `mark ${late.toFixed(2)} s late, paused ${paused} s`)
})

test('pausing in a rest: nothing recorded, rest counts on; resuming early = 3-2-1-GO', async () => {
  const w = await warmedUp()
  w.W().start.click_func()
  w.run(10_000 + 120_000 + 1_000) // 1 s into the 60 s rest
  assert.equal(w.text('phase'), 'REST')
  w.sim.pauseWorkout(); w.run(39_000) // 40 s into rest, workout paused
  assert.equal(w.text('phase'), 'REST · resume = go')
  assert.match(w.text('big'), /^0:2[01]$/)
  w.sim.resumeWorkout()
  w.run(1200)
  const seen = w.sim.buzzes[w.sim.buzzes.length - 1].at
  w.run(4000)
  near(relBuzz(w, seen), [0, 1, 2, 3])
  assert.equal(w.text('top'), 'REP 2/12 · 400 m')
  assert.match(w.text('phase'), /^RUN/)
})

test('rest runs out while paused: countdown, then "ready", then it waits for resume', async () => {
  const w = await warmedUp()
  w.W().start.click_func()
  w.run(10_000 + 120_000 + 1_000)
  w.sim.pauseWorkout()
  const restEnd = w.sim.now - 1_000 + 60_000
  w.run(59_000 + 30_000) // 30 s past the end of the rest
  near(relBuzz(w, restEnd - 10_500), [0.5, 5.5, 6.5, 7.5, 8.5, 9.5, 10.5], 0.2) // ten, 5-4-3-2-1, ready
  assert.equal(w.text('phase'), 'RESUME TO START')
  assert.equal(w.text('big'), '+0:30')
  w.sim.resumeWorkout(); w.run(1200)
  const seen = w.sim.buzzes[w.sim.buzzes.length - 1].at
  w.run(4000)
  near(relBuzz(w, seen), [0, 1, 2, 3])
  assert.equal(w.text('top'), 'REP 2/12 · 400 m')
})

test('workout running through the rest: the usual countdown into the next rep', async () => {
  const w = await warmedUp()
  w.W().start.click_func()
  const restStart = w.sim.now + 10_000 + 120_000
  w.run(10_000 + 120_000 + 60_500)
  near(relBuzz(w, restStart + 49_000), [1, 6, 7, 8, 9, 10, 11], 0.2) // ten at 50, counts 55-59, go 60
  assert.equal(w.text('top'), 'REP 2/12 · 400 m')
})

test('after the last rep: pause, resume for cool-down', async () => {
  const w = await boot({ code: '1x200@2:00r1:00', settings: {} })
  w.sim.workoutStartedAt = w.sim.now
  w.run(60_000)
  w.W().start.click_func()
  w.run(10_000 + 60_500)
  assert.equal(w.text('top'), 'INTERVALS DONE')
  assert.equal(w.text('phase'), 'Pause, resume for cool-down')
  w.sim.pauseWorkout(); w.run(5000); w.sim.resumeWorkout(); w.run(1500)
  assert.equal(w.text('top'), 'COOL-DOWN')
  w.run(60_000)
  assert.match(w.text('big'), /^1:0\d$/)
  w.W().btnL.click_func()
  assert.equal(w.text('top'), 'TRACK PACER')
})

test('cool-down off: the session simply ends', async () => {
  const w = await boot(null, { cooldown: false })
  w.sim.workoutStartedAt = w.sim.now
  w.run(3000)
  assert.equal(w.text('top'), 'WARM-UP')
  w.W().start.click_func()
  w.run(10_000 + 12 * 120_000 + 11 * 60_000 + 1000)
  assert.equal(w.text('phase'), 'Nice work')
})

/* ---------- pauses while the page is frozen (the watch shows its own pause screen) ---------- */
function frozenPause(w, ms, backAfterResume = 300) {
  w.timers.forEach(t => (t.on = false))
  w.sim.pauseWorkout()
  w.sim.now += ms
  w.sim.resumeWorkout()
  w.sim.now += backAfterResume // the watch returns to our page a moment after resuming
  w.timers.forEach(t => { t.on = true; t.next = 0 })
}

test('frozen pause in the warm-up: resume gives 3-2-1-GO into rep 1', async () => {
  const w = await warmedUp()
  assert.match(w.text('line2'), /^Workout (4:59|5:00) · paused 0:00$/)
  frozenPause(w, 20_000)
  const back = w.sim.now
  w.run(1500)
  const first = w.sim.buzzes[0].at
  assert.ok(first - back <= 1100, 'noticed within about a second of coming back')
  w.run(4000)
  near(relBuzz(w, first), [0, 1, 2, 3])
  assert.equal(w.text('top'), 'REP 1/12 · 400 m')
})

test('frozen pause in a rep: the pacer picks up exactly where it stopped', async () => {
  const w = await warmedUp()
  w.W().start.click_func()
  const go = w.sim.now + 10_000
  w.run(10_000 + 20_000) // 20 s into rep 1
  const n = w.sim.buzzes.length
  frozenPause(w, 15_000, 400)
  w.run(1000)
  assert.equal(w.sim.buzzes.length, n, 'no burst of missed cues')
  w.run(15_000)
  const mark = w.sim.buzzes.filter(b => b.at > go + 20_000)[5]
  const late = (mark.at - go) / 1000 - 30
  assert.ok(Math.abs(late - 15) <= 0.15, `mark ${late.toFixed(2)} s late, paused 15 s`)
})

test('frozen pause in a rest, resumed early: 3-2-1-GO into the next rep', async () => {
  const w = await warmedUp()
  w.W().start.click_func()
  w.run(10_000 + 120_000 + 2_000)
  const n = w.sim.buzzes.length
  frozenPause(w, 30_000)
  const back = w.sim.now
  w.run(5300)
  const first = w.sim.buzzes[n].at
  assert.ok(first - back <= 1100)
  near(relBuzz(w, first), [0, 1, 2, 3])
  assert.equal(w.text('top'), 'REP 2/12 · 400 m')
  assert.match(w.text('phase'), /^RUN/)
})

test('frozen pause that outlasts the rest: no late burst, then 3-2-1-GO on resume', async () => {
  const w = await warmedUp()
  w.W().start.click_func()
  w.run(10_000 + 120_000 + 2_000)
  const n = w.sim.buzzes.length
  frozenPause(w, 90_000)
  w.run(5300)
  const fresh = w.sim.buzzes.slice(n)
  near(fresh.map(b => (b.at - fresh[0].at) / 1000), [0, 1, 2, 3]) // just 3-2-1-GO, no missed rest cues
  assert.equal(w.text('top'), 'REP 2/12 · 400 m')
})

test('swiping to another page without pausing is not mistaken for a pause', async () => {
  const w = await warmedUp()
  w.W().start.click_func()
  w.run(10_000 + 5_000)
  w.timers.forEach(t => (t.on = false))
  w.sim.now += 7_300
  w.timers.forEach(t => { t.on = true; t.next = 0 })
  w.run(20_000)
  // 100 m mark still at 30 s after GO
  const go = w.sim.buzzes.find(b => b.pattern.length === 1 && b.pattern[0].duration === 800).at
  const mark = w.sim.buzzes.filter(b => b.at > go + 20_000)[5]
  assert.ok(Math.abs((mark.at - go) / 1000 - 30) <= 0.15)
})
