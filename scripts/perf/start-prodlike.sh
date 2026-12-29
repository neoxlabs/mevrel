#!/usr/bin/env bash
# 用当前代码的正式构建 (vite build 出的渲染层 + tsup 的主进程) 起一个隔离客户端, 给测帧脚本量 (2026-12-01)。
# dev 版 React 是开发模式, 开销是正式包的好几倍, 掉帧要在这里判。
# 先: NODE_ENV=production npx vite build --config vite.config.ui.ts && npm run ui:sync-renderer
# 数据: ~/.neox-perf (从 .neox-verify 复制的副本); CDP 41812; 主进程调试 9340
set -u
cd "$(dirname "$0")/../.."
U="$HOME/Library/Application Support/Neox-Prodlike"
mkdir -p "$U"
[ -f "$U/machine-id" ] || cp "$HOME/Library/Application Support/Neox-Verify/machine-id" "$U/"
pkill -f "Neox-Prodlike" 2>/dev/null; sleep 1
# 未打包的 electron 一律 isDev (main.ts: isDev = !app.isPackaged), 只认 VITE_DEV_SERVER_URL ——
# 让它连 vite preview 托管的正式构建 (5190), 不连 dev server (5180)
if ! curl -s --noproxy '*' -o /dev/null http://127.0.0.1:5190/; then
  nohup npx vite preview --config vite.config.ui.ts --port 5190 --strictPort > /tmp/vite-preview.log 2>&1 &
  sleep 6
fi
VITE_DEV_SERVER_URL=http://127.0.0.1:5190 NODE_ENV=production NEOX_HOME_DIRNAME=.neox-perf NEOX_SERVER_PORT=4700 NEOX_EDITION=orch NEOX_CDP_PORT=41812 NEOX_ENABLE_CDP=1 \
  NEOX_SKIP_ANTI_DEBUG=1 NEOX_OS_NOTIFICATIONS=off NEOX_LANGUAGE=zh-CN \
  nohup ./node_modules/.bin/electron --inspect=9340 ./apps/cli/dist/ui-electron/electron/main.js "--user-data-dir=$U" > /tmp/prodlike.log 2>&1 &
for i in $(seq 1 40); do curl -s -m 1 --noproxy '*' http://127.0.0.1:41812/json/version >/dev/null && { echo "up (CDP 41812)"; exit 0; }; sleep 2; done
echo "没起来, 看 /tmp/prodlike.log"; exit 1
