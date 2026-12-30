/*
 * A recorded run, packed small enough to travel in a link, and turned into a .tcx file
 * that Strava (strava.com/upload) accepts. Pure JS: used by the watch app (packing),
 * the web app (unpacking + .tcx) and the tests.
 *
 * Run object:
 *   { v: 1, start: epoch ms, code: 'workout code', lane?, lanes?: [[t s, lane]], laps: [Lap], pts: [Point] }
 *   lanes = the lane chosen on the watch from time t on (changed during the session).
 *   lag = a point saved at second t shows where you were at t - lag (average age of the GPS fix, s).
 *   Lap   = { type: 'warmup'|'lead'|'rep'|'rest'|'cooldown', t0: s, t1: s, n?, of?, dist?, pace? }
 *           (t0/t1 seconds since start; dist m and pace s/km are the targets of a rep)
 *   Point = [t s since start (integer), lat|null, lon|null, hr (0 = none)]
 *           lat/lon null = no position recorded (rests, pauses): no distance counted.
 */

/* ---------- base64url ---------- */
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
export function bytesToB64(bytes) {
  let out = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i], b = bytes[i + 1], c = bytes[i + 2]
    const n = (a << 16) | ((b || 0) << 8) | (c || 0)
    out += B64[(n >> 18) & 63] + B64[(n >> 12) & 63]
    if (i + 1 < bytes.length) out += B64[(n >> 6) & 63]
    if (i + 2 < bytes.length) out += B64[n & 63]
  }
  return out
}
export function b64ToBytes(str) {
  const out = []
  let n = 0, bits = 0
  for (const ch of str) {
    const v = B64.indexOf(ch)
    if (v < 0) throw new Error('Bad run data')
    n = (n << 6) | v; bits += 6
    if (bits >= 8) { bits -= 8; out.push((n >> bits) & 255) }
  }
  return out
}
const utf8 = s => { const out = []; for (const ch of unescape(encodeURIComponent(s))) out.push(ch.charCodeAt(0)); return out }
const fromUtf8 = b => decodeURIComponent(escape(String.fromCharCode(...b)))

/* ---------- zigzag varints ---------- */
function putVar(out, v) {
  let z = v >= 0 ? v * 2 : -v * 2 - 1
  while (z >= 128) { out.push((z % 128) | 128); z = Math.floor(z / 128) }
  out.push(z)
}
function getVar(bytes, pos) {
  let z = 0, mul = 1, b
  do { b = bytes[pos.i++]; if (b === undefined) throw new Error('Bad run data'); z += (b & 127) * mul; mul *= 128 } while (b & 128)
  return z % 2 ? -(z + 1) / 2 : z / 2
}

const E6 = 1e6
/* Pack a run into a compact string: base64url(JSON header) + '.' + base64url(point stream). */
export function packRun(run) {
  const { pts, ...meta } = run
  const out = []
  let pt = 0, plat = 0, plon = 0, phr = 0
  for (const [t, lat, lon, hr] of pts) {
    const has = lat != null && lon != null
    putVar(out, (t - pt) * 2 + (has ? 1 : 0)); pt = t
    if (has) {
      const la = Math.round(lat * E6), lo = Math.round(lon * E6)
      putVar(out, la - plat); putVar(out, lo - plon); plat = la; plon = lo
    }
    const h = Math.round(hr || 0); putVar(out, h - phr); phr = h
  }
  return bytesToB64(utf8(JSON.stringify(meta))) + '.' + bytesToB64(out)
}
export function unpackRun(str) {
  const [head, body = ''] = String(str).trim().split('.')
  const meta = JSON.parse(fromUtf8(b64ToBytes(head)))
  const bytes = b64ToBytes(body), pos = { i: 0 }, pts = []
  let pt = 0, plat = 0, plon = 0, phr = 0
  while (pos.i < bytes.length) {
    const f = getVar(bytes, pos)
    const has = ((f % 2) + 2) % 2 === 1
    pt += (f - (has ? 1 : 0)) / 2
    let lat = null, lon = null
    if (has) { plat += getVar(bytes, pos); plon += getVar(bytes, pos); lat = plat / E6; lon = plon / E6 }
    phr += getVar(bytes, pos)
    pts.push([pt, lat, lon, phr])
  }
  return { ...meta, pts }
}

