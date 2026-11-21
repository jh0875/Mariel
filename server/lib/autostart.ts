// Arranque automático: que VINOH! se abra solo al prender la computadora (al iniciar sesión).
//
// Por qué así (y no como un "servicio" del sistema): no hace falta ser administrador ni instalar
// nada, corre con tu usuario (el mismo que usa el navegador) y se desactiva borrando un solo archivo.
// En cada sistema se usa el mecanismo estándar para "abrir algo al iniciar sesión":
// - Windows: un archivo en tu carpeta Inicio
//   (%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup). Es un .vbs que arranca VINOH! SIN
//   ventana negra (así nadie lo cierra por error). Si la compu no tiene VBScript, se usa un .cmd que
//   lo abre minimizado.
// - Mac: un LaunchAgent (~/Library/LaunchAgents/ar.vinoh.finanzas.plist).
// - Linux: un acceso en ~/.config/autostart (lo leen GNOME, KDE, XFCE, Cinnamon…).
// Se anotan las rutas completas de Node y de esta carpeta. Si después movés la carpeta, la pantalla
// de Configuración lo avisa; si Node cambió de lugar (una actualización), se corrige solo al abrir.
//
// El archivo es la única fuente de verdad: si alguien lo borra a mano, la pantalla muestra
// "desactivado". Nada de esto se guarda en la base.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DATA_DIR, IN_MEMORY, PROJECT_ROOT } from '../db'

export type AutostartPlatform = 'win32' | 'darwin' | 'linux'

export interface AutostartStatus {
  /** ¿Se puede usar en esta compu? */
  supported: boolean
  /** Por qué no se puede (si supported es false). */
  reason: string | null
  enabled: boolean
  /** Además de arrancar, ¿abre el navegador? */
  open_browser: boolean
  /** Está activado pero abre VINOH! desde otra carpeta (o con otra configuración): hay que actualizarlo. */
  outdated: boolean
  /** Carpeta desde la que lo abre el arranque automático actual (si se pudo leer). */
  target_dir: string | null
  /** Carpeta del VINOH! que está andando ahora. */
  current_dir: string
  /** Cómo lo hace en esta compu, en palabras simples. */
  method: string
  /** Archivo donde quedó anotado (para quien sepa de sistemas). */
  file: string | null
  /** Algo a tener en cuenta en esta compu (ej. permisos de macOS). */
  warning: string | null
  /** Dónde queda anotado lo que pasó en el último arranque automático. */
  log_file: string | null
}

/** No se pudo activar o desactivar: el mensaje ya está listo para mostrar. */
export class AutostartError extends Error {}

const MAC_LABEL = 'ar.vinoh.finanzas'
export const AUTOSTART_LOG_NAME = 'arranque-automatico.log'

/** Un archivo posible de arranque automático y cómo se arma su contenido. */
interface Entry {
  file: string
  encoding: 'utf8' | 'utf16le-bom'
  build: (openBrowser: boolean) => string
  /** Carpeta y Node que figuran en un archivo de este tipo. */
  parse: (content: string) => Parsed
}

function platform(): AutostartPlatform | null {
  // VINOH_AUTOSTART_PLATFORM existe solo para probar cómo queda el archivo de otro sistema.
  const p = process.env.VINOH_AUTOSTART_PLATFORM || process.platform
  return p === 'win32' || p === 'darwin' || p === 'linux' ? p : null
}

/** Carpeta del sistema donde se anota el arranque automático (null = no tocar nada). */
function entryDir(p: AutostartPlatform): string | null {
  // VINOH_AUTOSTART_DIR: para las pruebas (una carpeta temporal en vez de la real de la compu).
  const override = process.env.VINOH_AUTOSTART_DIR
  if (override) return path.resolve(override)
  // Modo de prueba (base en memoria): nunca tocar el inicio real de la computadora.
  if (IN_MEMORY) return null
  const home = os.homedir()
  if (p === 'win32') {
    const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming')
    return path.join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup')
  }
  if (p === 'darwin') return path.join(home, 'Library', 'LaunchAgents')
  const xdg = process.env.XDG_CONFIG_HOME
  return path.join(xdg && path.isAbsolute(xdg) ? xdg : path.join(home, '.config'), 'autostart')
}

