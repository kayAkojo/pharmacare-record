@echo off
rem Starts the PharmaCare Record server. Keep this window open (it can stay minimised).
rem Patient data is kept outside OneDrive so it is not uploaded or damaged by syncing.
title PharmaCare Record server - keep this window open
if "%DATA_DIR%"=="" set "DATA_DIR=C:\PharmaCareData"
cd /d "%~dp0..\.."
node server.js
echo.
echo PharmaCare Record has stopped. Close this window, then double-click the PharmaCare Record icon to start it again.
pause
