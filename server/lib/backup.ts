// Copias de seguridad.
// - Automática: una por día. Se hace al abrir el programa y, si queda abierto varios días, el
//   servidor revisa cada hora si ya hay copia de hoy (startAutoBackupTimer).
// - Hechas a mano y "de seguridad" (antes de borrar todo, cargar el ejemplo o restaurar).
// Las automáticas y las demás tienen cupos separados (KEEP_AUTO / KEEP_OTHER): hacer muchas copias
// a mano nunca borra las automáticas, y siempre queda la última copia de cada tipo.
// Si algo sale mal, se puede volver a una copia desde Configuración → Copias de seguridad.
//
// Restaurar es seguro: antes de tocar la base que se está usando, la copia elegida se revisa
// (que sea SQLite, que no esté dañada, que tenga las tablas de VINOH! y que no sea de una versión
// más nueva del programa) y se prueba abrirla. Si después del cambio algo falla, se vuelve solo a
// la base anterior.
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { BACKUP_DIR, DB_PATH, IN_MEMORY, PREVIOUS_PATH, RecoveryError, REQUIRED_TABLES, SCHEMA_VERSION, closeDatabase, db, migrate } from '../db'

export { RecoveryError }
import { today, toISODate } from '../../shared/dates'

/** Copias automáticas que se guardan (una por día → un mes). */
export const KEEP_AUTO = 30
/** Copias hechas a mano o de seguridad (antes de borrar, de cargar el ejemplo o de restaurar). */
export const KEEP_OTHER = 30

export interface BackupInfo {
  file: string
  size: number
  created_at: string
}

/** Error de restauración con un mensaje listo para mostrarle a la persona. */
export class RestoreError extends Error {}

function sqlQuote(s: string) {
  return `'${s.replace(/'/g, "''")}'`
}

/** Tipo de copia según el nombre ("vinoh-manual-2026-01-31-10-00-00-123.db" → "manual"). */
export function backupKind(file: string): string {
  const m = /^vinoh-(.+?)-\d{4}-\d{2}-\d{2}-\d{2}-\d{2}-\d{2}(?:-\d{3})?(?:-\d+)?\.db$/.exec(file)
  return m ? m[1] : 'otra'
}

function rm(file: string) {
  try {
    fs.unlinkSync(file)
  } catch {
    /* puede no existir */
  }
}

/**
 * Borra un archivo .db y sus acompañantes de SQLite (-wal, -shm, -journal). Los acompañantes van
 * primero y el principal al final: si se corta en el medio, nunca queda un -wal suelto de una base
 * que ya no está (y que después se podría confundir con el de otra).
 */
function rmDb(file: string) {
  for (const ext of ['-wal', '-shm', '-journal', '']) rm(file + ext)
}

function newBackupFile(label: string): string {
  fs.mkdirSync(BACKUP_DIR, { recursive: true })
  // Fecha y hora LOCAL (así "auto de hoy" coincide con today()), con milisegundos para que
  // dos copias en el mismo segundo no se pisen.
  const d = new Date()
  const p2 = (n: number, l = 2) => String(n).padStart(l, '0')
  const stamp = `${toISODate(d)}-${p2(d.getHours())}-${p2(d.getMinutes())}-${p2(d.getSeconds())}-${p2(d.getMilliseconds(), 3)}`
  let file = path.join(BACKUP_DIR, `vinoh-${label}-${stamp}.db`)
  for (let i = 2; fs.existsSync(file); i++) file = path.join(BACKUP_DIR, `vinoh-${label}-${stamp}-${i}.db`)
  return file
}

/** Crea una copia de la base. Devuelve la ruta del archivo. */
export function createBackup(label = 'manual'): string {
  if (IN_MEMORY) throw new Error('No hay base en disco')
  const file = newBackupFile(label)
  try {
    db().exec(`VACUUM INTO ${sqlQuote(file)}`)
  } catch (err) {
    // Nunca dejar un archivo vacío o a medias que después aparezca como una copia buena.
    rmDb(file)
    throw new RestoreError(
      isCorruptError(err)
        ? 'No se pudo hacer la copia porque la base de datos actual está dañada. Podés volver a una copia anterior desde Configuración → Copias de seguridad.'
        : `No se pudo hacer la copia de seguridad (${(err as Error).message}). Revisá que haya espacio libre en el disco.`,
    )
  }
  prune()
  return file
}

/**
 * Copia de seguridad que no puede fallar por la base dañada: intenta la copia normal y, si la base
 * actual está rota, copia el archivo tal cual (así igual queda "por si te arrepentís").
 */