/**
 * Node con el que se arranca. En Mac/Linux, process.execPath puede ser la carpeta de UNA versión
 * puntual (Homebrew, nvm) que desaparece al actualizar: si hay un acceso estable que apunta al mismo
 * Node, se usa ese. En Windows el instalador oficial siempre lo deja en el mismo lugar.
 */
function nodeBinary(p: AutostartPlatform): string {
  const exec = process.execPath
  if (p === 'win32') return exec
  let real = exec
  try {
    real = fs.realpathSync(exec)
  } catch {
    /* se usa tal cual */
  }
  for (const candidate of ['/opt/homebrew/bin/node', '/usr/local/bin/node', '/usr/bin/node']) {
    try {
      if (fs.realpathSync(candidate) === real) return candidate
    } catch {
      /* no está */
    }
  }
  return exec
}

/** Variables con las que arranca: las propias del arranque automático y, si este VINOH! usa otra carpeta de datos u otro puerto, esas también. */
function launchEnv(openBrowser: boolean): [string, string][] {
  const env: [string, string][] = [
    ['VINOH_AUTOSTART', '1'],
    ['VINOH_OPEN_BROWSER', openBrowser ? '1' : '0'],
  ]
  if (!IN_MEMORY && path.resolve(DATA_DIR) !== path.resolve(PROJECT_ROOT, 'data')) env.push(['VINOH_DATA_DIR', DATA_DIR])
  const port = process.env.PORT
  if (port && /^\d{1,5}$/.test(port) && port !== '3030') env.push(['PORT', port])
  return env
}

// ───────────────────────── Formato de cada sistema ─────────────────────────

const vbsStr = (s: string) => `"${s.replace(/"/g, '""')}"`
const vbsUnstr = (s: string) => s.replace(/""/g, '"')

// En Windows el lanzador se nombra relativo a la carpeta de VINOH! (que se fija aparte como carpeta
// de trabajo). Así la ruta de la carpeta no pasa por la línea de comando: «Run» de Windows reemplaza
// los %NOMBRE% que encuentra ahí, y una carpeta con % en el nombre se leería mal.
const WINDOWS_LAUNCHER = 'scripts\\iniciar.mjs'

function windowsVbs(node: string, _script: string, root: string, env: [string, string][]): string {
  const title = vbsStr('VINOH! Finanzas')
  return [
    "' VINOH! Finanzas: arranque automatico al iniciar sesion (lo creo el programa desde Configuracion).",
    "' Abre VINOH! sin ventana. Para que no arranque mas: en VINOH!, Configuracion,",
    "' 'Arranque automatico', desactivar (o borra este archivo).",
    'Set sh = CreateObject("WScript.Shell")',
    'Set env = sh.Environment("PROCESS")',
    ...env.map(([k, v]) => `env(${vbsStr(k)}) = ${vbsStr(v)}`),
    // Si algo falla (se movió la carpeta, se desinstaló Node), que no sea en silencio ni con un error
    // técnico de Windows: un cartel que dice qué hacer.
    'On Error Resume Next',
    `sh.CurrentDirectory = ${vbsStr(root)}`,
    'If Err.Number <> 0 Then',
    `  MsgBox ${vbsStr(`VINOH! no pudo arrancar solo: no se encuentra su carpeta (${root}).`)} & vbCrLf & ${vbsStr('Si la moviste, abrí VINOH! desde la carpeta nueva y volvé a activar el arranque automático en Configuración.')}, 48, ${title}`,
    '  WScript.Quit 1',
    'End If',
    `sh.Run ${vbsStr(`"${node}" "${WINDOWS_LAUNCHER}"`)}, 0, False`,
    'If Err.Number <> 0 Then',
    `  MsgBox ${vbsStr('VINOH! no pudo arrancar solo: no se encuentra Node.js.')} & vbCrLf & ${vbsStr('Abrí VINOH! con doble clic en INICIAR-VINOH-Windows.bat: ahí te dice cómo seguir.')}, 48, ${title}`,
    'End If',
    '',
  ].join('\r\n')
}

