// "Diario" de una restauración de copia: en qué paso quedó, anotado en el disco.
//
// Restaurar una copia cambia archivos de lugar (ver lib/backup.ts → restoreFromFile):
//   1. se anota el diario                 vinoh.db.restore.json
//   2. la base real se aparta             vinoh.db → vinoh.db.previous (su -wal, si tiene, va primero)
//   3. la copia elegida ocupa su lugar    vinoh.db.restoring → vinoh.db
//   4. se abre y se prueba la copia nueva
//   5. el diario deja de estar            ← recién acá la restauración queda CONFIRMADA
//   6. se borra la base anterior          (ya quedó guardada como copia "antes de restaurar")
//
// Por qué un diario: cualquiera de esos pasos puede fallar o cortarse (se va la luz, un antivirus
// u OneDrive tienen un archivo tomado, falta permiso o espacio). Sin una marca en el disco, al
// volver no se podría saber si lo que hay en vinoh.db es la base real o la copia a medio poner, ni
// de cuál de las dos es un archivo -wal (los cambios todavía no volcados al archivo principal:
// aplicado a la base equivocada, la rompe sin avisar).
//
// La regla que da el diario:
// - CON diario, la restauración no está confirmada. Si existe vinoh.db.previous, ESA es la base
//   real y lo que haya en vinoh.db es la copia nueva, que se descarta. Si no existe, la base real
//   nunca dejó su lugar (a lo sumo hay que devolverle su -wal).
// - SIN diario no hay ninguna restauración en curso: una ".previous" junto a vinoh.db es una sobra
//   de una restauración que SÍ terminó, y un ".previous-wal" suelto es basura que no se aplica a nada.
// Mientras quede algo por deshacer, la base no se abre (ver settleBeforeOpen): se reintenta solo
// en cada pedido y al abrir el programa, y recién cuando sale bien se sigue.
//
// Nunca se decide con un "no sé": si no se puede saber si un archivo está (sin permiso, tomado por
// otro programa, una falla del disco) o no se puede leer el diario, no se toma como "no está". Se
// frena y se reintenta: adivinar ahí puede terminar deshaciendo una restauración que sí terminó, o
// confirmando una que no.
//
// Todo esto supone UN solo programa sobre la carpeta de datos: lo garantiza lib/instance-lock.ts.
//
// Este módulo solo mira y mueve archivos: no abre la base (por eso no importa nada de db.ts).
import fs from 'node:fs'
import path from 'node:path'
import { DATA_DIR, DB_PATH, IN_MEMORY } from '../paths'

/**
 * Una restauración quedó sin confirmar y todavía no se pudo deshacer (un archivo tomado, sin
 * permiso, sin espacio…). Mientras tanto NO se abre ni se crea ninguna base: así nunca se usa una
 * vacía, ni la copia a medio poner, en lugar de la real.
 */
export class RecoveryError extends Error {}

/** Donde queda la base real mientras se restaura una copia. */
export const PREVIOUS_PATH = IN_MEMORY ? '' : `${DB_PATH}.previous`
/** El diario de la restauración en curso. */
export const RESTORE_JOURNAL = IN_MEMORY ? '' : `${DB_PATH}.restore.json`

export interface RestoreJournal {
  /** ¿La base real tenía un -wal con contenido cuando se apartó? null = el diario no se pudo leer. */
  hadWal: boolean | null
}

// ───────────────────────── Archivos ─────────────────────────

/** Borra un archivo si se puede (que no exista no es un error). */
export function rm(file: string) {
  try {
    fs.unlinkSync(file)
  } catch {
    /* puede no existir, o estar tomado: quien necesite estar seguro usa mustRemove */
  }
}

const isGone = (err: unknown) => {
  const code = (err as NodeJS.ErrnoException)?.code
  return code === 'ENOENT' || code === 'ENOTDIR'
}
const why = (err: unknown) => (err as NodeJS.ErrnoException)?.code ?? (err as Error)?.message ?? String(err)

/**
 * ¿Está el archivo? Solo "no existe" cuenta como que no: cualquier otro error (sin permiso, tomado
 * por otro programa, falla del disco) se informa, para que quien decide no lo tome por "no está".
 */
export function exists(file: string): boolean {
  try {
    fs.statSync(file)
    return true
  } catch (err) {
    if (isGone(err)) return false
    throw new Error(`no se pudo revisar ${path.basename(file)} (${why(err)})`)
  }
}

/** Tamaño del archivo (0 si no existe). Igual que exists(): un error que no sea "no existe" se informa. */
export function sizeOf(file: string): number {
  try {
    return fs.statSync(file).size
  } catch (err) {
    if (isGone(err)) return 0
    throw new Error(`no se pudo revisar ${path.basename(file)} (${why(err)})`)
  }
}

/** Borra un archivo y comprueba que ya no esté. Si sigue ahí (tomado, sin permiso), tira. */
export function mustRemove(file: string) {
  rm(file)
  if (exists(file)) throw new Error(`no se pudo borrar ${path.basename(file)} (puede tenerlo tomado otro programa)`)
}

