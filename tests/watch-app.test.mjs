/*
 * Runs the standalone watch app (watch/track-pacer-app) against stand-in Zepp OS APIs on a
 * simulated clock: the watch's own buttons, warm-up -> 3-2-1-GO -> reps -> rests -> cool-down,
 * GPS + heart-rate recording (no positions while standing in rests), sending the run to the
 * phone side service in chunks, and carrying on after the app is closed and reopened.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { unpackRun, lapStats, snapToTrack, laneLap } from '../core/run-file.js'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const mocks = join(root, 'tests/zepp-mocks/index.js')
const APP = join(root, 'watch/track-pacer-app')

const bundles = {}
async function bundle(entry) {
  if (!bundles[entry]) {
    const out = await build({
      stdin: { contents: `export { sim } from ${JSON.stringify(mocks)}\nimport ${JSON.stringify(entry)}`, resolveDir: root, loader: 'js' },
      bundle: true, write: false, format: 'iife', globalName: 'Mod', platform: 'neutral',
      plugins: [{
        name: 'zepp-mocks',
        setup(b) {
          b.onResolve({ filter: /^@zos\/|^@zeppos\/zml/ }, () => ({ path: mocks }))
          b.onResolve({ filter: /shared\/(pacer-core|run-file)$/ }, a => ({ path: join(root, 'core', a.path.split('/').pop() + '.js') }))
        },
      }],
    })
    bundles[entry] = out.outputFiles[0].text
  }
  return bundles[entry]
}
async function load(entry, clock) {
  const timers = []
  const ctx = {
    console, JSON, Math, Promise, Error, Object, Array, String, Number, isFinite, parseFloat,
    Page: def => { ctx.def = def }, AppSideService: def => { ctx.def = def },
    setInterval: (fn, ms) => { const t = { fn, ms, next: 0, on: true }; timers.push(t); return t },
    clearInterval: t => { if (t) t.on = false },
    Date: { now: () => clock.now },
  }
  vm.createContext(ctx)
  vm.runInContext(await bundle(entry), ctx)
  return { def: ctx.def, sim: ctx.Mod.sim, timers }
}

/* A lap of lane 2 near a real stadium, as GPS would report it (positions in degrees). */
const C = [1.3048, 103.7732], STR = 84.39, R2 = 36.5 + 1.22 + 0.2, LAP2 = 2 * STR + 2 * Math.PI * R2
const toLatLon = (x, y) => [C[0] + y / 111_320, C[1] + x / (111_320 * Math.cos(C[0] * Math.PI / 180))]
function lane2(d) {
  d = ((d % LAP2) + LAP2) % LAP2
  const B = Math.PI * R2
  if (d < B) { const a = -Math.PI / 2 + d / R2; return toLatLon(STR / 2 + R2 * Math.cos(a), R2 * Math.sin(a)) }
  d -= B; if (d < STR) return toLatLon(STR / 2 - d, R2)
  d -= STR; if (d < B) { const a = Math.PI / 2 + d / R2; return toLatLon(-STR / 2 + R2 * Math.cos(a), R2 * Math.sin(a)) }
  d -= B; return toLatLon(-STR / 2 + d, -R2)
}

async function boot({ settings = {}, code = '2x400@2:00r1:00', phone = true, carry } = {}) {
  const clock = { now: carry ? carry.clock.now : 1_700_000_000_000 }
  const page = await load(join(APP, 'page/index.js'), clock)
  const side = await load(join(APP, 'app-side/index.js'), clock)
  const sim = page.sim
  if (carry) { sim.storage = carry.sim.storage; sim.files = carry.sim.files; side.sim.settings = carry.sideSim.settings }
  else { sim.storage.set('workoutCode', code); sim.storage.set('settings', JSON.stringify(settings)) }
  side.sim.settings.set('workoutCode', code)
  side.sim.settings.set('settings', JSON.stringify(settings))
  const w = { clock, page: page.def, sim, side: side.def, sideSim: side.sim, phoneOn: phone, gpsFn: () => null, hr: 150 }
  side.def.onInit()
  sim.onRequest = req => new Promise((ok, bad) => {
    if (!w.phoneOn) return bad(new Error('no phone'))
    const copy = JSON.parse(JSON.stringify(req)) // crosses Bluetooth as JSON
    side.def.onRequest(copy, (err, data) => (err ? bad(new Error(err)) : ok(JSON.parse(JSON.stringify(data)))))
  })
  w.page.onInit()
  w.page.build()
  await flush()
  let lastGeo = 0
  w.run = ms => {
    const end = clock.now + ms
    while (clock.now < end) {
      clock.now += 50; sim.now = clock.now
      if (clock.now - lastGeo >= 1000) {
        lastGeo = clock.now
        sim.gps = w.gpsFn(clock.now); sim.hr = w.hr
        for (const cb of sim.geoCbs) cb()
      }
      for (const t of page.timers) if (t.on && clock.now >= t.next) { t.next = clock.now + t.ms; t.fn() }
    }
  }
  w.press = (key, ev = 'click') => sim.keyCb(key, ev)
  w.text = name => w.page.state.w[name].text
  w.buzzKinds = since => sim.buzzes.filter(b => b.at >= since).map(b => [b.at - since, JSON.stringify(b.pattern)])
  return w
}
const flush = async () => { for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r)) }
const GO = JSON.stringify([{ type: 9, duration: 800 }]), COUNT = JSON.stringify([{ type: 2 }])

