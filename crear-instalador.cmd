@echo off
title Crear instalador - Dico PC Suite
rem Arma Dico PC Suite (Setup y Portable) y los copia al Escritorio. La ventana queda abierta al final.
cd /d "C:\Code\limpiador-dico" || (echo No se encontro C:\Code\limpiador-dico & pause & exit /b 1)
where npm >nul 2>&1 || (echo Falta Node.js. Instalalo desde https://nodejs.org & pause & exit /b 1)
for /f "usebackq delims=" %%v in (`powershell -NoProfile -Command "(Get-Content package.json -Raw | ConvertFrom-Json).version"`) do set VER=%%v
echo Armando Dico PC Suite %VER% ... (tarda unos minutos)
echo.
if not exist node_modules call npm install
call npm run dist
if errorlevel 1 (echo. & echo FALLO al armar el instalador: no se copio nada al Escritorio. & echo. & pause & exit /b 1)
for /f "usebackq delims=" %%d in (`powershell -NoProfile -Command "[Environment]::GetFolderPath('Desktop')"`) do set ESCRITORIO=%%d
copy /y "release\DicoPCSuite-Setup-%VER%.exe" "%ESCRITORIO%\" >nul && echo Copiado: DicoPCSuite-Setup-%VER%.exe
copy /y "release\DicoPCSuite-Portable-%VER%.exe" "%ESCRITORIO%\" >nul && echo Copiado: DicoPCSuite-Portable-%VER%.exe
echo.
echo Listo: version %VER% en el Escritorio.
echo.
pause
