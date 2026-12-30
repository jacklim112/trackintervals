/*
 * Track Pacer core: the session model and cue timing shared by every client.
 *
 * Pure JavaScript, no DOM, no platform APIs. It runs in Node (tests), in the
 * browser, and on Zepp OS (the watch extension copies this file at build time).
 *
 * Units: distances in metres, times in seconds, pace in seconds per km.
 * A "block" is { reps, dist, pace, rest, restAfter } where `rest` is the rest
 * between reps of the block and `restAfter` the rest before the next block.
 */

export const DEF_PACE = 300 // 2:00 per 400 m = 5:00 per km
export const restFor = dist => (dist >= 800 ? 120 : 60) // 1:00 under 800 m, 2:00 from 800 m

export const DEFAULT_SETTINGS = Object.freeze({
  cueEvery: 100, // count into every 100 / 200 / 400 m
  countLen: 5, // 5-4-3-2-1 (or 3)
  restMode: 'auto', // 'auto' starts the next rep; 'manual' waits for a tap
  leadIn: 10, // get-ready seconds after Start
  repEnd: 'auto', // 'auto' ends a rep at its target time; 'lap' keeps it going until R.endRep (createRunner only)
})

/* ---------------- time formatting and parsing ---------------- */

export function parseTime(str) {
  str = String(str).trim().replace(/,/g, '.').replace(/[’'′]/g, ':')
  if (!str) return NaN
  const parts = str.split(':')
  if (parts.length > 3) return NaN
  let t = 0
  for (const p of parts) {
    if (p === '' || isNaN(+p)) return NaN
    t = t * 60 + +p
  }
  return t
}

/* Phone number pads often have no colon: accept 5:00, 5.00, 5,00, 5 00, 500 and 5.
 * "m.ss" reads as minutes and seconds; a bare number of one or two digits is
 * minutes when bareIsMinutes, else seconds. */
export function parseFlex(str, bareIsMinutes) {
  str = String(str).trim()
  if (!str) return NaN
  if (str.includes(':')) return parseTime(str)
  const m = str.match(/^(\d+)\s*[.,\s'’-]\s*(\d{1,2})$/)
  if (m) {
    const sec = m[2].length === 1 ? +m[2] * 10 : +m[2]
    return sec < 60 ? +m[1] * 60 + sec : NaN
  }
  if (/^\d+$/.test(str)) {
    if (str.length >= 3) {
      const ss = +str.slice(-2)
      return ss < 60 ? +str.slice(0, -2) * 60 + ss : NaN
    }
    return bareIsMinutes ? +str * 60 : +str
  }
  return NaN
}

export function fmt(sec, dec = 0) {
  if (!isFinite(sec)) return '–'
  const f = Math.pow(10, dec)
  let tot = Math.round(Math.abs(sec) * f) / f
  const h = Math.floor(tot / 3600)
  tot -= h * 3600
  const m = Math.floor(tot / 60)
  const s = tot - m * 60
  let ss = s.toFixed(dec)
  if (s < 10) ss = '0' + ss
  return (sec < 0 ? '-' : '') + (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + ss
}
export const fmtPace = sec => fmt(sec, Math.abs(sec * 10 - Math.round(sec) * 10) > 0.05 ? 1 : 0)

/* ---------------- session model ---------------- */

export function marksFor(dist, every) {
  const m = []
  for (let d = every; d < dist - 0.001; d += every) m.push(d)
  m.push(dist)
  return m
}

/* Cue events inside one rep, times relative to the rep's start.
 * For a mark reached at time t: counts at t-countLen … t-1, then the mark.
 * Counts that would overlap the previous mark (or the start) are dropped. */
export function repEvents(dist, spm, st) {
  const ev = []
  let prev = 0
  const marks = marksFor(dist, st.cueEvery)
  marks.forEach((d, i) => {
    const t = d * spm
    for (let k = st.countLen; k >= 1; k--) {
      const tc = t - k
      if (tc > prev + 0.4) ev.push({ t: tc, kind: 'count', k, d })
    }
    ev.push({ t, kind: i === marks.length - 1 ? 'finish' : 'mark', d })
    prev = t
  })
  return ev
}

/* 10-second warning, then countLen…1 and Go at the end of a rest or lead-in. */
export function countdownEvents(dur, st, from = 0) {
  const ev = []
  if (dur - from >= 20) ev.push({ t: dur - 10, kind: 'ten' })
  for (let k = st.countLen; k >= 1; k--) {
    const t = dur - k
    if (t >= from - 0.01) ev.push({ t: Math.max(from, t), kind: 'count', k })
  }
  ev.push({ t: dur, kind: 'go' })
  return ev
}

function restEvents(seg, st) {
  const ev = []
  if (seg.next && seg.dur >= 8) ev.push({ t: 1.6, kind: 'next' })
  if (st.restMode === 'manual') {
    if (seg.dur >= 20) ev.push({ t: seg.dur - 10, kind: 'ten' })
    ev.push({ t: seg.dur, kind: 'ready' })
  } else ev.push(...countdownEvents(seg.dur, st, 0))
  return ev.sort((a, b) => a.t - b.t)
}

/* The whole session as segments: lead-in, then rep, rest, rep, … */
export function buildTimeline(blocks, settings = {}) {
  const st = { ...DEFAULT_SETTINGS, ...settings }
  const segs = [{ type: 'lead', dur: st.leadIn }]
  const totalReps = blocks.reduce((a, b) => a + b.reps, 0)
  let n = 0
  blocks.forEach((b, bi) => {
    for (let r = 0; r < b.reps; r++) {
      const spm = b.pace / 1000
      segs.push({
        type: 'rep', bi, r, n: ++n, of: totalReps, dist: b.dist, pace: b.pace, spm,
        dur: b.dist * spm, reps: b.reps,
        marks: marksFor(b.dist, st.cueEvery).map(d => ({ d, t: d * spm })),
      })
      const last = bi === blocks.length - 1 && r === b.reps - 1
      if (!last) segs.push({ type: 'rest', dur: r < b.reps - 1 ? b.rest : b.restAfter, between: r === b.reps - 1 })
    }
  })
  segs.forEach((s, i) => {
    s.next = segs.slice(i + 1).find(x => x.type === 'rep') || null
    s.prev = segs.slice(0, i).reverse().find(x => x.type === 'rep') || null
    if (s.type === 'rep') s.events = repEvents(s.dist, s.spm, st)
    else if (s.type === 'lead') s.events = [{ t: 0, kind: 'lead' }, ...countdownEvents(s.dur, st, 0.5)]
    else s.events = restEvents(s, st)
  })
  return segs
}

export function totals(blocks, settings = {}) {
  const st = { ...DEFAULT_SETTINGS, ...settings }
  let reps = 0, dist = 0, run = 0, rest = 0
  blocks.forEach((b, bi) => {
    reps += b.reps
    dist += b.reps * b.dist
    run += (b.reps * b.dist * b.pace) / 1000
    rest += Math.max(0, b.reps - 1) * b.rest + (bi < blocks.length - 1 ? b.restAfter : 0)
  })
  return { reps, dist, run, rest, total: run + rest + st.leadIn }
}

/* Lane 1 of a standard 400 m track, distances measured anticlockwise from the
 * finish line. Every rep ends on the finish line, so a rep starts this far
 * past it. */
export const startOffset = dist => (400 - (dist % 400)) % 400

/* ---------------- workout code ----------------
 * A short text form of a session that survives copy and paste between the
 * phone app, the Zepp app settings page and a chat message:
 *
 *   12x400@2:00r1:00
 *   1x400@2:00r1:00, 1x800@2:00r2:00, 2x1200@2:00r2:00, 1x800@2:00r2:00, 1x400@2:00
 *   4x800@4:30/km r2:00|3:00        ("|3:00" = rest before the next block)
 *
 * Pace is per 400 m unless followed by /km. A missing rest uses the default
 * (1:00 under 800 m, 2:00 from 800 m). */
export function encodeWorkout(blocks) {
  return blocks
    .map((b, i) => {
      let s = `${b.reps}x${b.dist}@${fmtPace(b.pace * 0.4)}r${fmt(b.rest)}`
      if (i < blocks.length - 1 && b.restAfter !== b.rest) s += `|${fmt(b.restAfter)}`
      return s
    })
    .join(', ')
}

export function decodeWorkout(code) {
  const parts = String(code).split(/[,;\n]+/).map(s => s.trim()).filter(Boolean)
  if (!parts.length) throw new Error('Empty workout code')
  const re = /^(\d+)\s*[x×*]\s*(\d+)\s*m?\s*@\s*([\d:.,]+)\s*(\/\s*(km|400m?|lap))?\s*(?:r\s*([\d:.,]+))?\s*(?:\|\s*([\d:.,]+))?$/i
  return parts.map(p => {
    const m = p.match(re)
    if (!m) throw new Error(`Can't read "${p}". Use the form 12x400@2:00r1:00`)
    const reps = +m[1], dist = +m[2]
    const perKm = m[5] && /km/i.test(m[5])
    const t = parseFlex(m[3], true)
    const pace = perKm ? t : t / 0.4
    if (!(reps >= 1 && reps <= 60)) throw new Error(`Reps must be 1–60 in "${p}"`)
    if (!(dist >= 50 && dist <= 20000)) throw new Error(`Distance must be 50–20000 m in "${p}"`)
    if (!(pace >= 60 && pace <= 1200)) throw new Error(`Pace out of range in "${p}"`)
    const rest = m[6] != null ? parseFlex(m[6], false) : restFor(dist)
    const restAfter = m[7] != null ? parseFlex(m[7], false) : rest
    if (!(rest >= 0 && rest <= 1800) || !(restAfter >= 0 && restAfter <= 1800)) throw new Error(`Rest out of range in "${p}"`)
    return { reps, dist, pace: Math.round(pace * 1000) / 1000, rest: Math.round(rest), restAfter: Math.round(restAfter) }
  })
}

/* ---------------- session runner ----------------
 * Drives a timeline from a clock you pass in (milliseconds). Call tick(now)
 * often; it returns the cue events that became due since the last tick.
 * Used by the watch extension; the web app has its own copy of this logic
 * with audio scheduling, and tests check that the two agree. */
const EPS = 1e-6 // float slack when the clock is summed from many small steps

/* A pace (s per km) moved by `sec` seconds per 400 m, kept between 0:40 and 5:00 per 400 m. */
export const shiftLap = (pace, sec) => Math.max(40, Math.min(300, Math.round((pace * 0.4 + sec) * 10) / 10)) / 0.4

export function createRunner(blocks, settings = {}) {
  const st = { ...DEFAULT_SETTINGS, ...settings }
  const segs = buildTimeline(blocks, st)
  const R = { segs, st, i: 0, vt: 0, running: false, paused: false, done: false, last: 0, forced: new Set() }

  /* R.hold: optional () => boolean. While it returns true, a rest that runs out waits
     (like tap-to-start) instead of starting the rep, e.g. while the watch workout is paused. */
  R.hold = null
  const holding = () => !!(R.hold && R.hold())
  const isWaiting = s => s.type === 'rest' && !R.forced.has(s) && (st.restMode === 'manual' || holding())
  // a rep that runs past its target until R.endRep, so its real time is known
  const isOpen = s => s.type === 'rep' && st.repEnd === 'lap' && !R.forced.has(s)

  R.start = now => { R.running = true; R.paused = false; R.last = now; R.i = 0; R.vt = 0; R.done = false; return R.tick(now) }
  /* `at` (optional, <= now) dates the pause back, e.g. when it is noticed late. */
  R.pause = (now, at) => {
    R.tick(now)
    if (at != null && at < now && !R.paused) R.vt = Math.max(0, R.vt - (now - at) / 1000)
    R.paused = true
  }
  R.resume = now => { R.last = now; R.paused = false }
  /* Leave out `ms` of time that has not been ticked yet (a pause noticed only afterwards). */
  R.skipTime = ms => { if (!R.paused) R.last += ms }
  R.current = () => segs[R.i]
  /* Seconds until the next cue (or the end of this segment); null when nothing is due.
     Lets a slow UI loop wake up exactly on a cue instead of up to one loop late. */
  R.nextEventIn = () => {
    if (!R.running || R.done || R.paused) return null
    const s = segs[R.i]
    let t = isWaiting(s) || isOpen(s) ? Infinity : s.dur
    for (const ev of s.events) if (!ev.done && ev.t < t) t = ev.t
    return t === Infinity ? null : Math.max(0, t - R.vt)
  }

  /* Skip the rest / lead-in: start a countdown now, `len` seconds (default countLen);
     no-op if the segment ends sooner anyway. */
  R.goNow = (now, len = st.countLen) => {
    R.tick(now)
    const s = segs[R.i]
    if (!s || s.type === 'rep') return
    const waiting = isWaiting(s)
    if (!waiting && s.dur - R.vt <= len + 0.01) return
    R.forced.add(s)
    s.dur = R.vt + len
    for (const ev of s.events) ev.done = true
    s.events = s.events.concat(countdownEvents(s.dur, { ...st, countLen: len }, R.vt).filter(e => e.kind !== 'ten'))
  }

  /* End the current rep now (the runner is at the line, early or late, or cuts it short)
     and move on to what follows it. Returns the events of the move, like tick. */
  R.endRep = now => {
    if (!R.running || R.done) return []
    if (R.paused) R.resume(now)
    R.tick(now)
    const s = segs[R.i]
    if (!s || s.type !== 'rep') return []
    for (const ev of s.events) ev.done = true
    s.dur = R.vt
    R.forced.add(s)
    return R.tick(now)
  }

  const paceRep = (s, pace) => {
    s.pace = pace; s.spm = pace / 1000; s.dur = s.dist * s.spm
    s.marks = marksFor(s.dist, st.cueEvery).map(d => ({ d, t: d * s.spm }))
    s.events = repEvents(s.dist, s.spm, st)
  }
  /* Make every rep that hasn't started `sec` seconds per 400 m slower (or faster, below 0).
     The rep being run keeps its pace. Returns the next rep, or null when none is left. */
  R.shiftPace = sec => {
    const later = R.done ? [] : segs.slice(R.i + 1).filter(s => s.type === 'rep')
    for (const s of later) paceRep(s, shiftLap(s.pace, sec))
    return later[0] || null
  }

  R.addRest = (sec, now) => {
    R.tick(now)
    const s = segs[R.i]
    if (!s || s.type !== 'rest') return
    s.dur = Math.max(s.dur, R.vt) + sec
    if (isWaiting(s)) s.events = s.events.filter(e => e.done).concat([{ t: s.dur, kind: 'ready' }])
    else s.events = s.events.filter(e => e.done || e.kind === 'next').concat(countdownEvents(s.dur, st, R.vt).filter(e => e.t >= R.vt)).sort((a, b) => a.t - b.t)
  }

  /* Returns due events, each { ...event, seg, stale }. Stale events (more than
   * 1.5 s late, e.g. after the app was paused by the OS) are reported but should
   * not buzz. */
  R.tick = now => {
    const out = []
    if (!R.running || R.done) return out
    if (!R.paused) R.vt += Math.max(0, now - R.last) / 1000
    R.last = now
    if (R.paused) return out
    for (let guard = 0; guard < 1000; guard++) {
      const s = segs[R.i]
      for (const ev of s.events) {
        if (!ev.done && ev.t <= R.vt + EPS) {
          ev.done = true
          // held rest: the rep won't start yet, so "go" becomes "ready"
          const kind = ev.kind === 'go' && s.type === 'rest' && isWaiting(s) ? 'ready' : ev.kind
          out.push({ ...ev, kind, seg: s, segIndex: R.i, late: R.vt - ev.t, stale: R.vt - ev.t > 1.5 })
        }
      }
      if (!isWaiting(s) && !isOpen(s) && R.vt >= s.dur - EPS) {
        if (R.i === segs.length - 1) { R.done = true; R.running = false; break }
        R.vt -= s.dur
        R.i++
        continue
      }
      break
    }
    return out
  }

  /* Save / restore progress (e.g. if the watch closes the app mid-session). Time keeps
     running while closed: the next tick catches up, flagging missed cues as stale. */
  const plain = s => s.events.map(e => ({ t: e.t, kind: e.kind, k: e.k, d: e.d, done: !!e.done }))
  R.save = () => ({
    i: R.i, vt: R.vt, last: R.last, paused: R.paused, done: R.done, running: R.running,
    durs: segs.map(s => s.dur),
    paces: segs.map(s => s.pace || 0), // changed on the way, perhaps
    // only what is still needed: with every finished rep in here, saving got slower rep by rep
    forced: [...R.forced].map(s => ({ i: segs.indexOf(s), s })).filter(f => f.i >= R.i).map(f => ({ i: f.i, events: plain(f.s) })),
    cur: segs[R.i] && segs[R.i].type === 'rest' && !R.forced.has(segs[R.i]) ? plain(segs[R.i]) : null, // its cues moved if the rest was made longer
  })
  R.load = snap => {
    Object.assign(R, { i: snap.i, vt: snap.vt, last: snap.last, paused: snap.paused, done: snap.done, running: snap.running })
    ;(snap.paces || []).forEach((p, i) => { const s = segs[i]; if (s && s.type === 'rep' && p > 0 && p !== s.pace) paceRep(s, p) })
    snap.durs.forEach((d, i) => { const s = segs[i]; if (s && !(s.type === 'rep' && i > R.i)) s.dur = d }) // reps to come: from their pace
    R.forced = new Set()
    for (const f of snap.forced || []) { const s = segs[f.i]; if (s) { s.events = f.events; R.forced.add(s) } }
    if (snap.cur && segs[R.i]) segs[R.i].events = snap.cur
    segs.forEach((s, i) => { if (!R.forced.has(s)) for (const e of s.events) e.done = i < R.i || (i === R.i && e.t <= R.vt + EPS) })
    return R
  }

  /* Snapshot for display. */
  R.view = () => {
    const s = segs[R.i]
    const rep = s.type === 'rep' ? s : s.next
    const v = { type: s.type, seg: s, rep, vt: R.vt, paused: R.paused, done: R.done, waiting: isWaiting(s) && R.vt >= s.dur }
    if (s.type === 'rep') {
      v.ghost = Math.min(s.dist, R.vt / s.spm)
      v.nextMark = s.marks.find(m => m.t > R.vt + 1e-6) || null
      v.progress = Math.min(1, R.vt / s.dur)
      v.over = isOpen(s) && R.vt >= s.dur ? R.vt - s.dur : null // seconds past the target
    } else {
      v.remaining = s.dur - R.vt
      v.progress = s.dur ? Math.min(1, R.vt / s.dur) : 1
    }
    return v
  }
  return R
}
