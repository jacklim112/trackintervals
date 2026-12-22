/*
 * Browser checks for the built web app (needs Playwright + Chromium; run `npm run build:web` first).
 *  1. The web app's timeline and cues match core/pacer-core.js (which the watch uses).
 *  2. Workout codes encode/decode the same in both.
 *  3. The installable-app bridge: media buttons (watch / headphones) pause, skip rest, add rest,
 *     and the media title shows live status. The service worker registers and caches the app.
 */
import { createServer } from 'node:http'
import { readFileSync, existsSync } from 'node:fs'
import { join, extname, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import assert from 'node:assert/strict'
import * as core from '../core/pacer-core.js'

const { chromium } = createRequire(import.meta.url)('playwright')
const root = join(dirname(fileURLToPath(import.meta.url)), '..', 'dist')
if (!existsSync(join(root, 'index.html'))) { console.error('Run npm run build:web first'); process.exit(1) }

const types = { '.html': 'text/html', '.js': 'text/javascript', '.webmanifest': 'application/manifest+json', '.png': 'image/png' }
const server = createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname)
  if (p.endsWith('/')) p += 'index.html'
  const f = join(root, p)
  if (!f.startsWith(root) || !existsSync(f)) { res.writeHead(404); return res.end() }
  res.writeHead(200, { 'content-type': types[extname(f)] || 'application/octet-stream' })
  res.end(readFileSync(f))
}).listen(0)
const url = `http://127.0.0.1:${server.address().port}/`

const workouts = [
  '12x400@2:00r1:00',
  '1x400@2:00r1:00, 1x800@2:00r2:00, 2x1200@2:00r2:00|3:00, 1x800@2:00r2:00, 1x400@2:00r1:00',
  '6x200@0:42r1:00',
  '3x1000@4:10/km r2:30, 4x300@1:05r0:45',
  '2x150@0:30r0:20',
]
const settingsList = [
  { cueEvery: 100, countLen: 5, restMode: 'auto', leadIn: 10 },
  { cueEvery: 200, countLen: 3, restMode: 'manual', leadIn: 20 },
]
const strip = segs => segs.map(s => ({
  type: s.type, dur: +s.dur.toFixed(6),
  ev: (s.events || []).filter(e => s.type === 'rep' || e.kind !== 'next').map(e => `${e.kind}:${e.k ?? ''}:${e.d ?? ''}@${e.t.toFixed(6)}`),
}))

let failures = 0
const check = (name, fn) => fn().then(() => console.log('ok  ', name), e => { failures++; console.log('FAIL', name, '\n', e.message) })

const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 400, height: 860 } })
const errors = []
page.on('pageerror', e => errors.push(e.message))
await page.goto(url)

await check('timeline and cues match the shared core', async () => {
  for (const code of workouts) for (const st of settingsList) {
    const blocks = core.decodeWorkout(code)
    const web = await page.evaluate(([blocks, st]) => {
      const segs = TrackPacer.buildTimeline({ blocks }, st)
      return segs.map(s => ({ type: s.type, dur: s.dur, events: s.events.map(e => ({ kind: e.kind, k: e.k, d: e.d, t: e.t })) }))
    }, [blocks, st])
    assert.deepEqual(strip(web), strip(core.buildTimeline(blocks, st)), `${code} ${JSON.stringify(st)}`)
  }
})

await check('workout codes agree', async () => {
  for (const code of workouts) {
    const blocks = core.decodeWorkout(code)
    const [webEnc, webDec] = await page.evaluate(([b, c]) => [TrackPacer.encodeWorkout(b), TrackPacer.decodeWorkout(c)], [blocks, code])
    assert.equal(webEnc, core.encodeWorkout(blocks))
    assert.deepEqual(webDec, blocks)
  }
})

await check('watch code panel shows the current session', async () => {
  await page.click('[data-preset="3"]')
  assert.equal(await page.textContent('#codeOut'), '1x400@2:00r1:00, 1x800@2:00r2:00, 2x1200@2:00r2:00, 1x800@2:00r2:00, 1x400@2:00r1:00')
  await page.click('.code-box summary')
  await page.fill('#codeIn', '5x600@1:50r1:30')
  await page.click('#codeApply')
  assert.match(await page.textContent('.block-title'), /5 × 600 m/)
})

