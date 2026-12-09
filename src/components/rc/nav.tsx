'use client'

import { motion } from 'framer-motion'
import { History, House, Route, UserRound, Wrench } from 'lucide-react'
import { cn } from '@/lib/utils'

export type View = 'home' | 'ride' | 'maint' | 'vehicle' | 'history' | 'bengkel' | 'cvt' | 'settings'

/**
 * Navigasi utama 5 tab: Beranda, Perjalanan, Servis, Riwayat, Profil.
 * "Profil" membuka panel pengaturan (slide-over) via kunci 'settings' —
 * ditangani di page.tsx. Halaman Motor tetap tersedia dari kartu kendaraan
 * di Beranda dan menu Pengaturan.
 */
const ITEMS = [
  { key: 'home', label: 'Beranda', icon: House },
  { key: 'ride', label: 'Perjalanan', icon: Route },
  { key: 'maint', label: 'Servis', icon: Wrench },
  { key: 'history', label: 'Riwayat', icon: History },
  { key: 'settings', label: 'Profil', icon: UserRound },
] as const

export type NavKey = (typeof ITEMS)[number]['key']

export function BottomNav({
  view,
  onChange,
  active,
}: {
  view: View
  onChange: (v: View) => void
  /** Kunci tab yang dianggap aktif (mis. 'settings' saat panel profil terbuka) */
  active?: string
}) {
  const activeKey = active ?? view
  return (
    <nav
      aria-label="Navigasi utama"
      className="pointer-events-none fixed inset-x-0 bottom-0 z-40 flex justify-center pb-safe"
    >
      <div className="glass pointer-events-auto mb-4 flex items-center gap-0.5 rounded-full border border-white/25 p-1.5 shadow-[0_14px_40px_-10px_rgba(6,19,38,0.45)] dark:border-white/10 sm:gap-1">
        {ITEMS.map((it) => {
          const isActive = activeKey === it.key
          const Icon = it.icon
          return (
            <button
              key={it.key}
              type="button"
              onClick={() => onChange(it.key as View)}
              aria-label={it.label}
              aria-current={isActive ? 'page' : undefined}
              className={cn(
                'press relative flex min-h-12 items-center gap-1.5 rounded-full px-3 text-[12px] font-bold min-[420px]:px-4',
                isActive ? 'text-primary-foreground' : 'text-muted-foreground hover:text-foreground'
              )}
            >
              {isActive && (
                <motion.span
                  layoutId="nav-pill"
                  transition={{ type: 'spring', damping: 30, stiffness: 380 }}
                  className="btn-primary-shadow absolute inset-0 rounded-full bg-primary"
                />
              )}
              <Icon size={18} className="relative z-10" strokeWidth={isActive ? 2.4 : 2} />
              <span className="relative z-10 hidden min-[400px]:inline">{it.label}</span>
            </button>
          )
        })}
      </div>
    </nav>
  )
}
