@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
where node >nul 2>nul || (echo 请先安装 Node.js 24.23 或更新的受支持版本。 & pause & exit /b 1)
if not exist node_modules\playwright-core\package.json (
  call npm ci --ignore-scripts --no-audit --no-fund
  if errorlevel 1 (pause & exit /b 1)
)
if not defined SJTU_BROWSER if not exist "%ProgramFiles%\Google\Chrome\Application\chrome.exe" if not exist "%LOCALAPPDATA%\Google\Chrome\Application\chrome.exe" if exist "%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe" set "SJTU_BROWSER=msedge"
node cli.mjs companion
if errorlevel 1 pause
