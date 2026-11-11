// Pruebas de la revisión de seguridad: transacciones que no se traban, configuración guardada con
// formato roto, Excel "bomba" y encabezados de seguridad.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import ExcelJS from 'exceljs'
import { deflateRawSync } from 'node:zlib'
import { db, resetInMemoryDatabase, run, scalar, tx, undoTx } from '../db'
import { getSettings } from '../services/settings'
import { assertSafeXlsx, UnsafeXlsxError, XLSX_MAX_UNCOMPRESSED } from '../lib/excel'
import { startTestServer, type TestServer } from './helpers'

describe('tx() después de un COMMIT que falla', () => {
  it('no queda trabada: la siguiente transacción funciona y no queda nada abierto', () => {
    resetInMemoryDatabase()
    // Una clave foránea diferida hace fallar el COMMIT (no la inserción).
    expect(() =>
      tx(() => {
        run('PRAGMA defer_foreign_keys = ON')
        run('INSERT INTO sale_items (sale_id, product_id, qty) VALUES (9999, NULL, 1)')
      }),
    ).toThrow(/FOREIGN KEY/)
    expect(db().isTransaction).toBe(false)
    tx(() => run("INSERT INTO clients (name) VALUES ('Después del error')"))
    tx(() => tx(() => run("INSERT INTO clients (name) VALUES ('Anidada')")))
    expect(scalar<number>('SELECT COUNT(*) FROM clients')).toBe(2)
    expect(scalar<number>('SELECT COUNT(*) FROM sale_items')).toBe(0)
  })

  it('en Node sin conn.isTransaction (22.13–22.15) igual se hace el ROLLBACK', () => {
    const calls: string[] = []
    // Conexión de mentira como la de Node 22.13: no tiene la propiedad isTransaction.
    const oldNode = { exec: (sql: string) => void calls.push(sql) }
    undoTx(oldNode, 0, 'sp_0')
    expect(calls).toEqual(['ROLLBACK'])
    // Con la propiedad en false (no hay transacción), no se intenta.
    const newNodeIdle = { exec: (sql: string) => void calls.push(sql), isTransaction: false }
    undoTx(newNodeIdle, 0, 'sp_0')
    expect(calls).toEqual(['ROLLBACK'])
    // Un error al deshacer no tapa nada (se ignora).
    expect(() => undoTx({ exec: () => { throw new Error('no transaction') } }, 0, 'sp_0')).not.toThrow()
  })

  it('un error común dentro de tx() deshace lo escrito y la siguiente funciona', () => {
    resetInMemoryDatabase()
    expect(() =>
      tx(() => {
        run("INSERT INTO clients (name) VALUES ('No tiene que quedar')")
        throw new Error('validación')
      }),
    ).toThrow('validación')
    expect(scalar<number>('SELECT COUNT(*) FROM clients')).toBe(0)
    tx(() => run("INSERT INTO clients (name) VALUES ('Sigue andando')"))
    expect(scalar<number>('SELECT COUNT(*) FROM clients')).toBe(1)
  })
})

describe('configuración guardada con formato roto', () => {
  it('se usan los valores por defecto en vez de romper el programa', () => {
    resetInMemoryDatabase()
    run(`INSERT INTO settings (key, value) VALUES ('payment_methods', '"x"'), ('expense_categories', '42'), ('usd_rate', '"mucho"')`)
    const s = getSettings()
    expect(Array.isArray(s.payment_methods)).toBe(true)
    expect(s.payment_methods.length).toBeGreaterThan(0)
    expect(Array.isArray(s.expense_categories)).toBe(true)
    expect(typeof s.usd_rate).toBe('number')
  })
})

