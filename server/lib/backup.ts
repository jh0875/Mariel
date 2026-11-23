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
// más nueva del programa) y se prueba abrirla. La base anterior no se borra hasta que la nueva
// quedó abierta, probada y confirmada; si algo falla antes (o se corta la luz), se vuelve solo a la
// base anterior. Cada paso queda anotado en un "diario" en el disco: ver lib/restore-journal.ts.
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { BACKUP_DIR, DATA_DIR, DB_PATH, IN_MEMORY, REQUIRED_TABLES, SCHEMA_VERSION, closeDatabase, db, isDatabaseOpen, migrate } from '../db'
import { acquireDataLock } from './instance-lock'
import {
  PREVIOUS_PATH,
  RESTORE_JOURNAL,
  RecoveryError,
  commitRestore,
  duringRestore,
  exists,
  isRetiredJournal,
  mustRemove,
  readRestoreJournal,
  resolvePendingRestore,
  rm,
  safeSize,
  sizeOf,
  syncFile,
  writeRestoreJournal,
} from './restore-journal'
import { today, toISODate } from '../../shared/dates'

export { RecoveryError }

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
    // Que la copia esté de verdad en el disco: decir "copia hecha" con un archivo que no está, o
    // vacío, es peor que avisar que no se pudo.
    if (!(sizeOf(file) > 0)) throw new Error('la copia no quedó guardada en el disco')
  } catch (err) {
    // Nunca dejar un archivo vacío o a medias que después aparezca como una copia buena.
    rmDb(file)
    // Una restauración sin terminar de deshacer: no es un problema de la copia (y no se copia nada,
    // porque lo que hay en vinoh.db puede no ser la base real).
    if (err instanceof RecoveryError) throw err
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
  const noCopy = (err: unknown) =>
    new RestoreError(`No pudimos guardar una copia de tus datos actuales antes de restaurar (${(err as Error).message}). No cambiamos nada. Revisá que haya espacio libre en el disco.`)
  let present: boolean
  try {
    present = exists(DB_PATH)
  } catch (err) {
    throw noCopy(err) // no se sabe si hay datos que cuidar: no se sigue sin copia
  }
  if (!present) {
    // No hay archivo que copiar. Pero si alguien lo borró con el programa abierto, en Mac y Linux la
    // conexión abierta todavía tiene los datos: se guardan desde ahí (es la última oportunidad, al
    // restaurar esa conexión se cierra). Si no se pueden guardar, no se sigue: nunca sin copia.
    if (!isDatabaseOpen()) return null
    try {
      return createBackup(label)
    } catch (err) {
      if (err instanceof RecoveryError) throw err
      throw noCopy(err)
    }
  }
  try {
    return createBackup(label)
  } catch (err) {
    if (err instanceof RecoveryError) throw err
    const file = newBackupFile(label)
    try {
      try {
        db().exec('PRAGMA wal_checkpoint(TRUNCATE)')
      } catch {
        /* base rota: copiamos lo que haya */
      }
      fs.copyFileSync(DB_PATH, file)
      if (exists(DB_PATH + '-wal')) fs.copyFileSync(DB_PATH + '-wal', file + '-wal')
      prune()
      return file
    } catch (err) {
      rmDb(file)
      throw noCopy(err)
    }
  }
}

