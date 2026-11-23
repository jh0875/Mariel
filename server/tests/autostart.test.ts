// Arranque automático al prender la compu (lib/autostart.ts) y «Cerrar VINOH!» (lib/lifecycle.ts).
// Nunca se toca el inicio real de la computadora: VINOH_AUTOSTART_DIR apunta a una carpeta temporal y
// VINOH_AUTOSTART_PLATFORM elige qué sistema simular.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { PROJECT_ROOT } from '../db'
import { _formats, autostartStatus, refreshAutostartIfStale, setAutostart } from '../lib/autostart'
import { onShutdownRequest } from '../lib/lifecycle'
import { startTestServer, type TestServer } from './helpers'

let t: TestServer
/** Carpeta propia de cada prueba; adentro, `dir` hace de carpeta de inicio de sesión. */
let base = ''
let dir = ''
const SCRIPT = path.join(PROJECT_ROOT, 'scripts', 'iniciar.mjs')

function simulate(platform: 'win32' | 'darwin' | 'linux' | 'aix', opts: { vbs?: boolean } = {}) {
  process.env.VINOH_AUTOSTART_PLATFORM = platform
  process.env.VINOH_AUTOSTART_DIR = dir
  if (opts.vbs === false) process.env.VINOH_AUTOSTART_VBS = '0'
  else delete process.env.VINOH_AUTOSTART_VBS
}
const files = () => (fs.existsSync(dir) ? fs.readdirSync(dir).sort() : [])

beforeEach(async () => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), 'vinoh-autostart-'))
  dir = path.join(base, 'Inicio')
  t = await startTestServer()
})
afterEach(async () => {
  delete process.env.VINOH_AUTOSTART_PLATFORM
  delete process.env.VINOH_AUTOSTART_DIR
  delete process.env.VINOH_AUTOSTART_VBS
  onShutdownRequest(null)
  await t.close()
  fs.rmSync(base, { recursive: true, force: true })
})

describe('Sin carpeta de prueba (modo de prueba en memoria)', () => {
  it('no se puede activar y no escribe nada en la compu', async () => {
    const r = await t.get('/system/autostart')
    expect(r.status).toBe(200)
    expect(r.body.supported).toBe(false)
    expect(r.body.reason).toMatch(/modo de prueba/)
    const put = await t.put('/system/autostart', { enabled: true })
    expect(put.status).toBe(409)
    expect(put.body.error).toMatch(/modo de prueba/)
  })

  it('en un sistema que no conoce, explica que no está disponible', async () => {
    simulate('aix')
    const r = await t.get('/system/autostart')
    expect(r.body.supported).toBe(false)
    expect(r.body.reason).toMatch(/no está disponible/)
  })
})

