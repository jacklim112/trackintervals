# D. Amazfit Balance watch extension (Zepp OS)

The watch part is a **workout extension**: a page you add to the watch's own **Outdoor Run** workout. The watch keeps recording GPS, heart rate and laps as usual, and Zepp keeps syncing the run to Strava. Track Pacer adds a screen that buzzes 5-4-3-2-1 into every 100 m mark at your target pace, through every rep and rest.

Source: [`watch/track-pacer-ext`](../watch/track-pacer-ext). It uses the same timing engine as the web app ([`core/pacer-core.js`](../core/pacer-core.js), copied in by `npm run build:watch`).

## What you need

- A free Zepp developer account (done). The app is registered as **appId 1142120**, already set in `app.json`.
- **Developer Mode** in the Zepp phone app: *Profile → Settings → About*, tap the Zepp icon 7 times.
- A Windows, Mac or Linux computer for a one-time install. Signing in to Zepp opens a browser, so this step can't be done from a cloud session.

The package is built and checked: `zeus build` succeeds and includes the 480×480 round build the Balance uses.

## Install on the watch (on your computer, about 10 minutes)

1. Install **Node.js LTS** from <https://nodejs.org> (normal installer, accept the defaults).
2. Open a terminal (Windows: *Terminal* or *PowerShell*; Mac: *Terminal*) and run these one at a time:

   ```bash
   npm install -g @zeppos/zeus-cli
   ```

   ```bash
   git clone https://github.com/jacklim112/trackintervals.git
   ```

   (No git? Download the ZIP from the repo's green *Code* button and unzip it instead.)

   ```bash
   cd trackintervals/watch/track-pacer-ext
   ```

   ```bash
   npm install
   ```

   ```bash
   zeus login
   ```

   A browser opens. Sign in with your Zepp developer account.

   ```bash
   zeus preview
   ```

3. Choose **Amazfit Balance** from the list. A QR code appears in the terminal.
4. On your phone: Zepp app → *Profile → Amazfit Balance → Developer Mode → Scan* and scan the QR code. The app installs on the watch.

To update later: `git pull` in the `trackintervals` folder, then `zeus preview` again from `watch/track-pacer-ext`.

## Install from your phone only (no computer)

Zepp's tool can run in a Claude Code cloud session that has this repo. You only need your phone:

1. Ask Claude to run `zeus login --no-browser` and send you the **Login URL**.
2. Open it on your phone and sign in. The browser ends on a `http://localhost:…/login/callback?…` page that won't load; that's expected. Copy that whole address and give it to Claude. It contains a sign-in key, so share it only with your own session.
3. The session's environment needs the Zepp upload server for your region allowed (for Singapore accounts: `api-mifit-us3.zepp.com`), plus `upload-cdn.zepp.com` and `api-analytics.zepp.com`.
4. Claude runs `zeus preview --target "Amazfit Balance"` and turns the printed QR into an image. The QR is valid for 7 days.
5. Save the image. In the Zepp app: *Profile → Amazfit Balance → Developer Mode → Scan*, tap the photo button and pick it.

## Removing it all afterwards

- **From the watch:** Zepp app → *Profile → Amazfit Balance → App management*, remove Track Pacer.
- **The Zepp tool:** see what you installed globally with `npm ls -g --depth=0`, and remove it with `npm uninstall -g @zeppos/zeus-cli`. Its sign-in is kept in a `.zepp` folder in your user folder; delete that folder too.
- **The project:** delete the `trackintervals` folder. Its `node_modules` folder holds the downloaded packages, so nothing else is left behind.
- **Node.js:** uninstall it like any program (Windows: *Settings → Apps*; Mac: delete it per nodejs.org's instructions).

## Use it on the watch

**Add it once** to Outdoor Run and/or Track Run: open the workout, and before pressing GO scroll to **More → Data Page → + Add Page → Workout Extension**, then tick **Track Pacer**.

**Turn off auto-pause** for these workouts. Track Pacer reads pauses as your instructions.

### The watch buttons

An extension can't see the watch buttons, laps or training-template steps. It can only see whether the workout clock is running. So Track Pacer follows the workout's **pause / resume**:

| When | Pause the workout | Resume the workout |
|---|---|---|
| Warm-up | Walk to the line | **3-2-1-GO**, rep 1 starts |
| Rep | Pacer pauses too | Pacer carries on |
| Rest | Recording stops (stationary rest); the rest keeps counting down | **3-2-1-GO**, next rep (early resume = skip the rest) |
| Rest runs out while paused | You get the 5-4-3-2-1 warning, then a "ready" buzz, and it waits | **3-2-1-GO**, next rep |
| After the last rep | | Cool-down starts |

If you leave the workout running through a rest, the rest counts down into the next rep as usual (5-4-3-2-1, GO).

Pausing usually switches the watch to its own pause screen, and Zepp freezes the Track Pacer page while it isn't showing. That's fine: when you come back, Track Pacer sees that the workout clock fell behind real time and handles the pause then, within about a second. A paused rep picks up exactly where it stopped. After a resume, the 3-2-1 gives you time to go.

The warm-up screen shows `Workout 5:03 · paused 0:20`: the workout clock and the total time the workout has been paused. If *paused* doesn't go up after you pause and resume, your watch's workout clock doesn't stop for pauses, and the watch buttons can't drive Track Pacer.

### A session

1. Press **GO**. Track Pacer shows **WARM-UP** with a timer.
2. At the line: pause, then resume (or tap **START** for a 10 s get-ready). Rep 1 starts on GO.
3. Reps and rests as in the table above.
4. After the last rep: pause, then resume (or tap **COOL-DOWN**). Stop the workout as usual to save it; it syncs to Strava.

On-screen buttons still work: **Skip** (in a rest), **Pause**, and **hold Pause** to end.

Warm-up and cool-down can be turned off in the phone settings. With warm-up off, the pacer starts with GO (the get-ready time, then rep 1). If the workout has been running for over a minute, it waits for **START**.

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

- The extension has been tested on a simulated clock with stand-ins for the Zepp OS APIs (`tests/watch-sim.test.mjs`): buzz timing, screen text, buttons, phone settings and the off-screen case. It builds with `zeus build`, but has not yet run on a device.
- The distance unit from the workout (assumed km).
- The vibration patterns' feel.

If `zeus preview` shows an error, paste it into a Claude session with this repo.
