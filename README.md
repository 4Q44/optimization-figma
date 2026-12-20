# Figwright Token Optimizer & Benchmark

CLI TypeScript cho toàn bộ 5 mốc của `PLAN.md`. Chạy từ thư mục gốc bằng Node 24 trở lên. Cần Codex CLI đã đăng nhập (còn credit), MCP server `figwright` đã đăng ký, plugin đang kết nối với file `test-optimize-figma` và các asset trong `benchmark/assets`.

| Lệnh | Kết quả |
|---|---|
| `node src/cli.ts report benchmark` | Tổng hợp usage từ các log JSONL cũ |
| `node src/cli.ts replay benchmark` | Phát lại trạng thái, dừng khi gặp lỗi duyệt |
| `npm test` | Chạy toàn bộ unit test cho Mốc 1–5 (runner, manifest cache/invalidation, spec compiler, idempotency, QA repair, compare) |
| `node src/cli.ts build runs/baseline` | Nhánh A: Dựng và kiểm tra bốn màn tuần tự bằng Figwright trực tiếp |
| `node src/cli.ts build runs/baseline --resume` | Tiếp tục nhánh A từ màn chưa đạt |
| `node src/cli.ts inspect` | Mốc 3: Lấy cấu trúc section `1:2`, hash asset và thumbnail vào `runs/source-cache/manifest.json` |
| `node src/cli.ts opt-build 1` | Nhánh B (Mốc 3–5): Sinh mô tả JSON gọn, validate/compile batch, dựng Figma, chụp PNG, visual QA và tự động sửa lỗi nếu QA fail |
| `node src/cli.ts opt-build 1 --resume` | Tiếp tục nhánh B từ màn chưa đạt mà không tạo trùng frame |
| `node src/cli.ts compare runs/baseline runs/optimized-1` | So sánh A vs B (tổng token, input mới, cached, output, MCP calls, % giảm, kiểm tra ngưỡng >= 30%) |
| `node scripts/sheet.mjs runs/baseline` | Xuất `baseline.xlsx` |
| `node scripts/compare-sheet.mjs runs/baseline runs/optimized-1` | Xuất `compare.xlsx` đối chứng A vs B |

Mỗi lượt model dùng `gpt-6.2-astra`, reasoning effort `medium`. Ở nhánh B, CLI tự kết nối Figwright MCP và tắt `mcp_servers.figwright` trong phiên model sinh JSON/QA để tránh gửi lại schema MCP không cần thiết. Tổng usage gồm `input + output`; `cached_input` là một phần của `input`.
