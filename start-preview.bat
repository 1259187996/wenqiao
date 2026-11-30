@echo off
REM Browser preview: local API + UI dev server. No Electron window needed.
REM Useful for checking the interface; account QR login still needs the desktop client.
setlocal
cd /d "%~dp0"
set MUYU_API_PORT=17900
start "muyu-api" cmd /c "set MUYU_PORT=17900&& node dist\main\server\standalone.js"
timeout /t 3 /nobreak >nul
set MUYU_API_PORT=17900
call npx vite --host 127.0.0.1 --port 5180
