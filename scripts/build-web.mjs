/*
 * Builds the installable web app (stage B) into dist/.
 *
 * app/track-pacer.html is the single source of the app. Claude's artifact
 * viewer adds its own <html>/<head> around it; here we add ours, plus the
 * manifest, the service worker and web/pwa.js.
 *
 *   node scripts/build-web.mjs        -> dist/ (deploy this folder anywhere static)
 */
import { readFileSync, writeFileSync, mkdirSync, cpSync, rmSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const out = join(root, 'dist')
const app = readFileSync(join(root, 'app/track-pacer.html'), 'utf8')
const pwa = readFileSync(join(root, 'web/pwa.js'), 'utf8')
// run.html (a recorded watch run: laps, lane-snapped trace, .tcx) with core/run-file.js inlined
const runFile = buildSync({ entryPoints: [join(root, 'core/run-file.js')], bundle: true, format: 'iife', globalName: 'RunFile', write: false, target: 'es2019' }).outputFiles[0].text
const runPage = readFileSync(join(root, 'web/run.html'), 'utf8').replace('/*__RUNFILE__*/', () => runFile)
const build = createHash('sha256').update(app + pwa + runPage + readFileSync(join(root, 'web/sw.js'))).digest('hex').slice(0, 10)

// The same small reset the artifact viewer provides, so the page looks identical.
const head = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="theme-color" content="#0A1520">
<meta name="description" content="Ghost pacer on a 400 m track with a 5-4-3-2-1 countdown into every 100 m mark.">
<link rel="manifest" href="manifest.webmanifest">
<link rel="icon" type="image/png" href="icons/icon-192.png">
<link rel="apple-touch-icon" href="icons/icon-192.png">
<style>
:root { color-scheme: light; padding-top: env(safe-area-inset-top, 0px); padding-bottom: env(safe-area-inset-bottom, 0px); }
body { margin: 0; font: 14px/1.4 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
img { max-width: 100%; }
[hidden] { display: none !important; }
</style>
</head>
<body>
`

rmSync(out, { recursive: true, force: true })
mkdirSync(out, { recursive: true })
writeFileSync(join(out, 'index.html'), `${head}${app}\n<script src="pwa.js?v=${build}"></script>\n</body>\n</html>\n`)
writeFileSync(join(out, 'pwa.js'), pwa)
writeFileSync(join(out, 'run.html'), runPage)
writeFileSync(join(out, 'sw.js'), readFileSync(join(root, 'web/sw.js'), 'utf8').replace('__BUILD__', build))
cpSync(join(root, 'web/manifest.webmanifest'), join(out, 'manifest.webmanifest'))
cpSync(join(root, 'web/icons'), join(out, 'icons'), { recursive: true })
writeFileSync(join(out, '.nojekyll'), '')
console.log(`Built dist/ (build ${build})`)