function safetyCopy(label: string): string | null {
  if (!fs.existsSync(DB_PATH)) return null
  try {
    return createBackup(label)
  } catch {
    const file = newBackupFile(label)
    try {
      try {
        db().exec('PRAGMA wal_checkpoint(TRUNCATE)')
      } catch {
        /* base rota: copiamos lo que haya */
      }
      fs.copyFileSync(DB_PATH, file)
      if (fs.existsSync(DB_PATH + '-wal')) fs.copyFileSync(DB_PATH + '-wal', file + '-wal')
      prune()
      return file
    } catch (err) {
      rmDb(file)
      throw new RestoreError(`No pudimos guardar una copia de tus datos actuales antes de restaurar (${(err as Error).message}). No cambiamos nada. Revisá que haya espacio libre en el disco.`)
    }
  }
}

/** ¿Ya hay copia automática de hoy? */
function hasTodaysAuto(): boolean {
  const t = today()
  return fs.readdirSync(BACKUP_DIR).some((f) => f.startsWith(`vinoh-auto-${t}`) && f.endsWith('.db') && safeSize(path.join(BACKUP_DIR, f)) > 0)
}

function safeSize(file: string): number {
  try {
    return fs.statSync(file).size
  } catch {
    return 0
  }
}

/** Backup automático diario (se llama al arrancar y cada hora mientras el programa está abierto). */
export function autoBackup(): string | null {
  if (IN_MEMORY || !fs.existsSync(DB_PATH)) return null
  try {
    fs.mkdirSync(BACKUP_DIR, { recursive: true })
    if (!hasTodaysAuto()) return createBackup('auto')
  } catch (err) {
    console.warn('[VINOH] No se pudo hacer el backup automático:', (err as Error).message)
  }
  return null
}

/**
 * Mientras el programa está abierto, revisa cada hora si ya se hizo la copia de hoy (muchos dejan la
 * ventana abierta varios días). autoBackup no duplica: hace una sola por día.
 */
export function startAutoBackupTimer(everyMs = 60 * 60 * 1000): NodeJS.Timeout {
  const timer = setInterval(() => autoBackup(), everyMs)
  timer.unref() // no impide que el programa se cierre
  return timer
}

/** Borra las copias más viejas: cupos separados para automáticas y el resto; la última de cada tipo se queda siempre. */
function prune() {
  const files = listBackups()
  const newestOfKind = new Set<string>()
  const seen = new Set<string>()
  for (const f of files) {
    const k = backupKind(f.file)
    if (!seen.has(k)) {
      seen.add(k)
      newestOfKind.add(f.file)
    }
  }
  const autos = files.filter((f) => backupKind(f.file) === 'auto')
  const others = files.filter((f) => backupKind(f.file) !== 'auto')
  const drop = [...autos.slice(KEEP_AUTO), ...others.slice(KEEP_OTHER)].filter((f) => !newestOfKind.has(f.file))
  for (const f of drop) rmDb(path.join(BACKUP_DIR, f.file))
}

/** Copias guardadas, la más nueva primero (no muestra archivos vacíos ni temporales). */
export function listBackups(): BackupInfo[] {
  if (IN_MEMORY || !fs.existsSync(BACKUP_DIR)) return []
  return fs
    .readdirSync(BACKUP_DIR)
    .filter((f) => f.endsWith('.db'))
    .map((file) => {
      const st = fs.statSync(path.join(BACKUP_DIR, file))
      return { file, size: st.size, created_at: st.mtime.toISOString() }
    })
    .filter((b) => b.size > 0)
    .sort((a, b) => b.created_at.localeCompare(a.created_at) || b.file.localeCompare(a.file))
}

export function backupPath(file: string): string {
  const safe = path.basename(file)
  const full = path.join(BACKUP_DIR, safe)
  if (!safe.endsWith('.db') || !fs.existsSync(full)) throw new Error('Backup inexistente')
  return full
}

function isCorruptError(err: unknown): boolean {
  const msg = String((err as Error)?.message ?? err)
  return /malformed|not a database|file is not a database|SQLITE_CORRUPT|SQLITE_NOTADB|disk image/i.test(msg)
}

const BAD_FILE_MSG = 'Ese archivo no es una copia de seguridad de VINOH!. Tiene que ser un archivo que termine en .db (por ejemplo, vinoh-manual-2026-01-31-….db).'
const DAMAGED_MSG =
  'Esa copia está dañada (puede que se haya cortado al copiarla o al bajarla, o que el pendrive tenga un problema), así que no la usamos. Tus datos actuales no se tocaron. Probá con otra copia.'

