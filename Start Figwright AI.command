#!/bin/bash
cd "$(dirname "$0")"
clear
echo "=============================================="
echo "   Figwright AI — Bộ xử lý tối ưu token"
echo "=============================================="
echo ""
echo "Đang khởi động dịch vụ nền..."
echo "Bạn chỉ cần giữ cửa sổ này mở, quay lại Figma"
echo "và chọn plugin Figwright -> tab AI."
echo "(Nhấn Ctrl+C hoặc đóng cửa sổ này để tắt)"
echo ""
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
node src/cli.ts serve 3056
