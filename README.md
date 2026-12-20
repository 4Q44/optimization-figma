# Figwright Token Optimizer & AI Plugin

Lớp tối ưu token cho **Figwright MCP + Figma**, tích hợp sẵn **tab `AI`** trong plugin Figma và dùng được với **mọi AI Agent** (Antigravity, Claude Code, Codex, Gemini CLI, Cursor, Windsurf hoặc CLI/model tùy chỉnh).

---

## Vấn đề (Issue) cần giải quyết

Khi để AI thao tác trực tiếp trên Figma qua MCP theo cách mặc định, có **4 vấn đề lớn** đã được đo đạc thực tế trên 4 màn `348 × 766` (xem [PLAN.md](./PLAN.md)):

1. **Ngốn token cực lớn (~881k – 900k token cho 4 màn):** Mỗi lượt hỏi-đáp đều phải gửi lại toàn bộ mô tả của hàng chục công cụ Figma MCP, ảnh mẫu và ngữ cảnh dài qua nhiều vòng.
2. **Đốt token vô ích khi bị chặn quyền ghi:** Trong bản đo ban đầu (`benchmark/`), **74,4% tổng token (`669.670 / 899.570`)** bị đốt vào 4 lượt thử bị từ chối quyền mà không dựng được màn nào (`0/4`).
3. **Chậm, dễ timeout & dễ tạo trùng frame:** Gửi quá nhiều thao tác trong 1 lệnh `batch` khiến Figma plugin sandbox bị timeout; chạy lại sau lỗi dễ tạo trùng frame; vẽ lại toàn bộ nền `Home` cho các màn phụ gây lãng phí.
4. **Khó dùng với người không biết công nghệ:** Phải mở Terminal, nhớ lệnh CLI và bật thủ công nhiều tiến trình.

---

## Tác dụng & Hiệu quả đạt được

Repo này thêm một **lớp điều phối gọn (CLI + Companion tự khởi động)** đứng giữa AI và Figma:
- **Đọc nguồn 1 lần & cache manifest:** Tự lưu kích thước, hash asset và thumbnail; chỉ cập nhật đúng màn nào có ảnh nguồn thay đổi.
- **Tách schema MCP khỏi phiên AI:** AI chỉ nhận ảnh/mô tả ngắn và xuất 1 bản thiết kế JSON gọn thay vì gọi lẻ từng công cụ Figma.
- **Kiểm tra trước + chia nhóm batch an toàn:** Validate tọa độ, màu, font, SVG trên máy trước khi ghi; tự chia 3 lệnh/batch để không timeout; tự nhân bản `Home` cho các màn overlay; kiểm tra node trước khi ghi để không bao giờ tạo trùng frame.
- **Tự kiểm tra & sửa lỗi hiển thị (Visual QA):** Chụp ảnh thật sau khi dựng để AI duyệt; chỉ gửi riêng phần lỗi để sửa và thay thế đúng frame đó.
- **Cài 1 lần — tự bật cùng nhau:** Khi MCP Figwright chạy (`:3055`), bộ xử lý AI (`:3056`) **tự động khởi động kèm theo** — chỉ cần nạp `manifest.json` vào Figma là dùng được ngay cả tab `AI` lẫn Agent.

### Số liệu đối chứng thực tế (4 màn `348 × 766`, cùng model `gpt-6.2-astra · medium`)

| Chỉ số | Trước tối ưu (`benchmark/`) | A — Baseline trực tiếp (`runs/baseline`) | B — Optimized (`runs/optimized-1`) | Hiệu quả B so với A |
|---|---:|---:|---:|---:|
| Màn hoàn thành | 0/4 *(chặn quyền)* | 4/4 | **4/4** | Ngang chất lượng |
| **Tổng token phần dựng** | 669.670 *(fail)* | 881.400 | **159.423** | **-81,9%** |
| Input mới *(không cache)* | 53.104 | 108.638 | **59.350** | **-45,4%** |
| Output | 4.352 | 4.918 | **2.281** | **-53,6%** |
| Thời gian dựng 4 màn | — | 196,3 s | **78,0 s** | **-60,3%** |
| Đọc nguồn ban đầu | 137.198 | 137.198 | **0** *(CLI tự đọc)* | **-100%** |

