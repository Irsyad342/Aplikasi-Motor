/**
 * generate-sw-version.mjs — tulis ulang VERSION di public/sw.js pada setiap
 * build/deploy.
 *
 * Kenapa: Service Worker hanya "melihat" pembaruan bila isi sw.js berubah.
 * Dengan VERSION unik per deploy (dari VERCEL_GIT_COMMIT_SHA + timestamp),
 * browser otomatis mendeteksi SW baru, cache versi lama dibersihkan saat
 * activate, dan pengguna PWA mendapatkan frontend terbaru tanpa instal ulang.
 *
 * Dipanggil oleh skrip `build` di package.json (berjalan di Vercel).
 * Tanpa env Vercel (build lokal), fallback ke timestamp — tetap unik.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const swPath = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'sw.js')
const sw = readFileSync(swPath, 'utf8')

const sha = (process.env.VERCEL_GIT_COMMIT_SHA || process.env.MOTOMATE_BUILD_SHA || '')
  .replace(/[^0-9a-f]/gi, '')
  .slice(0, 10)
const stamp = Date.now().toString(36)
const version = sha ? `motomate-${sha}-${stamp}` : `motomate-${stamp}`

const updated = sw.replace(/const VERSION = '[^']*'/, `const VERSION = '${version}'`)
if (updated === sw) {
  console.warn('[sw-version] PERINGATAN: baris VERSION tidak ditemukan di public/sw.js')
  process.exit(1)
}
writeFileSync(swPath, updated)
console.log(`[sw-version] VERSION=${version}`)
