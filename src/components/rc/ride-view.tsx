'use client'

/**
 * RideView — tab "Perjalanan".
 * Hero rekam GPS (CTA atau live), statistik ringkas, grafik aktivitas
 * (7 hari & 6 bulan), dan riwayat perjalanan berupa kartu rute
 * (gambaran jalur GPS + jam mulai→tujuan). Semua angka dihitung dari props.
 * Aksi akhiri / edit / hapus lewat sheet responsif, bukan dialog bawaan browser.
 */

import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { motion } from 'framer-motion'
import {
  Activity,
  Bike,
  Download,
  CalendarDays,
  CircleDollarSign,
  CloudUpload,
  Gauge,
  MapPinOff,
  Navigation,
  Play,
  Route,
  Smartphone,
  Square,
  Trash2,
  TriangleAlert,
} from 'lucide-react'
import type { TripDTO, VehicleDTO } from '@/lib/state'
import { formatDate, formatDuration, formatKm1, formatTime, tripAvgSpeedKmh } from '@/lib/status'
import { cn } from '@/lib/utils'
import { LiveTripMap } from '@/components/ridecheck/maps'
import { TripCard, TripDetailSheet } from '@/components/rc/trip-ui'
import { EditTripSheet } from '@/components/rc/history-edit-sheets'
import {
  Btn,
  Card,
  ConfirmSheet,
  EmptyState,
  IconBtn,
  Pill,
  SectionTitle,
  Sheet,
  StatCard,
  LimeBarChart,
  LimeLineChart,
  type ChartPoint,
  type TrackingState,
} from '@/components/rc/ui'

export interface RideViewProps {
  vehicle: VehicleDTO
  trips: TripDTO[]
  tracking: TrackingState | null
  autoTrack: boolean
  onToggleAutoTrack: () => void
  onStartTracking: () => void
  onFinishTracking: () => void
  /** Hentikan rekam tanpa menyimpan (dari sheet akhiri perjalanan) */
  onDiscardTracking: () => void
  /** true saat proses Selesai sedang berjalan — tombol terkunci + label berubah */
  finishing: boolean
  /** Jumlah perjalanan tersimpan lokal yang menunggu sinkronisasi */
  pendingSync: number
  /** Layar sedang dijaga tetap menyala (wake lock aktif) */
  wakeActive: boolean
  /** Berjalan di WebView aplikasi Android (GPS native Foreground Service) */
  nativeMode: boolean
  /** Sesi native yatim: service dihentikan sistem, data masih tersimpan */
  nativeOrphan: { startedAt: number; distanceKm: number } | null
  onResumeNativeOrphan: () => void
  onDiscardNativeOrphan: () => void
  onDeleteTrip: (id: string) => void
  onEditTrip: (id: string, data: { distance: number; date: string }) => Promise<void>
  /** Perjalanan tersimpan yang belum selesai (pulihan layar mati) */
  resume: { startedAt: number; distance: number; path: [number, number][] } | null
  onResumeSaved: () => void
  onDiscardSaved: () => void
  path: [number, number][]
  currentPos: [number, number] | null
  heading: number
  locMode: 'waiting' | 'gps' | 'coarse'
  locStatus: string
  /** Detik sejak mulai rekam tanpa fix GPS — untuk umpan balik tombol panduan */
  locWaitSec: number
  /** Buka popup panduan cara mengaktifkan GPS / izin lokasi */
  onOpenGpsHelp: () => void
  onAddManual: () => void
  onAddExpense: () => void
  onOpenHistory: () => void
}

const DAY_MS = 86_400_000

/** Pembungkus section dengan animasi masuk halus — konsisten dengan halaman lain. */
function Section({ delay = 0, children }: { delay?: number; children: ReactNode }) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.35, ease: 'easeOut', delay }}
    >
      {children}
    </motion.div>
  )
}