---

## Cách 1: Cho AI tự cài đặt (khuyên dùng)

Mở repo này trong **bất kỳ AI Agent nào** (Antigravity, Claude Code, Codex, Cursor, Windsurf…), sau đó copy-paste nguyên đoạn dưới đây:

```text
Hãy giúp tôi cài đặt và kiểm tra dự án Figwright Token Optimizer trong thư mục hiện tại:
1. Kiểm tra phiên bản Node.js (>= 24) và pnpm. Nếu thiếu hãy báo rõ để tôi cài.
2. Cài dependencies và build toàn bộ Figwright (MCP server + Figma plugin):
   pnpm --dir figwright install && pnpm --dir figwright build
3. Chạy `npm test` ở thư mục gốc và xác nhận tất cả unit test đều pass.
4. Đăng ký MCP server `figwright` trỏ tới `figwright/packages/mcp/dist/index.mjs` nếu Agent chưa đăng ký (khi MCP này chạy, bộ xử lý AI tối ưu cổng 3056 sẽ tự bật cùng).
5. Kiểm tra máy tôi đang có Agent CLI nào (`claude`, `gemini`, `codex`…) để gợi ý cấu hình `AGENT_PROVIDER` / `AGENT_MODEL` nếu cần đổi model cho tab AI.
6. Hướng dẫn ngắn gọn cho tôi bước nạp plugin vào Figma Desktop từ file `figwright/packages/plugin/manifest.json` để dùng ngay.
```

---

## Cách 2: Cài đặt thủ công từng bước

### Yêu cầu trước khi cài
- **Node.js ≥ 24** (`node -v`)
- **pnpm** (`npm i -g pnpm`)
- **Figma Desktop** (bản cài đặt trên máy)
- **Một AI Agent bất kỳ** (Antigravity / Cursor / Claude Code / Codex / Gemini CLI / hoặc script tự gọi API)

### Bước 1: Cài dependencies và build Figwright
```bash
pnpm --dir figwright install
pnpm --dir figwright build
npm test
```

### Bước 2: Nạp Plugin Figwright vào Figma Desktop (chỉ làm 1 lần)
1. Mở **Figma Desktop** và mở file thiết kế bất kỳ.
2. Chọn **Plugins → Development → Import plugin from manifest…**
3. Chọn file: `figwright/packages/plugin/manifest.json`
4. Mở plugin tại **Plugins → Development → Figwright**.

> **Tự bật cùng nhau:** Khi bạn đã đăng ký MCP server `figwright` (`figwright/packages/mcp/dist/index.mjs`) trong Agent của mình, mỗi lần Agent chạy thì cả relay Figma (`:3055`) lẫn bộ xử lý AI (`:3056`) đều **tự bật sẵn cùng lúc**. Chỉ cần mở plugin trong Figma là tab `AI` hiện đèn xanh dùng ngay.
> *(Nếu bạn muốn dùng tab `AI` trong Figma mà không mở bất kỳ Agent MCP nào, chỉ cần bấm đúp file `Start Figwright AI.command` trên Mac).*

### Bước 3: Sử dụng

#### A. Dùng với bất kỳ AI Agent nào (không cần cài CLI phụ)
Agent dùng chính model hiện tại của nó để viết 1 file `spec.json` gọn (`bg` + `layers`), rồi chạy 1 lệnh duy nhất để dựng lên Figma và tự chụp ảnh PNG kiểm tra:

```bash
node src/cli.ts apply screen.json --title "Login" --width 390 --height 844 --x 500 --y 0
```

#### B. Dùng trực tiếp tab `AI` trong Figma (cho người không biết code)
1. Mở plugin **Figwright** → **tab `AI`** (đèn xanh *"Bộ xử lý AI sẵn sàng"*).
2. Bấm chọn 1 hoặc nhiều ảnh/khung trên canvas → chọn gợi ý nhanh hoặc nhập yêu cầu → bấm **"Tạo màn hình"**.
3. Sau khi dựng xong, bấm **"Sửa nhanh màn này…"** để chỉnh sửa trực tiếp ngay trong plugin.

