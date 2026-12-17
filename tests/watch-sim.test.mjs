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

async function boot(phone) {
  const env = await load()
  env.sim.phone = phone || null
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
