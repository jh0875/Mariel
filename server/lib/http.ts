// Utilidades para las rutas de la API: errores amigables, validación y filtros comunes.
import type { ErrorRequestHandler, Request } from 'express'
import { ZodError, type ZodTypeAny, type z } from 'zod'
import { endOfMonth, startOfMonth, today } from '../../shared/dates'
import { RecoveryError } from '../db'

/** Error con código HTTP y mensaje pensado para mostrarle al usuario. */
export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
    public details?: unknown,
  ) {
    super(message)
  }
}

export const notFound = (what = 'el registro') => new HttpError(404, `No encontramos ${what}. Puede que se haya borrado.`)
export const badRequest = (msg: string, details?: unknown) => new HttpError(400, msg, details)

// Nombres "humanos" de los campos para los mensajes de validación.
const FIELD_LABELS: Record<string, string> = {
  name: 'Nombre',
  date: 'Fecha',
  amount: 'Monto',
  qty: 'Cantidad',
  unit_price: 'Precio',
  unit_cost: 'Costo',
  product_id: 'Vino',
  items: 'Productos',
  category: 'Categoría',
  description: 'Descripción',
  account_id: 'Cuenta',
  to_account_id: 'Cuenta destino',
  from_account_id: 'Cuenta origen',
  price_retail: 'Precio minorista',
  price_wholesale: 'Precio mayorista',
  month: 'Mes',
  rate: 'Inflación',
  percent: 'Porcentaje',
  email: 'Email',
  kind: 'Tipo',
  day_of_month: 'Día del mes',
  winery: 'Bodega',
  varietal: 'Varietal',
  wine_type: 'Tipo',
  vintage: 'Cosecha',
  region: 'Región',
  size_ml: 'Tamaño (ml)',
  sku: 'Código (SKU)',
  min_stock: 'Stock mínimo',
  units_per_box: 'Botellas por caja',
  notes: 'Notas',
  initial_stock: 'Botellas que tenés hoy',
  apply_to: 'Qué precios',
  round_to: 'Redondeo',
  event_id: 'Evento',
  client_id: 'Cliente',
  supplier_id: 'Proveedor',
  channel: 'Canal',
  payment_method: 'Medio de pago',
  price_list: 'Lista de precios',
  discount: 'Descuento',
  shipping: 'Envío / flete',
  fee: 'Comisión',
  due_date: 'Vencimiento',
  invoice_number: 'Nº de factura',
  nature: 'Fijo o variable',
  direction: 'Entra o sale',
  initial_balance: 'Saldo inicial',
  attendees: 'Personas',
  ticket_price: 'Precio de la entrada',
  budget: 'Presupuesto',
  location: 'Lugar',
  sales_target: 'Meta de ventas',
  bottles_target: 'Meta de botellas',
  expense_budget: 'Presupuesto de gastos',
  phone: 'Teléfono',
  tax_id: 'CUIT / DNI',
  address: 'Dirección',
  city: 'Ciudad',
  contact_name: 'Contacto',
  usd_rate: 'Cotización del dólar',
  fee_pct: 'Comisión %',
  target_margin_pct: 'Margen objetivo',
  wholesale_discount_pct: 'Descuento mayorista',
  iva_pct: 'IVA',
  iibb_pct: 'Ingresos Brutos',
  counted: 'Cantidad contada',
}

export function zodMessage(err: ZodError): string {
  const parts = err.issues.slice(0, 4).map((i) => {
    const pathParts = i.path.filter((p) => typeof p === 'string') as string[]
    const field = pathParts.length ? FIELD_LABELS[pathParts[pathParts.length - 1]] || pathParts[pathParts.length - 1] : ''
    const row = i.path.find((p) => typeof p === 'number')
    const where = row != null ? ` (renglón ${Number(row) + 1})` : ''
    return field ? `${field}${where}: ${i.message}` : i.message
  })
  return `Revisá estos datos → ${parts.join(' · ')}`
}

/** Valida el body (u otro objeto) con un esquema zod. Si falla, tira un 400 con mensaje claro. */
export function validate<S extends ZodTypeAny>(schema: S, data: unknown): z.output<S> {
  const r = schema.safeParse(data)
  if (!r.success) throw new HttpError(400, zodMessage(r.error), r.error.issues)
  return r.data
}

/** Lee un :id numérico de la URL. */
export function parseId(value: unknown, what = 'el registro'): number {
  const id = Number(value)
  if (!Number.isInteger(id) || id <= 0) throw notFound(what)
  return id
}

const ISO = /^\d{4}-\d{2}-\d{2}$/
/**
 * Lee ?from=YYYY-MM-DD&to=YYYY-MM-DD. Si no vienen, usa el mes actual.
 * Ambos extremos son inclusivos.
 */