/* ---------- distances and laps ---------- */
export function haversine(a, b) {
  const R = 6371008.8, rad = Math.PI / 180
  const dLat = (b[0] - a[0]) * rad, dLon = (b[1] - a[1]) * rad
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * rad) * Math.cos(b[0] * rad) * Math.sin(dLon / 2) ** 2
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)))
}
/* Cumulative distance per point; only consecutive positioned points count. */
export function cumulative(pts) {
  const d = []
  let tot = 0, prev = null
  for (const p of pts) {
    if (p[1] != null) { if (prev) tot += haversine(prev, [p[1], p[2]]); prev = [p[1], p[2]] }
    else prev = null
    d.push(tot)
  }
  return d
}
const isMoving = l => l.type === 'rep' || l.type === 'warmup' || l.type === 'cooldown'
export function lapStats(run) {
  const cum = cumulative(run.pts), pts = run.pts, lag = run.lag || 0
  // distance at the last point up to time t
  const at = t => { let v = 0; for (let i = 0; i < pts.length && pts[i][0] <= t; i++) v = cum[i]; return v }
  // distance at the exact time t, between two points; a point saved at t shows where you were `lag` earlier
  const exact = t => {
    let i = -1
    while (i + 1 < pts.length && pts[i + 1][0] <= t + lag) i++
    if (i < 0) return 0
    // a point can repeat the fix of the second before (a late GPS update): use the fresh points around t
    let a = i, b = i + 1
    while (a > 0 && cum[a] === cum[a - 1] && i - a < 2) a--
    while (b < pts.length && cum[b] === cum[a]) b++
    const gap = b < pts.length ? pts[b][0] - pts[a][0] : 0
    if (!(gap > 0 && gap <= 3)) return cum[i]
    // you cross the line at the speed of the second before, then slow down: never past the next point
    const back = a ? pts[a][0] - pts[a - 1][0] : 0, step = cum[b] - cum[a]
    const speed = back > 0 && back <= 3 ? (cum[a] - cum[a - 1]) / back : step / gap
    return cum[a] + Math.min(step, (t + lag - pts[a][0]) * speed)
  }
  // A lap you run through ends mid-stride. A rest ends standing on the line.
  const end = i => (isMoving(run.laps[i]) ? exact(run.laps[i].t1) : at(run.laps[i].t1))
  return run.laps.map((l, i) => {
    const dist = Math.max(0, end(i) - (i ? end(i - 1) : at(l.t0))), time = l.t1 - l.t0
    const hrs = run.pts.filter(p => p[0] >= l.t0 && p[0] < l.t1 && p[3] > 0).map(p => p[3])
    return { ...l, time, gpsDist: dist, avgHr: hrs.length ? Math.round(hrs.reduce((a, b) => a + b, 0) / hrs.length) : null, maxHr: hrs.length ? Math.max(...hrs) : null }
  })
}

const LAP_NAME = { warmup: 'Warm-up', lead: 'Get ready', rep: 'Rep', rest: 'Rest', cooldown: 'Cool-down' }
export const lapName = l => (l.type === 'rep' ? `Rep ${l.n}/${l.of} · ${l.dist} m` : LAP_NAME[l.type] || l.type)

