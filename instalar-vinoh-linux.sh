#!/bin/bash
# Instalar VINOH! Finanzas en Linux: ./instalar-vinoh-linux.sh
cd "$(dirname "$0")"
if ! command -v node >/dev/null 2>&1 || ! node -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit(a>22||(a===22&&b>=13)?0:1)"; then
  echo "Hace falta Node.js 22.13 o más nuevo: https://nodejs.org/es/download"
  xdg-open "https://nodejs.org/es/download" >/dev/null 2>&1 || true
  exit 1
fi
node scripts/instalar.mjs
