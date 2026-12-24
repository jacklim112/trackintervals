/*
 * The settings page of Track Pacer Run (shown in the Zepp phone app), built with stand-ins for
 * Zepp's settings components: every control changes the stored settings, and the run links open
 * the run page with the right data. Also checks that the watch projects carry the current core.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { packRun, unpackRun, unpackHistory, summarize } from '../core/run-file.js'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

export async function settingsPage(stored = {}) {
  const out = await build({ entryPoints: [join(root, 'watch/track-pacer-app/setting/index.js')], bundle: true, write: false, format: 'iife', platform: 'neutral' })
  const store = new Map(Object.entries(stored)), ctx = { console, Date }
  const el = type => (props, children) => ({ type, props: props || {}, children: [].concat(children == null ? [] : children) })
  for (const c of ['View', 'Text', 'Link', 'Section', 'Image']) ctx[c] = el(c)
  for (const c of ['Button', 'Toggle', 'TextInput']) ctx[c] = props => ({ type: c, props, children: [] })
  ctx.AppSettingsPage = def => { ctx.def = def }
  vm.createContext(ctx)
  vm.runInContext(out.outputFiles[0].text, ctx)
  const p = { store }
  p.tree = () => ctx.def.build({ settingsStorage: { getItem: k => store.get(k), setItem: (k, v) => { store.set(k, v) } } })
  p.all = (type, node = p.tree()) => (node && typeof node === 'object' ? (node.type === type ? [node] : []).concat(...node.children.map(c => p.all(type, c))) : [])
  p.text = (node = p.tree()) => (typeof node === 'string' ? node : node ? node.children.map(c => p.text(c)).join('\n') : '')
  p.click = (label, nth = 0) => { const b = p.all('Button').filter(x => x.props.label === label)[nth]; assert.ok(b, `button ${label}`); b.props.onClick() }
  p.settings = () => JSON.parse(store.get('settings') || '{}')
  p.on = () => p.all('Button').filter(b => b.props.style.background === '#008F7C').map(b => b.props.label)
  return p
}
const run = (day, lap, reps = 4, dist = 400) => {
  const laps = [], pts = []
  let t = 0
  for (let i = 0; i < reps; i++) { laps.push({ type: 'rep', n: i + 1, of: reps, dist, pace: 300, t0: t, t1: t + lap }); t += lap; if (i < reps - 1) { laps.push({ type: 'rest', t0: t, t1: t + 60 }); t += 60 } }
  for (let s = 0; s < t; s++) pts.push([s, null, null, 150])
  return { v: 1, start: 1_790_000_000_000 + day * 864e5, code: `${reps}x${dist}@2:00r1:00`, lane: 2, laps, pts }
}
const stored = list => ({
  runs: JSON.stringify(list.map((r, i) => ({ id: `r${i}`, start: r.start, code: r.code, packed: packRun(r) }))),
  history: JSON.stringify(list.map(r => summarize(r))),
})

test('a new install builds, with Reps end on Lap', async () => {
  const p = await settingsPage()
  assert.match(p.text(), /No runs yet/)
  assert.ok(p.on().includes('When I press Lap'))
})

test('lanes for reps, warm-up and cool-down; unset ones follow the reps', async () => {
  const p = await settingsPage()
  p.click('2', 0) // reps
  assert.equal(JSON.stringify(p.settings()), '{"lane":2}', 'only what was changed is stored')
  assert.equal(p.on().filter(l => l === '2').length, 3)
  p.click('8', 1); p.click('8', 2)
  assert.equal(JSON.stringify(p.settings()), '{"lane":2,"laneWarm":8,"laneCool":8}')
  assert.match(p.text(), /you run 407 m in lane 2 while they run 400 m: 1:57\.9 per 400 m for their 2:00/)
})

test('cues, switches, session and pace', async () => {
  const p = await settingsPage()
  p.click('At the target time'); p.click('200 m'); p.click('Wait for Lap')
  p.all('Toggle')[1].props.onChange(false)
  assert.equal(JSON.stringify(p.settings()), '{"repEnd":"auto","cueEvery":200,"restMode":"manual","cooldown":false}')
  p.click('6 × 800'); p.click('+5'); p.click('−1')
  assert.equal(p.store.get('workoutCode'), '6x800@2:04r2:00')
})

test('runs open with their earlier sessions of the same kind; all sessions compare', async () => {
  const list = [run(0, 121), run(3, 119.4), run(5, 361, 3, 1200), run(7, 120.2, 6)]
  const p = await settingsPage(stored(list))
  assert.match(p.text(), /4 reps · on average 1\.0 s off target · 150 bpm/)
  const links = p.all('Link').slice(2).map(l => new URLSearchParams(l.props.source.split('#')[1]))
  assert.equal(links.length, 5)
  const [send, view] = p.all('Link').map(l => new URLSearchParams(l.props.source.split('#')[1]))
  assert.equal([send.get('go'), view.get('go')].join(), '1,')
  assert.equal(unpackRun(send.get('r')).start, list[3].start, 'latest run on top')
  assert.equal(unpackRun(links[0].get('r')).start, list[3].start, 'newest first')
  assert.equal(unpackHistory(links[0].get('h')).length, 3, 'the three 400 m sessions')
  assert.equal(links[1].get('h'), null, 'nothing to compare the 1200s with')
  assert.equal(links[4].get('r'), null)
  assert.equal(unpackHistory(links[4].get('h')).length, 4)
})

test('damaged storage does not blank the page', async () => {
  const p = await settingsPage({ runs: '{', history: 'x', settings: '[', workoutCode: 'nonsense' })
  assert.match(p.text(), /This code has an error/)
})

test('the watch projects carry the current core files', () => {
  for (const app of ['track-pacer-app', 'track-pacer-ext']) {
    const dir = join(root, 'watch', app, 'shared')
    for (const f of readdirSync(dir)) assert.equal(readFileSync(join(dir, f), 'utf8'), readFileSync(join(root, 'core', f), 'utf8'), `${app}/shared/${f}: run node scripts/sync-core.mjs`)
  }
})
