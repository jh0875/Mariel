// Un solo VINOH! por carpeta de datos (server/lib/instance-lock.ts), CON DISCO.
// Se fija VINOH_DATA_DIR antes de importar (vitest corre cada archivo en su propio proceso).
import { spawn } from 'node:child_process'
import crypto from 'node:crypto'
import { once } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterAll, afterEach, describe, expect, it } from 'vitest'

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'vinoh-lock-test-'))
process.env.VINOH_DATA_DIR = DIR

const lock = await import('../lib/instance-lock')

afterEach(() => lock.releaseDataLock())
afterAll(() => fs.rmSync(DIR, { recursive: true, force: true }))

/** Otro "programa" que intenta tomar el candado igual que VINOH! (sin esperar). */
function tryFromOutside(): 'libre' | 'ocupado' {
  const c = new DatabaseSync(lock.LOCK_PATH)
  try {
    c.exec('PRAGMA busy_timeout = 0')
    c.exec('BEGIN EXCLUSIVE')
    return 'libre'
  } catch (err) {
    if (/locked|busy/i.test(String((err as Error).message))) return 'ocupado'
    throw err
  } finally {
    c.close()
  }
}

describe('Un solo VINOH! por carpeta de datos', () => {
  it('mientras lo tiene este programa, cualquier otro recibe "ocupado" al instante; al soltarlo queda libre', () => {
    expect(tryFromOutside()).toBe('libre')
    lock.acquireDataLock()
    lock.acquireDataLock() // pedirlo de nuevo no hace nada
    const t0 = Date.now()
    expect(tryFromOutside()).toBe('ocupado')
    expect(Date.now() - t0).toBeLessThan(1000)
    lock.releaseDataLock()
    expect(tryFromOutside()).toBe('libre')
  })

  it('si lo tiene otro, este programa no arranca sobre esos datos (DataDirBusyError)', () => {
    const other = new DatabaseSync(lock.LOCK_PATH)
    other.exec('BEGIN EXCLUSIVE')
    try {
      expect(() => lock.acquireDataLock()).toThrow(lock.DataDirBusyError)
      expect(() => lock.acquireDataLock()).toThrow(lock.DataDirBusyError)
    } finally {
      other.close()
    }
    lock.acquireDataLock() // cuando el otro lo suelta, sí
    expect(tryFromOutside()).toBe('ocupado')
  })

  it('con OTRO PROCESO teniéndolo no se puede tomar; si ese proceso muere de golpe, queda libre solo', async () => {
    const code = `const { DatabaseSync } = require('node:sqlite')
      const c = new DatabaseSync(process.argv[1])
      c.exec('PRAGMA busy_timeout = 0')
      c.exec('BEGIN EXCLUSIVE')
      console.log('TOMADO')
      setInterval(() => {}, 1000)`
    const holder = spawn(process.execPath, ['--no-warnings', '-e', code, lock.LOCK_PATH], { stdio: ['ignore', 'pipe', 'inherit'] })
    try {
      const [first] = (await once(holder.stdout, 'data')) as [Buffer]
      expect(String(first)).toContain('TOMADO')
      expect(() => lock.acquireDataLock()).toThrow(lock.DataDirBusyError)
    } finally {
      holder.kill('SIGKILL') // como un corte de luz: no llega a soltar nada
      await once(holder, 'exit')
    }
    lock.acquireDataLock() // no quedó ningún candado viejo que limpiar
    expect(tryFromOutside()).toBe('ocupado')
  }, 20_000)

  it('con los datos tomados por otro, ni se abre la base ni se hace la limpieza del arranque ni se restaura (y no se crea nada)', async () => {
    const dbMod = await import('../db')
    const backup = await import('../lib/backup')
    const other = new DatabaseSync(lock.LOCK_PATH)
    other.exec('BEGIN EXCLUSIVE')
    try {
      expect(() => dbMod.db()).toThrow(lock.DataDirBusyError)
      expect(() => backup.cleanupLeftovers()).toThrow(lock.DataDirBusyError)
      expect(() => backup.restoreFromFile(path.join(DIR, 'no-importa.db'))).toThrow(lock.DataDirBusyError)
      expect(() => backup.startFresh()).toThrow(lock.DataDirBusyError)
      expect(fs.existsSync(dbMod.DB_PATH)).toBe(false)
    } finally {
      other.close()
    }
    dbMod.db() // cuando el otro los suelta, sí
    expect(fs.existsSync(dbMod.DB_PATH)).toBe(true)
    expect(tryFromOutside()).toBe('ocupado') // y desde ahí los tiene este programa
    dbMod.closeDatabase()
  })

  it('si el archivo del candado quedó ilegible, se vacía (no se borra ni se crea otro) y se toma', () => {
    lock.releaseDataLock()
    fs.writeFileSync(lock.LOCK_PATH, crypto.randomBytes(5000))
    const inode = fs.statSync(lock.LOCK_PATH).ino
    lock.acquireDataLock()
    const st = fs.statSync(lock.LOCK_PATH)
    expect(st.size).toBe(0)
    expect(st.ino).toBe(inode) // el mismo archivo: dos programas arrancando a la vez no quedan con candados distintos
    expect(tryFromOutside()).toBe('ocupado')
  })
})
