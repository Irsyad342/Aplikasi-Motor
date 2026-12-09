'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { toast } from 'sonner'
import {
  Bell,
  BellRing,
  Bike,
  ChevronDown,
  CircleDollarSign,
  Fuel,
  MapPinOff,
  Plus,
  Search,
  Unlink,
  Wrench,
  X,
} from 'lucide-react'
import type { AppState, ComponentDTO, ExpenseDTO, TripDTO, VehicleDTO, CvtLogDTO } from '@/lib/state'
import { BENGKEL_LIST } from '@/lib/bengkel'
import { bearingDeg, haversineKm, type LatLng } from '@/lib/geo'
import { useLocation } from '@/lib/use-location'
import { requestScreenLock, releaseScreenLock } from '@/lib/wake-lock'
import {
  clearActiveTrip,
  readActiveTrip,
  saveActiveTrip,
  type SavedTrip,
} from '@/lib/active-trip'
import { formatKm, formatKm1, statusLabel } from '@/lib/status'
import { enqueueTrip, queueSize, syncTrips } from '@/lib/trip-queue'
import {
  isNativeApp,
  nativeDiscard,
  nativeFinish,
  nativeGetStatus,
  nativeRequestPermissions,
  nativeResume,
  nativeStart,
  onNativeTripFinished,
  onNativeTripUpdate,
} from '@/lib/native-trip'
import { cn } from '@/lib/utils'
import { BottomNav, type View } from '@/components/rc/nav'
import {
  Btn,
  Card,
  ConfirmSheet,
  Field,
  IconBtn,
  Pill,
  Sheet,
  statusTone,
  inputCls,
  selectCls,
  formatRupiah,
  type QuickAction,
  type TrackingState,
} from '@/components/rc/ui'
import { HomeView } from '@/components/rc/home-view'
import { RideView } from '@/components/rc/ride-view'
import { AuthView, type AuthUser } from '@/components/rc/auth-view'
import { MaintenanceView } from '@/components/rc/maintenance-view'
import { CvtGuideView } from '@/components/rc/cvt-guide-view'
import { VehicleView } from '@/components/rc/vehicle-view'
import { HistoryView } from '@/components/rc/history-view'
import { SettingsView } from '@/components/rc/settings-view'
import { WelcomeView } from '@/components/rc/welcome-view'
import { ComponentDetail } from '@/components/ridecheck/component-detail'
import { BengkelView } from '@/components/ridecheck/bengkel-view'
import { SearchOverlay } from '@/components/ridecheck/search-overlay'
import { ServiceWorkerRegister, InstallPrompt } from '@/components/ridecheck/pwa'

async function api<T = unknown>(path: string, method: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  })
  if (!res.ok) {
    const err = await res.json().catch(() => ({}))
    throw new Error((err as { error?: string }).error || 'Terjadi kesalahan')
  }
  return res.json() as Promise<T>
}

function greeting(): string {
  const h = new Date().getHours()
  if (h >= 4 && h < 11) return 'Selamat pagi'
  if (h >= 11 && h < 15) return 'Selamat siang'
  if (h >= 15 && h < 18) return 'Selamat sore'
  return 'Selamat malam'
}

function todayInput(): string {
  const d = new Date()
  const pad = (v: number) => String(v).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/** Cache state terakhir di perangkat — agar aplikasi terbuka instan tanpa spinner. */
const STATE_CACHE_KEY = 'mm-state-cache'

function readStateCache(): AppState | null {
  try {
    const raw = localStorage.getItem(STATE_CACHE_KEY)
    if (!raw) return null
    const data = JSON.parse(raw) as AppState
    if (data && data.vehicle && Array.isArray(data.components) && Array.isArray(data.vehicles)) {
      // Cache versi lama belum punya cvtLogs — normalisasi agar tidak crash
      if (!Array.isArray(data.cvtLogs)) data.cvtLogs = []
      return data
    }
  } catch {
    /* cache rusak — abaikan */
  }
  return null
}

function writeStateCache(data: AppState) {
  try {
    localStorage.setItem(STATE_CACHE_KEY, JSON.stringify(data))
  } catch {
    /* penyimpanan penuh — abaikan */
  }
}

function firstName(name: string): string {
  return name.trim().split(/\s+/)[0] || 'Rider'
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean)
  if (parts.length === 0) return 'MM'
  const first = parts[0][0] ?? ''
  const second = parts.length > 1 ? parts[parts.length - 1][0] ?? '' : parts[0][1] ?? ''
  return (first + second).toUpperCase()
}

