/* Standard sessions, shared by the watch app's workout menu and its phone settings page.
   lapSec = seconds per 400 m; rests follow the defaults (1:00 under 800 m, 2:00 from 800 m). */
const restFor = dist => (dist >= 800 ? 120 : 60)
const block = (reps, dist, lapSec) => ({ reps, dist, pace: lapSec / 0.4, rest: restFor(dist), restAfter: restFor(dist) })

export const PRESETS = [
  { id: '400', name: '400 m repeats', reps: 12, dist: 400 },
  { id: '200', name: '200 m repeats', reps: 10, dist: 200 },
  { id: '300', name: '300 m repeats', reps: 8, dist: 300 },
  { id: '600', name: '600 m repeats', reps: 6, dist: 600 },
  { id: '800', name: '800 m repeats', reps: 6, dist: 800 },
  { id: '1000', name: '1000 m repeats', reps: 5, dist: 1000 },
  { id: '1200', name: '1200 m repeats', reps: 4, dist: 1200 },
  { id: '1600', name: '1600 m repeats', reps: 3, dist: 1600 },
  { id: 'ladder', name: 'Ladder', detail: '400-800-1200-1200-800-400', build: l => [block(1, 400, l), block(1, 800, l), block(2, 1200, l), block(1, 800, l), block(1, 400, l)] },
  { id: 'pyramid', name: 'Pyramid', detail: '200-400-600-800-600-400-200', build: l => [200, 400, 600, 800, 600, 400, 200].map(d => block(1, d, l)) },
  { id: 'cutdown', name: 'Cut-down 800s', detail: '2 each at pace, −2 s, −4 s per 400', build: l => [block(2, 800, l), block(2, 800, l - 2), block(2, 800, l - 4)] },
  { id: 'prog1000', name: 'Prog. 1000s', detail: '5 reps, each 2 s per 400 faster', build: l => [0, 2, 4, 6, 8].map(d => block(1, 1000, l - d)) },
]
export const presetById = id => PRESETS.find(p => p.id === id) || PRESETS[0]
/* restAdj = seconds added to (or taken off) every rest of the session. */
export function presetBlocks(p, lapSec = 120, reps, restAdj = 0) {
  const blocks = p.build ? p.build(lapSec) : [block(Math.max(1, reps || p.reps), p.dist, lapSec)]
  const adj = r => Math.max(0, Math.min(1800, r + restAdj))
  return blocks.map(b => ({ ...b, rest: adj(b.rest), restAfter: adj(b.restAfter) }))
}
export const presetTitle = (p, reps) => (p.build ? p.name : `${Math.max(1, reps || p.reps)} × ${p.dist}`)
