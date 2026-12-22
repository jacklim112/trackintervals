import { test } from 'node:test'
import assert from 'node:assert/strict'
import { packRun, unpackRun, runToTCX, lapStats, haversine, bytesToB64, b64ToBytes, fitTrack, snapToTrack, laneLap, laneRadius, laneAt, levelDist, summarize, sessionKind, sessionStats, packHistory, unpackHistory } from '../core/run-file.js'

// A lap of a 400 m track near a real stadium, sampled at 1 Hz, 2:00 per lap.
const C = [1.3048, 103.7732], STR = 84.39, R = (400 - 2 * STR) / (2 * Math.PI)
const toLatLon = (x, y) => [C[0] + y / 111_320, C[1] + x / (111_320 * Math.cos(C[0] * Math.PI / 180))]
function trackPos(d) {
  d = ((d % 400) + 400) % 400
  const B = Math.PI * R
  if (d < B) { const a = -Math.PI / 2 + d / R; return toLatLon(STR / 2 + R * Math.cos(a), R * Math.sin(a)) }
  d -= B; if (d < STR) return toLatLon(STR / 2 - d, R)
  d -= STR; if (d < B) { const a = Math.PI / 2 + d / R; return toLatLon(-STR / 2 + R * Math.cos(a), R * Math.sin(a)) }
  d -= B; return toLatLon(-STR / 2 + d, -R)
}
function sampleRun() {
  const pts = []
  for (let t = 0; t < 120; t++) { const [la, lo] = trackPos(t * 400 / 120); pts.push([t, la, lo, 150 + (t % 7)]) }
  for (let t = 120; t < 180; t++) pts.push([t, null, null, 130]) // stationary rest: no position
  for (let t = 180; t <= 300; t++) { const [la, lo] = trackPos((t - 180) * 400 / 120); pts.push([t, la, lo, 160]) }
  return {
    v: 1, start: Date.UTC(2026, 11, 17, 10, 0, 0), code: '2x400@2:00r1:00',
    laps: [
      { type: 'rep', t0: 0, t1: 120, n: 1, of: 2, dist: 400, pace: 300 },
      { type: 'rest', t0: 120, t1: 180 },
      { type: 'rep', t0: 180, t1: 300, n: 2, of: 2, dist: 400, pace: 300 },
    ],
    pts,
  }
}

test('base64url round trip', () => {
  const b = [0, 1, 2, 250, 251, 252, 253, 254, 255, 77]
  for (let n = 0; n <= b.length; n++) assert.deepEqual(b64ToBytes(bytesToB64(b.slice(0, n))), b.slice(0, n))
})

test('a run packs small and unpacks to within 0.11 m', () => {
  const run = sampleRun()
  const s = packRun(run)
  assert.match(s, /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/)
  assert.ok(s.length < 2500, `packed ${s.length} chars for 5 min`)
  const back = unpackRun(s)
  assert.equal(back.code, run.code); assert.equal(back.start, run.start); assert.deepEqual(back.laps, run.laps)
  assert.equal(back.pts.length, run.pts.length)
  back.pts.forEach((p, i) => {
    const q = run.pts[i]
    assert.equal(p[0], q[0]); assert.equal(p[3], q[3])
    if (q[1] == null) assert.equal(p[1], null)
    else assert.ok(haversine([p[1], p[2]], [q[1], q[2]]) < 0.11)
  })
})

test('a 45 minute session fits comfortably in a link', () => {
  const pts = []
  for (let t = 0; t < 2700; t++) { const [la, lo] = trackPos(t * 400 / 120); pts.push([t, la, lo, 140 + (t % 30)]) }
  const s = packRun({ v: 1, start: 0, code: '12x400@2:00r1:00', laps: [], pts })
  assert.ok(s.length < 40_000, `${s.length} chars`)
})

test('lap stats: reps measure about 400 m, the stationary rest 0 m', () => {
  const st = lapStats(sampleRun())
  assert.ok(Math.abs(st[0].gpsDist - 400) < 6, `rep 1 ${st[0].gpsDist}`)
  assert.equal(st[1].gpsDist, 0)
  assert.equal(st[1].avgHr, 130)
  assert.ok(Math.abs(st[2].gpsDist - 400) < 6)
})

test('.tcx has a lap per segment, rest laps resting, and no positions in the rest', () => {
  const x = runToTCX(sampleRun())
  assert.equal((x.match(/<Lap /g) || []).length, 3)
  assert.equal((x.match(/<Intensity>Resting/g) || []).length, 1)
  assert.match(x, /<Id>2026-12-17T10:00:00Z<\/Id>/)
  const restLap = x.split('<Lap ')[2]
  assert.ok(!restLap.includes('<Position>'))
  assert.equal((x.match(/<Trackpoint>/g) || []).length, 301)
  assert.match(x, /Rep 2\/2 · 400 m/)
})