export default function Home() {
  const [user, setUser] = useState<AuthUser | null>(null)
  const [authReady, setAuthReady] = useState(false)
  const [state, setState] = useState<AppState | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [vehicleId, setVehicleId] = useState<string | null>(null)
  const [view, setView] = useState<View>('home')

  // Overlays & sheets
  const [openDetailId, setOpenDetailId] = useState<string | null>(null)
  const [searchOpen, setSearchOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [notifOpen, setNotifOpen] = useState(false)
  const [switcherOpen, setSwitcherOpen] = useState(false)
  const [addVehicleOpen, setAddVehicleOpen] = useState(false)
  const [editVehicle, setEditVehicle] = useState<VehicleDTO | null>(null)
  const [odoOpen, setOdoOpen] = useState(false)
  const [serviceOpen, setServiceOpen] = useState<{ open: boolean; componentId: string | null }>({ open: false, componentId: null })
  const [installOpen, setInstallOpen] = useState<{ open: boolean; componentId: string | null }>({ open: false, componentId: null })
  const [tripOpen, setTripOpen] = useState(false)
  const [expenseOpen, setExpenseOpen] = useState(false)
  // Popup panduan GPS — muncul saat GPS belum aktif / izin lokasi ditolak
  const [gpsHelp, setGpsHelp] = useState<{
    open: boolean
    reason: 'denied' | 'unavailable' | 'unsupported'
  }>({ open: false, reason: 'unavailable' })
  // Popup peringatan
  const [confirmLepas, setConfirmLepas] = useState(false)
  const [confirmReset, setConfirmReset] = useState(false)

  // Lokasi GPS asli (jangan fallback diam-diam ke Jakarta)
  const loc = useLocation()
  const { pos: locPos, status: locStatusRaw, refresh: locRefresh } = loc

  // Select mode (perawatan)
  const [selectMode, setSelectMode] = useState(false)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())

  // Chips
  const [autoTrack, setAutoTrack] = useState(false)
  const [reminder, setReminder] = useState(true)

  // Tracking — 100% GPS asli, tanpa mode simulasi. GPS wajib aktif untuk merekam.
  const [tracking, setTracking] = useState<TrackingState | null>(null)
  const watchRef = useRef<number | null>(null)
  // Jangkar (titik acuan) jarak: langkah dihitung dari jangkar, bukan fix terakhir,
  // sehingga jitter GPS saat diam tidak menumpuk km palsu.
  const lastPosRef = useRef<LatLng | null>(null)
  const lastTsRef = useRef(0)
  const pathRef = useRef<[number, number][]>([])
  const headingRef = useRef(0)
  // true bila watch sudah diturunkan ke akurasi jaringan (fallback GPS presisi)
  const watchLowAccRef = useRef(false)
  // Referensi state untuk handler di luar render (pagehide, visibilitychange)
  const trackingRef = useRef<TrackingState | null>(null)
  const lastPersistRef = useRef(0)
  // Referensi watch GPS — dipanggil ulang dengan akurasi rendah saat sinyal sulit
  const beginWatchRef = useRef<(highAccuracy: boolean) => void>(() => {})
  // Wake lock — layar tetap menyala selama merekam agar GPS tidak berhenti
  const wakeLockRef = useRef<WakeLockSentinel | null>(null)
  // Status wake lock untuk umpan balik jujur di kartu rekam
  const [wakeActive, setWakeActive] = useState(false)
  // Guard single-flight Selesai — tekan berkali-kali tetap satu kali kirim
  const finishingRef = useRef(false)
  const [finishing, setFinishing] = useState(false)
  // Perjalanan tersimpan yang belum selesai (pulih dari layar mati / aplikasi tertutup)
  const [savedTrip, setSavedTrip] = useState<SavedTrip | null>(null)
  // Jumlah perjalanan yang menunggu sinkronisasi ke server (antrean offline)
  const [pendingSync, setPendingSync] = useState(0)
  const pendingSyncRef = useRef(0)
  // Mode native Android (Capacitor WebView): GPS lewat Foreground Service
  // native sehingga perekaman lanjut saat layar terkunci. false di browser.
  const [nativeMode, setNativeMode] = useState(false)
  const nativeModeRef = useRef(false)
  // Sesi native yatim: service GPS dihentikan sistem tapi data masih ada
  const [nativeOrphan, setNativeOrphan] = useState<{
    startedAt: number
    distanceKm: number
  } | null>(null)
  // Pemulihan status dari service native saat aplikasi dibuka kembali
  const [nativeStarting, setNativeStarting] = useState(false)

  // Cermin state tracking untuk akses dari callback
  useEffect(() => {
    trackingRef.current = tracking
  }, [tracking])

  // ---------- Persistensi progres perjalanan (tahan layar mati / aplikasi ditutup) ----------
  const persistTrip = useCallback((force = false) => {
    const t = trackingRef.current
    if (!t) return
    const nowTs = Date.now()
    if (!force && nowTs - lastPersistRef.current < 4000) return
    lastPersistRef.current = nowTs
    saveActiveTrip({
      startedAt: t.startedAt,
      distance: t.distance,
      path: pathRef.current,
      movingMs: t.movingMs,
    })
  }, [])
  const [livePath, setLivePath] = useState<[number, number][]>([])
  const [currentPos, setCurrentPos] = useState<[number, number] | null>(null)
  const [heading, setHeading] = useState(0)
  const [, setTick] = useState(0)
  const [locMode, setLocMode] = useState<'waiting' | 'gps' | 'coarse'>('waiting')
  // Detak detik sejak mulai rekam tanpa fix GPS (umpan balik "Coba Lagi")
  const [gpsWaitSec, setGpsWaitSec] = useState(0)

  // ---------- Data ----------
  const loadState = useCallback(async (id?: string) => {
    const res = await fetch(id ? `/api/state?vehicleId=${id}` : '/api/state', { cache: 'no-store' })
    if (!res.ok) throw new Error('Gagal memuat data')
    const data: AppState = await res.json()
    if (!data || !Array.isArray(data.components) || !Array.isArray(data.vehicles)) {
      throw new Error('Data tidak valid')
    }
    setState(data)
    setLoadError(null)
    if (data.vehicle) setVehicleId(data.vehicle.id)
    writeStateCache(data)
  }, [])

  // ---------- Auth ----------
  useEffect(() => {
    let alive = true
    fetch('/api/auth/me', { cache: 'no-store' })
      .then((r) => r.json())
      .then((d: { user: AuthUser | null }) => {
        if (alive && d?.user) setUser(d.user)
      })
      .catch(() => {})
      .finally(() => {
        if (alive) setAuthReady(true)
      })
    return () => {
      alive = false
    }
  }, [])

  const logout = useCallback(async () => {
    try {
      await fetch('/api/auth/logout', { method: 'POST' })
    } catch {
      /* tetap keluar di sisi klien */
    }
    try {
      localStorage.removeItem(STATE_CACHE_KEY)
    } catch {
      /* abaikan */
    }
    clearActiveTrip()
    setSavedTrip(null)
    setUser(null)
    setState(null)
    setLoadError(null)
    setView('home')
    setSettingsOpen(false)
  }, [])

  /** Ubah profil (nama/email) — PATCH /api/auth/me, lalu segarkan state lokal */
  const renameUser = useCallback(async (data: { name?: string; email?: string }) => {
    const res = await fetch('/api/auth/me', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    })
    const json = (await res.json().catch(() => ({}))) as { user?: AuthUser; error?: string }
    if (!res.ok || !json.user) {
      throw new Error(json.error || 'Gagal menyimpan profil')
    }
    setUser(json.user)
    toast.success('Profil diperbarui')
  }, [])

  const hydratedRef = useRef(false)

  // ---------- Sinkronisasi antrean perjalanan offline ----------
  const refreshPendingCount = useCallback(() => {
    const n = queueSize()
    pendingSyncRef.current = n
    setPendingSync(n)
  }, [])

  /**
   * Kirim perjalanan yang tertunda ke server (dipanggil saat selesai rekam,
   * saat koneksi kembali, halaman terlihat lagi, dan berkala).
   * Return true bila seluruh antrean habis — dipakai untuk pesan toast jujur:
   * "tersimpan" vs "tersimpan di perangkat, menunggu sinkronisasi".
   */
  const syncPendingTrips = useCallback(
    async (opts?: { silent?: boolean }): Promise<boolean> => {
      if (!user) {
        refreshPendingCount()
        return false
      }
      if (pendingSyncRef.current === 0) return true
      try {
        const res = await syncTrips(user.id)
        refreshPendingCount()
        if (res.synced > 0) {
          if (opts?.silent !== true) {
            toast.success(
              res.pending > 0
                ? `${res.synced} perjalanan tersinkron, ${res.pending} masih menunggu`
                : `${res.synced} perjalanan tersinkron`
            )
          }
          // Data odometer & daftar berubah di server — muat ulang diam-diam
          try {
            await loadState(vehicleId ?? undefined)
          } catch {
            /* muat ulang gagal — data tetap aman di server */
          }
        }
        return res.pending === 0
      } catch {
        refreshPendingCount()
        return false
      }
    },
    [user, vehicleId, loadState, refreshPendingCount]
  )

  const syncPendingTripsRef = useRef(syncPendingTrips)
  // Cermin terbaru — dipakai oleh effect hidrasi agar effect tidak ikut berjalan
  // ulang setiap vehicleId berubah (pemilihan kendaraan pengguna tetap terjaga).
  useEffect(() => {
    syncPendingTripsRef.current = syncPendingTrips
  }, [syncPendingTrips])

  useEffect(() => {
    if (!user) return
    // Hidrasi instan dari cache perangkat — tampilan langsung terbuka tanpa loading
    const cached = readStateCache()
    if (cached) {
      hydratedRef.current = true
      // eslint-disable-next-line react-hooks/set-state-in-effect -- hidrasi dari cache lokal (sistem eksternal)
      setState(cached)
      if (cached.vehicle) setVehicleId(cached.vehicle.id)
    }
    // Antrean offline dihitung sejak awal — banner "menunggu sinkronisasi" muncul jika ada
    refreshPendingCount()
    // Sinkronisasi segar di latar belakang — UI diperbarui diam-diam bila ada perubahan
    loadState()
      .then(() => {
        // Ada perjalanan tertunda dari sesi offline sebelumnya? Kirim sekarang.
        if (pendingSyncRef.current > 0) void syncPendingTripsRef.current()
      })
      .catch((e) => {
        if (!hydratedRef.current) {
          const msg = e instanceof Error ? e.message : 'Gagal memuat data'
          setLoadError(msg)
          toast.error(msg)
        }
      })
    // Dependensi sengaja hanya user/loadState/refreshPendingCount — hidrasi cukup
    // sekali per sesi login; sinkronisasi berkala ditangani effect terpisah.
  }, [user, loadState, refreshPendingCount])

  // Sinkron ulang otomatis: koneksi kembali, halaman terlihat lagi, dan berkala
  useEffect(() => {
    const onOnline = () => void syncPendingTrips()
    const onVisible = () => {
      if (document.visibilityState === 'visible' && pendingSyncRef.current > 0) {
        void syncPendingTrips()
      }
    }
    const id = window.setInterval(() => {
      if (pendingSyncRef.current > 0 && navigator.onLine) void syncPendingTrips()
    }, 30_000)
    window.addEventListener('online', onOnline)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.removeEventListener('online', onOnline)
      document.removeEventListener('visibilitychange', onVisible)
      window.clearInterval(id)
    }
  }, [syncPendingTrips])

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- baca preferensi tersimpan dari localStorage (sistem eksternal)
    setAutoTrack(localStorage.getItem('rc-auto') === '1')
    setReminder(localStorage.getItem('rc-reminder') !== '0')
  }, [])

  // Deep-link dari shortcut PWA: /?view=perjalanan|bengkel|riwayat|kendaraan
  useEffect(() => {
    const v = new URLSearchParams(window.location.search).get('view')
    const map: Record<string, View> = {
      perjalanan: 'ride',
      bengkel: 'bengkel',
      riwayat: 'history',
      kendaraan: 'vehicle',
      home: 'home',
    }
    if (v && map[v]) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- deep-link dari URL shortcut PWA (sistem eksternal)
      setView(map[v])
    }
  }, [])

  // tick re-render saat tracking aktif
  useEffect(() => {
    if (!tracking) return
    const i = setInterval(() => setTick((t) => t + 1), 1000)
    return () => clearInterval(i)
  }, [tracking?.startedAt, tracking])

  // Hitung detik menunggu fix GPS — untuk umpan balik "Coba Lagi" di kartu rekam
  useEffect(() => {
    if (!tracking || locMode !== 'waiting') {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- reset timer saat tracking selesai/GPS fix (sinkronisasi state internal)
      setGpsWaitSec(0)
      return
    }
    const i = window.setInterval(() => setGpsWaitSec((s) => s + 1), 1000)
    return () => window.clearInterval(i)
  }, [tracking, locMode])

  // Reset scroll saat pindah halaman
  useEffect(() => {
    window.scrollTo({ top: 0 })
  }, [view])

  const vehicle = state?.vehicle ?? null

  // ---------- Tracking — hanya GPS asli, tanpa simulasi ----------
  const stopTrackingSensors = useCallback(() => {
    if (watchRef.current !== null && typeof navigator !== 'undefined' && navigator.geolocation) {
      navigator.geolocation.clearWatch(watchRef.current)
      watchRef.current = null
    }
  }, [])

  // ---------- Wake lock: layar tetap menyala selama merekam ----------
  // Layar mati = browser membekukan halaman = GPS berhenti. Wake lock mencegah
  // hal itu di Chrome/Android. Statusnya ditampilkan jujur di kartu rekam.
  const acquireWakeLock = useCallback(async () => {
    const lock = await requestScreenLock()
    if (lock) {
      wakeLockRef.current = lock
      setWakeActive(true)
      // Sistem bisa melepas lock sewaktu-waktu (baterai hemat, tab tersembunyi)
      lock.addEventListener('release', () => setWakeActive(false))
    }
  }, [])

  const releaseWakeLock = useCallback(() => {
    releaseScreenLock(wakeLockRef.current)
    wakeLockRef.current = null
    setWakeActive(false)
  }, [])

  const abortTrackingUi = useCallback(() => {
    setTracking(null)
    setLivePath([])
    setCurrentPos(null)
    setHeading(0)
    setLocMode('waiting')
    // Perjalanan berakhir (tersimpan / dibuang) — hapus pulihan dari layar mati
    clearActiveTrip()
    lastPersistRef.current = 0
  }, [])

  /**
   * Jeda rekam dengan menyelamatkan progres (izin lokasi dicabut di tengah
   * perjalanan). Berbeda dengan membuang: km & rute yang sudah terekam TIDAK
   * hilang — muncul kartu "Lanjutkan" setelah pengguna memberi izin lagi.
   */
  const pauseToSavedTrip = useCallback(
    (message: string) => {
      const t = trackingRef.current
      stopTrackingSensors()
      releaseWakeLock()
      if (t) {
        const data = {
          startedAt: t.startedAt,
          distance: t.distance,
          movingMs: t.movingMs,
          path: pathRef.current,
        }
        saveActiveTrip(data)
        setSavedTrip({ ...data, savedAt: Date.now() })
      }
      setTracking(null)
      setLivePath([])
      setCurrentPos(null)
      setHeading(0)
      setLocMode('waiting')
      lastPersistRef.current = 0
      toast.error(message, { duration: 8000 })
    },
    [stopTrackingSensors, releaseWakeLock]
  )

  // Batas kualitas fix GPS:
  // - ≤ 100 m  : presisi penuh (chip GPS) → dihitung
  // - ≤ 300 m  : kasar (lokasi jaringan) → TETAP dihitung dengan langkah minimum
  //              adaptif — jarak tetap terekam alih-alih 0 km saat GPS sulit
  // - > 300 m  : hanya untuk peta, tidak dihitung
  const ACC_ACCURATE = 100
  const ACC_COARSE_MAX = 300
  // Tanpa fix lebih lama dari ini (layar mati lama / GPS hilang) → jangkar
  // pindah tanpa menghitung km jeda: tidak bisa dipercaya, rute tetap menyambung.
  const GAP_REANCHOR_SEC = 600
  // Lompatan mustahil (> 150 km/j) dianggap teleport — dibuang
  const MAX_STEP_KMH = 150

  /**
   * Jalankan watch GPS dengan filter jarak yang akurat:
   * - langkah dihitung dari JANGKAR terakhir → jitter saat motor diam tidak
   *   menumpuk km palsu, dan gerakan kecil yang menumpuk tetap terhitung
   * - fix kasar tetap dihitung dengan langkah minimum adaptif (akar masalah
   *   "km ga ada": dulu semua fix > 100 m dibuang → km selalu 0)
   * - jeda sinyal TIDAK merusak sesi — saat GPS kembali, pencatatan lanjut
   */
  const beginWatch = useCallback(
    (highAccuracy: boolean) => {
      stopTrackingSensors()
      if (typeof navigator === 'undefined' || !navigator.geolocation) return
      watchRef.current = navigator.geolocation.watchPosition(
        (pos) => {
          const cur = { lat: pos.coords.latitude, lng: pos.coords.longitude }
          if (!Number.isFinite(cur.lat) || !Number.isFinite(cur.lng)) return
          const acc =
            typeof pos.coords.accuracy === 'number' && pos.coords.accuracy > 0
              ? pos.coords.accuracy
              : 50
          // Timestamp GPS asli (bukan Date.now) — dasar durasi & anti-dobel
          const ts =
            typeof pos.timestamp === 'number' && pos.timestamp > 0 ? pos.timestamp : Date.now()
          setCurrentPos([cur.lat, cur.lng])

          // Belum ada jangkar → fix pertama menjadi titik awal rute
          if (lastPosRef.current === null) {
            setLocMode(acc <= ACC_ACCURATE ? 'gps' : 'coarse')
            setGpsWaitSec(0)
            lastPosRef.current = cur
            lastTsRef.current = ts
            pathRef.current = [[cur.lat, cur.lng]]
            setLivePath(pathRef.current)
            setTracking((prev) => (prev ? { ...prev, geoFixes: prev.geoFixes + 1 } : prev))
            return
          }

          const anchor = lastPosRef.current
          const dt = Math.max(0, (ts - lastTsRef.current) / 1000)
          const d = haversineKm(anchor, cur)

          // Fix lebih kasar dari batas → posisi peta saja
          if (acc > ACC_COARSE_MAX) return

          // Jeda sinyal sangat panjang: jangkar pindah, km jeda tidak dihitung,
          // titik tetap masuk rute agar gambaran rute menyambung.
          if (dt > GAP_REANCHOR_SEC) {
            lastPosRef.current = cur
            lastTsRef.current = ts
            pathRef.current = [...pathRef.current, [cur.lat, cur.lng] as [number, number]]
            setLivePath(pathRef.current)
            setTracking((prev) => (prev ? { ...prev, geoFixes: prev.geoFixes + 1 } : prev))
            persistTrip()
            return
          }

          // Lompatan mustahil → teleport, abaikan
          if (dt > 0 && (d / dt) * 3600 > MAX_STEP_KMH) return

          // Langkah minimum adaptif: makin kasar akurasi, makin besar gerakan
          // yang dianggap nyata (mencegah km menanjak saat motor berhenti)
          const minStep = Math.max(0.005, (acc * 0.75) / 1000)
          if (d >= minStep) {
            lastPosRef.current = cur
            lastTsRef.current = ts
            headingRef.current = bearingDeg(anchor, cur)
            setHeading(headingRef.current)
            if (pathRef.current.length < 2500) {
              pathRef.current = [...pathRef.current, [cur.lat, cur.lng] as [number, number]]
              setLivePath(pathRef.current)
            }
            // Waktu bergerak: jeda dihitung maksimal 2 menit per langkah agar
            // layar mati panjang tidak menaikkan/menurunkan rata-rata palsu.
            const movingMs = Math.min(dt, 120) * 1000
            setTracking((prev) =>
              prev
                ? {
                    ...prev,
                    distance: prev.distance + d,
                    geoFixes: prev.geoFixes + 1,
                    movingMs: prev.movingMs + movingMs,
                  }
                : prev
            )
            // Simpan progres agar tidak hilang bila halaman dimatikan
            persistTrip()
          }
        },
        (err) => {
          // Izin dicabut di tengah rekam → JEDA dengan menyelamatkan progres,
          // bukan membuang. Tampilkan panduan memberi izin ulang.
          if (err.code === err.PERMISSION_DENIED) {
            pauseToSavedTrip(
              'Akses lokasi ditolak, rekaman dijeda. Izinkan lokasi untuk MotoMate lalu lanjutkan'
            )
            setGpsHelp({ open: true, reason: 'denied' })
            return
          }
          // GPS presisi tinggi sulit (indoor / sinyal lemah) → sekali saja
          // coba ulang lewat lokasi jaringan (menara seluler / Wi-Fi). Sesi
          // TIDAK mati — fix jaringan tetap dihitung dengan filter adaptif.
          if (!watchLowAccRef.current) {
            watchLowAccRef.current = true
            toast('Sinyal GPS kurang jelas, mencari lewat jaringan…')
            beginWatchRef.current(false)
          }
          // Setelah itu biarkan watch berjalan — UI "Mencari GPS…" dan tombol
          // panduan sudah memberi tahu pengguna.
        },
        {
          enableHighAccuracy: highAccuracy,
          maximumAge: highAccuracy ? 0 : 5000,
          // Dulu 8 detik → terlalu cepat menyatakan gagal pada cold-start GPS
          // (bisa 30 detik lebih) sehingga jatuh ke lokasi jaringan yang kasar.
          timeout: highAccuracy ? 15000 : 25000,
        }
      )
    },
    [stopTrackingSensors, pauseToSavedTrip, persistTrip]
  )

  useEffect(() => {
    beginWatchRef.current = beginWatch
  }, [beginWatch])

  /** Lanjutkan perjalanan tersimpan: kembalikan jarak, rute, lalu rekam lagi */
  const resumeSavedTrip = useCallback(() => {
    if (!savedTrip) return
    lastPosRef.current = null
    lastTsRef.current = 0
    headingRef.current = 0
    watchLowAccRef.current = false
    setGpsWaitSec(0)
    setLocMode('waiting')
    const pts = savedTrip.path
    pathRef.current = [...pts]
    const last = pts[pts.length - 1]
    // Jangkar = titik terakhir rute agar langkah berikutnya lanjut dari sana
    lastPosRef.current = last ? { lat: last[0], lng: last[1] } : null
    lastTsRef.current = last ? savedTrip.savedAt : 0
    setLivePath(pathRef.current)
    setCurrentPos(last ? [last[0], last[1]] : null)
    setTracking({
      startedAt: savedTrip.startedAt,
      distance: savedTrip.distance,
      geoFixes: Math.max(1, pts.length),
      movingMs: savedTrip.movingMs,
    })
    setSavedTrip(null)
    if (locStatusRaw === 'denied' || locStatusRaw === 'unavailable') locRefresh()
    beginWatch(true)
    toast.success('Perjalanan dilanjutkan, GPS dicari kembali')
  }, [savedTrip, locStatusRaw, locRefresh, beginWatch])

  /** Buang perjalanan tersimpan yang tidak dilanjutkan */
  const discardSavedTrip = useCallback(() => {
    clearActiveTrip()
    setSavedTrip(null)
    toast('Perjalanan yang belum tersimpan dibuang')
  }, [])

  /**
   * Mulai rekam — SATU TEKAN langsung menjalankan sesi, tanpa diblokir
   * status GPS lama. Jika izin belum diberikan, prompt browser muncul sendiri;
   * bila gagal, kartu rekam live menampilkan status "Mencari GPS…" + panduan.
   * Sudah ada perjalanan tersimpan (layar mati sebelumnya)? Lanjutkan itu —
   * tidak pernah ada dua sesi berjalan sekaligus.
   */
  const startTracking = useCallback(() => {
    // Sudah ada sesi berjalan → abaikan tekan ganda (single-flight)
    if (trackingRef.current) return
    // Ada perjalanan belum selesai → tekan "Mulai" berarti lanjutkan itu
    if (savedTrip) {
      resumeSavedTrip()
      return
    }
    // ---------- Native Android: GPS via Foreground Service ----------
    if (nativeModeRef.current) {
      const veh = vehicle
      if (!veh) return
      setNativeStarting(true)
      void (async () => {
        const r = await nativeStart({
          vehicleId: veh.id,
          userId: user?.id,
          source: autoTrack ? 'auto' : 'manual',
        })
        setNativeStarting(false)
        if (!r) {
          toast.error('Layanan GPS tidak tersedia di aplikasi ini')
          return
        }
        if (r.started) {
          lastPosRef.current = null
          lastTsRef.current = 0
          pathRef.current = []
          setLivePath([])
          setCurrentPos(null)
          setGpsWaitSec(0)
          setLocMode('waiting')
          setTracking({ startedAt: r.startedAt ?? Date.now(), distance: 0, geoFixes: 0, movingMs: 0 })
          toast.success('Perekaman dimulai, GPS native aktif')
          return
        }
        if (r.reason === 'already_active' && r.startedAt) {
          // Service ternyata sudah merekam — pulihkan UI, jangan gandakan sesi
          setTracking({
            startedAt: r.startedAt,
            distance: r.distanceKm ?? 0,
            geoFixes: 1,
            movingMs: 0,
          })
          setLocMode('gps')
          toast('Perekaman masih berjalan, status dipulihkan')
          return
        }
        if (r.reason === 'gps_off') {
          setGpsHelp({ open: true, reason: 'unavailable' })
          toast.error('Aktifkan GPS (Layanan Lokasi) di pengaturan perangkat dulu')
          return
        }
        // permission — coba minta izin lewat dialog Android, lalu mulai lagi
        const perm = await nativeRequestPermissions()
        if (perm && perm.location === 'granted') {
          const retry = await nativeStart({
            vehicleId: veh.id,
            userId: user?.id,
            source: autoTrack ? 'auto' : 'manual',
          })
          if (retry?.started) {
            pathRef.current = []
            setLivePath([])
            setCurrentPos(null)
            setLocMode('waiting')
            setTracking({ startedAt: retry.startedAt ?? Date.now(), distance: 0, geoFixes: 0, movingMs: 0 })
            toast.success('Perekaman dimulai, GPS native aktif')
            return
          }
        }
        setGpsHelp({ open: true, reason: 'denied' })
        toast.error('Izin lokasi belum diberikan untuk MotoMate')
      })()
      return
    }
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setGpsHelp({ open: true, reason: 'unsupported' })
      return
    }
    // Izin bisa berubah di tengah jalan (sebelumnya ditolak, lalu diaktifkan).
    // Segarkan deteksi diam-diam — JANGAN macet karena status lama.
    if (locStatusRaw === 'denied' || locStatusRaw === 'unavailable') {
      locRefresh()
    }
    lastPosRef.current = null
    lastTsRef.current = 0
    pathRef.current = []
    headingRef.current = 0
    watchLowAccRef.current = false
    setGpsWaitSec(0)
    setLocMode('waiting')
    if (locPos) {
      pathRef.current = [[locPos.lat, locPos.lng]]
      setLivePath(pathRef.current)
      setCurrentPos([locPos.lat, locPos.lng])
    } else {
      setLivePath([])
      setCurrentPos(null)
    }
    setTracking({ startedAt: Date.now(), distance: 0, geoFixes: 0, movingMs: 0 })
    beginWatch(true)

    toast.success('Mencari sinyal GPS, perekaman dimulai')
  }, [savedTrip, resumeSavedTrip, locPos, locStatusRaw, locRefresh, beginWatch, vehicle, user, autoTrack])

  /**
   * Selesaikan rekam — SATU TEKAN langsung beres:
   * 1. guard single-flight (tekan berkali-kali tetap satu kali kirim)
   * 2. GPS & wake lock berhenti segera
   * 3. UI rekam ditutup seketika (tidak menunggu internet)
   * 4. trip MASUK ANTREAN LOKAL dulu → data mustahil hilang
   * 5. kirim ke server di latar belakang (idempoten, anti-duplikat)
   * Toast selalu jujur: "tersimpan" hanya bila server menerima.
   */
  const finishTracking = useCallback(() => {
    if (finishingRef.current) return
    const t = trackingRef.current
    const veh = vehicle
    if (!t || !veh) return
    finishingRef.current = true
    setFinishing(true)

    // ---------- Native Android: finalisasi di service ----------
    if (nativeModeRef.current) {
      // UI ditutup segera setelah service konfirmasi lewat event
      // onTripFinished (jarak/durasi/sinkron dihitung & disimpan native).
      // Tanpa internet: trip aman di SQLite, dikirim saat koneksi kembali.
      void (async () => {
        const r = await nativeFinish()
        if (r?.alreadyStopped) {
          // Service sudah berhenti sebelumnya (mis. lewat notifikasi)
          abortTrackingUi()
          setFinishing(false)
          finishingRef.current = false
          toast('Perekaman sudah dihentikan sebelumnya')
        }
        // Bila event tidak sampai (kasus sangat jarang), buka UI tetap
        // setelah 10 detik — data aman di perangkat, status konsisten.
        window.setTimeout(() => {
          setFinishing((f) => {
            if (f) {
              setFinishing(false)
              finishingRef.current = false
            }
            return f
          })
        }, 10_000)
      })()
      return
    }

    // 1) Hentikan GPS & penjaga layar segera
    stopTrackingSensors()
    releaseWakeLock()

    const endedTs = Date.now()
    const duration = Math.max(1, Math.round((endedTs - t.startedAt) / 1000))
    const distance = Math.round(t.distance * 100) / 100
    const movingSec = Math.max(1, Math.round(t.movingMs / 1000))
    const pathJson = pathRef.current.length >= 2 ? JSON.stringify(pathRef.current) : null
    const startedIso = new Date(t.startedAt).toISOString()
    const endedIso = new Date(endedTs).toISOString()
    const hasFix = t.geoFixes > 0 && distance >= 0.01

    // 2) Tutup UI rekam seketika — respons instan, tanpa loading tanpa akhir
    abortTrackingUi()
    setFinishing(false)

    // Tanpa satu pun titik GPS = tidak ada data nyata → jangan simpan kosongan
    if (!hasFix) {
      toast.error('Belum ada data GPS, perjalanan tidak disimpan. Nyalakan GPS lalu coba lagi.')
      // Guard dilepas via efek ketika state tracking benar-benar null
      return
    }

    // 3) Masuk antrean perangkat lebih dulu — internet putus pun data aman.
    //    antiDuplikat: satu sesi (startedAt sama) hanya boleh masuk sekali,
    //    apa pun jumlah tekanan tombol Selesai.
    enqueueTrip(
      {
        userId: user?.id ?? '',
        vehicleId: veh.id,
        distance,
        duration,
        movingSec,
        source: autoTrack ? 'auto' : 'manual',
        path: pathJson,
        startedAt: startedIso,
        endedAt: endedIso,
      },
      t.startedAt
    )
    refreshPendingCount()

    // 4) Kirim ke server di latar belakang — pesan sesuai hasil sebenarnya
    void syncPendingTrips({ silent: true }).then((fully) => {
      if (fully) {
        toast.success(`Perjalanan ${formatKm1(distance)} km tersimpan`)
      } else {
        toast('Perjalanan tersimpan di perangkat, menunggu sinkronisasi')
      }
    })
  }, [
    vehicle,
    user,
    autoTrack,
    stopTrackingSensors,
    releaseWakeLock,
    abortTrackingUi,
    refreshPendingCount,
    syncPendingTrips,
  ])

  // Guard single-flight Selesai hanya dilepas setelah state sesi benar-benar
  // kosong (setelah re-render) — tekanan ganda dalam tick yang sama tetap
  // terblokir dan tidak pernah membuat perjalanan duplikat.
  useEffect(() => {
    if (tracking === null) finishingRef.current = false
  }, [tracking])

  /** Hentikan rekam tanpa menyimpan (dari sheet akhiri perjalanan) */
  const discardTracking = useCallback(() => {
    if (nativeModeRef.current) {
      void (async () => {
        await nativeDiscard()
        abortTrackingUi()
        toast('Perjalanan dibuang, tidak ada data tersimpan')
      })()
      return
    }
    stopTrackingSensors()
    abortTrackingUi()
    toast('Perjalanan dibuang, tidak ada data tersimpan')
  }, [stopTrackingSensors, abortTrackingUi])

  const liveTracking = tracking !== null
  useEffect(() => {
    if (!liveTracking) return
    // eslint-disable-next-line react-hooks/set-state-in-effect -- minta wake lock dari sistem eksternal saat sesi mulai (setWakeActive hanya setelah promise)
    void acquireWakeLock()
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        // Lock otomatis dilepas saat tab disembunyikan → minta lagi
        void acquireWakeLock()
      } else {
        // Halaman akan dibekukan → pastikan progres tersimpan
        persistTrip(true)
      }
    }
    const onHide = () => persistTrip(true)
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('pagehide', onHide)
    return () => {
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('pagehide', onHide)
      releaseWakeLock()
    }
  }, [liveTracking, acquireWakeLock, releaseWakeLock, persistTrip])

  // ---------- Mode native Android: deteksi + pemulihan sesi ----------
  useEffect(() => {
    const native = isNativeApp()
    nativeModeRef.current = native
    // eslint-disable-next-line react-hooks/set-state-in-effect -- deteksi platform native (sistem eksternal WebView)
    setNativeMode(native)
    if (!native) return
    let alive = true
    void (async () => {
      const st = await nativeGetStatus()
      if (!alive || !st) return
      if (st.serviceActive && st.active && st.startedAt) {
        // Service GPS masih berjalan (mungkin dibuka aplikasi lain / layar
        // mati) — pulihkan UI live dari status nyata service.
        setTracking({
          startedAt: st.startedAt,
          distance: st.distanceKm ?? 0,
          geoFixes: st.fixes ?? 0,
          movingMs: (st.movingSec ?? 0) * 1000,
        })
        setLocMode('gps')
        if (typeof st.pendingSync === 'number') {
          pendingSyncRef.current = Math.max(pendingSyncRef.current, st.pendingSync)
          setPendingSync(pendingSyncRef.current)
        }
      } else if (st.orphanSession && (st.distanceKm ?? 0) > 0) {
        // Service dihentikan sistem di tengah sesi — tawarkan lanjut, jangan
        // mulai sesi baru secara diam-diam.
        setNativeOrphan({
          startedAt: st.startedAt ?? Date.now(),
          distanceKm: st.distanceKm ?? 0,
        })
        if (typeof st.pendingSync === 'number') {
          pendingSyncRef.current = Math.max(pendingSyncRef.current, st.pendingSync)
          setPendingSync(pendingSyncRef.current)
        }
      }
    })()
    return () => {
      alive = false
    }
  }, [])

  // Event live dari Foreground Service native (jarak, durasi, fix)
  useEffect(() => {
    if (!nativeMode) return
    let removeUpdate: (() => void) | null = null
    let removeFinished: (() => void) | null = null
    let alive = true
    void (async () => {
      const u1 = await onNativeTripUpdate((u) => {
        setTracking((prev) =>
          prev
            ? {
                ...prev,
                distance: u.distanceKm,
                movingMs: u.movingSec * 1000,
                geoFixes: u.fixes,
              }
            : prev
        )
        setLocMode('gps')
      })
      const u2 = await onNativeTripFinished((f) => {
        // Service selesai: tutup UI rekam + pesan jujur sesuai hasil sinkron
        abortTrackingUi()
        setFinishing(false)
        finishingRef.current = false
        pendingSyncRef.current = f.pendingSync
        setPendingSync(f.pendingSync)
        if (!f.saved) {
          toast.error('Belum ada data GPS, perjalanan tidak disimpan')
        } else if (f.synced) {
          toast.success(`Perjalanan ${formatKm1(f.distanceKm)} km tersimpan`)
          void loadState(vehicleId ?? undefined)
        } else {
          toast('Perjalanan tersimpan di perangkat, menunggu sinkronisasi')
          void loadState(vehicleId ?? undefined)
        }
      })
      if (!alive) {
        u1()
        u2()
        return
      }
      removeUpdate = u1
      removeFinished = u2
    })()
    return () => {
      alive = false
      removeUpdate?.()
      removeFinished?.()
    }
  }, [nativeMode, abortTrackingUi, loadState, vehicleId])

  // Pulihkan perjalanan yang belum selesai (mis. aplikasi dimatikan saat layar mati)
  useEffect(() => {
    if (!user || nativeModeRef.current) return
    const t = readActiveTrip()
    // eslint-disable-next-line react-hooks/set-state-in-effect -- pulihan dari localStorage (sistem eksternal), sesuai pola hidrasi cache
    if (t && t.distance > 0) setSavedTrip(t)
  }, [user])

  useEffect(() => () => stopTrackingSensors(), [stopTrackingSensors])

  // ---------- Handlers ----------
  const switchVehicle = useCallback(
    async (id: string) => {
      setVehicleId(id)
      await loadState(id)
    },
    [loadState]
  )

  const patchComponent = useCallback(
    async (id: string, data: Record<string, unknown>) => {
      await api(`/api/components/${id}`, 'PATCH', data)
      await loadState(vehicleId ?? undefined)
    },
    [loadState, vehicleId]
  )

  const installComponent = useCallback(
    async (c: ComponentDTO, installKm?: number) => {
      try {
        await api(`/api/components/${c.id}`, 'PATCH', { action: 'install', installKm })
        await loadState(vehicleId ?? undefined)
        toast.success(`${c.name} dipasang, sisa pakai mulai dipantau`)
      } catch (e) {
        toast.error(e instanceof Error ? e.message : 'Gagal menambah komponen')
      }
    },
    [loadState, vehicleId]
  )

  const removeComponent = useCallback(
    async (id: string) => {
      try {
        await api(`/api/components/${id}`, 'DELETE')
        setOpenDetailId(null)
        await loadState(vehicleId ?? undefined)
        toast.success('Komponen dilepas dari kendaraan')
      } catch (e) {
        toast.error(e instanceof Error ? e.message : 'Gagal melepas komponen')
      }
    },
    [loadState, vehicleId]
  )

  const recordService = useCallback(
    async (
      componentId: string,
      data: { type: string; odometer: number; date: string; note: string; cost?: number | null; workshop?: string | null }
    ) => {
      await api(`/api/components/${componentId}/service`, 'POST', data)
      await loadState(vehicleId ?? undefined)
      toast.success('Servis berhasil dicatat')
    },
    [loadState, vehicleId]
  )

  const deleteTrip = useCallback(
    (id: string) => {
      const prev = state
      // Hapus optimis — daftar langsung diperbarui tanpa menunggu server.
      // Server juga mengembalikan odometer sesuai jarak trip (sisa pakai ikut pulih).
      setState((s) => (s ? { ...s, trips: s.trips.filter((t) => t.id !== id) } : s))
      void (async () => {
        try {
          await api(`/api/trips/${id}`, 'DELETE')
          if (vehicle) await loadState(vehicle.id)
          toast.success('Perjalanan dihapus, odometer disesuaikan')
        } catch (e) {
          setState(prev) // gagal → kembalikan seperti semula
          toast.error(e instanceof Error ? e.message : 'Gagal menghapus perjalanan')
        }
      })()
    },
    [state, vehicle, loadState]
  )

  const editTrip = useCallback(
    async (id: string, data: { distance: number; date: string }) => {
      await api(`/api/trips/${id}`, 'PATCH', data)
      await loadState(vehicleId ?? undefined)
      toast.success('Perjalanan diperbarui, odometer disesuaikan')
    },
    [loadState, vehicleId]
  )

  const editExpense = useCallback(
    async (
      id: string,
      data: { category: string; amount: number; liters?: number | null; note: string; date: string }
    ) => {
      await api(`/api/expenses/${id}`, 'PATCH', data)
      await loadState(vehicleId ?? undefined)
      toast.success('Pengeluaran diperbarui')
    },
    [loadState, vehicleId]
  )

  const addCvtLog = useCallback(
    async (data: {
      kind: 'cvt' | 'tb'
      item: string
      odometer: number
      date: string
      cost: number | null
      workshop: string | null
      note: string | null
    }) => {
      if (!vehicle) return
      await api('/api/cvt-logs', 'POST', { vehicleId: vehicle.id, ...data })
      await loadState(vehicle.id)
      toast.success('Perawatan tercatat')
    },
    [vehicle, loadState]
  )

  const deleteCvtLog = useCallback(
    (id: string) => {
      const prev = state
      // Hapus optimis — daftar langsung diperbarui
      setState((s) => (s ? { ...s, cvtLogs: s.cvtLogs.filter((l) => l.id !== id) } : s))
      void (async () => {
        try {
          await api(`/api/cvt-logs/${id}`, 'DELETE')
          await loadState(vehicleId ?? undefined)
          toast.success('Catatan perawatan dihapus')
        } catch (e) {
          setState(prev) // gagal → kembalikan seperti semula
          toast.error(e instanceof Error ? e.message : 'Gagal menghapus catatan')
        }
      })()
    },
    [state, vehicleId, loadState]
  )

  const deleteRecord = useCallback(
    async (id: string) => {
      const prev = state
      // Hapus optimis — daftar langsung diperbarui
      setState((s) => (s ? { ...s, records: s.records.filter((r) => r.id !== id) } : s))
      try {
        await api(`/api/records/${id}`, 'DELETE')
        await loadState(vehicleId ?? undefined)
        toast.success('Catatan dihapus, sisa pakai komponen disesuaikan')
      } catch (e) {
        setState(prev)
        toast.error(e instanceof Error ? e.message : 'Gagal menghapus catatan')
      }
    },
    [state, loadState, vehicleId]
  )

  const editRecord = useCallback(
    async (
      id: string,
      data: { type: string; odometer: number; date: string; cost: number | null; workshop: string; note: string }
    ) => {
      await api(`/api/records/${id}`, 'PATCH', data)
      await loadState(vehicleId ?? undefined)
      toast.success('Catatan servis diperbarui')
    },
    [loadState, vehicleId]
  )

  const addManualTrip = useCallback(
    (data: { distance: number; date: string; note?: string }) => {
      if (!vehicle) return
      const d = new Date(`${data.date}T09:00:00`)
      const iso = d.toISOString()
      const prev = state
      // Tambah optimis — perjalanan baru langsung muncul, sinkron server di belakang
      const temp: TripDTO = {
        id: `tmp-${Date.now()}`,
        distance: data.distance,
        duration: 0,
        movingSec: null,
        startOdo: vehicle.odometer,
        endOdo: vehicle.odometer,
        source: 'manual',
        path: null,
        startedAt: iso,
        endedAt: iso,
      }
      setState((s) => (s ? { ...s, trips: [temp, ...s.trips] } : s))
      void (async () => {
        try {
          await api('/api/trips', 'POST', {
            vehicleId: vehicle.id,
            distance: data.distance,
            duration: 0,
            source: 'manual',
            startedAt: iso,
            endedAt: iso,
          })
          await loadState(vehicle.id) // ganti entri sementara dengan data asli
          toast.success('Perjalanan dicatat')
        } catch (e) {
          setState(prev) // gagal → hapus entri sementara
          toast.error(e instanceof Error ? e.message : 'Gagal menyimpan perjalanan')
        }
      })()
    },
    [state, vehicle, loadState]
  )

  const addExpense = useCallback(
    (data: { category: string; amount: number; date: string; note?: string; liters?: number | null }) => {
      if (!vehicle) return
      const d = new Date(`${data.date}T09:00:00`)
      const iso = d.toISOString()
      const prev = state
      // Tambah optimis — pengeluaran langsung muncul di daftar
      const temp: ExpenseDTO = {
        id: `tmp-${Date.now()}`,
        category: data.category,
        amount: data.amount,
        note: data.note ?? null,
        liters: data.liters ?? null,
        date: iso,
      }
      setState((s) => (s ? { ...s, expenses: [temp, ...s.expenses] } : s))
      void (async () => {
        try {
          await api('/api/expenses', 'POST', {
            vehicleId: vehicle.id,
            category: data.category,
            amount: data.amount,
            date: iso,
            note: data.note ?? null,
            liters: data.liters ?? null,
          })
          await loadState(vehicle.id) // sinkron data asli dari server
          toast.success('Pengeluaran dicatat')
        } catch (e) {
          setState(prev) // gagal → hapus entri sementara
          toast.error(e instanceof Error ? e.message : 'Gagal menyimpan pengeluaran')
        }
      })()
    },
    [state, vehicle, loadState]
  )

  const deleteExpense = useCallback(
    (id: string) => {
      const prev = state
      // Hapus optimis — UI langsung merespons
      setState((s) => (s ? { ...s, expenses: s.expenses.filter((e) => e.id !== id) } : s))
      void (async () => {
        try {
          await api(`/api/expenses/${id}`, 'DELETE')
          toast.success('Pengeluaran dihapus')
        } catch (e) {
          setState(prev) // gagal → kembalikan
          toast.error(e instanceof Error ? e.message : 'Gagal menghapus pengeluaran')
        }
      })()
    },
    [state]
  )

  const addVehicle = useCallback(
    async (data: { name: string; type: string; plate?: string; odometer: number }) => {
      const res = await api<{ id: string }>('/api/vehicles', 'POST', data)
      await loadState(res.id)
      toast.success('Kendaraan ditambahkan')
    },
    [loadState]
  )

  const editVehicleSubmit = useCallback(
    async (id: string, data: { name?: string; plate?: string; odometer?: number }) => {
      await api(`/api/vehicles/${id}`, 'PATCH', data)
      await loadState(id)
      toast.success('Kendaraan diperbarui')
    },
    [loadState]
  )

  const deleteVehicle = useCallback(
    async (v: VehicleDTO) => {
      try {
        await api(`/api/vehicles/${v.id}`, 'DELETE')
        setEditVehicle(null)
        setSwitcherOpen(false)
        await loadState()
        toast.success('Kendaraan dihapus')
      } catch (e) {
        toast.error(e instanceof Error ? e.message : 'Gagal menghapus kendaraan')
      }
    },
    [loadState]
  )

  const resetData = useCallback(async () => {
    try {
      await api('/api/reset', 'POST')
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Gagal mengatur ulang data')
      return
    }
    try {
      localStorage.removeItem(STATE_CACHE_KEY)
    } catch {
      /* abaikan */
    }
    setSettingsOpen(false)
    setOpenDetailId(null)
    setView('home')
    await loadState()
    toast.success('Semua data berhasil dihapus, mulai dari awal')
  }, [loadState])

  const markSelectedGanti = useCallback(async () => {
    if (!vehicle) return
    const ids = Array.from(selectedIds)
    try {
      for (const id of ids) {
        await api(`/api/components/${id}/service`, 'POST', {
          type: 'ganti',
          odometer: vehicle.odometer,
          date: new Date().toISOString(),
        })
      }
      toast.success(`${ids.length} komponen ditandai sudah diganti`)
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Gagal menyimpan')
    }
    setSelectedIds(new Set())
    setSelectMode(false)
    await loadState(vehicle.id)
  }, [selectedIds, vehicle, loadState])

  // Lepas komponen terpilih dari kendaraan — pindah ke katalog, bisa dipasang lagi
  const uninstallSelected = useCallback(async () => {
    if (!vehicle) return
    const ids = Array.from(selectedIds)
    try {
      await Promise.all(ids.map((id) => api(`/api/components/${id}`, 'DELETE')))
      toast.success(`${ids.length} komponen dilepas, pindah ke katalog`)
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Gagal melepas komponen')
    }
    setSelectedIds(new Set())
    setSelectMode(false)
    await loadState(vehicle.id)
  }, [selectedIds, vehicle, loadState])

  const toggleSelectComponent = useCallback((c: ComponentDTO) => {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (next.has(c.id)) next.delete(c.id)
      else next.add(c.id)
      return next
    })
  }, [])

  const toggleAutoTrack = useCallback(() => {
    setAutoTrack((prev) => {
      localStorage.setItem('rc-auto', prev ? '0' : '1')
      toast.success(prev ? 'Lacak otomatis dimatikan' : 'Lacak otomatis diaktifkan')
      return !prev
    })
  }, [])

  const toggleReminder = useCallback(() => {
    setReminder((prev) => {
      localStorage.setItem('rc-reminder', prev ? '0' : '1')
      if (!prev) toast.success('Pengingat otomatis diaktifkan')
      return !prev
    })
  }, [])

  const detailComponent = state?.components?.find((c) => c.id === openDetailId) ?? null

  // ---------- Quick actions ----------
  const onQuickAction = useCallback(
    (a: QuickAction) => {
      if (a === 'trip') setTripOpen(true)
      else if (a === 'service') setServiceOpen({ open: true, componentId: null })
      else if (a === 'expense') setExpenseOpen(true)
      else if (a === 'history') setView('history')
      else if (a === 'odometer') setOdoOpen(true)
    },
    []
  )

  const dueComponents = useMemo(
    () =>
      (state?.components ?? []).filter(
        (c) => c.installed && c.health && c.health.status !== 'sehat'
      ),
    [state?.components]
  )

  // ---------- Render: auth gate, loading & error ----------
  if (!authReady) {
    return (
      <div className="flex min-h-dvh justify-center bg-background">
        <div className="flex h-dvh w-full max-w-[520px] flex-col items-center justify-center gap-3">
          <span className="h-10 w-10 animate-spin rounded-full border-4 border-primary border-t-transparent" />
        </div>
      </div>
    )
  }

  if (!user) {
    return <AuthView onAuthed={(u) => setUser(u)} />
  }

  if (loadError && !state) {
    return (
      <div className="flex min-h-dvh justify-center bg-background">
        <div className="flex h-dvh w-full max-w-[520px] flex-col items-center justify-center px-6 text-center">
          <span className="flex h-14 w-14 items-center justify-center rounded-full bg-danger/10 text-2xl">⚠️</span>
          <p className="mt-4 text-base font-extrabold text-foreground">Gagal memuat data</p>
          <p className="mt-1 text-sm text-muted-foreground">Periksa koneksi internet kamu lalu coba lagi.</p>
          <Btn
            variant="dark"
            className="mt-5"
            onClick={() => {
              setLoadError(null)
              loadState().catch(() => {})
            }}
          >
            Coba Lagi
          </Btn>
        </div>
      </div>
    )
  }

  if (!state || !vehicle) {
    // Akun baru tanpa kendaraan — tampilkan sambutan + form kendaraan pertama
    if (state && state.vehicles.length === 0) {
      return <WelcomeView onCreated={(id) => loadState(id)} />
    }
    return (
      <div className="flex min-h-dvh justify-center bg-background">
        <div className="flex h-dvh w-full max-w-[520px] flex-col items-center justify-center gap-3">
          <span className="h-10 w-10 animate-spin rounded-full border-4 border-primary border-t-transparent" />
          <p className="text-sm font-bold text-muted-foreground">Memuat MotoMate…</p>
        </div>
      </div>
    )
  }

  const dateLine = new Intl.DateTimeFormat('id-ID', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  }).format(new Date())

  // Sub-halaman dengan header sendiri (tombol kembali + judul) —
  // header beranda (sapaan/tanggal) disembunyikan agar tidak menyisakan ruang kosong.
  const subPage = view === 'bengkel' || view === 'cvt' || view === 'history'

  return (
    <div className="flex min-h-dvh justify-center bg-background">
      <div className="relative flex w-full max-w-[520px] flex-col">
        {/* ---------- Header ---------- */}
        {!subPage && (
        <header className="glass sticky top-0 z-30 border-b border-border/40 px-5 pb-3 pt-5">
          <div className="flex items-center justify-between gap-3">
            <button
              type="button"
              onClick={() => setSwitcherOpen(true)}
              className="press flex min-w-0 items-center gap-2 rounded-full py-1 pl-1 pr-3 text-left"
              aria-label="Ganti kendaraan"
            >
              <span className="hero-gradient flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-white shadow-[0_6px_16px_-6px_rgba(11,44,177,0.5)]">
                <Bike size={20} />
              </span>
              <span className="min-w-0">
                <span className="block truncate text-[14px] font-extrabold leading-tight text-foreground">
                  {greeting()}, {firstName(user.name)}
                </span>
                <span className="flex items-center gap-1 text-[11px] font-semibold text-muted-foreground">
                  <span className="truncate">{vehicle.name}</span>
                  <ChevronDown size={12} className="shrink-0" />
                </span>
              </span>
            </button>
            <div className="flex items-center gap-2">
              <IconBtn label="Cari" tone="card" className="h-10 w-10" onClick={() => setSearchOpen(true)}>
                <Search size={18} />
              </IconBtn>
              <IconBtn label="Notifikasi" tone="card" className="h-10 w-10" onClick={() => setNotifOpen(true)}>
                {dueComponents.length > 0 ? <BellRing size={18} /> : <Bell size={18} />}
              </IconBtn>
              <IconBtn label="Profil & pengaturan" tone="dark" className="h-10 w-10" onClick={() => setSettingsOpen(true)}>
                <span className="text-[13px] font-extrabold">{initials(user.name)}</span>
              </IconBtn>
            </div>
          </div>
          <div className="mt-2 flex min-w-0 items-center gap-2 px-1">
            <span className="shrink-0 whitespace-nowrap text-[12px] font-semibold text-muted-foreground">{dateLine}</span>
            <Pill tone={dueComponents.length > 0 ? 'red' : 'lime'} className="min-w-0 max-w-full truncate">
              {dueComponents.length > 0 ? `${dueComponents.length} komponen perlu perhatian` : 'Semua komponen sehat'}
            </Pill>
          </div>
        </header>
        )}

        {/* ---------- Konten ---------- */}
        <main className={cn('flex-1 pb-36', view === 'bengkel' ? 'px-0' : 'px-5')}>
          {/* Transisi halaman cepat — masuk dengan fade + geser tipis (tetap terasa instan) */}
          <motion.div
            key={view}
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.18, ease: 'easeOut' }}
          >
              {view === 'home' && (
                <HomeView
                  vehicle={vehicle}
                  components={state.components}
                  trips={state.trips}
                  records={state.records}
                  expenses={state.expenses}
                  onQuickAction={onQuickAction}
                  onOpenBengkel={() => setView('bengkel')}
                  onOpenDetail={setOpenDetailId}
                  onOpenVehicle={() => setView('vehicle')}
                />
              )}

              {view === 'ride' && (
                <RideView
                  vehicle={vehicle}
                  trips={state.trips}
                  tracking={tracking}
                  autoTrack={autoTrack}
                  onToggleAutoTrack={toggleAutoTrack}
                  onStartTracking={() => startTracking()}
                  onFinishTracking={finishTracking}
                  onDiscardTracking={discardTracking}
                  finishing={finishing || nativeStarting}
                  pendingSync={pendingSync}
                  wakeActive={wakeActive}
                  nativeMode={nativeMode}
                  nativeOrphan={nativeOrphan}
                  onResumeNativeOrphan={() => {
                    void (async () => {
                      const r = await nativeResume()
                      if (r?.resumed) {
                        setNativeOrphan(null)
                        toast.success('Perekaman dilanjutkan')
                      } else if (r?.reason === 'permission') {
                        setGpsHelp({ open: true, reason: 'denied' })
                      } else {
                        setNativeOrphan(null)
                        toast.error('Sesi tidak dapat dilanjutkan')
                      }
                    })()
                  }}
                  onDiscardNativeOrphan={() => {
                    void (async () => {
                      await nativeDiscard()
                      setNativeOrphan(null)
                      toast('Perjalanan tersisa dibuang')
                    })()
                  }}
                  onDeleteTrip={deleteTrip}
                  onEditTrip={editTrip}
                  resume={savedTrip}
                  onResumeSaved={resumeSavedTrip}
                  onDiscardSaved={discardSavedTrip}
                  path={livePath}
                  currentPos={currentPos}
                  heading={heading}
                  locMode={locMode}
                  locStatus={loc.status}
                  locWaitSec={gpsWaitSec}
                  onOpenGpsHelp={() =>
                    setGpsHelp({
                      open: true,
                      reason: loc.status === 'denied' ? 'denied' : 'unavailable',
                    })
                  }
                  onAddManual={() => setTripOpen(true)}
                  onAddExpense={() => setExpenseOpen(true)}
                  onOpenHistory={() => setView('history')}
                />
              )}

              {view === 'maint' && (
                <MaintenanceView
                  vehicle={vehicle}
                  components={state.components}
                  records={state.records}
                  onOpenDetail={setOpenDetailId}
                  onOpenService={(c) => setServiceOpen({ open: true, componentId: c.id })}
                  onInstall={(c) => setInstallOpen({ open: true, componentId: c.id })}
                  onOpenBengkel={() => setView('bengkel')}
                  onOpenCvtGuide={() => setView('cvt')}
                  selectMode={selectMode}
                  selectedIds={selectedIds}
                  onToggleSelect={toggleSelectComponent}
                  onToggleSelectMode={() => {
                    if (selectMode) setSelectedIds(new Set())
                    setSelectMode(!selectMode)
                  }}
                  onMarkSelected={markSelectedGanti}
                  onUninstallSelected={() => setConfirmLepas(true)}
                />
              )}

              {view === 'vehicle' && (
                <VehicleView
                  vehicle={vehicle}
                  vehicles={state.vehicles}
                  components={state.components}
                  records={state.records}
                  trips={state.trips}
                  onEditOdometer={() => setOdoOpen(true)}
                  onEditVehicle={() => setEditVehicle(vehicle)}
                  onAddVehicle={() => setAddVehicleOpen(true)}
                  onSwitchVehicle={switchVehicle}
                  onOpenDetail={setOpenDetailId}
                  onOpenHistory={() => setView('history')}
                />
              )}

              {view === 'history' && (
                <HistoryView
                  vehicle={vehicle}
                  components={state.components}
                  records={state.records}
                  trips={state.trips}
                  expenses={state.expenses}
                  onBack={() => setView('home')}
                  onOpenDetail={setOpenDetailId}
                  onDeleteExpense={deleteExpense}
                  onDeleteTrip={deleteTrip}
                  onDeleteRecord={deleteRecord}
                  onEditTrip={editTrip}
                  onEditExpense={editExpense}
                  onEditRecord={editRecord}
                />
              )}

              {view === 'bengkel' && <BengkelView onBack={() => setView('home')} />}

              {view === 'cvt' && (
                <CvtGuideView
                  components={state.components}
                  logs={state.cvtLogs}
                  odometer={vehicle.odometer}
                  onBack={() => setView('maint')}
                  onOpenBengkel={() => setView('bengkel')}
                  onOpenDetail={setOpenDetailId}
                  onAddLog={addCvtLog}
                  onDeleteLog={deleteCvtLog}
                />
              )}
          </motion.div>
        </main>

        {/* Aksi seleksi komponen */}
        {view === 'maint' && selectMode && selectedIds.size > 0 && (
          <div className="fixed inset-x-0 bottom-28 z-40 flex justify-center px-5">
            <div className="flex w-full max-w-[430px] items-center gap-2">
              <IconBtn
                label="Batal memilih"
                tone="card"
                onClick={() => {
                  setSelectedIds(new Set())
                  setSelectMode(false)
                }}
              >
                <X size={20} />
              </IconBtn>
              <IconBtn
                label="Lepas komponen terpilih"
                tone="card"
                onClick={() => setConfirmLepas(true)}
              >
                <Unlink size={19} />
              </IconBtn>
              <Btn variant="dark" className="flex-1" onClick={markSelectedGanti}>
                <Wrench size={16} /> Tandai Diganti ({selectedIds.size})
              </Btn>
            </div>
          </div>
        )}

        {/* Navigasi utama 5 tab — 'settings' membuka panel Profil (slide-over),
            tab lain mengganti view seperti biasa */}
        <BottomNav
          view={view}
          active={settingsOpen ? 'settings' : view}
          onChange={(v) => {
            if (v === 'settings') setSettingsOpen((o) => !o)
            else {
              // Tutup panel Profil bila terbuka agar tab lain langsung terlihat
              setSettingsOpen(false)
              setView(v)
            }
          }}
        />

        <ServiceWorkerRegister />
        <InstallPrompt />

        {/* Overlay detail komponen */}
        <AnimatePresence>
          {detailComponent && (
            <ComponentDetail
              key={detailComponent.id}
              component={detailComponent}
              records={state.records}
              vehicle={vehicle}
              onBack={() => setOpenDetailId(null)}
              onPatch={(data) => patchComponent(detailComponent.id, data)}
              onOpenService={() => setServiceOpen({ open: true, componentId: detailComponent.id })}
              onRemove={() => removeComponent(detailComponent.id)}
            />
          )}
        </AnimatePresence>

        {/* Overlay pencarian */}
        <AnimatePresence>
          {searchOpen && (
            <SearchOverlay
              state={state}
              bengkel={BENGKEL_LIST}
              onClose={() => setSearchOpen(false)}
              onOpenDetail={(id) => {
                setSearchOpen(false)
                setOpenDetailId(id)
              }}
              onGoTo={(v) => {
                setSearchOpen(false)
                const map: Record<string, View> = {
                  perjalanan: 'ride',
                  bengkel: 'bengkel',
                  riwayat: 'history',
                  kendaraan: 'vehicle',
                }
                setView(map[v] ?? 'home')
              }}
              onSwitchVehicle={(id) => {
                setSearchOpen(false)
                void switchVehicle(id)
                setView('vehicle')
              }}
            />
          )}
        </AnimatePresence>

        {/* ---------- Sheets ---------- */}
        <VehicleSwitcherSheet
          open={switcherOpen}
          onClose={() => setSwitcherOpen(false)}
          vehicles={state.vehicles}
          currentId={vehicle.id}
          onSwitch={(id) => {
            setSwitcherOpen(false)
            void switchVehicle(id)
          }}
          onAdd={() => {
            setSwitcherOpen(false)
            setAddVehicleOpen(true)
          }}
        />

        <NotificationsSheet
          open={notifOpen}
          onClose={() => setNotifOpen(false)}
          due={dueComponents}
          onOpenDetail={(id) => {
            setNotifOpen(false)
            setOpenDetailId(id)
          }}
        />

        <VehicleFormSheet
          open={addVehicleOpen}
          onClose={() => setAddVehicleOpen(false)}
          onSubmit={addVehicle}
        />

        <VehicleFormSheet
          open={!!editVehicle}
          onClose={() => setEditVehicle(null)}
          vehicle={editVehicle ?? undefined}
          onSubmit={async (data) => {
            if (editVehicle) await editVehicleSubmit(editVehicle.id, data)
          }}
          onDelete={() => {
            if (editVehicle) {
              if (window.confirm(`Hapus ${editVehicle.name}? Riwayat terkait juga akan terhapus.`)) {
                deleteVehicle(editVehicle)
              }
            }
          }}
        />

        <OdometerSheet
          open={odoOpen}
          onClose={() => setOdoOpen(false)}
          vehicle={vehicle}
          onSubmit={(km) => editVehicleSubmit(vehicle.id, { odometer: km })}
        />

        <ServiceSheet
          open={serviceOpen.open}
          componentId={serviceOpen.componentId}
          components={state.components.filter((c) => c.installed)}
          odometer={vehicle.odometer}
          onClose={() => setServiceOpen({ open: false, componentId: null })}
          onSubmit={(id, data) => recordService(id, data)}
        />

        <InstallSheet
          open={installOpen.open}
          component={state.components.find((c) => c.id === installOpen.componentId) ?? null}
          odometer={vehicle.odometer}
          onClose={() => setInstallOpen({ open: false, componentId: null })}
          onSubmit={async (id, km) => {
            const c = state.components.find((x) => x.id === id)
            if (c) await installComponent(c, km)
          }}
        />

        <ManualTripSheet
          open={tripOpen}
          onClose={() => setTripOpen(false)}
          onSubmit={addManualTrip}
        />

        <ExpenseSheet
          open={expenseOpen}
          onClose={() => setExpenseOpen(false)}
          onSubmit={addExpense}
        />

        {/* Popup peringatan: lepas komponen terpilih */}
        <ConfirmSheet
          open={confirmLepas}
          onClose={() => setConfirmLepas(false)}
          onConfirm={uninstallSelected}
          title="Lepas Komponen?"
          desc={`Komponen terpilih (${selectedIds.size}) akan dilepas dari ${vehicle.name} dan pindah ke Katalog. Riwayat servisnya tetap tersimpan dan komponen bisa dipasang lagi kapan saja.`}
          confirmLabel="Ya, Lepas"
          danger
        />

        {/* Popup peringatan: reset semua data */}
        <ConfirmSheet
          open={confirmReset}
          onClose={() => setConfirmReset(false)}
          onConfirm={resetData}
          title="Reset Semua Data?"
          desc="Seluruh kendaraan, komponen, riwayat servis, perjalanan, dan pengeluaran pada akun ini akan dihapus PERMANEN. Akun kembali kosong seperti baru dibuat. Tindakan ini tidak bisa dibatalkan."
          confirmLabel="Hapus Semua Data"
          danger
        />

        {/* Popup panduan GPS — pengganti pesan teks polos saat GPS belum aktif */}
        <GpsHelpSheet
          open={gpsHelp.open}
          reason={gpsHelp.reason}
          onClose={() => setGpsHelp((g) => ({ ...g, open: false }))}
          onRetry={() => {
            setGpsHelp((g) => ({ ...g, open: false }))
            locRefresh()
            startTracking()
          }}
        />

        {/* Settings */}
        <AnimatePresence>
          {settingsOpen && (
            <motion.div
              initial={{ x: '100%' }}
              animate={{ x: 0 }}
              exit={{ x: '100%' }}
              transition={{ type: 'spring', damping: 32, stiffness: 340 }}
              className="fixed inset-0 z-50 overflow-y-auto bg-background"
            >
              <SettingsView
                user={user}
                vehicles={state.vehicles}
                currentVehicleId={vehicle.id}
                records={state.records}
                reminder={reminder}
                onToggleReminder={toggleReminder}
                onAddVehicle={() => {
                  setSettingsOpen(false)
                  setAddVehicleOpen(true)
                }}
                onEditVehicle={(v) => {
                  setSettingsOpen(false)
                  setEditVehicle(v)
                }}
                onDeleteVehicle={deleteVehicle}
                onResetData={() => setConfirmReset(true)}
                onLogout={logout}
                onBack={() => setSettingsOpen(false)}
                onOpenHistory={() => {
                  setSettingsOpen(false)
                  setView('history')
                }}
                onOpenVehicle={() => {
                  setSettingsOpen(false)
                  setView('vehicle')
                }}
                onRenameUser={renameUser}
              />
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </div>
  )
}