#### C. Đổi Agent / Model cho chế độ tự động & tab `AI`
```bash
# Dùng Claude Code CLI
AGENT_PROVIDER=claude AGENT_MODEL=claude-sonnet-4-5 node src/cli.ts serve 3056

# Dùng Gemini CLI
AGENT_PROVIDER=gemini AGENT_MODEL=gemini-2.5-pro node src/cli.ts serve 3056

# Dùng Codex CLI với model bất kỳ
AGENT_PROVIDER=codex AGENT_MODEL=gpt-5.4 AGENT_EFFORT=medium node src/cli.ts serve 3056

# Dùng Agent / script tùy chỉnh bất kỳ (đọc $AGENT_PROMPT_FILE, $AGENT_IMAGES_JSON, ghi ra $AGENT_OUT_FILE)
AGENT_PROVIDER=custom AGENT_CMD="./my-agent.sh" node src/cli.ts serve 3056
```

---

## Bảng lệnh CLI

| Lệnh | Công dụng |
|---|---|
| `node src/cli.ts apply <spec.json> [options]` | Dựng trực tiếp 1 file `spec.json` lên Figma và xuất PNG kiểm tra (**dùng cho mọi Agent**) |
| `node src/cli.ts serve [port]` | Chạy thủ công dịch vụ nền AI Companion (mặc định tự bật cùng MCP trên port `3056`) |
| `node src/cli.ts inspect` | Lấy cấu trúc section `1:2`, hash asset và thumbnail vào `runs/source-cache/manifest.json` |
| `node src/cli.ts opt-build 1` | Nhánh B tối ưu: sinh JSON gọn, validate/compile batch, dựng Figma, chụp PNG, visual QA và tự sửa lỗi |
| `node src/cli.ts opt-build 1 --resume` | Tiếp tục nhánh B từ màn chưa đạt mà không tạo trùng frame |
| `node src/cli.ts build runs/baseline` | Nhánh A (baseline): dựng và kiểm tra 4 màn bằng Figwright MCP trực tiếp |
| `node src/cli.ts build runs/baseline --resume` | Tiếp tục nhánh A từ màn chưa đạt |
| `node src/cli.ts compare runs/baseline runs/optimized-1` | So sánh A vs B (tổng token, input mới, cached, output, MCP calls, % giảm, kiểm tra ngưỡng ≥ 30%) |
| `node src/cli.ts report benchmark` | Tổng hợp usage từ các file log JSONL |
| `node src/cli.ts replay benchmark` | Phát lại trạng thái log, dừng ngay khi gặp lỗi quyền ghi |
| `node scripts/sheet.mjs runs/baseline` | Xuất bảng `baseline.xlsx` |
| `node scripts/compare-sheet.mjs runs/baseline runs/optimized-1` | Xuất bảng đối chứng `compare.xlsx` |
| `npm test` | Chạy toàn bộ unit test |

### Biến môi trường cấu hình

| Biến | Giá trị | Mặc định |
|---|---|---|
| `AGENT_PROVIDER` | `codex` \| `claude` \| `gemini` \| `custom` | `codex` |
| `AGENT_MODEL` | Tên model bất kỳ của provider tương ứng | `gpt-6.2-astra` (với `codex`, để khớp bài đo `PLAN.md`); trống với provider khác |
| `AGENT_EFFORT` | Mức reasoning (ví dụ `low` / `medium` / `high`) | `medium` (với `codex`) |
| `AGENT_CMD` | Lệnh shell tùy chỉnh khi `AGENT_PROVIDER=custom` | — |
| `FIGWRIGHT_AI_AUTOSTART` | Đặt `0` nếu muốn tắt tự khởi động AI Companion cùng MCP | `1` (tự bật) |
| `FIGWRIGHT_AI_PORT` | Cổng dịch vụ AI Companion | `3056` |
| `CODEX_BIN` / `CLAUDE_BIN` / `GEMINI_BIN` | Đường dẫn tùy chỉnh tới binary CLI tương ứng | Tự tìm trong `PATH` |