/* ---------- lane snapping ---------- */
// A rotated track, run in lane `lane`, with noisy GPS (seeded), plus a jog off the track.
function noisyLaneRun({ lane = 2, rotDeg = 37, noise = 3, reps = 4, dist = 400 } = {}) {
  let seed = 7
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 }
  const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd())
  const rl = laneRadius(lane), lap = laneLap(lane), th = rotDeg * Math.PI / 180
  const posAt = d => { // lane line, starting at the end of the home straight
    d = ((d % lap) + lap) % lap
    const B = Math.PI * rl; let x, y
    if (d < B) { const a = -Math.PI / 2 + d / rl; x = STR / 2 + rl * Math.cos(a); y = rl * Math.sin(a) }
    else if ((d -= B) < STR) { x = STR / 2 - d; y = rl }
    else if ((d -= STR) < B) { const a = Math.PI / 2 + d / rl; x = -STR / 2 + rl * Math.cos(a); y = rl * Math.sin(a) }
    else { d -= B; x = -STR / 2 + d; y = -rl }
    return [x * Math.cos(th) - y * Math.sin(th), x * Math.sin(th) + y * Math.cos(th)]
  }
  // GPS error drifts slowly, as it does on a watch
  let ex = 0, ey = 0
  const gps = ([x, y]) => { ex = 0.9 * ex + noise * 0.44 * gauss(); ey = 0.9 * ey + noise * 0.44 * gauss(); return toLatLon(x + ex, y + ey) }
  const pts = [], laps = []
  let t = 0
  for (let r = 0; r < reps; r++) {
    const dur = Math.round(dist / 400 * 120)
    laps.push({ type: 'rep', t0: t, t1: t + dur, n: r + 1, of: reps, dist, pace: 300 })
    const go = lap * dist / 400 // a 400 run in lane n is a full lap of that lane
    for (let k = 0; k < dur; k++) { const [la, lo] = gps(posAt(r * go + k * go / dur)); pts.push([t + k, la, lo, 160]) }
    t += dur
    laps.push({ type: 'rest', t0: t, t1: t + 60 })
    for (let k = 0; k < 60; k++) pts.push([t + k, null, null, 120])
    t += 60
  }
  laps.push({ type: 'cooldown', t0: t, t1: t + 60 })
  for (let k = 0; k < 60; k++) pts.push([t + k, ...toLatLon(150 + k * 2, 150), 110]) // jog away from the track
  return { run: { v: 1, start: 0, code: 'x', laps, pts }, th }
}

test('lane lengths match the standard staggers', () => {
  assert.ok(Math.abs(laneLap(1) - 400) < 0.01)
  assert.ok(Math.abs(laneLap(2) - 407.04) < 0.02)
  assert.ok(Math.abs(laneLap(8) - 453.03) < 0.02)
})

test('without GPS noise, snapped laps are exact', () => {
  const { run } = noisyLaneRun({ noise: 0 })
  for (const l of lapStats(snapToTrack(run, 2)).filter(l => l.type === 'rep')) assert.ok(Math.abs(l.gpsDist - laneLap(2) * 119 / 120) < 0.3)
})

test('fitTrack finds a rotated track through noisy lane-2 GPS', () => {
  const { run, th } = noisyLaneRun()
  const fit = fitTrack(run)
  assert.ok(fit, 'fit found')
  const [cx, cy] = fit.proj.toXY(C)
  assert.ok(Math.hypot(fit.cx - cx, fit.cy - cy) < 1, `centre error ${Math.hypot(fit.cx - cx, fit.cy - cy).toFixed(2)} m`)
  const dth = Math.abs(((fit.th - th) % Math.PI + Math.PI) % Math.PI)
  assert.ok(Math.min(dth, Math.PI - dth) < 2 * Math.PI / 180, 'rotation within 2°')
  assert.ok(Math.abs(fit.r - laneRadius(2)) < 1, `radius ${fit.r.toFixed(2)}`)
})