// ================= Sheets =================

/** Popup panduan GPS — tampil saat GPS belum aktif / izin lokasi ditolak.
    Menggantikan pesan teks polos: memandu langkah mengaktifkan GPS perangkat
    dan izin lokasi lewat pengaturan situs web (ikon gembok di address bar). */
function GpsHelpSheet({
  open,
  reason,
  onClose,
  onRetry,
}: {
  open: boolean
  reason: 'denied' | 'unavailable' | 'unsupported'
  onClose: () => void
  onRetry: () => void
}) {
  const unsupported = reason === 'unsupported'
  const denied = reason === 'denied'
  const title = unsupported
    ? 'Perangkat Tidak Mendukung GPS'
    : denied
      ? 'Izin Lokasi Belum Diberikan'
      : 'GPS Belum Aktif'
  const desc = unsupported
    ? 'Browser ini tidak menyediakan GPS. Buka MotoMate lewat Chrome/Safari di ponsel dengan layanan lokasi aktif ya.'
    : denied
      ? 'MotoMate belum boleh mengakses lokasimu. Izinkan lewat pengaturan situs web di browser:'
      : 'Nyalakan terlebih dahulu GPS (Layanan Lokasi) di perangkatmu agar perjalanan bisa direkam:'
  const steps = unsupported
    ? []
    : denied
      ? [
          'Ketuk ikon gembok / info (ⓘ) di samping alamat situs pada address bar browser',
          'Buka "Izin" atau "Site settings" → pilih "Lokasi" → ubah menjadi "Izinkan / Allow"',
          'Bila muncul popup permintaan izin dari MotoMate, pilih "Izinkan"',
          'Kembali ke aplikasi lalu tekan "Coba Lagi & Mulai Rekam" di bawah',
        ]
      : [
          'Tarik panel kontrol cepat (quick settings) ponsel, lalu aktifkan "Lokasi / GPS"',
          'Keluar ke area terbuka, sinyal GPS sulit didapat di dalam ruangan atau di bawah atap',
          'Jika tetap gagal, buka pengaturan situs web: ketuk ikon gembok (🔒) di address bar → "Izin" → "Lokasi" → "Izinkan"',
        ]

  return (
    <Sheet open={open} onClose={onClose} title={title} zIndex={60}>
      <div className="flex flex-col gap-4">
        <div className="flex items-start gap-3 rounded-2xl bg-warn/10 p-4 ring-1 ring-warn/30">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-warn/20 text-warn">
            <MapPinOff size={19} />
          </span>
          <p className="text-[13px] font-semibold leading-relaxed text-foreground">{desc}</p>
        </div>

        {steps.length > 0 && (
          <ol className="space-y-3">
            {steps.map((s, i) => (
              <li key={i} className="flex items-start gap-3">
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary text-[11px] font-extrabold text-white">
                  {i + 1}
                </span>
                <span className="text-[13px] leading-snug text-foreground">{s}</span>
              </li>
            ))}
          </ol>
        )}

        {!unsupported && (
          <Btn variant="dark" full onClick={onRetry}>
            Coba Lagi &amp; Mulai Rekam
          </Btn>
        )}
        <Btn variant="outline" full onClick={onClose}>
          Tutup
        </Btn>
      </div>
    </Sheet>
  )
}

