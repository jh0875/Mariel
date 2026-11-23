// El arranque de verdad (server/index.ts y scripts/iniciar.mjs) con PROCESOS REALES y datos en disco:
// qué pasa cuando se abre VINOH! y ya hay uno andando.
// - Si es este mismo (misma carpeta del programa, mismos datos): «ya estaba abierto», salida 80.
// - Si es otro (otros datos) en el mismo puerto: se avisa que es OTRO, salida 81.
// - Si otro proceso ya usa estos datos (aunque esté en otro puerto): no se toca nada de la carpeta
//   de datos y, si no contesta, salida 81. Lo garantiza el candado de lib/instance-lock.ts.
// Las pruebas usan una carpeta HOME temporal: al arrancar, el programa revisa el arranque automático
// del usuario, y acá no se toca el de esta computadora.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { PROJECT_ROOT } from '../paths'

const BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'vinoh-arranque-'))
const HOME = path.join(BASE, 'home')
const DATA_A = path.join(BASE, 'datos A')
const DATA_B = path.join(BASE, 'datos B')
const TSX = path.join(PROJECT_ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs')
const SERVER = [TSX, path.join(PROJECT_ROOT, 'server', 'index.ts')]
const LAUNCHER = [path.join(PROJECT_ROOT, 'scripts', 'iniciar.mjs')]
const WINDOWS = process.platform === 'win32'

/**
 * Arranca un programa como lo arranca el lanzador (con tsx, que a su vez abre otro proceso). En su
 * propio grupo de procesos, para poder cortarlo ENTERO al terminar: cortar solo al primero dejaría al
 * servidor de la prueba andando para siempre.
 */
function start(args: string[], env: NodeJS.ProcessEnv): ChildProcess {
  return spawn(process.execPath, args, { cwd: PROJECT_ROOT, env, stdio: ['ignore', 'pipe', 'pipe'], detached: !WINDOWS, windowsHide: true })
}

/** Corta el programa y todo lo que haya abierto. */
function killTree(child: ChildProcess) {
  if (child.pid === undefined) return
  if (WINDOWS) {
    spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
    return
  }
  try {
    process.kill(-child.pid, 'SIGKILL') // el grupo entero
  } catch {
    /* ya no quedaba nadie */
  }
}

let port = 0
let first: ChildProcess | null = null
let firstOutput = ''

function childEnv(dataDir: string, p: number): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME,
    USERPROFILE: HOME,
    APPDATA: path.join(HOME, 'AppData', 'Roaming'),
    XDG_CONFIG_HOME: '',
    VINOH_DATA_DIR: dataDir,
    VINOH_OPEN_BROWSER: '0',
    PORT: String(p),
  }
  delete env.VINOH_AUTOSTART
  return env
}

async function freePort(): Promise<number> {
  const srv = net.createServer()
  srv.listen(0, '127.0.0.1')
  await once(srv, 'listening')
  const p = (srv.address() as net.AddressInfo).port
  srv.close()
  await once(srv, 'close')
  return p
}

function health(p: number): Promise<{ app?: string; dir?: string; data_dir?: string | null } | null> {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port: p, path: '/api/health', agent: false, timeout: 1000 }, (res) => {
      let text = ''
      res.setEncoding('utf8')
      res.on('data', (c: string) => (text += c))
      res.on('end', () => {
        try {
          resolve(JSON.parse(text))
        } catch {
          resolve(null)
        }
      })
    })
    req.on('timeout', () => req.destroy())
    req.on('error', () => resolve(null))
  })
}

/** Corre un programa hasta que termina solo. Si no termina a tiempo, se lo corta y `code` queda en null. */
async function run(args: string[], env: NodeJS.ProcessEnv, timeoutMs: number): Promise<{ code: number | null; out: string }> {
  const child = start(args, env)
  let out = ''
  child.stdout?.on('data', (c) => (out += String(c)))
  child.stderr?.on('data', (c) => (out += String(c)))
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    killTree(child)
  }, timeoutMs)
  const [code] = (await once(child, 'exit')) as [number | null]
  clearTimeout(timer)
  killTree(child) // por si dejó algo abierto (no debería: en estos casos el programa sale solo)
  return { code: timedOut ? null : code, out }
}

