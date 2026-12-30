/* Stand-ins for the Zepp OS APIs the watch extension and app use, recording what they do. */
export const sim = { now: 0, workoutStartedAt: null, workoutPausedAt: null, pausedMs: 0,
  pauseWorkout() { if (sim.workoutPausedAt == null) sim.workoutPausedAt = sim.now },
  resumeWorkout() { if (sim.workoutPausedAt != null) { sim.pausedMs += sim.now - sim.workoutPausedAt; sim.workoutPausedAt = null } },
  buzzes: [], widgets: [], storage: new Map(), distanceKm: 0, phone: null, requests: [], onRequest: null,
  gps: null, geoCbs: [], hr: 0, keyCb: null, files: new Map(), screen: {}, settings: new Map(), sideCalls: [], dnd: false }

/* @zos/ui */
export const widget = { FILL_RECT: 'FILL_RECT', ARC: 'ARC', TEXT: 'TEXT', BUTTON: 'BUTTON', CIRCLE: 'CIRCLE' }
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
  getType() { return { GENTLE_SHORT: 1, STRONG_SHORT: 2, CONTINUOUS: 9, PAUSE: 10, STANDARD_CROWN: 21, STRONG_CROWN: 22 } }
  start(pattern) { sim.buzzes.push({ at: sim.now, pattern }) }
  stop() {}
  setMode() {}
}

export class Geolocation {
  start() { sim.screen.gpsOn = true }
  stop() { sim.screen.gpsOn = false }
  onChange(cb) { sim.geoCbs.push(cb) }
  offChange(cb) { sim.geoCbs = sim.geoCbs.filter(c => c !== cb) }
  getStatus() { return sim.gps ? 'A' : 'V' }
  getLatitude() { return sim.gps ? sim.gps[0] : undefined }
  getLongitude() { return sim.gps ? sim.gps[1] : undefined }
}
export class Battery { getCurrent() { return sim.battery == null ? 80 : sim.battery } }
export class HeartRate {
  getCurrent() { return sim.hr }
  onCurrentChange() {}
  offCurrentChange() {}
}

/* @zos/interaction */
export const KEY_UP = 'UP', KEY_DOWN = 'DOWN', KEY_SELECT = 'SELECT', KEY_HOME = 'HOME', KEY_SHORTCUT = 'SHORTCUT', KEY_BACK = 'BACK'
export const KEY_EVENT_CLICK = 'click', KEY_EVENT_LONG_PRESS = 'long', KEY_EVENT_DOUBLE_CLICK = 'double'
export function onKey({ callback }) { sim.keyCb = callback }
export function offKey() { sim.keyCb = null }
export const GESTURE_UP = 'up', GESTURE_DOWN = 'down', GESTURE_LEFT = 'left', GESTURE_RIGHT = 'right'
export function onGesture({ callback }) { sim.gestureCb = callback }
export function offGesture() { sim.gestureCb = null }
export function onDigitalCrown({ callback }) { sim.crownCb = callback }
export function offDigitalCrown() { sim.crownCb = null }

/* @zos/display */
export function getBrightness() { return sim.screen.level == null ? 30 : sim.screen.level }
export function getAutoBrightness() { return sim.screen.auto == null ? true : sim.screen.auto }
export function setAutoBrightness({ autoBright }) { sim.screen.auto = autoBright }
export function setBrightness({ brightness }) { if (getAutoBrightness()) return 1; sim.screen.level = brightness; return 0 }
export function setPageBrightTime({ brightTime }) { sim.screen.bright = brightTime }
export function resetPageBrightTime() { sim.screen.bright = null }
export function pauseDropWristScreenOff() { sim.screen.wrist = 'kept on' }
export function resetDropWristScreenOff() { sim.screen.wrist = null }
export function pausePalmScreenOff() {}
export function resetPalmScreenOff() {}
export function setWakeUpRelaunch({ relaunch }) { sim.screen.relaunch = relaunch }

/* @zos/fs */
export function writeFileSync({ path, data }) { sim.files.set(path, data); if (sim.onWrite) sim.onWrite(path, data.length) }
export function readFileSync({ path }) { if (!sim.files.has(path)) throw new Error('no file'); return sim.files.get(path) }
export function rmSync({ path }) { sim.files.delete(path) }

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
  setItem(k, v) { sim.storage.set(k, v); if (sim.onWrite) sim.onWrite(k, v.length) }
  removeItem(k) { sim.storage.delete(k) }
  clear() { sim.storage.clear() }
}

/* @zos/utils */
export const px = v => v

/* @zeppos/zml */
export function BasePage(def) {
  def.request = req => {
    sim.requests.push(req)
    if (sim.onRequest) return sim.onRequest(req)
    return sim.phone ? Promise.resolve(sim.phone) : Promise.reject(new Error('no phone'))
  }
  return def
}
export function BaseApp(def) { return def }

/* @zeppos/zml/base-side (phone side service) */
export const settingsLib = {
  getItem: k => (sim.settings.has(k) ? sim.settings.get(k) : undefined),
  setItem: (k, v) => { sim.settings.set(k, String(v)) },
}
export function BaseSideService(def) { def.call = msg => sim.sideCalls.push(msg); return def }

/* @zos/settings */
export function getSystemMode() { return { DND: sim.dnd } }
