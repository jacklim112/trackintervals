/* Runs inside the Zepp phone app.
   - Hands the workout chosen on the settings page to the watch.
   - Receives a finished run from the watch in chunks and keeps the last few, so the
     settings page can open them on the Track Pacer website (.tcx for strava.com/upload). */
import { BaseSideService, settingsLib } from '@zeppos/zml/base-side'
import { unpackRun } from '../shared/run-file'

const DEFAULT_CODE = '12x400@2:00r1:00'
const KEEP = 5
const parts = {} // id -> { n, got: [] }

function current() {
  let settings = null
  try { settings = JSON.parse(settingsLib.getItem('settings') || 'null') } catch (e) {}
  return { code: settingsLib.getItem('workoutCode') || DEFAULT_CODE, settings }
}
function runs() { try { return JSON.parse(settingsLib.getItem('runs') || '[]') } catch (e) { return [] } }

function addChunk({ id, i, n, data }) {
  if (typeof id !== 'string' || !(n > 0) || !(i >= 0 && i < n) || typeof data !== 'string') return false
  const p = parts[id] || (parts[id] = { n, got: [] })
  p.got[i] = data
  let have = 0
  for (let k = 0; k < p.n; k++) if (typeof p.got[k] === 'string') have++
  if (have === p.n) {
    const packed = p.got.join('')
    delete parts[id]
    let meta = {}
    try { meta = unpackRun(packed) } catch (e) { return false } // damaged: the watch keeps it and can send again
    const start = meta.start || Number(id)
    const list = runs().filter(r => r.start !== start)
    list.unshift({ id, start, code: meta.code || '', packed })
    settingsLib.setItem('runs', JSON.stringify(list.slice(0, KEEP)))
  }
  return true
}

AppSideService(
  BaseSideService({
    onInit() {},
    onRequest(req, res) {
      if (req.method === 'GET_WORKOUT') res(null, current())
      else if (req.method === 'RUN_CHUNK') {
        let ok = false
        try { ok = addChunk(req.params || {}) } catch (e) {}
        res(null, { ok })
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