/**
 * Revisa una base candidata y la deja lista para usar (aplica migraciones si es de una versión
 * anterior). Trabaja SOBRE ESE ARCHIVO, así que pasale una copia. Si algo no va, tira RestoreError
 * con el motivo en castellano.
 */
export function checkAndPrepareDb(file: string) {
  let conn: DatabaseSync | null = null
  try {
    try {
      conn = new DatabaseSync(file)
      conn.prepare('SELECT COUNT(*) FROM sqlite_master').get()
    } catch (err) {
      throw new RestoreError(/not a database|NOTADB/i.test(String((err as Error)?.message)) ? BAD_FILE_MSG : DAMAGED_MSG)
    }
    let check: string[]
    try {
      check = conn
        .prepare('PRAGMA integrity_check(5)')
        .all()
        .map((r) => String(Object.values(r)[0]))
    } catch {
      throw new RestoreError(DAMAGED_MSG)
    }
    if (check.length !== 1 || check[0] !== 'ok') throw new RestoreError(DAMAGED_MSG)

    const tables = new Set(
      conn
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all()
        .map((r) => String(r.name)),
    )
    const missing = REQUIRED_TABLES.filter((t) => !tables.has(t))
    if (missing.length) {
      throw new RestoreError(
        missing.length === REQUIRED_TABLES.length
          ? BAD_FILE_MSG
          : 'Ese archivo no es una copia completa de VINOH! (le faltan partes de la base), así que no lo usamos. Tus datos actuales no se tocaron.',
      )
    }
    // VINOH! no usa triggers ni vistas: si la copia trae alguno, no la hizo el programa.
    const foreign = conn.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type IN ('trigger', 'view')").get() as { n: number }
    if (Number(foreign.n) > 0) {
      throw new RestoreError('Ese archivo tiene partes que VINOH! no crea (fue modificado fuera del programa), así que no lo usamos. Tus datos actuales no se tocaron.')
    }
    const version = Number((conn.prepare('PRAGMA user_version').get() as { user_version: number }).user_version)
    if (version > SCHEMA_VERSION) {
      throw new RestoreError(
        'Esa copia es de una versión más nueva de VINOH! que la que tenés en esta computadora. Actualizá el programa (copiá la versión nueva) y después restaurala. Tus datos actuales no se tocaron.',
      )
    }
    if (version < 1) {
      throw new RestoreError('Ese archivo no tiene la marca de versión de VINOH! (no lo hizo el programa o se modificó a mano), así que no lo usamos. Tus datos actuales no se tocaron.')
    }
    try {
      migrate(conn)
      conn.prepare('SELECT COUNT(*) FROM products').get()
      conn.prepare('SELECT COUNT(*) FROM payments').get()
    } catch {
      throw new RestoreError('No pudimos adaptar esa copia a esta versión del programa, así que no la usamos. Tus datos actuales no se tocaron.')
    }
    try {
      // Que quede como un solo archivo (sin -wal) antes de ponerla en su lugar.
      conn.exec('PRAGMA journal_mode = DELETE')
    } catch {
      /* no es grave */
    }
  } finally {
    try {
      conn?.close()
    } catch {
      /* ya está */
    }
  }
}

/** Verifica que un archivo sea una base de VINOH! sana, sin modificarlo. */
export function isValidVinohDb(file: string): boolean {
  const probe = `${file}.probe-${process.pid}-${Date.now()}`
  try {
    fs.copyFileSync(file, probe)
    checkAndPrepareDb(probe)
    return true
  } catch {
    return false
  } finally {
    rmDb(probe)
  }
}

/**
 * Muda una base CERRADA de lugar. El -shm se borra (SQLite lo rehace solo), el -wal se mueve primero
 * y el archivo principal AL FINAL. Así "el principal ya está en el destino" quiere decir "la mudanza
 * terminó"; si se corta antes, el principal sigue en el origen y un -wal que ya esté en el destino es
 * suyo (por eso, si el origen no tiene -wal, el del destino no se toca). Nunca pisa una base que ya
 * esté en el destino: en ese caso no hace nada y avisa.
 */
function moveDb(from: string, to: string) {
  if (fs.existsSync(to)) throw new Error(`ya existe ${path.basename(to)}`)
  rm(from + '-shm')
  rm(to + '-shm')
  if (fs.existsSync(from + '-wal')) fs.renameSync(from + '-wal', to + '-wal')
  fs.renameSync(from, to)
}

