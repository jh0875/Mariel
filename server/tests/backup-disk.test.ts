// Copias de seguridad y restauración CON DISCO (no en memoria): una carpeta de datos temporal.
// Se fija VINOH_DATA_DIR antes de importar la base (vitest corre cada archivo en su propio proceso).
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'vinoh-backup-test-'))
process.env.VINOH_DATA_DIR = DIR

const dbMod = await import('../db')
const backup = await import('../lib/backup')
const { createApp } = await import('../app')
const { DB_PATH, BACKUP_DIR, closeDatabase, run, scalar, tx } = dbMod

let server: Server
let base = ''

async function call(method: string, p: string, body?: BodyInit, headers: Record<string, string> = {}) {
  const res = await fetch(`${base}/api${p}`, { method, body, headers: method === 'GET' ? headers : { 'X-VINOH': '1', ...headers } })
  const text = await res.text()
  let json: any = text
  try {
    json = text ? JSON.parse(text) : null
  } catch {
    /* no es JSON */
  }
  return { status: res.status, body: json }
}
const upload = (buf: Buffer | Uint8Array) => call('POST', '/backups/restore-upload', new Uint8Array(buf), { 'Content-Type': 'application/octet-stream' })

/** Muchas filas, así la base ocupa bastantes páginas y se puede "romper" el medio del archivo. */
function seed(name: string, rows = 3000) {
  run('INSERT INTO products (name, price_retail) VALUES (?, 1000)', [name])
  const acc = scalar<number>('SELECT id FROM accounts ORDER BY id LIMIT 1')
  tx(() => {
    for (let i = 0; i < rows; i++) {
      run("INSERT INTO payments (date, account_id, direction, amount, ref_type, description) VALUES ('2026-01-01', ?, 'in', 10, 'aporte', ?)", [acc, `${name} movimiento de prueba número ${i} con texto para ocupar lugar`])
    }
  })
}
const productNames = () => (dbMod.all<{ name: string }>('SELECT name FROM products ORDER BY id') as { name: string }[]).map((r) => r.name)

function backups() {
  return fs.readdirSync(BACKUP_DIR).filter((f) => f.endsWith('.db'))
}

/** Copia de la base con los bytes del medio en cero (como una copia cortada o un pendrive con problemas). */
function corruptCopy(src: string, dest: string) {
  const buf = fs.readFileSync(src)
  const page = 4096
  const pages = Math.floor(buf.length / page)
  expect(pages).toBeGreaterThan(20)
  buf.fill(0, page * Math.floor(pages / 3), page * Math.floor((2 * pages) / 3))
  fs.writeFileSync(dest, buf)
}

/** Copia de la base con otra marca de versión. */
function withUserVersion(src: string, dest: string, v: number) {
  fs.copyFileSync(src, dest)
  const c = new DatabaseSync(dest)
  c.exec(`PRAGMA user_version = ${v}`)
  c.close()
}

beforeAll(async () => {
  const app = createApp()
  server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s))
  })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()))
  closeDatabase()
  fs.rmSync(DIR, { recursive: true, force: true })
})

let good = ''
beforeEach(async () => {
  // Estado conocido: base sana con "Original" + una copia buena de ese estado.
  await call('POST', '/data/reset')
  seed('Original')
  const made = await call('POST', '/backups')
  expect(made.status).toBe(201)
  good = path.join(BACKUP_DIR, made.body.file)
})
afterEach(() => {
  vi.useRealTimers()
})

describe('Restaurar una copia sana', () => {
  it('vuelve al estado de la copia y guarda antes una copia "antes de restaurar"', async () => {
    run("INSERT INTO products (name, price_retail) VALUES ('Agregado después', 1)")
    expect(productNames()).toContain('Agregado después')
    const r = await call('POST', `/backups/${path.basename(good)}/restore`)
    expect(r.status).toBe(200)
    expect(productNames()).toEqual(['Original'])
    expect(backups().some((f) => f.startsWith('vinoh-antes-de-restaurar-'))).toBe(true)
    expect((await call('GET', '/dashboard')).status).toBe(200)
    // Sin archivos de trabajo colgados.
    expect(fs.existsSync(DB_PATH + '.restoring')).toBe(false)
    expect(fs.existsSync(DB_PATH + '.previous')).toBe(false)
    expect(fs.existsSync(DB_PATH + '.restore.json')).toBe(false)
    expect(fs.readdirSync(BACKUP_DIR).filter((f) => f.includes('.tmp'))).toEqual([])
  })

  it('mientras no está confirmada, el diario y la base anterior siguen en el disco; al confirmar se van', () => {
    let during: { journal: unknown; previous: boolean } | null = null
    backup.restoreFromFile(good, {
      afterOpen: () => {
        during = { journal: JSON.parse(fs.readFileSync(DB_PATH + '.restore.json', 'utf8')).had_wal, previous: fs.existsSync(DB_PATH + '.previous') }
      },
    })
    expect(during).toEqual({ journal: false, previous: true })
    expect(fs.existsSync(DB_PATH + '.restore.json')).toBe(false)
    expect(fs.existsSync(DB_PATH + '.previous')).toBe(false)
    expect(productNames()).toEqual(['Original'])
  })

  it('también desde un archivo subido', async () => {
    run("INSERT INTO products (name, price_retail) VALUES ('Agregado después', 1)")
    const r = await upload(fs.readFileSync(good))
    expect(r.status).toBe(200)
    expect(productNames()).toEqual(['Original'])
  })
})

