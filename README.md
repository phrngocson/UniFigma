# UniFigma

> **UniFigma là cổng cục bộ để AI làm việc trong Figma:** vẽ vecto chính xác, dựng và nối nguyên mẫu, đưa thiết kế sang code (và ngược lại), ngay trên máy anh, không gửi file lên đâu cả.

Dự án của Ngọc Sơn. Chạy hoàn toàn trên máy: một **hub** nền nối plugin trong Figma Desktop với các phiên Claude (Claude Code, app Claude desktop).

## Yêu cầu

- **Figma Desktop** (plugin nói chuyện với hub qua `localhost`; Figma web không cho phép).
- Node 18 trở lên (máy này dùng 25), Claude Code hoặc app Claude desktop.

## Cài đặt

```bash
git clone https://github.com/phrngocson/UniFigma
cd UniFigma
npm ci
```

1. Thêm MCP vào Claude (một lần):
   ```bash
   claude mcp add unifigma -s user -- node D:/FigmaMCPself/server/cli.js
   ```
   (đường dẫn là nơi bạn đặt thư mục repo.)
2. Trong Figma Desktop: **Plugins → Development → Import plugin from manifest…** chọn `plugin/manifest.json`, rồi chạy **UniFigma**.
3. Mở phiên Claude; hub tự khởi động cùng phiên đầu tiên và tắt sau 15 phút không còn phiên nào.

## Cách hoạt động

```
Plugin UniFigma (iframe Figma) --ws /plugin--> HUB (tiến trình nền) <--ws /client-- tiến trình MCP (mỗi phiên Claude một cái)
```

- Hub giữ cổng **38451** (manifest Figma chỉ cho đúng cổng này), sống độc lập với phiên Claude, giữ kết nối bằng heartbeat, giao lại lệnh nếu plugin rớt mạng và không bao giờ chạy một lệnh ghi hai lần.
- Mỗi file Figma có một định danh ổn định lưu trong tài liệu; nhiều file và nhiều page làm song song. `figma_sessions` liệt kê, `figma_use` gắn phiên Claude với một file/page.

## Panel: nhật ký làm việc và trò chuyện của một file

Cửa sổ plugin cho thấy những gì diễn ra trong file, theo từng phiên Claude:

- **Yêu cầu** (anh gõ ở panel, hoặc yêu cầu gõ trong phiên Claude, nhãn "Từ phiên Claude").
- **Lệnh gửi tới Figma** thành các dòng đọc được ("Đã gửi lệnh tới Figma · Tạo FRAME "Card" >"), gập theo chuỗi; bấm để xem gói lệnh và kết quả.
- **Câu trả lời cuối** của lượt đóng chuỗi.

Tin gõ ở panel tới Claude bằng ba đường: (1) **Channels** nếu phiên chạy với `--dangerously-load-development-channels server:unifigma`; (2) **hook đánh thức** (**mặc định bật**: hub tự cài khi khởi động, có sao lưu `settings.json`; tắt trong panel > "Kết nối" > "Nhận tin khi Claude rảnh", hoặc đặt `UNIFIGMA_WAKE=off`) đánh thức phiên đang rảnh; (3) nếu không, tin đi kèm kết quả lệnh `figma_*` kế tiếp. Claude trả lời bằng `figma_reply`. Hộp thoại quyền của tool luôn ở lại terminal/app.

Dữ liệu panel (lịch sử, tin cậy, trạng thái hook) nằm ở `%LOCALAPPDATA%\UniFigma`, ngoài repo. Chỉ những lượt đã chạm vào file mới được sao chép vào panel của file đó.

## Công cụ MCP

| Công cụ | Việc |
|---|---|
| `figma_status`, `figma_sessions`, `figma_use` | Trạng thái hub, các file đang nối, gắn phiên với file/page |
| `figma_read` | Đọc thiết kế: `get_design`, `get_metadata`, `screenshot`, `get_design_context`, `get_css`, `get_variables`, … |
| `figma_write` | Chạy mã trong hộp cát với đối tượng `figma` (tạo, sửa, biến, style, component, prototype) |
| `figma_exec` | Chạy mã thẳng trên Plugin API thật |
| `figma_search`, `figma_rules`, `figma_docs` | Tìm trong design system, quy tắc design system, tài liệu cho AI |
| `figma_handoff` | Ghi chú, trạng thái Dev, số đo, gói bàn giao |
| `figma_reply`, `figma_inbox`, `figma_channel_test` | Trò chuyện với panel |

Bộ công cụ mới: `figma_vector` (vẽ, sửa điểm neo, nét đặc biệt, trace ảnh), `figma_prototype` (nối màn hình, luồng, kiểm tra), `figma_export` (xuất tệp ra đĩa), `figma_import_html` (HTML thành lớp Figma), `figma_figjam`, `figma_codeconnect`. Tài liệu cho AI: `figma_docs` với phần `vector`, `prototype`, `parity`. Chi tiết trong `CHANGELOG.md`.

## Nếu bạn dùng tên cũ (figma-ui-mcp)

Dự án từng mang tên `figma-ui-mcp`. Bản cũ vẫn chạy được: biến `FIGMA_MCP_*`, thư mục dữ liệu `%LOCALAPPDATA%igma-ui-mcp` (được sao chép sang `UniFigma` lần đầu), hook đánh thức cũ và cờ Channels `server:figma-ui-mcp`. Khoá MCP trong `~/.claude.json` nên đổi sang `unifigma`; tên công cụ thành `mcp__unifigma__figma_*`. Plugin giữ nguyên `id` kỹ thuật trong manifest để không mất dữ liệu đã lưu trong các file Figma.

## Phát triển

```bash
npm test         # dựng plugin + toàn bộ bộ test mới
npm run build    # dựng plugin/code.js và plugin/ui.html từ src/
npm run preview  # xem giao diện panel với hub giả: http://localhost:5179/?s=work&both=1
npm run bench    # đo vòng khứ hồi của tầng vận chuyển
```

Quy ước và các bẫy đã gặp trên máy này nằm trong `CLAUDE.md`.

## Giấy phép

MIT. Một phần mã nền có nguồn từ dự án `figma-ui-mcp` (MIT); giấy phép MIT yêu cầu giữ dòng bản quyền đó, nên `LICENSE` ghi cả hai.
