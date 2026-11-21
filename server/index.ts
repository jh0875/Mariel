// Punto de entrada del servidor. Corre SOLO en esta computadora (127.0.0.1):
// nadie de afuera puede entrar.
import './lib/quiet'
import { exec } from 'node:child_process'

// Se importan después de silenciar el aviso de node:sqlite (los import estáticos se resuelven antes).
const { createApp } = await import('./app')
const { autoBackup, cleanupLeftovers, isCorruptError, startAutoBackupTimer } = await import('./lib/backup')
const { DB_PATH, DATA_DIR, BACKUP_DIR, RecoveryError, UpgradeBackupError, closeDatabase } = await import('./db')
const { refreshAutostartIfStale } = await import('./lib/autostart')
const { onShutdownRequest } = await import('./lib/lifecycle')

const PORT = Number(process.env.PORT || 3030)
const HOST = '127.0.0.1'
const URL = `http://localhost:${PORT}`
const say = (msg = '') => console.log(msg ? `  ${msg}` : '')
/** Arrancó solo al prender la compu (sin ventana): ver lib/autostart.ts. */
const AUTOSTART = process.env.VINOH_AUTOSTART === '1'
/** Código de salida "ya estaba abierto": el lanzador de Windows lo usa para no decir «VINOH! se cerró». */
const ALREADY_RUNNING_EXIT = 10

function openBrowser(url: string) {
  if (process.env.VINOH_OPEN_BROWSER !== '1') return
  const cmd = process.platform === 'win32' ? `start "" "${url}"` : process.platform === 'darwin' ? `open "${url}"` : `xdg-open "${url}"`
  exec(cmd, { windowsHide: true }, () => {
    /* si no se puede abrir, el usuario usa el link de la consola */
  })
}

/** ¿Lo que está en ese puerto es VINOH!? */
async function isVinohRunning(): Promise<boolean> {
  try {
    const r = await fetch(`http://${HOST}:${PORT}/api/health`, { signal: AbortSignal.timeout(2000) })
    const body = (await r.json()) as { app?: string }
    return body?.app === 'VINOH! Finanzas'
  } catch {
    return false
  }
}

function alreadyOpen() {
  say()
  say(`🍷  VINOH! ya estaba abierto. Te lo abro en el navegador: ${URL}`)
  say('    (Esta ventana se puede cerrar: el programa sigue andando en segundo plano o en otra ventana.)')
  say()
  openBrowser(URL)
  process.exit(ALREADY_RUNNING_EXIT)
}

// Si ya está abierto, no tocamos nada (ni limpieza ni copias): solo abrimos el navegador.
if (await isVinohRunning()) alreadyOpen()

/** Una restauración de copia quedó sin confirmar y no pudimos volver a poner tus datos en su lugar. */
function recoveryFailed(err: Error): never {
  // NO seguimos: arrancar sería usar una base que no es la tuya (o crear una vacía).
  say()
  say('⚠️  Una restauración de copia quedó sin terminar y hay que volver a acomodar tus datos.')
  say('    Intentamos hacerlo solos y no se pudo (un archivo puede estar tomado por un antivirus, OneDrive u otra')
  say('    ventana de VINOH!, o puede faltar permiso o espacio en el disco).')
  say(`    Motivo técnico: ${err.message}`)
  say('    Tus datos NO se perdieron: siguen en esta carpeta (no borres ni muevas nada de ahí):')
  say(`    ${DATA_DIR}`)
  say('    Cerrá todo, esperá un minuto y volvé a abrir VINOH!: lo vamos a intentar de nuevo.')
  say('    Si sigue sin poder, reiniciá la computadora y volvé a abrirlo.')
  say()
  process.exit(1)
}

try {
  cleanupLeftovers()
} catch (err) {
  if (err instanceof RecoveryError) recoveryFailed(err)
  throw err
}

