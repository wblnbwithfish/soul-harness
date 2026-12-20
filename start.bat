@echo off
setlocal EnableExtensions
cd /d "%~dp0"
REM Node.js v22.12.0 requires --experimental-sqlite for node:sqlite.
REM Open Studio via 127.0.0.1 because the Daemon only allows that Origin.

set "NODE_EXE="
for /d %%D in ("%~dp0node-runtime\node-v*-win-x64") do if exist "%%D\node.exe" set "NODE_EXE=%%D\node.exe"
if not defined NODE_EXE if exist "%~dp0node-runtime\node.exe" set "NODE_EXE=%~dp0node-runtime\node.exe"
if not defined NODE_EXE (
  echo [ERROR] Portable Node.js runtime not found under node-runtime\.
  echo Please rebuild the portable bundle or extract the ZIP completely.
  pause
  exit /b 1
)
if not exist "%~dp0apps\soul-daemon\dist\main.js" (
  echo [ERROR] Daemon files are missing: apps\soul-daemon\dist\main.js
  pause
  exit /b 1
)
if not exist "%~dp0apps\soul-studio\dist\index.html" (
  echo [ERROR] Studio files are missing: apps\soul-studio\dist\index.html
  pause
  exit /b 1
)
if not exist "%~dp0tools\serve-studio.js" (
  echo [ERROR] Static server missing: tools\serve-studio.js
  pause
  exit /b 1
)

netstat -ano | findstr /R /C:":18700 .*LISTENING" >nul
if not errorlevel 1 (
  echo [ERROR] Port 18700 is already in use. Close the process using it and retry.
  pause
  exit /b 1
)
netstat -ano | findstr /R /C:":18701 .*LISTENING" >nul
if not errorlevel 1 (
  echo [ERROR] Port 18701 is already in use. Close the process using it and retry.
  pause
  exit /b 1
)

if not exist "%~dp0data" mkdir "%~dp0data"
set "SOUL_DATA_DIR=%~dp0data"
set "SOUL_TASK_MAX_ATTEMPTS=3"
set "SOUL_TASK_RETRY_BACKOFF_MS=1000"

echo Starting Soul Harness (Portable)...
echo Daemon API: http://127.0.0.1:18700
echo Studio UI:  http://127.0.0.1:18701
echo.

start "Soul-Daemon" /MIN "%NODE_EXE%" --experimental-sqlite "%~dp0apps\soul-daemon\dist\main.js"
timeout /t 3 /nobreak >nul
start "Soul-Studio" /MIN "%NODE_EXE%" "%~dp0tools\serve-studio.js"
timeout /t 2 /nobreak >nul

if exist "%~dp0data\api.token" (
  set /p SOUL_API_TOKEN=<"%~dp0data\api.token"
  call echo Management token: %%SOUL_API_TOKEN%%
  echo Copy this token into the Studio connection page.
) else (
  echo Management token file: %~dp0data\api.token
)

start "" "http://127.0.0.1:18701"
echo.
echo Done. To stop Soul Harness, close the Soul-Daemon and Soul-Studio windows.
pause
