import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  buildTimeline, repEvents, parseFlex, encodeWorkout, decodeWorkout, createRunner, totals, startOffset, restFor, DEF_PACE,
} from '../core/pacer-core.js'

const st = { cueEvery: 100, countLen: 5, restMode: 'auto', leadIn: 10 }
const blk = (reps, dist, lapPace = 120, rest) => ({ reps, dist, pace: lapPace / 0.4, rest: rest ?? restFor(dist), restAfter: rest ?? restFor(dist) })

test('12 x 400 at 2:00/400: countdown 25-29 s into 100 m at 30 s, and so on to 400 m at 2:00', () => {
  const ev = repEvents(400, 0.3, st)
  const marks = ev.filter(e => e.kind !== 'count').map(e => [e.d, e.t])
  assert.deepEqual(marks, [[100, 30], [200, 60], [300, 90], [400, 120]])
  const firstCounts = ev.filter(e => e.kind === 'count' && e.d === 100).map(e => [e.k, e.t])
  assert.deepEqual(firstCounts, [[5, 25], [4, 26], [3, 27], [2, 28], [1, 29]])
  assert.deepEqual(ev.filter(e => e.kind === 'count' && e.k === 5).map(e => e.t), [25, 55, 85, 115])
})

test('800 m at 1:45/km: 100 m at 10.5 s, countdown from 5.5 s, 800 m at 1:24', () => {
  const ev = repEvents(800, 0.105, st)
  const m = ev.filter(e => e.kind !== 'count')
  assert.equal(m[0].t, 10.5)
  assert.equal(ev[0].t, 5.5)
  assert.ok(Math.abs(m.at(-1).t - 84) < 1e-9)
  assert.equal(m.length, 8)
})

test('counts never overlap the previous mark when marks are under 5 s apart', () => {
  const ev = repEvents(400, 0.04, st) // 4 s per 100 m
  for (let i = 1; i < ev.length; i++) assert.ok(ev[i].t > ev[i - 1].t)
})

test('ladder with 2 x 1200: rests 1:00 after 400 and 2:00 after 800+', () => {
  const blocks = [blk(1, 400), blk(1, 800), blk(2, 1200), blk(1, 800), blk(1, 400)]
  const segs = buildTimeline(blocks, st).filter(s => s.type !== 'lead')
  assert.deepEqual(segs.map(s => s.type === 'rep' ? s.dist : 'r' + s.dur),
    [400, 'r60', 800, 'r120', 1200, 'r120', 1200, 'r120', 800, 'r120', 400])
  assert.equal(DEF_PACE, 300)
})

test('pace typing without a colon', () => {
  assert.equal(parseFlex('5:00', true), 300)
  assert.equal(parseFlex('5.00', true), 300)
  assert.equal(parseFlex('5,00', true), 300)
  assert.equal(parseFlex('500', true), 300)
  assert.equal(parseFlex('5', true), 300)
  assert.equal(parseFlex('4.15', true), 255)
  assert.equal(parseFlex('5.3', true), 330)
  assert.equal(parseFlex('90', false), 90)
  assert.equal(parseFlex('130', false), 90)
})

