#!/bin/bash
cd "$(dirname "$0")"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
clear
echo "== Figwright MCP (relay :3055) =="
echo "Giữ cửa sổ này mở, rồi chạy plugin Figwright trong Figma (Cmd+/ -> Figwright)."
echo ""
if [ ! -d figwright/node_modules ]; then
  echo "❌ Chưa cài. Hãy bấm đúp 'Setup Figwright.command' trước."
  read -p "Enter để đóng..."; exit 1
fi
node figwright/packages/mcp/dist/index.mjs