function VehicleSwitcherSheet({
  open,
  onClose,
  vehicles,
  currentId,
  onSwitch,
  onAdd,
}: {
  open: boolean
  onClose: () => void
  vehicles: VehicleDTO[]
  currentId: string
  onSwitch: (id: string) => void
  onAdd: () => void
}) {
  return (
    <Sheet open={open} onClose={onClose} title="Kendaraan Saya">
      <div className="flex flex-col gap-2">
        {vehicles.map((v) => (
          <Card
            key={v.id}
            onClick={() => onSwitch(v.id)}
            className={v.id === currentId ? 'border-primary bg-primary/10' : ''}
          >
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm font-extrabold">{v.name}</p>
                <p className="text-[12px] font-semibold text-muted-foreground">
                  {v.type === 'mobil' ? 'Mobil' : 'Motor'}
                  {v.plate ? ` · ${v.plate}` : ''} · {v.odometer.toLocaleString('id-ID')} km
                </p>
              </div>
              {v.id === currentId && <Pill tone="lime">Aktif</Pill>}
            </div>
          </Card>
        ))}
        <Btn variant="outline" className="mt-2" onClick={onAdd}>
          <Plus size={16} /> Tambah Kendaraan
        </Btn>
      </div>
    </Sheet>
  )
}

