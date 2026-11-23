// Punto de entrada del servidor. Corre SOLO en esta computadora (127.0.0.1):
// nadie de afuera puede entrar.
import './lib/quiet'
import { exec } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'

// Se importan después de silenciar el aviso de node:sqlite (los import estáticos se resuelven antes).
const { createApp } = await import('./app')
const { autoBackup, cleanupLeftovers, isCorruptError, startAutoBackupTimer } = await import('./lib/backup')
const { PROJECT_ROOT, DB_PATH, DATA_DIR, BACKUP_DIR, IN_MEMORY, RecoveryError, UpgradeBackupError, closeDatabase, db } = await import('./db')
const { ensureBaseData } = await import('./services/setup')
const { acquireDataLock, DataDirBusyError } = await import('./lib/instance-lock')
const { refreshAutostartIfStale } = await import('./lib/autostart')
const { onShutdownRequest } = await import('./lib/lifecycle')

const PORT = Number(process.env.PORT || 3030)
const HOST = '127.0.0.1'
const URL = `http://localhost:${PORT}`
const say = (msg = '') => console.log(msg ? `  ${msg}` : '')
/** Arrancó solo al prender la compu (sin ventana): ver lib/autostart.ts. */
const AUTOSTART = process.env.VINOH_AUTOSTART === '1'
// Códigos de salida que entiende el lanzador (scripts/iniciar.mjs e INICIAR-VINOH-Windows.bat).
// Son números altos a propósito: del 1 al 14 los usa Node para sus propios errores.
/** Este mismo VINOH! ya estaba abierto: no se cerró nada (el lanzador no dice «VINOH! se cerró»). */
const EXIT_ALREADY_OPEN = 80
/** Hay OTRO VINOH! abierto (otra carpeta u otros datos), o estos datos están en uso: este no se abrió. */
const EXIT_NOT_THIS_ONE = 81

function openBrowser(url: string) {
  if (process.env.VINOH_OPEN_BROWSER !== '1') return
  const cmd = process.platform === 'win32' ? `start "" "${url}"` : process.platform === 'darwin' ? `open "${url}"` : `xdg-open "${url}"`
  exec(cmd, { windowsHide: true }, () => {
    /* si no se puede abrir, el usuario usa el link de la consola */
  })
}

interface Running {
  /** Carpeta del programa que está contestando (las versiones anteriores no lo decían). */
  dir?: string
  data_dir?: string | null
}

/**
 * Qué VINOH! contesta en ese puerto (null: ninguno, o no contestó a tiempo).
 * Se pregunta con `node:http` y no con `fetch` a propósito: `fetch` agrega por su cuenta encabezados
 * de navegador (`Sec-Fetch-*`), y la API rechaza los pedidos que dicen venir de otra página (ver
 * lib/guard.ts). Así esta pregunta no depende de qué encabezados decida mandar cada versión de Node.
 */
function whoIsRunning(timeoutMs = 2000): Promise<Running | null> {
  return new Promise((resolve) => {
    // Un solo reloj para todo (conectar, esperar y leer): si no llegó completo a tiempo, no contestó.
    const timer = setTimeout(() => done(null), timeoutMs)
    const done = (value: Running | null) => {
      clearTimeout(timer)
      req.destroy()
      resolve(value)
    }
    const req = http.get({ host: HOST, port: PORT, path: '/api/health', agent: false }, (res) => {
      let text = ''
      res.setEncoding('utf8')
      res.on('data', (chunk: string) => {
        text += chunk
        if (text.length > 64 * 1024) done(null) // un VINOH! contesta unas pocas líneas: esto es otra cosa
      })
      res.on('end', () => {
        try {
          const body = JSON.parse(text) as { app?: string } & Running
          done(body?.app === 'VINOH! Finanzas' ? body : null)
        } catch {
          done(null)
        }
      })
      res.on('error', () => done(null))
    })
    req.on('error', () => done(null))
  })
}

/** Dos rutas, ¿son la misma carpeta? (Sigue los accesos directos; en Windows y Mac las mayúsculas no distinguen.) */
function samePath(a: string, b: string): boolean {
  const norm = (p: string) => {
    let r = path.resolve(p)
    try {
      r = fs.realpathSync(r)
    } catch {
      /* no existe en esta compu: se compara como está escrita */
    }
    return process.platform === 'linux' ? r : r.toLowerCase()
  }
  return norm(a) === norm(b)
}