/** ¿Ya hay copia automática de hoy? */
function hasTodaysAuto(): boolean {
  const t = today()
  return fs.readdirSync(BACKUP_DIR).some((f) => f.startsWith(`vinoh-auto-${t}`) && f.endsWith('.db') && safeSize(path.join(BACKUP_DIR, f)) > 0)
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

/** ¿El error es de una base dañada (o de un archivo que ni siquiera es una base)? */
export function isCorruptError(err: unknown): boolean {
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
  if (exists(src + '-wal')) fs.copyFileSync(src + '-wal', dest + '-wal')
}

/**
 * Están vinoh.db Y vinoh.db.previous, y no hay diario de restauración: la restauración se confirmó
 * pero no llegó a borrar la base anterior. La anterior NUNCA se borra sin copia: primero se guarda en
 * backups como "antes de restaurar" y recién después se borra. Si no se puede guardar, se deja donde
 * está. Devuelve true si ya no queda ninguna ".previous".
 */
function archivePrevious(): boolean {
  if (!exists(PREVIOUS_PATH)) return true
  if (!exists(DB_PATH)) return false // eso no es una sobra: es una recuperación pendiente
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
  return !exists(PREVIOUS_PATH)
}

/**
 * Deja libre el lugar donde se aparta la base real. Se llama cuando ya no hay nada pendiente de
 * otra restauración, así que un ".previous-wal" que siga ahí es una sobra: tiene que irse, porque
 * después se confundiría con el de la base que se aparta. Devuelve false si no se pudo.
 */
function clearStash(): boolean {
  rm(PREVIOUS_PATH + '-shm')
  rm(PREVIOUS_PATH + '-wal')
  return !exists(PREVIOUS_PATH) && !exists(PREVIOUS_PATH + '-wal')
}

/** Si quedó una restauración sin confirmar, se termina de deshacer. Si no se puede, RecoveryError. */
function settlePendingRestore() {
  try {
    resolvePendingRestore()
  } catch (err) {
    throw new RecoveryError((err as Error).message)
  }
}

function reopenQuietly() {
  try {
    db()
  } catch {
    /* si la base no abre, el error de quien llama ya lo explica */
  }
}

function closeQuietly() {
  try {
    closeDatabase()
  } catch {
    /* ya estaba cerrada */
  }
}

/** Abre la base que quedó en DB_PATH y la prueba con una consulta real. */
function reopenAndProbe() {
  closeDatabase()
  const conn = db()
  conn.prepare('SELECT COUNT(*) FROM products').get()
  conn.prepare('SELECT COUNT(*) FROM settings').get()
}

/** Restaurar cuando no hay ninguna base que cuidar: la copia va directo a su lugar (sin diario). */
function installOverNothing(staging: string, opts: { afterOpen?: () => void }) {
  try {
    // Sobras sin una base al lado: no son de nadie y no pueden quedar junto a la copia nueva.
    rm(DB_PATH + '-shm')
    rm(DB_PATH + '-wal')
    if (sizeOf(DB_PATH + '-wal') > 0) throw new Error('quedó un -wal suelto que no se pudo borrar')
    fs.renameSync(staging, DB_PATH)
    reopenAndProbe()
    opts.afterOpen?.()
  } catch (err) {
    closeQuietly()
    rmDb(DB_PATH) // antes no había base: se vuelve a eso
    rmDb(staging)
    throw new RestoreError(`No pudimos abrir esa copia (${(err as Error).message}).`)
  }
}

/**
 * Reemplaza la base actual por un backup (archivo .db). Pasos:
 * 1. Copia la elegida a un archivo de trabajo, la revisa y la prepara (si no sirve, no se toca nada).
 * 2. Guarda una copia de la base actual ("antes de restaurar"), aunque esté dañada.
 * 3. Anota el diario, aparta la base actual, pone la copia en su lugar, la abre y la prueba.
 * 4. Recién ahí confirma (borra el diario) y borra la base anterior. Si algo falla antes, o el
 *    programa se corta, se vuelve solo a la base anterior (ver lib/restore-journal.ts).
 */
export function restoreFromFile(sourceFile: string, opts: { afterOpen?: () => void } = {}) {
  if (IN_MEMORY) throw new Error('No hay base en disco')
  acquireDataLock() // un solo programa por carpeta de datos (el servidor ya lo tiene desde que arrancó)
  // Si una restauración anterior quedó sin deshacer, primero se termina eso: no se empieza otra
  // encima (ni se guarda como "tus datos actuales" algo que puede no ser la base real).
  settlePendingRestore()

  // Primero copiamos la copia elegida: al guardar el "antes de restaurar" se borran las copias
  // más viejas, y podría ser justo la que estamos restaurando.
  const staging = DB_PATH + '.restoring'
  try {
    // Sin sobras de un intento anterior (un -wal viejo se aplicaría sobre la copia nueva).
    for (const ext of ['-wal', '-shm', '-journal', '']) mustRemove(staging + ext)
    fs.copyFileSync(sourceFile, staging)
    checkAndPrepareDb(staging)
    if (sizeOf(staging + '-wal') > 0) throw new Error('la copia quedó con cambios sin volcar')
  } catch (err) {
    rmDb(staging)
    if (err instanceof RestoreError) throw err
    throw new RestoreError(`No pudimos leer esa copia (${(err as Error).message}). Tus datos actuales no se tocaron.`)
  }
  try {
    // Que esté escrita en el disco de verdad antes de ocupar el lugar de la base real: si se corta
    // la luz, no puede pasar que la anterior ya se haya borrado y la nueva esté a medio escribir.
    syncFile(staging)
  } catch (err) {
    console.warn('[VINOH] No se pudo asegurar la escritura de la copia en el disco (se sigue igual):', (err as Error).message)
  }

  // El lugar donde se aparta la base real tiene que estar libre. Una ".previous" que sobró de una
  // restauración anterior (que sí terminó) se guarda aparte como copia; un ".previous-wal" suelto se borra.
  let stashFree = false
  try {
    stashFree = archivePrevious() && clearStash()
  } catch (err) {
    console.warn('[VINOH] No se pudo revisar lo que quedó de una restauración anterior:', (err as Error).message)
  }
  if (!stashFree) {
    rmDb(staging)
    throw new RestoreError('Quedó un archivo de una restauración anterior que no pudimos ordenar. No cambiamos nada: cerrá VINOH!, volvé a abrirlo y probá de nuevo.')
  }

  // Después de eso (así la copia "antes de restaurar" más nueva es siempre el estado de ahora).
  try {
    safetyCopy('antes-de-restaurar')
  } catch (err) {
    rmDb(staging)
    throw err
  }

  // Se vuelcan los cambios al archivo principal antes de cerrar: así casi siempre se aparta un solo
  // archivo. (Solo si la base está abierta: abrirla acá, sin archivo, crearía una vacía.)
  if (isDatabaseOpen()) {
    try {
      db().exec('PRAGMA wal_checkpoint(TRUNCATE)')
    } catch {
      /* base dañada: se aparta igual, con su -wal */
    }
  }
  closeQuietly() // si quedara tomada, falla el cambio de lugar y se deshace

  let hadWal: boolean
  try {
    if (!exists(DB_PATH)) {
      installOverNothing(staging, opts) // no hay base que apartar (alguien borró el archivo)
      return
    }
    // ¿La base real se aparta con un -wal? (Queda anotado: es lo que después permite saber de quién es cada -wal.)
    hadWal = sizeOf(DB_PATH + '-wal') > 0
    writeRestoreJournal({ hadWal })
  } catch (err) {
    if (err instanceof RestoreError) throw err // el de installOverNothing, que ya ordenó lo suyo
    rmDb(staging)
    reopenQuietly()
    throw new RestoreError(
      `No pudimos empezar la restauración (${(err as Error).message}). No cambiamos nada. Revisá que la carpeta de datos se pueda escribir y que haya espacio libre en el disco.`,
    )
  }

  try {
    // 1) La base real se aparta: primero su -wal (si tiene) y al final el archivo principal.
    rm(DB_PATH + '-shm') // SQLite lo rehace solo
    if (hadWal) fs.renameSync(DB_PATH + '-wal', PREVIOUS_PATH + '-wal')
    else rm(DB_PATH + '-wal') // vacío o inexistente
    fs.renameSync(DB_PATH, PREVIOUS_PATH)
    // 2) La copia nueva (revisada, cerrada y sin -wal) ocupa su lugar.
    if (sizeOf(DB_PATH + '-wal') > 0) throw new Error('quedó un -wal donde va la copia nueva')
    fs.renameSync(staging, DB_PATH)
    // 3) Se abre, se prueba y corre lo que el programa necesita hacer con la base nueva (ej. asegurar
    //    cuentas y medios de pago). Todavía no está confirmada: por eso se abre con duringRestore.
    duringRestore(() => {
      reopenAndProbe()
      opts.afterOpen?.()
    })
    // 4) Confirmada: desde acá, la base buena es la nueva.
    commitRestore()
  } catch (err) {
    // Algo falló antes de confirmar: se vuelve a dejar la de antes.
    closeQuietly()
    let undone = true
    try {
      // Si el diario desapareció (otro programa "ordenando" la carpeta) pero la base real sigue
      // apartada, se vuelve a anotar: qué hay que deshacer lo sabemos igual, lo acabamos de hacer.
      // Sin diario, la vuelta atrás tomaría la base apartada por una sobra y dejaría la copia nueva.
      if (readRestoreJournal() === null && exists(PREVIOUS_PATH)) writeRestoreJournal({ hadWal })
      resolvePendingRestore()
    } catch {
      undone = false
    }
    rmDb(staging)
    if (!undone) {
      // La base real sigue a salvo (apartada) y el diario sigue ahí: mientras tanto la base no se
      // abre, y se reintenta solo en el próximo pedido y al abrir el programa.
      throw new RestoreError(
        'No pudimos restaurar esa copia y, al volver a dejar tus datos como estaban, no se pudo mover un archivo (puede tenerlo tomado otro programa, o faltar permiso o espacio en el disco). Tus datos están a salvo y VINOH! lo va a volver a intentar solo: esperá un momento y seguí. Si sigue sin poder, cerrá VINOH! y volvé a abrirlo (o reiniciá la compu).',
      )
    }
    reopenQuietly()
    throw new RestoreError(`No pudimos restaurar esa copia, así que volvimos a dejar tus datos como estaban (${(err as Error).message}).`)
  }
  // La base anterior ya no hace falta: quedó guardada como copia "antes de restaurar".
  rmDb(PREVIOUS_PATH)
}

/**
 * ¿La base actual está dañada? (No abre: o directamente no es una base, o alguna parte no se puede
 * leer.) Un problema que no es de daño —sin permiso, el disco que no responde— no cuenta: tira.
 */
function currentDbIsDamaged(): boolean {
  try {
    const conn = db()
    conn.prepare('SELECT COUNT(*) FROM settings').get()
    conn.prepare('SELECT COUNT(*) FROM products').get()
    const check = conn
      .prepare('PRAGMA quick_check(1)')
      .all()
      .map((r) => String(Object.values(r)[0]))
    return !(check.length === 1 && check[0] === 'ok')
  } catch (err) {
    if (err instanceof RecoveryError) throw err
    if (isCorruptError(err)) return true
    throw new RestoreError(`No pudimos leer tus datos, pero no parecen dañados (${(err as Error).message}). No cambiamos nada: cerrá VINOH!, volvé a abrirlo y probá de nuevo.`)
  }
}

/**
 * Empezar de cero cuando los datos están dañados y no hay ninguna copia que sirva. Es la única
 * salida que queda en ese caso, y se hace por el mismo camino que restaurar, con todos sus cuidados:
 * se "restaura" una base nueva y vacía, lo dañado se guarda antes como copia "antes de restaurar"
 * (nunca se borra sin copia) y, si algo falla en el medio, todo vuelve a como estaba.
 * Con datos que se leen bien no hace nada: para eso está «Borrar todo», que pide su propia copia.
 */
export function startFresh(opts: { afterOpen?: () => void } = {}) {
  if (IN_MEMORY) throw new Error('No hay base en disco')
  acquireDataLock()
  settlePendingRestore()
  if (!currentDbIsDamaged()) {
    throw new RestoreError('Tus datos se leen bien, así que no hace falta empezar de cero. (Si lo que querés es borrar todo, eso está en Configuración → Tus datos.)')
  }
  fs.mkdirSync(BACKUP_DIR, { recursive: true })
  const blank = path.join(BACKUP_DIR, `restaurando-vacia-${process.pid}-${Date.now()}.tmp`)
  try {
    let conn: DatabaseSync | null = null
    try {
      conn = new DatabaseSync(blank)
      migrate(conn)
    } catch (err) {
      throw new RestoreError(`No pudimos preparar una base nueva (${(err as Error).message}). No cambiamos nada. Revisá que haya espacio libre en el disco.`)
    } finally {
      try {
        conn?.close()
      } catch {
        /* ya estaba cerrada */
      }
    }
    restoreFromFile(blank, opts)
  } finally {
    rmDb(blank)
  }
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
 * Al arrancar: primero se termina de deshacer una restauración que no llegó a confirmarse, y
 * después se limpian los archivos de trabajo y las copias vacías (de un intento que falló).
 */
export function cleanupLeftovers() {
  if (IN_MEMORY) return
  // Nada de esto se hace sobre los datos de otro VINOH! que esté andando (ver lib/instance-lock.ts):
  // deshacer o "limpiar" una restauración que otro programa tiene en curso le rompería los datos.
  acquireDataLock()
  // 1) Recuperación de datos (NO es limpieza): si una restauración se cortó antes de confirmarse, la
  //    base real vuelve a su lugar. Si no se puede (archivo tomado, sin permiso…), tira RecoveryError:
  //    la base no se abre hasta que se pueda (abrirla sería usar una que no es la real).
  settlePendingRestore()
  // 2) Sin diario y con las dos: sobró la anterior de una restauración que sí terminó. Se guarda
  //    como copia "antes de restaurar" (nunca se borra sin copia).
  try {
    archivePrevious()
  } catch (err) {
    console.warn('[VINOH] No se pudo revisar la base anterior que quedó de una restauración; se deja donde está:', (err as Error).message)
  }
  // 3) Limpieza: si algo no se puede (permisos, carpeta rara), se avisa y se sigue arrancando.
  try {
    cleanupLeftoversUnsafe()
  } catch (err) {
    console.warn('[VINOH] No se pudo hacer la limpieza de archivos temporales:', (err as Error).message)
  }
}

function cleanupLeftoversUnsafe() {
  rmDb(DB_PATH + '.restoring')
  rm(RESTORE_JOURNAL + '.tmp')
  // Diarios ya confirmados o descartados que no llegaron a borrarse (no cuentan como diario).
  for (const f of fs.readdirSync(DATA_DIR)) if (isRetiredJournal(f)) rm(path.join(DATA_DIR, f))
  if (!exists(PREVIOUS_PATH)) {
    // Ya no hay ninguna restauración pendiente: un ".previous-wal" suelto es una sobra y NO se le
    // aplica a ninguna base. El -shm es descartable siempre (SQLite lo rehace).
    rm(PREVIOUS_PATH + '-shm')
    rm(PREVIOUS_PATH + '-wal')
  }
  if (!fs.existsSync(BACKUP_DIR)) return
  for (const f of fs.readdirSync(BACKUP_DIR)) {
    const full = path.join(BACKUP_DIR, f)
    if (
      /^(upload-|restaurando-).*\.tmp(-wal|-shm|-journal)?$/.test(f) ||
      /\.probe-\d+-\d+(-wal|-shm|-journal)?$/.test(f) ||
      /\.db\.tmp(-wal|-shm|-journal)?$/.test(f) // copia "antes de actualizar" cortada a la mitad
    )
      rm(full)
    else if (f.endsWith('.db')) {
      // Una copia vacía (de un intento que falló) se borra. Si no se puede medir, no se toca: ante
      // la duda, una copia nunca se borra.
      let empty = false
      try {
        empty = sizeOf(full) === 0
      } catch {
        /* se deja */
      }
      if (empty) rmDb(full)
    }
  }
}