function NotificationsSheet({
  open,
  onClose,
  due,
  onOpenDetail,
}: {
  open: boolean
  onClose: () => void
  due: ComponentDTO[]
  onOpenDetail: (id: string) => void
}) {
  return (
    <Sheet open={open} onClose={onClose} title="Notifikasi">
      {due.length === 0 ? (
        <div className="flex flex-col items-center gap-2 py-10 text-center">
          <span className="flex h-12 w-12 items-center justify-center rounded-full bg-primary/10 text-primary">
            <Bell size={22} />
          </span>
          <p className="text-sm font-extrabold">Tidak ada notifikasi</p>
          <p className="max-w-[240px] text-[13px] text-muted-foreground">
            Semua komponen dalam kondisi sehat. Pertahankan!
          </p>
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          <p className="px-1 text-[12px] font-semibold text-muted-foreground">
            {due.length} komponen perlu perhatian
          </p>
          {due.map((c) => (
            <Card key={c.id} onClick={() => onOpenDetail(c.id)}>
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="truncate text-sm font-extrabold">{c.name}</p>
                  <p className="text-[12px] font-semibold text-muted-foreground">
                    {c.health && c.health.kmRemaining > 0
                      ? `Sisa ${c.health.kmRemaining.toLocaleString('id-ID')} km`
                      : 'Sudah melewati jadwal'}
                  </p>
                </div>
                <Pill tone={statusTone(c.health?.status ?? 'sehat')}>{statusLabel(c.health?.status ?? 'sehat')}</Pill>
              </div>
            </Card>
          ))}
        </div>
      )}
    </Sheet>
  )
}

