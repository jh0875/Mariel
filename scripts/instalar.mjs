// Instalador de VINOH! para gente que no es de sistemas. Lo abren INSTALAR-VINOH-Windows.bat,
// INSTALAR-VINOH-Mac.command o instalar-vinoh-linux.sh (que antes se aseguran de que haya Node.js).
//
// Qué hace, en orden:
// 1. Si hay un VINOH! abierto, lo cierra (tus datos quedan guardados).
// 2. Copia el programa a una carpeta fija: VINOH, dentro de tu carpeta de usuario. Así no queda en
//    Descargas ni con el nombre raro del .zip, y actualizar es repetir lo mismo con la versión nueva:
//    la carpeta data (tus datos y copias) NUNCA se pisa.
// 3. Instala lo necesario y prepara la pantalla (lo hace scripts/iniciar.mjs).
// 4. Deja activado el arranque automático: VINOH! se abre solo cada vez que prenden la compu.
// 5. Pone un acceso «VINOH Finanzas» en el escritorio.
// 6. Lo arranca ya (sin ventana) y lo abre en el navegador.
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const src = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const isWin = process.platform === 'win32'
const isMac = process.platform === 'darwin'
const PORT = 3030
const URL = `http://localhost:${PORT}`
/** Dónde queda instalado. VINOH_INSTALAR_EN solo existe para probar el instalador sin tocar la carpeta real. */
const dest = path.resolve(process.env.VINOH_INSTALAR_EN || path.join(os.homedir(), 'VINOH'))

const say = (msg = '') => console.log(msg ? `  ${msg}` : '')
function fail(lines) {
  say()
  for (const l of lines) say(l)
  say()
  process.exit(1)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

say()
say('🍷  Instalando VINOH! Finanzas')
say('──────────────────────────────')

const [major, minor] = process.versions.node.split('.').map(Number)
if (major < 22 || (major === 22 && minor < 13)) {
  fail([`⚠️  Tenés Node.js ${process.versions.node} y hace falta la versión 22.13 o más nueva.`, '    Bajá la versión "LTS" de https://nodejs.org/es/download, instalala y volvé a abrir el instalador.'])
}

function norm(p) {
  let r = path.resolve(p)
  try {
    r = fs.realpathSync(r)
  } catch {
    /* todavía no existe */
  }
  return process.platform === 'linux' ? r : r.toLowerCase()
}
const samePath = (a, b) => norm(a) === norm(b)

/** Pedido al VINOH! que esté andando en el puerto (sin fetch: ver whoIsRunning en scripts/iniciar.mjs). */
function request(method, route) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => done(null), 3000)
    const done = (v) => {
      clearTimeout(timer)
      req.destroy()
      resolve(v)
    }
    const req = http.request({ host: '127.0.0.1', port: PORT, path: `/api${route}`, method, agent: false, headers: method === 'GET' ? {} : { 'X-VINOH': '1' } }, (res) => {
      let text = ''
      res.setEncoding('utf8')
      res.on('data', (c) => (text += c))
      res.on('end', () => {
        try {
          done({ status: res.statusCode, body: JSON.parse(text) })
        } catch {
          done(null)
        }
      })
      res.on('error', () => done(null))
    })
    req.on('error', () => done(null))
    req.end()
  })
}
async function running() {
  const r = await request('GET', '/health')
  return r?.body?.app === 'VINOH! Finanzas' ? r.body : null
}

// ───────────────── 1) Cerrar el VINOH! que esté abierto ─────────────────
const open = await running()
if (open) {
  say(`⏸️   Cierro el VINOH! que está abierto (${open.dir ?? 'versión anterior'}) para poder instalar. Tus datos quedan guardados.`)
  const r = await request('POST', '/system/shutdown')
  let closed = false
  if (r?.status === 200) {
    for (let i = 0; i < 40 && !closed; i++) {
      await sleep(500)
      closed = !(await running())
    }
  }
  if (!closed) {
    fail([
      '❌  No pude cerrar el VINOH! que está abierto.',
      `    Cerralo vos (en ${URL}: Configuración → «Cerrar VINOH!», o cerrando su ventana negra) y volvé a abrir el instalador.`,
    ])
  }
  await sleep(1000) // que el sistema suelte los archivos
}

// ───────────────── 2) Copiar el programa a la carpeta fija ─────────────────
/** Lo que no se copia: lo que se instala o se arma en cada compu, y los datos (esos no se pisan nunca). */
const SKIP_TOP = new Set(['node_modules', 'data', '.git', '.vite', 'coverage'])

