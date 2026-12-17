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

## Buttons

| Button | Idle | Warm-up / cool-down | Rep | Rest |
|---|---|---|---|---|
| **Bottom** (Next) | Start the session | Warm-up: 3-2-1-GO into rep 1. Cool-down: finish | (gentle tick, nothing else) | Skip: 3-2-1-GO into the next rep |
| **Top** (Pause) | Watch's normal job | Pause / resume the clock | Pause / resume the pacer | Pause / resume |
| **Hold top** | | End the session | End the session | End the session |

The same actions are on the screen as buttons. If a button does something different on your watch, its key name appears briefly at the top of the screen ("Key …: not used"); send that to me and I'll map it.

After the last rep the app shows **INTERVALS DONE**. Press the bottom button for the cool-down, or hold the top button to finish straight away.

## Recording

- **Once a second:** time and heart rate. In reps, warm-up and cool-down it also records your position, when the GPS fix is less than 5 s old.
- **Rests, get-ready and pauses store no position.** Standing still in a rest adds no distance (GPS drift would otherwise add some).
- **The screen stays on** during a session. Zepp OS closes apps about 10 s after the screen goes off. Progress is saved every few seconds; if the app is closed anyway, it carries on when reopened (within 4 hours).
- **Turn recording off** in settings (Record GPS + heart rate: Off) to use the app only for the cues, for example next to a phone that records.

## Getting the run onto Strava

1. When you finish, the watch sends the run to the phone. The done screen says "On your phone". If the phone was out of reach, it says "Phone not reached": press the bottom button (SEND AGAIN) with the phone nearby.
2. On the phone: **Zepp app › Profile › Amazfit Balance › App settings › Track Pacer Run › Your runs**. Tap the run. It opens <https://jacklim112.github.io/trackintervals/run.html> with the run in the link.
3. The page shows each rep's time against its target, the GPS distance, your pace per 400 m and heart rate, and the trace on the track.
4. **Lane:** pick the lane you ran in (1–8). The page fits the standard 400 m track shape to your GPS points and moves them onto that lane's line, as Track Run does. A 400 in lane 2 then measures 407 m and in lane 8 453 m (the standard staggers). Turn off *Snap to lane* to see and download the raw GPS.
5. **Download .tcx**, then on <https://www.strava.com/upload/select> choose the file. On a phone, use the Strava website in the browser; the Strava app has no file upload. Each rep and rest becomes a Strava lap.

The run is packed into the link itself (about 4 KB for a short session and up to about 40 KB for 45 minutes), so nothing is uploaded anywhere until you upload the `.tcx` to Strava. The phone keeps your last 5 runs.

## Settings (Zepp app › Track Pacer Run)

- **Workout:** code or preset, as in the extension.
- **Cues:** buzz every 100/200/400 m; a 5 s or 3 s countdown; after a rest, auto-start or tap to start.
- **Warm-up first / Cool-down after:** On by default. With warm-up off, the bottom button starts a get-ready countdown (10/20/30 s) into rep 1.
- **Record GPS + heart rate:** On by default.
- **Lane:** your usual lane. You can change it on the run page.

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
