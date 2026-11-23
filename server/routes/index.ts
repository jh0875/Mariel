// Todas las rutas de la API cuelgan de /api. Cada módulo define sus rutas completas
// (ej: el router de vinos define '/products' y '/stock/...').
import { Router } from 'express'
import { DATA_DIR, IN_MEMORY, PROJECT_ROOT } from '../db'
import products from './products'
import sales from './sales'
import purchases from './purchases'
import suppliers from './suppliers'
import expenses from './expenses'
import accounts from './accounts'
import clients from './clients'
import dashboard from './dashboard'
import goals from './goals'
import reports from './reports'
import calculator from './calculator'
import events from './events'
import settings from './settings'
import system from './system'

const api = Router()

// Además de "estoy andando", dice QUÉ VINOH! es: la carpeta del programa y la de los datos. Así el
// lanzador de otra copia (otra carpeta) no lo confunde con el suyo y avisa, en vez de decir "ya
// estaba abierto" y dejar que se sigan cargando ventas en la copia que no era.
api.get('/health', (_req, res) => {
  res.json({ ok: true, app: 'VINOH! Finanzas', dir: PROJECT_ROOT, data_dir: IN_MEMORY ? null : DATA_DIR })
})

for (const r of [products, sales, purchases, suppliers, expenses, accounts, clients, dashboard, goals, reports, calculator, events, settings, system]) {
  api.use(r)
}

export default api
