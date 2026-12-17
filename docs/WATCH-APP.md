# Track Pacer Run: the standalone watch app

`watch/track-pacer-app` is a Zepp OS mini program for the Amazfit Balance (Zepp OS 3.6+, round 480 px screen). It runs the session on its own, with no workout running:

- the same 5-4-3-2-1 cues into every 100 m mark (or every 200 or 400 m);
- control with the watch's own buttons;
- GPS and heart-rate recording, turned into a `.tcx` file for **strava.com/upload**, drawn on your lane like the watch's own Track Run.

The workout extension ([WATCH.md](WATCH.md)) stays as the fallback. Use it when you want the run saved in Zepp and synced to Strava automatically.

## Why a separate app, and what it can't do

- Zepp OS gives third-party apps **no way to save a workout** into the Zepp app. Apps can read workout history or open the Workout app, but not record into it.
- So this app does not appear in Zepp's activity list or Zepp's own Strava sync. It keeps its own record and you upload the `.tcx` yourself.
- Uploading for you through the Strava API would need a paid Strava subscription on the developer's side (since June 2026). Manual upload at strava.com/upload is free.
- **Don't run a native workout at the same time.** The workout takes the screen and the app stops when it isn't shown. To get Zepp's own recording as well, use the extension inside Track Run instead.

## GPS lock before the start

With recording on, the start screen waits for a GPS lock, like Zepp's own workouts. While it searches, an amber arc spins round the edge, the screen says "Finding GPS…" and the button reads **GPS…**. Once the watch has had steady fixes for a few seconds, the ring turns full green, the screen says "GPS ready ✓", the button reads **START**, and the watch buzzes once. Stand outside with a clear sky; it usually takes 10–60 s.

To start without GPS (indoors, or if you're in a hurry), press the top button twice within 4 s. With recording off there's no wait.

## The ring

During a rep the green ring fills as the ghost runs the rep. Pips on the ring mark every 100 m (or every cue distance you chose); the finish is the top. The next mark is a big white pip that turns amber in its last 5 s, the same moment the 5-4-3-2-1 starts. Marks already passed show as small notches. In a rest the ring is amber and counts down the rest.

## Buttons

| Button | Idle | Warm-up / cool-down | Rep | Rest |
|---|---|---|---|---|
| **Top** (Play / Pause) | Start the session (once GPS is locked; twice to start without it) | Pause / resume the clock | Pause / resume the pacer | Pause / resume |
| **Bottom** (Lap) | Watch's normal job | Warm-up: 3-2-1-GO into rep 1. Cool-down: finish | End the rep now (you're at the line early, or cutting it short): the rest starts from here. On the last rep: the cool-down prompt | Skip: 3-2-1-GO into the next rep |
| **Hold top** | | End the session | End the session | End the session |