/** Tamaño "a ojo" (0 ante cualquier problema): solo para tareas de limpieza, nunca para decidir de quién es un archivo. */
export function safeSize(file: string): number {
  try {
    return fs.statSync(file).size
  } catch {
    return 0
  }
}

/** Asegura que un archivo esté escrito en el disco de verdad (y no solo en la memoria del sistema). */
export function syncFile(file: string) {
  const fd = fs.openSync(file, 'r+')
  try {
    fs.fsyncSync(fd)
  } finally {
    fs.closeSync(fd)
  }
}

/** Lo mismo para una carpeta (que quede anotado un archivo recién creado, movido o borrado). En Windows no se puede: no es grave. */
function syncDir(dir: string) {
  try {
    const fd = fs.openSync(dir, 'r')
    try {
      fs.fsyncSync(fd)
    } finally {
      fs.closeSync(fd)
    }
  } catch {
    /* mejor esfuerzo */
  }
}

// ───────────────────────── El diario ─────────────────────────

export function readRestoreJournal(): RestoreJournal | null {
  if (IN_MEMORY) return null
  let text: string
  try {
    text = fs.readFileSync(RESTORE_JOURNAL, 'utf8')
  } catch (err) {
    if (isGone(err)) return null // no está → no hay diario
    // Está, pero ahora no se puede leer (lo tiene tomado otro programa, falta permiso): no se
    // adivina qué decía. Quien llama frena y reintenta; cuando se pueda leer, se sigue bien.
    throw new Error(`no se pudo leer el diario de la restauración (${why(err)})`)
  }
  try {
    const j = JSON.parse(text) as { had_wal?: unknown } | null
    return { hadWal: typeof j?.had_wal === 'boolean' ? j.had_wal : null }
  } catch {
    return { hadWal: null }
  }
}

/** Anota que empieza una restauración. Se escribe aparte y se renombra: nunca queda a medio escribir. */
export function writeRestoreJournal(j: { hadWal: boolean }) {
  const tmp = `${RESTORE_JOURNAL}.tmp`
  try {
    const fd = fs.openSync(tmp, 'w')
    try {
      fs.writeSync(fd, JSON.stringify({ v: 1, had_wal: j.hadWal, started_at: new Date().toISOString() }))
      fs.fsyncSync(fd)
    } finally {
      fs.closeSync(fd)
    }
    fs.renameSync(tmp, RESTORE_JOURNAL)
  } catch (err) {
    rm(tmp)
    throw err
  }
  syncDir(DATA_DIR)
}

/**
 * Confirma la restauración: el diario deja de estar. Si no se puede, tira: no quedó confirmada.
 *
 * Se hace cambiándole el nombre (y después se borra ese archivo), no borrándolo directamente:
 * - es un solo paso, y falla si el diario ya no está. Que falte quiere decir que otro movió estos
 *   archivos (deshizo la restauración): lo que hay en vinoh.db puede no ser la copia nueva, así que no
 *   se puede decir "listo".
 * - en Windows, un archivo borrado que otro programa todavía tiene abierto queda "borrándose": deja de
 *   poder leerse pero sigue figurando. Con el cambio de nombre, el lugar del diario queda libre ya.
 * Antes se comprueba lo mismo de la base anterior: si no está apartada, no hay nada que confirmar.
 */
export function commitRestore() {
  if (!exists(PREVIOUS_PATH)) throw new Error('la base anterior ya no está donde se apartó (otro programa movió los archivos)')
  const done = `${RESTORE_JOURNAL}.confirmada-${process.pid}-${Date.now()}`
  try {
    fs.renameSync(RESTORE_JOURNAL, done) // ← acá queda confirmada
  } catch (err) {
    throw new Error(isGone(err) ? 'el diario de la restauración ya no está (otro programa movió los archivos)' : `no se pudo confirmar la restauración (${why(err)})`)
  }
  // Que la confirmación quede en el disco: después de decir "listo", un corte de luz no la deshace.
  syncDir(DATA_DIR)
  rm(done)
}

/** Saca de en medio un diario que ya no hace falta (igual que al confirmar: primero el nombre). Mejor esfuerzo. */
function discardJournal() {
  const old = `${RESTORE_JOURNAL}.descartado-${process.pid}-${Date.now()}`
  try {
    fs.renameSync(RESTORE_JOURNAL, old)
  } catch {
    return // no estaba, o ahora no se puede: no molesta (ver resolvePendingRestore)
  }
  rm(old)
}

/** ¿Es un diario que ya se confirmó o se descartó y quedó sin borrar? (Lo usa la limpieza del arranque.) */
export const isRetiredJournal = (name: string) => name.startsWith(`${path.basename(DB_PATH)}.restore.json.`) && /\.(confirmada|descartado)-\d+-\d+$/.test(name)

// ───────────────────────── Qué quedó pendiente ─────────────────────────

/**
 * - 'rollback': hay diario y ".previous" → la base real está apartada; hay que volver a ponerla.
 * - 'return-wal': hay diario, la base real nunca dejó su lugar, pero su -wal sí → hay que devolvérselo.
 * - 'recover-previous': no hay diario ni vinoh.db, pero sí ".previous" (una restauración cortada con
 *   una versión anterior del programa, o alguien movió el archivo a mano) → se vuelve a poner.
 * - 'none': nada pendiente.
 */