/* ---------- .tcx (Training Center XML) ---------- */
const iso = ms => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z')
const xml = s => String(s).replace(/[<>&]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c]))
export function runToTCX(run, { name = 'Track intervals' } = {}) {
  const cum = cumulative(run.pts)
  const laps = lapStats(run)
  const estimated = l => { const m = (run.filled || []).filter(f => f.lap === laps.indexOf(l)).reduce((a, f) => a + f.dist, 0); return m ? ` · includes about ${Math.round(m)} m estimated` : '' }
  const body = laps.map(l => {
    const idx = run.pts.map((p, i) => i).filter(i => run.pts[i][0] >= l.t0 && (run.pts[i][0] < l.t1 || l === laps[laps.length - 1]))
    const tps = idx.map(i => {
      const [t, lat, lon, hr] = run.pts[i]
      return '        <Trackpoint>' +
        `<Time>${iso(run.start + t * 1000)}</Time>` +
        (lat != null ? `<Position><LatitudeDegrees>${lat.toFixed(6)}</LatitudeDegrees><LongitudeDegrees>${lon.toFixed(6)}</LongitudeDegrees></Position>` : '') +
        `<DistanceMeters>${cum[i].toFixed(1)}</DistanceMeters>` +
        (hr > 0 ? `<HeartRateBpm><Value>${hr}</Value></HeartRateBpm>` : '') +
        '</Trackpoint>'
    }).join('\n')
    return `    <Lap StartTime="${iso(run.start + l.t0 * 1000)}">
      <TotalTimeSeconds>${l.time.toFixed(1)}</TotalTimeSeconds>
      <DistanceMeters>${l.gpsDist.toFixed(1)}</DistanceMeters>
      <Calories>0</Calories>
${l.avgHr ? `      <AverageHeartRateBpm><Value>${l.avgHr}</Value></AverageHeartRateBpm>\n      <MaximumHeartRateBpm><Value>${l.maxHr}</Value></MaximumHeartRateBpm>\n` : ''}      <Intensity>${l.type === 'rep' ? 'Active' : 'Resting'}</Intensity>
      <TriggerMethod>Manual</TriggerMethod>
      <Track>
${tps}
      </Track>
      <Notes>${xml(lapName(l) + estimated(l))}</Notes>
    </Lap>`
  }).join('\n')
  return `<?xml version="1.0" encoding="UTF-8"?>
<TrainingCenterDatabase xmlns="http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2">
  <Activities>
    <Activity Sport="Running">
      <Id>${iso(run.start)}</Id>
${body}
      <Notes>${xml(name)}${run.code ? xml(' · ' + run.code) : ''}</Notes>
    </Activity>
  </Activities>
  <Author xsi:type="Application_t" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><Name>Track Pacer</Name><Build><Version><VersionMajor>0</VersionMajor><VersionMinor>4</VersionMinor></Version></Build><LangID>en</LangID><PartNumber>000-00000-00</PartNumber></Author>
</TrainingCenterDatabase>
`
}

/* ---------- lane snapping (like the watch's Track Run) ----------
 * Fit a standard 400 m track (84.39 m straights, 36.5 m kerb radius) to the GPS points
 * of the reps, then move every point near the track onto the running line of the lane
 * you ran in. Lane n line: kerb + (n-1)·1.22 m + 0.20 m (lane 1: kerb + 0.30 m).
 * Lane 1 = 400.00 m a lap, lane 2 = 407.04 m, lane 8 = 453.03 m. */
export const TRACK = { straight: 84.39, kerb: 36.5, laneWidth: 1.22 }
export const laneRadius = lane => TRACK.kerb + (lane <= 1 ? 0.3 : (lane - 1) * TRACK.laneWidth + 0.2)
export const laneLap = lane => 2 * TRACK.straight + 2 * Math.PI * laneRadius(lane)
/* Pacing others: how far you run in `lane` to stay level with a lane 1 runner over a rep of
   `dist` metres that ends on the finish line. Only the bends are longer (400 m = 407 m in
   lane 2; 200 m = 203.5 m, as it has one bend). */
export function levelDist(dist, lane) {
  const bend = Math.PI * laneRadius(1), str = TRACK.straight, laps = Math.floor(dist / 400), rest = dist % 400
  const part = (from, len) => Math.max(0, Math.min(len, rest - from)) // walking back from the finish: home straight, bend, back straight, bend
  const bends = laps * 2 * bend + part(str, bend) + part(2 * str + bend, bend)
  return dist + bends * (laneRadius(lane) / laneRadius(1) - 1)
}

