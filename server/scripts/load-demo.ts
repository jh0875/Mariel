// npm run demo → borra los datos y carga los de ejemplo (en la base configurada por VINOH_DATA_DIR o ./data).
import '../lib/quiet'

const { loadDemoData } = await import('../seed/demo')
const { DB_PATH, RecoveryError } = await import('../db')
const { cleanupLeftovers, createBackup } = await import('../lib/backup')
// Igual que al abrir el programa: si una restauración quedó sin terminar, primero se acomodan los datos.
try {
  cleanupLeftovers()
} catch (err) {
  if (!(err instanceof RecoveryError)) throw err
  console.error(`❌ Una restauración quedó sin terminar y no se pudo acomodar (${err.message}). Abrí VINOH! normalmente para resolverlo; no cargamos el ejemplo.`)
  process.exit(1)
}
try {
  createBackup('antes-de-demo')
} catch {
  /* base nueva */
}
const t0 = Date.now()
const counts = loadDemoData()
console.log(`🍷 Datos de ejemplo cargados en ${DB_PATH} (${((Date.now() - t0) / 1000).toFixed(1)} s):`, counts)
