@echo off
REM Launch the desktop client safely.
REM ELECTRON_RUN_AS_NODE makes electron.exe behave like plain Node, which breaks
REM require('electron'). Clear it before starting.
set ELECTRON_RUN_AS_NODE=
setlocal
cd /d "%~dp0"
call npm run build
if errorlevel 1 goto :err
call npx electron dist\main\index.js
goto :eof
:err
echo Build failed. See output above.
pause
