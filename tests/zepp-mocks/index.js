/* Stand-ins for the Zepp OS APIs the watch extension uses, recording what it does. */
export const sim = { now: 0, workoutStartedAt: null, workoutPausedAt: null, pausedMs: 0,
  pauseWorkout() { if (sim.workoutPausedAt == null) sim.workoutPausedAt = sim.now },
  resumeWorkout() { if (sim.workoutPausedAt != null) { sim.pausedMs += sim.now - sim.workoutPausedAt; sim.workoutPausedAt = null } },
  buzzes: [], widgets: [], storage: new Map(), distanceKm: 0, phone: null, requests: [] }

/* @zos/ui */
export const widget = { FILL_RECT: 'FILL_RECT', ARC: 'ARC', TEXT: 'TEXT', BUTTON: 'BUTTON' }
export const prop = { MORE: 'MORE', VISIBLE: 'VISIBLE', TEXT: 'TEXT' }
export const align = { CENTER_H: 1, CENTER_V: 2, LEFT: 3 }
export const text_style = { ELLIPSIS: 1, NONE: 2, WRAP: 3 }
export function createWidget(type, opts) {
  const w = { type, ...opts, visible: true }
  w.setProperty = (p, v) => {
    if (p === prop.MORE) Object.assign(w, v)
    else if (p === prop.VISIBLE) w.visible = !!v
    else if (p === prop.TEXT) w.text = v
    return true
  }
  sim.widgets.push(w)
  return w
}

/* @zos/sensor */
export const VIBRATOR_SCENE_SHORT_STRONG = 3, VIBRATOR_SCENE_DURATION = 4, VIBRATOR_SCENE_STRONG_REMINDER = 6
export class Vibrator {
  getType() { return { GENTLE_SHORT: 1, STRONG_SHORT: 2, CONTINUOUS: 9, PAUSE: 10 } }
  start(pattern) { sim.buzzes.push({ at: sim.now, pattern }) }
  stop() {}
  setMode() {}
}

/* @zos/app-access */
const clock = s => { const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, x = s % 60; return (h ? `${h}:${String(m).padStart(2, '0')}` : `${m}`) + `:${String(x).padStart(2, '0')}` }
export function getSportData(opts, cb) {
  if (opts.type === 'duration') {
    const ms = sim.workoutStartedAt == null ? 0 : (sim.workoutPausedAt ?? sim.now) - sim.workoutStartedAt - sim.pausedMs
    cb({ code: 0, data: JSON.stringify([{ duration: clock(Math.floor(ms / 1000)), name: 'Duration' }]) })
  } else cb({ code: 0, data: JSON.stringify([{ distance: sim.distanceKm.toFixed(2), name: 'Distance' }]) })
  return true
}

/* @zos/storage */
export class LocalStorage {
  getItem(k, d) { return sim.storage.has(k) ? sim.storage.get(k) : d }
  setItem(k, v) { sim.storage.set(k, v) }
  removeItem(k) { sim.storage.delete(k) }
  clear() { sim.storage.clear() }
}

/* @zos/utils */
export const px = v => v

/* @zeppos/zml */
export function BasePage(def) {
  def.request = req => { sim.requests.push(req); return sim.phone ? Promise.resolve(sim.phone) : Promise.reject(new Error('no phone')) }
  return def
}
export function BaseApp(def) { return def }
