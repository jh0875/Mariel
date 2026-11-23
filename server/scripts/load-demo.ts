// npm run demo → borra los datos y carga los de ejemplo (en la base configurada por VINOH_DATA_DIR o ./data).
import '../lib/quiet'

import fs from 'node:fs'

const { loadDemoData } = await import('../seed/demo')
const { DB_PATH, RecoveryError } = await import('../db')
const { cleanupLeftovers, createBackup } = await import('../lib/backup')
const { acquireDataLock, DataDirBusyError } = await import('../lib/instance-lock')
// Cargar el ejemplo reemplaza todos los datos: no se hace con VINOH! abierto sobre esta misma carpeta.
try {
  acquireDataLock()
} catch (err) {
  if (!(err instanceof DataDirBusyError)) throw err
  console.error('❌ VINOH! está abierto con estos datos. Cerralo (Configuración → «Cerrar VINOH!», o la ventana negra) y volvé a correr esto. Si lo que querés es ver el ejemplo, también se carga desde el programa: Configuración → Tus datos.')
  process.exit(1)
}
// Igual que al abrir el programa: si una restauración quedó sin terminar, primero se acomodan los datos.
try {
  cleanupLeftovers()
} catch (err) {
  if (!(err instanceof RecoveryError)) throw err
  console.error(`❌ Una restauración quedó sin terminar y no se pudo acomodar (${err.message}). Abrí VINOH! normalmente para resolverlo; no cargamos el ejemplo.`)
  process.exit(1)
}
// Cargar el ejemplo reemplaza todo: si ya hay datos, antes se guarda una copia. Si la copia no se
// puede hacer, NO se carga nada (lo mismo que hace el botón «Cargar datos de ejemplo» del programa).
if (fs.existsSync(DB_PATH)) {
  try {
    createBackup('antes-de-demo')
  } catch (err) {
    console.error(`❌ No se pudo guardar una copia de tus datos antes de cargar el ejemplo (${(err as Error).message}). No cambiamos nada.`)
    process.exit(1)
  }
}
const t0 = Date.now()
const counts = loadDemoData()
console.log(`🍷 Datos de ejemplo cargados en ${DB_PATH} (${((Date.now() - t0) / 1000).toFixed(1)} s):`, counts)