test('workout code round trip', () => {
  const blocks = [blk(1, 400), blk(1, 800), blk(2, 1200), blk(1, 800), blk(1, 400)]
  blocks[2].restAfter = 180
  const code = encodeWorkout(blocks)
  assert.equal(code, '1x400@2:00r1:00, 1x800@2:00r2:00, 2x1200@2:00r2:00|3:00, 1x800@2:00r2:00, 1x400@2:00r1:00')
  assert.deepEqual(decodeWorkout(code), blocks)
  assert.deepEqual(decodeWorkout('12x400@2.00'), [blk(12, 400)])
  assert.deepEqual(decodeWorkout('4 x 800 @ 4:30/km r2:00'), [{ reps: 4, dist: 800, pace: 270, rest: 120, restAfter: 120 }])
  assert.throws(() => decodeWorkout('banana'), /Can't read/)
})

test('runner fires cues on time and follows the session through rest', () => {
  const R = createRunner([blk(2, 400)], st)
  const fired = []
  let now = 0
  fired.push(...R.start(now))
  while (!R.done && now < 400_000) { now += 50; for (const e of R.tick(now)) fired.push({ ...e, at: now }) }
  const rep1 = fired.filter(e => e.seg.type === 'rep' && e.seg.n === 1)
  assert.deepEqual(rep1.filter(e => e.kind === 'count' && e.d === 100).map(e => e.t), [25, 26, 27, 28, 29])
  // absolute fire times: lead 10 s + 30 s = 40 s for the 100 m mark
  assert.equal(rep1.find(e => e.kind === 'mark' && e.d === 100).at, 40_000)
  const go = fired.filter(e => e.kind === 'go').map(e => e.at)
  assert.deepEqual(go, [10_000, 10_000 + 120_000 + 60_000])
  assert.ok(R.done)
  assert.equal(fired.filter(e => e.stale).length, 0)
})

test('runner: pause holds the clock, goNow skips rest into a 5 s countdown', () => {
  const R = createRunner([blk(2, 400)], st)
  R.start(0)
  R.tick(10_000 + 120_000 + 5_000) // 5 s into rest
  assert.equal(R.current().type, 'rest')
  R.pause(135_000); R.tick(200_000); R.resume(200_000)
  assert.ok(Math.abs(R.vt - 5) < 1e-9)
  R.goNow(200_000)
  const ev = []
  for (let t = 200_000; t <= 206_000; t += 100) ev.push(...R.tick(t))
  assert.deepEqual(ev.filter(e => e.kind === 'count').map(e => e.k), [5, 4, 3, 2, 1])
  assert.equal(R.current().type, 'rep')
})

test('runner: manual rest waits until goNow', () => {
  const R = createRunner([blk(2, 200)], { ...st, restMode: 'manual' })
  R.start(0)
  R.tick(10_000 + 60_000 + 500_000)
  assert.equal(R.current().type, 'rest')
  assert.ok(R.view().waiting)
})

test('stale cues after an OS pause are flagged, not buzzed', () => {
  const R = createRunner([blk(1, 400)], st)
  R.start(0)
  const ev = R.tick(60_000) // jumped 60 s in one tick
  assert.ok(ev.filter(e => e.kind === 'count').every(e => e.stale))
})

test('totals and start offsets', () => {
  const t = totals([blk(12, 400)], st)
  assert.equal(t.total, 12 * 120 + 11 * 60 + 10)
  assert.equal(startOffset(300), 100)
  assert.equal(startOffset(1200), 0)
})

test('runner: goNow with a 3 s countdown', () => {
  const R = createRunner([blk(2, 400)], st)
  R.start(0)
  R.tick(1_000)
  R.goNow(1_000, 3) // during the 10 s get-ready
  const ev = []
  for (let t = 1_000; t <= 4_100; t += 100) ev.push(...R.tick(t))
  assert.deepEqual(ev.filter(e => e.kind === 'count').map(e => e.k), [3, 2, 1])
  assert.equal(ev.filter(e => e.kind === 'go').length, 1)
  assert.equal(R.current().type, 'rep')
})

test('runner: a pause noticed late is dated back', () => {
  const R = createRunner([blk(1, 400)], st)
  R.start(0)
  R.tick(30_000) // 20 s into the rep
  R.pause(31_200, 30_500)
  assert.ok(Math.abs(R.vt - 20.5) < 1e-9)
  R.resume(40_000)
  R.tick(41_000)
  assert.ok(Math.abs(R.vt - 21.5) < 1e-9)
})

test('runner: a held rest waits and says ready instead of go, then goNow starts the rep', () => {
  const R = createRunner([blk(2, 400)], st)
  let held = true
  R.hold = () => held
  R.start(0)
  const ev = []
  for (let t = 0; t <= 10_000 + 120_000 + 70_000; t += 100) ev.push(...R.tick(t))
  assert.equal(R.current().type, 'rest')
  assert.ok(R.view().waiting)
  const restEv = ev.filter(e => e.seg.type === 'rest').map(e => e.kind)
  assert.deepEqual(restEv.slice(-6), ['count', 'count', 'count', 'count', 'count', 'ready'])
  R.goNow(200_000, 3); held = false
  const after = []
  for (let t = 200_000; t <= 203_100; t += 100) after.push(...R.tick(t))
  assert.deepEqual(after.map(e => e.kind), ['count', 'count', 'count', 'go'])
  assert.equal(R.current().type, 'rep')
})

test('runner: a rest that is not held runs into the rep as before', () => {
  const R = createRunner([blk(2, 400)], st)
  R.hold = () => false
  R.start(0)
  R.tick(10_000 + 120_000 + 60_100)
  assert.equal(R.current().type, 'rep')
})

test('runner: save and load carries on the session, including a skipped rest', () => {
  const A = createRunner([blk(3, 400)], st)
  A.start(0)
  A.tick(10_000 + 120_000 + 10_000) // 10 s into rest 1
  A.goNow(140_000, 3)
  A.tick(141_000)
  const snap = JSON.parse(JSON.stringify(A.save()))
  const B = createRunner([blk(3, 400)], st).load(snap)
  const ev = []
  for (let t = 141_000; t <= 145_000; t += 100) ev.push(...B.tick(t))
  assert.deepEqual(ev.map(e => e.kind), ['count', 'go']) // 3 at 140 s and 2 at 141 s already done
  assert.equal(B.current().type, 'rep')
  assert.equal(B.view().rep.n, 2)
})

test('rest made longer, then saved and restored: the countdown stays at the new end', () => {
  const blocks = decodeWorkout('2x100@2:00r1:00'), R = createRunner(blocks, { cueEvery: 100, countLen: 5, restMode: 'auto', leadIn: 0 })
  R.start(0); R.tick(30_000 + 20_000) // 20 s into the rest
  R.addRest(15, 50_000)
  const R2 = createRunner(blocks, { cueEvery: 100, countLen: 5, restMode: 'auto', leadIn: 0 }).load(JSON.parse(JSON.stringify(R.save())))
  const cues = []
  for (let t = 50_000; t <= 106_000; t += 100) for (const e of R2.tick(t)) cues.push([t / 1000, e.kind])
  assert.deepEqual(cues.filter(c => c[1] === 'go').map(c => c[0]), [105], JSON.stringify(cues))
  assert.equal(cues.filter(c => c[1] === 'count')[0][0], 100)
})

test('pace changed on the way: reps to come move, the rep being run does not, and it survives a restore', () => {
  const st = { cueEvery: 100, countLen: 5, restMode: 'auto', leadIn: 0 }, blocks = decodeWorkout('3x400@2:00r1:00')
  const R = createRunner(blocks, st)
  R.start(0); R.tick(50_000)
  assert.equal(R.shiftPace(-4).n, 2)
  assert.equal(R.current().dur, 120)
  const R2 = createRunner(blocks, st).load(JSON.parse(JSON.stringify(R.save())))
  const ends = []
  for (let t = 50_000; t <= 480_000; t += 100) for (const e of R2.tick(t)) if (e.kind === 'finish' || (e.kind === 'mark' && e.d === 100)) ends.push(Math.round(t / 100) / 10)
  assert.deepEqual(ends, [120, 209, 296, 385, 472]) // rep 2 from 180 s and rep 3 from 356 s, 1:56 each
  assert.equal(R2.shiftPace(-1), null)
})