test('idle: bottom button starts; top button keeps its normal job', async () => {
  const w = await boot()
  assert.equal(w.text('top'), 'TRACK PACER')
  assert.equal(w.text('big'), '2 × 400')
  assert.equal(w.press('UP'), false, 'top button not taken while idle')
  assert.equal(w.press('DOWN'), true)
  assert.equal(w.page.state.phase, 'warmup')
  assert.equal(w.text('top'), 'WARM-UP')
  assert.ok(w.sim.screen.bright > 1e9 && w.sim.screen.wrist === 'kept on', 'screen kept on')
})

test('full session: warm-up, 3-2-1-GO, reps, skipped rest, cool-down, run sent to the phone', async () => {
  const w = await boot({ settings: { lane: 2 } })
  w.hr = 120
  w.gpsFn = now => toLatLon(150, 0) // warm-up jog off the track at first
  w.press('DOWN')
  w.run(30_000)
  // pause the warm-up for 10 s, then resume
  w.press('UP'); assert.equal(w.text('phase'), 'PAUSED')
  w.run(10_000)
  w.press('UP'); assert.notEqual(w.text('phase'), 'PAUSED')
  w.run(5_000)
  assert.equal(w.text('big'), '0:35', 'warm-up clock excludes the pause')

  // bottom button: 3-2-1-GO into rep 1
  const t0 = w.clock.now
  w.press('DOWN')
  let repStart = t0 + 3000
  w.gpsFn = now => (now < repStart ? lane2(0) : lane2((now - repStart) / 1000 * LAP2 / 120))
  w.hr = 165
  w.run(3500)
  const b = w.buzzKinds(t0)
  const counts = b.filter(x => x[1] === COUNT).map(x => x[0]).slice(0, 3)
  assert.ok(counts.length === 3 && counts.every((t, i) => t >= i * 1000 && t <= i * 1000 + 100), `counts at ${counts}`)
  assert.ok(b.some(x => x[1] === GO && Math.abs(x[0] - 3000) <= 100), 'GO at +3 s')
  assert.equal(w.text('top'), 'REP 1/2 · 400 m')
  assert.match(w.text('phase'), /RUN/)

  // finish rep 1 (2:00), then stand in the rest; skip it after 20 s
  w.run(120_000 - 3500 + 3000 + 500)
  assert.match(w.text('phase'), /REST/)
  w.gpsFn = () => lane2(0)
  w.hr = 125
  w.run(17_000)
  const skipAt = w.clock.now
  w.press('DOWN')
  repStart = skipAt + 3000
  w.gpsFn = now => (now < repStart ? lane2(0) : lane2((now - repStart) / 1000 * LAP2 / 120))
  w.hr = 170
  w.run(3500)
  assert.equal(w.text('top'), 'REP 2/2 · 400 m')
  w.run(120_000)
  assert.equal(w.page.state.phase, 'cdPrompt')
  assert.equal(w.text('top'), 'INTERVALS DONE')

  // cool-down, then finish with the bottom button
  w.gpsFn = () => toLatLon(150, 10)
  w.hr = 110
  w.press('DOWN')
  assert.equal(w.text('top'), 'COOL-DOWN')
  w.run(20_000)
  w.press('DOWN')
  assert.equal(w.page.state.phase, 'done')
  await flush()
  assert.match(w.text('phase'), /On your phone/)
  assert.equal(w.sim.screen.bright, null, 'screen timeout back to normal')

  // the phone has the run; it unpacks, laps and positions are right
  const runs = JSON.parse(w.sideSim.settings.get('runs'))
  assert.equal(runs.length, 1)
  const run = unpackRun(runs[0].packed)
  assert.equal(run.code, '2x400@2:00r1:00')
  assert.equal(run.lane, 2)
  assert.equal(run.laps.map(l => l.type).join(), 'warmup,rep,rest,rep,cooldown')
  const rest = run.laps[2]
  assert.ok(Math.abs(rest.t1 - rest.t0 - 20) < 1.5, `rest ${rest.t1 - rest.t0} s (skipped at ~20 s)`)
  const restPts = run.pts.filter(p => p[0] > rest.t0 + 1 && p[0] < rest.t1 - 1)
  assert.ok(restPts.length > 10 && restPts.every(p => p[1] == null && p[3] > 0), `rest: heart rate, no position ${JSON.stringify(restPts.slice(0, 4))}`)
  const warm = run.pts.filter(p => p[0] >= 31 && p[0] <= 39)
  assert.ok(warm.every(p => p[1] == null), 'paused warm-up: no position')
  const reps = lapStats(snapToTrack(run, 2)).filter(l => l.type === 'rep')
  for (const l of reps) {
    assert.ok(Math.abs(l.time - 120) < 0.6, `rep time ${l.time}`)
    assert.ok(Math.abs(l.gpsDist - LAP2) < 6, `rep on lane 2: ${l.gpsDist.toFixed(1)} m`)
    assert.ok(l.avgHr >= 165, 'rep heart rate')
  }
  assert.ok(Math.abs(laneLap(2) - LAP2) < 0.01)
  // the watch no longer has a run waiting to send
  assert.equal(w.sim.storage.get('pendingSend'), '')
})