describe('Copias dañadas o incompatibles: se rechazan sin tocar los datos', () => {
  it('una copia con el medio en cero (cortada) → 400 "dañada"; los datos actuales siguen igual', async () => {
    run("INSERT INTO products (name, price_retail) VALUES ('Dato actual', 1)")
    const bad = path.join(DIR, 'rota.db')
    corruptCopy(good, bad)
    const before = backups().length
    const r = await upload(fs.readFileSync(bad))
    expect(r.status).toBe(400)
    expect(r.body.error).toMatch(/está dañada/)
    expect(r.body.error).toMatch(/no se tocaron/)
    expect(productNames()).toEqual(['Original', 'Dato actual'])
    expect(backups().length).toBe(before) // ni siquiera hizo la copia "antes de restaurar"
    for (const p of ['/dashboard', '/reports/pnl', '/system']) expect((await call('GET', p)).status, p).toBe(200)
  })

  it('una copia sin marca de versión (user_version 0) → 400 y el programa sigue andando (y vuelve a arrancar)', async () => {
    const v0 = path.join(DIR, 'v0.db')
    withUserVersion(good, v0, 0)
    const r = await upload(fs.readFileSync(v0))
    expect(r.status).toBe(400)
    expect(r.body.error).toMatch(/marca de versión/)
    expect((await call('GET', '/dashboard')).status).toBe(200)
    // Reabrir la base (como al reiniciar el programa) funciona.
    closeDatabase()
    expect(productNames()).toEqual(['Original'])
  })

  it('una copia de una versión más nueva del programa → 400 con qué hacer', async () => {
    const v99 = path.join(DIR, 'v99.db')
    withUserVersion(good, v99, 99)
    const r = await upload(fs.readFileSync(v99))
    expect(r.status).toBe(400)
    expect(r.body.error).toMatch(/versión más nueva/)
    expect(productNames()).toEqual(['Original'])
  })

  it('una base SQLite que no es de VINOH! (le faltan tablas) → 400', async () => {
    const other = path.join(DIR, 'otra.db')
    const c = new DatabaseSync(other)
    c.exec('CREATE TABLE products (id INTEGER); CREATE TABLE sales (id INTEGER); CREATE TABLE payments (id INTEGER); PRAGMA user_version = 1')
    c.close()
    const r = await upload(fs.readFileSync(other))
    expect(r.status).toBe(400)
    expect(r.body.error).toMatch(/no es una copia completa de VINOH!/)
    expect(productNames()).toEqual(['Original'])
  })

  it('un archivo con la cabecera de SQLite pero basura adentro → 400', async () => {
    const junk = Buffer.alloc(8192, 7)
    Buffer.from('SQLite format 3\0', 'latin1').copy(junk, 0)
    const r = await upload(junk)
    expect(r.status).toBe(400)
    expect(productNames()).toEqual(['Original'])
  })
})

describe('Con la base actual dañada', () => {
  it('se puede volver a una copia buena (la copia "antes de restaurar" se hace igual, tal cual)', async () => {
    closeDatabase()
    corruptCopy(DB_PATH, DB_PATH + '.tmp-corrupt')
    for (const ext of ['-wal', '-shm']) fs.rmSync(DB_PATH + ext, { force: true })
    fs.renameSync(DB_PATH + '.tmp-corrupt', DB_PATH)
    // La base rota da un error en castellano, no el de SQLite en inglés.
    const dash = await call('GET', '/reports/pnl?from=2026-01-01&to=2026-01-31')
    if (dash.status !== 200) expect(dash.body.error).toMatch(/base de datos está dañada|algo salió mal/)
    // Una copia a mano falla con mensaje claro y sin dejar un archivo vacío.
    const before = backups()
    const make = await call('POST', '/backups')
    if (make.status !== 201) {
      expect(make.body.error).toMatch(/dañada|No se pudo hacer la copia/)
      expect(backups()).toEqual(before)
    }
    const r = await call('POST', `/backups/${path.basename(good)}/restore`)
    expect(r.status).toBe(200)
    expect(productNames()).toEqual(['Original'])
    expect(backups().some((f) => f.startsWith('vinoh-antes-de-restaurar-'))).toBe(true)
    expect((await call('GET', '/dashboard')).status).toBe(200)
  })

  it('si el archivo ni siquiera es una base, el programa igual se puede armar (sin abrirla) para volver a una copia', async () => {
    closeDatabase()
    for (const ext of ['-wal', '-shm']) fs.rmSync(DB_PATH + ext, { force: true })
    fs.writeFileSync(DB_PATH, Buffer.alloc(8192, 9))
    // Así arranca server/index.ts: el arranque normal falla con un error "de base dañada"…
    let startError: unknown = null
    try {
      createApp()
    } catch (err) {
      startError = err
    }
    expect(backup.isCorruptError(startError)).toBe(true)
    // …y entonces arma la aplicación sin abrir la base.
    const app2 = createApp({ skipDatabase: true })
    const server2: Server = await new Promise((resolve) => {
      const s = app2.listen(0, '127.0.0.1', () => resolve(s))
    })
    const base2 = `http://127.0.0.1:${(server2.address() as AddressInfo).port}/api`
    try {
      // Las pantallas reciben un error en castellano, con un código para mostrar el aviso.
      const settings = await fetch(`${base2}/settings`)
      expect(settings.status).toBe(500)
      expect(await settings.json()).toMatchObject({ code: 'db_damaged', error: expect.stringMatching(/Copias de seguridad/) })
      // Las copias se listan sin abrir la base, y restaurar funciona.
      const list = (await (await fetch(`${base2}/backups`)).json()) as { backups: { file: string }[] }
      expect(list.backups.map((b) => b.file)).toContain(path.basename(good))
      const r = await fetch(`${base2}/backups/${path.basename(good)}/restore`, { method: 'POST', headers: { 'X-VINOH': '1' } })
      expect(r.status).toBe(200)
      expect((await fetch(`${base2}/settings`)).status).toBe(200)
      expect(productNames()).toEqual(['Original'])
    } finally {
      await new Promise<void>((r) => server2.close(() => r()))
    }
  })
})

