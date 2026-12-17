# How it fits together

```
core/pacer-core.js          timing engine (pure JS, no DOM): track geometry, cue timeline,
                            pace parsing, workout codes, a runner (pause/skip/add rest)
app/track-pacer.html        the full web app (UI + its own copy of the engine, kept in step
                            with core by tests/parity.test.mjs)
web/                        installable-app parts: manifest, service worker, icons,
                            pwa.js (media-button bridge, install button)
scripts/build-web.mjs       app + web/ → dist/ (what GitHub Pages serves)
watch/track-pacer-ext/      Zepp OS workout extension
  data-widget/index.js        the watch page: ring, clock, buzzes, Skip / Pause
  app-side/index.js           runs in the Zepp phone app: sends the workout code to the watch
  setting/index.js            the settings screen in the Zepp phone app
  shared/pacer-core.js        copy of core (scripts/sync-core.mjs)
tests/
  core.test.mjs               engine: cue times, paces, rests, codes, runner
  watch-sim.test.mjs          watch page on a simulated clock with stand-in Zepp APIs
  parity.test.mjs             browser: web app = core, service worker, media buttons
```

## Track model

Lane 1, 400 m: straights of 84.39 m and bends of radius 36.80 m. Distance is measured anticlockwise from the finish line. Every rep finishes on the finish line, so a rep of distance `D` starts `(400 − D mod 400) mod 400` metres round the track (an 800 m starts on the line, a 300 m starts at the 100 m mark).

## Cue timeline

For each rep, every mark at `d` metres (each 100 m by default) is due at `t = d × pace`. The countdown `5, 4, 3, 2, 1` fires at `t−5 … t−1`, dropping counts that would overlap the previous mark. The last mark is the finish. Rests have a "next rep" call, a 10-second warning when the rest is 20 s or longer, and the countdown into GO (auto mode) or a "ready" call and a tap to start (manual mode).

The web app schedules beeps ahead on the audio clock so they are exact even when the page is throttled. The watch ticks every 100 ms. Cues more than 1.5 s late (page hidden or off screen) are skipped, not played late.
