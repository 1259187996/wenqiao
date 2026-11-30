@echo off
setlocal DisableDelayedExpansion
if defined MUYU_DATA_DIR (
  set "RUNTIME_DIR=%MUYU_DATA_DIR%"
) else (
  set "RUNTIME_DIR=%APPDATA%\muyu-dispatch"
)
if exist "%RUNTIME_DIR%\wenqiao-runtime.cmd" goto runtime
where node >nul 2>nul
if errorlevel 1 goto missing
node "%~dp0wenqiao.mjs" %*
exit /b %errorlevel%
:runtime
call "%RUNTIME_DIR%\wenqiao-runtime.cmd" "%~dp0wenqiao.mjs" %*
exit /b %errorlevel%
:missing
echo {"ok":false,"error":{"code":"RUNTIME_UNAVAILABLE","message":"Start or update the Wenqiao desktop client first."}} 1>&2
exit /b 1