const cmdQuote = (s: string) => `"${s.replace(/%/g, '%%')}"`

function windowsCmd(node: string, _script: string, root: string, env: [string, string][]): string {
  return [
    '@echo off',
    'chcp 65001 >nul',
    'rem VINOH! Finanzas: arranque automatico al iniciar sesion (lo creo el programa desde Configuracion).',
    'rem Se abre minimizado: no cierres esa ventana. Para que no arranque mas: en VINOH!, Configuracion,',
    'rem "Arranque automatico", desactivar (o borra este archivo).',
    ...env.map(([k, v]) => `set "${k}=${v.replace(/%/g, '%%')}"`),
    `cd /d ${cmdQuote(root)} || goto :sincarpeta`,
    `start "VINOH! Finanzas" /min ${cmdQuote(node)} ${cmdQuote(WINDOWS_LAUNCHER)}`,
    'exit /b 0',
    ':sincarpeta',
    'echo.',
    'echo   VINOH! no pudo arrancar solo: no se encuentra su carpeta.',
    'echo   Si la moviste, abri VINOH! desde la carpeta nueva y volve a activar el arranque automatico en Configuracion.',
    'echo.',
    'pause',
    '',
  ].join('\r\n')
}

const xml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const unxml = (s: string) => s.replace(/&quot;/g, '"').replace(/&gt;/g, '>').replace(/&lt;/g, '<').replace(/&amp;/g, '&')

function macLogFile(): string {
  return path.join(os.homedir(), 'Library', 'Logs', 'VINOH-Finanzas.log')
}

function macPlist(node: string, script: string, root: string, env: [string, string][]): string {
  // launchd arranca con un PATH mínimo: se agrega la carpeta de Node (npm está al lado) para que el
  // lanzador pueda instalar o preparar la pantalla si hace falta.
  const PATH = [path.dirname(node), '/usr/local/bin', '/opt/homebrew/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'].filter((d, i, all) => all.indexOf(d) === i).join(':')
  const vars: [string, string][] = [['PATH', PATH], ...env]
  const log = macLogFile()
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<!-- VINOH! Finanzas: arranque automatico al iniciar sesion (lo creo el programa desde Configuracion). Para desactivarlo: Configuracion, o borra este archivo. -->',
    '<plist version="1.0">',
    '<dict>',
    '\t<key>Label</key>',
    `\t<string>${MAC_LABEL}</string>`,
    '\t<key>ProgramArguments</key>',
    '\t<array>',
    `\t\t<string>${xml(node)}</string>`,
    `\t\t<string>${xml(script)}</string>`,
    '\t</array>',
    '\t<key>WorkingDirectory</key>',
    `\t<string>${xml(root)}</string>`,
    '\t<key>EnvironmentVariables</key>',
    '\t<dict>',
    ...vars.flatMap(([k, v]) => [`\t\t<key>${xml(k)}</key>`, `\t\t<string>${xml(v)}</string>`]),
    '\t</dict>',
    '\t<key>RunAtLoad</key>',
    '\t<true/>',
    '\t<key>ProcessType</key>',
    '\t<string>Interactive</string>',
    '\t<key>StandardOutPath</key>',
    `\t<string>${xml(log)}</string>`,
    '\t<key>StandardErrorPath</key>',
    `\t<string>${xml(log)}</string>`,
    '</dict>',
    '</plist>',
    '',
  ].join('\n')
}

// Linux (especificación "Desktop Entry"): en Exec cada argumento va entre comillas dobles, con
// " ` $ \ escapados con una barra y % escrito %%; además, como el valor es de tipo "string", después
// cada barra se escribe doble. Al leer se deshace en el orden inverso.
const execArg = (s: string) => `"${s.replace(/[\\"`$]/g, (c) => `\\${c}`).replace(/%/g, '%%')}"`
const desktopString = (s: string) => s.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/\t/g, '\\t')
const undesktopString = (s: string) => s.replace(/\\(.)/g, (_m, c: string) => ({ n: '\n', r: '\r', t: '\t', s: ' ' })[c] ?? c)