export function RideView(props: RideViewProps) {
  const {
    vehicle,
    trips,
    tracking,
    autoTrack,
    onToggleAutoTrack,
    onStartTracking,
    onFinishTracking,
    onDiscardTracking,
    finishing,
    pendingSync,
    wakeActive,
    nativeMode,
    nativeOrphan,
    onResumeNativeOrphan,
    onDiscardNativeOrphan,
    onDeleteTrip,
    onEditTrip,
    resume,
    onResumeSaved,
    onDiscardSaved,
    path,
    currentPos,
    heading,
    locMode,
    locStatus,
    locWaitSec,
    onOpenGpsHelp,
    onAddManual,
    onAddExpense,
    onOpenHistory,
  } = props

  // ---------- Hidrasi & timer ----------
  // Grafik & jam berjalan hanya dirender setelah mount (hindari mismatch SSR)
  const [mounted, setMounted] = useState(false)
  useEffect(() => setMounted(true), [])

  const [now, setNow] = useState(0)
  const live = tracking !== null
  const startedAt = tracking?.startedAt ?? 0
  useEffect(() => {
    if (!live) return
    const id = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(id)
  }, [live, startedAt])

  const elapsedSec = tracking ? Math.max(0, ((now || Date.now()) - tracking.startedAt) / 1000) : 0
  const elapsed = tracking ? formatDuration(elapsedSec) : '00:00'
  // Rata-rata dihitung dari waktu bergerak efektif menurut GPS — jeda menunggu
  // sinyal & berhenti di lampu merah tidak menurunkan angka rata-rata.
  const liveAvg = tracking
    ? tripAvgSpeedKmh({ distance: tracking.distance, duration: elapsedSec, movingSec: Math.round(tracking.movingMs / 1000) })
    : 0

  // Indikator dukungan wake lock (Chrome/Android mendukung, Safari/iOS belum)
  const wakeOk = mounted && typeof navigator !== 'undefined' && 'wakeLock' in navigator

  // ---------- Sheet lokal ----------
  const [androidInfoOpen, setAndroidInfoOpen] = useState(false)
  const [finishOpen, setFinishOpen] = useState(false)
  const [detailTrip, setDetailTrip] = useState<TripDTO | null>(null)
  const [editTrip, setEditTrip] = useState<TripDTO | null>(null)
  const [confirmDel, setConfirmDel] = useState<TripDTO | null>(null)

  // ---------- Statistik ----------
  const stats = useMemo(() => {
    const total = trips.reduce((s, t) => s + t.distance, 0)
    let month = 0
    if (mounted) {
      const ref = new Date()
      const key = ref.getFullYear() * 12 + ref.getMonth()
      for (const t of trips) {
        const d = new Date(t.startedAt)
        if (d.getFullYear() * 12 + d.getMonth() === key) month += t.distance
      }
    }
    return { total, month, count: trips.length, avg: trips.length > 0 ? total / trips.length : 0 }
  }, [trips, mounted])

  // ---------- Grafik: km per hari (7 hari terakhir, termasuk hari kosong) ----------
  const weekly = useMemo<ChartPoint[]>(() => {
    if (!mounted) return []
    const fmt = new Intl.DateTimeFormat('id-ID', { weekday: 'short' }) // Sen, Sel, …
    const today = new Date()
    today.setHours(0, 0, 0, 0)
    const sums = new Array<number>(7).fill(0)
    for (const t of trips) {
      const d = new Date(t.startedAt)
      d.setHours(0, 0, 0, 0)
      const idx = 6 - Math.round((today.getTime() - d.getTime()) / DAY_MS)
      if (idx >= 0 && idx < 7) sums[idx] += t.distance
    }
    return Array.from({ length: 7 }, (_, i) => {
      const d = new Date(today.getTime() - (6 - i) * DAY_MS)
      return { label: fmt.format(d), value: Math.round(sums[i] * 10) / 10 }
    })
  }, [trips, mounted])

  // ---------- Grafik: km per bulan (6 bulan terakhir) ----------
  const monthly = useMemo<ChartPoint[]>(() => {
    if (!mounted) return []
    const fmt = new Intl.DateTimeFormat('id-ID', { month: 'short' }) // Jan, Feb, …
    const ref = new Date()
    const baseKey = ref.getFullYear() * 12 + ref.getMonth()
    const sums = new Array<number>(6).fill(0)
    for (const t of trips) {
      const d = new Date(t.startedAt)
      const idx = 5 - (baseKey - (d.getFullYear() * 12 + d.getMonth()))
      if (idx >= 0 && idx < 6) sums[idx] += t.distance
    }
    return Array.from({ length: 6 }, (_, i) => {
      const d = new Date(ref.getFullYear(), ref.getMonth() - (5 - i), 1)
      return { label: fmt.format(d), value: Math.round(sums[i] * 10) / 10 }
    })
  }, [trips, mounted])

  // ---------- Gaya tombol outline di atas kartu hero gradien ----------
  const outlineOnHero =
    'border-white/25 bg-white/10 text-white backdrop-blur-sm hover:bg-white/20'

  return (
    <div className="space-y-6">
      {/* ---------- 00. Sesi native yatim: service GPS dihentikan sistem ---------- */}
      {nativeOrphan && tracking === null && (
        <Section>
          <Card className="border-warn/50 bg-warn/10">
            <div className="flex items-start gap-3">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-warn/20 text-warn">
                <TriangleAlert size={19} />
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-extrabold text-foreground">
                  Layanan GPS terhenti di tengah perjalanan
                </p>
                <p className="mt-0.5 text-[12px] font-semibold leading-snug text-muted-foreground">
                  {formatKm1(nativeOrphan.distanceKm)} km · dimulai {formatTime(nativeOrphan.startedAt)} · data aman di perangkat
                </p>
              </div>
            </div>
            <div className="mt-4 flex gap-2">
              <Btn variant="dark" full onClick={onResumeNativeOrphan}>
                <Play size={15} /> Lanjutkan
              </Btn>
              <Btn variant="danger" full onClick={onDiscardNativeOrphan}>
                <Trash2 size={15} /> Buang
              </Btn>
            </div>
          </Card>
        </Section>
      )}

      {/* ---------- 0. Perjalanan pulihan (aplikasi ditutup saat layar mati) ---------- */}
      {!nativeOrphan && resume && tracking === null && (
        <Section>
          <Card className="border-lime/50 bg-lime/10">
            <div className="flex items-start gap-3">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-lime text-on-lime">
                <Route size={19} />
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-extrabold text-foreground">
                  Ada perjalanan belum tersimpan
                </p>
                <p className="mt-0.5 text-[12px] font-semibold leading-snug text-muted-foreground">
                  {formatKm1(resume.distance)} km · {formatDuration((Date.now() - resume.startedAt) / 1000)} ·{' '}
                  dimulai {formatTime(resume.startedAt)}
                </p>
              </div>
            </div>
            <div className="mt-4 flex gap-2">
              <Btn variant="dark" full onClick={onResumeSaved}>
                <Play size={15} /> Lanjutkan
              </Btn>
              <Btn variant="danger" full onClick={onDiscardSaved}>
                <Trash2 size={15} /> Buang
              </Btn>
            </div>
          </Card>
        </Section>
      )}

      {/* ---------- 0b. Banner antrean sinkronisasi (perjalanan tersimpan lokal) ---------- */}
      {pendingSync > 0 && (
        <Section>
          <Card className="border-warn/40 bg-warn/10">
            <div className="flex items-start gap-3">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-warn/20 text-warn">
                <CloudUpload size={19} />
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-extrabold text-foreground">
                  {pendingSync} perjalanan menunggu sinkronisasi
                </p>
                <p className="mt-0.5 text-[12px] font-semibold leading-snug text-muted-foreground">
                  Tersimpan aman di perangkat. Akan terkirim otomatis begitu internet tersedia.
                </p>
              </div>
            </div>
          </Card>
        </Section>
      )}

      {/* ---------- 1. Hero rekam perjalanan ---------- */}
      <Section>
        {tracking === null ? (
          <div className="hero-gradient relative overflow-hidden rounded-[28px] p-5 text-white shadow-[0_20px_50px_-20px_rgba(11,44,177,0.55)]">
            <span aria-hidden="true" className="hero-grid pointer-events-none absolute inset-0 opacity-40" />
            <div className="relative">
              <div className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-white/50">
                <Bike size={13} className="shrink-0" />
                <span className="truncate">
                  {vehicle.name}
                  {vehicle.plate ? ` · ${vehicle.plate}` : ''}
                </span>
              </div>
              <h2 className="mt-2 text-xl font-extrabold tracking-tight">Rekam Perjalanan</h2>
              <p className="mt-1 text-[13px] leading-snug text-white/60">
                Rekam rute &amp; jarak otomatis lewat GPS, atau catat manual.
              </p>

              <div className="mt-5 space-y-2.5">
                <button
                  type="button"
                  onClick={onStartTracking}
                  className="press inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-full bg-white text-[15px] font-extrabold text-[#0B1E3A] transition-colors hover:bg-white/90"
                >
                  <Play size={17} /> Mulai Rekam GPS
                </button>
                <Btn variant="outline" full className={outlineOnHero} onClick={onAddManual}>
                  Catat Manual
                </Btn>
              </div>

              <div className="mt-4 flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
                <button
                  type="button"
                  role="switch"
                  aria-checked={autoTrack}
                  onClick={onToggleAutoTrack}
                  className={cn(
                    'press inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-[12px] font-bold leading-none transition-colors',
                    autoTrack ? 'bg-lime text-on-lime' : 'bg-white/10 text-white'
                  )}
                >
                  <span
                    className={cn(
                      'h-1.5 w-1.5 rounded-full transition-colors',
                      autoTrack ? 'bg-primary' : 'bg-white/40'
                    )}
                  />
                  Lacak Otomatis
                </button>
                <span className="text-[11px] font-semibold text-white/50">
                  Rekam tanpa buka aplikasi
                </span>
              </div>

              {!nativeMode && (
                <button
                  type="button"
                  onClick={() => setAndroidInfoOpen(true)}
                  className="press mt-4 flex w-full items-center gap-2.5 rounded-2xl bg-white/10 px-4 py-3 text-left ring-1 ring-white/15 transition-colors hover:bg-white/15"
                >
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white/15 text-white">
                    <Download size={16} />
                  </span>
                  <span className="min-w-0">
                    <span className="block text-[12.5px] font-extrabold text-white">
                      Rekam saat layar terkunci? Pakai aplikasi Android
                    </span>
                    <span className="mt-0.5 block text-[11px] leading-snug text-white/60">
                      Browser berhenti merekam saat layar mati — layanan GPS native di aplikasi Android tidak
                    </span>
                  </span>
                </button>
              )}
            </div>
          </div>
        ) : (
          <div className="hero-gradient relative overflow-hidden rounded-[28px] p-5 text-white shadow-[0_20px_50px_-20px_rgba(11,44,177,0.55)]">
            <span aria-hidden="true" className="hero-grid pointer-events-none absolute inset-0 opacity-40" />
            <div className="relative">
              <div className="flex items-center justify-between gap-3">
                {locMode === 'gps' ? (
                  <Pill tone="lime">GPS Aktif</Pill>
                ) : locMode === 'coarse' ? (
                  <Pill tone="amber">
                    <span className="h-1.5 w-1.5 rounded-full bg-current" />
                    Presisi Rendah
                  </Pill>
                ) : (
                  <span className="inline-flex animate-pulse items-center gap-1 rounded-full bg-white/15 px-3 py-1 text-[11px] font-bold leading-none text-white">
                    <span className="h-1.5 w-1.5 rounded-full bg-current" />
                    Mencari GPS…
                  </span>
                )}
                <span className="stat-num text-3xl text-white">{elapsed}</span>
              </div>

              <LiveTripMap
                path={path}
                current={currentPos}
                heading={heading}
                className="mt-3 h-56 w-full overflow-hidden rounded-[20px]"
              />

              <div className="mt-4">
                <p className="text-[11px] font-bold uppercase tracking-wider text-white/50">
                  Jarak
                </p>
                <p className="mt-1 leading-none">
                  <span className="stat-num text-4xl text-white">
                    {formatKm1(tracking.distance)}
                  </span>
                  <span className="ml-1.5 text-sm font-bold text-white/60">km</span>
                </p>
              </div>

              {/* Statistik live: rata-rata kecepatan & titik GPS */}
              {locMode !== 'waiting' && (
                <div className="mt-3 grid grid-cols-2 gap-2">
                  <div className="glass-on-hero rounded-2xl px-3.5 py-2.5">
                    <p className="flex items-center gap-1 text-[10px] font-bold uppercase tracking-wide text-white/55">
                      <Gauge size={11} /> Rata-rata
                    </p>
                    <p className="mt-1 leading-none">
                      <span className="stat-num text-[17px] text-white">
                        {liveAvg > 0 ? formatKm1(liveAvg) : '0'}
                      </span>
                      <span className="ml-1 text-[11px] font-bold text-white/60">km/j</span>
                    </p>
                  </div>
                  <div className="glass-on-hero rounded-2xl px-3.5 py-2.5">
                    <p className="flex items-center gap-1 text-[10px] font-bold uppercase tracking-wide text-white/55">
                      <Navigation size={11} /> Titik GPS
                    </p>
                    <p className="mt-1 leading-none">
                      <span className="stat-num text-[17px] text-white">
                        {tracking.geoFixes}
                      </span>
                      <span className="ml-1 text-[11px] font-bold text-white/60">fix</span>
                    </p>
                  </div>
                </div>
              )}

              {nativeMode ? (
                <p className="mt-3 flex items-center gap-1.5 text-[11px] font-semibold text-white/60">
                  <Navigation size={12} className="text-lime" />
                  Layar terkunci pun tetap merekam — layanan GPS Android aktif dengan notifikasi persisten
                </p>
              ) : wakeOk ? (
                wakeActive ? (
                  <p className="mt-3 flex items-center gap-1.5 text-[11px] font-semibold text-white/60">
                    <Smartphone size={12} className="text-lime" />
                    Layar dijaga tetap menyala selama merekam, km terus terhitung walau ponsel di saku
                  </p>
                ) : (
                  <p className="mt-3 flex items-center gap-1.5 text-[11px] font-semibold text-white/60">
                    <Smartphone size={12} className="text-warn" />
                    Penjaga layar belum aktif, biarkan layar menyala agar km tetap tercatat
                  </p>
                )
              ) : (
                <p className="mt-3 flex items-center gap-1.5 text-[11px] font-semibold text-white/60">
                  <Smartphone size={12} className="text-warn" />
                  Browser tidak mendukung penjaga layar, hindari layar mati saat merekam
                </p>
              )}

              <Btn
                variant="danger"
                full
                className="mt-4 bg-white/10 text-warn hover:bg-white/20"
                onClick={() => setFinishOpen(true)}
                disabled={finishing}
              >
                <Square size={15} /> Selesai &amp; Simpan
              </Btn>

              {locMode === 'waiting' && (
                <div className="mt-3 flex flex-col items-center gap-2 text-center">
                  <p className="text-[12px] font-semibold text-white/70">
                    Nyalakan GPS &amp; pastikan berada di luar ruangan agar jarak tercatat akurat
                  </p>
                  {(locStatus === 'denied' || locStatus === 'unavailable' || locWaitSec >= 12) && (
                    <button
                      type="button"
                      onClick={onOpenGpsHelp}
                      className="press mt-1 inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-2xl bg-warn/20 text-[13px] font-extrabold text-warn ring-1 ring-warn/40 transition-colors hover:bg-warn/30"
                    >
                      <MapPinOff size={16} />
                      {locStatus === 'denied'
                        ? 'Izin lokasi belum diberikan, ketuk untuk panduan'
                        : 'GPS belum terdeteksi, ketuk untuk panduan aktifkan'}
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
        )}
      </Section>

      {/* ---------- 2. Statistik ---------- */}
      <Section delay={0.05}>
        <div className="grid grid-cols-2 gap-3">
          <StatCard
            icon={<Route size={15} />}
            label="Total"
            value={formatKm1(stats.total)}
            unit="km"
            className="p-4 [&_.stat-num]:text-lg"
          />
          <StatCard
            icon={<CalendarDays size={15} />}
            label="Bulan Ini"
            value={formatKm1(stats.month)}
            unit="km"
            className="p-4 [&_.stat-num]:text-lg"
          />
          <StatCard
            icon={<Navigation size={15} />}
            label="Trip"
            value={stats.count}
            unit="x"
            className="p-4 [&_.stat-num]:text-lg"
          />
          <StatCard
            icon={<Activity size={15} />}
            label="Rata-rata / Trip"
            value={formatKm1(stats.avg)}
            unit="km"
            className="p-4 [&_.stat-num]:text-lg"
          />
        </div>
      </Section>

      {/* ---------- 3. Grafik ---------- */}
      <Section delay={0.1}>
        <SectionTitle title="Aktivitas" />
        {trips.length === 0 ? (
          <EmptyState
            icon={<Route size={20} />}
            title="Belum ada data perjalanan"
            desc="Rekam perjalanan pertama Anda untuk melihat statistik."
          />
        ) : !mounted ? null : (
          <>
            <Card>
              <p className="text-[12px] font-bold text-muted-foreground">7 Hari Terakhir</p>
              <LimeBarChart data={weekly} unit="km" />
            </Card>
            <Card className="mt-3">
              <p className="text-[12px] font-bold text-muted-foreground">6 Bulan Terakhir</p>
              <LimeLineChart data={monthly} unit="km" />
            </Card>
          </>
        )}
      </Section>

      {/* ---------- 4. Riwayat perjalanan (kartu rute) ---------- */}
      <Section delay={0.15}>
        <SectionTitle title="Riwayat Perjalanan" action="Analitik" onAction={onOpenHistory} />
        {trips.length === 0 ? (
          <EmptyState
            icon={<Route size={20} />}
            title="Belum ada perjalanan"
            desc="Riwayat dari rekaman GPS atau catatan manual akan muncul di sini."
          />
        ) : (
          <>
            <div className="space-y-2.5">
              {trips.slice(0, 12).map((t) => (
                <TripCard key={t.id} trip={t} onClick={() => setDetailTrip(t)} />
              ))}
              {trips.length > 12 && (
                <p className="px-1 text-[11px] font-semibold text-muted-foreground">
                  Menampilkan 12 dari {trips.length} perjalanan terakhir
                </p>
              )}
            </div>
            <p className="mt-2 px-1 text-[11px] font-semibold text-muted-foreground">
              Ketuk kartu untuk melihat rute, mengedit, atau menghapus perjalanan
            </p>
            <Btn variant="outline" full className="mt-3" onClick={onAddExpense}>
              <CircleDollarSign size={17} /> Catat Pengeluaran
            </Btn>
          </>
        )}
      </Section>

      {/* ---------- Sheet: info perekaman latar belakang (hanya browser) ---------- */}
      <Sheet open={androidInfoOpen} onClose={() => setAndroidInfoOpen(false)} title="Rekam saat Layar Terkunci" zIndex={60}>
        <div className="flex flex-col gap-3">
          <p className="text-[13px] leading-relaxed text-muted-foreground">
            Rekam GPS di browser hanya berjalan saat layar menyala. Ketika layar
            ponsel mati, sistem membatasi browser sehingga jarak yang Anda
            tempuh bisa tidak tercatat — ini batasan platform, bukan gangguan
            aplikasi.
          </p>
          <div className="rounded-2xl bg-primary/10 p-4 ring-1 ring-primary/25">
            <p className="flex items-center gap-2 text-[13px] font-extrabold text-foreground">
              <Download size={16} className="text-primary" />
              Solusi: aplikasi Android MotoMate
            </p>
            <ul className="mt-2 space-y-1.5 text-[12.5px] leading-relaxed text-muted-foreground">
              <li>• Layanan GPS native (Foreground Service) tetap merekam saat layar terkunci atau membuka aplikasi lain</li>
              <li>• Notifikasi persisten menampilkan durasi &amp; jarak, lengkap tombol Selesai</li>
              <li>• Data tersimpan di perangkat saat internet putus, sinkron otomatis saat online</li>
              <li>• Akun &amp; data sama persis dengan versi web ini</li>
            </ul>
          </div>
          <p className="text-[12px] leading-relaxed text-muted-foreground">
            Unduh APK dari halaman rilis proyek (folder <span className="font-bold">android/</span> di
            repositori) lalu pasang seperti aplikasi biasa. Riwayat perjalanan dari aplikasi Android
            langsung tampil di sini.
          </p>
        </div>
      </Sheet>

      {/* ---------- Sheet: akhiri perjalanan ---------- */}
      {tracking !== null && (
        <SheetFinish
          open={finishOpen}
          onClose={() => setFinishOpen(false)}
          distance={tracking.distance}
          elapsedSec={elapsedSec}
          geoFixes={tracking.geoFixes}
          movingMs={tracking.movingMs}
          finishing={finishing}
          onSave={() => {
            if (finishing) return
            setFinishOpen(false)
            onFinishTracking()
          }}
          onDiscard={() => {
            if (finishing) return
            setFinishOpen(false)
            onDiscardTracking()
          }}
        />
      )}

      {/* ---------- Sheet: detail / edit / hapus ---------- */}
      <TripDetailSheet
        open={detailTrip !== null}
        trip={detailTrip}
        onClose={() => setDetailTrip(null)}
        onEdit={(t) => setEditTrip(t)}
        onDelete={(t) => setConfirmDel(t)}
      />
      <EditTripSheet
        open={editTrip !== null}
        trip={editTrip}
        onClose={() => setEditTrip(null)}
        onSubmit={onEditTrip}
      />
      <ConfirmSheet
        open={confirmDel !== null}
        onClose={() => setConfirmDel(null)}
        onConfirm={() => {
          if (confirmDel) onDeleteTrip(confirmDel.id)
          setConfirmDel(null)
        }}
        title="Hapus Perjalanan?"
        desc={
          confirmDel
            ? `Perjalanan ${formatKm1(confirmDel.distance)} km tanggal ${formatDate(confirmDel.startedAt)} akan dihapus. Odometer kendaraan dikembalikan otomatis.`
            : ''
        }
        confirmLabel="Hapus"
        danger
      />
    </div>
  )
}

/** Sheet konfirmasi akhiri perjalanan — ringkasan + pilihan simpan / buang */
function SheetFinish({
  open,
  onClose,
  distance,
  elapsedSec,
  geoFixes,
  movingMs,
  finishing,
  onSave,
  onDiscard,
}: {
  open: boolean
  onClose: () => void
  distance: number
  elapsedSec: number
  geoFixes: number
  movingMs: number
  finishing: boolean
  onSave: () => void
  onDiscard: () => void
}) {
  const avg = tripAvgSpeedKmh({
    distance,
    duration: elapsedSec,
    movingSec: Math.round(movingMs / 1000),
  })
  const empty = geoFixes === 0 || distance < 0.01
  return (
    <Sheet open={open} onClose={onClose} title="Akhiri Perjalanan?" zIndex={60}>
      <div className="flex flex-col gap-4">
        <div className="grid grid-cols-3 gap-2">
          <div className="rounded-2xl bg-muted/70 px-3 py-2.5 text-center">
            <p className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
              Jarak
            </p>
            <p className="mt-1 leading-none">
              <span className="stat-num text-[16px] text-foreground">{formatKm1(distance)}</span>
              <span className="ml-0.5 text-[10px] font-bold text-muted-foreground">km</span>
            </p>
          </div>
          <div className="rounded-2xl bg-muted/70 px-3 py-2.5 text-center">
            <p className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
              Durasi
            </p>
            <p className="stat-num mt-1 text-[16px] leading-none text-foreground">
              {formatDuration(elapsedSec)}
            </p>
          </div>
          <div className="rounded-2xl bg-muted/70 px-3 py-2.5 text-center">
            <p className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
              Rata-rata
            </p>
            <p className="mt-1 leading-none">
              <span className="stat-num text-[16px] text-foreground">
                {avg >= 1 && avg < 150 ? formatKm1(avg) : '0'}
              </span>
              <span className="ml-0.5 text-[10px] font-bold text-muted-foreground">km/j</span>
            </p>
          </div>
        </div>

        {empty && (
          <p className="flex items-start gap-2 rounded-2xl bg-warn/10 px-4 py-3 text-[12px] font-semibold leading-relaxed text-warn">
            <TriangleAlert size={15} className="mt-0.5 shrink-0" />
            GPS belum merekam jarak. Menyimpan akan membatalkan perjalanan ini — pastikan GPS
            aktif sebelum berangkat.
          </p>
        )}

        <div className="flex flex-col gap-2">
          <Btn variant="dark" full onClick={onSave} disabled={empty || finishing}>
            <Square size={15} /> {finishing ? 'Menyimpan…' : 'Selesai & Simpan'}
          </Btn>
          <Btn variant="danger" full onClick={onDiscard} disabled={finishing}>
            <Trash2 size={15} /> Buang Perjalanan
          </Btn>
        </div>
      </div>
    </Sheet>
  )
}