function VehicleFormSheet({
  open,
  onClose,
  vehicle,
  onSubmit,
  onDelete,
}: {
  open: boolean
  onClose: () => void
  vehicle?: VehicleDTO
  onSubmit: (data: { name: string; type: string; plate?: string; odometer: number }) => Promise<void>
  onDelete?: () => void
}) {
  const [name, setName] = useState('')
  const [type, setType] = useState('motor')
  const [plate, setPlate] = useState('')
  const [odometer, setOdometer] = useState('')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (open) {
      setName(vehicle?.name ?? '')
      setType(vehicle?.type ?? 'motor')
      setPlate(vehicle?.plate ?? '')
      setOdometer(vehicle ? String(vehicle.odometer) : '')
    }
  }, [open, vehicle])

  const submit = async () => {
    const km = Math.round(Number(odometer) || 0)
    if (!name.trim()) return toast.error('Nama kendaraan wajib diisi')
    if (km < 0) return toast.error('Odometer tidak valid')
    setSaving(true)
    try {
      await onSubmit({ name: name.trim(), type, plate: plate.trim() || undefined, odometer: km })
      onClose()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Gagal menyimpan')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Sheet open={open} onClose={onClose} title={vehicle ? 'Ubah Kendaraan' : 'Tambah Kendaraan'}>
      <div className="flex flex-col gap-4">
        <Field label="Nama kendaraan">
          <input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} placeholder="cth. Si Ganteng Ireng" />
        </Field>
        <Field label="Jenis">
          <select className={selectCls} value={type} onChange={(e) => setType(e.target.value)} disabled={!!vehicle}>
            <option value="motor">Motor</option>
            <option value="mobil">Mobil</option>
          </select>
        </Field>
        <Field label="Nomor polisi" hint="Opsional, cth. B 1234 XYZ">
          <input className={inputCls} value={plate} onChange={(e) => setPlate(e.target.value)} placeholder="B 1234 XYZ" />
        </Field>
        <Field label="Odometer (km)">
          <input className={inputCls} inputMode="numeric" value={odometer} onChange={(e) => setOdometer(e.target.value.replace(/[^\d]/g, ''))} placeholder="0" />
        </Field>
        <Btn variant="dark" full onClick={submit} disabled={saving}>
          {saving ? 'Menyimpan…' : 'Simpan'}
        </Btn>
        {vehicle && onDelete && (
          <Btn variant="danger" full onClick={onDelete}>
            Hapus Kendaraan
          </Btn>
        )}
      </div>
    </Sheet>
  )
}

