# Roadmap

## C. Strava upload (planned)

The Strava API is **free** and does **not** need a Strava subscription. It needs:

1. A Strava API application (free): <https://www.strava.com/settings/api>. It gives a Client ID and Client Secret.
2. A small server, or a serverless function, to hold the secret and do the OAuth sign-in. GitHub Pages can't keep secrets.

### If you run with the watch (D)

The watch already records GPS and heart rate and Zepp syncs the run to Strava. So C becomes: after the run, **edit that Strava activity** to add the session (laps with target vs actual pace, the workout code) to its description. That needs the `activity:write` permission only.

### If you run with the phone only

The phone app would record GPS itself and upload a `.fit` or `.tcx` file with laps. That needs the screen kept on and is less accurate than the watch.

## Other ideas

- Lane choice (lanes 2–8 distances) and other start positions.
- Reps that do not finish on the finish line (for example 300 m from the 300 m start).
- Session history with actual vs target splits from the watch.