const EARTH = 6371008.8, RAD = Math.PI / 180
function projection(points) {
  const lat0 = points.reduce((a, p) => a + p[0], 0) / points.length
  const lon0 = points.reduce((a, p) => a + p[1], 0) / points.length
  const k = Math.cos(lat0 * RAD)
  return {
    toXY: ([lat, lon]) => [(lon - lon0) * RAD * EARTH * k, (lat - lat0) * RAD * EARTH],
    toLL: ([x, y]) => [lat0 + y / EARTH / RAD, lon0 + x / (EARTH * k) / RAD],
  }
}
/* Track frame: u along the straights, v across; returns [u, v] and the radial distance. */
function trackFrame(p, f) {
  const dx = p[0] - f.cx, dy = p[1] - f.cy, c = Math.cos(f.th), s = Math.sin(f.th)
  const u = dx * c + dy * s, v = -dx * s + dy * c, h = TRACK.straight / 2
  const rho = Math.abs(u) <= h ? Math.abs(v) : Math.hypot(Math.abs(u) - h, v)
  return { u, v, rho }
}
function median(a) { const b = [...a].sort((x, y) => x - y); return b.length ? b[b.length >> 1] : 0 }
function fitCost(xy, f) {
  const rhos = xy.map(p => trackFrame(p, f).rho)
  const r = median(rhos)
  let c = 0
  for (const rho of rhos) c += Math.min((rho - r) ** 2, 100) // outliers count at most 10 m
  return { cost: c / xy.length, r }
}

/* Fit the track to a run's rep positions. Returns { cx, cy, th, r, rms, n, proj } or null. */
export function fitTrack(run) {
  const reps = run.laps.filter(l => l.type === 'rep')
  const inRep = t => reps.some(l => t >= l.t0 && t <= l.t1)
  let pos = run.pts.filter(p => p[1] != null && inRep(p[0])).map(p => [p[1], p[2]])
  if (pos.length < 40) pos = run.pts.filter(p => p[1] != null).map(p => [p[1], p[2]])
  if (pos.length < 40) return null
  const proj = projection(pos)
  let xy = pos.map(proj.toXY)
  if (xy.length > 400) { const step = xy.length / 400; xy = Array.from({ length: 400 }, (_, i) => xy[Math.floor(i * step)]) }
  const mx = xy.reduce((a, p) => a + p[0], 0) / xy.length, my = xy.reduce((a, p) => a + p[1], 0) / xy.length
  // coarse grid: centre within ±40 m of the centroid, every 6° of rotation
  let best = []
  for (let dx = -40; dx <= 40; dx += 10) for (let dy = -40; dy <= 40; dy += 10) for (let deg = 0; deg < 180; deg += 6) {
    const f = { cx: mx + dx, cy: my + dy, th: deg * RAD }
    best.push({ f, cost: fitCost(xy, f).cost })
  }
  best.sort((a, b) => a.cost - b.cost)
  best = best.slice(0, 5)
  // pattern search from the best few
  let top = null
  for (const b of best) {
    let f = b.f, cost = b.cost, step = 5, astep = 3 * RAD, iter = 0
    while (step > 0.02 && iter++ < 1500) {
      let moved = false
      for (const [ddx, ddy, dth] of [[step, 0, 0], [-step, 0, 0], [0, step, 0], [0, -step, 0], [0, 0, astep], [0, 0, -astep]]) {
        const g = { cx: f.cx + ddx, cy: f.cy + ddy, th: f.th + dth }
        if (Math.hypot(g.cx - mx, g.cy - my) > 60) continue // the track can't be far from its own runners
        const c = fitCost(xy, g).cost
        if (c < cost) { f = g; cost = c; moved = true }
      }
      if (!moved) { step /= 2; astep /= 2 }
    }
    if (!top || cost < top.cost) top = { f, cost }
  }
  const { r } = fitCost(xy, top.f)
  // a track fit needs points close to one stadium shape of a sensible radius
  if (top.cost > 25 || r < 30 || r > 52) return null
  return { ...top.f, r, rms: Math.sqrt(top.cost), n: xy.length, proj }
}

/* Lane at time t: from the watch's lane changes, else the run's lane, else 1. */
export function laneAt(run, t) {
  let lane = run.lane || 1
  for (const [t0, l] of run.lanes || []) if (t0 <= t) lane = l
  return lane
}

/* New run with points near the track moved onto the lane's running line.
   lane = a number for every point, or null to follow the lanes set on the watch. */
