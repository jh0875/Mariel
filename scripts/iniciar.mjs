// Arranque "a prueba de todo" para gente que no es de sistemas:
// 1) revisa que Node.js esté instalado y sea nuevo, 2) si VINOH! ya está abierto, solo abre el
// navegador, 3) instala lo necesario la primera vez (o si la carpeta vino de otra computadora),
// 4) prepara la interfaz si hubo cambios, 5) abre el programa en el navegador.
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
process.chdir(root)
const isWin = process.platform === 'win32'
const PORT = Number(process.env.PORT || 3030)
const URL = `http://localhost:${PORT}`
// Códigos de salida que se comparten con server/index.ts y con INICIAR-VINOH-Windows.bat (números
// altos a propósito: del 1 al 14 los usa Node para sus propios errores).
/** Este mismo VINOH! ya estaba abierto: no se cerró nada. */
const EXIT_ALREADY_OPEN = 80
/** Hay OTRO VINOH! abierto (otra carpeta u otros datos), o estos datos están en uso: este no se abrió. */
const EXIT_NOT_THIS_ONE = 81
/** La carpeta de datos de este VINOH! (null: modo de prueba, sin disco). */
const envDataDir = process.env.VINOH_DATA_DIR
const dataDir = envDataDir === ':memory:' ? null : envDataDir ? path.resolve(envDataDir) : path.join(root, 'data')

// Arranque automático (al prender la compu, ver server/lib/autostart.ts): no hay ventana, así que todo
// lo que se mostraría queda anotado en data/arranque-automatico.log. Si no se puede escribir ahí, va a
// la salida normal (en Mac la guarda el sistema en ~/Library/Logs).
// - Se abre para AGREGAR al final: un segundo intento de arranque no pisa lo que anotó el que anda.
// - Tiene tope (LOG_MAX): cuando lo pasa, se vacía. Queda siempre lo último, y nunca llena el disco.
const AUTOSTART = process.env.VINOH_AUTOSTART === '1'
const LOG_MAX = 2 * 1024 * 1024
const logPath = AUTOSTART && dataDir ? path.join(dataDir, 'arranque-automatico.log') : null
let logFd = null
if (logPath) {
  try {
    fs.mkdirSync(dataDir, { recursive: true })
    logFd = fs.openSync(logPath, 'a')
  } catch {
    logFd = null
  }
}
/** Vacía el registro si pasó el tope. (Por ruta y no por el archivo abierto: en Windows, uno abierto para agregar no se deja achicar.) */
function capLog() {
  if (logFd === null) return
  try {
    if (fs.statSync(logPath).size > LOG_MAX) {
      fs.truncateSync(logPath, 0)
      fs.writeSync(logFd, `  (el registro pasó los ${LOG_MAX / 1024 / 1024} MB y se vació para no ocupar lugar; sigue desde acá)\n`)
    }
  } catch {
    /* si no se puede medir o vaciar ahora, se prueba en la próxima vuelta */
  }
}
/** Cómo ven los programas que lanzamos la salida: la ventana, o el archivo del arranque automático. */
const childStdio = logFd === null ? 'inherit' : ['ignore', logFd, logFd]
const say = (msg = '') => {
  const line = `  ${msg}\n`
  if (logFd !== null) fs.writeSync(logFd, line)
  else process.stdout.write(line)
}
if (AUTOSTART) {
  // Sin ventana, un error del propio lanzador no lo vería nadie: que quede anotado.
  process.on('uncaughtException', (err) => {
    try {
      say(`❌  El lanzador de VINOH! falló: ${err?.stack || err}`)
    } finally {
      process.exit(1)
    }
  })
  capLog()
}

say('')
say('🍷  VINOH! Finanzas')
say('──────────────────────────────')
if (AUTOSTART) say(`Arranque automático al iniciar sesión: ${new Date().toLocaleString('es-AR')}`)

// 1) Versión de Node
const [major, minor] = process.versions.node.split('.').map(Number)
if (major < 22 || (major === 22 && minor < 13)) {
  say(`⚠️  Tenés Node.js ${process.versions.node} y hace falta la versión 22.13 o más nueva.`)
  say('    Bajá la versión "LTS" de https://nodejs.org/es/download, instalala y volvé a abrir VINOH!.')
  process.exit(1)
}

