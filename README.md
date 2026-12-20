# Figwright baseline

CLI TypeScript cho mốc 1–2 của PLAN.md. Chạy từ thư mục gốc bằng Node 24 trở lên. Cần Codex CLI đã đăng nhập, MCP server figwright đã đăng ký, plugin đang kết nối với file test-optimize-figma và các asset trong benchmark/assets.

| Lệnh | Kết quả |
|---|---|
| node src/cli.ts report benchmark | Tổng hợp usage từ các log JSONL cũ |
| node src/cli.ts replay benchmark | Phát lại trạng thái, dừng khi gặp lỗi duyệt |
| node --test test/runner.test.ts | Kiểm tra việc khóa màn phụ thuộc và ngăn tự động thử lại |
| node src/cli.ts build runs/baseline | Dựng và kiểm tra bốn màn tuần tự, lưu ID, thời gian, kết quả, log và PNG |
| node src/cli.ts build runs/baseline --resume | Sau khi xử lý trạng thái dừng, tiếp tục từ màn chưa đạt, tìm lại frame trước khi ghi |
| node scripts/sheet.mjs runs/baseline | Xuất và mở lại baseline.xlsx. Cần runtime @oai/artifact-tool của Codex hoặc đặt ARTIFACT_MODULES trỏ tới thư mục node_modules có gói này |

Mỗi màn dùng một phiên gpt-6.2-astra, medium. Khi một lượt chưa đạt, cả pipeline dừng. XLSX cộng cả lần thử lại vào màn tương ứng. Tổng usage gồm input và output, cached input là một phần của input. Report liệt kê phiên thiếu usage để đối soát. Nếu tiến trình bị tắt đột ngột, kiểm tra không còn runner hoạt động trước khi xóa file .lock còn sót và tiếp tục.
