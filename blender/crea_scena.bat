@echo off
rem Render Maker: crea scena.blend da questo pacchetto e la apre in Blender.
setlocal
cd /d "%~dp0"
set "B="
rem Blender installato nella cartella standard (si prende la versione piu' recente trovata)
for /d %%D in ("%ProgramFiles%\Blender Foundation\Blender*") do if exist "%%D\blender.exe" set "B=%%D\blender.exe"
rem Blender da Steam
if not defined B if exist "%ProgramFiles(x86)%\Steam\steamapps\common\Blender\blender.exe" set "B=%ProgramFiles(x86)%\Steam\steamapps\common\Blender\blender.exe"
rem Blender nel PATH
if not defined B for /f "delims=" %%P in ('where blender 2^>nul') do if not defined B set "B=%%P"
if not defined B (
  echo Non trovo Blender. Aprilo a mano e usa Scripting ^> Apri setup_blender.py ^> Esegui.
  pause
  exit /b 1
)
echo Preparo la scena con "%B%" ...
"%B%" -b --factory-startup -P "%~dp0setup_blender.py"
if errorlevel 1 (
  echo Qualcosa non e' andato: leggi i messaggi qui sopra.
  pause
  exit /b 1
)
start "" "%B%" "%~dp0scena.blend"