await check('service worker registers and caches the app', async () => {
  await page.reload()
  const ok = await page.evaluate(async () => { const r = await navigator.serviceWorker.ready; return !!r.active })
  assert.ok(ok)
  const cached = await page.evaluate(async () => (await caches.keys()).length)
  assert.ok(cached >= 1)
})

await check('media buttons control the session', async () => {
  const p2 = await browser.newPage()
  await p2.addInitScript(() => {
    window.__h = {}
    const ms = navigator.mediaSession
    ms.setActionHandler = (a, fn) => { window.__h[a] = fn }
    HTMLMediaElement.prototype.play = function () { window.__playing = true; return Promise.resolve() }
    HTMLMediaElement.prototype.pause = function () { window.__playing = false }
  })
  await p2.clock.install()
  await p2.goto(url)
  await p2.click('[data-preset="0"]')
  await p2.$eval('#startBtn', b => b.click())
  await p2.clock.runFor(1500)
  assert.equal(await p2.evaluate(() => window.__playing), true, 'silent loop plays')
  assert.equal(await p2.evaluate(() => navigator.mediaSession.metadata.title), 'Get ready')
  await p2.clock.runFor(10_000 + 12_000)
  assert.equal(await p2.evaluate(() => navigator.mediaSession.metadata.title), 'Rep 1/12 · 400 m')
  assert.match(await p2.evaluate(() => navigator.mediaSession.metadata.artist), /^100 m in \d+ s$/)
  await p2.evaluate(() => window.__h.pause())
  assert.equal(await p2.evaluate(() => TrackPacer.E.paused), true, 'pause button pauses')
  await p2.clock.runFor(1500)
  assert.equal(await p2.evaluate(() => navigator.mediaSession.playbackState), 'paused')
  await p2.evaluate(() => window.__h.play())
  assert.equal(await p2.evaluate(() => TrackPacer.E.paused), false, 'play button resumes')
  await p2.clock.runFor(120_000) // into the rest
  assert.match(await p2.evaluate(() => navigator.mediaSession.metadata.title), /^Rest /)
  await p2.evaluate(() => window.__h.previoustrack())
  const restDur = await p2.evaluate(() => TrackPacer.E.segs[TrackPacer.E.i].dur)
  assert.equal(restDur, 75, 'previous adds 15 s of rest')
  await p2.evaluate(() => window.__h.nexttrack())
  await p2.clock.runFor(5_500)
  assert.equal(await p2.evaluate(() => TrackPacer.E.segs[TrackPacer.E.i].type), 'rep', 'next skips the rest')
  await p2.close()
})

await check('unlocking the phone does not slow the session clock', async () => {
  const p3 = await browser.newPage()
  await p3.goto(url)
  const lost = await p3.evaluate(async () => {
    const wait = ms => new Promise(r => setTimeout(r, ms))
    const E = TrackPacer.E
    document.querySelector('#startBtn').click()
    const t0 = performance.now()
    for (let i = 0; i < 3; i++) {
      await wait(200)
      for (const e = performance.now() + 700; performance.now() < e;); // timers held back, as with the screen off
      document.dispatchEvent(new Event('visibilitychange'))
    }
    await wait(100)
    return (performance.now() - t0) / 1000 - E.vt
  })
  assert.ok(Math.abs(lost) < 0.15, `lost ${lost.toFixed(2)} s`)
  await p3.close()
})

await check('the done screen shows the real time when a rest was skipped', async () => {
  const p4 = await browser.newPage()
  await p4.clock.install()
  await p4.goto(url)
  await p4.evaluate(() => { document.querySelector('#codeIn').value = '2x50@0:24r5:00'; document.querySelector('#codeApply').click(); document.querySelector('#startBtn').click() })
  await p4.clock.runFor(10_000 + 3000 + 2000)
  await p4.evaluate(() => TrackPacer.goNow())
  await p4.clock.runFor(5000 + 3500)
  const stats = await p4.$$eval('#doneSummary .v', v => v.map(x => x.textContent))
  assert.match(stats[2], /^0:1[34]$/, stats.join(' ')) // 3 s rep + 2 s rest + 5 s count + 3 s rep
  await p4.close()
})

assert.deepEqual(errors, [])
await browser.close()
server.close()
console.log(failures ? `${failures} check(s) failed` : 'All browser checks passed')
process.exit(failures ? 1 : 0)
