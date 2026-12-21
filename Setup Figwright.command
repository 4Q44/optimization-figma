#!/bin/bash
cd "$(dirname "$0")"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
clear
echo "== Cài đặt Figwright =="
NODE_MAJOR=$(node -v 2>/dev/null | sed 's/v\([0-9]*\).*/\1/')
if [ -z "$NODE_MAJOR" ] || [ "$NODE_MAJOR" -lt 24 ]; then
  echo "❌ Cần Node.js >= 24 (hiện tại: $(node -v 2>/dev/null || echo chưa cài)). Cài bằng: brew install node  hoặc https://nodejs.org"
  read -p "Nhấn Enter để đóng..."; exit 1
fi
export COREPACK_ENABLE_STRICT=0 COREPACK_ENABLE_AUTO_PIN=0
PNPM="npx -y pnpm@12.30.1"
$PNPM --dir figwright install && $PNPM --dir figwright build || { echo "❌ Lỗi build"; read -p "Enter..."; exit 1; }
npm test
MANIFEST="$(pwd)/figwright/plugin-local/manifest.json"
echo -n "$MANIFEST" | pbcopy
echo ""
echo "✅ Xong. Đường dẫn manifest đã được copy vào clipboard:"
echo "   $MANIFEST"
echo ""
echo "Tiếp theo trong Figma Desktop:"
echo "  Plugins > Development > Import plugin from manifest... > dán đường dẫn (Cmd+Shift+G) > Open"
echo "Rồi giữ cửa sổ này mở để chạy server:"
echo ""
node src/cli.ts serve 3056
