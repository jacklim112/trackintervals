/* Runs inside the Zepp phone app.
   - Hands the workout chosen on the settings page to the watch.
   - Receives a finished run from the watch in chunks and keeps the last few, so the
     settings page can open them on the Track Pacer website (.tcx for strava.com/upload). */
import { BaseSideService, settingsLib } from '@zeppos/zml/base-side'
import { unpackRun } from '../shared/run-file'

const DEFAULT_CODE = '12x400@2:00r1:00'
const KEEP = 10
const parts = {} // id -> { n, got: [] }

function current() {
  let settings = null
  try { settings = JSON.parse(settingsLib.getItem('settings') || 'null') } catch (e) {}
  return { code: settingsLib.getItem('workoutCode') || DEFAULT_CODE, settings }
}
function runs() { try { return JSON.parse(settingsLib.getItem('runs') || '[]') } catch (e) { return [] } }

/* Takes one piece of a run. `saved` is true only once the whole run is stored: the watch
   keeps its copy until then. This service can be restarted at any time and forget earlier
   pieces, so an incomplete run is answered with the pieces still `missing`. */
function addChunk({ id, i, n, data }) {
  if (typeof id !== 'string' || !(n > 0) || !(i >= 0 && i < n) || typeof data !== 'string') return { ok: false }
  if (runs().some(r => r.id === id)) return { ok: true, saved: true } // sent before, but the answer got lost
  let p = parts[id]
  if (!p || p.n !== n) p = parts[id] = { n, got: [] }
  p.got[i] = data
  const missing = []
  for (let k = 0; k < n; k++) if (typeof p.got[k] !== 'string') missing.push(k)
  if (missing.length) return { ok: true, saved: false, missing }
  const packed = p.got.join('')
  delete parts[id]
  const meta = unpackRun(packed) // throws when damaged: the watch keeps it and can send again
  const start = meta.start || Number(id)
  const list = runs().filter(r => r.start !== start)
  list.unshift({ id, start, code: meta.code || '', packed })
  // storage may be limited: drop the oldest runs before giving up on the new one
  for (let keep = Math.min(KEEP, list.length); keep >= 1; keep--) {
    const json = JSON.stringify(list.slice(0, keep))
    try { settingsLib.setItem('runs', json); if (settingsLib.getItem('runs') === json) return { ok: true, saved: true } } catch (e) {}
  }
  return { ok: false }
}

AppSideService(
  BaseSideService({
    onInit() {},
    onRequest(req, res) {
      if (req.method === 'GET_WORKOUT') res(null, current())
      else if (req.method === 'RUN_CHUNK') {
        let r = { ok: false }
        try { r = addChunk(req.params || {}) } catch (e) {}
        res(null, r)
      } else res('unknown method')
    },
    onSettingsChange({ key }) {
      // Send the change to the watch if Track Pacer Run is open there. When it isn't, the call
      // fails; that must not crash this service (the watch asks again when the app opens).
      if (key !== 'workoutCode' && key !== 'settings') return
      try {
        const p = this.call({ method: 'WORKOUT', params: current() })
        if (p && typeof p.catch === 'function') p.catch(() => {})
      } catch (e) {}
    },
    onRun() {},
    onDestroy() {},
  }),
)
