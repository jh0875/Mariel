# VINOH! Finanzas — Arquitectura y contratos

Documento técnico para quien mantenga el sistema. (La guía para usuarios está en `README.md` y dentro del programa, en **Ayuda**.)

## 1. Qué es y por qué está hecho así

Sistema de finanzas, costos, stock y ventas para una empresa de vinos. **Corre solo en la computadora** (localhost, `127.0.0.1:3030`): nadie de afuera puede entrar y no hay que pagar servidores.

Decisiones y su porqué:

| Decisión | Por qué |
|---|---|
| **Node.js + SQLite (`node:sqlite`)** | Un solo archivo de datos (`data/vinoh.db`), nada que compilar al instalar (viene con Node ≥ 22.13), funciona igual en Windows, Mac y Linux. |
| **Express (API) + React/Vite (pantallas)** | Separación clara: la API calcula y valida, la interfaz muestra. |
| **Lanzador de doble clic** (`INICIAR-VINOH-*.bat/.command`) | Los usuarios no son de sistemas: un clic instala lo necesario la primera vez, compila la interfaz si cambió y abre el navegador. |
| **Arranque automático opcional** (Configuración → «Arranque automático», `server/lib/autostart.ts`) | El programa va a estar andando cada vez que prenden la compu. Se usa el mecanismo estándar de cada sistema para abrir algo al iniciar sesión (carpeta Inicio de Windows con un `.vbs` sin ventana, LaunchAgent en Mac, `~/.config/autostart` en Linux): no pide ser administrador y se desactiva borrando un archivo. El archivo es la única fuente de verdad (no se guarda en la base). Como corre sin ventana, hay un «Cerrar VINOH!» en la misma sección y lo que pasa al arrancar queda en `data/arranque-automatico.log` (se agrega al final y tiene un tope de 2 MB: al pasarlo se vacía, así nunca llena el disco). **Nunca se repunta solo a otra carpeta:** si el archivo abre otra copia de VINOH!, la pantalla lo avisa y cambiarlo pide confirmación (`take_over`). Lo único que se corrige solo al abrir es lo que le impediría arrancar (el Node anotado ya no existe, o la compu ya no corre ese tipo de archivo), sin tocar el resto. |
| **Un solo VINOH! por carpeta de datos** (`server/lib/instance-lock.ts`) | Con el arranque automático es fácil abrir el programa dos veces (el que arrancó solo y un doble clic), o tener dos copias en la compu. Dos programas sobre los mismos datos se pisan (el segundo haría la limpieza del arranque sobre una restauración que el primero tiene en curso). Por eso, antes de tocar nada de `data/`, el servidor toma un **candado**: una base SQLite mínima (`data/vinoh.lock`) con una transacción exclusiva abierta. Si el programa se cierra de golpe, el sistema operativo lo suelta solo (no quedan candados viejos ni hay que adivinar con un PID). El candado no depende de que cada punto de entrada se acuerde de pedirlo: también lo toman `openDatabase()`, `cleanupLeftovers()`, `restoreFromFile()` y `startFresh()` (pedirlo de nuevo no hace nada), así que ningún camino abre ni «ordena» los datos que usa otro proceso (`DataDirBusyError`). Además, `/api/health` dice **qué** VINOH! es (carpeta del programa y de los datos): si el que contesta es este mismo, «ya estaba abierto» (código de salida 80); si es otro, se avisa cuál y este no se abre (81). |
| **Copias de seguridad automáticas diarias** (`data/backups/`: al arrancar y cada hora se revisa si ya hay la de hoy; 30 automáticas + 30 a mano/de seguridad, con cupos separados) | Un archivo local se puede borrar o romper; con esto siempre hay vuelta atrás. Restaurar revisa la copia (integridad, tablas, versión) antes de tocar nada y vuelve sola a la anterior si algo falla. |
| **Restaurar con «diario» en disco** (`server/lib/restore-journal.ts`) | Restaurar cambia archivos de lugar (la base real se aparta como `vinoh.db.previous`, la copia ocupa su lugar) y cualquier paso puede cortarse (luz, antivirus u OneDrive con un archivo tomado). Antes de mover nada se anota `vinoh.db.restore.json` y recién deja de estar cuando la copia nueva quedó abierta y probada: eso es la confirmación (se le cambia el nombre en un solo paso —que falla si el diario o la base apartada ya no están— y después se borra; así en Windows no queda un diario «borrándose» que todavía figure). **Con diario**, la base buena es la apartada y lo que haya en `vinoh.db` se descarta; **sin diario**, una `.previous` es una sobra de una restauración terminada (se guarda como copia antes de borrarla). El diario anota además si la base real tenía `-wal`, para no aplicarle nunca un `-wal` a la base equivocada. Mientras quede algo por deshacer, `db()` no abre ni crea nada (`RecoveryError` → 503 `restore_pending`) y lo reintenta solo en cada pedido, cada 5 segundos y al arrancar; el programa **arranca igual, en modo limitado** (con el arranque automático no hay ventana donde leer un aviso), y la pantalla lo explica y se actualiza sola cuando se resuelve. **Nunca se decide con un «no sé»**: si no se puede saber si un archivo está, o no se puede leer el diario (sin permiso, archivo tomado, falla del disco), no se toma como «no está» ni como «no dice»: se frena y se reintenta (`exists`/`sizeOf` estrictos). |
| **Todo en pesos, montos finales (con impuestos)** | Es lo que la gente ve en el ticket/factura. El dólar es solo referencia (Configuración). |
| **Criterio devengado para el resultado, percibido para la caja** | Es lo correcto contablemente y se explica en Ayuda ("Resultado ≠ Caja"). |
| **Costo promedio ponderado con recálculo histórico** | Método estándar para comercios (y aceptado por ARCA). Si se carga algo con fecha vieja o se edita, se recalcula todo el vino en orden y los números cierran. |
| **Flete de compras prorrateado en el costo** | El costo de cada botella es el real ("puesto en depósito"). |