describe('Limpieza y cupos de copias', () => {
  it('no lista ni deja copias vacías; al arrancar borra archivos de trabajo y recupera una base a medio cambiar', () => {
    fs.writeFileSync(path.join(BACKUP_DIR, 'vinoh-manual-2026-01-01-10-00-00-000.db'), '')
    fs.writeFileSync(path.join(BACKUP_DIR, 'upload-123.tmp'), 'x')
    fs.writeFileSync(path.join(BACKUP_DIR, 'upload-123.tmp-wal'), 'x')
    fs.writeFileSync(DB_PATH + '.restoring', 'x')
    expect(backup.listBackups().some((b) => b.size === 0)).toBe(false)
    backup.cleanupLeftovers()
    expect(fs.existsSync(path.join(BACKUP_DIR, 'vinoh-manual-2026-01-01-10-00-00-000.db'))).toBe(false)
    expect(fs.existsSync(path.join(BACKUP_DIR, 'upload-123.tmp'))).toBe(false)
    expect(fs.existsSync(path.join(BACKUP_DIR, 'upload-123.tmp-wal'))).toBe(false)
    expect(fs.existsSync(DB_PATH + '.restoring')).toBe(false)

    // El programa se cortó justo después de apartar la base: al arrancar, vuelve a su lugar.
    closeDatabase()
    for (const ext of ['', '-wal', '-shm']) if (fs.existsSync(DB_PATH + ext)) fs.renameSync(DB_PATH + ext, DB_PATH + '.previous' + ext)
    backup.cleanupLeftovers()
    expect(fs.existsSync(DB_PATH)).toBe(true)
    expect(productNames()).toEqual(['Original'])
  })

  it('la limpieza también borra los diarios ya confirmados o descartados que quedaron sin borrar, y nunca una copia que no se pudo medir', () => {
    const retired = [`${JOURNAL}.confirmada-123-456`, `${JOURNAL}.descartado-123-456`]
    for (const f of retired) fs.writeFileSync(f, '{}')
    const keep = `${JOURNAL}.otra-cosa` // no es del programa: no se toca
    fs.writeFileSync(keep, '{}')
    // Una copia buena que justo ahora no se deja revisar: ante la duda, no se borra (no es "una copia vacía").
    const lock = failStat(good)
    try {
      backup.cleanupLeftovers()
    } finally {
      lock.mockRestore()
    }
    for (const f of retired) expect(fs.existsSync(f), f).toBe(false)
    expect(fs.existsSync(keep)).toBe(true)
    expect(fs.statSync(good).size).toBeGreaterThan(0)
    fs.rmSync(keep)
  })

  it('si no puede recuperar la base a medio cambiar, no abre ninguna base y no borra nada (ni crea una vacía); lo reintenta en cada intento', () => {
    closeDatabase()
    for (const ext of ['', '-wal', '-shm']) if (fs.existsSync(DB_PATH + ext)) fs.renameSync(DB_PATH + ext, DB_PATH + '.previous' + ext)
    // Un antivirus (u OneDrive) tiene el archivo tomado: no se puede mover.
    const busy = vi.spyOn(fs, 'renameSync').mockImplementation(() => {
      throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' })
    })
    try {
      expect(() => backup.cleanupLeftovers()).toThrow(backup.RecoveryError)
      expect(() => backup.cleanupLeftovers()).toThrow(backup.RecoveryError) // y lo mismo en cada intento
      expect(() => dbMod.db()).toThrow(backup.RecoveryError) // tampoco abre (ni crea) la base
    } finally {
      busy.mockRestore()
    }
    expect(fs.existsSync(DB_PATH + '.previous')).toBe(true) // tus datos siguen ahí
    expect(fs.existsSync(DB_PATH)).toBe(false) // y no se creó una base vacía en su lugar

    // Cuando el archivo se libera, el próximo arranque la recupera.
    backup.cleanupLeftovers()
    expect(fs.existsSync(DB_PATH + '.previous')).toBe(false)
    expect(productNames()).toEqual(['Original'])
  })

  it('muchas copias a mano no borran las automáticas ni la última de cada tipo', () => {
    backup.createBackup('auto')
    backup.createBackup('antes-de-borrar')
    for (let i = 0; i < backup.KEEP_OTHER + 5; i++) backup.createBackup('manual')
    const kinds = backup.listBackups().map((b) => backup.backupKind(b.file))
    expect(kinds.filter((k) => k === 'manual').length).toBeLessThanOrEqual(backup.KEEP_OTHER)
    expect(kinds).toContain('auto')
    expect(kinds).toContain('antes-de-borrar')
    // Cupo de "otras" + (a lo sumo) la última de cada tipo de seguridad que se salvó del cupo.
    const safetyKinds = new Set(kinds.filter((k) => k !== 'auto' && k !== 'manual')).size
    expect(kinds.filter((k) => k !== 'auto').length).toBeLessThanOrEqual(backup.KEEP_OTHER + safetyKinds)
  })

  it('la copia automática se hace una vez por día, y el reloj la vuelve a revisar mientras el programa está abierto', () => {
    for (const f of backups()) if (f.startsWith('vinoh-auto-')) fs.rmSync(path.join(BACKUP_DIR, f))
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const timer = backup.startAutoBackupTimer(1000)
    expect(backups().filter((f) => f.startsWith('vinoh-auto-')).length).toBe(0)
    vi.advanceTimersByTime(1000)
    expect(backups().filter((f) => f.startsWith('vinoh-auto-')).length).toBe(1)
    vi.advanceTimersByTime(5000) // mismo día: no duplica
    expect(backups().filter((f) => f.startsWith('vinoh-auto-')).length).toBe(1)
    clearInterval(timer)
  })
})

describe('Revisión de seguridad: copias modificadas a mano', () => {
  /** Copia de `good` modificada con SQL (como alguien que la editó fuera del programa). */
  function tamperedCopy(sql: string): string {
    const dest = path.join(DIR, `tampered-${Date.now()}.db`)
    fs.copyFileSync(good, dest)
    const conn = new DatabaseSync(dest)
    conn.exec(sql)
    conn.close()
    return dest
  }

  it('una copia con la configuración en un formato roto se restaura igual y el programa sigue andando', async () => {
    const file = tamperedCopy(`UPDATE settings SET value = '"x"' WHERE key = 'payment_methods';
      INSERT INTO settings (key, value) VALUES ('payment_methods', '"x"') ON CONFLICT(key) DO UPDATE SET value = excluded.value;
      INSERT INTO products (name, price_retail) VALUES ('MARCA-COPIA', 1);`)
    const r = await upload(fs.readFileSync(file))
    expect(r.status).toBe(200)
    expect(productNames()).toContain('MARCA-COPIA')
    const s = await call('GET', '/settings')
    expect(Array.isArray(s.body.payment_methods)).toBe(true)
    expect((await call('GET', '/dashboard')).status).toBe(200)
  })

  it('una copia con triggers (no los crea VINOH!) se rechaza sin tocar los datos', async () => {
    run("INSERT INTO products (name, price_retail) VALUES ('Dato actual', 1)")
    const file = tamperedCopy(`CREATE TRIGGER t AFTER INSERT ON sales BEGIN DELETE FROM products; END;`)
    const r = await upload(fs.readFileSync(file))
    expect(r.status).toBe(400)
    expect(String(r.body.error)).toMatch(/modificado fuera del programa/)
    expect(productNames()).toContain('Dato actual')
  })
})

const PREV = DB_PATH + '.previous'
const JOURNAL = DB_PATH + '.restore.json'
const fail = () => {
  throw new Error('falla simulada')
}
const busyError = () => Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' })

