# 🍷 VINOH! Finanzas

**El sistema para llevar las cuentas de VINOH! — Viví el vino.**
Ventas, compras, gastos, stock de vinos, caja, costos, metas y reportes, con gráficos, explicaciones en cada número y todo exportable a Excel.

Funciona **solo en tu computadora** (no está en internet): tus datos no salen de ahí y no hay que pagar ningún servicio.

---

## 🚀 Instalarlo en una compu (3 pasos)

1. **Bajalo:** [**hacé clic acá para descargar VINOH!**](https://github.com/jh0875/Mariel/archive/refs/heads/main.zip) (baja un archivo `.zip`).
2. **Descomprimilo:** clic derecho en el `.zip` → **«Extraer todo…»** → «Extraer». (En Mac, doble clic en el `.zip`.)
3. **Instalalo:** abrí la carpeta que se creó y hacé doble clic en el instalador:
   - Windows → **`INSTALAR-VINOH-Windows.bat`**
   - Mac → **`INSTALAR-VINOH-Mac.command`** (clic derecho → *Abrir* → *Abrir*, porque macOS pregunta por archivos descargados)
   - Linux → `./instalar-vinoh-linux.sh`

**Listo.** El instalador hace todo solo: instala Node.js si falta (es gratis; Windows puede preguntar «¿Permitir cambios?» → *Sí*), deja VINOH! en la carpeta **`VINOH`** de tu usuario, pone un acceso **«VINOH Finanzas»** en el escritorio, lo configura para que **se abra solo cada vez que prendan la compu** y lo abre en el navegador (**http://localhost:3030**). La primera vez tarda unos minutos y necesita internet.

> 💡 **Si Windows muestra «Windows protegió su PC»:** tocá **«Más información» → «Ejecutar de todas formas»**. Aparece con cualquier archivo bajado de internet.
>
> 💡 Después de instalar podés borrar el `.zip` y la carpeta que descargaste: VINOH! ya quedó en su lugar.
>
> 🔄 **Para actualizar a una versión nueva:** repetí los 3 pasos. Tus datos y copias de seguridad se mantienen.

Te recibe una bienvenida: podés **probar con datos de ejemplo** (para jugar sin miedo) o **empezar con tus datos**.

### Abrirlo sin instalar (opcional)

Si solo querés probarlo, en vez del instalador hacé doble clic en **`INICIAR-VINOH-Windows.bat`** (Mac: `INICIAR-VINOH-Mac.command`, Linux: `./iniciar-vinoh-linux.sh`). Así corre desde esa carpeta y **mientras lo uses tiene que quedar abierta la ventanita negra**: es el "motor".

## 🔁 Que se abra solo al prender la compu

Si VINOH! va a estar en una compu que se usa para el negocio, lo más cómodo es que **arranque solo**:

Si lo instalaste con el instalador, **ya está activado**. Si no:

1. Abrilo una vez con doble clic (como arriba).
2. Andá a **Configuración → Arranque automático** y prendé el interruptor. Si querés, tildá **«Y que además se abra en el navegador»**.
3. Listo: cada vez que prendan la compu (al iniciar sesión), VINOH! arranca solo, **sin ventana negra**, y queda andando todo el día. La copia de seguridad diaria se hace sola.

- **Para usarlo:** entrá a `http://localhost:3030` (guardalo en favoritos) o hacé doble clic en INICIAR: si ya está andando, no se abre dos veces, solo te lo muestra.
- **Para cerrarlo** (por ejemplo, para copiar la carpeta a un pendrive o actualizar el programa): **Configuración → Arranque automático → «Cerrar VINOH!»**. Tus datos quedan guardados.
- **Para que no arranque más:** apagá el mismo interruptor.
- **Si un día no arranca:** abrilo con doble clic en INICIAR (ahí se ve qué pasa). Lo que pasó en los últimos arranques automáticos queda anotado en `data/arranque-automatico.log`.
- **Si tenés dos copias de VINOH! en la compu** (por ejemplo, una carpeta vieja y una nueva): solo puede estar abierta una a la vez. Si abrís una y ya está andando la otra, te avisa cuál es la que está abierta en vez de decir «ya estaba abierto», para que no cargues ventas en la copia equivocada. Y si el arranque automático quedó apuntando a la otra carpeta, la pantalla lo muestra y lo cambiás con **«Actualizar para esta carpeta»** (nunca se cambia solo).
- **Cómo lo hace (para quien sepa de sistemas):** en Windows deja un `VINOH Finanzas.vbs` en tu carpeta Inicio (`%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup`); en Mac, `~/Library/LaunchAgents/ar.vinoh.finanzas.plist`; en Linux, `~/.config/autostart/vinoh-finanzas.desktop`. No hace falta ser administrador. Si movés la carpeta de VINOH!, la pantalla te avisa para actualizarlo.

## 🗺️ Qué hay adentro

| Sección | Para qué sirve |
|---|---|
| **Inicio** | "¿Cómo venimos?": resultado del mes, ventas, margen, caja, alertas (stock bajo, deudas vencidas) y frases que te explican tus números. |
| **Caja y bancos** | Cuánta plata hay y dónde (efectivo, banco, Mercado Pago). Cobros y pagos pendientes, transferencias, retiros, arqueo. |
| **Reportes** | Estado de resultados mes a mes, rentabilidad por vino (análisis ABC), canales, clientes, gastos e inflación. |
| **Metas** | Objetivos de venta y presupuesto de gastos por mes, con sugerencias (punto de equilibrio, año pasado + inflación). |
| **Ventas** | Cargar ventas en segundos (con precio minorista o mayorista, descuentos, envío, comisión del medio de pago) y ver si están cobradas. |
| **Clientes** | Quién te compra, cuánto, qué vinos prefiere y quién te debe. |
| **Eventos** | Degustaciones, ferias y catas: ¿cuánto dejó cada evento? |
| **Compras de vino** | Lo que le comprás a bodegas. Reparte el flete en el costo de cada botella y actualiza el costo promedio. |
| **Gastos** | Alquiler, sueldos, envíos… Fijos y variables, con plantillas que se generan cada mes. |
| **Proveedores** | Bodegas y servicios, cuánto les compraste y cuánto les debés. |
| **Vinos y stock** | Catálogo, precios, márgenes, stock, alertas, ajustes de inventario, aumento masivo de precios, lista de precios e importación desde Excel. |
| **Calculadora** | ¿A cuánto lo vendo? ¿Cuánto gano? ¿Cuánto tengo que vender para no perder? ¿Qué pasa si sube la bodega? |
| **Ayuda** | Guía paso a paso, preguntas frecuentes y un diccionario con cada concepto explicado. |
| **Configuración** | Datos del negocio, comisiones de cada medio de pago, categorías de gastos, dólar de referencia, copias de seguridad. |

En todas las pantallas vas a ver un **💡 "¿Para qué sirve esta pantalla?"** y un **ⓘ** al lado de cada número: pasá el mouse y te explica qué es, cómo se calcula y por qué importa.

## 💾 Tus datos y las copias de seguridad

- Todo se guarda en la carpeta **`data/`** (archivo `vinoh.db`).
- **Todos los días se hace una copia de seguridad automática** en `data/backups/`: al abrir el programa y, si lo dejás abierto varios días, igual una por día. Se guardan las automáticas de los últimos 30 días y, aparte, hasta 30 copias hechas a mano o «de seguridad» (antes de borrar todo, cargar el ejemplo o restaurar).
- Desde **Configuración → Copias de seguridad** podés hacer una copia en el momento, descargarla o volver a una copia anterior.
- Recomendación: una vez por semana descargá una copia y guardala en un pendrive o en tu nube (Google Drive, Dropbox…).
- Antes de restaurar, el programa revisa que la copia esté sana (si está dañada o es de una versión más nueva, no la usa y tus datos no se tocan).
- **Restaurar tiene vuelta atrás aunque se corte la luz en el medio:** tus datos de antes no se borran hasta que la copia quedó abierta y probada. Si algo falla (o se apaga la compu justo ahí), al volver a abrir VINOH! deja todo como estaba, solo. Si en ese momento no puede (por ejemplo, un antivirus tiene un archivo tomado), VINOH! abre igual, te avisa arriba de todo y lo sigue intentando solo cada pocos segundos: no hay que hacer nada, y mientras tanto no usa ningún dato que no sea el tuyo.
- **Si un día los datos se dañan** (un corte de luz con el disco fallando, por ejemplo), VINOH! abre igual y te avisa arriba de todo, en rojo. Tocá **«Ir a Copias de seguridad»** y después **«Restaurar»** en la copia más nueva: no hace falta mover archivos a mano, y lo dañado queda guardado aparte por las dudas. Si no tenés ninguna copia que sirva (ni ahí, ni en un pendrive, ni en tu nube), en esa misma pantalla aparece **«Empezar de cero»**: deja VINOH! como recién instalado, también guardando aparte lo dañado.
- Para pasar el sistema a otra computadora: **primero cerrá VINOH!** (la ventanita negra, así se guarda todo en `vinoh.db`) y copiá la carpeta completa (incluida `data/`). La primera vez que lo abras en la otra computadora, VINOH! se da cuenta de que viene de otra máquina y reinstala lo necesario para esa (hace falta internet esa vez). Otra opción: instalalo de nuevo, descargá una copia en la computadora vieja (**Configuración → Copias de seguridad → Descargar**) y en la nueva usá **«Restaurar desde un archivo»**.
- Desde **Configuración → Datos** podés descargar **todo en un Excel**.

## 🧮 ¿Cómo hace las cuentas?

- **Resultado** = Ventas − Costo de los vinos vendidos − Comisiones de cobro − Mermas (roturas, degustaciones, regalos) − Gastos.
- **Comprar vino no es un gasto**: la plata se convierte en stock y pasa a ser costo cuando vendés la botella.
- El **costo de cada botella** es el promedio ponderado de tus compras (más la parte del flete).
- El **resultado** cuenta lo que vendiste y gastaste; la **caja**, lo que cobraste y pagaste. Por eso pueden no coincidir (y está bien).
- Todos los montos se cargan **en pesos y con impuestos incluidos**, como figuran en el ticket o la factura. El dólar es solo de referencia.

Todo esto está explicado con ejemplos en **Ayuda** dentro del programa.

---

## 🛠️ Para quien mantenga el sistema (técnico)

- Requisitos: Node.js ≥ 22.13 (usa `node:sqlite`, no hay que compilar nada).
- Instalador para usuarios: `scripts/instalar.mjs` (lo abren `INSTALAR-VINOH-*`; en Windows, si falta Node.js lo instala `scripts/instalar-node-windows.ps1` con winget o el .msi oficial). Copia el programa a `~/VINOH` sin tocar `data/`, prepara todo con `VINOH_SOLO_PREPARAR=1 node scripts/iniciar.mjs`, activa el arranque automático (`server/scripts/activar-arranque.ts`), crea el acceso del escritorio y lo arranca en segundo plano.
- `npm install` · `npm run dev` (API en :3030 + interfaz con recarga en :5173) · `npm run build` · `npm start` · `npm test` · `npm run typecheck` · `npm run demo` (carga datos de ejemplo en `data/`).
- Variables: `PORT` (default 3030), `VINOH_DATA_DIR` (default `./data`; `:memory:` para tests), `VINOH_OPEN_BROWSER=1`.
- El servidor escucha solo en `127.0.0.1` y solo atiende pedidos dirigidos a `localhost`/`127.0.0.1`; todo lo que cambia datos (POST/PUT/DELETE) tiene que traer el encabezado `X-VINOH: 1` (lo manda `client/src/lib/api.ts`). Además, se rechaza cualquier pedido que el navegador marque como hecho por otra página (`Sec-Fetch-Site`). Así una página web de afuera no puede borrar ni leer los datos, ni hacer trabajar al programa (ver `server/lib/guard.ts`). Si escribís scripts contra la API, agregá ese encabezado.
- Un solo VINOH! por carpeta de datos: el servidor toma un candado (`data/vinoh.lock`, ver `server/lib/instance-lock.ts`) antes de tocar los datos; `npm run demo` también, así que no corre con el programa abierto. Códigos de salida: 80 = este mismo VINOH! ya estaba abierto; 81 = hay otro VINOH! abierto o los datos están en uso.
- El lanzador (`scripts/iniciar.mjs`) guarda en `node_modules/.vinoh-platform` para qué sistema se instaló y prueba que los módulos nativos (esbuild, rolldown, lightningcss, tailwind) carguen; si la carpeta vino de otra computadora, reinstala solo.
- Arquitectura, modelo contable y contratos de la API: [`docs/ARQUITECTURA.md`](docs/ARQUITECTURA.md).