if (samePath(src, dest)) {
  say(`📁  El programa ya está en su carpeta: ${dest}`)
} else {
  if (norm(src).startsWith(norm(dest) + path.sep) || norm(dest).startsWith(norm(src) + path.sep)) {
    fail(['❌  Descomprimí VINOH! en otra carpeta (por ejemplo, en Descargas o en el Escritorio) y volvé a abrir el instalador.', `    No puede estar dentro de ${dest}.`])
  }
  if (fs.existsSync(dest)) {
    // Si ya hay algo con ese nombre y no es VINOH!, no lo tocamos.
    let isVinoh = false
    try {
      isVinoh = JSON.parse(fs.readFileSync(path.join(dest, 'package.json'), 'utf8')).name === 'vinoh-finanzas'
    } catch {
      isVinoh = fs.readdirSync(dest).every((f) => f === 'data' || f === 'node_modules' || f.startsWith('.'))
    }
    if (!isVinoh) fail([`❌  Ya existe una carpeta ${dest} que no es de VINOH!.`, '    Cambiale el nombre (o movela) y volvé a abrir el instalador.'])
  }
  say(fs.existsSync(path.join(dest, 'package.json')) ? `🔁  Actualizo el programa en ${dest} (tus datos no se tocan)…` : `📁  Copio el programa a ${dest}…`)
  try {
    fs.mkdirSync(dest, { recursive: true })
    // Lo del programa que había antes se borra (así no quedan archivos de una versión vieja), salvo
    // node_modules (se reutiliza si sirve) y data (tus datos).
    for (const f of fs.readdirSync(dest)) if (!SKIP_TOP.has(f)) fs.rmSync(path.join(dest, f), { recursive: true, force: true })
    for (const f of fs.readdirSync(src)) {
      if (SKIP_TOP.has(f)) continue
      fs.cpSync(path.join(src, f), path.join(dest, f), {
        recursive: true,
        filter: (p) => !samePath(p, path.join(src, 'client', 'dist')),
      })
    }
  } catch (err) {
    fail(['❌  No pude copiar el programa.', `    Detalle: ${err.message}`, '    Cerrá cualquier ventana de VINOH! y volvé a abrir el instalador.'])
  }
  // Si esta carpeta ya se venía usando (tiene datos) y en la carpeta fija todavía no hay, se llevan.
  const srcDb = path.join(src, 'data', 'vinoh.db')
  const destDb = path.join(dest, 'data', 'vinoh.db')
  if (fs.existsSync(srcDb)) {
    if (!fs.existsSync(destDb)) {
      say('💾  Me llevo también tus datos y tus copias de seguridad…')
      try {
        fs.cpSync(path.join(src, 'data'), path.join(dest, 'data'), { recursive: true, filter: (p) => !/vinoh\.lock$|\.log$/.test(p) })
      } catch (err) {
        fail(['❌  No pude copiar tus datos (siguen intactos donde estaban).', `    Detalle: ${err.message}`])
      }
    } else {
      say(`ℹ️   En ${path.join(dest, 'data')} ya había datos: se usan esos. Los de ${path.join(src, 'data')} no se tocaron.`)
    }
  }
}

// ───────────────── 3) Instalar lo necesario y preparar la pantalla ─────────────────
const prep = spawnSync(process.execPath, [path.join(dest, 'scripts', 'iniciar.mjs')], {
  cwd: dest,
  stdio: 'inherit',
  env: { ...process.env, VINOH_SOLO_PREPARAR: '1', VINOH_AUTOSTART: '' },
})
if (prep.status !== 0) fail(['❌  La instalación no terminó (el motivo está arriba). Revisá la conexión a internet y volvé a abrir el instalador.'])

// ───────────────── 4) Arranque automático ─────────────────
const tsx = path.join(dest, 'node_modules', 'tsx', 'dist', 'cli.mjs')
const auto = spawnSync(process.execPath, [tsx, path.join('server', 'scripts', 'activar-arranque.ts')], { cwd: dest, encoding: 'utf8' })
let autoOk = false
try {
  const r = JSON.parse(String(auto.stdout).trim().split('\n').pop())
  autoOk = r.ok
  if (r.ok) {
    say('🔁  Arranque automático activado: VINOH! se va a abrir solo cada vez que prendan la compu.')
    if (r.warning) say(`    Ojo: ${r.warning}`)
  } else say(`⚠️  No pude activar el arranque automático (${r.error}). Lo podés activar después en Configuración → Arranque automático.`)
} catch {
  say('⚠️  No pude activar el arranque automático. Lo podés activar después en Configuración → Arranque automático.')
}

