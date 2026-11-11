// Pruebas de la revisión de seguridad: transacciones que no se traban, configuración guardada con
// formato roto, Excel "bomba" y encabezados de seguridad.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import ExcelJS from 'exceljs'
import { db, resetInMemoryDatabase, run, scalar, tx } from '../db'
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