## 2. Estructura

```
client/            Interfaz (React + Vite + Tailwind v4)
  src/components/ui/      Kit de componentes (usar SIEMPRE estos)
  src/components/charts/  Gráficos (Recharts con estilo de la marca)
  src/lib/                api.ts, queries.ts, format.ts, glossary.ts, period.tsx, nav.ts, hooks.ts, eventPreset.ts, alta.ts, leaveGuard.ts
  src/pages/<modulo>/     Una carpeta por pantalla
  src/layout/             Menú lateral, barra superior
server/            API (Express 5 + node:sqlite)
  paths.ts                Dónde están las cosas en el disco (carpeta del programa, datos, copias)
  db.ts                   Conexión, migraciones, helpers all/get/run/scalar/tx
  lib/                    http.ts (errores/validación), excel.ts (exportar/leer), backup.ts (copias y restauración),
                          restore-journal.ts (diario de la restauración en curso), guard.ts (solo localhost + X-VINOH),
                          autostart.ts (abrir al prender la compu), lifecycle.ts (cerrar desde la pantalla),
                          instance-lock.ts (un solo VINOH! por carpeta de datos)
  services/               Lógica de negocio central (stock, pagos, ventas, compras, gastos, finanzas, cashProjection)
  routes/<modulo>.ts      Rutas de cada módulo (cada router define sus paths completos bajo /api)
  seed/demo.ts            Datos de ejemplo
  tests/                  Tests (vitest)
shared/            Tipos (también las respuestas de Eventos), constantes, validaciones (zod), fechas y fórmulas (calc.ts, pricing.ts)
scripts/iniciar.mjs Arranque para usuarios
data/              (no se versiona) base de datos y backups
```

Comandos: `npm run dev` (API + Vite con recarga), `npm run build`, `npm start`, `npm test`, `npm run typecheck`, `npm run demo`.

## 3. Modelo contable (el corazón)

