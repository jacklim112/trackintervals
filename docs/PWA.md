# B. Phone app (installable web app)

## One-time setup: publish on GitHub Pages (free, no sign-up)

1. Merge to `main`.
2. In the repository go to **Settings → Pages → Build and deployment → Source** and choose **GitHub Actions**.
3. The *Test and deploy* workflow runs the tests and publishes the app. The address is `https://<your-user>.github.io/trackintervals/`.

## Install on Android

1. Open the address in **Chrome** (or Firefox).
2. Tap **Install app** in the app's header, or ⋮ → *Install app* / *Add to Home screen*.
3. It opens full screen like an app and works offline after the first load.

Your saved workouts and settings are kept on the phone in the installed app. (The Claude artifact keeps its own separate copy.)

## Control it from your watch or headphones

While a session is running the app shows as a playing media item, so the **music controls** on the Amazfit Balance (or headphone buttons, or the lock screen) control it:

| Button | Does |
|---|---|
| Play / pause | Pause or resume the session |
| Next track | Skip the rest (starts the 5-second countdown), or start the rep in tap-to-start mode |
| Previous track | Add 15 s to the rest |

The track title shows the live status, such as `Rep 3/12 · 400 m` or `Rest 0:42`.

On the Balance, open the **Music** app on the watch (phone music control) while running; it needs the watch connected to the Zepp app.

## Keep in mind

- Keep the screen on, or at least keep the app open. Android may throttle a page in the background; the app schedules beeps ahead to cope, but voice can drift when the screen is off.
- The app plays a near-silent sound loop so the media controls stay active. Other music apps will take over the controls if you start them.
- Not yet tested on a real phone with the Balance: the media-button mapping is tested in a browser only. Please report what works.
