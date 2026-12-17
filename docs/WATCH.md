# D. Amazfit Balance watch extension (Zepp OS)

The watch part is a **workout extension**: a page you add to the watch's own **Outdoor Run** workout. The watch keeps recording GPS, heart rate and laps as usual, and Zepp keeps syncing the run to Strava. Track Pacer adds a screen that buzzes 5-4-3-2-1 into every 100 m mark at your target pace, through every rep and rest.

Source: [`watch/track-pacer-ext`](../watch/track-pacer-ext). It uses the same timing engine as the web app ([`core/pacer-core.js`](../core/pacer-core.js), copied in by `npm run build:watch`).

## What you need to register

- A free **Zepp developer account** at <https://console.zepp.com> (sign in with your Zepp account).
- **Developer Mode** in the Zepp phone app: *Profile → Settings → About*, tap the Zepp icon 7 times.

Nothing is paid.

## Build and install (on your computer)

The build tool talks to Zepp's servers, so it runs on your own computer, not in Claude's cloud session.

1. Install Node.js 18+ and the Zepp CLI:

   ```bash
   npm i -g @zeppos/zeus-cli
   ```

2. In the console, create an app (*Mini Program*). Copy its **appId** into `watch/track-pacer-ext/app.json` in place of `1000001`.
3. Copy the shared engine and install the watch dependencies:

   ```bash
   node scripts/sync-core.mjs
   ```

   ```bash
   cd watch/track-pacer-ext && npm install
   ```

4. Sign in and send it to the watch:

   ```bash
   zeus login
   ```

   ```bash
   zeus preview
   ```

   Pick **Amazfit Balance**, then scan the QR code with the Zepp app (*Profile → your watch → Developer Mode → Scan*).

## Use it on the watch

1. On the watch open **Workout → Outdoor Run**, go to its settings → **Data pages / Extensions** and add **Track Pacer**.
2. Start the run, swipe to the Track Pacer page, stand on the start line and tap **START**. You get a 10 s count-in.
3. During rest: **Skip** ends the rest with a 5 s countdown. **Pause** pauses; **hold Pause** ends the session.
4. Stop the workout as usual to save it; it syncs to Strava as normal.

## Choosing the workout

- Default: `12x400@2:00r1:00`.
- In the Zepp app: *Profile → your watch → App settings → Track Pacer*. Pick a preset or paste a **workout code**. Get the code from the web app's *Workout code for the watch* box.
- The watch keeps the last workout, so the phone is not needed at the track.

## Screen

- Ring: progress through the rep (teal) or rest (amber).
- Big number: rep clock, or the countdown number and mark when a cue fires.
- `100 m at 0:30`: the next mark and when you should hit it.
- `Ghost 62 m · GPS −10 m`: where the pacer is, and how far ahead (+) or behind (−) the watch's GPS distance says you are. GPS on a track is only roughly right; trust the cues.

## Limits (from Zepp OS)

- Extensions can't use the watch's physical buttons or swipes inside the page, only taps. That is why Skip and Pause are on screen.
- Timers stop while the page is not on screen. Keep the Track Pacer page showing. If you swipe away, cues that were missed are skipped (not buzzed late) and it catches up when you come back.
- Needs Zepp OS API 3.6 or later. The Balance has 3.7. Zepp's docs do not yet list the Balance among the devices that support workout extensions; it meets the version requirement but this has **not been tried on a real watch**.

## Not yet checked on a real watch

- The extension has been tested on a simulated clock with stand-ins for the Zepp OS APIs (`tests/watch-sim.test.mjs`): buzz timing, screen text, buttons, phone settings and the off-screen case. It has not been built with `zeus` or run on a device.
- The distance unit from the workout (assumed km).
- The vibration patterns' feel.

If `zeus preview` shows an error, paste it into a Claude session with this repo.
