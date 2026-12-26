#!/bin/sh
set -eu
cd "$(dirname "$0")"
if ! command -v node >/dev/null || ! command -v npm >/dev/null; then
  echo '请先安装 Node.js 24.23 或更新的受支持版本。'
  exit 1
fi
if [ ! -f node_modules/playwright-core/package.json ]; then
  npm ci --ignore-scripts --no-audit --no-fund
fi
if [ ! -d '/Applications/Google Chrome.app' ] && [ -d '/Applications/Microsoft Edge.app' ]; then export SJTU_BROWSER=msedge; fi
exec node cli.mjs companion
