// La API solo atiende a las pantallas del programa: ni otra página web (CSRF) ni un dominio
// que apunte a 127.0.0.1 (DNS rebinding) pueden leer o cambiar los datos.
import http from 'node:http'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PROJECT_ROOT } from '../db'
import { hostName, isFromAnotherSite, isLocalHost } from '../lib/guard'
import { logLimited, resetLogLimits } from '../lib/http'
import { startTestServer, type TestServer } from './helpers'

let t: TestServer

beforeEach(async () => {
  t = await startTestServer()
})
afterEach(async () => {
  await t.close()
})

/** Pedido "a mano" con node:http para poder elegir el Host (fetch no deja cambiarlo). */
function rawRequest(path: string, opts: { method?: string; headers?: Record<string, string>; body?: string } = {}) {
  const u = new URL(t.url)
  return new Promise<{ status: number; body: any }>((resolve, reject) => {
    const req = http.request(
      { host: u.hostname, port: u.port, path: `/api${path}`, method: opts.method ?? 'GET', headers: opts.headers },
      (res) => {
        let data = ''
        res.on('data', (c) => (data += c))
        res.on('end', () => {
          let body: any = data
          try {
            body = data ? JSON.parse(data) : null
          } catch {
            /* no es JSON */
          }
          resolve({ status: res.statusCode ?? 0, body })
        })
      },
    )
    req.on('error', reject)
    if (opts.body) req.write(opts.body)
    req.end()
  })
}

describe('Host permitido (DNS rebinding)', () => {
  it('reconoce los nombres locales con o sin puerto', () => {
    expect(hostName('LocalHost:3030')).toBe('localhost')
    expect(hostName('[::1]:3030')).toBe('[::1]')
    expect(isLocalHost('localhost')).toBe(true)
    expect(isLocalHost('127.0.0.1:5173')).toBe(true)
    expect(isLocalHost('[::1]:3030')).toBe(true)
    expect(isLocalHost('evil.example.com:3030')).toBe(false)
    expect(isLocalHost('localhost.evil.com')).toBe(false)
    expect(isLocalHost('127.0.0.1.nip.io')).toBe(false)
    expect(isLocalHost(undefined)).toBe(false)
    // Revisión de seguridad: formas raras del encabezado Host
    expect(isLocalHost('localhost:3990@evil.com')).toBe(false)
    expect(isLocalHost('[::1]evil.com')).toBe(false)
    expect(isLocalHost('127.0.0.1:99999999')).toBe(false)
  })

  it('rechaza con 403 y mensaje en castellano un Host de otro dominio, aunque sea una lectura', async () => {
    const r = await rawRequest('/export/all', { headers: { Host: 'evil.attacker.com:3030' } })
    expect(r.status).toBe(403)
    expect(r.body.error).toMatch(/solo responde cuando lo abrís desde esta computadora/)
    const r2 = await rawRequest('/health', { headers: { Host: 'localhost.evil.com' } })
    expect(r2.status).toBe(403)
  })

  it('acepta localhost, 127.0.0.1 y [::1] con cualquier puerto (incluido el proxy de Vite)', async () => {
    for (const host of ['localhost:3030', '127.0.0.1:5173', '[::1]:3030', 'localhost']) {
      const r = await rawRequest('/health', { headers: { Host: host } })
      expect(r.status, host).toBe(200)
      expect(r.body.app).toBe('VINOH! Finanzas')
    }
  })
})

describe('Cambios solo desde las pantallas del programa (CSRF)', () => {
  it('un POST sin el encabezado X-VINOH (como un formulario o un fetch no-cors de otra página) no hace nada', async () => {
    await t.post('/products', { name: 'Malbec Testigo', price_retail: 1000, initial_stock: 0 })
    // Igual que el ataque: fetch 'no-cors' / <form enctype=text/plain> a /data/reset.
    const res = await fetch(`${t.url}/api/data/reset`, { method: 'POST', headers: { 'Content-Type': 'text/plain', Origin: 'http://localhost:5999' }, body: 'x' })
    expect(res.status).toBe(403)
    expect((await res.json()).error).toMatch(/solo acepta cambios hechos desde sus propias pantallas/)
    const products = await t.get('/products')
    expect(products.body.map((p: any) => p.name)).toContain('Malbec Testigo')
  })

  it('rechaza también subidas de archivo, borrados y PUT sin el encabezado', async () => {
    const up = await fetch(`${t.url}/api/backups/restore-upload`, { method: 'POST', body: new Uint8Array([1, 2, 3]) })
    expect(up.status).toBe(403)
    const del = await fetch(`${t.url}/api/products/1`, { method: 'DELETE' })
    expect(del.status).toBe(403)
    const put = await fetch(`${t.url}/api/settings`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: '{}' })
    expect(put.status).toBe(403)
    const wrong = await fetch(`${t.url}/api/demo/load`, { method: 'POST', headers: { 'X-VINOH': '0' } })
    expect(wrong.status).toBe(403)
  })

  it('no contesta preflights (OPTIONS): un sitio de afuera no puede pedir permiso para mandar el encabezado', async () => {
    const res = await fetch(`${t.url}/api/data/reset`, {
      method: 'OPTIONS',
      headers: { Origin: 'http://evil.example.com', 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'x-vinoh' },
    })
    expect(res.status).toBe(403)
    expect(res.headers.get('access-control-allow-origin')).toBeNull()
    expect(res.headers.get('access-control-allow-headers')).toBeNull()
  })

  it('con el encabezado funciona normal, y las lecturas y descargas (GET) no lo necesitan', async () => {
    const created = await fetch(`${t.url}/api/products`, {
      method: 'POST',
      headers: { 'X-VINOH': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Con encabezado', price_retail: 1000, initial_stock: 0 }),
    })
    expect(created.status).toBe(201)
    expect((await fetch(`${t.url}/api/products`)).status).toBe(200)
    const xlsx = await fetch(`${t.url}/api/products/export`)
    expect(xlsx.status).toBe(200)
    expect(xlsx.headers.get('content-type')).toMatch(/spreadsheetml/)
  })
})

