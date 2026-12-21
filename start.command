#!/bin/bash
cd "$(dirname "$0")" || exit 1
command -v node >/dev/null || { echo "还没装 Node.js。到 https://nodejs.org 下载安装，再双击一次。"; read -r; exit 1; }
exec node server/start.mjs --open