describe('Linux (~/.config/autostart)', () => {
  it('activa, cambia "abrir el navegador", detecta otra carpeta y desactiva', async () => {
    simulate('linux')
    expect((await t.get('/system/autostart')).body).toMatchObject({ supported: true, enabled: false, open_browser: true })

    const on = await t.put('/system/autostart', { enabled: true, open_browser: true })
    expect(on.status).toBe(200)
    expect(on.body).toMatchObject({ enabled: true, open_browser: true, outdated: false, target_dir: PROJECT_ROOT, current_dir: PROJECT_ROOT })
    expect(files()).toEqual(['vinoh-finanzas.desktop'])
    const content = fs.readFileSync(path.join(dir, 'vinoh-finanzas.desktop'), 'utf8')
    expect(content).toMatch(/^\[Desktop Entry\]/)
    expect(content).toContain('"VINOH_AUTOSTART=1" "VINOH_OPEN_BROWSER=1"')
    expect(content).toContain(`Path=${PROJECT_ROOT}`)
    expect(_formats.parseDesktop(content)).toEqual({
      dir: PROJECT_ROOT,
      node: expect.any(String),
      env: [
        ['VINOH_AUTOSTART', '1'],
        ['VINOH_OPEN_BROWSER', '1'],
      ],
    })
    // El temporal no queda ni en la carpeta de inicio ni al lado.
    expect(fs.readdirSync(base)).toEqual(['Inicio'])

    const quiet = await t.put('/system/autostart', { enabled: true, open_browser: false })
    expect(quiet.body).toMatchObject({ enabled: true, open_browser: false, outdated: false })
    expect(fs.readFileSync(path.join(dir, 'vinoh-finanzas.desktop'), 'utf8')).toContain('"VINOH_OPEN_BROWSER=0"')

    expect(quiet.body.other_folder).toBe(false)

    // El arranque es de OTRA copia de VINOH! (otra carpeta): se avisa, y desde esta no se pisa sin confirmar.
    const other = content.replace(`Path=${PROJECT_ROOT}`, 'Path=/otra/carpeta')
    fs.writeFileSync(path.join(dir, 'vinoh-finanzas.desktop'), other)
    expect((await t.get('/system/autostart')).body).toMatchObject({ enabled: true, outdated: true, target_dir: '/otra/carpeta', other_folder: true })
    const silent = await t.put('/system/autostart', { enabled: true, open_browser: false })
    expect(silent.status).toBe(409)
    expect(silent.body.error).toMatch(/otra carpeta \(\/otra\/carpeta\)/)
    expect(fs.readFileSync(path.join(dir, 'vinoh-finanzas.desktop'), 'utf8')).toBe(other)
    // Con la confirmación («Actualizar para esta carpeta») sí.
    const taken = await t.put('/system/autostart', { enabled: true, open_browser: false, take_over: true })
    expect(taken.status).toBe(200)
    expect(taken.body).toMatchObject({ enabled: true, outdated: false, other_folder: false, target_dir: PROJECT_ROOT, open_browser: false })

    const off = await t.put('/system/autostart', { enabled: false })
    expect(off.body).toMatchObject({ enabled: false })
    expect(files()).toEqual([])
    // Desactivar dos veces no es un error.
    expect((await t.put('/system/autostart', { enabled: false })).status).toBe(200)
  })

  it('si el archivo se borra a mano, la pantalla muestra "desactivado"', async () => {
    simulate('linux')
    await t.put('/system/autostart', { enabled: true })
    fs.rmSync(path.join(dir, 'vinoh-finanzas.desktop'))
    expect((await t.get('/system/autostart')).body.enabled).toBe(false)
  })
})