describe('Otra página no puede ni siquiera leer (Sec-Fetch-Site)', () => {
  it('reconoce qué pedidos vienen de otra página', () => {
    expect(isFromAnotherSite('cross-site')).toBe(true)
    expect(isFromAnotherSite('same-site')).toBe(true) // otro programa web en otro puerto de esta compu
    expect(isFromAnotherSite(' Cross-Site ')).toBe(true)
    expect(isFromAnotherSite('same-origin')).toBe(false) // las pantallas del programa
    expect(isFromAnotherSite('none')).toBe(false) // la persona escribió la dirección o usó un favorito
    expect(isFromAnotherSite(undefined)).toBe(false) // el lanzador, curl, navegadores viejos
  })

  it('un GET que el navegador marca como hecho por otra página se rechaza: no hace trabajar al programa', async () => {
    for (const site of ['cross-site', 'same-site']) {
      for (const p of ['/health', '/export/all', '/products', '/system/autostart']) {
        const r = await rawRequest(p, { headers: { Host: 'localhost:3030', 'Sec-Fetch-Site': site, 'Sec-Fetch-Mode': 'no-cors' } })
        expect(r.status, `${site} ${p}`).toBe(403)
        expect(r.body.error).toMatch(/solo responde a sus propias pantallas/)
      }
    }
  })

  it('las pantallas del programa, la barra de direcciones y los pedidos sin ese encabezado siguen andando', async () => {
    for (const headers of [{ 'Sec-Fetch-Site': 'same-origin' }, { 'Sec-Fetch-Site': 'none' }, {}] as Record<string, string>[]) {
      const r = await rawRequest('/health', { headers: { Host: 'localhost:3030', ...headers } })
      expect(r.status, JSON.stringify(headers)).toBe(200)
    }
    // Y un cambio desde las pantallas (mismo origen + X-VINOH) también.
    const created = await rawRequest('/products', {
      method: 'POST',
      headers: { Host: 'localhost:3030', 'Sec-Fetch-Site': 'same-origin', 'X-VINOH': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Desde la pantalla', price_retail: 1000, initial_stock: 0 }),
    })
    expect(created.status).toBe(201)
    // Con el encabezado de escritura pero desde otra página, no.
    const forged = await rawRequest('/products', {
      method: 'POST',
      headers: { Host: 'localhost:3030', 'Sec-Fetch-Site': 'cross-site', 'X-VINOH': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Desde otra página', price_retail: 1000, initial_stock: 0 }),
    })
    expect(forged.status).toBe(403)
  })
})

describe('Pedidos mal armados: no son "errores inesperados" ni llenan el registro', () => {
  it('una dirección que no se puede leer (% sueltos) da 400 sin anotar nada', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      for (const p of ['/products/%E0%A4%A', '/backups/%zz/download']) {
        const r = await rawRequest(p)
        expect(r.status, p).toBe(400)
        expect(r.body.error).toMatch(/no tiene un formato válido/)
      }
      expect((await rawRequest('/%E0%A4%A')).status).toBe(404) // una dirección que no es de ninguna función
      // También fuera de /api (las pantallas).
      const u = new URL(t.url)
      const status = await new Promise<number>((resolve, reject) => {
        http.get({ host: u.hostname, port: u.port, path: '/vinos/%E0%A4%A' }, (res) => {
          res.resume()
          resolve(res.statusCode ?? 0)
        }).on('error', reject)
      })
      expect(status).toBe(400)
      expect(log).not.toHaveBeenCalled()
    } finally {
      log.mockRestore()
    }
  })

  it('el mismo error se anota como mucho una vez por minuto (y después dice cuántas veces más pasó)', () => {
    resetLogLimits()
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.useFakeTimers()
    try {
      for (let i = 0; i < 500; i++) logLimited('clave', '[VINOH] algo falla')
      expect(log).toHaveBeenCalledTimes(1)
      logLimited('otra', '[VINOH] otra cosa') // un error distinto sí se anota
      expect(log).toHaveBeenCalledTimes(2)
      vi.advanceTimersByTime(61_000)
      logLimited('clave', '[VINOH] algo falla')
      expect(log).toHaveBeenCalledTimes(3)
      expect(String(log.mock.calls[2].at(-1))).toMatch(/499 veces más/)
      // Aunque cada pedido traiga un error distinto, lo que se recuerda tiene tope.
      for (let i = 0; i < 5000; i++) logLimited(`distinto-${i}`, 'x')
      expect(log.mock.calls.length).toBeLessThanOrEqual(3 + 5000)
    } finally {
      vi.useRealTimers()
      log.mockRestore()
      resetLogLimits()
    }
  })
})

describe('El programa dice cuál es (para no confundir dos copias)', () => {
  it('/health informa la carpeta del programa y la de los datos', async () => {
    const r = await t.get('/health')
    expect(r.body).toEqual({ ok: true, app: 'VINOH! Finanzas', dir: PROJECT_ROOT, data_dir: null }) // en las pruebas la base está en memoria
  })
})
