@echo off
chcp 65001 >nul
title Instalar VINOH! Finanzas
cd /d "%~dp0"
if not exist "scripts\instalar.mjs" (
  echo.
  echo   Primero hay que descomprimir la carpeta que bajaste.
  echo   Cerra esta ventana, hace clic derecho en el archivo .zip y elegi "Extraer todo...".
  echo   Despues abri INSTALAR-VINOH-Windows.bat desde la carpeta nueva.
  echo.
  pause
  exit /b 1
)
rem Donde lo deja el instalador oficial de Node.js (por si se acaba de instalar y esta ventana no lo sabe).
set "PATH=%ProgramFiles%\nodejs;%PATH%"
call :nodeok
if not errorlevel 1 goto instalar
echo.
echo   Primero instalo Node.js, lo que VINOH! necesita para funcionar (es gratis).
echo   Si Windows pregunta si permitis que haga cambios en el equipo, toca "Si".
echo.
powershell -NoProfile -ExecutionPolicy Bypass -File "scripts\instalar-node-windows.ps1"
call :nodeok
if not errorlevel 1 goto instalar
echo.
echo   No pude instalar Node.js solo. Te abro la pagina: descarga la version "LTS",
echo   instalala con Siguiente, Siguiente, Finalizar y despues volve a abrir este archivo.
echo.
start "" "https://nodejs.org/es/download"
pause
exit /b 1

:instalar
node scripts\instalar.mjs
set "RC=%errorlevel%"
echo.
pause
exit /b %RC%

:nodeok
where node >nul 2>nul || exit /b 1
node -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit(a>22||(a===22&&b>=13)?0:1)" >nul 2>nul
exit /b %errorlevel%