- **Stock** = suma de `stock_movements`. Tipos: `inicial`, `compra` (entran con su costo), `venta`, `rotura`, `degustacion`, `regalo`, `consumo`, `ajuste` (±), `devolucion` (+, al promedio; **ya no se carga a mano**: una devolución se registra editando la venta; el tipo queda para datos viejos), `revaluo` (fija costo, qty 0). Nunca escribir `products.stock` o `products.unit_cost` a mano: usar `services/stock.ts` (`addMovement`, `removeMovementsByRef`, `recalcProduct`). Orden de la historia de un vino (`movementOrderSql`, el mismo para el costo promedio y para el «saldo» de la ficha y los Excel): el alta primero, después por fecha y, dentro del mismo día, primero lo que entra y después lo que sale.
- **Costo de lo vendido (CMV)** = Σ `sale_items.qty × sale_items.unit_cost`; `unit_cost` lo mantiene el recálculo de stock.
- **Mermas** = movimientos no-venta (`SHRINKAGE_KINDS`: ajuste, rotura, degustación, regalo, consumo y las devoluciones viejas) valorizados al costo. Las salidas suman merma; las entradas (un **sobrante** al contar) la restan. Así siempre cierra: stock al inicio + compras − CMV − mermas = stock al final.
- **Caja** = tabla `payments` (in/out por cuenta). El saldo de una cuenta (`accountBalances(asOf = hoy)`) suma lo movido **hasta hoy**: un pago cargado con fecha futura (ej. un gasto fijo del día 20 marcado como pagado) sale de la caja ese día. Esos movimientos son **programados** (`scheduledPayments(ref, until)`): su documento figura pagado, pero la proyección de caja a 30 días (`services/cashProjection.ts`, la usan Caja e Inicio), la alerta «la caja no alcanza», la de «esta semana» y las tarjetas de cuentas los muestran aparte. Cobros de ventas (`ref_type='sale'`), pagos de compras/gastos, comisiones automáticas (`sale_fee`, proporcionales a cada cobro), transferencias (`transfer`, dos patas con `transfer_id`) y movimientos manuales (aporte, retiro, préstamos, ajuste…).
- **Estado de cobro/pago** se deriva: `paid = Σ payments`, `balance = total − paid`, `status ∈ pagado|parcial|pendiente`, `overdue` si hay `due_date` vencida.
- **Resultado** (`services/finance.ts → periodSummary`): `Ventas − CMV − Comisiones − Mermas − Gastos`. Comprar vino NO es gasto.
- **Vocabulario** (igual en todas las pantallas y Excel): *Ganancia bruta* = ventas − CMV; *Margen bruto* = ganancia bruta ÷ ventas; *Te quedó* = ventas − CMV − comisiones (Ventas, detalle de venta, Eventos, Canales, Clientes, «¿De dónde vienen las ventas?» de Inicio y sus Excel; nunca «te dejó»); *Margen después de IIBB y comisión* = el de la Calculadora.
- **Punto de equilibrio** (`finance.breakEvenFrom` / `breakEvenLastMonths`): gastos fijos promedio ÷ margen de contribución, los dos sobre los **mismos meses completos**. Calculadora y Metas usan los últimos 3 meses completos; Reportes, los meses completos del período elegido (si no hay ninguno, los últimos 3, y lo dice). Los meses parciales (recortados por el período o en curso: `shared/dates → monthPart`) se rotulan («feb 26 (15 al 28)», «en curso») y no entran en promedios.
- **Ritmo de venta de un vino**: vendidas en los últimos 90 días ÷ 90, o ÷ los días que lleva en el sistema si es más nuevo (`shared/calc → salesWindowDays`). Un vino con menos de 90 días (`is_new`) no se marca como «quieto / plata parada».
- Servicios listos para usar: `createSale/updateSale/deleteSale/collectSale/listSales/getSaleDetail`, `pendingLists/projection` (cashProjection), `scheduledPayments/scheduledTotals`, `breakEvenFrom/breakEvenLastMonths`, `createPurchase/...`, `createExpense/...`, `generateRecurringForMonth`, `addSettlement`, `deletePayment`, `addTransfer`, `accountBalances`, `periodSummary`, `monthlySeries`, `stockValue`, `receivables`, `payables`, `salesByProduct`, `salesByChannel`, `expensesByCategory`, `lowStock`.

## 4. Convenciones de la API

- Todo bajo `/api`. JSON. Fechas `YYYY-MM-DD` (que existan: usar el esquema `date` de `shared/schemas.ts`). Plata como número en pesos.
- **Seguridad local** (`server/lib/guard.ts`), tres reglas: (1) solo se atienden pedidos con `Host` localhost/127.0.0.1/[::1] (403 si no); (2) todo lo que no sea GET/HEAD tiene que traer `X-VINOH: 1` (403 si no; los OPTIONS se rechazan); (3) ni las lecturas se atienden si el navegador avisa que el pedido lo hizo otra página (`Sec-Fetch-Site` distinto de `same-origin`/`none` → 403): otra página no podría leer la respuesta, pero sí hacer trabajar al programa o llenar el registro. Los pedidos sin ese encabezado (curl, scripts) siguen pasando con las reglas 1 y 2. `client/src/lib/api.ts` y `server/tests/helpers.ts` mandan `X-VINOH` solos; cualquier script que escriba en la API tiene que agregarlo. El lanzador y el servidor preguntan «¿quién está andando?» con `node:http` (no con `fetch`, que agrega encabezados `Sec-Fetch-*` por su cuenta).
- **Registro de errores con freno** (`lib/http.ts → logLimited`): el mismo error se anota como mucho una vez por minuto (y después cuántas veces más pasó); un pedido mal armado (4xx) no se anota. Cuando el programa arranca solo, lo que se anota va a un archivo: no puede crecer sin límite.
- Validar el body con los esquemas de `shared/schemas.ts` usando `validate(schema, req.body)` (tira 400 con mensaje en castellano).
- Errores: `throw new HttpError(status, 'mensaje para el usuario')` / `notFound('el vino')`. El manejador global responde `{ error }`.
- Filtros de período: `parsePeriod(req)` → `{from, to}` (default: mes actual). Query helpers `qs(req,'x')`, `qn(req,'x')`.
- Crear (`POST`) devuelve el registro creado (incluye `id`). Editar (`PUT`) devuelve el registro actualizado. Borrar (`DELETE`) devuelve `{ ok: true }`.
- Si algo tiene movimientos y no se puede borrar → 409 con sugerencia de desactivar.
- Excel: `sendWorkbook(res, excelFilename('ventas'), [{ name, title, subtitle: periodSubtitle(from,to), columns, rows, notes }])`. Columnas tipadas (`money`, `int`, `percent`, `date`, `text`); fila de totales automática; agregar `notes` explicando cómo leer la planilla.
- Subidas de archivos (Excel/backup): el cliente manda el binario crudo (`api.upload`); en la ruta usar `express.raw({ type: () => true, limit })` con un límite acorde (importar vinos: 5 MB). Para leer un Excel subido usar `readSheetRows(buffer, { maxRows })` de `lib/excel.ts` (lee en streaming y corta apenas se pasa del máximo).
- Archivos de ruta: `server/routes/<modulo>.ts` exporta `default` un `Router()`; ya están registrados en `routes/index.ts`.

