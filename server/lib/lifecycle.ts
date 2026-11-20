// Apagar el programa desde la pantalla (Configuración → «Cerrar VINOH!»).
// Hace falta porque con el arranque automático VINOH! corre sin ventana: sin esto, la única forma de
// cerrarlo sería el Administrador de tareas. Quien arranca el servidor (server/index.ts) registra
// cómo se apaga; en las pruebas no hay nadie registrado y la ruta responde que no se puede.

let handler: (() => void) | null = null

/** Lo llama server/index.ts al arrancar: cómo se apaga este servidor. */
export function onShutdownRequest(fn: (() => void) | null) {
  handler = fn
}

export function canShutdown(): boolean {
  return handler !== null
}

/** Apaga el servidor (la respuesta a la pantalla ya tiene que haber salido). */
export function requestShutdown(): boolean {
  if (!handler) return false
  handler()
  return true
}
