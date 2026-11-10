# UniFigma: luật làm việc trong repo này

Repo private của Ngọc Sơn (tên cũ `figma-ui-mcp` / `FigmaMCPself`). Không có remote nào khác ngoài `origin`; không bật lại workflow phát hành npm/MCP Registry. Phần mã nền gốc theo MIT: giữ nguyên các dòng bản quyền trong `LICENSE`.

## Kiến trúc (đọc trước khi sửa)

```
Panel/plugin (iframe Figma) --ws /plugin--> HUB (tiến trình nền) <--ws /client--  tiến trình MCP (mỗi phiên Claude một cái)
```

- **Hub** `server/hub/`: giữ cổng 38451, sống độc lập với phiên Claude. `hub.js` (phiên file, hàng đợi lệnh, heartbeat), `chat.js` (định tuyến tin panel tới đúng phiên Claude), `chat-store.js` (lịch sử JSONL), `trust-store.js` (bí mật theo file, TOFU). Ghi `hub.json` (pid, cổng, **token**) ở `%LOCALAPPDATA%\UniFigma`; không bao giờ commit hay in token.
- **MCP** `server/index.js` + `server/hub-client.js`: client mỏng, tự tìm/khởi động/thay hub. `claude-session.js` nhận diện phiên Claude (đăng ký phiên nội bộ, chế độ Channels). `transcript-tail.js` theo dõi transcript của chính phiên để báo từng lượt đã xong (yêu cầu + câu trả lời cuối).
- **Hoạt động**: `hub/activity.js` đổi mỗi lệnh tới Figma thành hàng đọc được ("Đã gửi lệnh tới Figma · …") và giới hạn dung lượng gói; kho riêng `<file>.acts.jsonl` để một loạt lệnh không đẩy mất hội thoại.
- **Đánh thức phiên rảnh** (**mặc định bật**: `wake-auto.js` cài khi hub thật khởi động, chỉ ở `hub/main.js`, không bao giờ trong test; tắt trong panel thì ghi `wake-optout.json`; `UNIFIGMA_WAKE=off` tắt hẳn): `wake-hook.js` chạy như hook `asyncRewake` (SessionStart, Stop), chờ trên kênh `/wake` của hub và thoát mã 2 khi có tin; `wake-install.js` thêm/gỡ hook trong `~/.claude/settings.json` (sao lưu, idempotent, từ chối file JSON hỏng). Cơ chế `asyncRewake` đánh thức phiên rảnh dựa trên tài liệu Claude Code nhưng **chưa được xác nhận trên app desktop**; panel hiển thị "chưa xác nhận" cho tới khi một lần đánh thức thật sự có hiệu quả.
- **Plugin** `src/plugin/*.js` ghép thành `plugin/code.js`; **UI** `src/ui/*` ghép thành `plugin/ui.html`. Hai tệp trong `plugin/` là **sinh ra**: sửa nguồn rồi `npm run build`, không sửa tay.
- Tin từ panel vào Claude: Channels (`notifications/claude/channel`) khi phiên được bật bằng `--dangerously-load-development-channels server:unifigma`, nếu không thì đính vào kết quả tool `figma_*` kế tiếp. Claude trả lời bằng `figma_reply`.

## Lệnh

```bash
npm test            # build + toàn bộ bộ test mới (hub, chat, UI smoke, plugin, channel, MCP e2e)
npm run build       # dựng plugin/code.js và plugin/ui.html
npm run preview     # xem giao diện panel với hub giả: http://localhost:5179/?s=chat&both=1
npm run bench       # đo vòng khứ hồi của tầng vận chuyển
```

Bộ test từ trước tên UniFigma (`scripts/test-v*.mjs`, `test-full.mjs`...) chạy lẻ bằng `node scripts/<tên>.mjs`; phải giữ xanh.

## Luật

- Biến môi trường đọc qua `readEnv` (`server/env.js`): `UNIFIGMA_*` thắng, `FIGMA_MCP_*` vẫn được đọc. Mọi chỗ tương thích với tên cũ (biến môi trường, thư mục dữ liệu `figma-ui-mcp`, thẻ `source="figma-ui-mcp"`, MARK hook, cờ `server:figma-ui-mcp`, hub cũ) **giữ nguyên cho tới khi chủ dự án bảo gỡ**; `scripts/test-rename.mjs` khoá hành vi này.
- Tên công cụ giữ tiền tố `figma_*` (chúng thao tác trên Figma); tên MCP là `unifigma`. Ứng dụng khác sau này (Rive) dùng tiền tố riêng.
- Khoá `id` trong `plugin/manifest.json` **không được đổi**: nó là khoá của `pluginData` trong từng file Figma (định danh phiên, bí mật tin cậy).
- Mọi ghi đĩa của hub (lịch sử, tin cậy, trạng thái wake) là cố gắng hết sức: lỗi đĩa không được làm sập hub hay kết nối đang chạy.
- Tin chờ quá hạn (30 phút) không được tự giao cho một phiên lạ; đánh dấu `expired` để chủ file gửi lại.
- Chỉ sao chép vào panel những lượt đã chạm file; không sao chép phần còn lại của hội thoại.
- Test xanh trước khi commit; sửa lỗi thì thêm test bắt đúng lỗi đó, và thử đột biến (cố ý phá) để chắc test thật sự fail.
- Văn bản của Claude hiển thị trong panel phải dựng bằng DOM node (`textContent`), **không `innerHTML`**.
- **Không relay duyệt quyền tool** từ panel. Tin panel là lời chủ file nhưng không bao giờ thay thế hộp thoại quyền.
- Mọi thay đổi giao thức hub phải nâng `HUB_PROTOCOL` (`server/hub/paths.js`) và version trong `package.json` để hub cũ tự bị thay.
- Ghi chú trong mã bằng tiếng Anh; chuỗi giao diện bằng tiếng Việt ngắn gọn, không emoji trang trí; chuyển động dưới 400ms và có đường lui `prefers-reduced-motion`.

## Bẫy đã gặp trên máy này (Windows 11, Git Bash + PowerShell)

- `core.autocrlf=true`: tệp trong cây làm việc là CRLF, git chuẩn hoá khi commit. Script vá tệp phải chuẩn hoá CRLF về LF khi đọc, nếu không `replace` nhiều dòng im lặng không khớp.
- Công cụ shell nuốt/đổi dấu `\` trong lệnh (đặc biệt `\n`, `\\`). Viết script vá bằng Write/Edit rồi chạy `node tệp`, đừng nhét regex hay chuỗi có `\` vào dòng lệnh.
- Không `rmdir` thư mục đang là thư mục làm việc ("Device or resource busy").
- Cổng 38451 chỉ một hub giữ. Nếu `figma_status` báo cổng bị bridge cũ chiếm, tắt tiến trình đó (PowerShell `Stop-Process`); manifest Figma chỉ cho phép đúng cổng này, nên cổng dự phòng vô dụng.
- Test dùng cổng ngẫu nhiên và thư mục tạm qua `UNIFIGMA_PORT`/`UNIFIGMA_HOME`; đừng để test chạm hub thật đang phục vụ Figma.
- Ô xem trước (trình duyệt tích hợp) bật giảm chuyển động và có thể chụp khung hình cũ ngay sau khi tải: chờ vài giây hoặc chạm trang bằng JS rồi chụp lại trước khi kết luận về lỗi hiển thị.
- `~/.claude/sessions/<pid>.json` là tệp nội bộ của Claude Code, không có tài liệu; chỉ dùng cho tên phiên và bận/rảnh, hỏng thì phải suy giảm êm.