test('pausing a rep with the top button stops the pacer and the recording; hold top ends', async () => {
  const w = await boot({ settings: { warmup: false } })
  w.gpsFn = () => lane2(0)
  w.press('DOWN')
  w.run(10_000 + 30_000) // get-ready 10 s, then 30 s of rep 1
  assert.equal(w.text('top'), 'REP 1/2 · 400 m')
  w.press('UP')
  const vt = w.page.state.runner.vt
  w.run(15_000)
  assert.equal(w.text('phase'), 'PAUSED')
  assert.ok(Math.abs(w.page.state.runner.vt - vt) < 0.01, 'pacer frozen')
  const last = w.page.state.pts.slice(-10)
  assert.ok(last.every(p => p[1] == null), 'no positions while paused')
  w.press('UP')
  w.run(1000)
  assert.ok(w.page.state.runner.vt > vt, 'running again')
  assert.equal(w.press('UP', 'long'), true)
  assert.equal(w.page.state.phase, 'done')
})

test('phone out of reach: the run waits on the watch and SEND AGAIN delivers it', async () => {
  const w = await boot({ settings: { warmup: false, cooldown: false }, code: '1x200@1:00', phone: false })
  w.gpsFn = now => lane2(now / 1000 * 3.3)
  w.press('DOWN')
  w.run(10_000 + 61_000)
  assert.equal(w.page.state.phase, 'done')
  await flush()
  assert.match(w.text('phase'), /Phone not reached/)
  assert.equal(w.page.state.w.start.text, 'SEND AGAIN')
  assert.equal(w.sim.storage.get('pendingSend'), '1')
  w.phoneOn = true
  w.press('DOWN')
  await flush()
  assert.match(w.text('phase'), /On your phone/)
  assert.equal(JSON.parse(w.sideSim.settings.get('runs')).length, 1)
})

test('long runs go in several chunks and arrive whole', async () => {
  const w = await boot({ settings: { warmup: false, cooldown: false }, code: '6x400@2:00r1:00' })
  let k = 0
  w.gpsFn = now => lane2((k++) * 3.4 + Math.sin(k) * 2)
  w.press('DOWN')
  w.run(10_000 + 6 * 120_000 + 5 * 60_000 + 1000)
  await flush()
  const chunks = w.sim.requests.filter(r => r.method === 'RUN_CHUNK')
  assert.ok(chunks.length > 1, `${chunks.length} chunks`)
  const run = unpackRun(JSON.parse(w.sideSim.settings.get('runs'))[0].packed)
  assert.equal(run.laps.filter(l => l.type === 'rep').length, 6)
  assert.equal(run.pts.length, w.page.state.pts.length)
})

test('closed mid-rep and reopened: carries on where it was', async () => {
  const w = await boot({ settings: { warmup: false } })
  w.gpsFn = now => lane2(now / 1000 * 3.3)
  w.press('DOWN')
  w.run(10_000 + 50_000)
  const vt = w.page.state.runner.vt, n = w.page.state.pts.length
  w.page.onDestroy()
  w.run(5000) // app closed for 5 s (no timers of the old page run: it's destroyed)
  const w2 = await boot({ settings: { warmup: false }, carry: w })
  assert.equal(w2.page.state.phase, 'intervals')
  w2.run(200)
  assert.equal(w2.text('phase'), 'Session resumed')
  assert.ok(Math.abs(w2.page.state.runner.view().vt - (vt + 5.2)) < 0.3, `pacer kept time while closed: ${vt} -> ${w2.page.state.runner.view().vt}`)
  assert.ok(w2.page.state.pts.length >= n - 1, 'recorded points kept')
  w2.run(1000)
  assert.equal(w2.text('top'), 'REP 1/2 · 400 m')
})