function linuxDesktop(node: string, script: string, root: string, env: [string, string][]): string {
  const exec = ['env', ...env.map(([k, v]) => execArg(`${k}=${v}`)), execArg(node), execArg(script)].join(' ')
  return [
    '[Desktop Entry]',
    'Type=Application',
    'Name=VINOH! Finanzas',
    'Comment=Arranca VINOH! Finanzas al iniciar sesion (lo creo el programa desde Configuracion)',
    `Exec=${desktopString(exec)}`,
    `Path=${desktopString(root)}`,
    'Terminal=false',
    'X-GNOME-Autostart-enabled=true',
    '',
  ].join('\n')
}

/** Lee el primer argumento entre comillas que aparece después de `env VAR=…` en un Exec. */
function parseDesktopExecNode(exec: string): string | null {
  const args: string[] = []
  const re = /"((?:[^"\\]|\\.)*)"/g
  for (let m = re.exec(exec); m; m = re.exec(exec)) args.push(m[1].replace(/\\(.)/g, '$1').replace(/%%/g, '%'))
  return args.find((a) => !/^[A-Z_]+=/.test(a)) ?? null
}

// Lectores: de un archivo ya escrito, la carpeta de VINOH! y el Node que figuran.
type Parsed = { dir: string | null; node: string | null }

