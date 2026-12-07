import { NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { describeDbError } from '@/lib/db-diag'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * GET /api/health — diagnostik produksi MotoMate.
 *
 * Melaporkan status koneksi PostgreSQL + kode error Prisma yang aman
 * ditampilkan (tanpa kredensial apa pun) supaya akar masalah HTTP 500
 * pada production terlihat langsung dari respons, tanpa harus membuka
 * log Vercel Function.
 */
export async function GET() {
  const hasDatabaseUrl = Boolean(process.env.DATABASE_URL)
  const startedAt = Date.now()
  try {
    // Query tabel nyata (bukan sekadar SELECT 1) agar kasus "koneksi OK
    // tapi skema belum di-push" (P2021) juga terdeteksi.
    await db.$queryRaw`SELECT 1 FROM "User" LIMIT 1`
    return NextResponse.json({
      ok: true,
      db: 'up',
      latencyMs: Date.now() - startedAt,
      hasDatabaseUrl,
    })
  } catch (e) {
    const info = describeDbError(e)
    console.error('[health] DB down:', info.code, info.category, info.detail)
    return NextResponse.json(
      {
        ok: false,
        db: 'down',
        code: info.code,
        category: info.category,
        detail: info.detail,
        hasDatabaseUrl,
      },
      { status: 503 }
    )
  }
}
