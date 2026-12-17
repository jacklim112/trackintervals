/* Copies the shared core into the watch projects (Zepp's bundler only sees files inside a project). */
import { copyFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const copies = {
  'watch/track-pacer-ext/shared': ['pacer-core.js'],
  'watch/track-pacer-app/shared': ['pacer-core.js', 'run-file.js', 'presets.js'],
}
for (const [dir, files] of Object.entries(copies)) {
  mkdirSync(join(root, dir), { recursive: true })
  for (const f of files) { copyFileSync(join(root, 'core', f), join(root, dir, f)); console.log(`core/${f} -> ${dir}/${f}`) }
}
