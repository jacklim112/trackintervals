/* Settings page shown in the Zepp phone app (Profile > your watch > App settings > Track Pacer Run).
   Choose the workout, cues and switches, and open recorded runs on the Track Pacer website
   (lane-snapped track trace, .tcx for strava.com/upload).
   Built from buttons and toggles: the Zepp app's Select fields show no value until opened. */
import { decodeWorkout, encodeWorkout, totals, fmt } from '../shared/pacer-core'
import { PRESETS, presetBlocks, presetTitle } from '../shared/presets'
import { packHistory, sessionKind, sessionStats, levelDist } from '../shared/run-file'

const DEFAULT_CODE = '12x400@2:00r1:00'
const DEFAULTS = { cueEvery: 100, countLen: 5, restMode: 'auto', repEnd: 'lap', leadIn: 10, lane: 1 }
const SITE = 'https://jacklim112.github.io/trackintervals/run.html'
const pad = n => String(n).padStart(2, '0')
// 12 × 400 m, or 200 · 400 · 600 · 800 · 600 · 400 · 200 for mixed sessions
const shape = blocks => !blocks ? '' : blocks.length === 1 ? `${blocks[0].reps} × ${blocks[0].dist} m` : blocks.map(b => (b.reps > 1 ? `${b.reps}×` : '') + b.dist).join(' · ') + ' m'
const when = ms => { const d = new Date(ms); return `${d.toDateString().slice(0, 10)} · ${pad(d.getHours())}:${pad(d.getMinutes())}` }

/* Colours of the Track Pacer web app (light theme). */
const K = { bg: '#E9EEF2', card: '#FFFFFF', soft: '#F3F6F8', ink: '#0F1D28', dim: '#4F6475', line: '#C6D1DA', teal: '#008F7C', dark: '#0A1520', mint: '#3BE3C4' }

