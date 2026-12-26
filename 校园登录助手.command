#!/bin/sh
set -eu
cd "$(dirname "$0")"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
error() { printf '\n%s\n按回车关闭。' "$1"; read -r _ || true; exit 1; }
if [ -x ./runtime/bin/node ]; then export PATH="$PWD/runtime/bin:$PATH"; fi
command -v node >/dev/null || error '未检测到 Node.js，请安装 Node.js 24 LTS。'
node -e 'process.exit(+!(parseInt(process.versions.node)>=24))' || error '请升级 Node.js 至 24 LTS。'
if [ ! -f node_modules/playwright-core/package.json ]; then
  echo '首次运行：安装本机组件依赖，请等待…'
  npm ci --ignore-scripts --no-audit --no-fund || error '依赖安装失败。请检查网络、npm 和解压目录是否完整。'
fi
node cli.mjs companion || error '启动失败，请查看上方提示。'