### Endpoints por módulo

Reglas comunes: los listados de ventas, compras y gastos aceptan `from`/`to` **opcionales** (sin ellos traen todas las fechas); los resúmenes (`/summary`), Inicio y los Excel usan `parsePeriod` (sin fechas = mes actual). Los cobros/pagos parciales usan `settlementInput` y devuelven el detalle actualizado. Fuera de módulo: `GET /health` → `{ ok, app, dir, data_dir }` (carpeta del programa y de los datos: con eso el lanzador distingue «este mismo VINOH!» de «otra copia»).

**Vinos y stock** (`routes/products.ts`)
- `GET /products?active=1|0` → `ProductWithStats[]` = `Product` + `sold_90d`, `days_of_stock` (null si no vendió), `margin_retail`, `margin_wholesale` (0..1), `stock_value`.
- `GET /products/:id` → `{ product, movements (últimos 300, con saldo), stats, monthly (12 meses) }`. `stats`: `sold_total, revenue_total, cost_total, profit_total, sold_90d, days_of_stock, last_sale_date, last_purchase_date, last_purchase_cost, last_purchase_supplier, shrinkage_bottles, shrinkage_cost, reorder_suggestion, first_movement_date`.
- `POST /products` (`productInput`; crea el movimiento `inicial` con `initial_stock` y `unit_cost`) · `PUT /products/:id` (mezcla con lo guardado) · `DELETE /products/:id` (409 si tiene ventas/compras o movimientos: sugerir desactivar).
- `GET /products` también trae `alta_date` (día del stock inicial), `first_date`, `rate_days` (días con que se mide el ritmo de venta) e `is_new` (< 90 días).
- `POST /products/:id/adjust` (`stockAdjustInput`; con `kind:'ajuste'` acepta `counted` = botellas contadas ese día y calcula la diferencia contra el stock **a esa fecha**; `kind:'devolucion'` → 400 explicando que se corrige la venta) · `GET /products/:id/stock-at?date` → `{ date, stock }` · `POST /products/:id/cost` (`costChangeInput`). Ajustes y cambios de costo con fecha anterior al primer movimiento del vino → 400. Devuelven el `Product`.
- `GET /stock/movements?from&to&product_id&kind` → `MovementRow[]` · `DELETE /stock/movements/:id` (solo manuales; los de ventas/compras se cambian desde su documento).
- `POST /products/bulk-price[?preview=1]` (`bulkPriceInput`) → `{ updated, matched, preview, examples[] }` (las bajas redondean hacia abajo).
- Excel: `GET /products/export?active=1` · `GET /products/price-list?list=minorista|mayorista` · `GET /products/import-template[?con_vinos=1]` · `POST /products/import` (binario) → `{ created, updated, errors[{row,message}], notes, total }` · `GET /stock/export?from&to&product_id` (con `product_id` y sin fechas: toda su historia).

**Ventas** (`routes/sales.ts`)
- `GET /sales?from&to&channel&client_id&event_id&product_id&status` (`status`: `pagado|parcial|pendiente|por_cobrar|vencida`) → `SaleWithStatus[]` + `items_preview[{name, qty, is_wine}]`.
- `GET /sales/summary?from&to` → `{ from, to, count, total, bottles, cost, fees, profit, margin, avg_ticket, pending, pending_count, overdue, overdue_count, receivables, first_sale_date, by_channel[], by_payment_method[], by_day[] }`.
- `GET /sales/:id` → `SaleDetail` · `POST /sales` (`saleInput`) · `PUT /sales/:id` (si el total y la cuenta no cambian, conserva los cobros y sus fechas) · `DELETE /sales/:id`.
- `POST /sales/:id/payments` (`saleSettlementInput`: además `payment_method` opcional; si la venta no tenía cobros y cambia el medio, la venta pasa a ese medio y su comisión se recalcula) → `SaleDetail` · `GET /sales/:id/receipt[?print=1]` (comprobante HTML imprimible, no es factura) · `GET /sales/export` (mismos filtros).