/** Hace fallar fs.renameSync solo cuando se mueve `from` (como un antivirus que lo tiene tomado). */
function lockRename(from: string) {
  const real = fs.renameSync.bind(fs)
  return vi.spyOn(fs, 'renameSync').mockImplementation((a, b) => {
    if (String(a) === from) throw busyError()
    return real(a, b)
  })
}

/**
 * Hace que no se pueda revisar un archivo (ni siquiera saber si está): un disco que no contesta, un
 * permiso que falta. `after`: cuántas veces se deja revisar antes de empezar a fallar.
 */
function failStat(file: string, opts: { after?: number } = {}) {
  const real = fs.statSync.bind(fs) as (p: fs.PathLike, o?: unknown) => fs.Stats
  let calls = 0
  return vi.spyOn(fs, 'statSync').mockImplementation(((p: fs.PathLike, o?: unknown) => {
    if (String(p) === file && calls++ >= (opts.after ?? 0)) throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' })
    return real(p, o)
  }) as never)
}

/** Hace fallar el borrado de un archivo (lo tiene tomado otro programa). */
function lockUnlink(file: string) {
  const real = fs.unlinkSync.bind(fs)
  return vi.spyOn(fs, 'unlinkSync').mockImplementation((p) => {
    if (String(p) === file) throw busyError()
    return real(p)
  })
}

describe('Revisión de seguridad: lo que corre después de restaurar tiene vuelta atrás', () => {
  it('si afterOpen falla, se vuelve a la base anterior sin perder datos', async () => {
    run("INSERT INTO products (name, price_retail) VALUES ('Antes de restaurar', 1)")
    const before = productNames()
    expect(() =>
      backup.restoreFromFile(good, {
        afterOpen: () => {
          throw new Error('falla simulada')
        },
      }),
    ).toThrow(/volvimos a dejar tus datos como estaban/)
    expect(productNames()).toEqual(before)
    expect(fs.existsSync(DB_PATH + '.previous')).toBe(false)
    expect(fs.existsSync(JOURNAL)).toBe(false)
    expect((await call('GET', '/dashboard')).status).toBe(200)
  })

  it('si la vuelta atrás no puede volver a poner la base real, el programa NO usa la copia nueva: espera y después vuelve a los datos reales', async () => {
    run("INSERT INTO products (name, price_retail) VALUES ('Antes de restaurar', 1)")
    const before = productNames()
    const lock = lockRename(PREV)
    try {
      expect(() => backup.restoreFromFile(good, { afterOpen: fail })).toThrow(/Tus datos están a salvo/)
      // La copia nueva quedó en vinoh.db y la real en ".previous": el diario dice cuál es cuál.
      expect(fs.existsSync(DB_PATH)).toBe(true)
      expect(fs.existsSync(PREV)).toBe(true)
      expect(fs.existsSync(JOURNAL)).toBe(true)
      // La copia nueva no se abre "por las dudas": ni directo, ni por la API, ni al reabrir el programa.
      expect(() => dbMod.db()).toThrow(backup.RecoveryError)
      const r = await call('GET', '/dashboard')
      expect(r.status).toBe(503)
      expect(r.body.code).toBe('restore_pending')
      expect(r.body.error).toMatch(/Tus datos están a salvo/)
      expect(() => backup.cleanupLeftovers()).toThrow(backup.RecoveryError)
      // Tampoco se empieza otra restauración encima, ni se hacen copias de una base que no es la real.
      const n = backups().length
      expect(() => backup.restoreFromFile(good)).toThrow(backup.RecoveryError)
      const again = await call('POST', `/backups/${path.basename(good)}/restore`)
      expect(again.status).toBe(503)
      expect(again.body.error).toMatch(/Tus datos están a salvo/)
      expect((await call('POST', '/backups')).status).toBe(503)
      expect(backups().length).toBe(n)
      expect(fs.existsSync(DB_PATH + '.restoring')).toBe(false)
      expect(fs.existsSync(PREV)).toBe(true)
    } finally {
      lock.mockRestore()
    }
    // Cuando el archivo se libera, el próximo pedido lo resuelve solo (sin reiniciar el programa).
    expect((await call('GET', '/dashboard')).status).toBe(200)
    expect(productNames()).toEqual(before) // los datos reales, no los de la copia
    expect(fs.existsSync(PREV)).toBe(false)
    expect(fs.existsSync(JOURNAL)).toBe(false)
  })

  it('si falla el primer paso (apartar la base real), la vuelta atrás no borra la base real', () => {
    run("INSERT INTO products (name, price_retail) VALUES ('Antes de restaurar', 1)")
    const before = productNames()
    const lock = lockRename(DB_PATH)
    try {
      expect(() => backup.restoreFromFile(good)).toThrow(/volvimos a dejar tus datos como estaban/)
    } finally {
      lock.mockRestore()
    }
    expect(productNames()).toEqual(before)
    expect(fs.existsSync(PREV)).toBe(false)
    expect(fs.existsSync(JOURNAL)).toBe(false)
  })

  it('si no se puede confirmar (el diario no se deja mover), se deshace y los datos quedan como estaban', async () => {
    run("INSERT INTO products (name, price_retail) VALUES ('Antes de restaurar', 1)")
    const before = productNames()
    const lock = lockRename(JOURNAL)
    try {
      expect(() => backup.restoreFromFile(good)).toThrow(/volvimos a dejar tus datos como estaban/)
      expect(productNames()).toEqual(before)
      expect(fs.existsSync(PREV)).toBe(false)
    } finally {
      lock.mockRestore()
    }
    // El diario que quedó no tiene nada pendiente: no molesta, y la próxima restauración anda normal.
    const r = await call('POST', `/backups/${path.basename(good)}/restore`)
    expect(r.status).toBe(200)
    expect(productNames()).toEqual(['Original'])
    expect(fs.existsSync(JOURNAL)).toBe(false)
  })

  it('si quedaron la base y la ".previous" (sin diario: la restauración se confirmó), la anterior se guarda como copia antes de borrarla', () => {
    closeDatabase()
    fs.copyFileSync(good, PREV)
    const count = () => backups().filter((f) => f.startsWith('vinoh-antes-de-restaurar-')).length
    const n = count()
    backup.cleanupLeftovers()
    expect(fs.existsSync(PREV)).toBe(false)
    expect(count()).toBe(n + 1)
    expect(productNames()).toEqual(['Original'])
  })

  it('si no puede guardar la ".previous" como copia, no la borra', () => {
    closeDatabase()
    fs.writeFileSync(PREV, 'no soy una base')
    const copy = vi.spyOn(fs, 'copyFileSync').mockImplementation(() => {
      throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' })
    })
    try {
      backup.cleanupLeftovers()
    } finally {
      copy.mockRestore()
    }
    expect(fs.readFileSync(PREV, 'utf8')).toBe('no soy una base')
    expect(productNames()).toEqual(['Original'])
    fs.rmSync(PREV)
  })
})

