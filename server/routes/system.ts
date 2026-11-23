// Arranque automático al prender la compu y apagado del programa (ver lib/autostart.ts y
// lib/lifecycle.ts). La información general del sistema (versión, carpetas) está en settings.ts → GET /system.
import { Router } from 'express'
import { z } from 'zod'
import { AutostartError, autostartStatus, setAutostart } from '../lib/autostart'
import { canShutdown, requestShutdown } from '../lib/lifecycle'
import { HttpError, validate } from '../lib/http'

const router = Router()

router.get('/system/autostart', (_req, res) => {
  res.json(autostartStatus())
})

const autostartInput = z
  .object({
    enabled: z.boolean({ required_error: 'Falta decir si se activa o no.', invalid_type_error: 'Falta decir si se activa o no.' }),
    open_browser: z.boolean().default(true),
    /** Confirmación de «Actualizar para esta carpeta»: apuntar acá un arranque que hoy abre otra carpeta. */
    take_over: z.boolean().default(false),
  })
  .strict()

router.put('/system/autostart', (req, res) => {
  const body = validate(autostartInput, req.body)
  try {
    res.json(setAutostart(body.enabled, body.open_browser, { takeOver: body.take_over }))
  } catch (err) {
    if (err instanceof AutostartError) throw new HttpError(409, err.message)
    throw err
  }
})

router.get('/system/shutdown', (_req, res) => {
  res.json({ available: canShutdown() })
})

router.post('/system/shutdown', (_req, res) => {
  if (!canShutdown()) throw new HttpError(409, 'Este VINOH! no se puede cerrar desde la pantalla. Cerrá la ventana donde está andando.')
  // Primero sale la respuesta (la pantalla muestra «VINOH! se cerró») y recién después se apaga.
  res.on('finish', () => setTimeout(() => requestShutdown(), 150))
  res.json({ ok: true })
})

export default router
