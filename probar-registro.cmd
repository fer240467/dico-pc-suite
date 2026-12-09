@echo off
title Probar Registro y restos - Dico PC Suite
rem Corre el analisis de Registro y restos SIN borrar nada y deja el resultado en prueba-registro.txt
cd /d "%~dp0"
echo Analizando el Registro (solo lectura, no se borra nada)...
powershell -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0probar-registro.ps1"
echo Listo: %~dp0prueba-registro.txt
