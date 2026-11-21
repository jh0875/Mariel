// Dónde están las cosas en el disco: la carpeta del programa, la de los datos y la de las copias.
// Va en un archivo aparte (y no en db.ts) para que lo puedan usar módulos que NO abren la base,
// como lib/restore-journal.ts, que justamente decide si la base se puede abrir.
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const dataDirEnv = process.env.VINOH_DATA_DIR
/** Modo de prueba: la base vive en memoria y no se toca el disco. */
export const IN_MEMORY = dataDirEnv === ':memory:'
export const DATA_DIR = IN_MEMORY ? '' : path.resolve(dataDirEnv || path.join(PROJECT_ROOT, 'data'))
export const DB_PATH = IN_MEMORY ? ':memory:' : path.join(DATA_DIR, 'vinoh.db')
export const BACKUP_DIR = IN_MEMORY ? '' : path.join(DATA_DIR, 'backups')
