// Un solo VINOH! por carpeta de datos.
//
// Dos programas usando la misma carpeta de datos a la vez se pisan: el segundo, al arrancar, hace la
// limpieza de archivos de trabajo y puede deshacer una restauración que el primero tiene en curso, o
// abrir la base mientras el otro la está cambiando de lugar. Mirar si el puerto contesta no alcanza
// (el primero puede estar ocupado y no contestar a tiempo, o estar en otro puerto). Por eso el
// programa toma un "candado" antes de tocar nada de la carpeta de datos, y lo tiene hasta cerrarse.
//
// El candado es una base SQLite mínima (data/vinoh.lock) con una transacción exclusiva abierta:
// - otro proceso que quiera tomarlo recibe "ocupado" en el acto;
// - si el programa se cierra de golpe o se corta la luz, el sistema operativo lo suelta solo: no
//   quedan candados viejos para limpiar, ni hay que adivinar si otro proceso sigue vivo;
// - funciona igual en Windows, Mac y Linux, sobre el mismo disco donde ya anda la base.
import './quiet'
import { DatabaseSync } from 'node:sqlite'
import fs from 'node:fs'
import path from 'node:path'
import { DATA_DIR, IN_MEMORY } from '../paths'

/** Otro VINOH! (u otra tarea del programa) ya está usando esta carpeta de datos. */
export class DataDirBusyError extends Error {}

export const LOCK_PATH = IN_MEMORY ? '' : path.join(DATA_DIR, 'vinoh.lock')

let held: DatabaseSync | null = null

function tryLock(): DatabaseSync {
  const conn = new DatabaseSync(LOCK_PATH)
  try {
    conn.exec('PRAGMA busy_timeout = 0') // si está tomado, se sabe ya: no se espera
    conn.exec('PRAGMA journal_mode = MEMORY') // sin archivo auxiliar al lado: el candado es un solo archivo vacío
    conn.exec('BEGIN EXCLUSIVE')
    return conn
  } catch (err) {
    try {
      conn.close()
    } catch {
      /* ya estaba cerrada */
    }
    throw err
  }
}

/**
 * Toma el candado de la carpeta de datos (o tira DataDirBusyError si lo tiene otro proceso).
 * Llamarlo dos veces no hace nada la segunda. En modo de prueba (base en memoria) no hay nada que cuidar.
 */
export function acquireDataLock(): void {
  if (IN_MEMORY || held) return
  fs.mkdirSync(DATA_DIR, { recursive: true })
  try {
    held = tryLock()
  } catch (err) {
    const msg = String((err as Error)?.message ?? err)
    if (/locked|busy/i.test(msg)) throw new DataDirBusyError('otro VINOH! está usando esta carpeta de datos')
    if (!/not a database|malformed/i.test(msg)) throw err
    // El archivo del candado no guarda nada: si quedó ilegible, se vacía (vacío es válido). Se vacía
    // y no se borra a propósito: borrarlo y crearlo de nuevo, con dos programas arrancando a la vez,
    // podría dejar a cada uno con "su" candado sobre un archivo distinto.
    fs.truncateSync(LOCK_PATH, 0)
    try {
      held = tryLock()
    } catch (again) {
      if (/locked|busy/i.test(String((again as Error)?.message ?? again))) throw new DataDirBusyError('otro VINOH! está usando esta carpeta de datos')
      throw again
    }
  }
}

/** Suelta el candado (al cerrar el programa lo suelta el sistema solo; esto es para las pruebas). */
export function releaseDataLock(): void {
  const conn = held
  held = null
  try {
    conn?.close()
  } catch {
    /* ya estaba cerrada */
  }
}