export function parsePeriod(req: Request, defaults?: { from: string; to: string }) {
  const q = req.query as Record<string, string | undefined>
  const t = today()
  const from = q.from && ISO.test(q.from) ? q.from : defaults?.from ?? startOfMonth(t)
  const to = q.to && ISO.test(q.to) ? q.to : defaults?.to ?? endOfMonth(t)
  return from <= to ? { from, to } : { from: to, to: from }
}

/** Lee un parámetro de texto opcional de la query. */
export function qs(req: Request, key: string): string | undefined {
  const v = (req.query as Record<string, unknown>)[key]
  return typeof v === 'string' && v.trim() !== '' ? v.trim() : undefined
}

/** Lee un parámetro numérico opcional de la query. */
export function qn(req: Request, key: string): number | undefined {
  const v = qs(req, key)
  if (v == null) return undefined
  const n = Number(v)
  return Number.isFinite(n) ? n : undefined
}

export const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
  if (err instanceof HttpError) {
    res.status(err.status).json({ error: err.message, details: err.details })
    return
  }
  if (err instanceof ZodError) {
    res.status(400).json({ error: zodMessage(err), details: err.issues })
    return
  }
  if (err instanceof RecoveryError) {
    // Una restauración quedó sin confirmar y todavía no se pudo deshacer: la base no se abre (para no
    // usar una que no es la real). Se reintenta en cada pedido, así que suele resolverse solo.
    logLimited(`pendiente:${err.message}`, '[VINOH] Restauración sin terminar de deshacer:', err.message)
    res.status(503).json({
      code: 'restore_pending',
      error:
        'Tus datos están a salvo, pero una restauración quedó sin terminar y todavía no pudimos volver a acomodarlos. VINOH! lo reintenta solo: esperá un momento y probá de nuevo. Si sigue igual, cerrá VINOH! y volvé a abrirlo (o reiniciá la compu).',
    })
    return
  }
  const msg = String(err?.message || err)
  if (msg.includes('FOREIGN KEY constraint failed')) {
    res.status(409).json({
      error: 'No se puede borrar porque tiene movimientos asociados (ventas, compras, pagos…). Probá desactivarlo en vez de borrarlo.',
    })
    return
  }
  if (/database disk image is malformed|file is not a database|SQLITE_CORRUPT|SQLITE_NOTADB/i.test(msg)) {
    logLimited(`dañada:${msg}`, '[VINOH] La base de datos está dañada:', msg)
    res.status(500).json({
      code: 'db_damaged',
      error:
        'La base de datos está dañada y no se puede leer. Tus copias de seguridad están a salvo: andá a Configuración → Copias de seguridad y restaurá la última copia buena.',
    })
    return
  }
  if (err?.type === 'entity.too.large') {
    res.status(413).json({ error: 'El archivo es demasiado grande. Revisá que sea el correcto (la lista de vinos pesa mucho menos: si tiene fotos u otras hojas, dejá solo la de los vinos).' })
    return
  }
  if (err?.type === 'entity.parse.failed') {
    res.status(400).json({ error: 'Los datos enviados no tienen un formato válido.' })
    return
  }
  // Un pedido mal armado (ej. una dirección con % sueltos, que Express no puede leer) no es una
  // falla del programa: se contesta "pedido inválido" sin anotar nada.
  const status = Number(err?.status ?? err?.statusCode)
  if (status >= 400 && status < 500) {
    res.status(status).json({ error: status === 404 ? 'Eso no existe en el sistema.' : 'El pedido no tiene un formato válido.' })
    return
  }
  logLimited(`inesperado:${msg}`, '[VINOH] Error inesperado:', err)
  res.status(500).json({ error: 'Uy, algo salió mal en el sistema. Probá de nuevo; si sigue pasando, reiniciá el programa.' })
}

/**
 * Anota un error, pero el mismo error como mucho una vez por minuto (después avisa cuántas veces
 * más pasó). Si algo falla en cada pedido —la base dañada, por ejemplo— no tiene sentido repetirlo
 * miles de veces: cuando el programa arranca solo, lo que se anota va a un archivo en el disco.
 */
const LOG_EVERY_MS = 60_000
const recentLogs = new Map<string, { at: number; skipped: number }>()
export function logLimited(key: string, ...args: unknown[]) {
  const now = Date.now()
  const prev = recentLogs.get(key)
  if (prev && now - prev.at < LOG_EVERY_MS) {
    prev.skipped++
    return
  }
  if (recentLogs.size > 200) recentLogs.clear() // tope de memoria: nunca crece sin límite
  recentLogs.set(key, { at: now, skipped: 0 })
  if (prev?.skipped) console.error(...args, `(y ${prev.skipped} ${prev.skipped === 1 ? 'vez' : 'veces'} más desde el aviso anterior)`)
  else console.error(...args)
}

/** Solo para las pruebas: olvidar lo que ya se anotó. */
export function resetLogLimits() {
  recentLogs.clear()
}
