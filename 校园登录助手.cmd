@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
if exist "%~dp0runtime\node.exe" set "PATH=%~dp0runtime;%PATH%"
where node >nul 2>nul || (echo 未检测到 Node.js，请安装 Node.js 24 LTS。 & pause & exit /b 1)
node -e "process.exit(parseInt(process.versions.node)>=24?0:1)" || (echo 请升级 Node.js 至 24 LTS。 & pause & exit /b 1)
if not exist node_modules\playwright-core\package.json (
  echo 首次运行：安装本机组件依赖，请等待…
  call npm ci --ignore-scripts --no-audit --no-fund
  if errorlevel 1 (echo 安装失败，请检查网络和解压目录。 & pause & exit /b 1)
)
node cli.mjs companion
if errorlevel 1 pause
