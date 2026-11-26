#!/bin/bash
# Doble clic para instalar VINOH! Finanzas en Mac (la primera vez: clic derecho → Abrir → Abrir).
cd "$(dirname "$0")"
node_ok() {
  command -v node >/dev/null 2>&1 && node -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit(a>22||(a===22&&b>=13)?0:1)"
}
export PATH="/usr/local/bin:/opt/homebrew/bin:$PATH"
if ! node_ok; then
  echo ""
  echo "  Primero instalo Node.js, lo que VINOH! necesita para funcionar (es gratis)."
  echo "  Te va a pedir la contraseña de la compu (la que usás para entrar)."
  echo ""
  # La versión LTS más nueva: en nodejs.org/dist/index.json cada versión va en una línea, la más nueva primero.
  VER=$(curl -fsSL https://nodejs.org/dist/index.json | grep -m1 '"lts":"' | sed 's/.*"version":"\([^"]*\)".*/\1/')
  if [ -n "$VER" ] && curl -fL -o "/tmp/node-$VER.pkg" "https://nodejs.org/dist/$VER/node-$VER.pkg"; then
    sudo installer -pkg "/tmp/node-$VER.pkg" -target / && rm -f "/tmp/node-$VER.pkg"
  fi
fi
if ! node_ok; then
  echo ""
  echo "  No pude instalar Node.js solo. Te abro la página: descargá la versión LTS,"
  echo "  instalala y después volvé a abrir este archivo."
  echo ""
  open "https://nodejs.org/es/download"
  read -r -p "  Presioná Enter para cerrar…"
  exit 1
fi
node scripts/instalar.mjs
read -r -p "  Presioná Enter para cerrar…"