// ───────────────────────── El diario de la restauración ─────────────────────────
// Cada test arma a mano un estado del disco como el que deja un corte de luz o un archivo tomado en
// un paso distinto de la restauración, y comprueba que al volver se sabe qué archivo es cuál.
describe('El diario de la restauración: después de un corte se sabe qué archivo es cuál', () => {
  const REAL = ['Original', 'Dato real'] // lo que tiene la base real (la copia nueva solo tiene «Original»)
  let base = '' // el archivo principal de la base real, SIN su último cambio…
  let wal = '' // …y el -wal que lo tiene («Solo en el wal»). Aplicado a otra base, la cambiaría.

  beforeEach(() => {
    run("INSERT INTO products (name, price_retail) VALUES ('Dato real', 1)")
    closeDatabase()
    base = path.join(DIR, 'real.db')
    wal = path.join(DIR, 'real.db-wal')
    const c = new DatabaseSync(DB_PATH)
    c.exec('PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0')
    fs.copyFileSync(DB_PATH, base)
    c.exec("INSERT INTO products (name, price_retail) VALUES ('Solo en el wal', 1)")
    fs.copyFileSync(DB_PATH + '-wal', wal)
    c.close()
    expect(fs.statSync(wal).size).toBeGreaterThan(0)
  })
  afterEach(() => {
    for (const f of fs.readdirSync(DIR)) if (f.includes('.huerfano-')) fs.rmSync(path.join(DIR, f))
  })

  /** Deja el disco en un estado dado (null = ese archivo no está). `journal`: had_wal, 'roto' o null (sin diario). */
  function disk(f: { db?: string | null; dbWal?: string | null; prev?: string | null; prevWal?: string | null; journal?: boolean | 'roto' | null }) {
    closeDatabase()
    const place = (src: string | null | undefined, dest: string) => {
      fs.rmSync(dest, { force: true })
      if (src) fs.copyFileSync(src, dest)
    }
    for (const ext of ['-shm', '-journal']) for (const f2 of [DB_PATH, PREV]) fs.rmSync(f2 + ext, { force: true })
    place(f.db, DB_PATH)
    place(f.dbWal, DB_PATH + '-wal')
    place(f.prev, PREV)
    place(f.prevWal, PREV + '-wal')
    fs.rmSync(JOURNAL, { force: true })
    if (f.journal === 'roto') fs.writeFileSync(JOURNAL, '{{{ esto no es un diario')
    else if (f.journal != null) fs.writeFileSync(JOURNAL, JSON.stringify({ v: 1, had_wal: f.journal }))
  }
  const settled = () => !fs.existsSync(PREV) && !fs.existsSync(PREV + '-wal') && !fs.existsSync(JOURNAL)

  it('corte después de poner la copia nueva y antes de confirmar: al arrancar vuelve la base real', () => {
    disk({ db: good, prev: base, journal: false })
    backup.cleanupLeftovers()
    expect(productNames()).toEqual(REAL)
    expect(settled()).toBe(true)
  })

  it('la base real se apartó con su -wal: vuelve con él (y el -wal de la copia nueva no queda)', () => {
    const otherWal = path.join(DIR, 'de-la-copia-nueva.wal')
    fs.writeFileSync(otherWal, Buffer.alloc(4096, 7))
    disk({ db: good, dbWal: otherWal, prev: base, prevWal: wal, journal: true })
    backup.cleanupLeftovers()
    expect(productNames()).toEqual([...REAL, 'Solo en el wal'])
    expect(settled()).toBe(true)
  })

  it('…y si el corte fue después de devolver el -wal y antes del archivo principal, el -wal que ya volvió se respeta', () => {
    disk({ db: null, dbWal: wal, prev: base, journal: true })
    backup.cleanupLeftovers()
    expect(productNames()).toEqual([...REAL, 'Solo en el wal'])
    expect(settled()).toBe(true)
  })

  it('la base real NO tenía -wal: el que dejó la copia nueva no se le aplica', () => {
    // Peor caso: un -wal que, puesto junto a la base real, le cambiaría los datos.
    disk({ db: good, dbWal: wal, prev: base, journal: false })
    backup.cleanupLeftovers()
    expect(productNames()).toEqual(REAL) // sin «Solo en el wal»
    expect(settled()).toBe(true)
  })

  it('…y si ese -wal no se puede borrar, no se sigue: la base no se abre con un -wal ajeno', async () => {
    disk({ db: good, dbWal: wal, prev: base, journal: false })
    const lock = lockUnlink(DB_PATH + '-wal')
    try {
      expect(() => backup.cleanupLeftovers()).toThrow(backup.RecoveryError)
      expect(() => dbMod.db()).toThrow(backup.RecoveryError)
      expect((await call('GET', '/dashboard')).status).toBe(503)
      expect(fs.existsSync(PREV)).toBe(true) // la base real sigue apartada, entera
      expect(fs.readFileSync(PREV).equals(fs.readFileSync(base))).toBe(true)
    } finally {
      lock.mockRestore()
    }
    expect(productNames()).toEqual(REAL)
    expect(settled()).toBe(true)
  })

  it('la base real nunca dejó su lugar pero su -wal sí: se le devuelve antes de abrirla (no se pierden cambios)', () => {
    disk({ db: base, prevWal: wal, journal: true })
    const lock = lockRename(PREV + '-wal')
    try {
      expect(() => dbMod.db()).toThrow(backup.RecoveryError) // no se abre sin su -wal
    } finally {
      lock.mockRestore()
    }
    expect(productNames()).toEqual([...REAL, 'Solo en el wal']) // se arregla solo al abrirla
    expect(settled()).toBe(true)
  })

  it('un ".previous-wal" suelto y sin diario es una sobra: no se le aplica a la base y se borra', () => {
    disk({ db: base, prevWal: wal, journal: null })
    expect(productNames()).toEqual(REAL) // abre normal y sin «Solo en el wal»
    closeDatabase()
    backup.cleanupLeftovers()
    expect(fs.existsSync(PREV + '-wal')).toBe(false)
    expect(productNames()).toEqual(REAL)
  })

  it('lo mismo si el diario dice que la base real no tenía -wal', () => {
    disk({ db: base, prevWal: wal, journal: false })
    backup.cleanupLeftovers()
    expect(productNames()).toEqual(REAL)
    expect(settled()).toBe(true)
  })

  it('con el diario ilegible igual se vuelve a la base real (con el -wal que quedó apartado junto a ella)', () => {
    disk({ db: good, prev: base, prevWal: wal, journal: 'roto' })
    backup.cleanupLeftovers()
    expect(productNames()).toEqual([...REAL, 'Solo en el wal'])
    expect(settled()).toBe(true)
  })

  it('sin diario (una restauración cortada con una versión anterior): un -wal suelto no se aplica ni se borra, se aparta', () => {
    disk({ db: null, dbWal: wal, prev: base, journal: null })
    backup.cleanupLeftovers()
    expect(productNames()).toEqual(REAL)
    const orphans = fs.readdirSync(DIR).filter((f) => /^vinoh\.db-wal\.huerfano-\d+$/.test(f))
    expect(orphans.length).toBe(1)
    expect(fs.readFileSync(path.join(DIR, orphans[0])).equals(fs.readFileSync(wal))).toBe(true)
  })

  it('si no se puede limpiar una sobra de una restauración anterior, la nueva no empieza (y no toca nada)', () => {
    disk({ db: base, journal: null })
    fs.writeFileSync(PREV + '-wal', 'sobra')
    const lock = lockUnlink(PREV + '-wal')
    try {
      expect(() => backup.restoreFromFile(good)).toThrow(/restauración anterior/)
    } finally {
      lock.mockRestore()
    }
    expect(fs.existsSync(JOURNAL)).toBe(false)
    expect(fs.existsSync(DB_PATH + '.restoring')).toBe(false)
    expect(productNames()).toEqual(REAL)
    fs.rmSync(PREV + '-wal')
  })

  it('si el diario está pero ahora no se puede leer (lo tiene tomado otro programa), no se adivina: se espera y después sale bien', () => {
    // La base real tenía -wal y ya se le devolvió en un intento anterior; falta mover el archivo principal.
    disk({ db: good, dbWal: wal, prev: base, journal: true })
    const real = fs.readFileSync.bind(fs) as (p: fs.PathOrFileDescriptor, o?: unknown) => string | Buffer
    const lock = vi.spyOn(fs, 'readFileSync').mockImplementation(((p: fs.PathOrFileDescriptor, o?: unknown) => {
      if (String(p) === JOURNAL) throw busyError()
      return real(p, o)
    }) as never)
    try {
      expect(() => backup.cleanupLeftovers()).toThrow(backup.RecoveryError)
      expect(() => dbMod.db()).toThrow(backup.RecoveryError)
    } finally {
      lock.mockRestore()
    }
    // No se movió nada. (Tomando "no se puede leer" por "no dice", ese -wal se apartaba como huérfano
    // y la base real se abría sin sus últimos cambios.)
    expect(fs.readdirSync(DIR).filter((f) => f.includes('.huerfano-'))).toEqual([])
    expect(fs.readFileSync(DB_PATH + '-wal').equals(fs.readFileSync(wal))).toBe(true)
    expect(fs.existsSync(PREV)).toBe(true)
    expect(fs.existsSync(JOURNAL)).toBe(true)
    backup.cleanupLeftovers()
    expect(productNames()).toEqual([...REAL, 'Solo en el wal'])
    expect(settled()).toBe(true)
  })

  it('si no se puede saber si la base apartada está (el disco no contesta, falta permiso), no se toma como «no está»', () => {
    disk({ db: good, prev: base, journal: false })
    const lock = failStat(PREV)
    try {
      expect(() => backup.cleanupLeftovers()).toThrow(backup.RecoveryError)
      expect(() => dbMod.db()).toThrow(backup.RecoveryError)
    } finally {
      lock.mockRestore()
    }
    // Ni se dio por terminada la restauración ni se borró nada: siguen el diario y la base real apartada.
    expect(fs.existsSync(JOURNAL)).toBe(true)
    expect(fs.existsSync(PREV)).toBe(true)
    backup.cleanupLeftovers()
    expect(productNames()).toEqual(REAL)
    expect(settled()).toBe(true)
  })

  it('sobras de un intento anterior junto al archivo de trabajo no se mezclan con la copia nueva', () => {
    disk({ db: base, journal: null })
    // Un -wal viejo al lado del archivo de trabajo: aplicado a la copia nueva, le metería cambios de otra base.
    fs.writeFileSync(DB_PATH + '.restoring', 'a medias')
    fs.copyFileSync(wal, DB_PATH + '.restoring-wal')
    backup.restoreFromFile(good)
    expect(productNames()).toEqual(['Original'])
    expect(fs.existsSync(DB_PATH + '.restoring-wal')).toBe(false)
    // …y si esa sobra no se puede borrar, la restauración no empieza (y no toca nada).
    disk({ db: base, journal: null })
    fs.copyFileSync(wal, DB_PATH + '.restoring-wal')
    const lock = lockUnlink(DB_PATH + '.restoring-wal')
    try {
      expect(() => backup.restoreFromFile(good)).toThrow(/No pudimos leer esa copia.*Tus datos actuales no se tocaron/)
    } finally {
      lock.mockRestore()
    }
    expect(productNames()).toEqual(REAL)
    expect(settled()).toBe(true)
    fs.rmSync(DB_PATH + '.restoring-wal', { force: true })
  })

  it('si aparece un -wal ajeno justo donde va la copia nueva, no se sigue: vuelve la base real y ese -wal no se le aplica a nadie', () => {
    disk({ db: base, journal: null })
    const real = fs.renameSync.bind(fs)
    const spy = vi.spyOn(fs, 'renameSync').mockImplementation((a, b) => {
      real(a, b)
      // Otro programa deja un -wal en el lugar de la base justo cuando se la aparta.
      if (String(a) === DB_PATH && String(b) === PREV) fs.copyFileSync(wal, DB_PATH + '-wal')
    })
    try {
      expect(() => backup.restoreFromFile(good)).toThrow(/volvimos a dejar tus datos como estaban \(quedó un -wal donde va la copia nueva\)/)
    } finally {
      spy.mockRestore()
    }
    expect(productNames()).toEqual(REAL)
    expect(settled()).toBe(true)
    expect(fs.existsSync(DB_PATH + '.restoring')).toBe(false)
  })

  describe('con la base actual dañada y con cambios sin volcar (-wal)', () => {
    const junk = Buffer.alloc(8192, 3) // ni siquiera es una base: no se puede abrir ni volcar su -wal

    it('si no se puede revisar el -wal de la base, no se decide a ciegas: no se borra nada y todo queda como estaba', () => {
      // Falla la 1.ª, la 2.ª o la 3.ª vez que se lo mira (al guardar la copia previa, al anotar el diario, al poner la copia nueva).
      for (const after of [0, 1, 2]) {
        disk({ db: null, dbWal: wal, journal: null })
        fs.writeFileSync(DB_PATH, junk)
        const lock = failStat(DB_PATH + '-wal', { after })
        try {
          expect(() => backup.restoreFromFile(good), `falla desde la vez ${after + 1}`).toThrow(/No cambiamos nada|volvimos a dejar tus datos como estaban/)
        } finally {
          lock.mockRestore()
        }
        expect(fs.readFileSync(DB_PATH).equals(junk)).toBe(true)
        expect(fs.readFileSync(DB_PATH + '-wal').equals(fs.readFileSync(wal))).toBe(true)
        expect(settled()).toBe(true)
        expect(fs.existsSync(DB_PATH + '.restoring')).toBe(false)
      }
      backup.restoreFromFile(good) // y sin la falla, anda
      expect(productNames()).toEqual(['Original'])
    })

    it('restaurar se lleva la base dañada CON su -wal: la copia nueva queda limpia', () => {
      disk({ db: null, dbWal: wal, journal: null })
      fs.writeFileSync(DB_PATH, junk)
      const safety = () => backups().filter((f) => f.startsWith('vinoh-antes-de-restaurar-'))
      const had = new Set(safety())
      backup.restoreFromFile(good)
      expect(productNames()).toEqual(['Original']) // sin «Solo en el wal»: ese -wal no era de la copia nueva
      expect(settled()).toBe(true)
      // La copia "antes de restaurar" guardó la base dañada tal cual, con su -wal al lado.
      const made = safety().filter((f) => !had.has(f))
      expect(made.length).toBe(1)
      expect(fs.readFileSync(path.join(BACKUP_DIR, made[0])).equals(junk)).toBe(true)
      expect(fs.readFileSync(path.join(BACKUP_DIR, made[0] + '-wal')).equals(fs.readFileSync(wal))).toBe(true)
    })

    it('si falla apartar el archivo principal después de mover el -wal, el -wal vuelve a su lugar', () => {
      disk({ db: null, dbWal: wal, journal: null })
      fs.writeFileSync(DB_PATH, junk)
      const lock = lockRename(DB_PATH)
      try {
        expect(() => backup.restoreFromFile(good)).toThrow(/volvimos a dejar tus datos como estaban/)
      } finally {
        lock.mockRestore()
      }
      expect(fs.readFileSync(DB_PATH).equals(junk)).toBe(true)
      expect(fs.readFileSync(DB_PATH + '-wal').equals(fs.readFileSync(wal))).toBe(true)
      expect(settled()).toBe(true)
      // Y se puede volver a intentar.
      backup.restoreFromFile(good)
      expect(productNames()).toEqual(['Original'])
    })
  })
})

