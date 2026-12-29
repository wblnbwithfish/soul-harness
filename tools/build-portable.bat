@echo off
setlocal EnableExtensions DisableDelayedExpansion
REM Windows PowerShell must discover its own modules, not a parent pwsh's.
set "PSModulePath="
cd /d "%~dp0.."
set "ROOT=%CD%"
set "NODE_VERSION=v24.21.0"
set "NODE_NAME=node-%NODE_VERSION%-win-x64"
set "NODE_URL=https://nodejs.org/dist/%NODE_VERSION%/%NODE_NAME%.zip"
set "NODE_CACHE=%ROOT%\_scratch\%NODE_NAME%.zip"
set "NODE_SHA=158f7685b44de51f6c0df1d153526cbcd3e1bc739a8dfc607721cef75de9e541"
set /p LOCKED_NODE=<.nvmrc
if not "v%LOCKED_NODE%"=="%NODE_VERSION%" (
  echo [ERROR] Update the portable Node version and archive digest together.
  goto :fail
)

REM Never rebuild in a runnable directory that could contain a user's data.
set "BUILD_ID=%RANDOM%-%RANDOM%-%RANDOM%"
set "WORK=%ROOT%\_scratch\bundle-%BUILD_ID%"
set "PORTABLE=%WORK%\portable"
set "STAGE_DEPS=%WORK%\deps"
set "OUTPUT_ZIP=%ROOT%\soul-harness-portable-%BUILD_ID%.zip"
if exist "%WORK%" goto :fail
if exist "%OUTPUT_ZIP%" goto :fail
mkdir "%WORK%" || goto :fail
mkdir "%PORTABLE%\apps\soul-daemon" || goto :fail
mkdir "%PORTABLE%\apps\soul-studio" || goto :fail
mkdir "%PORTABLE%\tools" || goto :fail
mkdir "%PORTABLE%\node-runtime" || goto :fail

echo [1/5] Installing workspace dependencies and building...
call pnpm install --frozen-lockfile
if errorlevel 1 goto :fail
REM A staging copy may live under a Git-ignored parent. Do not reuse stale outputs.
call pnpm exec turbo run build --force
if errorlevel 1 goto :fail
if not exist "%ROOT%\apps\soul-daemon\dist\studio\start.js" goto :fail
if not exist "%ROOT%\apps\soul-studio\dist\index.html" goto :fail

echo [2/5] Checking Node.js %NODE_VERSION%...
if not exist "%NODE_CACHE%" (
  powershell -NoProfile -NonInteractive -Command "$ErrorActionPreference='Stop'; Invoke-WebRequest -Uri $env:NODE_URL -OutFile $env:NODE_CACHE -UseBasicParsing"
  if errorlevel 1 goto :fail
)
powershell -NoProfile -NonInteractive -Command "$ErrorActionPreference='Stop'; if ((Get-FileHash -LiteralPath $env:NODE_CACHE -Algorithm SHA256).Hash -ne $env:NODE_SHA) { throw 'Node archive digest mismatch' }; Add-Type -AssemblyName System.IO.Compression.FileSystem; [IO.Compression.ZipFile]::ExtractToDirectory($env:NODE_CACHE, $env:WORK)"
if errorlevel 1 goto :fail
copy /Y "%WORK%\%NODE_NAME%\node.exe" "%PORTABLE%\node-runtime\node.exe" >nul || goto :fail
copy /Y "%WORK%\%NODE_NAME%\LICENSE" "%PORTABLE%\node-runtime\LICENSE" >nul || goto :fail

echo [3/5] Deploying locked production dependencies...
REM The legacy deploy resolver can float transitive versions beyond our lock.
call pnpm --filter ./apps/soul-daemon deploy --prod --config.node-linker=hoisted --config.inject-workspace-packages=true --config.frozen-lockfile=true --config.offline=true "%STAGE_DEPS%"
if errorlevel 1 goto :fail
if not exist "%STAGE_DEPS%\node_modules\fastify\package.json" goto :fail
if not exist "%STAGE_DEPS%\node_modules\@soul-harness\runtime\dist\index.js" goto :fail
robocopy "%STAGE_DEPS%\node_modules" "%PORTABLE%\node_modules" /E /R:1 /W:1 /NFL /NDL /NJH /NJS /NP /XD .bin .pnpm /XF .modules.yaml .pnpm-workspace-state-v1.json >nul
if errorlevel 8 goto :fail

echo [4/5] Copying application files...
xcopy /E /I /Y "%ROOT%\apps\soul-daemon\dist" "%PORTABLE%\apps\soul-daemon\dist" >nul
if errorlevel 1 goto :fail
xcopy /E /I /Y "%ROOT%\apps\soul-studio\dist" "%PORTABLE%\apps\soul-studio\dist" >nul
if errorlevel 1 goto :fail
copy /Y "%ROOT%\tools\serve-studio.js" "%PORTABLE%\tools\serve-studio.js" >nul || goto :fail
copy /Y "%ROOT%\start.bat" "%PORTABLE%\start.bat" >nul || goto :fail
copy /Y "%ROOT%\package.json" "%PORTABLE%\package.json" >nul || goto :fail
copy /Y "%ROOT%\LICENSE" "%PORTABLE%\LICENSE" >nul || goto :fail

echo [5/5] Creating ZIP archive...
powershell -NoProfile -NonInteractive -Command "$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.IO.Compression.FileSystem; [IO.Compression.ZipFile]::CreateFromDirectory($env:PORTABLE, $env:OUTPUT_ZIP)"
if errorlevel 1 goto :fail
echo Portable bundle created: "%OUTPUT_ZIP%"
echo Extract it into a private folder and double-click start.bat.
exit /b 0

:fail
echo [FAILED] Portable bundle build aborted.
exit /b 1