let app: ReturnType<typeof createApp>
/** Los datos están dañados: el programa abre igual, solo para volver a una copia de seguridad. */
let damaged: Error | null = null
try {
  app = createApp()
} catch (err) {
  if (err instanceof RecoveryError) recoveryFailed(err)
  if (isCorruptError(err)) {
    // En vez de pedirle a la persona que mueva archivos a mano (y arriesgar que un archivo viejo
    // quede mezclado con la copia), se restaura desde la pantalla, que hace todos los cuidados.
    damaged = err as Error
    app = createApp({ skipDatabase: true })
  } else if (err instanceof UpgradeBackupError) {
    // La base está bien: lo que falló es la copia previa a actualizarla (disco lleno, sin permiso).
    say()
    say('⚠️  Antes de actualizar tus datos a esta versión del programa queríamos guardar una copia, y no se pudo.')
    say(`    Motivo técnico: ${err.message}`)
    say('    Tus datos están bien y no se tocaron. Liberá espacio en el disco (o revisá que la carpeta')
    say(`    ${BACKUP_DIR} se pueda escribir) y volvé a abrir VINOH!.`)
    say()
    process.exit(1)
  } else {
    // La base no abre y no es porque esté dañada (otro programa la tiene tomada, o es de una versión
    // que no entendemos). En vez de un error técnico, explicamos qué probar.
    say()
    say('❌  No pudimos abrir tus datos.')
    say(`    Archivo: ${DB_PATH}`)
    say(`    Motivo técnico: ${(err as Error).message}`)
    say()
    say('    Primero probá reiniciar la computadora y volver a abrir VINOH! (puede ser otro programa usando el archivo).')
    say('    Si sigue igual, se puede volver a la última copia buena. Tus copias de seguridad están en:')
    say(`    ${BACKUP_DIR}`)
    say('     1. Cerrá esta ventana.')
    say(`     2. En la carpeta ${DATA_DIR} mové a otra carpeta los archivos vinoh.db, vinoh.db-wal y`)
    say('        vinoh.db-shm (los que estén: los tres van juntos, no dejes ninguno).')
    say('     3. Copiá ahí la copia más nueva de la carpeta backups y ponele de nombre vinoh.db.')
    say('     4. Volvé a abrir VINOH!.')
    say()
    process.exit(1)
  }
}

if (!damaged) autoBackup()
startAutoBackupTimer() // si queda abierto varios días, igual hace la copia diaria

const server = app.listen(PORT, HOST)

// «Cerrar VINOH!» desde Configuración: deja de atender, cierra la base (queda todo guardado) y sale.
onShutdownRequest(() => {
  say()
  say('👋  VINOH! se cerró desde la pantalla. Tus datos quedaron guardados.')
  server.close()
  try {
    closeDatabase()
  } finally {
    process.exit(0)
  }
})

server.once('listening', () => {
  say()
  if (damaged) {
    say('⚠️  No pudimos abrir tus datos: el archivo está dañado.')
    say(`    Motivo técnico: ${damaged.message}`)
    say('    VINOH! se abrió igual, solo para que vuelvas a una copia de seguridad (no hace falta mover archivos a mano):')
    say(`👉  En el navegador (${URL}) andá a Configuración → Copias de seguridad y tocá «Restaurar» en la copia más nueva.`)
    say('    Antes de cambiar nada, el programa guarda aparte los datos dañados, por las dudas.')
    say(`💾  Tus copias están en: ${BACKUP_DIR}`)
  } else {
    say(AUTOSTART ? `🍷  VINOH! Finanzas arrancó solo (${new Date().toLocaleString('es-AR')})` : '🍷  VINOH! Finanzas está andando')
    say(`👉  Abrí ${URL} en tu navegador`)
    say(`💾  Tus datos se guardan en: ${DB_PATH}`)
  }
  say(AUTOSTART ? '✋  Para cerrarlo: Configuración → «Cerrar VINOH!».' : '✋  Para cerrar el programa, cerrá esta ventana (o Ctrl + C).')
  say()
  try {
    const note = refreshAutostartIfStale()
    if (note) {
      say(`ℹ️   ${note}`)
      say()
    }
  } catch (err) {
    say(`ℹ️   No pudimos revisar el arranque automático (${(err as Error).message}).`)
  }
  openBrowser(damaged ? `${URL}/configuracion#backups` : URL)
})

server.on('error', async (err: NodeJS.ErrnoException) => {
  say()
  if (err.code === 'EADDRINUSE') {
    if (await isVinohRunning()) alreadyOpen()
    say(`❌  Otro programa está usando el puerto ${PORT}, así que VINOH! no puede arrancar.`)
    say('    Cerrá ese programa y volvé a abrir VINOH!, o reiniciá la computadora.')
    say(`    (Quien sepa de sistemas puede elegir otro puerto con la variable PORT, por ejemplo PORT=3031.)`)
    say()
    process.exit(1)
  }
  say(`❌  VINOH! no pudo arrancar (${err.code ?? 'error'}: ${err.message}).`)
  say('    Probá reiniciar la computadora y volver a abrirlo.')
  say()
  process.exit(1)
})
