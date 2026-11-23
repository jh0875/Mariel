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
// de Configuración lo avisa y pide confirmar antes de cambiarlo (nunca se repunta solo a otra
// carpeta). Lo único que se corrige solo, al abrir, es lo que le impediría arrancar: que Node haya
// cambiado de lugar, o que la compu ya no pueda correr ese tipo de archivo. Lo demás se respeta.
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
  /** Está activado, pero para otra carpeta (o el archivo no se pudo leer): cambiarlo pide confirmación. */
  other_folder: boolean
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
  /** El archivo para este VINOH!, con el Node de ahora. */
  build: (openBrowser: boolean) => string
  /** El archivo con un Node y unas variables dadas (para corregir uno existente sin cambiarle lo demás). */
  generate: (node: string, env: [string, string][]) => string
  /** Carpeta, Node y variables que figuran en un archivo de este tipo. */
  parse: (content: string) => Parsed
}

// Las tres variables VINOH_AUTOSTART_* existen SOLO para las pruebas (simular otro sistema y usar una
// carpeta temporal en vez del inicio real). Por eso se respetan únicamente en modo de prueba (base
// en memoria): en un VINOH! de verdad no cambian nada, estén o no en el entorno.
function platform(): AutostartPlatform | null {
  const p = (IN_MEMORY && process.env.VINOH_AUTOSTART_PLATFORM) || process.platform
  return p === 'win32' || p === 'darwin' || p === 'linux' ? p : null
}

/** Carpeta del sistema donde se anota el arranque automático (null = no tocar nada). */
function entryDir(p: AutostartPlatform): string | null {
  if (IN_MEMORY) {
    // Modo de prueba: nunca tocar el inicio real de la computadora.
    const override = process.env.VINOH_AUTOSTART_DIR
    return override ? path.resolve(override) : null
  }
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
    // 52 = botones Sí/No + ícono de aviso; 6 = eligió «Sí». Si la carpeta ya no existe, que no sea un
    // cartel para siempre: con «Sí», este archivo se borra solo.
    `  If MsgBox(${vbsStr(`VINOH! no pudo arrancar solo: no se encuentra su carpeta (${root}).`)} & vbCrLf & ${vbsStr('Si la moviste, abrí VINOH! desde la carpeta nueva y volvé a activar el arranque automático en Configuración.')} & vbCrLf & vbCrLf & ${vbsStr('¿Dejar de intentarlo cada vez que prendés la compu?')}, 52, ${title}) = 6 Then`,
    '    CreateObject("Scripting.FileSystemObject").DeleteFile WScript.ScriptFullName',
    '  End If',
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
    'echo   Para que deje de intentarlo cada vez que prendes la compu, borra este archivo:',
    'echo   %~f0',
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

/** Los argumentos entre comillas de un Exec, ya sin el escapado. */
function desktopExecArgs(exec: string): string[] {
  const args: string[] = []
  const re = /"((?:[^"\\]|\\.)*)"/g
  for (let m = re.exec(exec); m; m = re.exec(exec)) args.push(m[1].replace(/\\(.)/g, '$1').replace(/%%/g, '%'))
  return args
}

// Lectores: de un archivo ya escrito, la carpeta de VINOH!, el Node y las variables que figuran.
// `env` es null si esa parte no se pudo leer (un archivo editado a mano, por ejemplo).
type Parsed = { dir: string | null; node: string | null; env: [string, string][] | null }
const ENV_NAME = /^[A-Z][A-Z0-9_]*$/

