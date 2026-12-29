@echo off
setlocal EnableExtensions DisableDelayedExpansion
cd /d "%~dp0"

REM Prefer the bundled runtime. A built checkout can use Node 24 on PATH.
set "NODE_EXE="
for /d %%D in ("%~dp0node-runtime\node-v24.*-win-x64") do if exist "%%D\node.exe" set "NODE_EXE=%%D\node.exe"
if not defined NODE_EXE if exist "%~dp0node-runtime\node.exe" set "NODE_EXE=%~dp0node-runtime\node.exe"
if not defined NODE_EXE set "NODE_EXE=node"
"%NODE_EXE%" -e "const [major,minor]=process.versions.node.split('.').map(Number); process.exit(major===24 && minor>=15 ? 0 : 1)" >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Use Node.js 24.15+ ^(24.x^) or extract the complete portable bundle.
  goto :fail
)
if not exist "%~dp0apps\soul-daemon\dist\studio\start.js" goto :missing
if not exist "%~dp0apps\soul-studio\dist\index.html" goto :missing
if not exist "%~dp0tools\serve-studio.js" goto :missing

echo Starting Soul Harness...
"%NODE_EXE%" "%~dp0tools\serve-studio.js" --launch
if errorlevel 1 goto :fail
exit /b 0

:missing
echo [ERROR] Missing files. Run pnpm install --frozen-lockfile and pnpm build in a checkout, or extract the complete ZIP.
:fail
pause
exit /b 1
