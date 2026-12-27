@echo off
rem Windows : double-cliquez sur ce fichier pour ouvrir Candidature. Laissez la fenetre ouverte pendant l'utilisation.
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js n'est pas installe : installez-le depuis https://nodejs.org puis double-cliquez a nouveau.
  start "" https://nodejs.org/fr/download
  pause
  exit /b 1
)
node src\launcher\start.js
if errorlevel 1 pause