describe('Si otro programa toca los archivos en medio de una restauración', () => {
  // (Un segundo VINOH! ya no puede: lib/instance-lock.ts. Esto es la segunda barrera.)
  const posix = process.platform !== 'win32' // en Windows un archivo abierto no se deja pisar ni borrar

  it.skipIf(!posix)('…y la deshace por su cuenta, no se dice «listo»: quedan los datos reales y lo que se carga después se guarda', () => {
    run("INSERT INTO products (name, price_retail) VALUES ('Dato real', 1)")
    const before = productNames()
    expect(() =>
      backup.restoreFromFile(good, {
        afterOpen: () => {
          // Lo que haría otro programa que encuentra una restauración sin confirmar: la deshace (la
          // base real vuelve a su lugar, pisando la copia nueva) y se lleva el diario.
          for (const ext of ['-wal', '-shm']) fs.rmSync(DB_PATH + ext, { force: true })
          fs.renameSync(PREV, DB_PATH)
          fs.rmSync(JOURNAL)
        },
      }),
    ).toThrow(/volvimos a dejar tus datos como estaban \(la base anterior ya no está donde se apartó/)
    expect(productNames()).toEqual(before)
    // Lo que se carga después queda en el disco (confirmando igual, el programa seguía escribiendo en
    // un archivo que ya no existía y eso se perdía al cerrar).
    run("INSERT INTO products (name, price_retail) VALUES ('Cargado después', 1)")
    closeDatabase()
    expect(productNames()).toEqual([...before, 'Cargado después'])
    expect(fs.existsSync(JOURNAL)).toBe(false)
    expect(fs.existsSync(PREV)).toBe(false)
  })

  it('…o le borra el diario: igual se deshace bien (qué hay que deshacer se sabe), no queda en uso la copia sin confirmar', () => {
    run("INSERT INTO products (name, price_retail) VALUES ('Dato real', 1)")
    const before = productNames()
    expect(() => backup.restoreFromFile(good, { afterOpen: () => fs.rmSync(JOURNAL) })).toThrow(/volvimos a dejar tus datos como estaban \(el diario de la restauración ya no está/)
    expect(productNames()).toEqual(before)
    expect(fs.existsSync(JOURNAL)).toBe(false)
    expect(fs.existsSync(PREV)).toBe(false)
  })

  it('una copia que no quedó en el disco (alguien la borró apenas se hizo) no se da por hecha', async () => {
    const had = new Set(backups())
    const real = fs.statSync.bind(fs) as (p: fs.PathLike, o?: unknown) => fs.Stats
    const spy = vi.spyOn(fs, 'statSync').mockImplementation(((p: fs.PathLike, o?: unknown) => {
      const f = String(p)
      // Justo cuando se va a comprobar la copia recién hecha, ya no está.
      if (path.dirname(f) === BACKUP_DIR && f.endsWith('.db') && !had.has(path.basename(f))) fs.rmSync(f, { force: true })
      return real(p, o)
    }) as never)
    try {
      const r = await call('POST', '/backups')
      expect(r.status).toBe(400)
      expect(r.body.error).toMatch(/No se pudo hacer la copia de seguridad \(la copia no quedó guardada en el disco\)/)
    } finally {
      spy.mockRestore()
    }
    expect(new Set(backups())).toEqual(had)
  })
})

describe('Si alguien borra el archivo de datos con el programa abierto', () => {
  const posix = process.platform !== 'win32' // en Windows un archivo abierto no se deja borrar
  const safety = () => backups().filter((f) => f.startsWith('vinoh-antes-de-restaurar-'))
  const deleteDataFile = () => {
    run("INSERT INTO products (name, price_retail) VALUES ('Solo en el programa abierto', 1)")
    for (const ext of ['', '-wal', '-shm']) fs.rmSync(DB_PATH + ext, { force: true })
  }

  it.skipIf(!posix)('al restaurar, lo que el programa todavía tenía se guarda como copia «antes de restaurar»', () => {
    deleteDataFile()
    const had = new Set(safety())
    backup.restoreFromFile(good)
    expect(productNames()).toEqual(['Original'])
    const made = safety().filter((f) => !had.has(f))
    expect(made.length).toBe(1)
    const c = new DatabaseSync(path.join(BACKUP_DIR, made[0]), { readOnly: true })
    try {
      expect(c.prepare('SELECT name FROM products ORDER BY id').all().map((r) => r.name)).toEqual(['Original', 'Solo en el programa abierto'])
    } finally {
      c.close()
    }
    for (const f of [JOURNAL, PREV, DB_PATH + '.restoring']) expect(fs.existsSync(f), f).toBe(false)
  })

  it.skipIf(!posix)('…y si eso no se puede guardar, no se restaura: lo que tiene el programa abierto sigue ahí', () => {
    deleteDataFile()
    const had = new Set(backups())
    const real = fs.statSync.bind(fs) as (p: fs.PathLike, o?: unknown) => fs.Stats
    const spy = vi.spyOn(fs, 'statSync').mockImplementation(((p: fs.PathLike, o?: unknown) => {
      const f = String(p)
      if (path.dirname(f) === BACKUP_DIR && f.endsWith('.db') && !had.has(path.basename(f))) fs.rmSync(f, { force: true }) // la copia previa no queda en el disco
      return real(p, o)
    }) as never)
    try {
      expect(() => backup.restoreFromFile(good)).toThrow(/No pudimos guardar una copia de tus datos actuales antes de restaurar.*No cambiamos nada/)
    } finally {
      spy.mockRestore()
    }
    expect(productNames()).toEqual(['Original', 'Solo en el programa abierto']) // la conexión no se cerró: los datos siguen
    expect(fs.existsSync(DB_PATH + '.restoring')).toBe(false)
    backup.restoreFromFile(good) // sin la falla, sí (y guarda antes lo que había)
    expect(productNames()).toEqual(['Original'])
  })

  it.skipIf(!posix)('…y si la copia elegida no se puede abrir, no queda ninguna base a medias (y lo guardado no se pierde)', () => {
    deleteDataFile()
    const had = new Set(safety())
    expect(() => backup.restoreFromFile(good, { afterOpen: fail })).toThrow(/No pudimos abrir esa copia \(falla simulada\)/)
    for (const f of [DB_PATH, DB_PATH + '-wal', JOURNAL, PREV, DB_PATH + '.restoring']) expect(fs.existsSync(f), f).toBe(false)
    expect(safety().filter((f) => !had.has(f)).length).toBe(1)
    // Y se puede volver a intentar (sin base y sin nada abierto, la copia va directo a su lugar).
    backup.restoreFromFile(good)
    expect(productNames()).toEqual(['Original'])
  })
})

describe('Empezar de cero (datos dañados y ninguna copia que sirva)', () => {
  const junk = Buffer.alloc(8192, 7) // ni siquiera es una base
  const damage = () => {
    closeDatabase()
    for (const ext of ['-wal', '-shm']) fs.rmSync(DB_PATH + ext, { force: true })
    fs.writeFileSync(DB_PATH, junk)
  }

  it('con los datos sanos no hace nada', async () => {
    const before = productNames()
    const had = backups()
    const r = await call('POST', '/backups/start-fresh')
    expect(r.status).toBe(400)
    expect(r.body.error).toMatch(/Tus datos se leen bien/)
    expect(productNames()).toEqual(before)
    expect(backups()).toEqual(had)
  })

  it('con los datos dañados deja el programa como recién instalado y guarda aparte lo dañado', async () => {
    damage()
    expect((await call('GET', '/settings')).body.code).toBe('db_damaged')
    const had = new Set(backups())
    const r = await call('POST', '/backups/start-fresh')
    expect(r.status).toBe(200)
    expect(productNames()).toEqual([])
    const settings = await call('GET', '/settings')
    expect(settings.status).toBe(200)
    expect((await call('GET', '/dashboard')).status).toBe(200)
    expect(scalar<number>('SELECT COUNT(*) FROM accounts')).toBeGreaterThan(0) // lo básico para usarlo ya está
    // Lo dañado no se tiró: quedó como una copia más, tal cual estaba.
    const made = backups().filter((f) => !had.has(f))
    expect(made.length).toBe(1)
    expect(made[0]).toMatch(/^vinoh-antes-de-restaurar-/)
    expect(fs.readFileSync(path.join(BACKUP_DIR, made[0])).equals(junk)).toBe(true)
    // Sin archivos de trabajo colgados.
    expect(fs.readdirSync(BACKUP_DIR).filter((f) => f.includes('.tmp'))).toEqual([])
    for (const f of [JOURNAL, PREV, DB_PATH + '.restoring']) expect(fs.existsSync(f), f).toBe(false)
  })

  it('si falla en el medio, los datos dañados quedan como estaban (tampoco eso se pierde)', async () => {
    damage()
    const lock = lockRename(DB_PATH)
    try {
      const r = await call('POST', '/backups/start-fresh')
      expect(r.status).toBe(400)
      expect(r.body.error).toMatch(/volvimos a dejar tus datos como estaban/)
    } finally {
      lock.mockRestore()
    }
    expect(fs.readFileSync(DB_PATH).equals(junk)).toBe(true)
    for (const f of [JOURNAL, PREV, DB_PATH + '.restoring']) expect(fs.existsSync(f), f).toBe(false)
    expect(fs.readdirSync(BACKUP_DIR).filter((f) => f.includes('.tmp'))).toEqual([])
    backup.restoreFromFile(good) // se deja sano para lo que sigue
    expect(productNames()).toEqual(['Original'])
  })
})
