// Lo usa el instalador (scripts/instalar.mjs): deja activado el arranque automático para ESTA carpeta
// (que además abra el navegador). No abre la base de datos. Escribe una línea JSON con el resultado.
const { setAutostart } = await import('../lib/autostart')
try {
  // takeOver: instalar es una decisión explícita de usar esta carpeta, aunque antes arrancara otra.
  const st = setAutostart(true, true, { takeOver: true })
  console.log(JSON.stringify({ ok: true, file: st.file, warning: st.warning }))
} catch (err) {
  console.log(JSON.stringify({ ok: false, error: (err as Error).message }))
  process.exit(1)
}
export {}