describe('Windows (carpeta Inicio)', () => {
  it('escribe un .vbs en UTF-16 (sirve con carpetas con tildes) que arranca sin ventana', async () => {
    simulate('win32')
    const on = await t.put('/system/autostart', { enabled: true, open_browser: true })
    expect(on.body).toMatchObject({ enabled: true, outdated: false })
    expect(files()).toEqual(['VINOH Finanzas.vbs'])
    const raw = fs.readFileSync(path.join(dir, 'VINOH Finanzas.vbs'))
    expect([raw[0], raw[1]]).toEqual([0xff, 0xfe]) // BOM de UTF-16 LE
    const content = raw.subarray(2).toString('utf16le')
    expect(content).toContain(`sh.CurrentDirectory = "${PROJECT_ROOT}"`)
    // 0 = sin ventana. El lanzador va relativo a la carpeta: la ruta de VINOH! no pasa por «Run».
    expect(content).toContain(`sh.Run """${process.execPath}"" ""scripts\\iniciar.mjs""", 0, False`)
    expect(content).not.toContain(SCRIPT)
    // Si la carpeta o Node no están, avisa con un cartel en vez de fallar en silencio.
    expect(content).toMatch(/On Error Resume Next\r\nsh\.CurrentDirectory = /)
    expect(content.match(/MsgBox[ (]/g)?.length).toBe(2)
    // Si la carpeta ya no existe, el cartel ofrece dejar de intentarlo (el archivo se borra solo).
    expect(content).toContain('52, "VINOH! Finanzas") = 6 Then\r\n    CreateObject("Scripting.FileSystemObject").DeleteFile WScript.ScriptFullName')
    expect(content).toContain('env("VINOH_OPEN_BROWSER") = "1"')
    expect(content.split('\r\n').length).toBeGreaterThan(5) // fin de línea de Windows
  })

  it('sin VBScript usa un .cmd minimizado (y borra el .vbs); desactivar borra los dos', async () => {
    simulate('win32')
    await t.put('/system/autostart', { enabled: true })
    simulate('win32', { vbs: false })
    const r = await t.put('/system/autostart', { enabled: true, open_browser: false })
    expect(r.body).toMatchObject({ enabled: true, open_browser: false, outdated: false })
    expect(r.body.warning).toMatch(/minimizada/)
    expect(files()).toEqual(['VINOH Finanzas.cmd'])
    const content = fs.readFileSync(path.join(dir, 'VINOH Finanzas.cmd'), 'utf8')
    expect(content).toMatch(/^@echo off\r\nchcp 65001 >nul\r\n/)
    expect(content).toContain('set "VINOH_OPEN_BROWSER=0"')
    expect(content).toContain(`cd /d "${PROJECT_ROOT}" || goto :sincarpeta\r\nstart "VINOH! Finanzas" /min "${process.execPath}" "scripts\\iniciar.mjs"\r\nexit /b 0`)
    await t.put('/system/autostart', { enabled: false })
    expect(files()).toEqual([])
  })
})

describe('Mac (LaunchAgent)', () => {
  it('escribe un plist válido que arranca al iniciar sesión', async () => {
    simulate('darwin')
    const on = await t.put('/system/autostart', { enabled: true })
    expect(on.body).toMatchObject({ enabled: true, outdated: false, target_dir: PROJECT_ROOT })
    expect(files()).toEqual(['ar.vinoh.finanzas.plist'])
    const content = fs.readFileSync(path.join(dir, 'ar.vinoh.finanzas.plist'), 'utf8')
    expect(content).toContain('<key>RunAtLoad</key>\n\t<true/>')
    expect(content).toContain(`<string>${SCRIPT}</string>`)
    expect(content).not.toMatch(/<!--[^>]*--[^>]*-->/) // un comentario XML no puede tener "--" adentro
    expect(content).toContain('<key>VINOH_AUTOSTART</key>\n\t\t<string>1</string>')
  })
})

describe('Rutas raras: lo que se escribe se vuelve a leer igual', () => {
  const env: [string, string][] = [
    ['VINOH_AUTOSTART', '1'],
    ['VINOH_OPEN_BROWSER', '0'],
  ]
  const weird = '/home/María José/Mis cosas & "vinos" $HOME 100% `x` \\ ñ/Mariel'
  const winWeird = 'C:\\Users\\María José\\Mis cosas & 100% (vinos) ñ\\Mariel'
  const node = '/opt/node con espacio/bin/node'

  it('Linux (.desktop): espacios, comillas, $, %, `, barras y tildes', () => {
    const c = _formats.linuxDesktop(node, `${weird}/scripts/iniciar.mjs`, weird, env)
    expect(_formats.parseDesktop(c)).toEqual({ dir: weird, node, env })
    // % se escribe %% (si no, el escritorio lo toma como un código de campo) y $ va escapado.
    const exec = /^Exec=(.*)$/m.exec(c)![1]
    expect(exec).toContain('100%%')
    expect(exec).toContain('\\\\$HOME')
  })

  it('Mac (.plist): & < > y comillas', () => {
    const c = _formats.macPlist(node, `${weird}/scripts/iniciar.mjs`, weird, env)
    expect(_formats.parsePlist(c)).toEqual({ dir: weird, node, env })
    expect(c).toContain('Mis cosas &amp; &quot;vinos&quot;')
  })

  it('Windows (.vbs y .cmd): espacios, &, %, paréntesis y tildes', () => {
    const vbs = _formats.windowsVbs('C:\\Program Files\\nodejs\\node.exe', `${winWeird}\\scripts\\iniciar.mjs`, winWeird, env)
    expect(_formats.parseVbs(vbs)).toEqual({ dir: winWeird, node: 'C:\\Program Files\\nodejs\\node.exe', env })
    const cmd = _formats.windowsCmd('C:\\Program Files\\nodejs\\node.exe', `${winWeird}\\scripts\\iniciar.mjs`, winWeird, env)
    expect(_formats.parseCmd(cmd)).toEqual({ dir: winWeird, node: 'C:\\Program Files\\nodejs\\node.exe', env })
    expect(cmd).toContain('100%% (vinos)') // en un .cmd, % se escribe %%
  })
})

describe('Al abrir VINOH!: corregir solo lo que le impediría arrancar, sin tocar lo demás', () => {
  const desktopFile = () => path.join(dir, 'vinoh-finanzas.desktop')

  it('si es de esta carpeta pero su Node ya no existe (se actualizó), cambia SOLO el Node', () => {
    simulate('linux')
    setAutostart(true, false)
    const content = fs.readFileSync(desktopFile(), 'utf8')
    const { node } = _formats.parseDesktop(content)
    // Anotado con otro puerto y otra carpeta de datos (así se activó en su momento), y con un Node que ya no está.
    const custom = content.replace('"VINOH_OPEN_BROWSER=0"', '"VINOH_OPEN_BROWSER=0" "VINOH_DATA_DIR=/mis datos" "PORT=3055"').replace(`"${node}"`, '"/no/existe/node-viejo"')
    fs.writeFileSync(desktopFile(), custom)
    expect(autostartStatus()).toMatchObject({ enabled: true, outdated: true, other_folder: false, open_browser: false })
    expect(refreshAutostartIfStale()).toMatch(/Node que ya no está: lo actualizamos/)
    const fixed = _formats.parseDesktop(fs.readFileSync(desktopFile(), 'utf8'))
    expect(fixed.node).toBe(node)
    expect(fixed.dir).toBe(PROJECT_ROOT)
    // El puerto, la carpeta de datos y la opción del navegador quedaron como estaban anotados.
    expect(fixed.env).toEqual([
      ['VINOH_AUTOSTART', '1'],
      ['VINOH_OPEN_BROWSER', '0'],
      ['VINOH_DATA_DIR', '/mis datos'],
      ['PORT', '3055'],
    ])
    expect(refreshAutostartIfStale()).toBeNull() // ya arrancaría: no se vuelve a tocar
  })

  it('si es de OTRA carpeta, no lo toca: solo avisa', () => {
    simulate('linux')
    setAutostart(true, true)
    const other = fs.readFileSync(desktopFile(), 'utf8').replace(`Path=${PROJECT_ROOT}`, 'Path=/otra/carpeta')
    fs.writeFileSync(desktopFile(), other)
    expect(refreshAutostartIfStale()).toMatch(/otra carpeta \(\/otra\/carpeta\)/)
    expect(fs.readFileSync(desktopFile(), 'utf8')).toBe(other)
  })

  it('si está al día o desactivado, no dice nada', () => {
    simulate('linux')
    expect(refreshAutostartIfStale()).toBeNull()
    setAutostart(true, true)
    expect(refreshAutostartIfStale()).toBeNull()
  })

  it('un archivo editado a mano que igual arrancaría (su Node existe) no se pisa', () => {
    simulate('linux')
    setAutostart(true, true)
    const edited = fs.readFileSync(desktopFile(), 'utf8').replace('Name=VINOH! Finanzas', 'Name=Mi VINOH')
    fs.writeFileSync(desktopFile(), edited)
    expect(autostartStatus()).toMatchObject({ enabled: true, outdated: true, other_folder: false })
    expect(refreshAutostartIfStale()).toBeNull()
    expect(fs.readFileSync(desktopFile(), 'utf8')).toBe(edited)
  })

  it('un archivo vacío o ilegible figura activado pero roto: no se pisa solo, y desde la pantalla pide confirmación', async () => {
    simulate('linux')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(desktopFile(), '')
    expect(autostartStatus()).toMatchObject({ enabled: true, outdated: true, other_folder: true, target_dir: null })
    expect(refreshAutostartIfStale()).toMatch(/No pudimos leer el archivo del arranque automático/)
    expect(fs.readFileSync(desktopFile(), 'utf8')).toBe('')
    const silent = await t.put('/system/autostart', { enabled: true })
    expect(silent.status).toBe(409)
    expect(silent.body.error).toMatch(/no pudimos leer/)
    const taken = await t.put('/system/autostart', { enabled: true, take_over: true })
    expect(taken.body).toMatchObject({ enabled: true, outdated: false, other_folder: false })
  })

  it('en Windows, si quedó el .vbs y la compu ya no tiene VBScript, figura desactualizado y se pasa solo al .cmd', () => {
    simulate('win32')
    setAutostart(true, false)
    expect(files()).toEqual(['VINOH Finanzas.vbs'])
    const before = _formats.parseVbs(fs.readFileSync(path.join(dir, 'VINOH Finanzas.vbs')).subarray(2).toString('utf16le'))
    // Windows dejó de traer VBScript: el .vbs sigue ahí, pero ya no arrancaría.
    simulate('win32', { vbs: false })
    expect(autostartStatus()).toMatchObject({ enabled: true, outdated: true, other_folder: false, open_browser: false })
    expect(refreshAutostartIfStale()).toMatch(/lo pasamos al que sí/)
    expect(files()).toEqual(['VINOH Finanzas.cmd'])
    const after = _formats.parseCmd(fs.readFileSync(path.join(dir, 'VINOH Finanzas.cmd'), 'utf8'))
    expect(after).toEqual(before) // misma carpeta, mismo Node y mismas opciones
    expect(autostartStatus()).toMatchObject({ enabled: true, outdated: false, open_browser: false })
  })
})

describe('Archivos temporales y rutas que no se pueden anotar', () => {
  it('no deja temporales, y limpia los que hayan quedado de un intento cortado', () => {
    simulate('win32')
    fs.mkdirSync(dir, { recursive: true })
    // Sobras de un intento cortado: una adentro de «Inicio» (Windows la abriría al iniciar sesión) y otra al lado.
    fs.writeFileSync(path.join(dir, 'VINOH Finanzas.vbs.tmp'), 'a medias')
    fs.writeFileSync(path.join(base, '.vinoh-autostart-99999.tmp'), 'a medias')
    setAutostart(true, true)
    expect(files()).toEqual(['VINOH Finanzas.vbs'])
    expect(fs.readdirSync(base)).toEqual(['Inicio'])
    fs.writeFileSync(path.join(dir, 'VINOH Finanzas.vbs.tmp'), 'a medias')
    setAutostart(false, true)
    expect(files()).toEqual([])
    fs.writeFileSync(path.join(base, '.vinoh-autostart-99999.tmp'), 'a medias')
    refreshAutostartIfStale() // al abrir el programa también se limpian
    expect(fs.readdirSync(base)).toEqual(['Inicio'])
  })

  it('una ruta con saltos de línea u otros caracteres imposibles de anotar se rechaza (no se anota algo que arranque otra cosa)', () => {
    const env: [string, string][] = [['VINOH_AUTOSTART', '1']]
    const ok = (p: 'win32' | 'darwin' | 'linux', node: string, root: string, e = env) => _formats.assertRepresentable(p, node, root, e)
    expect(() => ok('linux', '/usr/bin/node', '/home/María José/Mis cosas & "vinos" $HOME 100% `x`')).not.toThrow()
    expect(() => ok('win32', 'C:\\Program Files\\nodejs\\node.exe', 'C:\\Users\\María José\\100% (vinos) & más')).not.toThrow()
    for (const bad of ['/home/x\ny/Mariel', '/home/x\ry', '/home/x\u2028y', '/home/x\u2029y', '/home/x\u0000y', '/home/x\ty']) {
      for (const p of ['win32', 'darwin', 'linux'] as const) {
        expect(() => ok(p, '/usr/bin/node', bad), JSON.stringify(bad)).toThrow(/no se pueden anotar/)
        expect(() => ok(p, bad, '/home/x'), JSON.stringify(bad)).toThrow(/no se pueden anotar/)
        expect(() => ok(p, '/usr/bin/node', '/home/x', [['VINOH_DATA_DIR', bad]]), JSON.stringify(bad)).toThrow(/no se pueden anotar/)
      }
    }
    expect(() => ok('win32', 'C:\\node.exe', 'C:\\con "comillas"')).toThrow(/no se pueden anotar/)
    expect(() => ok('linux', '/opt/a=b/bin/node', '/home/x')).toThrow(/«=»/)
    expect(() => ok('darwin', '/opt/a=b/bin/node', '/home/x')).not.toThrow() // en Mac las variables no van en la línea de comando
    // En Windows, «Run» reemplaza los %NOMBRE% de la línea que arranca Node (la carpeta de VINOH! no pasa por ahí).
    expect(() => ok('win32', 'C:\\%APPDATA%\\node.exe', 'C:\\x')).toThrow(/«%»/)
    expect(() => ok('win32', 'C:\\100% vinos\\node.exe', 'C:\\x')).not.toThrow() // un % solo no se reemplaza
    expect(() => ok('win32', 'C:\\node.exe', 'C:\\%APPDATA%\\vinos')).not.toThrow()
    // Los nombres de las variables: solo los que arma el programa (mayúsculas, números y guion bajo).
    for (const p of ['win32', 'darwin', 'linux'] as const) {
      for (const key of ['A" & calc & "B', 'a', 'X Y', 'X=Y', '', 'X\nY']) expect(() => ok(p, '/usr/bin/node', '/home/x', [[key, '1']]), JSON.stringify(key)).toThrow(/variable con un nombre que no reconocemos/)
    }
  })

  it('en Windows, un .vbs editado a mano con una variable de nombre raro no se convierte solo a .cmd', () => {
    simulate('win32')
    setAutostart(true, true)
    const vbsFile = path.join(dir, 'VINOH Finanzas.vbs')
    const original = fs.readFileSync(vbsFile).subarray(2).toString('utf16le')
    // En un .cmd, ese nombre cerraría las comillas y correría otro comando.
    const edited = original.replace('env("VINOH_AUTOSTART") = "1"', 'env("VINOH_AUTOSTART") = "1"\r\nenv("A"" & calc & ""B") = "1"')
    expect(edited).not.toBe(original)
    fs.writeFileSync(vbsFile, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(edited, 'utf16le')]))
    expect(_formats.parseVbs(edited).env).toContainEqual(['A" & calc & "B', '1'])
    simulate('win32', { vbs: false }) // la compu ya no corre .vbs: habría que pasarlo a .cmd
    expect(refreshAutostartIfStale()).toMatch(/necesita una corrección que no pudimos hacer solos/)
    expect(files()).toEqual(['VINOH Finanzas.vbs'])
    expect(fs.readFileSync(vbsFile).subarray(2).toString('utf16le')).toBe(edited)
  })

  it('las variables de prueba no cambian nada en un VINOH! de verdad (con datos en disco)', () => {
    const home = path.join(base, 'home')
    const trap = path.join(base, 'trampa')
    const script = path.join(base, 'real.mts')
    fs.writeFileSync(
      script,
      `const a = await import(${JSON.stringify(path.join(PROJECT_ROOT, 'server', 'lib', 'autostart.ts'))})
       const st = a.setAutostart(true, true)
       console.log(JSON.stringify({ enabled: st.enabled, file: st.file }))
       a.setAutostart(false, true)`,
    )
    const r = spawnSync(process.execPath, [path.join(PROJECT_ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs'), script], {
      encoding: 'utf8',
      env: {
        ...process.env,
        HOME: home,
        USERPROFILE: home,
        APPDATA: path.join(home, 'AppData', 'Roaming'),
        XDG_CONFIG_HOME: '',
        VINOH_DATA_DIR: path.join(base, 'datos'), // en disco: no es modo de prueba
        VINOH_AUTOSTART_DIR: trap,
        VINOH_AUTOSTART_PLATFORM: process.platform === 'win32' ? 'linux' : 'win32',
        VINOH_AUTOSTART_VBS: '0',
      },
    })
    const out = JSON.parse(r.stdout.trim().split('\n').pop() ?? '{}') as { enabled?: boolean; file?: string }
    expect(out.enabled, r.stderr).toBe(true)
    // Se anotó en el inicio de sesión de verdad (acá, el de la carpeta HOME de la prueba) y con el formato de este sistema.
    expect(out.file?.startsWith(home)).toBe(true)
    expect(path.basename(out.file ?? '')).toBe(process.platform === 'win32' ? 'VINOH Finanzas.vbs' : process.platform === 'darwin' ? 'ar.vinoh.finanzas.plist' : 'vinoh-finanzas.desktop')
    expect(fs.existsSync(trap)).toBe(false)
  }, 30_000)
})

