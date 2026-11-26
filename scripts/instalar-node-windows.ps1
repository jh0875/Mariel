# Instala (o actualiza) Node.js LTS en Windows para VINOH!. Lo llama INSTALAR-VINOH-Windows.bat.
# 1) Con winget (viene con Windows 10/11 actualizados). 2) Si no hay winget o no alcanzo, baja el
# instalador oficial (.msi) de nodejs.org y lo corre. Solo caracteres ASCII: Windows PowerShell lee
# los .ps1 sin BOM con la codificacion vieja.
$ErrorActionPreference = 'Continue'
$ProgressPreference = 'SilentlyContinue'
$nodeExe = Join-Path $env:ProgramFiles 'nodejs\node.exe'

function Test-NodeOk {
  if (-not (Test-Path $nodeExe)) { return $false }
  & $nodeExe -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit(a>22||(a===22&&b>=13)?0:1)" 2>$null
  return ($LASTEXITCODE -eq 0)
}

if (Get-Command winget -ErrorAction SilentlyContinue) {
  Write-Host '  Instalando Node.js con winget...'
  winget install --id OpenJS.NodeJS.LTS -e --source winget --silent --accept-package-agreements --accept-source-agreements
  if (Test-NodeOk) { exit 0 }
  winget upgrade --id OpenJS.NodeJS.LTS -e --source winget --silent --accept-package-agreements --accept-source-agreements
  if (Test-NodeOk) { exit 0 }
}

try {
  Write-Host '  Bajando Node.js de nodejs.org...'
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
  $arch = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'arm64' } else { 'x64' }
  $index = Invoke-RestMethod -Uri 'https://nodejs.org/dist/index.json' -UseBasicParsing
  $lts = $index | Where-Object { $_.lts -and ($_.files -contains "win-$arch-msi") } | Select-Object -First 1
  if (-not $lts) { throw 'no encontre la version LTS' }
  $msi = "node-$($lts.version)-$arch.msi"
  $out = Join-Path $env:TEMP $msi
  Invoke-WebRequest -Uri "https://nodejs.org/dist/$($lts.version)/$msi" -OutFile $out -UseBasicParsing
  Write-Host "  Instalando Node.js $($lts.version)..."
  Start-Process -FilePath 'msiexec.exe' -ArgumentList @('/i', "`"$out`"", '/passive', '/norestart') -Wait -Verb RunAs
  Remove-Item $out -ErrorAction SilentlyContinue
  if (Test-NodeOk) { exit 0 }
} catch {
  Write-Host "  No se pudo instalar Node.js: $($_.Exception.Message)"
}
exit 1
