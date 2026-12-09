@echo off
rem Abre Limpiador Dico como administrador (instala dependencias la primera vez).
net session >nul 2>&1
if %errorlevel% neq 0 (
  powershell -NoProfile -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
  exit /b
)
cd /d "%~dp0"
where npm >nul 2>&1 || (echo Falta Node.js. Instalalo desde https://nodejs.org y vuelve a abrir este archivo. & pause & exit /b 1)
if not exist node_modules (
  echo Instalando dependencias, solo la primera vez...
  call npm install || (pause & exit /b 1)
)
call npm start