beforeAll(async () => {
  port = await freePort()
  first = start(SERVER, childEnv(DATA_A, port))
  first.stdout?.on('data', (c) => (firstOutput += String(c)))
  first.stderr?.on('data', (c) => (firstOutput += String(c)))
  const deadline = Date.now() + 60_000
  while (Date.now() < deadline) {
    if ((await health(port))?.app === 'VINOH! Finanzas') return
    if (first.exitCode !== null) break
    await new Promise((r) => setTimeout(r, 200))
  }
  throw new Error(`El primer VINOH! no arrancó:\n${firstOutput}`)
}, 70_000)

afterAll(async () => {
  if (first) {
    const gone = first.exitCode === null ? once(first, 'exit') : null
    killTree(first)
    await gone
    // Cortar es inmediato, pero el sistema puede tardar un instante en soltar el puerto y los archivos.
    for (let i = 0; i < 50 && (await health(port)) !== null; i++) await new Promise((r) => setTimeout(r, 100))
  }
  fs.rmSync(BASE, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
})

describe('Abrir VINOH! cuando ya hay uno andando', () => {
  it('el que anda dice quién es: la carpeta del programa y la de sus datos', async () => {
    expect(await health(port)).toMatchObject({ app: 'VINOH! Finanzas', dir: PROJECT_ROOT, data_dir: DATA_A })
  })

  it('si es ESTE mismo (misma carpeta y mismos datos): «ya estaba abierto» y salida 80, desde el lanzador y desde el servidor', async () => {
    for (const program of [LAUNCHER, SERVER]) {
      const r = await run(program, childEnv(DATA_A, port), 30_000)
      expect(r.out).toMatch(/VINOH! ya estaba abierto/)
      expect(r.out).not.toMatch(/es OTRO/)
      expect(r.code, r.out).toBe(80)
    }
  }, 70_000)

  it('si es OTRO (otros datos) en el mismo puerto: avisa cuál está abierto y sale con 81, sin decir «ya estaba abierto»', async () => {
    for (const program of [LAUNCHER, SERVER]) {
      const r = await run(program, childEnv(DATA_B, port), 30_000)
      expect(r.out).toMatch(/pero es OTRO: no es este/)
      expect(r.out).toContain(DATA_A) // dice cuál es el que está abierto…
      expect(r.out).toContain(DATA_B) // …y cuál es este
      expect(r.out).toMatch(/Este NO se abrió/)
      expect(r.out).not.toMatch(/ya estaba abierto/)
      expect(r.code, r.out).toBe(81)
    }
  }, 70_000)

  it('si otro proceso ya usa ESTOS datos (aunque no conteste en este puerto): no toca nada de la carpeta de datos y sale con 81', async () => {
    // Un archivo de trabajo que la limpieza del arranque borraría (queda así cuando una restauración
    // está en curso). El segundo programa no puede tocarlo: los datos son del que ya está andando.
    const staging = path.join(DATA_A, 'vinoh.db.restoring')
    fs.writeFileSync(staging, 'restauración en curso del otro programa')
    const before = fs.readdirSync(DATA_A).sort()
    const otherPort = await freePort()
    const t0 = Date.now()
    const r = await run(SERVER, childEnv(DATA_A, otherPort), 60_000)
    expect(r.out).toMatch(/Ya hay un VINOH! usando estos datos; esperamos a que conteste/)
    expect(r.out).toMatch(/Ya hay un VINOH! usando estos datos, pero no contestó/)
    expect(r.code, r.out).toBe(81)
    expect(Date.now() - t0).toBeGreaterThan(15_000) // lo esperó un rato antes de rendirse (podía estar arrancando)
    expect(fs.readFileSync(staging, 'utf8')).toBe('restauración en curso del otro programa')
    expect(fs.readdirSync(DATA_A).sort()).toEqual(before)
    // …y el que estaba andando sigue andando, con sus datos.
    expect(await health(port)).toMatchObject({ app: 'VINOH! Finanzas', data_dir: DATA_A })
    expect(await health(otherPort)).toBeNull()
    fs.rmSync(staging)
  }, 90_000)
})
