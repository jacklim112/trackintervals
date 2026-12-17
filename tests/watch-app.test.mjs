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
          b.onResolve({ filter: /shared\/(pacer-core|run-file|presets)$/ }, a => ({ path: join(root, 'core', a.path.split('/').pop() + '.js') }))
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
    setTimeout: (fn, ms) => { const t = { fn, at: clock.now + (ms || 0), on: true, once: true }; timers.push(t); return t },
    clearTimeout: t => { if (t) t.on = false },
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

async function boot({ settings = {}, code = '2x400@2:00r1:00', phone = true, carry, gpsLock = true } = {}) {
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
  w.run = (ms, step = 50) => {
    const end = clock.now + ms
    while (clock.now < end) {
      clock.now += step; sim.now = clock.now
      if (clock.now - lastGeo >= 1000) {
        lastGeo = clock.now
        sim.gps = w.gpsFn(clock.now); sim.hr = w.hr
        for (const cb of sim.geoCbs) cb()
      }
      for (const t of page.timers.slice()) {
        if (!t.on) continue
        if (t.once) { if (clock.now >= t.at) { t.on = false; t.fn() } } else if (clock.now >= t.next) { t.next = clock.now + t.ms; t.fn() }
      }
      if (page.timers.length > 200) for (let i = page.timers.length - 1; i >= 0; i--) if (!page.timers[i].on) page.timers.splice(i, 1)
    }
  }
  w.press = (key, ev = 'click') => sim.keyCb(key, ev)
  w.swipe = dir => sim.gestureCb(dir)
  w.tap = btn => { const b = sim.widgets.find(x => x.type === 'BUTTON' && x.visible && x.text === btn); if (!b) throw new Error(`no visible button ${btn}`); b.click_func() }
  w.text = name => w.page.state.w[name].text
  w.buzzKinds = since => sim.buzzes.filter(b => b.at >= since).map(b => [b.at - since, JSON.stringify(b.pattern)])
  if (gpsLock && !carry) { // stand still with a GPS lock before the test, as on a real start line
    w.gpsFn = () => [1.3, 103.8]
    w.run(5000)
    w.gpsFn = () => null
    sim.buzzes.length = 0
  }
  return w
}
const flush = async () => { for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r)) }
const GO = JSON.stringify([{ type: 9, duration: 800 }]), COUNT = JSON.stringify([{ type: 2 }])

test('idle: top button starts; bottom button keeps its normal job', async () => {
  const w = await boot()
  assert.equal(w.text('top'), 'TRACK PACER')
  assert.equal(w.text('big'), '2 × 400')
  assert.ok(w.sim.screen.bright > 1e9, 'screen kept on from the moment the app opens')
  assert.equal(w.text('tip'), 'Tip: turn on Do Not Disturb')
  assert.equal(w.press('SHORTCUT'), false, 'bottom button not taken while idle')
  assert.equal(w.press('SELECT'), true)
  assert.equal(w.page.state.phase, 'warmup')
  assert.equal(w.text('top'), 'WARM-UP')
  assert.ok(w.sim.screen.bright > 1e9 && w.sim.screen.wrist === 'kept on', 'screen kept on')
})

test('full session: warm-up, 3-2-1-GO, reps, skipped rest, cool-down, run sent to the phone', async () => {
  const w = await boot({ settings: { lane: 2 } })
  w.hr = 120
  w.gpsFn = now => toLatLon(150, 0) // warm-up jog off the track at first
  w.press('SELECT')
  w.run(30_000)
  // pause the warm-up for 10 s, then resume
  w.press('SELECT'); assert.equal(w.text('phase'), 'PAUSED')
  w.run(10_000)
  w.press('SELECT'); assert.notEqual(w.text('phase'), 'PAUSED')
  w.run(5_000)
  assert.equal(w.text('big'), '0:35', 'warm-up clock excludes the pause')

  // bottom button: 3-2-1-GO into rep 1
  const t0 = w.clock.now
  w.press('SHORTCUT')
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
  w.press('SHORTCUT')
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
  w.press('SHORTCUT')
  assert.equal(w.text('top'), 'COOL-DOWN')
  w.run(20_000)
  w.press('SHORTCUT')
  assert.equal(w.page.state.phase, 'done')
  await flush()
  assert.match(w.text('phase'), /On your phone/)
  assert.ok(w.sim.screen.bright > 1e9, 'screen stays on while the app is open')
  w.page.onDestroy()
  assert.equal(w.sim.screen.bright, null, 'screen timeout back to normal once the app closes')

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
  w.press('SELECT')
  w.run(10_000 + 30_000) // get-ready 10 s, then 30 s of rep 1
  assert.equal(w.text('top'), 'REP 1/2 · 400 m')
  w.press('SELECT')
  const vt = w.page.state.runner.vt
  w.run(15_000)
  assert.equal(w.text('phase'), 'PAUSED')
  assert.ok(Math.abs(w.page.state.runner.vt - vt) < 0.01, 'pacer frozen')
  const last = w.page.state.pts.slice(-10)
  assert.ok(last.every(p => p[1] == null), 'no positions while paused')
  w.press('SELECT')
  w.run(1000)
  assert.ok(w.page.state.runner.vt > vt, 'running again')
  assert.equal(w.press('SELECT', 'long'), true)
  assert.equal(w.page.state.phase, 'done')
})

