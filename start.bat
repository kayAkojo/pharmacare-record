@echo off
rem Patient data is kept outside OneDrive so it is not uploaded or damaged by syncing.
set "DATA_DIR=C:\PharmaCareData"
cd /d "%~dp0"
start "" http://localhost:3000
node server.js
pause