export type PendingRestore = 'none' | 'rollback' | 'return-wal' | 'recover-previous'

export function pendingRestore(): PendingRestore {
  if (IN_MEMORY) return 'none'
  const journal = readRestoreJournal()
  const previous = exists(PREVIOUS_PATH)
  if (journal) {
    if (previous) return 'rollback'
    // Solo si la base real tenía -wal: con hadWal=false un ".previous-wal" no es suyo (es una sobra).
    if (journal.hadWal !== false && exists(`${PREVIOUS_PATH}-wal`)) return 'return-wal'
    return 'none'
  }
  return previous && !exists(DB_PATH) ? 'recover-previous' : 'none'
}

/**
 * Vuelve a poner en su lugar la base real que está en ".previous". Se puede cortar en cualquier
 * punto y repetir: cada intento retoma donde quedó el anterior, sin adivinar de quién es cada archivo.
 */
function putPreviousBack(hadWal: boolean | null) {
  const wal = `${DB_PATH}-wal`
  const previousWal = `${PREVIOUS_PATH}-wal`
  // Lo que haya en vinoh.db es la copia nueva sin confirmar. No se borra antes: el último paso la
  // reemplaza con un solo movimiento (o la base real quedó en su lugar, o no cambió nada), así nunca
  // hay un momento sin ninguna base. Hasta que ese paso salga bien, la base no se abre.
  rm(`${DB_PATH}-shm`) // SQLite lo rehace solo
  // 1) El -wal. Nunca se deja uno con contenido junto a una base que no es la suya.
  if (hadWal === true) {
    // El de la base real: o sigue apartado (se devuelve, pisando el de la copia nueva si quedó), o ya
    // se devolvió en un intento anterior (solo así deja de estar apartado: el que está es el suyo).
    if (exists(previousWal)) fs.renameSync(previousWal, wal)
  } else if (hadWal === false) {
    // La base real no tenía -wal: el que haya es de la copia nueva (o una sobra) y no puede quedar
    // con contenido junto a la base real. (Vacío no molesta: SQLite lo toma como "sin cambios".)
    rm(previousWal)
    rm(wal)
    if (sizeOf(wal) > 0) throw new Error(`no se pudo borrar ${path.basename(wal)} (puede tenerlo tomado otro programa)`)
  } else if (exists(previousWal)) {
    // Sin el dato (el diario está pero su contenido no se entiende, o es una restauración de una
    // versión anterior): el ".previous-wal" que está junto a ".previous" es el suyo.
    fs.renameSync(previousWal, wal)
  } else if (sizeOf(wal) > 0) {
    // …y de un -wal suelto no se sabe de quién es: no se aplica ni se borra, se aparta.
    fs.renameSync(wal, `${wal}.huerfano-${Date.now()}`)
  } else {
    rm(wal)
  }
  // 2) Al final, el archivo principal, que reemplaza a la copia nueva. Mientras ".previous" exista,
  //    todavía falta este paso.
  fs.renameSync(PREVIOUS_PATH, DB_PATH)
}

/**
 * Termina de deshacer una restauración que no llegó a confirmarse. Devuelve qué había pendiente.
 * Si no puede (un archivo tomado, sin permiso…), tira y deja todo como para reintentar.
 */
export function resolvePendingRestore(): PendingRestore {
  const state = pendingRestore()
  if (state === 'none') {
    if (!IN_MEMORY) discardJournal() // un diario viejo sin nada pendiente no se necesita
    return state
  }
  const journal = readRestoreJournal()
  if (state === 'return-wal') fs.renameSync(`${PREVIOUS_PATH}-wal`, `${DB_PATH}-wal`)
  else putPreviousBack(journal ? journal.hadWal : null)
  rm(`${PREVIOUS_PATH}-shm`)
  discardJournal() // si no se puede no molesta: sin ".previous" no hay nada pendiente
  console.log('[VINOH] Una restauración había quedado sin confirmar: volvimos a dejar tus datos como estaban.')
  return state
}

// ───────────────────────── Antes de abrir la base ─────────────────────────

let openAllowed = false

/** Solo para restoreFromFile: abrir y probar la copia nueva cuando todavía no está confirmada. */
export function duringRestore<T>(fn: () => T): T {
  openAllowed = true
  try {
    return fn()
  } finally {
    openAllowed = false
  }
}

/**
 * Lo llama la base antes de abrirse (db.ts → openDatabase). Si quedó una restauración sin
 * confirmar, primero se deshace; si no se puede, la base NO se abre (ni se crea una nueva).
 */
export function settleBeforeOpen() {
  if (IN_MEMORY || openAllowed) return
  try {
    // También mirar puede fallar (un archivo que no se deja revisar): eso tampoco es "nada pendiente".
    if (pendingRestore() === 'none') return
    resolvePendingRestore()
  } catch (err) {
    throw new RecoveryError((err as Error).message)
  }
}