function parseVbs(c: string): Parsed {
  const d = /sh\.CurrentDirectory = "((?:[^"]|"")*)"/.exec(c)?.[1]
  const n = /sh\.Run """((?:[^"]|"")*?)"" /.exec(c)?.[1]
  return { dir: d !== undefined ? vbsUnstr(d) : null, node: n !== undefined ? vbsUnstr(n) : null }
}

function parseCmd(c: string): Parsed {
  const d = /^cd \/d "([^"]*)"/m.exec(c)?.[1]
  const n = /^start "VINOH! Finanzas" \/min "([^"]*)"/m.exec(c)?.[1]
  return { dir: d !== undefined ? d.replace(/%%/g, '%') : null, node: n !== undefined ? n.replace(/%%/g, '%') : null }
}

function parsePlist(c: string): Parsed {
  const d = /<key>WorkingDirectory<\/key>\s*<string>([^<]*)<\/string>/.exec(c)?.[1]
  const n = /<key>ProgramArguments<\/key>\s*<array>\s*<string>([^<]*)<\/string>/.exec(c)?.[1]
  return { dir: d !== undefined ? unxml(d) : null, node: n !== undefined ? unxml(n) : null }
}

function parseDesktop(c: string): Parsed {
  const d = /^Path=(.*)$/m.exec(c)?.[1]
  const e = /^Exec=(.*)$/m.exec(c)?.[1]
  return { dir: d !== undefined ? undesktopString(d) : null, node: e !== undefined ? parseDesktopExecNode(undesktopString(e)) : null }
}

/** Solo para las pruebas: armar y leer cada formato con rutas raras (espacios, tildes, $, %, comillas). */
export const _formats = { windowsVbs, windowsCmd, macPlist, linuxDesktop, parseVbs, parseCmd, parsePlist, parseDesktop }

// ───────────────────────── Qué archivo usar en esta compu ─────────────────────────

interface Context {
  platform: AutostartPlatform
  dir: string
  /** El archivo que se escribe al activar. */
  preferred: Entry
  /** Todos los archivos posibles (al desactivar se borran todos). */
  entries: Entry[]
  method: string
  warning: string | null
}

function windowsHasVbscript(): boolean {
  // Probando otro sistema: se asume que sí, salvo que la prueba pida lo contrario.
  if (process.env.VINOH_AUTOSTART_PLATFORM) return process.env.VINOH_AUTOSTART_VBS !== '0'
  const sys = path.join(process.env.SystemRoot || process.env.windir || 'C:\\Windows', 'System32')
  return fs.existsSync(path.join(sys, 'wscript.exe')) && fs.existsSync(path.join(sys, 'vbscript.dll'))
}

/** ¿La carpeta de VINOH! está donde macOS pide permiso para leer (Escritorio, Documentos, Descargas, iCloud)? */
function macProtectedFolder(root: string): boolean {
  const home = os.homedir()
  return ['Desktop', 'Documents', 'Downloads', path.join('Library', 'Mobile Documents')]
    .map((d) => path.join(home, d))
    .some((d) => root === d || root.startsWith(d + path.sep))
}

function context(): Context | { reason: string } {
  const p = platform()
  if (!p) return { reason: 'En este sistema operativo el arranque automático no está disponible: abrí VINOH! con el archivo INICIAR.' }
  const dir = entryDir(p)
  if (!dir) return { reason: 'Este VINOH! está en modo de prueba (sin datos en disco): el arranque automático no se puede activar.' }
  const root = PROJECT_ROOT
  const script = path.join(root, 'scripts', 'iniciar.mjs')
  const node = nodeBinary(p)
  const build = (fn: typeof windowsVbs) => (openBrowser: boolean) => fn(node, script, root, launchEnv(openBrowser))

  if (p === 'win32') {
    const vbs: Entry = {
      file: path.join(dir, 'VINOH Finanzas.vbs'),
      encoding: 'utf16le-bom', // así funcionan carpetas con tildes o ñ (ej. C:\Users\María)
      build: build(windowsVbs),
      parse: parseVbs,
    }
    const cmd: Entry = {
      file: path.join(dir, 'VINOH Finanzas.cmd'),
      encoding: 'utf8',
      build: build(windowsCmd),
      parse: parseCmd,
    }
    const hasVbs = windowsHasVbscript()
    return {
      platform: p,
      dir,
      preferred: hasVbs ? vbs : cmd,
      entries: [vbs, cmd],
      method: hasVbs
        ? 'Un acceso en tu carpeta «Inicio» de Windows: al iniciar sesión arranca VINOH! sin ventana negra.'
        : 'Un acceso en tu carpeta «Inicio» de Windows: al iniciar sesión arranca VINOH! en una ventana minimizada.',
      warning: hasVbs ? null : 'Esta compu no tiene VBScript, así que VINOH! va a arrancar en una ventana minimizada en la barra de tareas: no la cierres (si la cerrás, VINOH! se apaga hasta que lo vuelvas a abrir).',
    }
  }
  if (p === 'darwin') {
    const plist: Entry = {
      file: path.join(dir, `${MAC_LABEL}.plist`),
      encoding: 'utf8',
      build: build(macPlist),
      parse: parsePlist,
    }
    return {
      platform: p,
      dir,
      preferred: plist,
      entries: [plist],
      method: 'Un «LaunchAgent» de macOS: al iniciar sesión arranca VINOH! en segundo plano (macOS puede avisarte «Se agregó un elemento en segundo plano: node»; es esto).',
      warning: macProtectedFolder(root)
        ? 'La carpeta de VINOH! está en Escritorio, Documentos, Descargas o iCloud. Al arrancar solo, macOS puede pedir permiso para leerla (un aviso sobre «node»: tocá «Permitir»). Si al prender la compu no arranca, mové la carpeta de VINOH! a tu carpeta de usuario y volvé a activar esta opción.'
        : null,
    }
  }
  const desktop: Entry = {
    file: path.join(dir, 'vinoh-finanzas.desktop'),
    encoding: 'utf8',
    build: build(linuxDesktop),
    parse: parseDesktop,
  }
  return {
    platform: p,
    dir,
    preferred: desktop,
    entries: [desktop],
    method: 'Un acceso en ~/.config/autostart: al iniciar sesión en el escritorio (GNOME, KDE, XFCE…) arranca VINOH! en segundo plano.',
    warning: null,
  }
}

// ───────────────────────── Leer, escribir, borrar ─────────────────────────

function readEntry(e: Entry): string | null {
  let buf: Buffer
  try {
    buf = fs.readFileSync(e.file)
  } catch {
    return null
  }
  if (buf[0] === 0xff && buf[1] === 0xfe) return buf.subarray(2).toString('utf16le')
  return buf.toString('utf8')
}

function encode(e: Entry, content: string): Buffer {
  return e.encoding === 'utf16le-bom' ? Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(content, 'utf16le')]) : Buffer.from(content, 'utf8')
}

/** Escribe a un temporal y lo renombra: nunca queda un archivo a medias en la carpeta de inicio. */
function writeEntry(e: Entry, content: string) {
  const tmp = `${e.file}.tmp`
  try {
    fs.mkdirSync(path.dirname(e.file), { recursive: true })
    fs.writeFileSync(tmp, encode(e, content))
    fs.renameSync(tmp, e.file)
  } catch (err) {
    try {
      fs.unlinkSync(tmp)
    } catch {
      /* no quedó */
    }
    throw new AutostartError(`No pudimos anotar el arranque automático en ${path.dirname(e.file)} (${(err as Error).message}). Revisá que esa carpeta se pueda escribir.`)
  }
}

function removeEntry(e: Entry) {
  try {
    fs.unlinkSync(e.file)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return
    throw new AutostartError(`No pudimos borrar ${e.file} (${(err as Error).message}). Podés borrarlo a mano.`)
  }
}

function logFile(p: AutostartPlatform): string | null {
  if (!IN_MEMORY) return path.join(DATA_DIR, AUTOSTART_LOG_NAME)
  return p === 'darwin' ? macLogFile() : null
}

export function autostartStatus(): AutostartStatus {
  const ctx = context()
  const base = { current_dir: PROJECT_ROOT, target_dir: null, file: null, warning: null, log_file: null }
  if ('reason' in ctx) return { ...base, supported: false, reason: ctx.reason, enabled: false, open_browser: true, outdated: false, method: '' }
  const found = ctx.entries.map((e) => ({ e, content: readEntry(e) })).find((x) => x.content !== null)
  const status: AutostartStatus = {
    ...base,
    supported: true,
    reason: null,
    enabled: false,
    open_browser: true,
    outdated: false,
    method: ctx.method,
    file: ctx.preferred.file,
    warning: ctx.warning,
    log_file: logFile(ctx.platform),
  }
  if (!found || found.content === null) return status
  const content = found.content
  const exact = [true, false].find((ob) => found.e.build(ob) === content)
  return {
    ...status,
    enabled: true,
    file: found.e.file,
    open_browser: exact ?? !/VINOH_OPEN_BROWSER[^0-9]{0,30}0/.test(content),
    outdated: exact === undefined,
    target_dir: found.e.parse(content).dir,
  }
}

export function setAutostart(enabled: boolean, openBrowser: boolean): AutostartStatus {
  const ctx = context()
  if ('reason' in ctx) throw new AutostartError(ctx.reason)
  if (enabled) {
    writeEntry(ctx.preferred, ctx.preferred.build(openBrowser))
    for (const e of ctx.entries) if (e.file !== ctx.preferred.file) removeEntry(e)
  } else {
    for (const e of ctx.entries) removeEntry(e)
  }
  return autostartStatus()
}

/**
 * Al abrir VINOH!: si el arranque automático es de ESTA carpeta pero apunta a un Node que ya no
 * existe (se actualizó o cambió de lugar), se corrige solo. Si es de otra carpeta, no se toca: lo
 * decide la persona desde Configuración. Devuelve un aviso para la consola, o null.
 */
export function refreshAutostartIfStale(): string | null {
  const ctx = context()
  if ('reason' in ctx) return null
  const st = autostartStatus()
  if (!st.enabled || !st.outdated) return null
  const found = ctx.entries.find((e) => e.file === st.file)
  const content = found ? readEntry(found) : null
  if (!found || content === null) return null
  const { dir, node } = found.parse(content)
  if (dir !== PROJECT_ROOT) {
    return `El arranque automático abre VINOH! desde otra carpeta (${dir ?? 'desconocida'}). Si querés que abra esta, entrá a Configuración → Arranque automático.`
  }
  if (node && fs.existsSync(node)) return null // es de esta carpeta y su Node existe: lo dejamos como está
  setAutostart(true, st.open_browser)
  return 'El arranque automático apuntaba a una versión de Node que ya no está: lo actualizamos.'
}