function openBrowser(url) {
  const cmd = isWin ? `start "" "${url}"` : process.platform === 'darwin' ? `open "${url}"` : `xdg-open "${url}"`
  spawn(cmd, { shell: true, stdio: 'ignore', detached: true, windowsHide: true }).on('error', () => {}).unref()
}

// 2) ¿Ya hay un VINOH! abierto en este puerto? Si es ESTE (la misma carpeta del programa y los mismos
//    datos), no hace falta instalar ni preparar nada: solo abrimos el navegador. Si es OTRO (otra copia
//    del programa, por ejemplo una carpeta vieja que arranca sola al prender la compu), hay que
//    avisar: decir "ya estaba abierto" haría que se sigan cargando ventas en la copia equivocada.
//    (Que estos datos no los esté usando nadie más lo garantiza después el servidor, con un candado.)
//    Se pregunta con `node:http` y no con `fetch` a propósito: `fetch` agrega por su cuenta encabezados
//    de navegador (`Sec-Fetch-*`) y la API rechaza los pedidos que dicen venir de otra página (ver
//    server/lib/guard.ts). Así esta pregunta no depende de qué mande cada versión de Node.
function whoIsRunning(timeoutMs = 1500) {
  return new Promise((resolve) => {
    // Un solo reloj para todo (conectar, esperar y leer): si no llegó completo a tiempo, no contestó.
    const timer = setTimeout(() => done(null), timeoutMs)
    const done = (value) => {
      clearTimeout(timer)
      req.destroy()
      resolve(value)
    }
    const req = http.get({ host: '127.0.0.1', port: PORT, path: '/api/health', agent: false }, (res) => {
      let text = ''
      res.setEncoding('utf8')
      res.on('data', (chunk) => {
        text += chunk
        if (text.length > 64 * 1024) done(null) // un VINOH! contesta unas pocas líneas: esto es otra cosa
      })
      res.on('end', () => {
        try {
          const body = JSON.parse(text)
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
function samePath(a, b) {
  const norm = (p) => {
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
// El instalador (scripts/instalar.mjs) usa este lanzador solo para instalar y preparar la pantalla:
// no mira si hay otro abierto (eso ya lo resolvió él) y no arranca el programa.
const PREPARE_ONLY = process.env.VINOH_SOLO_PREPARAR === '1'
const running = PREPARE_ONLY ? null : await whoIsRunning()
if (running) {
  // Las versiones anteriores no decían cuál eran (sin `dir`): se las toma como este mismo, igual que antes.
  const sameProgram = typeof running.dir !== 'string' || samePath(running.dir, root)
  const sameData = typeof running.data_dir !== 'string' || dataDir === null || samePath(running.data_dir, dataDir)
  if (sameProgram && sameData) {
    const openIt = process.env.VINOH_OPEN_BROWSER !== '0'
    say(openIt ? `🍷  VINOH! ya estaba abierto. Te lo abro en el navegador: ${URL}` : `🍷  VINOH! ya estaba abierto: ${URL}`)
    say('    (Esta ventana se puede cerrar: el programa sigue andando en segundo plano o en otra ventana.)')
    if (openIt) openBrowser(URL)
    process.exit(EXIT_ALREADY_OPEN)
  }
  say('⚠️  Ya hay un VINOH! abierto en esta compu, pero es OTRO: no es este.')
  say(`    El que está abierto: ${running.dir}${running.data_dir ? `  (datos: ${running.data_dir})` : ''}`)
  say(`    Este:                ${root}${dataDir ? `  (datos: ${dataDir})` : ''}`)
  say('    Este NO se abrió. Mientras el otro esté abierto, lo que cargues va a los datos del otro.')
  say(`    Para usar este: abrí ${URL} en el navegador, andá a Configuración → «Cerrar VINOH!» (eso cierra`)
  say('    el otro) y volvé a abrir este. Si el otro arranca solo al prender la compu, después entrá acá a')
  say('    Configuración → Arranque automático y tocá «Actualizar para esta carpeta».')
  say('')
  process.exit(EXIT_NOT_THIS_ONE)
}

/** Corre un comando mostrando su salida. Devuelve true si terminó bien. */
function run(cmd, args, label) {
  if (label) say(label)
  const r = spawnSync(cmd, args, { stdio: childStdio, shell: isWin })
  return r.status === 0
}

function fail(lines) {
  say('')
  for (const l of lines) say(l)
  say('')
  process.exit(1)
}

// 3) Dependencias
// node_modules tiene programas "nativos" que sirven solo para un sistema (Windows, Mac Intel, Mac M1,
// Linux…). Si la carpeta se copió de otra computadora, hay que reinstalar: lo detectamos con una
// marca propia (.vinoh-platform) y probando que esos programas carguen de verdad.
const nodeModules = path.join(root, 'node_modules')
const lock = path.join(root, 'package-lock.json')
const installedMarker = path.join(nodeModules, '.package-lock.json')
const platformMarker = path.join(nodeModules, '.vinoh-platform')
const platformId = `${process.platform}-${process.arch}-node${process.versions.modules}`

/** Prueba que carguen los módulos nativos que usan el servidor (esbuild) y la interfaz (rolldown, lightningcss, tailwind). */
function probeNative() {
  const probe = `
    const checks = [
      ['esbuild', async () => (await import('esbuild')).transformSync('let a = 1')],
      ['rolldown', async () => { await import('rolldown') }],
      ['lightningcss', async () => { (await import('lightningcss')).transform({ filename: 'a.css', code: Buffer.from('a{color:red}') }) }],
      ['@tailwindcss/oxide', async () => { await import('@tailwindcss/oxide') }],
    ]
    for (const [name, check] of checks) {
      try { await check() } catch (e) { console.error(name + ': ' + String(e && e.message || e).split('\\n')[0]); process.exit(1) }
    }`
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', probe], { cwd: root, encoding: 'utf8' })
  return { ok: r.status === 0, error: (r.stderr || r.stdout || '').trim() }
}

function readMarker() {
  try {
    return fs.readFileSync(platformMarker, 'utf8').trim()
  } catch {
    return null
  }
}

function install(clean, label) {
  if (clean && AUTOSTART) {
    // Al prender la compu no se borra ni se reinstala nada sin que nadie lo vea: puede no haber
    // internet todavía, y un fallo pasajero dejaría el programa sin instalar.
    fail([
      '❌  Hay que volver a instalar lo necesario, y eso no se hace solo al prender la compu.',
      '    Abrí VINOH! con doble clic en el archivo INICIAR: lo hace ahí, a la vista (hace falta internet).',
    ])
  }
  if (clean) {
    say('🧹  Borrando la instalación anterior (era de otra computadora o estaba incompleta)…')
    try {
      fs.rmSync(nodeModules, { recursive: true, force: true })
    } catch (err) {
      fail([
        '❌  No pudimos borrar la carpeta node_modules para reinstalar.',
        `    Detalle: ${err.message}`,
        '    Cerrá VINOH! (y cualquier otra ventana negra), borrá a mano la carpeta "node_modules" de VINOH! y volvé a abrirlo.',
      ])
    }
  }
  const ok = run('npm', ['install', '--no-audit', '--no-fund', '--loglevel=error'], label)
  if (!ok) {
    fail([
      '❌  No se pudo instalar lo necesario.',
      '    Lo más común es que no haya internet (solo hace falta la primera vez o al pasar VINOH! a otra computadora).',
      '    Revisá la conexión y volvé a abrir VINOH!. Si tenés internet y sigue fallando, mandale a quien te ayuda con el sistema lo que se ve arriba.',
    ])
  }
  try {
    fs.writeFileSync(platformMarker, platformId)
  } catch {
    /* sin marca, la próxima vez se prueba de nuevo */
  }
}

const hasModules = fs.existsSync(installedMarker)
const lockChanged = hasModules && fs.existsSync(lock) && fs.statSync(lock).mtimeMs > fs.statSync(installedMarker).mtimeMs + 1000
const marker = hasModules ? readMarker() : null
if (!hasModules) {
  install(false, '📦  Instalando lo necesario (solo la primera vez, puede tardar unos minutos)…')
} else if (marker && marker !== platformId) {
  say(`🔁  Esta carpeta se instaló en otra computadora (${marker}); esta es ${platformId}.`)
  install(true, '📦  Instalando lo necesario para esta computadora (puede tardar unos minutos)…')
} else if (lockChanged) {
  install(false, '📦  Actualizando lo necesario (puede tardar unos minutos)…')
}
{
  // Siempre probamos que lo nativo cargue (es rápido). Si no, reinstalamos de cero una vez.
  const p = probeNative()
  if (!p.ok) {
    say('🔁  Lo instalado no funciona en esta computadora; lo reinstalo.')
    say(`    (Detalle: ${p.error || 'sin detalle'})`)
    install(true, '📦  Instalando lo necesario para esta computadora (puede tardar unos minutos)…')
    const again = probeNative()
    if (!again.ok) {
      fail([
        '❌  Lo instalado sigue sin funcionar en esta computadora.',
        `    Detalle: ${again.error || 'sin detalle'}`,
        '    Probá actualizar Node.js (versión LTS de https://nodejs.org/es/download) y volver a abrir VINOH!.',
      ])
    }
  } else if (!marker) {
    try {
      fs.writeFileSync(platformMarker, platformId)
    } catch {
      /* no pasa nada */
    }
  }
}

// 4) Interfaz compilada al día
function newestMtime(dir) {
  let newest = 0
  if (!fs.existsSync(dir)) return 0
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === 'dist' || entry.name === 'node_modules') continue
      newest = Math.max(newest, newestMtime(full))
    } else newest = Math.max(newest, fs.statSync(full).mtimeMs)
  }
  return newest
}
const distIndex = path.join(root, 'client', 'dist', 'index.html')
const sourcesNewest = Math.max(newestMtime(path.join(root, 'client')), newestMtime(path.join(root, 'shared')))
if (!fs.existsSync(distIndex) || fs.statSync(distIndex).mtimeMs < sourcesNewest) {
  let ok = run('npm', ['run', 'build', '--silent'], '🎨  Preparando la pantalla…')
  if (!ok) {
    // Puede ser una instalación rota: reinstalamos de cero y probamos una vez más.
    say('🔁  No salió; reinstalo lo necesario y pruebo de nuevo…')
    install(true, '📦  Instalando lo necesario (puede tardar unos minutos)…')
    ok = run('npm', ['run', 'build', '--silent'], '🎨  Preparando la pantalla (segundo intento)…')
  }
  if (!ok) {
    fail([
      '❌  No se pudo preparar la pantalla de VINOH!. El error técnico está arriba.',
      '    No es un problema de internet ni de tus datos (tus datos están a salvo en la carpeta data).',
      '    Mandale a quien te ayuda con el sistema una foto de esta ventana.',
    ])
  }
}

if (PREPARE_ONLY) {
  say('✅  Todo instalado y preparado.')
  process.exit(0)
}

// 5) Arrancar (el servidor abre el navegador cuando está listo, una sola vez).
//    VINOH_OPEN_BROWSER=0 lo arranca sin abrir el navegador (pruebas, otra compu en la red local…).
const openIt = process.env.VINOH_OPEN_BROWSER !== '0'
say(openIt ? '🚀  Abriendo VINOH! en tu navegador…' : '🚀  Arrancando VINOH!…')
const tsxCli = path.join(nodeModules, 'tsx', 'dist', 'cli.mjs')
const env = { ...process.env, VINOH_OPEN_BROWSER: openIt ? '1' : '0' }
const child = fs.existsSync(tsxCli)
  ? spawn(process.execPath, [tsxCli, 'server/index.ts'], { stdio: childStdio, env })
  : spawn(isWin ? 'npx.cmd' : 'npx', ['tsx', 'server/index.ts'], { stdio: childStdio, shell: isWin, env })
child.on('exit', (code) => process.exit(code ?? 0))
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => child.kill(sig))
// Mientras el programa anda (pueden ser semanas), se vigila que el registro no pase el tope.
if (logFd !== null) setInterval(capLog, 5000).unref()