export function snapToTrack(run, lane = null, fit = fitTrack(run)) {
  if (!fit) return { ...run, snapped: null }
  const h = TRACK.straight / 2
  const c = Math.cos(fit.th), s = Math.sin(fit.th)
  let moved = 0
  const pts = run.pts.map(p => {
    if (p[1] == null) return p
    const q = fit.proj.toXY([p[1], p[2]])
    const { u, v, rho } = trackFrame(q, fit)
    if (Math.abs(rho - fit.r) > 15) return p // off the track (e.g. a jog outside): keep as recorded
    const rl = laneRadius(lane != null ? lane : laneAt(run, p[0]))
    let su, sv
    if (Math.abs(u) <= h) { su = u; sv = Math.sign(v || 1) * rl }
    else { const eu = Math.sign(u) * h, a = Math.atan2(v, u - eu); su = eu + rl * Math.cos(a); sv = rl * Math.sin(a) }
    const [lat, lon] = fit.proj.toLL([fit.cx + su * c - sv * s, fit.cy + su * s + sv * c])
    moved++
    return [p[0], Math.round(lat * 1e6) / 1e6, Math.round(lon * 1e6) / 1e6, p[3]]
  })
  return { ...run, pts, snapped: { lane: lane != null ? lane : 'watch', moved, rms: fit.rms } }
}

/* ---------- gaps ----------
 * The watch can freeze the app for a while (e.g. behind a low battery message): seconds go
 * missing in the middle of running. On a track the way between is known: along the lane from
 * where you were to where you were next, plus whole laps. The number of laps is the one that
 * fits your speed around the gap best. Give it a run that is snapped to the track.
 * Returns the run with a point for each missing second and
 *   filled: [{ t0, t1, dist, lap (index) }], gaps: [the same, not possible to fill]. */
const GAP_MIN = 6
export function fillGaps(run, lane = null, fit = fitTrack(run)) {
  const pts = run.pts, filled = [], gaps = [], out = []
  const h = TRACK.straight / 2
  const lapOf = t => run.laps.findIndex(l => t >= l.t0 && t <= l.t1)
  // metres along the lane, anticlockwise from the end of the straight at v < 0, and back
  const along = (p, r) => {
    const { u, v, rho } = trackFrame(fit.proj.toXY([p[1], p[2]]), fit), B = Math.PI * r
    if (Math.abs(rho - fit.r) > 15) return null
    if (u > h) return r * (Math.atan2(v, u - h) + Math.PI / 2)
    if (u >= -h) return v > 0 ? B + (h - u) : 2 * B + TRACK.straight + (u + h)
    const a = Math.atan2(v, u + h)
    return B + TRACK.straight + r * ((a < 0 ? a + 2 * Math.PI : a) - Math.PI / 2)
  }
  const place = (d, r) => {
    const B = Math.PI * r, L = 2 * B + 2 * TRACK.straight
    d = ((d % L) + L) % L
    let u, v
    if (d < B) { const a = d / r - Math.PI / 2; u = h + r * Math.cos(a); v = r * Math.sin(a) }
    else if (d < B + TRACK.straight) { u = h - (d - B); v = r }
    else if (d < 2 * B + TRACK.straight) { const a = (d - B - TRACK.straight) / r + Math.PI / 2; u = -h + r * Math.cos(a); v = r * Math.sin(a) }
    else { u = -h + (d - 2 * B - TRACK.straight); v = -r }
    const c = Math.cos(fit.th), s = Math.sin(fit.th)
    return fit.proj.toLL([fit.cx + u * c - v * s, fit.cy + u * s + v * c]).map(x => Math.round(x * 1e6) / 1e6)
  }
  // speed over up to 60 s without gaps, going from point i in direction dir; null under 15 s
  const speed = (i, dir) => {
    let d = 0, j = i
    while (pts[j + dir] && pts[j + dir][1] != null && Math.abs(pts[j + dir][0] - pts[j][0]) <= 2 && Math.abs(pts[j + dir][0] - pts[i][0]) <= 60 && lapOf(pts[j + dir][0]) === lapOf(pts[i][0])) {
      d += haversine([pts[j][1], pts[j][2]], [pts[j + dir][1], pts[j + dir][2]]); j += dir
    }
    const t = Math.abs(pts[j][0] - pts[i][0])
    return t >= 15 ? { v: d / t, j } : null
  }
  for (let i = 0; i < pts.length; i++) {
    out.push(pts[i])
    const a = pts[i], b = pts[i + 1]
    if (!b || a[1] == null || b[1] == null || b[0] - a[0] < GAP_MIN) continue
    const lap = lapOf(a[0]), dt = b[0] - a[0]
    if (lap < 0 || lap !== lapOf(b[0]) || !isMoving(run.laps[lap])) continue
    const gap = { t0: a[0], t1: b[0], lap, dist: null }
    const r = laneRadius(lane != null ? lane : laneAt(run, a[0])), L = 2 * Math.PI * r + 2 * TRACK.straight
    const before = speed(i, -1), after = speed(i + 1, 1), known = [before, after].filter(Boolean)
    const sa = fit && along(a, r), sb = fit && along(b, r)
    if (!known.length || sa == null || sb == null || !fit) { gaps.push(gap); continue }
    // which way round: from the last few seconds before (or after) the gap
    const [p, q] = before ? [pts[Math.max(before.j, i - 8)], a] : [b, pts[Math.min(after.j, i + 9)]]
    const step = along(q, r) - along(p, r), dir = (step > L / 2 ? step - L : step < -L / 2 ? step + L : step) < 0 ? -1 : 1
    const want = known.reduce((x, k) => x + k.v, 0) / known.length * dt
    const part = (((sb - sa) * dir) % L + L) % L
    const dist = part + Math.max(0, Math.round((want - part) / L)) * L
    if (want / dt < 1 || dist < want * 0.6 || dist > want * 1.5) { gaps.push(gap); continue }
    for (let t = a[0] + 1; t < b[0]; t++) out.push([t, ...place(sa + dir * dist * (t - a[0]) / dt, r), 0])
    filled.push({ ...gap, dist })
  }
  return { ...run, pts: out, filled, gaps }
}

