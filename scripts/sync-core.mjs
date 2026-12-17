/* Copies the shared core into the watch project (Zepp's bundler only sees files inside the project). */
import { copyFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const dest = join(root, 'watch/track-pacer-ext/shared')
mkdirSync(dest, { recursive: true })
copyFileSync(join(root, 'core/pacer-core.js'), join(dest, 'pacer-core.js'))
console.log('core/pacer-core.js -> watch/track-pacer-ext/shared/pacer-core.js')
