# Kế hoạch repo tối ưu token cho Figwright

## Quyết định cho v0.1

Xây một CLI TypeScript trên Figwright. CLI điều phối benchmark và chuyển mô tả màn hình thành các thao tác MCP có sẵn. Giữ plugin Figma hiện tại. Đơn vị thành công là một màn **đã ghi và kiểm tra được trong Figma**. Lần đầu áp dụng cho test-optimize-figma, section 1:2, với bốn ảnh tham chiếu 348 × 766.

## Các số liệu đã có

| Việc | Số phiên | Input | Input trong cache | Output | Tổng |
|---|---:|---:|---:|---:|---:|
| Đọc nguồn | 1 | 136.538 | 126.993 | 660 | 137.198 |
| Tạo 5 SVG | 1 | 90.702 | 86.949 | 2.000 | 92.702 |
| Home và Settings, bị chặn ghi | 4 | 665.318 | 612.214 | 4.352 | 669.670 |
| Tổng | 6 | 892.558 | 826.156 | 7.012 | 899.570 |

Nguồn là sáu file JSONL trong benchmark/. Mỗi phiên dùng gpt-6.2-astra với reasoning effort medium. Tổng là input + output. Cached input là phần đã nằm trong input. Bốn phiên bị chặn chiếm 74,4% tổng token quan sát được. Trong mỗi phiên này, cả batch và create_frame đều bị chặn vì phê duyệt. Việc tạo SVG chạy độc lập và log không có lần gọi Figwright MCP nào. Số token do CLI báo là theo phiên, nên chưa thể quy chi phí cụ thể cho schema, ảnh hoặc từng tool.

## Thứ tự xây

| Mốc | Việc triển khai | Kiểm thử nghiệm thu |
|---|---|---|
| 1. Đo và dừng đúng lúc | Làm lệnh report đọc JSONL hiện có. Runner lưu trạng thái theo việc và khóa các việc phụ thuộc khi quyền ghi bị chặn. | Tái tạo đúng 899.570 token. Phát lại lỗi quyền của Home và kiểm tra runner không khởi chạy Settings hoặc thử lại cùng quyền. |
| 2. Lấy baseline thành công | Trong cùng client, transport và chính sách duyệt của bài đo, kiểm tra file đích rồi dùng chính lượt batch đầu tiên để tạo frame Home thực. Nếu cần duyệt, trả trạng thái chờ để người dùng duyệt trong client hỗ trợ. Lấy ID và tiếp tục dùng frame này. Dựng cả bốn màn với Figwright trực tiếp. | Có bốn frame ID, ảnh kiểm tra và chi phí cho từng màn. Dùng cùng brief và bộ SVG cho cả hai nhánh khi so phần dựng. |
| 3. Giảm ngữ cảnh phải gửi lại | Lệnh inspect lấy cấu trúc section, kích thước và thumbnail một lần. Với ảnh phẳng, model xem thumbnail để hiểu nội dung, chỉ yêu cầu crop độ phân giải cao khi cần. Lưu dữ liệu đầy đủ tại máy, chuyển cho model manifest ngắn với ID, kích thước, asset và trạng thái. | Khi nguồn chưa đổi, Settings dùng lại manifest và asset từ Home. Khi ảnh nguồn thay đổi, làm mới đúng tham chiếu liên quan. |
| 4. Dựng từ mô tả gọn | Định nghĩa JSON có frame, text, shape, asset, instance và overlay. Model sinh mô tả màn một lần. CLI kiểm tra schema, font và asset, rồi biên dịch thành batch của Figwright. Dùng tham chiếu $N giữa các thao tác trong batch. Tạo Home thành nền dùng chung cho ba biến thể. | Màn mới có layer chỉnh sửa được. Kiểm tra chạy lại sau khi mất phản hồi không tạo thêm frame. Khi chưa rõ kết quả ghi, đọc lại đích trước khi retry. |
| 5. Kiểm tra và đối chứng | Verify kích thước, nội dung, asset, vị trí, thứ tự lớp và trạng thái CTA. Xuất ảnh từng màn để kiểm tra trực quan. Gửi lại model phần cần sửa và ghi cả token sửa lỗi. | Bốn màn qua cùng checklist ở cả hai nhánh. Có bảng chi phí từng màn và cả luồng, kèm log gốc, phiên bản và ảnh. |

CLI dùng cùng phạm vi quyền Figwright mà người dùng đã cấp. Trước khi bật chế độ chạy tự động, kiểm chứng một lần rằng **chính chế độ đó** thực hiện được lệnh ghi. Ping chỉ xác nhận kết nối.

## Cấu trúc repo đề xuất

- src/cli.ts điều phối inspect, build, verify, report.
- src/figwright/ chứa adapter MCP, xử lý quyền ghi và kết quả batch.
- src/spec/ chứa schema, validation và compiler từ screen JSON sang batch.
- src/state/ lưu liên kết file, page, frame, asset hash và phiên bản nguồn. Trước khi tái sử dụng, xác minh node đích còn tồn tại và đúng file.
- src/metrics/ đọc turn.completed.usage và trạng thái tool, xuất JSONL và XLSX. Phiên dang dở được đánh dấu thiếu usage.
- fixtures/copper-cove/ giữ brief, asset, bốn mô tả màn và checklist chất lượng dùng cho so sánh.
- runs/<run-id>/ giữ cấu hình, version, log, kết quả và ảnh. Mỗi lượt có trường phase, screen, status, model, reasoning_effort, input_tokens, cached_input_tokens, output_tokens, elapsed_ms và frame_id.

## Cách quyết định có nên triển khai rộng

So A (Figwright trực tiếp) với B (CLI + cùng Figwright), trên vùng đích sạch, cùng brief, asset, model, effort, quyền và tiêu chí chất lượng. Đo chung chi phí đọc nguồn, tạo asset một lần và tách riêng phần dựng, tránh cộng lại chi phí dùng chung cho từng màn. Ghi cả lần lỗi, retry và sửa. Chạy một cặp trước để bắt lỗi quy trình, sau đó chạy ít nhất ba cặp hoàn tất, đảo thứ tự A/B và công bố số liệu từng lượt cùng trung vị. Tách lượt dùng cache cục bộ của CLI lần đầu và lần tiếp theo. Ghi tỷ lệ cached input do model báo độc lập với cache file của CLI.

Báo tổng input + output, input mới, cached input, output, thời gian, số lượt MCP và số màn đạt. Token trên mỗi màn đạt của một nhánh bằng toàn bộ token nhánh đã dùng trong phạm vi so sánh, kể cả retry, chia cho số màn đạt. Khi chưa có màn đạt, để trống chỉ số. Nếu cần quy ra tiền, lưu bảng giá của model tại thời điểm chạy và tính riêng input mới, cached input, output.

Ngưỡng đề xuất cho quyết định tiếp tục là cả bốn màn đạt và trung vị tổng token phần dựng giảm ít nhất 30% so với baseline hoàn tất. Đây là mục tiêu thử nghiệm. Nếu chi phí giảm chủ yếu ở cached input, đối chiếu thêm tiền và thời gian trước khi đầu tư tiếp. Sau thử nghiệm toàn luồng, chạy thêm biến thể chỉ bật manifest hoặc chỉ bật compiler để xác định phần nào mang lại hiệu quả.