function parseVbs(c: string): Parsed {
  const d = /sh\.CurrentDirectory = "((?:[^"]|"")*)"/.exec(c)?.[1]
  const n = /sh\.Run """((?:[^"]|"")*?)"" /.exec(c)?.[1]
  const env: [string, string][] = []
  for (const m of c.matchAll(/^env\("((?:[^"]|"")*)"\) = "((?:[^"]|"")*)"\r?$/gm)) env.push([vbsUnstr(m[1]), vbsUnstr(m[2])])
  return { dir: d !== undefined ? vbsUnstr(d) : null, node: n !== undefined ? vbsUnstr(n) : null, env: env.length ? env : null }
}

function parseCmd(c: string): Parsed {
  const d = /^cd \/d "([^"]*)"/m.exec(c)?.[1]
  const n = /^start "VINOH! Finanzas" \/min "([^"]*)"/m.exec(c)?.[1]
  const env: [string, string][] = []
  for (const m of c.matchAll(/^set "([A-Z][A-Z0-9_]*)=([^"]*)"\r?$/gm)) env.push([m[1], m[2].replace(/%%/g, '%')])
  return { dir: d !== undefined ? d.replace(/%%/g, '%') : null, node: n !== undefined ? n.replace(/%%/g, '%') : null, env: env.length ? env : null }
}

function parsePlist(c: string): Parsed {
  const d = /<key>WorkingDirectory<\/key>\s*<string>([^<]*)<\/string>/.exec(c)?.[1]
  const n = /<key>ProgramArguments<\/key>\s*<array>\s*<string>([^<]*)<\/string>/.exec(c)?.[1]
  const block = /<key>EnvironmentVariables<\/key>\s*<dict>([\s\S]*?)<\/dict>/.exec(c)?.[1]
  const env: [string, string][] = []
  // PATH no es una variable de VINOH!: se arma de nuevo con la carpeta del Node que corresponda.
  for (const m of (block ?? '').matchAll(/<key>([^<]*)<\/key>\s*<string>([^<]*)<\/string>/g)) if (unxml(m[1]) !== 'PATH') env.push([unxml(m[1]), unxml(m[2])])
  return { dir: d !== undefined ? unxml(d) : null, node: n !== undefined ? unxml(n) : null, env: env.length ? env : null }
}

function parseDesktop(c: string): Parsed {
  const d = /^Path=(.*)$/m.exec(c)?.[1]
  const e = /^Exec=(.*)$/m.exec(c)?.[1]
  const args = e !== undefined ? desktopExecArgs(undesktopString(e)) : []
  // Primero van las variables (NOMBRE=valor) y después Node y el lanzador.
  const firstCommand = args.findIndex((a) => !ENV_NAME.test(a.split('=')[0]) || !a.includes('='))
  const env = (firstCommand < 0 ? args : args.slice(0, firstCommand)).map((a): [string, string] => [a.slice(0, a.indexOf('=')), a.slice(a.indexOf('=') + 1)])
  return { dir: d !== undefined ? undesktopString(d) : null, node: firstCommand >= 0 ? args[firstCommand] : null, env: env.length ? env : null }
}

// ───────────────────────── Qué archivo usar en esta compu ─────────────────────────

interface Context {
  platform: AutostartPlatform
  /** Carpeta de inicio de sesión donde va el archivo. */
  dir: string
  /** El Node con el que arrancaría hoy. */
  node: string
  /** El archivo que se escribe al activar. */
  preferred: Entry
  /** Todos los archivos posibles (al desactivar se borran todos). */
  entries: Entry[]
  method: string
  warning: string | null
}

function windowsHasVbscript(): boolean {
  // En las pruebas (simulando Windows) se asume que sí, salvo que la prueba pida lo contrario.
  if (IN_MEMORY && process.env.VINOH_AUTOSTART_PLATFORM) return process.env.VINOH_AUTOSTART_VBS !== '0'
  const sys = path.join(process.env.SystemRoot || process.env.windir || 'C:\\Windows', 'System32')
  return fs.existsSync(path.join(sys, 'wscript.exe')) && fs.existsSync(path.join(sys, 'vbscript.dll'))
}

/** Dos rutas de carpeta, ¿son la misma? (En Windows y Mac, mayúsculas y minúsculas no distinguen.) */
function sameDir(a: string | null, b: string, p: AutostartPlatform): boolean {
  if (a === null) return false
  const norm = (x: string) => {
    const trimmed = x.replace(/[\\/]+$/, '')
    return p === 'linux' ? trimmed : trimmed.toLowerCase()
  }
  return norm(a) === norm(b)
}

/**
 * ¿La carpeta de VINOH! está donde macOS pide permiso para leer? (Escritorio, Documentos, Descargas,
 * iCloud y otras nubes, discos externos o de red.) Un programa que arranca solo no puede pedirlo bien.
 */
function macProtectedFolder(root: string): boolean {
  const home = os.homedir()
  const folders = ['Desktop', 'Documents', 'Downloads', path.join('Library', 'Mobile Documents'), path.join('Library', 'CloudStorage')].map((d) => path.join(home, d))
  return root.startsWith('/Volumes/') || folders.some((d) => root === d || root.startsWith(d + path.sep))
}

/** En Windows: ¿la carpeta está fuera del disco de la compu? Devuelve dónde (ej. "E:"), o null. */
function windowsOutsideSystemDrive(root: string): string | null {
  if (root.startsWith('\\\\')) return 'una carpeta de red'
  const drive = /^[a-z]:/i.exec(root)?.[0].toUpperCase()
  const system = (process.env.SystemDrive || 'C:').toUpperCase()
  return drive && drive !== system ? drive : null
}

// Saltos de línea y otros caracteres de control (y los separadores de línea de Unicode): no hay forma
// de anotarlos bien en ninguno de los cuatro formatos, y cortarían el archivo en dos.
const UNSAFE_CHARS = /[\u0000-\u001f\u007f\u2028\u2029]/

/** Si algo no se puede anotar sin ambigüedad, no se anota nada (mejor que anotar algo que arranque otra cosa). */
function assertRepresentable(p: AutostartPlatform, node: string, root: string, env: [string, string][]) {
  // Los nombres de las variables los pone el programa (VINOH_AUTOSTART, PORT…); al corregir un archivo
  // que ya existía salen de ese archivo, y uno editado a mano podría traer cualquier cosa.
  if (env.some(([k]) => !ENV_NAME.test(k))) {
    throw new AutostartError('El arranque automático tiene anotada una variable con un nombre que no reconocemos. Para dejarlo bien, tocá «Actualizar para esta carpeta» en Configuración → Arranque automático.')
  }
  const values = [node, root, ...env.map(([, v]) => v)]
  if (values.some((v) => UNSAFE_CHARS.test(v)) || (p === 'win32' && values.some((v) => v.includes('"')))) {
    throw new AutostartError(
      'El nombre de la carpeta de VINOH! (o el de la carpeta de Node o la de los datos) tiene caracteres que no se pueden anotar en el arranque automático. Mové VINOH! a una carpeta con un nombre simple y probá de nuevo.',
    )
  }
  // En Windows, la línea que arranca Node pasa por «Run», que reemplaza los %NOMBRE% que encuentra:
  // un Node en una carpeta con dos % en el nombre podría terminar siendo otra ruta.
  if (p === 'win32' && /%[^%]*%/.test(node)) {
    throw new AutostartError('Node está instalado en una carpeta con «%» en el nombre, y así no se puede anotar el arranque automático. Instalá Node en su lugar habitual y probá de nuevo.')
  }
  // En Linux las variables se pasan con «env NOMBRE=valor … node …»: un Node en una carpeta con «=»
  // se tomaría como una variable más.
  if (p === 'linux' && node.includes('=')) {
    throw new AutostartError('Node está instalado en una carpeta con «=» en el nombre, y así no se puede anotar el arranque automático. Instalá Node en su lugar habitual y probá de nuevo.')
  }
}

/** Solo para las pruebas: armar, leer y validar cada formato con rutas raras (espacios, tildes, $, %, comillas). */
export const _formats = { windowsVbs, windowsCmd, macPlist, linuxDesktop, parseVbs, parseCmd, parsePlist, parseDesktop, assertRepresentable }

function context(): Context | { reason: string } {
  const p = platform()
  if (!p) return { reason: 'En este sistema operativo el arranque automático no está disponible: abrí VINOH! con el archivo INICIAR.' }
  const dir = entryDir(p)
  if (!dir) return { reason: 'Este VINOH! está en modo de prueba (sin datos en disco): el arranque automático no se puede activar.' }
  const root = PROJECT_ROOT
  const script = path.join(root, 'scripts', 'iniciar.mjs')
  const node = nodeBinary(p)
  const entry = (file: string, encoding: Entry['encoding'], fn: typeof windowsVbs, parse: Entry['parse']): Entry => ({
    file,
    encoding,
    parse,
    generate: (n, env) => fn(n, script, root, env),
    build: (openBrowser) => fn(node, script, root, launchEnv(openBrowser)),
  })

  if (p === 'win32') {
    // .vbs en UTF-16: así funcionan carpetas con tildes o ñ (ej. C:\Users\María).
    const vbs = entry(path.join(dir, 'VINOH Finanzas.vbs'), 'utf16le-bom', windowsVbs, parseVbs)
    const cmd = entry(path.join(dir, 'VINOH Finanzas.cmd'), 'utf8', windowsCmd, parseCmd)
    const hasVbs = windowsHasVbscript()
    const outside = windowsOutsideSystemDrive(root)
    const warnings = [
      hasVbs ? null : 'Esta compu no tiene VBScript, así que VINOH! va a arrancar en una ventana minimizada en la barra de tareas: no la cierres (si la cerrás, VINOH! se apaga hasta que lo vuelvas a abrir).',
      outside
        ? `La carpeta de VINOH! no está en el disco de la compu (está en ${outside}). Si es un pendrive, un disco externo o una carpeta de red, el arranque automático solo funciona cuando está conectado, y abre lo que encuentre ahí. Lo más seguro es copiar la carpeta de VINOH! al disco de la compu y activarlo desde esa copia.`
        : null,
    ].filter(Boolean)
    return {
      platform: p,
      dir,
      node,
      preferred: hasVbs ? vbs : cmd,
      entries: [vbs, cmd],
      method: hasVbs
        ? 'Un acceso en tu carpeta «Inicio» de Windows: al iniciar sesión arranca VINOH! sin ventana negra.'
        : 'Un acceso en tu carpeta «Inicio» de Windows: al iniciar sesión arranca VINOH! en una ventana minimizada.',
      warning: warnings.length ? warnings.join(' ') : null,
    }
  }
  if (p === 'darwin') {
    const plist = entry(path.join(dir, `${MAC_LABEL}.plist`), 'utf8', macPlist, parsePlist)
    return {
      platform: p,
      dir,
      node,
      preferred: plist,
      entries: [plist],
      method: 'Un «LaunchAgent» de macOS: al iniciar sesión arranca VINOH! en segundo plano (macOS puede avisarte «Se agregó un elemento en segundo plano: node»; es esto).',
      warning: macProtectedFolder(root)
        ? 'La carpeta de VINOH! está en un lugar donde macOS pide permiso para leer (Escritorio, Documentos, Descargas, iCloud u otra nube, o un disco externo). Al arrancar solo, macOS puede mostrar un aviso sobre «node»: tocá «Permitir». Si al prender la compu no arranca, mové la carpeta de VINOH! a tu carpeta de usuario y volvé a activar esta opción.'
        : null,
    }
  }
  const desktop = entry(path.join(dir, 'vinoh-finanzas.desktop'), 'utf8', linuxDesktop, parseDesktop)
  return {
    platform: p,
    dir,
    node,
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

function rmQuiet(file: string) {
  try {
    fs.unlinkSync(file)
  } catch {
    /* no estaba */
  }
}

const TEMP_NAME = /^\.vinoh-autostart-\d+\.tmp$/

/** Borra temporales propios que hayan quedado de un intento cortado (al lado de la carpeta de inicio, o adentro). */
function removeStrayTemps(ctx: Context) {
  for (const e of ctx.entries) rmQuiet(`${e.file}.tmp`)
  try {
    const parent = path.dirname(ctx.dir)
    for (const f of fs.readdirSync(parent)) if (TEMP_NAME.test(f)) rmQuiet(path.join(parent, f))
  } catch {
    /* la carpeta todavía no existe */
  }
}

/**
 * Escribe el archivo completo en un temporal y recién después lo pone en su lugar: en la carpeta de
 * inicio nunca queda un archivo a medias. El temporal va AL LADO de esa carpeta, no adentro: Windows
 * abre al iniciar sesión todo lo que encuentra en «Inicio», también un temporal olvidado.
 */
function writeEntry(ctx: Context, e: Entry, content: string) {
  const tmp = path.join(path.dirname(ctx.dir), `.vinoh-autostart-${process.pid}.tmp`)
  try {
    fs.mkdirSync(ctx.dir, { recursive: true })
    const fd = fs.openSync(tmp, 'w', 0o644)
    try {
      fs.writeFileSync(fd, encode(e, content))
      fs.fsyncSync(fd) // que esté en el disco antes de ocupar su lugar (si se corta la luz, no queda vacío)
    } finally {
      fs.closeSync(fd)
    }
    fs.renameSync(tmp, e.file)
  } catch (err) {
    rmQuiet(tmp)
    throw new AutostartError(`No pudimos anotar el arranque automático en ${ctx.dir} (${(err as Error).message}). Revisá que esa carpeta se pueda escribir.`)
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
  const base = { current_dir: PROJECT_ROOT, target_dir: null, other_folder: false, file: null, warning: null, log_file: null }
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
  const parsed = found.e.parse(content)
  const exact = [true, false].find((ob) => found.e.build(ob) === content)
  const browser = parsed.env?.find(([k]) => k === 'VINOH_OPEN_BROWSER')?.[1]
  return {
    ...status,
    enabled: true,
    file: found.e.file,
    open_browser: exact ?? (browser !== undefined ? browser !== '0' : !/VINOH_OPEN_BROWSER[^0-9]{0,30}0/.test(content)),
    // Desactualizado: no es exactamente lo que se anotaría hoy, o es de un tipo de archivo que esta
    // compu ya no usa (quedó un .vbs y ya no hay VBScript: figuraría activado pero no arrancaría).
    outdated: exact === undefined || found.e.file !== ctx.preferred.file,
    target_dir: parsed.dir,
    other_folder: !sameDir(parsed.dir, PROJECT_ROOT, ctx.platform),
  }
}

/**
 * Activa o desactiva. `takeOver`: confirma que se quiere apuntar a ESTA carpeta un arranque que hoy
 * abre otra (o que no se pudo leer). Sin esa confirmación no se pisa: cambiar una opción desde una
 * copia de VINOH! no puede repuntar en silencio el arranque de la otra.
 */
export function setAutostart(enabled: boolean, openBrowser: boolean, opts: { takeOver?: boolean } = {}): AutostartStatus {
  const ctx = context()
  if ('reason' in ctx) throw new AutostartError(ctx.reason)
  if (enabled) {
    const now = autostartStatus()
    if (now.enabled && now.other_folder && !opts.takeOver) {
      throw new AutostartError(
        now.target_dir
          ? `El arranque automático ya está activado para otra carpeta (${now.target_dir}). Si querés que abra esta, tocá «Actualizar para esta carpeta».`
          : 'El arranque automático tiene un archivo que no pudimos leer. Para dejarlo bien para esta carpeta, tocá «Actualizar para esta carpeta».',
      )
    }
    const env = launchEnv(openBrowser)
    assertRepresentable(ctx.platform, ctx.node, PROJECT_ROOT, env)
    writeEntry(ctx, ctx.preferred, ctx.preferred.generate(ctx.node, env))
    for (const e of ctx.entries) if (e.file !== ctx.preferred.file) removeEntry(e)
  } else {
    for (const e of ctx.entries) removeEntry(e)
  }
  removeStrayTemps(ctx)
  return autostartStatus()
}

/**
 * Al abrir VINOH!: si el arranque automático es de ESTA carpeta pero ya no podría arrancar —apunta a
 * un Node que no existe más (se actualizó o cambió de lugar), o es un tipo de archivo que esta compu
 * ya no corre— se corrige solo, cambiando únicamente eso: la carpeta de datos, el puerto y la opción
 * del navegador quedan como estaban anotados. Si es de otra carpeta, o no se puede leer, no se toca:
 * lo decide la persona desde Configuración. Devuelve un aviso para la consola, o null.
 */
export function refreshAutostartIfStale(): string | null {
  const ctx = context()
  if ('reason' in ctx) return null
  removeStrayTemps(ctx)
  const st = autostartStatus()
  if (!st.enabled || !st.outdated) return null
  const found = ctx.entries.find((e) => e.file === st.file)
  const content = found ? readEntry(found) : null
  if (!found || content === null) return null
  const parsed = found.parse(content)
  const fixHint = 'entrá a Configuración → Arranque automático y tocá «Actualizar para esta carpeta»'
  if (parsed.dir === null) return `No pudimos leer el archivo del arranque automático (${found.file}). Para dejarlo bien, ${fixHint}.`
  if (!sameDir(parsed.dir, PROJECT_ROOT, ctx.platform)) return `El arranque automático abre VINOH! desde otra carpeta (${parsed.dir}). Si querés que abra esta, ${fixHint}.`
  const nodeGone = parsed.node !== null && !fs.existsSync(parsed.node)
  const wrongKind = found.file !== ctx.preferred.file
  if (!nodeGone && !wrongKind) return null // arrancaría igual: se respeta como está
  // Sin variables legibles (o con alguna de nombre raro: un archivo editado a mano) no se reescribe solo.
  if (parsed.env === null || parsed.env.some(([k]) => !ENV_NAME.test(k))) return `El arranque automático necesita una corrección que no pudimos hacer solos. Para dejarlo bien, ${fixHint}.`
  const node = nodeGone || parsed.node === null ? ctx.node : parsed.node
  assertRepresentable(ctx.platform, node, PROJECT_ROOT, parsed.env)
  writeEntry(ctx, ctx.preferred, ctx.preferred.generate(node, parsed.env))
  for (const e of ctx.entries) if (e.file !== ctx.preferred.file) removeEntry(e)
  return nodeGone
    ? 'El arranque automático apuntaba a una versión de Node que ya no está: lo actualizamos.'
    : 'El arranque automático usaba un tipo de archivo que esta compu ya no puede correr: lo pasamos al que sí.'
}