/* ---------- history: a few hundred characters per session, to compare many of them ---------- */
/* { s: start ms, c: workout code, r: [[metres, target s, time s, average heart rate or 0], …] } */
export function summarize(run) {
  const r1 = x => Math.round(x * 10) / 10
  return { s: run.start, c: run.code || '', r: lapStats(run).filter(l => l.type === 'rep').map(l => [l.dist, r1(l.dist * l.pace / 1000), r1(l.time), l.avgHr || 0]) }
}
/* Sessions with the same rep distances in the same order compare with each other, whatever
   the pace or number of repeats: '400' for 10 x 400 and 12 x 400. */
export const sessionKind = sum => sum.r.map(x => x[0]).filter((d, i, a) => i === 0 || d !== a[i - 1]).join('-')
/* Averages of one session: seconds from target (+ = slower), how far off either way, heart rate.
   Reps cut short (under 85% of the target time) don't count, unless all were. */
export function sessionStats(sum) {
  const full = sum.r.filter(x => x[2] >= x[1] * 0.85), r = full.length ? full : sum.r
  const n = r.length, avg = f => (n ? r.reduce((a, x) => a + f(x), 0) / n : null)
  const hr = r.filter(x => x[3] > 0)
  return { reps: n, time: avg(x => x[2]), target: avg(x => x[1]), diff: avg(x => x[2] - x[1]), off: avg(x => Math.abs(x[2] - x[1])), hr: hr.length ? Math.round(hr.reduce((a, x) => a + x[3], 0) / hr.length) : null }
}
const ascii = s => { const b = []; for (let i = 0; i < s.length; i++) b.push(s.charCodeAt(i) & 127); return b }
export const packHistory = list => bytesToB64(ascii(JSON.stringify(list)))
export function unpackHistory(str) {
  const list = JSON.parse(b64ToBytes(str).map(b => String.fromCharCode(b)).join(''))
  if (!Array.isArray(list)) throw new Error('not a history')
  return list.filter(x => x && x.s > 0 && Array.isArray(x.r))
}