/** Si una mudanza de vinoh.db a ".previous" se cortó después de mover el -wal, lo devuelve. */
function undoPartialMove() {
  const wal = PREVIOUS_PATH + '-wal'
  if (fs.existsSync(DB_PATH) && !fs.existsSync(PREVIOUS_PATH) && fs.existsSync(wal) && !fs.existsSync(DB_PATH + '-wal')) {
    fs.renameSync(wal, DB_PATH + '-wal')
  }
}

/** Copia una base cerrada a `dest` como un solo archivo (y si no se puede leer, el archivo tal cual). */
function copyClosedDb(src: string, dest: string) {
  let conn: DatabaseSync | null = null
  try {
    conn = new DatabaseSync(src)
    conn.exec(`VACUUM INTO ${sqlQuote(dest)}`)
    return
  } catch {
    rmDb(dest) // no se pudo leer como base: va el archivo tal cual
  } finally {
    try {
      conn?.close()
    } catch {
      /* ya estaba cerrada */
    }
  }
  fs.copyFileSync(src, dest)
  if (fs.existsSync(src + '-wal')) fs.copyFileSync(src + '-wal', dest + '-wal')
}

/**
 * Están vinoh.db Y vinoh.db.previous: una restauración llegó a poner la copia nueva pero no a borrar
 * la anterior. La anterior NUNCA se borra sin copia: primero se guarda en backups como "antes de
 * restaurar" y recién después se borra. Si no se puede guardar, se deja donde está.
 * Devuelve true si ya no queda ninguna ".previous".
 */
function archivePrevious(): boolean {
  if (!fs.existsSync(PREVIOUS_PATH)) return true
  if (!fs.existsSync(DB_PATH)) return false // eso no es una sobra: es una recuperación pendiente
  const file = newBackupFile('antes-de-restaurar')
  try {
    copyClosedDb(PREVIOUS_PATH, file)
  } catch (err) {
    rmDb(file)
    console.warn('[VINOH] No se pudo guardar aparte vinoh.db.previous; se deja donde está:', (err as Error).message)
    return false
  }
  rmDb(PREVIOUS_PATH)
  try {
    prune()
  } catch {
    /* ordenar copias viejas puede esperar */
  }
  return !fs.existsSync(PREVIOUS_PATH)
}

/**
 * Deshace una restauración que falló a mitad de camino. Devuelve false si no pudo volver a poner la
 * base real en su lugar (queda a salvo en ".previous" y el próximo arranque lo reintenta).
 */
function rollbackRestore(staging: string): boolean {
  try {
    closeDatabase()
  } catch {
    /* ya estaba cerrada */
  }
  let ok = true
  try {
    if (fs.existsSync(PREVIOUS_PATH)) {
      // La base real ya se había mudado a ".previous": lo que haya en vinoh.db es la copia nueva.
      rmDb(DB_PATH)
      moveDb(PREVIOUS_PATH, DB_PATH)
    } else {
      // La base real nunca dejó su lugar: no se borra nada; solo vuelve su -wal si se había movido.
      undoPartialMove()
    }
  } catch {
    ok = false
  }
  rmDb(staging)
  return ok
}

/** Abre la base que quedó en DB_PATH y la prueba con una consulta real. */
function reopenAndProbe() {
  closeDatabase()
  const conn = db()
  conn.prepare('SELECT COUNT(*) FROM products').get()
  conn.prepare('SELECT COUNT(*) FROM settings').get()
}

/**
 * Reemplaza la base actual por un backup (archivo .db). Pasos:
 * 1. Copia la elegida a un archivo de trabajo, la revisa y la prepara (si no sirve, no se toca nada).
 * 2. Guarda una copia de la base actual ("antes de restaurar"), aunque esté dañada.
 * 3. Cambia los archivos y abre la nueva. Si falla, vuelve sola a la base anterior.
 */