test('phone out of reach: the run waits on the watch and SEND AGAIN delivers it', async () => {
  const w = await boot({ settings: { warmup: false, cooldown: false }, code: '1x200@1:00', phone: false })
  w.gpsFn = now => lane2(now / 1000 * 3.3)
  w.press('SELECT')
  w.run(10_000 + 61_000)
  assert.equal(w.page.state.phase, 'done')
  await flush()
  assert.match(w.text('phase'), /Phone not reached/)
  assert.equal(w.page.state.w.start.text, 'SEND AGAIN')
  assert.equal(w.sim.storage.get('pendingSend'), '1')
  w.phoneOn = true
  w.press('SELECT')
  await flush()
  assert.match(w.text('phase'), /On your phone/)
  assert.equal(JSON.parse(w.sideSim.settings.get('runs')).length, 1)
})

test('long runs go in several chunks and arrive whole', async () => {
  const w = await boot({ settings: { warmup: false, cooldown: false }, code: '6x400@2:00r1:00' })
  let k = 0
  w.gpsFn = now => lane2((k++) * 3.4 + Math.sin(k) * 2)
  w.press('SELECT')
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
  w.press('SELECT')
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

/* ---------- cue timing ---------- */
// Every buzz of a rep against its exact due time: 5-4-3-2-1 into each 100 m, then the mark.
test('cue timing: every count and mark lands within 10 ms of its due time', async () => {
  for (const pace of ['2:00', '1:58', '1:07']) {
    const w = await boot({ settings: { warmup: false, cooldown: false, record: false }, code: `1x400@${pace}` })
    const t0 = w.clock.now
    w.press('SELECT')
    w.run(10_000 + 125_000, 5) // 5 ms steps: fine enough to see the error
    const [m, sec] = pace.split(':').map(Number), lap = m * 60 + sec, rep0 = t0 + 10_000
    const due = []
    for (let k = 5; k >= 1; k--) due.push(['count', 10_000 - k * 1000]) // get-ready 5-4-3-2-1
    due.push(['go', 10_000])
    for (const d of [100, 200, 300, 400]) {
      const t = d / 400 * lap * 1000
      for (let k = 5; k >= 1; k--) if (t - k * 1000 > (d - 100) / 400 * lap * 1000 + 400) due.push(['count', 10_000 + t - k * 1000])
      due.push([d === 400 ? 'finish' : 'mark', 10_000 + t])
    }
    const kinds = { [COUNT]: 'count', [GO]: 'go', [JSON.stringify([{ type: 9, duration: 450 }])]: 'mark', [JSON.stringify([{ type: 9, duration: 300 }, { type: 10, duration: 150 }, { type: 9, duration: 700 }])]: 'finish' }
    const got = w.sim.buzzes.filter(b => b.at >= t0).map(b => [kinds[JSON.stringify(b.pattern)] || 'other', b.at - t0])
    assert.equal(got.map(g => g[0]).join(), due.map(d => d[0]).join(), `${pace}: buzz order`)
    const errs = got.map((g, i) => g[1] - due[i][1])
    assert.ok(errs.every(e => e >= 0 && e <= 10), `${pace}: late by ${Math.min(...errs)}..${Math.max(...errs)} ms`)
    assert.equal(rep0 - t0, 10_000)
  }
})

test('cue timing after a skipped rest: 3-2-1-GO one second apart, then the 100 m cues from GO', async () => {
  const w = await boot({ settings: { warmup: false, cooldown: false, record: false }, code: '2x400@2:00r1:00' })
  w.press('SELECT')
  w.run(10_000 + 120_000 + 20_000)
  const t = w.clock.now
  w.press('SHORTCUT')
  w.run(3000 + 31_000, 5)
  const got = w.buzzKinds(t)
  const counts = got.filter(x => x[1] === COUNT).map(x => x[0])
  const go = got.find(x => x[1] === GO)[0]
  assert.ok(counts[0] <= 10 && Math.abs(counts[1] - 1000) <= 10 && Math.abs(counts[2] - 2000) <= 10, `3-2-1 at ${counts.slice(0, 3)}`)
  assert.ok(Math.abs(go - 3000) <= 10, `GO at ${go}`)
  // first count into 100 m is at GO + 25 s
  assert.ok(Math.abs(counts[3] - (go + 25_000)) <= 10, `count 5 into 100 m at ${counts[3] - go} ms after GO`)
})

/* ---------- swipe pages and settings on the watch ---------- */
test('swipe: heart rate and live pace page, then settings', async () => {
  const w = await boot({ settings: { warmup: false } })
  w.gpsFn = now => lane2(now / 1000 * 400 / 120) // 2:00 per 400
  w.hr = 158
  w.press('SELECT')
  w.run(10_000 + 40_000)
  w.swipe('up')
  assert.equal(w.page.state.view, 'stats')
  assert.equal(w.text('sHr'), '158')
  const [m, sec] = w.text('sPace').split(' ')[0].split(':').map(Number)
  assert.ok(Math.abs(m * 60 + sec - 120) <= 2, `live pace ${w.text('sPace')}`)
  assert.match(w.text('sLap'), /^Lap 0:(39|40|41) · 1\d\d m/)
  assert.equal(w.page.state.w.top.visible, false, 'pacer page hidden')
  w.swipe('up')
  assert.equal(w.page.state.view, 'settings')
  w.swipe('up')
  assert.equal(w.page.state.view, 'main')
  w.swipe('down')
  assert.equal(w.page.state.view, 'settings')
  assert.equal(w.swipe('right'), true, 'swipe right goes back to the pacer, not out of the app')
  assert.equal(w.page.state.view, 'main')
  assert.equal(w.swipe('right'), true, 'mid-session: no accidental exit')
  // buttons still work from any page
  w.swipe('up'); w.press('SELECT')
  assert.equal(w.page.state.runner.paused, true)
})

test('lane changed on the watch mid-session: logged with its time and sent with the run', async () => {
  const w = await boot({ settings: { lane: 8, cooldown: true } })
  w.gpsFn = now => lane2(now / 1000 * 3.3)
  w.press('SELECT') // warm-up in lane 8
  w.run(60_000)
  w.swipe('down') // settings
  assert.equal(w.text('cLane'), 'Lane 8')
  for (let i = 0; i < 6; i++) w.tap('−')
  assert.equal(w.text('cLane'), 'Lane 2')
  w.swipe('up') // back to the pacer
  w.press('SHORTCUT') // 3-2-1-GO into rep 1
  w.run(3000 + 120_000 + 60_000 + 120_000 + 500)
  assert.equal(w.page.state.phase, 'cdPrompt')
  assert.equal(w.press('SELECT'), true)
  assert.equal(w.page.state.phase, 'cdPrompt', 'top button does not end or skip here')
  w.swipe('down')
  for (let i = 0; i < 6; i++) w.tap('+')
  w.swipe('up')
  w.press('SHORTCUT') // cool-down
  w.run(30_000)
  w.press('SHORTCUT') // finish
  await flush()
  const run = unpackRun(JSON.parse(w.sideSim.settings.get('runs'))[0].packed)
  assert.deepEqual(run.lanes.map(l => l[1]), [8, 2, 8])
  assert.ok(Math.abs(run.lanes[1][0] - 60) < 1 && run.lanes[2][0] > 300, `lane times ${JSON.stringify(run.lanes)}`)
  // the lane stays on the watch for next time
  assert.equal(JSON.parse(w.sim.storage.get('settings')).lane, 8)
})

test('workout menu on the watch: pick 800s, change pace and reps, use it', async () => {
  const w = await boot()
  w.swipe('down')
  assert.match(w.page.state.w.cWorkout.text, /2 × 400 m ›/)
  w.page.state.w.cWorkout.click_func()
  assert.equal(w.page.state.view, 'picker')
  assert.equal(w.text('pName'), '12 × 400')
  for (let i = 0; i < 4; i++) w.tap('›')
  assert.equal(w.text('pName'), '6 × 800')
  w.tap('+1'); w.tap('+1')
  assert.equal(w.text('pPace'), '2:02 /400')
  assert.equal(w.text('pPaceKm'), '5:05 /km')
  w.tap('+5'); w.tap('−5')
  assert.equal(w.text('pPace'), '2:02 /400')
  w.page.state.w.pRepsM.click_func()
  assert.equal(w.text('pReps'), '5 reps')
  w.tap('USE')
  assert.equal(w.page.state.view, 'main')
  assert.equal(w.text('big'), '5 × 800')
  assert.match(w.text('line1'), /2:02\/400 · 5:05\/km/)
  // ladder: reps row hidden
  w.swipe('down'); w.page.state.w.cWorkout.click_func()
  for (let i = 0; i < 4; i++) w.tap('›')
  assert.equal(w.text('pName'), 'Ladder')
  assert.equal(w.page.state.w.pReps.visible, false)
  w.tap('USE')
  assert.match(w.text('line1'), /400 · 800 · 2×1200 · 800 · 400/)
  // the workout can't be swapped mid-session
  w.press('SELECT'); w.swipe('down'); w.page.state.w.cWorkout.click_func()
  assert.equal(w.page.state.view, 'settings')
  assert.match(w.text('cTitle'), /End the session/)
})

test('phone sync keeps what was chosen on the watch, unless changed again on the phone', async () => {
  const w = await boot({ code: '2x400@2:00r1:00', settings: { lane: 3 } })
  // choose 6 x 800 and lane 5 on the watch
  w.swipe('down'); w.tap('+'); w.tap('+')
  w.page.state.w.cWorkout.click_func(); for (let i = 0; i < 4; i++) w.tap('›'); w.tap('USE')
  assert.equal(w.text('big'), '6 × 800')
  // the phone sends the same as before: nothing changes
  w.page.onCall({ method: 'WORKOUT', params: { code: '2x400@2:00r1:00', settings: { lane: 3 } } })
  assert.equal(w.text('big'), '6 × 800')
  assert.equal(w.page.lane(), 5)
  // a new workout and lane chosen on the phone: adopted
  w.page.onCall({ method: 'WORKOUT', params: { code: '4x1200@2:00r2:00', settings: { lane: 1 } } })
  assert.equal(w.text('big'), '4 × 1200')
  assert.equal(w.page.lane(), 1)
})

test('turning the crown steps through the pages, one at a time', async () => {
  const w = await boot()
  const turn = (deg, n = 6) => { for (let i = 0; i < n; i++) { w.sim.crownCb('HOME', deg / n); w.run(50) } }
  turn(40)
  assert.equal(w.page.state.view, 'stats')
  turn(10) // a small nudge does nothing
  assert.equal(w.page.state.view, 'stats')
  w.run(700)
  turn(45)
  assert.equal(w.page.state.view, 'settings')
  w.run(700)
  turn(-40)
  assert.equal(w.page.state.view, 'stats')
  w.run(700)
  // a fast spin moves one page per 0.3 s, not all at once
  for (let i = 0; i < 4; i++) { w.sim.crownCb('HOME', 60); w.run(50) }
  assert.equal(w.page.state.view, 'settings')
})

test('crown turns sent as UP/DOWN keys change the page and never pause or skip', async () => {
  const w = await boot({ settings: { warmup: false } })
  w.press('SELECT') // start
  w.run(10_000 + 20_000)
  const vt = w.page.state.runner.view().vt
  assert.equal(w.press('DOWN'), true)
  assert.equal(w.page.state.view, 'stats')
  w.run(400)
  w.press('DOWN')
  assert.equal(w.page.state.view, 'settings')
  w.run(400)
  w.press('UP')
  assert.equal(w.page.state.view, 'stats')
  w.run(400)
  w.press('UP')
  assert.equal(w.page.state.view, 'main')
  assert.equal(w.page.state.runner.paused, false, 'not paused by turning the crown')
  assert.ok(w.page.state.runner.view().vt > vt + 1, 'still running')
  // a crown press that arrives mid-turn is ignored; a real press pauses
  w.sim.crownCb('HOME', 5); w.press('SELECT')
  assert.equal(w.page.state.runner.paused, false)
  w.run(400); w.press('SELECT')
  assert.equal(w.page.state.runner.paused, true)
  // the settings page shows the last key, to check the mapping on a real watch
  w.swipe('down')
  assert.equal(w.text('cHint'), 'Last key: SELECT click')
})

test('crown clicks: a light buzz per notch, a stronger one per page, none over a cue', async () => {
  const w = await boot()
  const NOTCH = JSON.stringify([{ type: 21 }]), PAGE = JSON.stringify([{ type: 22 }])
  w.run(50)
  let t = w.clock.now
  w.sim.crownCb('HOME', 12); w.run(50)
  assert.equal(w.buzzKinds(t).map(b => b[1]).join(), NOTCH)
  w.sim.crownCb('HOME', 12); w.sim.crownCb('HOME', 12); w.run(50)
  assert.equal(w.page.state.view, 'stats')
  assert.ok(w.buzzKinds(t).some(b => b[1] === PAGE), 'page change felt')
  w.run(700)
  t = w.clock.now
  w.press('DOWN')
  assert.equal(w.buzzKinds(t).map(b => b[1]).join(), PAGE)
})

test('Do Not Disturb tip only shows while it is off', async () => {
  const w = await boot()
  w.sim.dnd = true
  w.run(6000)
  assert.equal(w.text('tip'), '')
})

test('lap during a rep ends it now and starts the rest; on the last rep, the cool-down prompt', async () => {
  const w = await boot({ settings: { warmup: false } })
  w.press('SELECT')
  w.run(10_000 + 90_000) // 1:30 into a 2:00 rep
  assert.match(w.text('top'), /REP 1\/2/)
  const t = w.clock.now
  w.press('SHORTCUT')
  assert.equal(w.page.state.runner.current().type, 'rest')
  assert.equal(w.text('phase'), 'Rep ended at 1:30')
  w.run(3000)
  assert.match(w.text('phase'), /REST/)
  const lap = w.page.state.laps.find(l => l.type === 'rep')
  assert.ok(Math.abs(lap.t1 - lap.t0 - 90) < 0.5, `rep lap ${lap.t1 - lap.t0}s`)
  // the rest is its full minute from the lap press
  w.run(55_000)
  assert.equal(w.page.state.runner.current().type, 'rest', 'rest is its full minute')
  w.run(2_500)
  assert.equal(w.page.state.runner.current().type, 'rep')
  assert.match(w.text('top'), /REP 2\/2/)
  assert.ok(w.clock.now - t >= 60_000)
  // paused rep: lap still ends it
  w.press('SELECT'); assert.equal(w.page.state.runner.paused, true)
  w.press('SHORTCUT')
  assert.equal(w.page.state.phase, 'cdPrompt')
})

test('waits for a GPS lock before starting: searching, then ready with one buzz; a second press starts without it', async () => {
  const w = await boot({ gpsLock: false })
  w.run(200)
  assert.equal(w.text('phase'), 'Finding GPS…')
  assert.equal(w.page.state.w.start.text, 'GPS…')
  w.press('SELECT')
  assert.equal(w.page.state.phase, 'idle', 'not started without GPS')
  assert.equal(w.text('phase'), 'No GPS yet · press again to go')
  w.run(5000)
  w.press('SELECT')
  assert.equal(w.page.state.phase, 'idle', 'the second press has to come soon after')
  w.gpsFn = () => [1.3, 103.8]
  const t = w.clock.now
  w.run(6000)
  assert.equal(w.text('phase'), 'GPS ready ✓ · top to start')
  assert.equal(w.page.state.w.start.text, 'START')
  assert.equal(w.buzzKinds(t).filter(b => b[1] === COUNT).length, 1, 'one buzz on lock')
  w.press('SELECT')
  assert.equal(w.page.state.phase, 'warmup')
})

test('no GPS: two presses start anyway', async () => {
  const w = await boot({ gpsLock: false })
  w.run(200)
  w.press('SELECT'); w.run(500); w.press('SELECT')
  assert.equal(w.page.state.phase, 'warmup')
})

test('pips on the ring mark every 100 m of the rep; the next one is big, amber in its last 5 s', async () => {
  const w = await boot({ settings: { warmup: false } })
  w.press('SELECT')
  w.run(10_000 + 10_000) // 10 s into a 2:00 400
  const pips = () => w.page.state.w.pips.filter(p => p.visible)
  let p = pips()
  assert.equal(p.length, 3, '100, 200, 300 m (the finish is the top of the ring)')
  assert.deepEqual([p[0].center_x, p[0].center_y], [469, 240], '100 m at 3 o\'clock')
  assert.deepEqual([p[1].center_x, p[1].center_y], [240, 469], '200 m at 6 o\'clock')
  assert.equal(p[0].radius, 9, 'next mark big')
  assert.equal(p[1].radius, 5)
  w.run(16_000) // 4 s before 100 m
  assert.equal(pips()[0].color, 0xf5a524, 'amber as it comes up')
  w.run(5_000) // past 100 m
  p = pips()
  assert.equal(p[0].radius, 3, 'passed: a small notch')
  assert.equal(p[1].radius, 9, '200 m is next')
  // other pages and rests: no pips
  w.swipe('up'); w.run(200)
  assert.equal(pips().length, 0)
  w.swipe('left'); w.run(200)
  assert.equal(pips().length, 3)
  w.run(90_000) // into the rest
  assert.equal(w.page.state.runner.current().type, 'rest')
  assert.equal(pips().length, 0)
})
