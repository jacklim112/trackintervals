/* Settings page shown in the Zepp phone app (Profile > your watch > App settings > Track Pacer).
   Pick a preset or paste a workout code copied from the Track Pacer phone app. */
import { decodeWorkout, encodeWorkout, totals, fmt, restFor } from '../shared/pacer-core'

const lap = s => s / 0.4 // per-400 m seconds -> per-km seconds
const b = (reps, dist, lapSec = 120) => ({ reps, dist, pace: lap(lapSec), rest: restFor(dist), restAfter: restFor(dist) })
const PRESETS = [
  ['12 × 400 m', [b(12, 400)]],
  ['6 × 800 m', [b(6, 800)]],
  ['4 × 1200 m', [b(4, 1200)]],
  ['Ladder 400-800-1200-1200-800-400', [b(1, 400), b(1, 800), b(2, 1200), b(1, 800), b(1, 400)]],
  ['Cut-down 800s', [b(2, 800, 120), b(2, 800, 118), b(2, 800, 116)]],
  ['Sprint 6 × 200 m', [b(6, 200)]],
]
const DEFAULT_CODE = '12x400@2:00r1:00'
const DEFAULTS = { cueEvery: 100, countLen: 5, restMode: 'auto', leadIn: 10 }

AppSettingsPage({
  state: { props: null, error: '' },
  get(k, d) { return this.state.props.settingsStorage.getItem(k) || d },
  put(k, v) { this.state.props.settingsStorage.setItem(k, v) },
  settings() { try { return { ...DEFAULTS, ...JSON.parse(this.get('settings', '{}')) } } catch (e) { return { ...DEFAULTS } } },
  setSetting(k, v) { this.put('settings', JSON.stringify({ ...this.settings(), [k]: v })) },

  build(props) {
    this.state.props = props
    const code = this.get('workoutCode', DEFAULT_CODE)
    const st = this.settings()
    let summary = ''
    try {
      const t = totals(decodeWorkout(code), st)
      summary = `${t.reps} reps · ${(t.dist / 1000).toFixed(2)} km · about ${fmt(t.total)} with rest`
    } catch (e) { summary = e.message }

    const card = { padding: '12px 16px', marginBottom: '12px', background: 'white', borderRadius: '10px' }
    const h = t => Text({ bold: true, style: { fontSize: '16px', marginBottom: '6px' } }, t)
    const note = t => Text({ paragraph: true, style: { fontSize: '13px', color: '#666' } }, t)

    return View({ style: { padding: '12px', background: '#EEF2F5' } }, [
      View({ style: card }, [
        h('Workout on your watch'),
        Text({ paragraph: true, style: { fontSize: '15px', fontFamily: 'monospace', margin: '6px 0' } }, code),
        note(summary),
        TextInput({
          label: 'Paste a workout code',
          placeholder: 'e.g. 12x400@2:00r1:00',
          value: '',
          onChange: val => {
            try { const blocks = decodeWorkout(val); this.put('workoutCode', encodeWorkout(blocks)) }
            catch (e) { this.put('lastError', e.message) }
          },
        }),
        note('Copy the code from "Workout code for the watch" in the Track Pacer phone app. Pace is per 400 m (add /km for per km). r = rest, | = rest before the next block.'),
      ]),
      View({ style: card }, [
        h('Or pick a preset (2:00 per 400 m)'),
        Select({
          title: 'Preset',
          options: PRESETS.map(([name, blocks]) => ({ name, value: encodeWorkout(blocks) })),
          value: '',
          onChange: val => { if (val) this.put('workoutCode', String(val)) },
        }),
      ]),
      View({ style: card }, [
        h('Cues'),
        Select({ title: 'Buzz into every', options: [{ name: '100 m', value: '100' }, { name: '200 m', value: '200' }, { name: '400 m', value: '400' }], value: String(st.cueEvery), onChange: v => this.setSetting('cueEvery', +v) }),
        Select({ title: 'Countdown', options: [{ name: '5 s', value: '5' }, { name: '3 s', value: '3' }], value: String(st.countLen), onChange: v => this.setSetting('countLen', +v) }),
        Select({ title: 'After rest', options: [{ name: 'Auto-start', value: 'auto' }, { name: 'Tap to start', value: 'manual' }], value: st.restMode, onChange: v => this.setSetting('restMode', v) }),
        Select({ title: 'Warm-up first', options: [{ name: 'On', value: 'on' }, { name: 'Off', value: 'off' }], value: st.warmup === false ? 'off' : 'on', onChange: v => this.setSetting('warmup', v === 'on') }),
        Select({ title: 'Cool-down after', options: [{ name: 'On', value: 'on' }, { name: 'Off', value: 'off' }], value: st.cooldown === false ? 'off' : 'on', onChange: v => this.setSetting('cooldown', v === 'on') }),
        Select({ title: 'Start the pacer', options: [{ name: 'With the workout (GO)', value: 'auto' }, { name: 'When I tap START', value: 'tap' }], value: st.autoStart === false ? 'tap' : 'auto', onChange: v => this.setSetting('autoStart', v === 'auto') }),
        Select({ title: 'Get-ready time', options: [{ name: '10 s', value: '10' }, { name: '20 s', value: '20' }, { name: '30 s', value: '30' }], value: String(st.leadIn), onChange: v => this.setSetting('leadIn', +v) }),
      ]),
      note('Watch buttons: pause the workout, then resume, to go from warm-up to rep 1 and from the last rep to cool-down. In a rep, pausing pauses the pacer. In a rest, pausing stops recording while the rest keeps counting; resuming starts the next rep with 3-2-1-GO.'),
      note('Warm-up off: the pacer starts with GO, and rep 1 begins after the get-ready time.'),
      note('Changes reach the watch when Track Pacer is open in a workout and the phone is connected. The watch keeps the last workout, so it also works without the phone.'),
    ])
  },
})
