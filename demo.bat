@echo off
rem Demo mode for presentations: separate made-up database, never touches real records.
cd /d "%~dp0"
start "" http://localhost:3001
node demo.js
pause
