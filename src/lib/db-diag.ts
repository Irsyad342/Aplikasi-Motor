import 'server-only'

/**
 * Deskripsi error database yang AMAN untuk diagnostik produksi.
 *
 * Tujuan: akar masalah HTTP 500 production harus terlihat dari respons API
 * (tanpa harus membuka log Vercel), TAPI tanpa pernah membocorkan
 * password, token, atau connection string. Hanya kode/kategori Prisma dan
 * potongan pesan yang sudah dibersihkan yang diekspos.
 */

interface ErrorLike {
  code?: unknown
  name?: unknown
  message?: unknown
}

/** Hapus kredensial yang (teoretis) bisa ikut muncul di pesan error */
function scrub(text: string): string {
  return text
    .replace(/\b[a-z][\w+.-]*:\/\/[^\s]*@[^\s]+/gi, (m) => m.split('://')[0] + '://[redacted]')
    .replace(/(password|passwd|token|secret|api[_-]?key)\s*[=:]\s*\S+/gi, '$1=[redacted]')
}

export function describeDbError(e: unknown): {
  code: string
  category: string
  detail: string
} {
  let code = 'UNKNOWN'
  let name = 'Error'
  let message = ''

  if (typeof e === 'object' && e !== null) {
    const like = e as ErrorLike
    if (typeof like.code === 'string') code = like.code
    if (typeof like.name === 'string') name = like.name
    if (typeof like.message === 'string') message = like.message
  } else if (typeof e === 'string') {
    message = e
  }

  const clean = scrub(`${name}: ${message}`)

  // Kategori yang bisa ditindaklanjuti (dokumentasi kode Prisma):
  // P1001 = server DB tak terjangkau, P1002 = timeout koneksi,
  // P1000 = autentikasi DB gagal, P1010 = TLS/akses ditolak,
  // P1017 = koneksi ditutup server, P2021 = tabel tidak ada,
  // P2024 = timeout mengambil koneksi dari pool.
  let category = 'db_error'
  if (/Environment variable not found/.test(clean)) category = 'env_missing'
  else if (code === 'P1001') category = 'db_unreachable'
  else if (code === 'P1002') category = 'db_timeout'
  else if (code === 'P1000' || code === 'P1017') category = 'db_auth_or_conn'
  else if (code === 'P1010') category = 'db_tls_or_acl'
  else if (code === 'P2021') category = 'table_missing'
  else if (code === 'P2024') category = 'pool_timeout'
  else if (/Query engine|schema engine|libquery_engine/.test(clean)) category = 'engine_missing'

  return { code, category, detail: clean.slice(0, 300) }
}