/** ¿El que contesta es ESTE VINOH! (la misma carpeta del programa y los mismos datos)? */
function isThisOne(r: Running): boolean {
  if (typeof r.dir !== 'string') return true // una versión anterior, que no decía cuál era
  if (!samePath(r.dir, PROJECT_ROOT)) return false
  return typeof r.data_dir === 'string' && !IN_MEMORY ? samePath(r.data_dir, DATA_DIR) : true
}

function alreadyOpen(): never {
  say()
  say(`🍷  VINOH! ya estaba abierto. Te lo abro en el navegador: ${URL}`)
  say('    (Esta ventana se puede cerrar: el programa sigue andando en segundo plano o en otra ventana.)')
  say()
  openBrowser(URL)
  process.exit(EXIT_ALREADY_OPEN)
}

/**
 * En este puerto contesta un VINOH! que no es este (otra copia del programa, u otros datos). Decir
 * "ya estaba abierto" sería engañoso: la persona seguiría cargando ventas en la otra copia sin saberlo.
 */
function otherRunning(r: Running): never {
  say()
  say('⚠️  Ya hay un VINOH! abierto en esta compu, pero es OTRO: no es este.')
  say(`    El que está abierto: ${r.dir}${r.data_dir ? `  (datos: ${r.data_dir})` : ''}`)
  say(`    Este:                ${PROJECT_ROOT}${IN_MEMORY ? '' : `  (datos: ${DATA_DIR})`}`)
  say('    Este NO se abrió. Mientras el otro esté abierto, lo que cargues va a los datos del otro.')
  say(`    Para usar este: abrí ${URL} en el navegador, andá a Configuración → «Cerrar VINOH!» (eso cierra`)
  say('    el otro) y volvé a abrir este. Si el otro arranca solo al prender la compu, después entrá acá a')
  say('    Configuración → Arranque automático y tocá «Actualizar para esta carpeta».')
  say()
  process.exit(EXIT_NOT_THIS_ONE)
}

/** Otro proceso tiene tomados estos datos y no contesta en nuestro puerto. */
function dataInUse(): never {
  say()
  say('⚠️  Ya hay un VINOH! usando estos datos, pero no contestó.')
  say(`    Datos: ${DATA_DIR}`)
  say(`    Puede estar arrancando o haciendo algo largo, o estar abierto en otro puerto (este usa el ${PORT}).`)
  say('    Esperá un minuto y volvé a abrir VINOH!. Si sigue igual, reiniciá la computadora.')
  say()
  process.exit(EXIT_NOT_THIS_ONE)
}

/** La carpeta de datos no existe o no se puede escribir (sin permiso, disco desconectado o lleno). */
function dataDirUnusable(err: Error): never {
  say()
  say('❌  VINOH! no puede usar la carpeta donde se guardan tus datos.')
  say(`    Carpeta: ${DATA_DIR}`)
  say(`    Motivo técnico: ${err.message}`)
  say('    Revisá que el disco esté conectado y con lugar libre, y que esa carpeta se pueda escribir')
  say('    (si la carpeta de VINOH! está en un pendrive, un disco externo o una carpeta de red, que esté conectado).')
  say('    Después volvé a abrir VINOH!. No se tocó ningún dato.')
  say()
  process.exit(1)
}

function whoAnswered(r: Running): never {
  if (isThisOne(r)) alreadyOpen()
  otherRunning(r)
}

// 1) Si ya hay un VINOH! contestando en este puerto, no tocamos nada (ni limpieza ni copias): si es
//    este mismo, solo se abre el navegador; si es otro, se avisa.
const running = await whoIsRunning()
if (running) whoAnswered(running)

// 2) Antes de tocar nada de la carpeta de datos, el candado: un solo VINOH! por carpeta de datos (ver
//    lib/instance-lock.ts). Que el puerto no conteste no alcanza para saber que no hay otro: puede
//    estar arrancando u ocupado. Si el candado lo tiene otro, se lo espera un rato: lo normal es que
//    sea este mismo VINOH! terminando de arrancar (por ejemplo, el que abre solo al prender la compu).
for (let attempt = 0; ; attempt++) {
  try {
    acquireDataLock()
    break
  } catch (err) {
    if (!(err instanceof DataDirBusyError)) dataDirUnusable(err as Error)
  }
  const answered = await whoIsRunning(1000)
  if (answered) whoAnswered(answered)
  if (attempt >= 40) dataInUse()
  if (attempt === 0) say('⏳  Ya hay un VINOH! usando estos datos; esperamos a que conteste…')
  await new Promise((resolve) => setTimeout(resolve, 500))
}