// ───────────────── 5) Acceso en el escritorio ─────────────────
function desktopDir() {
  if (isWin) {
    const r = spawnSync('powershell', ['-NoProfile', '-Command', "[Environment]::GetFolderPath('Desktop')"], { encoding: 'utf8', windowsHide: true })
    const d = String(r.stdout || '').trim()
    if (d && fs.existsSync(d)) return d
  } else if (!isMac) {
    const r = spawnSync('xdg-user-dir', ['DESKTOP'], { encoding: 'utf8' })
    const d = String(r.stdout || '').trim()
    if (d && d !== os.homedir() && fs.existsSync(d)) return d
  }
  const d = path.join(os.homedir(), 'Desktop')
  return fs.existsSync(d) ? d : null
}
try {
  const desk = desktopDir()
  if (desk) {
    if (isWin) {
      const ps =
        "$s = (New-Object -ComObject WScript.Shell).CreateShortcut($env:VINOH_LNK); $s.TargetPath = $env:VINOH_BAT; $s.WorkingDirectory = $env:VINOH_DIR; $s.WindowStyle = 7; $s.Description = 'Abrir VINOH! Finanzas'; $s.Save()"
      const r = spawnSync('powershell', ['-NoProfile', '-Command', ps], {
        windowsHide: true,
        env: { ...process.env, VINOH_LNK: path.join(desk, 'VINOH Finanzas.lnk'), VINOH_BAT: path.join(dest, 'INICIAR-VINOH-Windows.bat'), VINOH_DIR: dest },
      })
      if (r.status !== 0) throw new Error('powershell')
    } else if (isMac) {
      const file = path.join(desk, 'VINOH Finanzas.command')
      fs.writeFileSync(file, `#!/bin/bash\nexec '${path.join(dest, 'INICIAR-VINOH-Mac.command').replace(/'/g, `'\\''`)}'\n`, { mode: 0o755 })
    } else {
      const file = path.join(desk, 'vinoh-finanzas.desktop')
      const q = (s) => `"${s.replace(/[\\"`$]/g, (c) => `\\${c}`)}"`
      fs.writeFileSync(file, ['[Desktop Entry]', 'Type=Application', 'Name=VINOH! Finanzas', `Exec=${q(path.join(dest, 'iniciar-vinoh-linux.sh'))}`, `Path=${dest}`, 'Terminal=true', ''].join('\n'), { mode: 0o755 })
    }
    say('🖥️   Dejé un acceso «VINOH Finanzas» en el escritorio.')
  }
} catch {
  say('ℹ️   No pude poner el acceso en el escritorio (no es grave): VINOH! se abre en el navegador, en ' + URL)
}

// ───────────────── 6) Arrancarlo ya ─────────────────
say('🚀  Abriendo VINOH!…')
spawn(process.execPath, [path.join(dest, 'scripts', 'iniciar.mjs')], {
  cwd: dest,
  detached: true,
  stdio: 'ignore',
  windowsHide: true,
  // Igual que cuando arranca solo al prender la compu: sin ventana, y lo que pasa queda en data/arranque-automatico.log.
  env: { ...process.env, VINOH_AUTOSTART: '1', VINOH_OPEN_BROWSER: '1', VINOH_SOLO_PREPARAR: '' },
}).unref()
let up = null
for (let i = 0; i < 120 && !up; i++) {
  await sleep(500)
  const r = await running()
  if (r && (typeof r.dir !== 'string' || samePath(r.dir, dest))) up = r
}

say()
if (!up) {
  fail([
    '⚠️  VINOH! quedó instalado, pero no arrancó todavía.',
    `    Probá abrirlo con el acceso «VINOH Finanzas» del escritorio (o con INICIAR, en ${dest}).`,
    `    Lo que pasó quedó anotado en ${path.join(dest, 'data', 'arranque-automatico.log')}.`,
  ])
}
say('✅  ¡Listo! VINOH! Finanzas está instalado y abierto en el navegador.')
say()
say(`    Dirección:        ${URL}  (guardala en favoritos)`)
say(`    Quedó instalado:  ${dest}`)
say(`    Tus datos:        ${path.join(dest, 'data')}`)
if (autoOk) say('    Se abre solo cada vez que prenden la compu. Para abrirlo a mano: el acceso del escritorio.')
say(`    Ya podés borrar la carpeta que descargaste${samePath(src, dest) ? '' : ` (${src})`}: no hace falta más.`)
say('    Para actualizar a una versión nueva: bajala y abrí su instalador, igual que ahora. Tus datos se mantienen.')
say()
