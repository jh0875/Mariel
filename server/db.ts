// Base de datos: un único archivo SQLite en /data/vinoh.db.
// Usamos node:sqlite (viene con Node 22.13+), así no hay que compilar nada al instalar.
import './lib/quiet'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const dataDirEnv = process.env.VINOH_DATA_DIR
export const IN_MEMORY = dataDirEnv === ':memory:'
export const DATA_DIR = IN_MEMORY ? '' : path.resolve(dataDirEnv || path.join(PROJECT_ROOT, 'data'))
export const DB_PATH = IN_MEMORY ? ':memory:' : path.join(DATA_DIR, 'vinoh.db')
export const BACKUP_DIR = IN_MEMORY ? '' : path.join(DATA_DIR, 'backups')

let _db: DatabaseSync | null = null

export function db(): DatabaseSync {
  if (!_db) _db = openDatabase()
  return _db
}

/**
 * Si la base es de una versión anterior del programa, antes de actualizarla se guarda una copia
 * ("antes de actualizar"): si la actualización fallara a mitad de camino, hay vuelta atrás.
 */
/** No se pudo guardar la copia previa a la actualización: los datos están bien, falta lugar o permiso. */
export class UpgradeBackupError extends Error {}

function backupBeforeUpgrade(conn: DatabaseSync) {
  if (IN_MEMORY) return
  const v = Number((conn.prepare('PRAGMA user_version').get() as { user_version: number }).user_version)
  if (v < 1 || v >= MIGRATIONS.length) return
  const d = new Date()
  const p = (n: number, l = 2) => String(n).padStart(l, '0')
  const day = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
  try {
    fs.mkdirSync(BACKUP_DIR, { recursive: true })
    // Si la actualización falla y se reintenta el mismo día, no se repite la copia: alcanza con una
    // por día Y por versión de origen (la versión se lee de la propia copia).
    const already = fs.readdirSync(BACKUP_DIR).some((f) => {
      if (!f.startsWith(`vinoh-antes-de-actualizar-${day}`) || !f.endsWith('.db')) return false
      let c: DatabaseSync | null = null
      try {
        c = new DatabaseSync(path.join(BACKUP_DIR, f), { readOnly: true })
        return Number((c.prepare('PRAGMA user_version').get() as { user_version: number }).user_version) === v
      } catch {
        return false // copia ilegible: no cuenta
      } finally {
        try {
          c?.close()
        } catch {
          /* ya estaba cerrada */
        }
      }
    })
    if (already) return
  } catch (err) {
    throw new UpgradeBackupError((err as Error).message)
  }
  const stamp = `${day}-${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}-${p(d.getMilliseconds(), 3)}`
  const file = path.join(BACKUP_DIR, `vinoh-antes-de-actualizar-${stamp}.db`)
  // Se escribe a un .tmp y se renombra al terminar: si se corta en el medio, nunca queda un .db a
  // medias que parezca "la copia de hoy" (cleanupLeftovers borra los .tmp que hayan quedado).
  const tmp = `${file}.tmp`
  try {
    conn.exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`)
    fs.renameSync(tmp, file)
  } catch (err) {
    for (const ext of ['', '-wal', '-shm', '-journal']) {
      for (const f of [tmp, file]) {
        try {
          fs.unlinkSync(f + ext)
        } catch {
          /* no estaba */
        }
      }
    }
    throw new UpgradeBackupError((err as Error).message)
  }
}

/**
 * Tus datos quedaron "a mitad de una mudanza" (una restauración se cortó) y todavía no se pudieron
 * volver a poner en su lugar. Mientras tanto NO se abre ni se crea ninguna base: así nunca se usa
 * una vacía en lugar de la real. Al cerrar y volver a abrir el programa se reintenta solo.
 */
export class RecoveryError extends Error {}

/** Donde queda la base real mientras se restaura una copia (ver lib/backup.ts → restoreFromFile). */
export const PREVIOUS_PATH = IN_MEMORY ? '' : `${DB_PATH}.previous`

function assertNotMidRestore() {
  if (IN_MEMORY) return
  if (!fs.existsSync(DB_PATH) && fs.existsSync(PREVIOUS_PATH)) {
    throw new RecoveryError('vinoh.db no está y vinoh.db.previous sí (una restauración sin terminar)')
  }
  // La base está, pero su -wal (cambios todavía no volcados al archivo principal) quedó del otro lado.
  if (fs.existsSync(DB_PATH) && !fs.existsSync(PREVIOUS_PATH) && fs.existsSync(`${PREVIOUS_PATH}-wal`) && !fs.existsSync(`${DB_PATH}-wal`)) {
    throw new RecoveryError('una parte de vinoh.db (el archivo -wal) quedó como vinoh.db.previous-wal')
  }
}

function openDatabase(): DatabaseSync {
  assertNotMidRestore()
  if (!IN_MEMORY) fs.mkdirSync(DATA_DIR, { recursive: true })
  const conn = new DatabaseSync(DB_PATH)
  conn.exec('PRAGMA foreign_keys = ON')
  if (!IN_MEMORY) conn.exec('PRAGMA journal_mode = WAL')
  conn.exec('PRAGMA busy_timeout = 5000')
  try {
    backupBeforeUpgrade(conn)
    migrate(conn)
  } catch (err) {
    conn.close() // que no quede el archivo tomado (en Windows no se podría reemplazar)
    throw err
  }
  return conn
}

/** Cierra la conexión (se usa al restaurar un backup y en los tests). */
export function closeDatabase() {
  if (_db) {
    _db.close()
    _db = null
  }
}

/** Abre una base nueva en memoria (para tests). */
export function resetInMemoryDatabase() {
  if (!IN_MEMORY) throw new Error('Solo disponible con VINOH_DATA_DIR=:memory:')
  closeDatabase()
  _db = openDatabase()
}

// ───────────────────────── Helpers de consulta ─────────────────────────

type Param = SQLInputValue | boolean | undefined
export type Params = Param[] | Record<string, Param>

function normalizeValue(v: Param): SQLInputValue {
  if (v === undefined) return null
  if (typeof v === 'boolean') return v ? 1 : 0
  return v
}

function normalize(params?: Params): SQLInputValue[] | Record<string, SQLInputValue>[] {
  if (!params) return []
  if (Array.isArray(params)) return params.map(normalizeValue)
  const out: Record<string, SQLInputValue> = {}
  for (const [k, v] of Object.entries(params)) out[k] = normalizeValue(v)
  return [out]
}

/** Devuelve todas las filas. Params: array (para ?) u objeto (para :nombre). */
export function all<T = Record<string, unknown>>(sql: string, params?: Params): T[] {
  return db()
    .prepare(sql)
    .all(...(normalize(params) as SQLInputValue[]))
    .map((r) => ({ ...r }) as T)
}

/** Devuelve la primera fila o undefined. */
export function get<T = Record<string, unknown>>(sql: string, params?: Params): T | undefined {
  const row = db()
    .prepare(sql)
    .get(...(normalize(params) as SQLInputValue[]))
  return row ? ({ ...row } as T) : undefined
}

/** Ejecuta un INSERT/UPDATE/DELETE. Devuelve { changes, lastInsertRowid }. */
export function run(sql: string, params?: Params): { changes: number; lastInsertRowid: number } {
  const r = db()
    .prepare(sql)
    .run(...(normalize(params) as SQLInputValue[]))
  return { changes: Number(r.changes), lastInsertRowid: Number(r.lastInsertRowid) }
}

/** Valor escalar (primera columna de la primera fila). */
export function scalar<T = number>(sql: string, params?: Params): T {
  const row = get<Record<string, unknown>>(sql, params)
  return (row ? Object.values(row)[0] : null) as T
}

let txDepth = 0

/**
 * Deshace la transacción (o el savepoint) sin tapar el error original. Ojo: conn.isTransaction
 * existe recién desde Node 22.16 (el programa acepta 22.13), así que el ROLLBACK se intenta SIEMPRE
 * salvo que la propiedad diga explícitamente que no hay transacción; si no había, el error se ignora.
 */
export function undoTx(conn: { exec(sql: string): void; isTransaction?: boolean }, depth: number, sp: string) {
  try {
    if (depth === 0) {
      if (conn.isTransaction !== false) conn.exec('ROLLBACK')
    } else {
      conn.exec(`ROLLBACK TO ${sp}; RELEASE ${sp}`)
    }
  } catch {
    /* el error que importa es el de la transacción */
  }
}
/**
 * Ejecuta fn dentro de una transacción: o se guarda todo, o nada.
 * Se puede anidar (usa SAVEPOINT).
 */
export function tx<T>(fn: () => T): T {
  const conn = db()
  // La profundidad se decide al entrar y se restaura siempre al salir (finally): si un COMMIT falla
  // (disco lleno, base ocupada…) el contador no queda desfasado y las próximas transacciones andan.
  const depth = txDepth
  const sp = `sp_${depth}`
  if (depth === 0) conn.exec('BEGIN')
  else conn.exec(`SAVEPOINT ${sp}`)
  txDepth = depth + 1
  try {
    const result = fn()
    if (depth === 0) conn.exec('COMMIT')
    else conn.exec(`RELEASE ${sp}`)
    return result
  } catch (err) {
    undoTx(conn, depth, sp)
    throw err
  } finally {
    txDepth = depth
  }
}

/** Convierte columnas 0/1 a boolean. */
export function withBools<T extends Record<string, unknown>>(row: T, keys: string[]): T {
  const out: Record<string, unknown> = { ...row }
  for (const k of keys) if (k in out) out[k] = !!out[k]
  return out as T
}

// ───────────────────────── Esquema ─────────────────────────

const MIGRATIONS: string[] = [
  // v1: esquema inicial
  `
  CREATE TABLE settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE products (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    winery TEXT,
    varietal TEXT,
    wine_type TEXT NOT NULL DEFAULT 'tinto',
    vintage INTEGER,
    region TEXT,
    size_ml INTEGER NOT NULL DEFAULT 750,
    sku TEXT,
    unit_cost REAL NOT NULL DEFAULT 0,
    price_retail REAL NOT NULL DEFAULT 0,
    price_wholesale REAL NOT NULL DEFAULT 0,
    stock INTEGER NOT NULL DEFAULT 0,
    min_stock INTEGER NOT NULL DEFAULT 6,
    units_per_box INTEGER NOT NULL DEFAULT 6,
    active INTEGER NOT NULL DEFAULT 1,
    notes TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    updated_at TEXT
  );

  CREATE TABLE clients (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'consumidor',
    phone TEXT, email TEXT, tax_id TEXT, address TEXT, city TEXT, notes TEXT,
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
  );

  CREATE TABLE suppliers (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'bodega',
    contact_name TEXT, phone TEXT, email TEXT, tax_id TEXT, address TEXT, notes TEXT,
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
  );

  CREATE TABLE events (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    date TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'degustacion',
    location TEXT,
    attendees INTEGER,
    ticket_price REAL,
    budget REAL,
    notes TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
  );

  CREATE TABLE accounts (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'efectivo',
    initial_balance REAL NOT NULL DEFAULT 0,
    active INTEGER NOT NULL DEFAULT 1,
    notes TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
  );

  CREATE TABLE sales (
    id INTEGER PRIMARY KEY,
    date TEXT NOT NULL,
    client_id INTEGER REFERENCES clients(id) ON DELETE SET NULL,
    channel TEXT NOT NULL DEFAULT 'local',
    price_list TEXT NOT NULL DEFAULT 'minorista',
    payment_method TEXT NOT NULL DEFAULT 'efectivo',
    subtotal REAL NOT NULL DEFAULT 0,
    discount REAL NOT NULL DEFAULT 0,
    shipping REAL NOT NULL DEFAULT 0,
    total REAL NOT NULL DEFAULT 0,
    fee REAL NOT NULL DEFAULT 0,
    due_date TEXT,
    event_id INTEGER REFERENCES events(id) ON DELETE SET NULL,
    notes TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
  );

  CREATE TABLE sale_items (
    id INTEGER PRIMARY KEY,
    sale_id INTEGER NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
    product_id INTEGER REFERENCES products(id),
    description TEXT,
    qty INTEGER NOT NULL,
    unit_price REAL NOT NULL DEFAULT 0,
    unit_cost REAL NOT NULL DEFAULT 0
  );

  CREATE TABLE purchases (
    id INTEGER PRIMARY KEY,
    date TEXT NOT NULL,
    supplier_id INTEGER REFERENCES suppliers(id) ON DELETE SET NULL,
    invoice_number TEXT,
    subtotal REAL NOT NULL DEFAULT 0,
    shipping REAL NOT NULL DEFAULT 0,
    total REAL NOT NULL DEFAULT 0,
    due_date TEXT,
    notes TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
  );

  CREATE TABLE purchase_items (
    id INTEGER PRIMARY KEY,
    purchase_id INTEGER NOT NULL REFERENCES purchases(id) ON DELETE CASCADE,
    product_id INTEGER NOT NULL REFERENCES products(id),
    qty INTEGER NOT NULL,
    unit_cost REAL NOT NULL DEFAULT 0,
    landed_unit_cost REAL NOT NULL DEFAULT 0
  );

  CREATE TABLE stock_movements (
    id INTEGER PRIMARY KEY,
    product_id INTEGER NOT NULL REFERENCES products(id),
    date TEXT NOT NULL,
    kind TEXT NOT NULL,
    qty INTEGER NOT NULL,
    unit_cost REAL NOT NULL DEFAULT 0,
    ref_type TEXT,
    ref_id INTEGER,
    notes TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
  );

  CREATE TABLE recurring_expenses (
    id INTEGER PRIMARY KEY,
    description TEXT NOT NULL,
    category TEXT NOT NULL,
    amount REAL NOT NULL,
    nature TEXT NOT NULL DEFAULT 'fijo',
    day_of_month INTEGER NOT NULL DEFAULT 10,
    account_id INTEGER REFERENCES accounts(id) ON DELETE SET NULL,
    auto_paid INTEGER NOT NULL DEFAULT 0,
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
  );

  CREATE TABLE expenses (
    id INTEGER PRIMARY KEY,
    date TEXT NOT NULL,
    category TEXT NOT NULL,
    description TEXT NOT NULL,
    amount REAL NOT NULL,
    nature TEXT NOT NULL DEFAULT 'variable',
    supplier_id INTEGER REFERENCES suppliers(id) ON DELETE SET NULL,
    due_date TEXT,
    event_id INTEGER REFERENCES events(id) ON DELETE SET NULL,
    recurring_id INTEGER REFERENCES recurring_expenses(id) ON DELETE SET NULL,
    notes TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
  );

  CREATE TABLE payments (
    id INTEGER PRIMARY KEY,
    date TEXT NOT NULL,
    account_id INTEGER NOT NULL REFERENCES accounts(id),
    direction TEXT NOT NULL CHECK (direction IN ('in','out')),
    amount REAL NOT NULL CHECK (amount >= 0),
    ref_type TEXT NOT NULL,
    ref_id INTEGER,
    transfer_id TEXT,
    description TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
  );

  CREATE TABLE goals (
    month TEXT PRIMARY KEY,
    sales_target REAL,
    bottles_target INTEGER,
    expense_budget REAL,
    notes TEXT
  );

  CREATE TABLE inflation (
    month TEXT PRIMARY KEY,
    rate REAL NOT NULL
  );

  CREATE INDEX idx_sales_date ON sales(date);
  CREATE INDEX idx_sales_client ON sales(client_id);
  CREATE INDEX idx_sales_event ON sales(event_id);
  CREATE INDEX idx_sale_items_sale ON sale_items(sale_id);
  CREATE INDEX idx_sale_items_product ON sale_items(product_id);
  CREATE INDEX idx_purchases_date ON purchases(date);
  CREATE INDEX idx_purchases_supplier ON purchases(supplier_id);
  CREATE INDEX idx_purchase_items_purchase ON purchase_items(purchase_id);
  CREATE INDEX idx_expenses_date ON expenses(date);
  CREATE INDEX idx_expenses_event ON expenses(event_id);
  CREATE INDEX idx_movements_product ON stock_movements(product_id, date, id);
  CREATE INDEX idx_movements_ref ON stock_movements(ref_type, ref_id);
  CREATE INDEX idx_movements_date ON stock_movements(date);
  CREATE INDEX idx_payments_ref ON payments(ref_type, ref_id);
  CREATE INDEX idx_payments_account ON payments(account_id, date);
  CREATE INDEX idx_payments_date ON payments(date);
  `,
]

/** Versión del esquema que entiende este programa (= cantidad de migraciones). */
export const SCHEMA_VERSION = MIGRATIONS.length

/** Tablas que tiene que tener una base de VINOH! (las crea la primera migración). */
export const REQUIRED_TABLES = [
  'settings',
  'products',
  'clients',
  'suppliers',
  'events',
  'accounts',
  'sales',
  'sale_items',
  'purchases',
  'purchase_items',
  'stock_movements',
  'recurring_expenses',
  'expenses',
  'payments',
  'goals',
  'inflation',
] as const

/** Aplica las migraciones pendientes a una conexión (también se usa para probar una copia antes de restaurarla). */
export function migrate(conn: DatabaseSync) {
  const row = conn.prepare('PRAGMA user_version').get() as { user_version: number }
  let version = Number(row.user_version)
  while (version < MIGRATIONS.length) {
    conn.exec('BEGIN')
    try {
      conn.exec(MIGRATIONS[version])
      version++
      conn.exec(`PRAGMA user_version = ${version}`)
      conn.exec('COMMIT')
    } catch (err) {
      conn.exec('ROLLBACK')
      throw err
    }
  }
}

/** Tablas con datos del negocio (en orden seguro para borrar). */
export const DATA_TABLES = [
  'payments',
  'stock_movements',
  'sale_items',
  'sales',
  'purchase_items',
  'purchases',
  'expenses',
  'recurring_expenses',
  'events',
  'goals',
  'inflation',
  'products',
  'clients',
  'suppliers',
  'accounts',
] as const