export function restoreFromFile(sourceFile: string, opts: { afterOpen?: () => void } = {}) {
  if (IN_MEMORY) throw new Error('No hay base en disco')
  // Primero copiamos la copia elegida: al guardar el "antes de restaurar" se borran las copias
  // más viejas, y podría ser justo la que estamos restaurando.
  const staging = DB_PATH + '.restoring'
  rmDb(staging)
  try {
    fs.copyFileSync(sourceFile, staging)
    checkAndPrepareDb(staging)
  } catch (err) {
    rmDb(staging)
    if (err instanceof RestoreError) throw err
    throw new RestoreError(`No pudimos leer esa copia (${(err as Error).message}). Tus datos actuales no se tocaron.`)
  }

  try {
    safetyCopy('antes-de-restaurar')
  } catch (err) {
    rmDb(staging)
    throw err
  }

  // Una ".previous" que sobró de una restauración anterior (que sí terminó): se guarda aparte.
  if (!archivePrevious()) {
    rmDb(staging)
    throw new RestoreError('Quedó un archivo de una restauración anterior que no pudimos ordenar. No cambiamos nada: cerrá VINOH!, volvé a abrirlo y probá de nuevo.')
  }

  // Se vuelcan los cambios al archivo principal antes de cerrar: así casi siempre se muda un solo archivo.
  try {
    db().exec('PRAGMA wal_checkpoint(TRUNCATE)')
  } catch {
    /* base dañada: se muda igual, con su -wal */
  }
  closeDatabase()
  try {
    moveDb(DB_PATH, PREVIOUS_PATH)
    moveDb(staging, DB_PATH) // la copia ya revisada (cerrada y sin -wal)
    reopenAndProbe()
    // Lo que el programa necesita hacer con la base nueva (ej. asegurar cuentas y medios de pago):
    // si falla, también se vuelve a la base anterior.
    opts.afterOpen?.()
  } catch (err) {
    // Algo falló con la base nueva: volvemos a dejar la de antes.
    if (!rollbackRestore(staging)) {
      throw new RestoreError(
        'No pudimos abrir esa copia y, al volver a dejar tus datos como estaban, algo tenía el archivo tomado. Tus datos están a salvo: cerrá VINOH! y volvé a abrirlo, que termina de acomodarlos solo.',
      )
    }
    try {
      db()
    } catch {
      /* si la anterior tampoco abre, el error de abajo lo explica */
    }
    throw new RestoreError(`No pudimos abrir esa copia, así que volvimos a dejar tus datos como estaban (${(err as Error).message}).`)
  }
  rmDb(PREVIOUS_PATH)
}

/** Igual que restoreFromFile pero desde un archivo subido (Buffer). */
export function restoreFromBuffer(buf: Buffer, opts: { afterOpen?: () => void } = {}) {
  fs.mkdirSync(BACKUP_DIR, { recursive: true })
  const tmp = path.join(BACKUP_DIR, `upload-${Date.now()}.tmp`)
  fs.writeFileSync(tmp, buf)
  try {
    restoreFromFile(tmp, opts)
  } finally {
    rmDb(tmp)
  }
}

/**
 * Limpieza al arrancar: archivos de trabajo que quedaron de una restauración cortada y copias
 * vacías (de un intento de copia que falló).
 */
export function cleanupLeftovers() {
  if (IN_MEMORY) return
  // 1) Recuperación de datos (NO es limpieza): si el programa se cortó en el medio de una
  //    restauración, la base real puede haber quedado en ".previous" (o solo su -wal). Se vuelve a
  //    poner en su lugar. Si no se puede (archivo tomado, sin permiso…), se corta el arranque.
  try {
    if (fs.existsSync(PREVIOUS_PATH) && !fs.existsSync(DB_PATH)) moveDb(PREVIOUS_PATH, DB_PATH)
    undoPartialMove()
  } catch (err) {
    throw new RecoveryError((err as Error).message)
  }
  // 2) Si quedaron las dos, la anterior se guarda como copia "antes de restaurar" (nunca se borra sin copia).
  archivePrevious()
  // 3) Limpieza: si algo no se puede (permisos, carpeta rara), se avisa y se sigue arrancando.
  try {
    cleanupLeftoversUnsafe()
  } catch (err) {
    console.warn('[VINOH] No se pudo hacer la limpieza de archivos temporales:', (err as Error).message)
  }
}

function cleanupLeftoversUnsafe() {
  rmDb(DB_PATH + '.restoring')
  if (!fs.existsSync(PREVIOUS_PATH)) rm(PREVIOUS_PATH + '-shm') // descartable: SQLite lo rehace
  if (!fs.existsSync(BACKUP_DIR)) return
  for (const f of fs.readdirSync(BACKUP_DIR)) {
    const full = path.join(BACKUP_DIR, f)
    if (
      /^(upload-|restaurando-).*\.tmp(-wal|-shm|-journal)?$/.test(f) ||
      /\.probe-\d+-\d+(-wal|-shm|-journal)?$/.test(f) ||
      /\.db\.tmp(-wal|-shm|-journal)?$/.test(f) // copia "antes de actualizar" cortada a la mitad
    )
      rm(full)
    else if (f.endsWith('.db') && safeSize(full) === 0) rmDb(full)
  }
}