**Compras + Proveedores** (`routes/purchases.ts`, `routes/suppliers.ts`)
- `GET /purchases?from&to&supplier_id&product_id&status` (`status`: `pagado|parcial|pendiente|por_pagar|vencida`) → `PurchaseWithStatus[]` + `items_preview[{name, qty}]`.
- `GET /purchases/summary?from&to` → `{ count, total, subtotal, shipping, bottles, avg_cost_per_bottle, avg_invoice_cost, shipping_share, pending, pending_count, payables{total,count,overdue,overdue_count,next_due}, by_supplier[], … }`.
- `GET /purchases/last-prices?supplier_id` → `[{ product_id, unit_cost, date, supplier_id, supplier_name, same_supplier }]` (último precio de factura por vino, priorizando ese proveedor).
- `GET/PUT/DELETE /purchases/:id` · `POST /purchases` · `POST /purchases/:id/payments` · `DELETE /purchases/:id/payments/:paymentId` · `GET /purchases/export` (con `status=por_pagar|vencida` y sin fechas: lo que se debe hoy, de cualquier fecha). Al editar una compra pagada se conservan las fechas y cuentas de sus pagos.
- `GET /suppliers` → `Supplier` + `balance, overdue, purchases_balance, expenses_balance, total_bought, bottles, purchases_count, last_purchase, expenses_total, expenses_count`.
- `GET /suppliers/:id` → `{ supplier, purchases, expenses, stats{…, top_wines}, wines[] (con price_change), monthly (12 meses) }` · `POST/PUT/DELETE /suppliers[/:id]` · `GET /suppliers/export`.

**Gastos** (`routes/expenses.ts`)
- `GET /expenses?from&to&category&nature&status&event_id&supplier_id` (`status`: `pagado|parcial|pendiente|por_pagar|vencido`) → `ExpenseWithStatus[]` · `GET /expenses/:id` → detalle con pagos.
- `GET /expenses/summary?from&to` → `{ total, fixed, variable, count, pending, overdue, payables_total, sales, vs_sales, by_category[{…, nature: fijo|variable|mixto, fixed, variable}], gone_categories, previous, comparison{mode, comparable, current, previous}, monthly, first_expense_date }`.
- `POST /expenses` (`expenseInput` + opcionales `repeat_monthly`, `repeat_auto_paid`: crea también la plantilla de gasto fijo) · `PUT/DELETE /expenses/:id` · `POST /expenses/:id/payments` · `DELETE /expenses/:id/payments/:paymentId` · `GET /expenses/export`.
- `GET/POST/PUT/DELETE /recurring-expenses[/:id]` · `GET /recurring-expenses/status?month` → `{ month, label, templates, generated, missing, missing_amount, monthly_total, items[] }` · `POST /recurring-expenses/generate { month }` → `{ month, label, created, skipped, status }` (no duplica).

**Caja + Clientes** (`routes/accounts.ts`, `routes/clients.ts`)
- `GET /accounts[?as_of]` → `AccountWithBalance` + `month_in, month_out` (del mes, hasta hoy), `month_scheduled_in, month_scheduled_out` (lo ya cargado para lo que queda del mes), `movements_count, last_movement`. Los saldos cuentan los movimientos **hasta hoy** (o `as_of`): un pago cargado con fecha futura todavía no descuenta. `POST/PUT/DELETE /accounts[/:id]` (siempre queda al menos una activa) · `POST /accounts/:id/reconcile { date, counted }` (arqueo: registra el ajuste por la diferencia).
- `GET /movements?from&to&account_id&direction&ref_type` (`ref_type` admite lista separada por comas y `manual`) → `{ from, to, account_id, rows[], summary{total_in,total_out,net,count,opening_balance,closing_balance,transfers} }` · `POST /movements` (`manualCashInput`) · `PUT /movements/:id` (solo manuales) · `POST /transfers` · `DELETE /payments/:id` (genérico) · `GET /movements/export`.
- `GET /pending` → `{ receivables[], payables[], totals, projection }` (proyección a 30 días; `in_breakdown`/`out_breakdown` traen `scheduled` y `projection.scheduled_items[]` el detalle de lo programado) · `GET /pending/export` · `GET /cashflow?from&to` (default: últimos 12 meses) → `{ months[], by_kind[], totals, projection }` · `GET /cashflow/export`.
- `GET /clients` → `Client` + `total_bought, bottles, purchases_count, first_purchase, last_purchase, balance, overdue, pending_count, year_total, profit` · `GET /clients/:id` → `{ client, sales, stats{…, favorite_wines}, monthly }` · `POST/PUT/DELETE` · `GET /clients/export`.