AppSettingsPage({
  state: { props: null },
  get(k, d) { return this.state.props.settingsStorage.getItem(k) || d },
  put(k, v) { this.state.props.settingsStorage.setItem(k, v) },
  stored() { try { return JSON.parse(this.get('settings', '{}')) || {} } catch (e) { return {} } },
  settings() { return { ...DEFAULTS, ...this.stored() } },
  // only the keys you change here are stored, so the watch keeps its own choices for the rest
  setSetting(k, v) { this.put('settings', JSON.stringify({ ...this.stored(), [k]: v })) },

  build(props) {
    this.state.props = props
    const code = this.get('workoutCode', DEFAULT_CODE)
    const st = this.settings()
    let runs = []
    try { runs = JSON.parse(this.get('runs', '[]')).sort((a, b) => b.start - a.start) } catch (e) {}
    let history = []
    try { history = JSON.parse(this.get('history', '[]')).filter(x => x && x.r && x.r.length) } catch (e) {}
    // a run opens with its earlier sessions of the same kind, so the page can compare them
    const runLink = (r, go) => {
      const own = history.find(x => x.s === r.start)
      const like = own ? history.filter(x => sessionKind(x) === sessionKind(own)).slice(0, 20) : []
      return `${SITE}#${go ? 'go=1&' : ''}r=${r.packed}${like.length > 1 ? `&h=${packHistory(like)}` : ''}`
    }
    const result = r => {
      const own = history.find(x => x.s === r.start)
      if (!own) return ''
      const a = sessionStats(own)
      return `${a.reps} rep${a.reps > 1 ? 's' : ''} · on average ${a.off < 0.05 ? 'exactly on target' : `${a.off.toFixed(1)} s off target`}${a.hr ? ` · ${a.hr} bpm` : ''}`
    }
    let blocks = null, t = null
    try { blocks = decodeWorkout(code); t = totals(blocks, st) } catch (e) {}
    const lapSec = blocks && blocks.every(b => b.pace === blocks[0].pace) ? Math.round(blocks[0].pace * 0.4) : null

    /* ---- building blocks ---- */
    const card = (children, extra = {}) => View({ style: { background: K.card, borderRadius: '14px', padding: '16px', marginBottom: '14px', boxShadow: '0 1px 2px rgba(15,29,40,.06)', ...extra } }, children)
    const h = text => View({ style: { marginBottom: '10px' } }, [Text({ bold: true, style: { fontSize: '17px', color: K.ink } }, text)])
    const label = text => View({ style: { marginTop: '12px', marginBottom: '6px' } }, [Text({ style: { fontSize: '12px', color: K.dim, letterSpacing: '1px' } }, text.toUpperCase())])
    const note = text => View({ style: { marginTop: '10px' } }, [Text({ paragraph: true, style: { fontSize: '13px', color: K.dim, lineHeight: '1.45' } }, text)])
    const chip = (text, on, onClick, extra = {}) => Button({
      label: text, onClick,
      style: {
        background: on ? K.teal : K.soft, color: on ? '#FFFFFF' : K.ink, border: 'none', borderRadius: '10px',
        fontSize: '15px', fontWeight: '600', height: '40px', minWidth: '48px', padding: '0 12px', margin: '0 6px 6px 0', ...extra,
      },
    })
    const row = children => View({ style: { display: 'flex', flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center' } }, children)
    const segment = (title, key, options) => [label(title), row(options.map(([name, value]) => chip(name, st[key] === value, () => this.setSetting(key, value))))]
    const toggle = (text, key) => View({ style: { padding: '4px 0', borderBottom: `1px solid ${K.soft}` } }, [
      Toggle({ label: text, value: st[key] !== false, onChange: v => this.setSetting(key, !!v) }),
    ])
    const setPace = d => {
      if (!blocks || lapSec == null) return
      const s = Math.max(40, Math.min(300, lapSec + d))
      this.put('workoutCode', encodeWorkout(blocks.map(b => ({ ...b, pace: s / 0.4 }))))
    }

    return View({ style: { padding: '14px 12px 28px', background: K.bg, minHeight: '100vh', fontFamily: 'system-ui, sans-serif' } }, [
      // the newest run, one tap from Strava
      ...(runs.length ? [card([
        Text({ style: { fontSize: '12px', color: K.dim, letterSpacing: '1px' } }, 'LATEST RUN'),
        View({ style: { margin: '6px 0 2px' } }, [Text({ bold: true, style: { fontSize: '17px', color: K.ink } }, when(runs[0].start))]),
        View({ style: { marginBottom: '12px' } }, [Text({ style: { fontSize: '13px', color: K.dim } }, result(runs[0]) || runs[0].code || 'run')]),
        View({ style: { display: 'flex', flexDirection: 'row' } }, [
          Link({ source: runLink(runs[0], true) }, [View({ style: { background: K.teal, borderRadius: '10px', padding: '12px 18px', marginRight: '10px' } }, [Text({ bold: true, style: { fontSize: '15px', color: '#FFFFFF' } }, 'Send to Strava ›')])]),
          Link({ source: runLink(runs[0]) }, [View({ style: { background: K.soft, borderRadius: '10px', padding: '12px 18px' } }, [Text({ bold: true, style: { fontSize: '15px', color: K.ink } }, 'View')])]),
        ]),
      ])] : []),
      // the current workout, as on the watch
      View({ style: { background: K.dark, borderRadius: '16px', padding: '18px 18px 16px', marginBottom: '14px' } }, [
        Text({ style: { fontSize: '12px', color: '#93A7B6', letterSpacing: '1px' } }, 'WORKOUT ON YOUR WATCH'),
        View({ style: { margin: '6px 0 4px' } }, [Text({ bold: true, style: { fontSize: '26px', color: '#E7EEF3' } }, shape(blocks) || code)]),
        Text({ style: { fontSize: '14px', color: K.mint } }, t ? `${t.reps} reps · ${(t.dist / 1000).toFixed(2)} km · about ${fmt(t.total)} with rest` : 'This code has an error'),
        lapSec != null
          ? View({ style: { display: 'flex', flexDirection: 'row', alignItems: 'center', marginTop: '14px' } }, [
            chip('−5', false, () => setPace(-5), { background: '#183044', color: '#E7EEF3', margin: '0 4px 0 0', minWidth: '44px', padding: '0 8px' }),
            chip('−1', false, () => setPace(-1), { background: '#183044', color: '#E7EEF3', margin: '0', minWidth: '44px', padding: '0 8px' }),
            View({ style: { flex: '1', textAlign: 'center' } }, [
              View({}, [Text({ bold: true, style: { fontSize: '18px', color: '#E7EEF3' } }, `${fmt(lapSec)} /400 m`)]),
              View({}, [Text({ style: { fontSize: '13px', color: '#93A7B6' } }, `${fmt(lapSec / 0.4)} /km`)]),
            ]),
            chip('+1', false, () => setPace(1), { background: '#183044', color: '#E7EEF3', margin: '0 4px 0 0', minWidth: '44px', padding: '0 8px' }),
            chip('+5', false, () => setPace(5), { background: '#183044', color: '#E7EEF3', margin: '0', minWidth: '44px', padding: '0 8px' }),
          ])
          : Text({ style: { fontSize: '13px', color: '#93A7B6' } }, 'Mixed paces'),
      ]),

      card([
        h('Choose a session'),
        row(PRESETS.map(p => {
          const pcode = encodeWorkout(presetBlocks(p, lapSec || 120))
          return chip(p.build ? p.name : presetTitle(p), pcode === code, () => this.put('workoutCode', pcode))
        })),
        note(`Uses the pace above (${fmt(lapSec || 120)} per 400 m = ${fmt((lapSec || 120) / 0.4)} per km); ±1 and ±5 change it in 1 s or 5 s steps. Rests: 1:00 after reps under 800 m, 2:00 from 800 m. The same menu is on the watch: swipe to Settings and tap the workout.`),
        label('Workout code'),
        TextInput({
          label: 'Tap to type or paste a code',
          placeholder: 'e.g. 12x400@2:00r1:00',
          value: code,
          labelStyle: { fontSize: '13px', color: K.dim },
          subStyle: { fontSize: '16px', color: K.ink, fontFamily: 'monospace', background: K.soft, padding: '10px', borderRadius: '8px', wordBreak: 'break-all' },
          onChange: val => { try { this.put('workoutCode', encodeWorkout(decodeWorkout(val))) } catch (e) {} },
        }),
        note('From the Track Pacer web app: "Workout code for the watch". Pace is per 400 m (add /km for per km); r = rest between reps, | = rest before the next block.'),
      ]),

      card([
        h('Cues'),
        ...segment('Buzz into every', 'cueEvery', [['100 m', 100], ['200 m', 200], ['400 m', 400]]),
        ...segment('Countdown', 'countLen', [['5-4-3-2-1', 5], ['3-2-1', 3]]),
        ...segment('A rep ends', 'repEnd', [['When I press Lap', 'lap'], ['At the target time', 'auto']]),
        ...segment('After a rest', 'restMode', [['Start the rep', 'auto'], ['Wait for Lap', 'manual']]),
        ...segment('Get-ready time (when warm-up is off)', 'leadIn', [['10 s', 10], ['20 s', 20], ['30 s', 30]]),
      ]),

      card([
        h('Session and recording'),
        toggle('Warm-up first (Lap button starts rep 1)', 'warmup'),
        toggle('Cool-down after the last rep', 'cooldown'),
        toggle('Record GPS + heart rate', 'record'),
        toggle('Full screen brightness while the app is open', 'bright'),
      ]),

      card([
        h('Your lanes'),
        ...[['Reps', 'lane'], ['Warm-up', 'laneWarm'], ['Cool-down', 'laneCool']].flatMap(([name, key]) => [
          label(name),
          row([1, 2, 3, 4, 5, 6, 7, 8].map(n => chip(String(n), (st[key] || st.lane) === n, () => this.setSetting(key, n), { minWidth: '36px', padding: '0', margin: '0 4px 6px 0' }))),
        ]),
        note('The watch switches lane by itself: warm-up lane, then the reps, then cool-down. You can still change it on the watch (Settings page).'),
        note(`Countdowns and 100 m marks are always timed for lane 1, for the runners you pace.${st.lane > 1 && lapSec ? ` To stay level from the same start line, you run ${Math.round(levelDist(400, st.lane))} m in lane ${st.lane} while they run 400 m: ${fmt(lapSec * 400 / levelDist(400, st.lane), 1)} per 400 m for their ${fmt(lapSec)}.` : ''}`),
      ]),

      card([
        h('Your runs'),
        ...(runs.length
          ? runs.map(r => Link({ source: runLink(r) }, [
            View({ style: { display: 'flex', flexDirection: 'row', alignItems: 'center', padding: '12px 0', borderBottom: `1px solid ${K.soft}` } }, [
              View({ style: { flex: '1' } }, [
                Text({ bold: true, style: { fontSize: '15px', color: K.ink } }, when(r.start)),
                View({}, [Text({ style: { fontSize: '13px', color: K.dim, fontFamily: 'monospace' } }, r.code || 'run')]),
                result(r) ? View({}, [Text({ style: { fontSize: '13px', color: K.dim } }, result(r))]) : null,
              ].filter(Boolean)),
              Text({ bold: true, style: { fontSize: '15px', color: K.teal } }, 'Open ›'),
            ]),
          ]))
          : [note('No runs yet. Finish a session with recording on and keep the phone near the watch; it appears here.')]),
        ...(history.length > 1 ? [Link({ source: `${SITE}#h=${packHistory(history)}` }, [
          View({ style: { padding: '14px 0 4px' } }, [Text({ bold: true, style: { fontSize: '15px', color: K.teal } }, `Compare all ${history.length} sessions ›`)]),
        ])] : []),
        note('The last 10 runs keep their GPS trace; the rep times of the last 100 sessions are kept for comparing.'),
        note('Opens in your browser: laps against targets, the trace on your lanes, and a .tcx file for strava.com/upload.'),
      ]),

      card([
        h('On the watch'),
        note('Top button: start (it waits for a GPS lock; press twice to go without), pause and resume. Hold it to end the session.'),
        note('Bottom button (Lap): warm-up → 3-2-1-GO into rep 1; in a rep, press it as you cross the line (your real time is saved and the rest starts); in a rest, skip it; then cool-down, then finish. Pressed by accident? Hold it within 10 s to undo.'),
        note('In a rest, the screen has Pause, +15 s and Go. After the session, swipe up to see every rep: time, difference from the target and heart rate.'),
        note('Swipe up or down: heart rate & live pace, and settings (lane, workout, warm-up, cool-down, recording).'),
        note('Changes here reach the watch the next time Track Pacer Run opens with the phone connected. A workout sent during a session is ready when that session ends. A workout or lane chosen on the watch is kept until you change that setting here.'),
      ], { marginBottom: '0' }),
    ])
  },
})
