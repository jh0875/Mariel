// El arranque de verdad (server/index.ts y scripts/iniciar.mjs) con PROCESOS REALES y datos en disco:
// qué pasa cuando se abre VINOH! y ya hay uno andando.
// - Si es este mismo (misma carpeta del programa, mismos datos): «ya estaba abierto», salida 80.
// - Si es otro (otros datos) en el mismo puerto: se avisa que es OTRO, salida 81.
// - Si otro proceso ya usa estos datos (aunque esté en otro puerto): no se toca nada de la carpeta
//   de datos y, si no contesta, salida 81. Lo garantiza el candado de lib/instance-lock.ts.
// Y qué pasa cuando arranca con una restauración de copia que quedó sin terminar y todavía no se puede
// deshacer: abre igual, en modo limitado, y se arregla solo cuando se puede.
// Las pruebas usan una carpeta HOME temporal: al arrancar, el programa revisa el arranque automático
// del usuario, y acá no se toca el de esta computadora.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { migrate } from '../db'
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

/** GET a la API de un VINOH! de la prueba. null = no contestó. */
function get(p: number, route: string): Promise<{ status: number; body: any } | null> {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port: p, path: `/api${route}`, agent: false, timeout: 3000 }, (res) => {
      let text = ''
      res.setEncoding('utf8')
      res.on('data', (c: string) => (text += c))
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode ?? 0, body: JSON.parse(text) })
        } catch {
          resolve(null)
        }
      })
    })
    req.on('timeout', () => req.destroy())
    req.on('error', () => resolve(null))
  })
}

async function health(p: number): Promise<{ app?: string; dir?: string; data_dir?: string | null } | null> {
  return (await get(p, '/health'))?.body ?? null
}

/** Espera a que el VINOH! de la prueba conteste (o tira con lo que mostró, si no arrancó). */
async function waitUntilUp(child: ChildProcess, p: number, output: () => string) {
  const deadline = Date.now() + 60_000
  while (Date.now() < deadline) {
    if ((await health(p))?.app === 'VINOH! Finanzas') return
    if (child.exitCode !== null) break
    await new Promise((r) => setTimeout(r, 200))
  }
  throw new Error(`VINOH! no arrancó:\n${output()}`)
}

async function stop(child: ChildProcess | null, p: number) {
  if (!child) return
  const gone = child.exitCode === null ? once(child, 'exit') : null
  killTree(child)
  await gone
  // Cortar es inmediato, pero el sistema puede tardar un instante en soltar el puerto y los archivos.
  for (let i = 0; i < 50 && (await health(p)) !== null; i++) await new Promise((r) => setTimeout(r, 100))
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
  await waitUntilUp(first, port, () => firstOutput)
}, 70_000)

afterAll(async () => {
  await stop(first, port)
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

describe('Arrancar con una restauración que quedó sin terminar y todavía no se puede deshacer', () => {
  // Así queda el disco si el programa se cortó después de poner la copia nueva y antes de confirmar:
  // el diario, la base real apartada… y acá, en el lugar de la base, algo que no se deja reemplazar
  // (una carpeta: hace de "archivo tomado por otro programa", y falla igual en cualquier sistema).
  const DATA_C = path.join(BASE, 'datos C')
  const BLOCKER = path.join(DATA_C, 'vinoh.db')
  let child: ChildProcess | null = null
  let portC = 0
  let output = ''

  beforeAll(async () => {
    fs.mkdirSync(DATA_C, { recursive: true })
    const real = new DatabaseSync(path.join(DATA_C, 'vinoh.db.previous'))
    migrate(real)
    real.exec("INSERT INTO products (name, price_retail) VALUES ('Dato real', 1000)")
    real.close()
    fs.writeFileSync(path.join(DATA_C, 'vinoh.db.restore.json'), JSON.stringify({ v: 1, had_wal: false }))
    fs.mkdirSync(BLOCKER)
    fs.writeFileSync(path.join(BLOCKER, 'ocupado'), 'x')
    portC = await freePort()
    child = start(SERVER, childEnv(DATA_C, portC))
    child.stdout?.on('data', (c) => (output += String(c)))
    child.stderr?.on('data', (c) => (output += String(c)))
    await waitUntilUp(child, portC, () => output)
  }, 70_000)

  afterAll(async () => {
    await stop(child, portC)
  })

  it('no se cierra: abre en modo limitado, explica qué pasa y no abre ni crea ninguna base', async () => {
    expect(output).toMatch(/Una restauración de copia quedó sin terminar/)
    expect(output).toMatch(/lo sigue intentando solo/)
    const r = await get(portC, '/settings')
    expect(r?.status).toBe(503)
    expect(r?.body.code).toBe('restore_pending')
    expect(r?.body.error).toMatch(/Tus datos están a salvo/)
    // La base real sigue apartada, con su diario; nada se borró ni se creó en su lugar.
    expect(fs.existsSync(path.join(DATA_C, 'vinoh.db.previous'))).toBe(true)
    expect(fs.existsSync(path.join(DATA_C, 'vinoh.db.restore.json'))).toBe(true)
    expect(fs.statSync(BLOCKER).isDirectory()).toBe(true)
    expect(fs.existsSync(path.join(DATA_C, 'backups'))).toBe(false) // tampoco hizo "la copia del día" de algo que no son tus datos
  })

  it('cuando se puede, se arregla solo (sin reiniciar): vuelven los datos reales y el programa funciona normal', async () => {
    fs.rmSync(BLOCKER, { recursive: true }) // el "otro programa" suelta el archivo
    // Nadie pide nada: lo reintenta el propio programa cada pocos segundos.
    const deadline = Date.now() + 30_000
    while (Date.now() < deadline && !/tus datos volvieron a su lugar/.test(output)) await new Promise((r) => setTimeout(r, 250))
    expect(output).toMatch(/tus datos volvieron a su lugar/)
    const products = await get(portC, '/products')
    expect(products?.status).toBe(200)
    expect((products?.body as { name: string }[]).map((p) => p.name)).toEqual(['Dato real'])
    expect((await get(portC, '/settings'))?.status).toBe(200)
    expect(fs.existsSync(path.join(DATA_C, 'vinoh.db.previous'))).toBe(false)
    expect(fs.existsSync(path.join(DATA_C, 'vinoh.db.restore.json'))).toBe(false)
    // Y ahora sí, la copia del día (de los datos reales).
    expect(fs.readdirSync(path.join(DATA_C, 'backups')).some((f) => f.startsWith('vinoh-auto-'))).toBe(true)
  }, 45_000)
})