**Inicio + Metas** (`routes/dashboard.ts`, `routes/goals.ts`)
- `GET /dashboard?from&to` → `{ period, today, period_label, period_phrase, summary, previous, same_days_previous, comparison{mode, label, detail, current, previous, partial, data_since, after_today}, series (12 meses), cash{total, accounts, scheduled{out,in}}, stock, receivables, payables, low_stock, top_products, by_channel, goal_month, goal, alerts[], insights[], setup }`. `cash.scheduled` = movimientos ya cargados con fecha posterior a hoy (todavía no están en el saldo). `GET /dashboard/export`.
- `GET /goals?year` → 12 × `GoalMonth` (el Excel trae «¿Cumplida?» y el avance por debajo de la meta se redondea para abajo) (meta + `actual`, `progress`, `status: past|current|future`…) · `PUT /goals/:month` (`goalInput` sin `month`) · `DELETE /goals/:month` · `GET /goals/suggest?month` → `{ break_even_sales, last_year_plus_inflation, avg_last_3_months, suggestion, basis, explanation, steps[], … }` · `GET /goals/export?year`.

**Reportes** (`routes/reports.ts`)
- `GET /reports/pnl|channels|clients|expenses|inflation?from&to` (default: últimos 12 meses) → `{ period: { from, to, requested, trimmed }, … }`: el período se recorta a los meses con datos (sin meses vacíos al principio ni futuros). Los meses de `pnl`, `expenses.by_month` e `inflation` traen `partial` + `partial_note`; `expenses` trae `avg_months`, `avg_basis: 'period'|'last_3'`, `avg_sales` y el equilibrio con esos meses. `products[]` trae `is_new`. `GET /reports/products` devuelve un **array** (`ProductReportRow[]`, análisis ABC). Cada uno tiene `/export`; `GET /reports/full/export` = todas las hojas + índice.
- `GET /inflation` · `PUT /inflation/:month { rate }` · `DELETE /inflation/:month`.

**Calculadora** (`routes/calculator.ts`, fórmulas en `shared/pricing.ts`)
- `GET /calculator/context` → `CalculatorContext` (`has_data, months_used, avg_sales, avg_bottles, avg_price_per_bottle, avg_cost_per_bottle, avg_cogs, avg_fixed_expenses, avg_variable_expenses, avg_fees, avg_shrinkage, avg_fee_pct, variable_pct_of_sales, gross_margin, avg_net_result, fixed_by_category, pricing, usd_rate, usd_rate_date, payment_methods, units_per_box, products`). Promedios de los últimos meses completos.
- `GET /calculator/prices?target_margin_pct&iibb_pct&fee_pct&round_to&wholesale_discount_pct` → `PriceReviewRow[]` (revisión de precios de los vinos activos) · `GET /calculator/prices/export`.
- Ojo: el margen de la Calculadora es **después de IIBB y comisión** (`suggestPrice`: precio = costo ÷ (1 − margen − IIBB − comisión)); el «Margen objetivo» de Configuración, Vinos y Reportes es **margen bruto**. Las dos pantallas lo explican.

**Eventos** (`routes/events.ts`; tipos `EventSummary`, `EventWithSummary`, `EventSale`, `OpenedBottle`, `EventDetail` en `shared/types.ts`; `openBottlesInput` en `shared/schemas.ts`)
- `GET /events?from&to` (opcionales) → `EventWithSummary[]` · `GET /events/:id` → `EventDetail` (`{ event, summary, sales, expenses, opened, after, budget_used }`) · `POST/PUT/DELETE /events[/:id]` (al cambiar la fecha se mueven las botellas abiertas de ese día).
- `POST /events/:id/open-bottles` (`openBottlesInput`) → `EventDetail` + `created` · `DELETE /events/:id/open-bottles/:movementId` · `GET /events/export` · `GET /events/:id/export`.