After the last rep the app shows **INTERVALS DONE**. Press the bottom button (Lap) for the cool-down, or hold the top button to finish straight away. On the done screen the top button sends the run again (if the phone wasn't reached) or starts a new session.

The same actions are on the screen as buttons. If a button does something different on your watch, its key name appears briefly at the top of the screen ("Key …: not used"); send that to me and I'll map it.

## Pages: swipe up or down, or turn the crown

1. **Pacer**: the countdown and ghost.
2. **Heart rate & pace**: heart rate, live pace per 400 m and per km (from the last ~8 s of GPS), and this lap's time, distance and average pace.
3. **Settings**:
   - **Lane − / +** at any time. Each change is saved with its time, so the run page draws each part of the run in the lane you were in. For example: warm-up in lane 8, switch to lane 2 for the reps, back to lane 8 for the cool-down.
   - **Workout menu** (before you start): 400, 200, 300, 600, 800, 1000, 1200 and 1600 m repeats, Ladder (400-800-1200-1200-800-400), Pyramid and Cut-down 800s. Use ‹ › to browse, −5/−1/+1/+5 to change the pace per 400 m in 5 s or 1 s steps (the per-km pace is shown under it), − / + for the number of reps, then **USE**.
   - **Warm-up**, **Cool-down** and **Record GPS + HR** switches.

Turning the crown steps one page at a time, with a light click about every 10° and a firmer one when the page changes (never over a pacing cue). On the Balance the crown is the top button: pressing it is play/pause; turning it only changes the page. The settings page shows the last key the watch reported ("Last key: …"), useful if a button does something unexpected. The dots on the right show which page you're on. A sideways swipe goes back to the pacer. During a session a swipe never closes the app; the buttons work from every page.

A workout or lane chosen on the watch stays until you change it again on the watch, or change that setting in the Zepp app.

## Cue timing

- **Countdowns and marks:** the countdown buzzes at exactly 5, 4, 3, 2 and 1 s before each 100 m mark, then the mark itself. For a 400 at 2:00 that is 0:25–0:29 → 100 m at 0:30, and so on to the finish at 2:00. Odd paces work the same way, for example 1:58 gives marks at 29.5, 59.0, 88.5 and 118.0 s.
- **The app loop and buzz timing:** the screen updates every 100 ms. Just before each cue the app wakes on the exact due time, so a buzz isn't up to 100 ms late. In the simulator every buzz is within 10 ms of its due time.
- **Vibration motor:** it adds its own small delay on top of this.
- **Starting a rep from a rest:** the bottom button gives 3-2-1-GO one second apart. The 100 m cues of the rep then count from GO.

## Recording

- **Once a second:** time and heart rate. In reps, warm-up and cool-down it also records your position, when the GPS fix is less than 5 s old.
- **Rests, get-ready and pauses store no position.** Standing still in a rest adds no distance (GPS drift would otherwise add some).
- **The screen stays on** for as long as the app is open, and goes back to normal when you close it.
- **Notifications:** Zepp OS doesn't let an app turn on Do Not Disturb, only read it. While it's off, the start screen shows "Tip: turn on Do Not Disturb". Swipe down from the watch face to the control centre and tap the moon before you start.
- During a session Zepp OS closes apps about 10 s after the screen goes off. Progress is saved every few seconds; if the app is closed anyway, it carries on when reopened (within 4 hours).
- **Turn recording off** in settings (Record GPS + heart rate: Off) to use the app only for the cues, for example next to a phone that records.

## Getting the run onto Strava

1. When you finish, the watch sends the run to the phone. The done screen says "On your phone". If the phone was out of reach, it says "Phone not reached": press the top button (SEND AGAIN) with the phone nearby.
2. On the phone: **Zepp app › Profile › Amazfit Balance › App settings › Track Pacer Run › Your runs**. Tap the run. It opens <https://jacklim112.github.io/trackintervals/run.html> with the run in the link.
3. The page shows each rep's time against its target, the GPS distance, your pace per 400 m and heart rate, and the trace on the track.
4. **Lane:** by default each part is drawn in the lane set on the watch at the time (**As set: 8→2→8**). Or pick one lane (1–8) for the whole run. The page fits the standard 400 m track shape to your GPS points and moves them onto the lane's line, as Track Run does. A 400 in lane 2 then measures 407 m and in lane 8 453 m (the standard staggers). Turn off *Snap to lane* to see and download the raw GPS.
5. **Download .tcx**, then on <https://www.strava.com/upload/select> choose the file. On a phone, use the Strava website in the browser; the Strava app has no file upload. Each rep and rest becomes a Strava lap.

The run is packed into the link itself (about 4 KB for a short session and up to about 40 KB for 45 minutes), so nothing is uploaded anywhere until you upload the `.tcx` to Strava. The phone keeps your last 5 runs.

## Settings (Zepp app › Track Pacer Run)

- **Workout:** code or preset, as in the extension.
- **Cues:** buzz every 100/200/400 m; a 5 s or 3 s countdown; after a rest, auto-start or tap to start.
- **Warm-up first / Cool-down after:** On by default. With warm-up off, the top button starts a get-ready countdown (10/20/30 s) into rep 1.
- **Record GPS + heart rate:** On by default.
- **Starting lane:** your usual lane. Change it on the watch any time, or on the run page.

## Install (phone only, as for the extension)

The app needs its **own App ID**. In the Zepp developer console create a second Mini Program, for example "Track Pacer Run", and put its App ID in `watch/track-pacer-app/app.json` (`app.appId`). Then:

```bash
npm run build:watch-app
```

```bash
cd watch/track-pacer-app && npx zeus preview --target "Amazfit Balance"
```

Scan the QR code with the Zepp app (Profile › Amazfit Balance › Developer Mode › Scan; the scan screen also takes a photo of the code). The app appears in the watch's app list as **Track Pacer Run**.

## How it's built

- `page/index.js`: the watch screen, buttons, recording, save/restore and sending to the phone (in 1800-character chunks).
- `app-side/index.js`: the phone side service. It sends the workout to the watch, reassembles runs and keeps the last 5.
- `setting/index.js`: the settings page in the Zepp app, including the list of runs.
- `shared/`: copies of `core/pacer-core.js` (timing) and `core/run-file.js` (run packing, track fit, lane snapping, `.tcx`), made by `scripts/sync-core.mjs`.
- `web/run.html`: the run page, built into `dist/` with `core/run-file.js` inlined.
- Tests: `tests/watch-app.test.mjs` runs the app on a simulated clock with simulated buttons, GPS and phone. `tests/run-file.test.mjs` covers packing, `.tcx`, and the track fit on noisy GPS in lanes 1, 2 and 8.