/**
 * Una restauración de copia quedó sin confirmar y todavía no pudimos volver a poner tus datos en su
 * lugar (un archivo tomado, sin permiso, sin espacio). NO se abre ninguna base —sería usar una que no
 * es la tuya, o crear una vacía—, pero el programa arranca igual, en modo limitado: lo reintenta solo
 * (en cada pedido y cada pocos segundos) y la pantalla lo explica. Cerrarse con un aviso en la
 * ventana no sirve cuando VINOH! arranca solo al prender la compu: esa ventana no existe.
 */
let pending: Error | null = null

try {
  cleanupLeftovers()
} catch (err) {
  if (!(err instanceof RecoveryError)) throw err
  pending = err
}

let app: ReturnType<typeof createApp>
/** Los datos están dañados: el programa abre igual, solo para volver a una copia de seguridad. */
let damaged: Error | null = null
try {
  app = createApp({ skipDatabase: pending !== null })
} catch (err) {
  if (err instanceof RecoveryError) {
    pending = err
    app = createApp({ skipDatabase: true })
  } else if (isCorruptError(err)) {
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

if (!damaged && !pending) autoBackup()
startAutoBackupTimer() // si queda abierto varios días, igual hace la copia diaria

// Con una restauración pendiente: además de reintentarlo en cada pedido, se reintenta solo cada pocos
// segundos. Cuando sale, la base queda abierta, se asegura lo básico y se hace la copia del día.
if (pending) {
  const retry = setInterval(() => {
    try {
      db() // vuelve a intentar acomodar los datos; si todavía no se puede, tira RecoveryError
      ensureBaseData()
    } catch (err) {
      if (err instanceof RecoveryError) return // todavía no: se sigue probando
      clearInterval(retry) // ya no es la restauración: es otro problema, y la pantalla lo explica
      say(`⚠️  Tus datos volvieron a su lugar, pero no se pudieron abrir (${(err as Error).message}). Mirá el aviso en la pantalla.`)
      return
    }
    clearInterval(retry)
    pending = null
    say('✅  Listo: tus datos volvieron a su lugar y VINOH! ya funciona normalmente.')
    say()
    autoBackup()
  }, 5000)
  retry.unref()
}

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
  if (pending) {
    say('⚠️  Una restauración de copia quedó sin terminar y hay que volver a acomodar tus datos.')
    say('    Intentamos hacerlo solos y todavía no se pudo (un archivo puede estar tomado por un antivirus u')
    say('    OneDrive, o puede faltar permiso o espacio en el disco).')
    say(`    Motivo técnico: ${pending.message}`)
    say('    Tus datos NO se perdieron: siguen en esta carpeta (no borres ni muevas nada de ahí):')
    say(`    ${DATA_DIR}`)
    say('    VINOH! quedó abierto y lo sigue intentando solo cada pocos segundos: la pantalla avisa mientras tanto')
    say(`    y vuelve a funcionar sola cuando se pueda (${URL}).`)
    say('    Si en unos minutos sigue igual, reiniciá la computadora.')
  } else if (damaged) {
    say('⚠️  No pudimos abrir tus datos: el archivo está dañado.')
    say(`    Motivo técnico: ${damaged.message}`)
    say('    VINOH! se abrió igual, solo para que vuelvas a una copia de seguridad (no hace falta mover archivos a mano):')
    say(`👉  En el navegador (${URL}) andá a Configuración → Copias de seguridad y tocá «Restaurar» en la copia más nueva.`)
    say('    Antes de cambiar nada, el programa guarda aparte los datos dañados, por las dudas.')
    say('    Si no hay ninguna copia que sirva, en esa misma pantalla está «Empezar de cero» (lo dañado también se guarda).')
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
    const answered = await whoIsRunning()
    if (answered) whoAnswered(answered)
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