**Configuración** (`routes/settings.ts`)
- `GET /settings` · `PUT /settings` (`settingsInput`, parcial: mezcla lo que viene; `payment_methods` se mezcla por `key` y rechaza cuentas inexistentes o desactivadas; acepta `category_renames: [{from, to}]`, que renombra los gastos fijos, no los gastos ya cargados).
- `GET /settings/category-usage` → `{ categories[{name, nature, expenses, amount, recurring, last_date}], others[] }` · `GET /system` → `{ version, node, platform, in_memory, db_path, data_dir, backup_dir, db_size, counts[], last_backup, backups_count }`.
- `GET /system/autostart` → `{ supported, reason, enabled, open_browser, outdated, target_dir, other_folder, current_dir, method, file, warning, log_file }` · `PUT /system/autostart { enabled, open_browser?, take_over? }` (escribe o borra el archivo de arranque del usuario; 409 si no se puede: modo de prueba, rutas que no se pueden anotar sin ambigüedad, o el archivo actual es de **otra carpeta** / ilegible y no vino `take_over: true`, que es lo que manda el botón «Actualizar para esta carpeta»). Variables solo para pruebas, que **solo valen en modo memoria**: `VINOH_AUTOSTART_DIR` (carpeta temporal en vez de la real), `VINOH_AUTOSTART_PLATFORM`, `VINOH_AUTOSTART_VBS=0`; en modo memoria sin `VINOH_AUTOSTART_DIR` nunca toca la compu. Al abrir, si el archivo es de esta carpeta pero ya no arrancaría (su Node no existe más, o es un `.vbs` y la compu ya no tiene VBScript), se corrige solo eso, conservando puerto, carpeta de datos y opción del navegador (`refreshAutostartIfStale`).
- `GET /system/shutdown` → `{ available }` · `POST /system/shutdown` → responde `{ ok }` y después apaga el servidor (lo registra `server/index.ts` con `onShutdownRequest`; en las pruebas no hay nadie registrado → 409). Códigos de salida del lanzador y del servidor (los entiende `INICIAR-VINOH-Windows.bat`): **80** = este mismo VINOH! ya estaba abierto (no dice «se cerró»); **81** = hay otro VINOH! abierto, o estos datos los está usando otro proceso: este no se abrió y queda el aviso a la vista. Son números altos a propósito (del 1 al 14 los usa Node).
- `GET /backups` → `{ available, message, data_dir, db_path, backup_dir, keep, backups[{file, size, created_at, kind, label}] }` · `POST /backups` · `GET /backups/:file/download` · `POST /backups/:file/restore` · `POST /backups/restore-upload` (binario). Antes de restaurar, cargar el ejemplo o borrar todo se hace una copia automática (y una copia solo se da por hecha si el archivo quedó en el disco y no está vacío).
- `POST /backups/start-fresh` → `{ ok }`: la salida cuando los datos están **dañados y ninguna copia sirve**. Arma una base nueva y vacía y la «restaura» por el camino de siempre (`lib/backup.ts → startFresh`): lo dañado queda guardado como copia «antes de restaurar» y, si algo falla, todo vuelve a como estaba. Con datos que se leen bien responde 400 y no hace nada (para eso está `POST /data/reset`).
- **Tres formas de arrancar** (`server/index.ts`): normal; **datos dañados** (`createApp({ skipDatabase: true })`: solo andan Copias de seguridad, «Empezar de cero» y Arranque; el resto responde 500 `db_damaged`); **restauración pendiente** (igual, pero todo responde 503 `restore_pending` hasta que se pueda deshacer; ahí no se ofrece restaurar). El cliente distingue los dos casos con `isDbDamaged` / `isRestorePending` (`client/src/lib/api.ts`).
- `GET /export/all` (todo en un Excel) · `POST /demo/load` → `{ ok, sales, purchases, expenses }` (guarda los datos del negocio y el dólar de antes en la clave interna `_before_demo`) · `POST /data/reset { restart_onboarding? }` (borra los datos, mantiene la configuración; si lo que se borra es el ejemplo, devuelve los datos del negocio y el dólar de antes).

## 5. Convenciones de la interfaz

