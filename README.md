# Track Pacer

A ghost pacer for track intervals. You set the session (for example 12 × 400 m at 2:00 per lap with 1:00 rest). Track Pacer shows where you should be on a 400 m track and counts you **5-4-3-2-1 into every 100 m mark** by voice, beeps, vibration and big numbers.

Example, 400 m at 2:00 (5:00/km): the countdown starts at 0:25 to hit 100 m at 0:30, then 0:55 → 200 m at 1:00, 1:25 → 300 m at 1:30, and 1:55 → 400 m at 2:00. The same works for 200 m to 1200 m and more, at any pace, with mixed distances and paces in one session.

| Part | What it is | Status |
|---|---|---|
| **A. Web app** | [`app/track-pacer.html`](app/track-pacer.html): plan, run and review a session in any browser | Done |
| **B. Phone app** | The web app as an installable app (PWA) that works offline, controlled by your watch or headphone media buttons | Done, see [docs/PWA.md](docs/PWA.md) |
| **C. Strava** | A `.tcx` file (laps, heart rate, GPS snapped to your lane) to upload at strava.com/upload. Automatic upload needs a paid Strava API subscription, so it's manual | Done via the watch app, see [docs/WATCH-APP.md](docs/WATCH-APP.md) |
| **D. Amazfit watch** | Zepp OS workout extension for the Amazfit Balance: buzzes the cues on your wrist inside the watch's own Track Run or Outdoor Run | In use (0.3.1), see [docs/WATCH.md](docs/WATCH.md) |
| **E. Watch app** | Standalone Zepp OS app: cues, button control, records GPS and heart rate for the `.tcx` | Built and tested in simulation; needs its own App ID to install, see [docs/WATCH-APP.md](docs/WATCH-APP.md) |

## Use it

- **Phone:** open <https://jacklim112.github.io/trackintervals/> in Chrome or Firefox, then choose *Install app*. The voice needs a real browser: in-app browsers (for example inside the Claude app) have no speech.
- **Watch:** the extension inside a native workout ([docs/WATCH.md](docs/WATCH.md)), or the standalone app ([docs/WATCH-APP.md](docs/WATCH-APP.md)).
- **A recorded run:** opens at <https://jacklim112.github.io/trackintervals/run.html> from the Zepp app's Track Pacer Run settings.

## Entering a session

- **Pace** in any form: `5:00` or `5.00` or `500` per km, `2:00` per 400 m, or a rep time. The app shows the other units for you.
- **Defaults:** 2:00 per 400 m; rest 1:00 after a 400 m and 2:00 after 800 m or more.
- **Workout code:** the same text works in the web app and on the watch:

  ```
  12x400@2:00r1:00
  1x400@2:00r1:00, 1x800@2:00r2:00, 2x1200@2:00r2:00|3:00, 1x800@2:00r2:00, 1x400@2:00r1:00
  3x1000@4:10/km r2:30, 4x300@1:05r0:45
  ```

  `NxDIST@PACE` where the pace is per 400 m unless it ends in `/km`; `rREST` is the rest between reps; `|REST` is the rest after the block.

## Develop

```bash
npm ci
```

```bash
npm test                # timing engine, run files and track fit, the watch extension and app on a simulated clock
```

```bash
npm run build:web       # builds dist/ (the installable app)
```

```bash
npm run test:parity     # browser checks: needs Playwright and Chromium
```

Layout and how the parts fit together: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).