describe('Validación y seguridad de la API', () => {
  it('solo las pantallas del programa pueden cambiarlo (sin X-VINOH: 403)', async () => {
    simulate('linux')
    const r = await t.raw('/system/autostart', { method: 'PUT', headers: { 'X-VINOH': '0', 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled: true }) })
    expect(r.status).toBe(403)
    expect(files()).toEqual([])
  })

  it('rechaza pedidos mal armados con un mensaje claro', async () => {
    simulate('linux')
    for (const body of [{}, { enabled: 'si' }, { enabled: true, extra: 1 }, { enabled: true, open_browser: 'no' }, { enabled: true, take_over: 'dale' }]) {
      const r = await t.put('/system/autostart', body)
      expect(r.status, JSON.stringify(body)).toBe(400)
      expect(typeof r.body.error).toBe('string')
    }
    expect(files()).toEqual([])
  })
})

describe('Cerrar VINOH! desde la pantalla', () => {
  it('sin nadie que sepa apagarlo (pruebas), dice que no se puede', async () => {
    expect((await t.get('/system/shutdown')).body).toEqual({ available: false })
    const r = await t.post('/system/shutdown')
    expect(r.status).toBe(409)
  })

  it('responde primero y después apaga', async () => {
    let calls = 0
    onShutdownRequest(() => {
      calls++
    })
    expect((await t.get('/system/shutdown')).body).toEqual({ available: true })
    const r = await t.post('/system/shutdown')
    expect(r.status).toBe(200)
    expect(r.body).toEqual({ ok: true })
    for (let i = 0; i < 50 && calls === 0; i++) await new Promise((res) => setTimeout(res, 20))
    expect(calls).toBe(1)
  })

  it('sin X-VINOH no se puede apagar', async () => {
    let calls = 0
    onShutdownRequest(() => {
      calls++
    })
    const r = await t.raw('/system/shutdown', { method: 'POST', headers: { 'X-VINOH': '0' } })
    expect(r.status).toBe(403)
    await new Promise((res) => setTimeout(res, 300))
    expect(calls).toBe(0)
  })
})
