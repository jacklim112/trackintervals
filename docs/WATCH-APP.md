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

## Pacing others from an outer lane

Countdowns, 100 m marks and targets are **always timed for lane 1**, for the runners you pace. Your own lane never changes them. Start level with your runners at the finish line (no stagger) and stay beside them; you simply run a longer way round:

| Your lane | They run 400 m in 2:00 | Your watch should show |
|---|---|---|
| 1 | you run 400 m | 2:00.0 /400 |
| 2 | you run 407 m | 1:57.9 /400 |
| 8 | you run 453 m | 1:46.0 /400 |

The watch works this out for each rep. Before a rep: "Lane 2: you run 407 m @ 1:57.9". On the heart rate & pace page during a rep: "aim 1:57.9 /400" next to your live pace. The run page does the same and judges your recorded distance against 407 m. Only the bends are longer, so a 200 (one bend) is 203.5 m in lane 2.

**Lanes for each part.** Warm-up, reps and cool-down each have a lane (for example 8, 2 and 8). Set them once, on the phone or the watch, and the watch switches at the start of each part. Until you set a warm-up or cool-down lane, it follows the reps' lane.

## Buttons

| Button | Idle | Warm-up / cool-down | Rep | Rest |
|---|---|---|---|---|
| **Top** (Play / Pause) | Start the session (once GPS is locked; twice to start without it) | Pause / resume the clock | Pause / resume the pacer | Pause / resume |
| **Bottom** (Lap) | Watch's normal job | Warm-up: 3-2-1-GO into rep 1. Cool-down: finish | Press it as you cross the finish line: your real time is saved and the rest starts from there. On the last rep: the cool-down prompt | Skip: 3-2-1-GO into the next rep |
| **Hold top** | | End the session | End the session | End the session |
| **Hold bottom** | | Undo the last Lap press (within 10 s) | Undo the last Lap press (within 10 s) | Undo the last Lap press (within 10 s) |

**A rep ends when you press Lap.** The cues stop at the target time, the ring turns amber and the screen shows "LAP at the finish line" and "+3 s over 2:00" until you press it. The full rest counts from that moment. A short note then shows your time: "Rep 3: 2:01.4 (+1.4 s)". If you'd rather have each rep end by itself at the target time, tap **Reps end: Lap** on the watch's settings page (it changes to Auto), or choose "A rep ends: At the target time" on the phone.

**Undo.** Pressed Lap by accident? Hold it, or tap **Undo** on the screen (it takes the place of Pause for 10 s). The rep, rest or warm-up carries on with the time since then counted. The one press that can't be undone is Lap on the last rep with cool-down off, because that ends the session.

**Rest controls.** In a rest the screen has **Pause**, **+15 s** and **Go**.

**Changing the pace during a session.** In a rest, **−1** and **+1** beside "Next 1000 @ 2:00" make the reps to come 1 s per 400 m faster or slower. For bigger steps, or during the warm-up or a rep, swipe to Settings and tap **Pace … ›** (−5, −1, +1, +5). It applies to every rep that hasn't started; the rep you're running keeps its pace. The run is judged against the paces you set. The workout itself stays as it was for next time.

After the last rep the app shows **INTERVALS DONE**. Press the bottom button (Lap) for the cool-down, or hold the top button to finish straight away. If you walk away here, the session ends by itself after 10 minutes, and is saved as ending after the last rep. On the done screen the top button starts a new session. If the phone wasn't reached, the top button sends the run again and the bottom one starts a new session.

The same actions are on the screen as buttons. If a button does something different on your watch, its key name appears briefly at the top of the screen ("Key …: not used"); send that to me and I'll map it.

## Pages: swipe up or down, or turn the crown

