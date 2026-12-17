/* Renders the app icons from one SVG design (needs Playwright; run once, PNGs are committed).
   node scripts/make-icons.mjs */
import { createRequire } from 'node:module'
const { chromium } = createRequire(import.meta.url)('playwright') // global install works too
import { mkdirSync } from 'node:fs'

const track = (s, pad) => {
  // stadium-shaped track with a teal "ghost" dot, centred in an s x s square
  const w = s - 2 * pad, h = w * 0.56, x = pad, y = (s - h) / 2, r = h / 2, lw = s * 0.075
  return `<rect x="${x + lw / 2}" y="${y + lw / 2}" width="${w - lw}" height="${h - lw}" rx="${r - lw / 2}" fill="#1F4D33" stroke="#B8452F" stroke-width="${lw}"/>
  <line x1="${x + w * 0.72}" y1="${y + h - lw}" x2="${x + w * 0.72}" y2="${y + h}" stroke="#fff" stroke-width="${s * 0.012}"/>
  <circle cx="${x + w * 0.5}" cy="${y + h - lw / 2}" r="${lw * 0.78}" fill="#3BE3C4" stroke="#fff" stroke-width="${s * 0.012}"/>`
}
const svg = (s, { pad, round }) => `<svg xmlns="http://www.w3.org/2000/svg" width="${s}" height="${s}" viewBox="0 0 ${s} ${s}">
  ${round ? `<circle cx="${s / 2}" cy="${s / 2}" r="${s / 2}" fill="#0A1520"/>` : `<rect width="${s}" height="${s}" fill="#0A1520"/>`}
  ${track(s, pad)}</svg>`

const jobs = [
  ['web/icons/icon-192.png', 192, { pad: 192 * 0.12 }],
  ['web/icons/icon-512.png', 512, { pad: 512 * 0.12 }],
  ['web/icons/maskable-512.png', 512, { pad: 512 * 0.22 }],
  ['watch/track-pacer-ext/assets/common.r/icon.png', 248, { pad: 248 * 0.16, round: true }],
]
const b = await chromium.launch()
const p = await b.newPage()
for (const [file, s, o] of jobs) {
  mkdirSync(file.split('/').slice(0, -1).join('/'), { recursive: true })
  await p.setViewportSize({ width: s, height: s })
  await p.setContent(`<html><body style="margin:0;background:transparent">${svg(s, o)}</body></html>`)
  await p.locator('svg').screenshot({ path: file, omitBackground: true })
  console.log('wrote', file)
}
await b.close()