function OdometerSheet({
  open,
  onClose,
  vehicle,
  onSubmit,
}: {
  open: boolean
  onClose: () => void
  vehicle: VehicleDTO
  onSubmit: (km: number) => Promise<void>
}) {
  const [val, setVal] = useState('')
  const [saving, setSaving] = useState(false)
  useEffect(() => {
    if (open) setVal(String(vehicle.odometer))
  }, [open, vehicle])

  const submit = async () => {
    const km = Math.round(Number(val) || 0)
    if (km < vehicle.odometer) {
      return toast.error(`Odometer tidak boleh lebih kecil dari ${vehicle.odometer.toLocaleString('id-ID')} km`)
    }
    setSaving(true)
    try {
      await onSubmit(km)
      onClose()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Gagal menyimpan')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Sheet open={open} onClose={onClose} title="Perbarui Odometer">
      <div className="flex flex-col gap-4">
        <p className="text-[13px] text-muted-foreground">
          Masukkan kilometer terbaru dari spidometer {vehicle.name}.
        </p>
        <Field label="Kilometer sekarang" hint={`Sebelumnya: ${vehicle.odometer.toLocaleString('id-ID')} km`}>
          <input
            className={inputCls}
            inputMode="numeric"
            value={val}
            onChange={(e) => setVal(e.target.value.replace(/[^\d]/g, ''))}
            placeholder="0"
          />
        </Field>
        <Btn variant="dark" full onClick={submit} disabled={saving}>
          {saving ? 'Menyimpan…' : 'Simpan Odometer'}
        </Btn>
      </div>
    </Sheet>
  )
}

function ServiceSheet({
  open,
  componentId,
  components,
  odometer,
  onClose,
  onSubmit,
}: {
  open: boolean
  componentId: string | null
  components: ComponentDTO[]
  odometer: number
  onClose: () => void
  onSubmit: (
    id: string,
    data: { type: string; odometer: number; date: string; note: string; cost?: number | null; workshop?: string | null }
  ) => Promise<void>
}) {
  const [compId, setCompId] = useState(componentId ?? '')
  const [type, setType] = useState('ganti')
  const [odo, setOdo] = useState(String(odometer))
  const [date, setDate] = useState(todayInput())
  const [cost, setCost] = useState('')
  const [workshop, setWorkshop] = useState('')
  const [note, setNote] = useState('')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (open) {
      setCompId(componentId ?? components[0]?.id ?? '')
      setOdo(String(odometer))
      setDate(todayInput())
      setCost('')
      setWorkshop('')
      setNote('')
      setType('ganti')
    }
  }, [open])

  const submit = async () => {
    if (!compId) return toast.error('Pilih komponen dulu')
    const km = Math.round(Number(odo) || 0)
    if (km <= 0) return toast.error('Odometer wajib diisi')
    setSaving(true)
    try {
      await onSubmit(compId, {
        type,
        odometer: km,
        date: new Date(`${date}T09:00:00`).toISOString(),
        note: note.trim(),
        cost: cost ? Math.round(Number(cost) || 0) : null,
        workshop: workshop.trim() || null,
      })
      onClose()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Gagal mencatat servis')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Sheet open={open} onClose={onClose} title="Catat Servis">
      <div className="flex flex-col gap-4">
        <Field label="Komponen">
          <select className={selectCls} value={compId} onChange={(e) => setCompId(e.target.value)}>
            {components.length === 0 && <option value="">Tidak ada komponen terpasang</option>}
            {components.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </Field>
        <div className="grid grid-cols-2 gap-2">
          {(['ganti', 'servis'] as const).map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => setType(t)}
              className={`press min-h-11 rounded-2xl border text-sm font-bold ${
                type === t ? 'border-primary bg-primary text-white' : 'border-input bg-card text-muted-foreground'
              }`}
            >
              {t === 'ganti' ? 'Ganti Komponen' : 'Servis / Tune Up'}
            </button>
          ))}
        </div>
        <Field label="Kilometer saat servis">
          <input className={inputCls} inputMode="numeric" value={odo} onChange={(e) => setOdo(e.target.value.replace(/[^\d]/g, ''))} />
        </Field>
        <Field label="Tanggal servis">
          <input type="date" className={inputCls} value={date} max={todayInput()} onChange={(e) => setDate(e.target.value)} />
        </Field>
        <Field label="Biaya (Rp)" hint="Opsional">
          <input className={inputCls} inputMode="numeric" value={cost} onChange={(e) => setCost(e.target.value.replace(/[^\d]/g, ''))} placeholder="cth. 85000" />
        </Field>
        <Field label="Bengkel" hint="Opsional">
          <input className={inputCls} value={workshop} onChange={(e) => setWorkshop(e.target.value)} placeholder="cth. AHASS Motor Cerdas" />
        </Field>
        <Field label="Catatan" hint="Opsional">
          <textarea className={`${inputCls} min-h-20 py-3`} value={note} onChange={(e) => setNote(e.target.value)} placeholder="cth. Oli 0.8L, filter baru" />
        </Field>
        <Btn variant="dark" full onClick={submit} disabled={saving || components.length === 0}>
          {saving ? 'Menyimpan…' : 'Simpan Catatan Servis'}
        </Btn>
      </div>
    </Sheet>
  )
}

