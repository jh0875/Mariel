// Cliente de la API. Todas las pantallas hablan con el servidor a través de esto.
// Los errores vienen ya con un mensaje en castellano listo para mostrar.

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public details?: unknown,
    /** Algunos errores traen un código para que la pantalla los reconozca (ver server/lib/http.ts). */
    public code?: string,
  ) {
    super(message)
  }
}

/**
 * Los datos no se pueden leer: la base está dañada ('db_damaged') o una restauración quedó sin
 * terminar ('restore_pending'). Son dos problemas distintos, con salidas distintas:
 * - dañada → volver a una copia desde Configuración → Copias de seguridad;
 * - restauración sin terminar → esperar: el programa lo reintenta solo (restaurar otra copia no sirve).
 */
export function isDataTrouble(err: unknown): err is ApiError {
  return isDbDamaged(err) || isRestorePending(err)
}
export function isDbDamaged(err: unknown): err is ApiError {
  return err instanceof ApiError && err.code === 'db_damaged'
}
export function isRestorePending(err: unknown): err is ApiError {
  return err instanceof ApiError && err.code === 'restore_pending'
}

/**
 * Encabezado que el servidor exige en todo lo que cambia datos (POST/PUT/DELETE). Un sitio de
 * afuera no lo puede mandar sin permiso del servidor, así que nadie puede borrar o cambiar tus
 * datos desde otra página (ver server/lib/guard.ts).
 */
export const WRITE_HEADERS: Record<string, string> = { 'X-VINOH': '1' }

const NO_CONNECTION =
  'No hay conexión con el sistema. ¿Está abierta la ventana negra del programa? Si la cerraste, volvé a abrir VINOH!.'

/** Mensaje cuando el servidor no mandó uno propio (ej. el programa se cerró y el proxy contesta 502). */
function fallbackError(status: number): string {
  if (status === 502 || status === 503 || status === 504) return NO_CONNECTION
  return `Algo salió mal (código ${status}). Probá de nuevo; si sigue pasando, cerrá y volvé a abrir VINOH!.`
}

export type QueryParams = Record<string, string | number | boolean | null | undefined>

function toQuery(params?: QueryParams): string {
  if (!params) return ''
  const sp = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === '') continue
    sp.set(k, typeof v === 'boolean' ? (v ? '1' : '0') : String(v))
  }
  const s = sp.toString()
  return s ? `?${s}` : ''
}

/** URL completa de la API (útil para descargas). */
export function apiUrl(path: string, params?: QueryParams): string {
  return `/api${path.startsWith('/') ? path : `/${path}`}${toQuery(params)}`
}

async function request<T>(method: string, path: string, body?: unknown, params?: QueryParams): Promise<T> {
  let res: Response
  try {
    const headers: Record<string, string> = method === 'GET' ? {} : { ...WRITE_HEADERS }
    if (body !== undefined) headers['Content-Type'] = 'application/json'
    res = await fetch(apiUrl(path, params), {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    })
  } catch {
    throw new ApiError(0, NO_CONNECTION)
  }
  const text = await res.text()
  let data: unknown = undefined
  if (text) {
    try {
      data = JSON.parse(text)
    } catch {
      data = text
    }
  }
  if (!res.ok) {
    const msg = data && typeof data === 'object' && 'error' in data ? String((data as { error: unknown }).error) : fallbackError(res.status)
    const extra = data && typeof data === 'object' ? (data as { details?: unknown; code?: unknown }) : {}
    throw new ApiError(res.status, msg, extra.details, typeof extra.code === 'string' ? extra.code : undefined)
  }
  return data as T
}

export const api = {
  get: <T>(path: string, params?: QueryParams) => request<T>('GET', path, undefined, params),
  post: <T>(path: string, body?: unknown) => request<T>('POST', path, body ?? {}),
  put: <T>(path: string, body?: unknown) => request<T>('PUT', path, body ?? {}),
  patch: <T>(path: string, body?: unknown) => request<T>('PATCH', path, body ?? {}),
  del: <T>(path: string) => request<T>('DELETE', path),
  /** Sube un archivo crudo (Excel, backup). El servidor lo recibe como body binario. */
  upload: async <T>(path: string, file: File | Blob, params?: QueryParams): Promise<T> => {
    let res: Response
    try {
      res = await fetch(apiUrl(path, params), {
        method: 'POST',
        headers: { ...WRITE_HEADERS, 'Content-Type': 'application/octet-stream' },
        body: file,
      })
    } catch {
      throw new ApiError(0, NO_CONNECTION)
    }
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new ApiError(res.status, data?.error || fallbackError(res.status), data?.details)
    return data as T
  },
}

/** Descarga un archivo (ej: Excel) desde la API sin salir de la página. */
export async function downloadFile(path: string, params?: QueryParams): Promise<void> {
  let res: Response
  try {
    res = await fetch(apiUrl(path, params))
  } catch {
    throw new ApiError(0, NO_CONNECTION)
  }
  if (!res.ok) {
    const data = await res.json().catch(() => ({}))
    throw new ApiError(res.status, data?.error || 'No se pudo generar el archivo.')
  }
  let blob: Blob
  try {
    blob = await res.blob()
  } catch {
    throw new ApiError(0, NO_CONNECTION)
  }
  const cd = res.headers.get('Content-Disposition') || ''
  const match = /filename\*=UTF-8''([^;]+)/.exec(cd) || /filename="?([^";]+)"?/.exec(cd)
  const name = match ? decodeURIComponent(match[1]) : 'vinoh-export.xlsx'
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 2000)
}