test('snapping puts each 400 on the lane line: lane 2 = 407 m, lane 8 = 453 m', () => {
  const { run } = noisyLaneRun()
  const raw = lapStats(run).filter(l => l.type === 'rep')
  for (const lane of [2, 8]) {
    const snapped = snapToTrack(run, lane)
    assert.equal(snapped.snapped.lane, lane)
    const reps = lapStats(snapped).filter(l => l.type === 'rep')
    const want = laneLap(lane) * 119 / 120 // 119 one-second steps of a 120 s lap
    // GPS drift along the track still moves each lap's ends by a metre or two
    for (const l of reps) assert.ok(Math.abs(l.gpsDist - want) < 3, `lane ${lane}: ${l.gpsDist.toFixed(1)} m`)
    const mean = reps.reduce((a, l) => a + l.gpsDist, 0) / reps.length
    assert.ok(Math.abs(mean - want) < 1.5, `lane ${lane} mean ${mean.toFixed(1)}`)
  }
  // raw noisy GPS overstates the distance; snapping removes the zig-zag
  assert.ok(raw.every(l => l.gpsDist > 410), `raw ${raw.map(l => l.gpsDist.toFixed(0))}`)
  // the jog away from the track is left as recorded
  const s2 = snapToTrack(run, 2)
  const last = run.pts.length - 1
  assert.deepEqual(s2.pts[last], run.pts[last])
})

test('short reps (6 x 200) still fit; no track (straight line) gives no fit', () => {
  const { run } = noisyLaneRun({ reps: 6, dist: 200, lane: 1 })
  const fit = fitTrack(run)
  assert.ok(fit && Math.abs(fit.r - laneRadius(1)) < 1.5, 'fit on 200s')
  const line = { laps: [{ type: 'rep', t0: 0, t1: 100 }], pts: Array.from({ length: 100 }, (_, t) => [t, ...toLatLon(t * 4, 0), 0]) }
  assert.equal(fitTrack(line), null)
  assert.equal(snapToTrack(line, 2).snapped, null)
})

test('lanes changed on the watch: each part snaps to the lane set at the time', () => {
  const { run } = noisyLaneRun({ lane: 2, reps: 4 })
  // set lane 8 for the first two reps (the trace is lane 2, but snapping follows the setting)
  const t2 = run.laps.find(l => l.type === 'rep' && l.n === 3).t0
  run.lanes = [[0, 8], [t2, 2]]
  assert.equal(laneAt(run, 5), 8)
  assert.equal(laneAt(run, t2), 2)
  const s = snapToTrack(run)
  assert.equal(s.snapped.lane, 'watch')
  const reps = lapStats(s).filter(l => l.type === 'rep')
  // a lap of lane 8 run in 120 s: 453 m; lane 2: 407 m (each ±3 m for GPS drift)
  assert.ok(Math.abs(reps[0].gpsDist - laneLap(8) * 119 / 120) < 4, `rep 1 ${reps[0].gpsDist}`)
  assert.ok(Math.abs(reps[3].gpsDist - laneLap(2) * 119 / 120) < 3, `rep 4 ${reps[3].gpsDist}`)
  // without a lane list, the run's lane (or 1) is used
  assert.equal(laneAt({ lane: 5 }, 100), 5)
  assert.equal(laneAt({}, 100), 1)
})

/* ---------- pacing from an outer lane ---------- */
test('staying level with lane 1: only the bends are longer', () => {
  assert.equal(levelDist(400, 1), 400)
  assert.ok(Math.abs(levelDist(400, 2) - laneLap(2)) < 0.01)
  assert.ok(Math.abs(levelDist(1200, 8) - 3 * laneLap(8)) < 0.01)
  assert.ok(Math.abs(levelDist(200, 2) - 200 - (laneLap(2) - 400) / 2) < 0.01, '200 m has one bend')
  assert.ok(levelDist(100, 2) - 100 < 1, '100 m is nearly all home straight')
  for (let d = 10; d < 900; d += 10) assert.ok(levelDist(d, 3) - levelDist(d - 10, 3) >= 10 - 1e-9)
})

test('history: a session shrinks to its rep times and compares with its own kind', () => {
  const s = summarize(sampleRun())
  assert.equal(JSON.stringify(s.r), JSON.stringify([[400, 120, 120, 153], [400, 120, 120, 160]]))
  assert.equal(sessionKind(s), '400')
  assert.equal(sessionKind({ r: [[400], [800], [1200], [1200], [800], [400]] }), '400-800-1200-800-400')
  const a = sessionStats({ r: [[400, 120, 122, 150], [400, 120, 119, 0], [400, 120, 60, 170]] })
  assert.equal([a.reps, a.diff, a.off, a.hr].join(), '2,0.5,1.5,150', 'the rep cut short is left out')
  const list = Array.from({ length: 100 }, (_, i) => ({ ...s, s: s.s + i }))
  assert.deepEqual(unpackHistory(packHistory(list)), list)
  assert.ok(packHistory(list).length < 12_000)
  assert.throws(() => unpackHistory('AAAA'))
})
