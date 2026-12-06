/* MotoMate Service Worker — PWA untuk Chrome Android.
 *
 * Strategi:
 *  - API (semua di bawah /api/): SELALU jaringan, tidak pernah di-cache —
 *    data pribadi, sesi, dan autentikasi tidak pernah tersentuh cache publik.
 *  - Aset statis (chunk Next.js ber-hash, ikon, font, manifest): cache-first —
 *    file ber-hash aman disimpan jangka panjang.
 *  - Navigasi halaman: network-first, fallback ke snapshot cache terakhir,
 *    fallback terakhir ke /offline.html — tidak pernah layar kosong.
 *  - Pembaruan: VERSION ditulis ulang otomatis setiap deploy Vercel
 *    (scripts/generate-sw-version.mjs) → browser mendeteksi sw.js baru →
 *    cache lama dibersihkan saat activate → pengguna memuat versi terbaru.
 *
 * Sesi pengguna aman: cookie httpOnly tidak tersentuh SW dan cache
 * dibersihkan menyeluruh saat versi berganti.
 */
const VERSION = 'motomate-v3' // ← placeholder; diganti otomatis saat build/deploy
const STATIC_CACHE = `${VERSION}-static`
const PAGES_CACHE = `${VERSION}-pages`

/* App shell minimum: fallback offline + manifest + ikon instalasi Light Mode */
const PRECACHE = [
  '/offline.html',
  '/manifest.webmanifest',
  '/images/app-icon-192.png',
  '/images/app-icon-512.png',
  '/images/app-icon-maskable-192.png',
  '/images/app-icon-maskable-512.png',
]

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(STATIC_CACHE)
      .then((cache) => cache.addAll(PRECACHE))
      .then(() => self.skipWaiting())
  )
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => !k.startsWith(VERSION))
            .map((k) => caches.delete(k))
        )
      )
      .then(() => self.clients.claim())
  )
})

self.addEventListener('fetch', (event) => {
  const req = event.request
  if (req.method !== 'GET') return

  const url = new URL(req.url)

  // ---------- API: jaringan saja, tanpa cache apa pun ----------
  if (url.pathname.startsWith('/api/')) return

  // ---------- Aset statis same-origin: cache-first ----------
  if (
    url.origin === self.location.origin &&
    (url.pathname.startsWith('/_next/static/') ||
      url.pathname.startsWith('/images/') ||
      url.pathname === '/manifest.webmanifest' ||
      /\.(png|jpe?g|webp|svg|ico|woff2?)$/.test(url.pathname))
  ) {
    event.respondWith(
      caches.match(req).then(
        (cached) =>
          cached ||
          fetch(req).then((res) => {
            const copy = res.clone()
            caches
              .open(STATIC_CACHE)
              .then((cache) => cache.put(req, copy))
              .catch(() => {})
            return res
          })
      )
    )
    return
  }

  // ---------- Navigasi halaman: network-first + fallback berlapis ----------
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          const copy = res.clone()
          caches
            .open(PAGES_CACHE)
            .then((cache) => cache.put(req, copy))
            .catch(() => {})
          return res
        })
        .catch(() =>
          caches
            .match(req, { ignoreSearch: true })
            .then((c) => c || caches.match('/'))
            .then((c) => c || caches.match('/offline.html'))
        )
    )
  }
})