- **Idioma**: castellano rioplatense con voseo ("Cargá", "Mirá", "¿Ya lo cobraste?"). Tono descontracturado pero claro. Nombrar las cosas como las llama la gente del negocio, nunca como se llaman en la base.
- **Siempre** usar el kit `@/components/ui` y `@/components/charts`. Nada de estilos sueltos que repitan lo que ya hay.
- Cada pantalla: `PageHeader` (título + descripción + acciones) → `HelpBox` ("¿Para qué sirve esta pantalla?", con ejemplos y el porqué) → contenido.
- Cada número importante lleva su `InfoTip term="..."` (glosario en `lib/glossary.ts`) o un texto explicativo.
- Una sola acción `variant="primary"` por pantalla. Borrar siempre con `useConfirm()` (`danger: true`).
- Datos: `useApi<T>(path, params)` para leer; `useApiMutation(fn, { success: 'Venta guardada' })` para escribir (refresca todo y avisa con un toast).
- Período: `usePeriod()` (compartido entre pantallas) + `<PeriodPicker/>`.
- Plata: `money()`, `moneyCompact()`, `<Money/>`; porcentajes `pct()`; fechas `date()`, `dateShort()`.
- Formularios: un renglón con datos (cantidad/precio) pero sin vino **nunca** se descarta en silencio: se marca y no deja guardar. Fechas anteriores al alta de un vino → aviso (`lib/alta.ts`), no bloqueo. Pantallas con cambios sin guardar → `useLeaveGuard(activo, textos)` (`lib/leaveGuard.ts`): pregunta antes de salir por el menú o los botones `data-nav-to`.
- Errores: cada pantalla está dentro de un `ErrorBoundary` (en `AppLayout`, se reinicia al cambiar de ruta); si falla la carga de una pantalla (programa cerrado o actualizado) lo explica y, si el servidor contesta, recarga una vez. El período guardado se valida (`parseStoredPeriod`) y los presets se recalculan si cambia el día (`useToday`).
- Formularios en `Modal`. Campos: `Field` + `TextInput` / `MoneyInput` / `IntInput` / `DateInput` / `Select` / `ChoiceCards` / `ProductSelect` / `ClientSelect` / `SupplierSelect` / `AccountSelect` / `EventSelect`. `Field` une solo su etiqueta con el campo del kit que tiene adentro (no hace falta `htmlFor`/`id`; si pasás `htmlFor`, manda el tuyo). `MoneyInput` muestra los centavos completos ("18.586,20").
- Tarjetas de números: `StatTile` (`term` del glosario o `info={{ title, text }}` propio). Pestañas: `Tabs` (si no entran en una línea, bajan a la siguiente).
- Listas: `DataTable` (búsqueda, orden, paginado, totales) con `EmptyState` cuando no hay nada (y botón para cargar el primero).
- Exportar: `<ExportButton path="/sales/export" params={{ from, to }} />`.
- Botones rápidos de arriba: abren `/ventas?nuevo=1`, `/gastos?nuevo=1`, `/compras?nuevo=1`. Cada pantalla usa `useNewParam()` para abrir su formulario. Los parámetros "de una vez" (`nuevo`, `evento`, `cliente`, `importar`…) se borran de la URL apenas se usan; `tab` y `ver` quedan (se pueden compartir/recargar).
- Cobros/pagos: usar `<SettlementModal kind="sale|purchase|expense" … />` de `@/components/forms/SettlementModal` (postea a `/{sales|purchases|expenses}/:id/payments`).
- Colores por grupo del menú (`lib/nav.ts`): naranja = Cómo venimos, celeste = Entra plata, coral = Sale plata, mostaza = Los vinos, marrón = Herramientas.
- Colores de gráficos fijos por concepto (`CHART_COLORS`): ventas azul, gastos coral, costo mostaza, ganancia verde azulado. Los gráficos llevan tabla alternativa (`ChartCard table={…}`).

**Links profundos de cada pantalla** (usalos en vez de inventar otros):

| Pantalla | Parámetros |
|---|---|
| `/` Inicio | — (usa el período compartido) |
| `/caja` | `?tab=movimientos\|pendientes\|flujo` · `?cuenta=ID` (movimientos de esa cuenta) · `?nuevo=1` (nuevo movimiento) |
| `/reportes` | `?tab=resultados\|vinos\|canales\|clientes\|gastos\|inflacion` |
| `/metas` | `?mes=AAAA-MM` (abre la meta de ese mes) |
| `/ventas` | `?nuevo=1` · `&cliente=ID` (cliente elegido) · `&evento=ID` (evento + canal Eventos; si el evento ya pasó, la fecha arranca en la del evento) · `&entrada=1` (con `evento`: renglón «Entrada» = precio de la entrada × personas) · `?ver=ID` (detalle) |
| `/clientes` | `?nuevo=1` (fichas: `/clientes/:id`, `/eventos/:id`, `/proveedores/:id`, `/vinos/:id`, sin parámetros) |
| `/eventos` | `?nuevo=1` |
| `/compras` | `?nuevo=1` · `?proveedor=ID` · `?vino=ID` (abre «Nueva compra» con ese proveedor/vino y su último precio) · `?ver=ID` |
| `/gastos` | `?nuevo=1` · `&evento=ID` (igual que en ventas: fecha del evento si ya pasó) · `?ver=ID` · `?tab=gastos\|fijos\|categorias` |
| `/proveedores` | `?nuevo=1` |
| `/vinos` | `?nuevo=1` · `?importar=1` (abre «Importar desde Excel») |
| `/calculadora` | `?tab=precio\|ganancia\|equilibrio\|simulador\|cajas` · `?vino=ID` («¿A cuánto lo vendo?» con ese vino) |
| `/ayuda` | `#empeza-por-aca`, `#como-hago`, `#como-calcula`, `#diccionario`, `#tus-datos`, `#<clave del glosario>` (ej. `#mermas`), `#<pregunta frecuente>` |
| `/configuracion` | `#negocio`, `#cuentas`, `#medios-de-pago`, `#categorias`, `#precios`, `#stock`, `#dolar`, `#backups`, `#datos` |
| `/bienvenida` | Asistente inicial (se muestra solo mientras `onboarding.completed` es false) |

## 6. Calidad

- `npm run typecheck` y `npm test` tienen que pasar.
- Tests de lógica en `server/tests/*.test.ts`; para probar rutas usar `startTestServer()` de `server/tests/helpers.ts` (base en memoria).
