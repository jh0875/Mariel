// Configuración → «Arranque automático»: que VINOH! se abra solo al prender la compu, y cerrarlo
// desde acá (cuando arranca solo no hay ventana para cerrar). Ver server/lib/autostart.ts.
import { useEffect, useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { AlertTriangle, Power, PowerOff, RefreshCw } from 'lucide-react'
import { api } from '@/lib/api'
import { useApi, useApiMutation } from '@/lib/queries'
import { Button, Checkbox, ErrorState, Loading, Switch, useConfirm, useToast } from '@/components/ui'
import { SectionCard } from './parts'
import { PathBox } from './data'
import type { AutostartStatus } from './types'

function Warn({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex items-start gap-2.5 rounded-xl border border-warn/30 bg-warn-soft/70 px-3.5 py-2.5 text-[14px] leading-snug text-ink">
      <AlertTriangle size={17} className="mt-0.5 shrink-0 text-warn" aria-hidden />
      <div className="min-w-0 [&_b]:font-extrabold">{children}</div>
    </div>
  )
}

/** Pantalla que queda cuando se cerró el programa: ya no hay con quién hablar. */
function ClosedScreen() {
  return (
    <div role="alertdialog" aria-labelledby="vinoh-cerrado" className="fixed inset-0 z-[200] grid place-items-center bg-cream p-6 text-center">
      <div className="max-w-md space-y-3">
        <PowerOff size={40} className="mx-auto text-brown" aria-hidden />
        <h2 id="vinoh-cerrado" className="text-[24px] font-extrabold text-ink">
          VINOH! se cerró
        </h2>
        <p className="text-ink-soft">
          Tus datos quedaron guardados. Para volver a abrirlo, hacé doble clic en el archivo <b>INICIAR</b> de la carpeta de VINOH! (o reiniciá la compu, si tenés activado el arranque
          automático).
        </p>
        <p className="text-ink-soft">Ya podés cerrar esta pestaña.</p>
      </div>
    </div>
  )
}

export function AutostartSection() {
  const q = useApi<AutostartStatus>('/system/autostart')
  const canClose = useApi<{ available: boolean }>('/system/shutdown')
  const confirm = useConfirm()
  const toast = useToast()
  const [closed, setClosed] = useState(false)
  // Lo que se va a usar al activar (si todavía no está activado, por defecto también abre el navegador).
  const [openBrowser, setOpenBrowser] = useState(true)
  useEffect(() => {
    if (q.data?.enabled) setOpenBrowser(q.data.open_browser)
  }, [q.data?.enabled, q.data?.open_browser])

  const save = useApiMutation((v: { enabled: boolean; open_browser: boolean; take_over?: boolean }) => api.put<AutostartStatus>('/system/autostart', v), {
    success: (r) =>
      r.enabled
        ? r.open_browser
          ? 'Listo: la próxima vez que prendas la compu, VINOH! se abre solo en el navegador.'
          : 'Listo: la próxima vez que prendas la compu, VINOH! arranca solo (sin abrir el navegador).'
        : 'Listo: VINOH! ya no arranca solo. Lo abrís con el archivo INICIAR, como siempre.',
  })
  // Sin useApiMutation: después de cerrar no hay que volver a pedir nada al servidor (ya no está).
  const shutdown = useMutation({
    mutationFn: () => api.post('/system/shutdown'),
    onSuccess: () => setClosed(true),
    onError: (err: Error) => toast.error(err.message || 'No se pudo cerrar.'),
  })

  const askClose = async () => {
    const ok = await confirm({
      title: '¿Cerrar VINOH!?',
      confirmText: 'Sí, cerrar VINOH!',
      message: (
        <div className="space-y-2">
          <p>
            El programa se apaga y esta pantalla deja de funcionar hasta que lo vuelvas a abrir (con el archivo <b>INICIAR</b>, o al reiniciar la compu si tenés activado el arranque automático).
          </p>
          <p>
            <b>Tus datos quedan guardados.</b> Sirve, por ejemplo, para copiar la carpeta de VINOH! a un pendrive o para actualizar el programa.
          </p>
        </div>
      ),
    })
    if (ok) shutdown.mutate()
  }

  const st = q.data
  // El arranque está activado, pero no es el de este VINOH!: abre otra carpeta, o no se pudo leer.
  const otherFolder = !!st?.enabled && st.other_folder
  return (
    <SectionCard
      id="arranque"
      icon={Power}
      title="Arranque automático"
      why="Para no tener que acordarte de abrirlo: cuando prendés la computadora (al iniciar sesión), VINOH! arranca solo y queda andando en segundo plano."
    >
      {closed && <ClosedScreen />}
      {q.isLoading ? (
        <Loading label="Revisando…" />
      ) : q.error || !st ? (
        <ErrorState error={q.error ?? 'No pudimos revisar el arranque automático.'} onRetry={() => q.refetch()} />
      ) : !st.supported ? (
        <p className="text-[14.5px] text-ink-soft">{st.reason}</p>
      ) : (
        <div className="space-y-4">
          <div className="space-y-3 rounded-2xl border border-line bg-paper p-4">
            <Switch
              className="text-left"
              checked={st.enabled}
              onChange={(v) => {
                if (!save.isPending) save.mutate({ enabled: v, open_browser: openBrowser })
              }}
              label={st.enabled ? 'Activado: VINOH! se abre solo al prender la compu' : 'Desactivado: VINOH! se abre con el archivo INICIAR'}
            />
            <Checkbox
              checked={openBrowser}
              disabled={save.isPending}
              onChange={(v) => {
                setOpenBrowser(v)
                // Se guarda al toque solo si el arranque ya es de este VINOH! y está al día. Si hoy abre
                // otra carpeta (o está desactualizado), cambiar esta opción no lo repunta en silencio:
                // queda elegida y se aplica con el botón «Actualizar para esta carpeta».
                if (st.enabled && !st.outdated) save.mutate({ enabled: true, open_browser: v })
              }}
              label="Y que además se abra en el navegador"
              hint={
                openBrowser
                  ? 'Al prender la compu, VINOH! aparece solo en el navegador, listo para usar.'
                  : `Arranca sin abrir nada: cuando lo necesites, entrá a ${window.location.origin} (guardalo en favoritos) o hacé doble clic en INICIAR, que lo abre al toque.`
              }
            />
          </div>

          {st.enabled && st.outdated && (
            <Warn>
              {otherFolder && st.target_dir ? (
                <>
                  Está activado, pero abre VINOH! desde <b>otra carpeta</b> ({st.target_dir}), no desde esta ({st.current_dir}). Si esta es la que usás ahora, actualizalo para que abra esta y
                  no la otra.
                </>
              ) : otherFolder ? (
                <>Está activado, pero no pudimos leer cómo quedó anotado (puede haberse dañado el archivo). Actualizalo para dejarlo bien para esta carpeta.</>
              ) : (
                <>Está activado, pero con una configuración vieja (por ejemplo, de antes de actualizar el programa o Node). Actualizalo para asegurarte de que arranque bien.</>
              )}
              <div className="mt-2">
                <Button size="sm" icon={RefreshCw} loading={save.isPending} onClick={() => save.mutate({ enabled: true, open_browser: openBrowser, take_over: true })}>
                  Actualizar para esta carpeta
                </Button>
              </div>
            </Warn>
          )}
          {st.warning && <Warn>{st.warning}</Warn>}

          <div className="space-y-2 text-[14.5px] leading-relaxed text-ink-soft [&_b]:text-ink">
            <p>
              <b>Cómo funciona:</b> {st.method} No hace falta ser administrador ni instalar nada, y se desactiva acá mismo cuando quieras.
            </p>
            <p>
              <b>Si ya está andando</b> y hacés doble clic en INICIAR, no se abre dos veces: solo te lo muestra en el navegador.
            </p>
            <p>
              <b>¿Por qué conviene?</b> Con VINOH! siempre andando, la copia de seguridad diaria se hace sola y nadie tiene que acordarse de abrirlo para cargar una venta.
            </p>
          </div>

          {st.file && <PathBox label="Dónde quedó anotado (para quien sepa de sistemas)" value={st.file} />}
          {st.enabled && st.log_file && <PathBox label="Qué pasó en el último arranque automático (por si no abre)" value={st.log_file} />}
        </div>
      )}

      {canClose.data?.available && (
        <div className="mt-5 flex flex-wrap items-center gap-3 border-t border-line pt-4 sm:flex-nowrap">
          <div className="min-w-0 flex-1">
            <p className="font-extrabold text-ink">Cerrar VINOH!</p>
            <p className="text-[14px] leading-snug text-ink-soft">Apaga el programa hasta que lo vuelvas a abrir. Tus datos quedan guardados.</p>
          </div>
          <Button icon={PowerOff} onClick={askClose} loading={shutdown.isPending}>
            Cerrar VINOH!
          </Button>
        </div>
      )}
    </SectionCard>
  )
}
