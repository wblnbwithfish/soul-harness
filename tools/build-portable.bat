@echo off
setlocal EnableExtensions
REM Build uses devDependencies (tsc/vite/turbo), so install full deps first.
REM Production-only daemon dependencies are produced by "pnpm deploy --prod".
cd /d "%~dp0.."
set "ROOT=%CD%"
set "PORTABLE=%ROOT%\portable"
set "STAGE_DEPS=%ROOT%\_scratch\portable-deps"
set "OUTPUT_ZIP=%ROOT%\soul-harness-portable-v0.0.0-half-baked.0.zip"
set "NODE_VERSION=v22.12.0"
set "NODE_NAME=node-%NODE_VERSION%-win-x64"
set "NODE_URL=https://nodejs.org/dist/%NODE_VERSION%/%NODE_NAME%.zip"
set "NODE_CACHE=%ROOT%\_scratch\%NODE_NAME%.zip"
set "NODE_DEST=%PORTABLE%\node-runtime"

echo [1/7] Installing workspace dependencies for build...
call pnpm install --frozen-lockfile
if errorlevel 1 goto :fail

echo [2/7] Building packages and Studio...
call pnpm build
if errorlevel 1 goto :fail
if not exist "%ROOT%\apps\soul-daemon\dist\main.js" (
  echo [ERROR] apps\soul-daemon\dist\main.js not found after build.
  goto :fail
)
if not exist "%ROOT%\apps\soul-studio\dist\index.html" (
  echo [ERROR] apps\soul-studio\dist\index.html not found after build.
  goto :fail
)

echo [3/7] Preparing portable staging directory...
if exist "%PORTABLE%" rmdir /s /q "%PORTABLE%"
mkdir "%PORTABLE%"
mkdir "%PORTABLE%\apps\soul-daemon" 2>nul
mkdir "%PORTABLE%\apps\soul-studio" 2>nul
mkdir "%PORTABLE%\tools" 2>nul
mkdir "%PORTABLE%\node-runtime" 2>nul
mkdir "%PORTABLE%\data" 2>nul
if not exist "%ROOT%\_scratch" mkdir "%ROOT%\_scratch"

echo [4/7] Downloading Node.js %NODE_VERSION%...
if not exist "%NODE_CACHE%" (
  powershell -NoProfile -ExecutionPolicy Bypass -Command "$ErrorActionPreference = 'Stop'; Invoke-WebRequest -Uri $env:NODE_URL -OutFile $env:NODE_CACHE -UseBasicParsing"
  if errorlevel 1 (
    if exist "%NODE_CACHE%" del /f /q "%NODE_CACHE%"
    echo [ERROR] Node.js download failed. Download manually:
    echo   %NODE_URL%
    echo and place it at: %NODE_CACHE%
    goto :fail
  )
)
powershell -NoProfile -ExecutionPolicy Bypass -Command "$ErrorActionPreference = 'Stop'; Expand-Archive -LiteralPath $env:NODE_CACHE -DestinationPath $env:NODE_DEST -Force"
if errorlevel 1 goto :fail
if not exist "%NODE_DEST%\%NODE_NAME%\node.exe" (
  echo [ERROR] node.exe not found after extracting Node.js runtime.
  goto :fail
)

echo [5/7] Deploying production dependencies for the portable daemon...
if exist "%STAGE_DEPS%" rmdir /s /q "%STAGE_DEPS%"
call pnpm --filter ./apps/soul-daemon deploy --legacy --prod --config.node-linker=hoisted "%STAGE_DEPS%"
if errorlevel 1 goto :fail
if not exist "%STAGE_DEPS%\node_modules" (
  echo [ERROR] Production dependency deploy produced no node_modules.
  goto :fail
)
robocopy "%STAGE_DEPS%\node_modules" "%PORTABLE%\node_modules" /E /NFL /NDL /NJH /NJS /NP >nul
if errorlevel 8 goto :fail

echo [6/7] Copying application files...
xcopy /E /I /Y "%ROOT%\apps\soul-daemon\dist" "%PORTABLE%\apps\soul-daemon\dist" >nul
if errorlevel 1 goto :fail
xcopy /E /I /Y "%ROOT%\apps\soul-studio\dist" "%PORTABLE%\apps\soul-studio\dist" >nul
if errorlevel 1 goto :fail
copy /Y "%ROOT%\tools\serve-studio.js" "%PORTABLE%\tools\serve-studio.js" >nul
if errorlevel 1 goto :fail
copy /Y "%ROOT%\start.bat" "%PORTABLE%\start.bat" >nul
if errorlevel 1 goto :fail
copy /Y "%ROOT%\package.json" "%PORTABLE%\package.json" >nul
if errorlevel 1 goto :fail

echo [7/7] Creating ZIP archive...
if exist "%OUTPUT_ZIP%" del /f /q "%OUTPUT_ZIP%"
powershell -NoProfile -ExecutionPolicy Bypass -Command "$ErrorActionPreference = 'Stop'; Compress-Archive -Path (Join-Path $env:PORTABLE '*') -DestinationPath $env:OUTPUT_ZIP -Force"
if errorlevel 1 goto :fail
if not exist "%OUTPUT_ZIP%" (
  echo [ERROR] ZIP archive was not created.
  goto :fail
)

echo.
echo Restoring workspace dev dependencies...
call pnpm install --frozen-lockfile >nul 2>&1
echo.
echo Portable bundle created: %OUTPUT_ZIP%
echo Unzip it anywhere and double-click start.bat.
exit /b 0

:fail
echo.
echo [FAILED] Portable bundle build aborted.
exit /b 1