1. **Pacer**: the countdown and ghost.
2. **Heart rate & pace**: heart rate, live pace per 400 m and per km (from the last ~8 s of GPS), the pace to aim for in your lane, and this lap's time, distance and average pace. **After the session** this page lists every rep instead: time, difference from the target (green within 1 s) and average heart rate. With more than seven reps, keep swiping.
3. **Settings**:
   - **Lane − / +** at any time. It changes the lane of the part you're in; tap the lane itself to change another part's (reps → cool-down → warm-up; the name is shown above the lane). Each change is saved with its time, so the run page draws each part of the run in the lane you were in.
   - **Workout menu** (before you start): 400, 200, 300, 600, 800, 1000, 1200 and 1600 m repeats, Ladder (400-800-1200-1200-800-400), Pyramid, Cut-down 800s and Prog. 1000s (5 × 1000, each rep 2 s per 400 m faster). Use ‹ › to browse, −5/−1/+1/+5 to change the pace per 400 m in 5 s or 1 s steps (the per-km pace is shown under it), − / + for the number of reps, −15 / +15 for the rest (in a mixed session this changes every rest), then **USE**.
   - **Warm-up**, **Cool-down**, **Record** and **Reps end: Lap / Auto** switches.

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
- **Rep distance** is measured from the moment you start to the moment you press Lap, between GPS fixes if needed. With perfect GPS it is within about 1 m; real GPS wobbles by a few metres.
- **Full brightness:** the app sets the screen to 100% while it is open and puts your own brightness setting back when it closes or goes to sleep. Turn this off on the phone: "Full screen brightness while the app is open".
- **The screen stays on** during a session, however long. Before a session or after it, 10 minutes without a touch lets the screen and GPS go off to save the battery; any button, tap or swipe brings them back.
- **Notifications:** Zepp OS doesn't let an app turn on Do Not Disturb, only read it. While it's off, the start screen shows "Tip: turn on Do Not Disturb". Swipe down from the watch face to the control centre and tap the moon before you start.
- During a session Zepp OS closes apps about 10 s after the screen goes off. Progress is saved after every press and every 20 s, in small pieces and never just before a cue, so saving does not hold up the countdown; if the app is closed anyway, it carries on when reopened. After more than 4 hours it saves that run instead and sends it to the phone.
- **Turn recording off** in settings (Record GPS + heart rate: Off) to use the app only for the cues, for example next to a phone that records.

## Getting the run onto Strava

1. When you finish, the watch sends the run to the phone. The done screen says "On your phone". If the phone was out of reach, it says "No phone · saved on watch". Press **Send** with the phone nearby, or just carry on: every unsent run stays on the watch and is sent the next time you open the app near the phone. A run is removed from the watch only once the phone confirms it is stored.
2. On the phone: **Zepp app › Profile › Amazfit Balance › App settings › Track Pacer Run**. The latest run is at the top: **Send to Strava** or **View**; older ones are under **Your runs**. It opens <https://jacklim112.github.io/trackintervals/run.html> with the run in the link.
3. The page shows each rep's time against its target, the GPS distance, your pace per 400 m and heart rate, and the trace on the track.
4. **Lane:** by default each part is drawn in the lane set on the watch at the time (**As set: 8→2→8**). Or pick one lane (1–8) for the whole run. The page fits the standard 400 m track shape to your GPS points and moves them onto the lane's line, as Track Run does. A 400 in lane 2 then measures 407 m and in lane 8 453 m (the standard staggers). Turn off *Snap to lane* to see and download the raw GPS.
5. **Send to Strava**: in the Zepp app this opens the run in Chrome. Tap it again there: it saves the `.tcx` and opens Strava's upload page, where you tap **Choose Files** and pick the file. If Chrome doesn't open, use **Copy link** and paste it into your browser. The Strava website is needed because uploading a file isn't offered in the Strava app. Each rep and rest becomes a Strava lap.

The run is packed into the link itself (about 4 KB for a short session and up to about 40 KB for 45 minutes), so nothing is uploaded anywhere until you upload the `.tcx` to Strava. The phone keeps your last 10 runs, and the rep times of your last 100 sessions.

## Comparing sessions

Opening a run also shows your earlier sessions with the same rep distances (10 × 400 compares with 12 × 400): average time, difference from the target, how far off each rep was on average, and heart rate. **Compare all sessions** under your runs shows every session, grouped by distance.

## Settings (Zepp app › Track Pacer Run)

- **Workout:** code or preset, as in the extension.
- **Cues:** buzz every 100/200/400 m; a 5 s or 3 s countdown; a rep ends on Lap or at the target time; after a rest, auto-start or wait for Lap.
- **Warm-up first / Cool-down after:** On by default. With warm-up off, the top button starts a get-ready countdown (10/20/30 s) into rep 1.
- **Record GPS + heart rate:** On by default.
- **Your lanes:** for the reps, the warm-up and the cool-down.

A workout or lane you send during a session is kept and used once that session ends.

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
- `app-side/index.js`: the phone side service. It sends the workout to the watch, reassembles runs, keeps the last 10 and the rep times of the last 100.
- `setting/index.js`: the settings page in the Zepp app, including the list of runs.
- `shared/`: copies of `core/pacer-core.js` (timing) and `core/run-file.js` (run packing, track fit, lane snapping, `.tcx`), made by `scripts/sync-core.mjs`.
- `web/run.html`: the run page, built into `dist/` with `core/run-file.js` inlined.
- Tests: `tests/watch-app.test.mjs` runs the app on a simulated clock with simulated buttons, GPS and phone. `tests/run-file.test.mjs` covers packing, `.tcx`, and the track fit on noisy GPS in lanes 1, 2 and 8. `tests/settings-page.test.mjs` presses the controls of the phone settings page.
