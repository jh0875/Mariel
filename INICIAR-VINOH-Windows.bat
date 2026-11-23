@echo off
chcp 65001 >nul
title VINOH! Finanzas
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo   Para usar VINOH! Finanzas hace falta instalar Node.js ^(es gratis^).
  echo   Te abro la pagina: descarga la version "LTS", instalala y despues
  echo   volve a hacer doble clic en este archivo.
  echo.
  start "" "https://nodejs.org/es/download"
  pause
  exit /b 1
)
node scripts\iniciar.mjs
set "RC=%errorlevel%"
rem 80 = este mismo VINOH! ya estaba abierto (por ejemplo, arranco solo al prender la compu): no se cerro nada.
if "%RC%"=="80" (
  timeout /t 5 /nobreak >nul
  exit /b 0
)
rem 81 = hay OTRO VINOH! abierto o estos datos estan en uso: este no se abrio. La explicacion quedo arriba.
if "%RC%"=="81" (
  echo.
  pause
  exit /b 1
)
echo.
echo   VINOH! se cerro. Podes cerrar esta ventana.
pause