/** Zip mínimo con una entrada que DICE pesar `size` bytes descomprimida (solo el índice importa). */
function fakeZip(name: string, size: number): Buffer {
  const nameBuf = Buffer.from(name, 'utf8')
  const local = Buffer.alloc(30)
  local.writeUInt32LE(0x04034b50, 0)
  const cd = Buffer.alloc(46)
  cd.writeUInt32LE(0x02014b50, 0)
  cd.writeUInt32LE(size, 24)
  cd.writeUInt16LE(nameBuf.length, 28)
  const cdOffset = local.length + nameBuf.length
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(1, 8)
  eocd.writeUInt16LE(1, 10)
  eocd.writeUInt32LE(cd.length + nameBuf.length, 12)
  eocd.writeUInt32LE(cdOffset, 16)
  return Buffer.concat([local, nameBuf, cd, nameBuf, eocd])
}

describe('Excel "bomba"', () => {
  it('rechaza un .xlsx que descomprimido sería enorme, sin descomprimirlo', () => {
    expect(() => assertSafeXlsx(fakeZip('xl/sharedStrings.xml', 600 * 1024 * 1024))).toThrow(UnsafeXlsxError)
    expect(() => assertSafeXlsx(fakeZip('xl/worksheets/sheet1.xml', XLSX_MAX_UNCOMPRESSED + 1))).toThrow(UnsafeXlsxError)
    expect(() => assertSafeXlsx(Buffer.from('esto no es un zip'))).toThrow(UnsafeXlsxError)
  })
  it('rechaza un .xlsx que MIENTE el tamaño (dice 1 KB y descomprimido son 25 MB)', () => {
    const name = Buffer.from('xl/sharedStrings.xml')
    const compressed = deflateRawSync(Buffer.alloc(25 * 1024 * 1024, 0x61))
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(8, 8)
    local.writeUInt32LE(compressed.length, 18)
    local.writeUInt32LE(1024, 22)
    local.writeUInt16LE(name.length, 26)
    const cd = Buffer.alloc(46)
    cd.writeUInt32LE(0x02014b50, 0)
    cd.writeUInt16LE(8, 10)
    cd.writeUInt32LE(compressed.length, 20)
    cd.writeUInt32LE(1024, 24) // miente
    cd.writeUInt16LE(name.length, 28)
    const cdOffset = local.length + name.length + compressed.length
    const eocd = Buffer.alloc(22)
    eocd.writeUInt32LE(0x06054b50, 0)
    eocd.writeUInt16LE(1, 8)
    eocd.writeUInt16LE(1, 10)
    eocd.writeUInt32LE(cd.length + name.length, 12)
    eocd.writeUInt32LE(cdOffset, 16)
    const bomb = Buffer.concat([local, name, compressed, cd, name, eocd])
    expect(bomb.length).toBeLessThan(200 * 1024)
    expect(() => assertSafeXlsx(bomb)).toThrow(/demasiado grande/)
  })

  it('acepta un Excel normal', async () => {
    const wb = new ExcelJS.Workbook()
    wb.addWorksheet('Vinos').addRow(['Nombre', 'Precio minorista']).commit?.()
    const buf = Buffer.from(await wb.xlsx.writeBuffer())
    expect(() => assertSafeXlsx(buf)).not.toThrow()
  })
})

describe('encabezados de seguridad e importación', () => {
  let t: TestServer
  beforeAll(async () => {
    t = await startTestServer()
  })
  afterAll(() => t.close())

  it('el programa no se puede meter dentro de otra página', async () => {
    const res = await t.raw('/health')
    expect(res.headers.get('x-frame-options')).toBe('DENY')
    expect(res.headers.get('content-security-policy')).toContain("frame-ancestors 'none'")
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
    expect(res.headers.get('referrer-policy')).toBe('no-referrer')
  })

  it('importar un Excel "bomba" responde 400 con un mensaje claro', async () => {
    const res = await t.raw('/products/import', {
      method: 'POST',
      headers: { 'X-VINOH': '1', 'Content-Type': 'application/octet-stream' },
      body: new Uint8Array(fakeZip('xl/sharedStrings.xml', 600 * 1024 * 1024)),
    })
    expect(res.status).toBe(400)
    expect((await res.json()).error).toMatch(/demasiado grande/)
  })
})