/** Sheet pemasangan komponen dari katalog — pengguna memasukkan km pemasangan
    (default: odometer saat ini). Sisa pakai dihitung ulang otomatis oleh server
    mengikuti odometer berjalan. */
function InstallSheet({
  open,
  component,
  odometer,
  onClose,
  onSubmit,
}: {
  open: boolean
  component: ComponentDTO | null
  odometer: number
  onClose: () => void
  onSubmit: (id: string, installKm: number) => Promise<void>
}) {
  const [km, setKm] = useState(String(odometer))
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (open) setKm(String(odometer))
  }, [open, odometer])

  if (!component) return null

  const installKm = Math.round(Number(km) || 0)
  const overOdo = installKm > odometer
  const used = Math.max(0, odometer - installKm)
  const remaining = Math.max(0, component.intervalKm - used)

  const submit = async () => {
    if (overOdo) return toast.error('KM pemasangan tidak bisa melebihi odometer saat ini')
    setSaving(true)
    try {
      await onSubmit(component.id, installKm)
      onClose()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Gagal memasang komponen')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Sheet open={open} onClose={onClose} title={`Pasang ${component.name}`}>
      <div className="flex flex-col gap-4">
        <p className="text-[13px] leading-snug text-muted-foreground">
          Masukkan km saat komponen ini terpasang. Sisa pakai akan berkurang otomatis
          mengikuti odometer kendaraan.
        </p>
        <Field label="KM Pemasangan" hint={`Odometer saat ini: ${formatKm(odometer)} km`}>
          <div className="flex gap-2">
            <input
              className={inputCls}
              inputMode="numeric"
              value={km}
              onChange={(e) => setKm(e.target.value.replace(/[^\d]/g, ''))}
              placeholder="cth. 7000"
              aria-label="KM pemasangan komponen"
            />
            <button
              type="button"
              onClick={() => setKm(String(odometer))}
              className="press shrink-0 rounded-xl border border-border/70 px-3 text-[11px] font-bold text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              Sekarang
            </button>
          </div>
        </Field>

        {/* Pratinjau sisa pakai berdasarkan km pemasangan */}
        <div className="rounded-2xl bg-muted/60 p-4" aria-live="polite">
          {overOdo ? (
            <p className="text-[12px] font-bold text-danger">
              KM pemasangan melebihi odometer saat ini ({formatKm(odometer)} km)
            </p>
          ) : (
            <>
              <div className="flex items-center justify-between text-[12px] font-semibold text-muted-foreground">
                <span>Terpakai</span>
                <span>{formatKm(used)} km</span>
              </div>
              <div className="mt-1.5 flex items-center justify-between text-[12px] font-semibold text-muted-foreground">
                <span>Interval {component.name}</span>
                <span>
                  {component.intervalKm > 0 ? `${formatKm(component.intervalKm)} km` : 'Per waktu'}
                </span>
              </div>
              <div className="mt-2.5 flex items-center justify-between border-t border-border/60 pt-2.5">
                <span className="text-[12px] font-bold text-foreground">Sisa pakai</span>
                <span className="stat-num text-[18px] text-foreground">{formatKm(remaining)} km</span>
              </div>
            </>
          )}
        </div>

        <Btn variant="dark" full onClick={submit} disabled={saving || overOdo}>
          {saving ? 'Memasang…' : `Pasang ${component.name}`}
        </Btn>
      </div>
    </Sheet>
  )
}

function ManualTripSheet({
  open,
  onClose,
  onSubmit,
}: {
  open: boolean
  onClose: () => void
  onSubmit: (data: { distance: number; date: string; note?: string }) => Promise<void> | void
}) {
  const [distance, setDistance] = useState('')
  const [date, setDate] = useState(todayInput())
  const [note, setNote] = useState('')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (open) {
      setDistance('')
      setDate(todayInput())
      setNote('')
    }
  }, [open])

  const submit = async () => {
    const d = Number(distance)
    if (!d || d <= 0) return toast.error('Jarak harus lebih dari 0 km')
    setSaving(true)
    try {
      await onSubmit({ distance: Math.round(d * 10) / 10, date, note: note.trim() || undefined })
      onClose()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Gagal menyimpan')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Sheet open={open} onClose={onClose} title="Catat Perjalanan">
      <div className="flex flex-col gap-4">
        <Field label="Jarak (km)">
          <input className={inputCls} inputMode="decimal" value={distance} onChange={(e) => setDistance(e.target.value.replace(/[^\d.,]/g, '').replace(',', '.'))} placeholder="cth. 12,5" />
        </Field>
        <Field label="Tanggal">
          <input type="date" className={inputCls} value={date} max={todayInput()} onChange={(e) => setDate(e.target.value)} />
        </Field>
        <Field label="Catatan" hint="Opsional, cth. Pulang kampung">
          <input className={inputCls} value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
        <Btn variant="dark" full onClick={submit} disabled={saving}>
          {saving ? 'Menyimpan…' : 'Simpan Perjalanan'}
        </Btn>
      </div>
    </Sheet>
  )
}

/** Kapasitas tangki default (dapat diatur pengguna, tersimpan di perangkat). */
const DEFAULT_TANK_L = 5

function ExpenseSheet({
  open,
  onClose,
  onSubmit,
}: {
  open: boolean
  onClose: () => void
  onSubmit: (data: {
    category: string
    amount: number
    date: string
    note?: string
    liters?: number | null
  }) => Promise<void> | void
}) {
  const [category, setCategory] = useState('bensin')
  const [amount, setAmount] = useState('')
  const [liters, setLiters] = useState('')
  const [tank, setTank] = useState('5')
  const [date, setDate] = useState(todayInput())
  const [note, setNote] = useState('')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (open) {
      setCategory('bensin')
      setAmount('')
      setLiters('')
      setDate(todayInput())
      setNote('')
      // Kapasitas tangki tersimpan di perangkat — default 5 liter
      setTank(localStorage.getItem('mm-tank') || '5')
    }
  }, [open])

  const tankL = Math.max(1, Math.min(30, Number(tank) || DEFAULT_TANK_L))

  // Tombol liter bulat 1..kapasitas tangki — tanpa pecahan (1, 2, 3, 4, 5 L)
  const literOptions = Array.from({ length: tankL }, (_, i) => i + 1)

  const submit = () => {
    const amt = Math.round(Number(amount) || 0)
    if (amt <= 0) return toast.error('Nominal harus lebih dari 0')
    let ltr: number | null = null
    if (category === 'bensin' && liters.trim()) {
      ltr = Math.round(Number(liters) * 100) / 100
      if (!ltr || ltr <= 0) return toast.error('Jumlah liter tidak valid')
    }
    setSaving(true)
    try {
      void onSubmit({
        category,
        amount: amt,
        date,
        note: note.trim() || undefined,
        liters: ltr,
      })
      onClose()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Gagal menyimpan')
    } finally {
      setSaving(false)
    }
  }

  const cats = [
    { key: 'bensin', label: 'Bensin', icon: Fuel },
    { key: 'servis', label: 'Servis', icon: Wrench },
  ]

  const ltrNum = Number(liters) || 0
  const amtNum = Number(amount) || 0
  const perLiter = ltrNum > 0 && amtNum > 0 ? Math.round(amtNum / ltrNum) : null

  return (
    <Sheet open={open} onClose={onClose} title="Tambah Pengeluaran">
      <div className="flex flex-col gap-4">
        <div className="grid grid-cols-2 gap-2">
          {cats.map((c) => {
            const Icon = c.icon
            return (
              <button
                key={c.key}
                type="button"
                onClick={() => setCategory(c.key)}
                className={`press inline-flex min-h-11 items-center justify-center gap-1.5 rounded-2xl border text-sm font-bold ${
                  category === c.key
                    ? 'border-primary bg-primary text-white'
                    : 'border-input bg-card text-muted-foreground'
                }`}
              >
                <Icon size={16} /> {c.label}
              </button>
            )
          })}
        </div>

        {category === 'bensin' && (
          <>
            <Field label="Berapa liter?" hint={`Tombol menyesuaikan kapasitas tangki (${tankL} L), bisa diubah di bawah`}>
              <div className="grid grid-cols-5 gap-2">
                {literOptions.map((n) => {
                  const active = ltrNum === n
                  return (
                    <button
                      key={n}
                      type="button"
                      onClick={() => setLiters(String(n))}
                      className={`press flex min-h-11 items-center justify-center rounded-2xl border text-sm font-bold ${
                        active
                          ? 'border-primary bg-primary text-white'
                          : 'border-input bg-card text-muted-foreground'
                      }`}
                    >
                      {n} L
                    </button>
                  )
                })}
              </div>
            </Field>
            <div className="grid grid-cols-2 gap-2">
              <Field label="Liter">
                <input
                  className={inputCls}
                  inputMode="numeric"
                  value={liters}
                  onChange={(e) => setLiters(e.target.value.replace(/[^\d]/g, ''))}
                  placeholder="cth. 3"
                />
              </Field>
              <Field label="Kapasitas tangki (L)">
                <input
                  className={inputCls}
                  inputMode="numeric"
                  value={tank}
                  onChange={(e) => {
                    const v = e.target.value.replace(/[^\d]/g, '')
                    setTank(v)
                    try {
                      localStorage.setItem('mm-tank', v || '5')
                    } catch {
                      /* penyimpanan penuh — abaikan */
                    }
                  }}
                  placeholder="5"
                />
              </Field>
            </div>
          </>
        )}

        <Field label="Nominal (Rp)">
          <input className={inputCls} inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d]/g, ''))} placeholder="cth. 20000" />
        </Field>
        {amtNum > 0 && (
          <p className="px-1 text-[13px] font-bold text-foreground">
            <CircleDollarSign size={14} className="mr-1 inline" />
            {formatRupiah(amtNum)}
            {perLiter != null && (
              <span className="ml-2 font-semibold text-muted-foreground">
                ≈ Rp{formatRupiah(perLiter)}/liter
              </span>
            )}
          </p>
        )}
        <Field label="Tanggal">
          <input type="date" className={inputCls} value={date} max={todayInput()} onChange={(e) => setDate(e.target.value)} />
        </Field>
        <Field label="Catatan" hint="Opsional">
          <input className={inputCls} value={note} onChange={(e) => setNote(e.target.value)} placeholder={category === 'bensin' ? 'cth. Pertalite di Pertamina' : 'cth. Ganti kampas rem'} />
        </Field>
        <Btn variant="dark" full onClick={submit} disabled={saving}>
          {saving ? 'Menyimpan…' : 'Simpan Pengeluaran'}
        </Btn>
      </div>
    </Sheet>
  )
}

// Ekspor tipe ExpenseDTO agar view lain bisa pakai (type-only)
export type { ExpenseDTO }
