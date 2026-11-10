// Preview-only: stands in for the hub (a fake WebSocket) so the panel UI can be
// rendered and screenshotted without Figma. Injected into ui.html by preview-ui.mjs.
// Query: s=<scenario> theme=dark open=pick|info auto=1 (simulate Claude answering live)
(function () {
  var params = new URLSearchParams(location.search);
  var scenario = params.get("s") || "chat";
  var auto = params.get("auto") === "1";
  var T = Date.now(), MIN = 60000, seq = 100;
  function m(id, from, text, ago, state, extra) { return Object.assign({ id: id, from: from, text: text, ts: T - ago * MIN, state: state || null }, extra || {}); }

  var CL = { id: "c1", label: "mcp-1", name: "MCP Figma UI Bridge improvements", status: "idle", cwd: "D:\\FigmaMCPself", channel: true, boundHere: true };
  var CL2 = { id: "c2", label: "mcp-2", name: "Thiết kế UniPad", status: "busy", cwd: "D:\\UniPad", channel: false };
  var CL3 = { id: "c3", label: "mcp-3", name: null, status: "idle", cwd: "D:\\Mod", channel: true };

  var chatHistory = [
    m("m1", "user", "Đổi màu nút Đăng nhập sang xanh đậm giúp mình", 42, "answered"),
    m("m2", "claude", "Đã đổi nút **Đăng nhập** sang `#0A4FB4` ở cả hai khung (Sáng và Tối). Bo góc giữ nguyên 12.", 41),
    m("m3", "claude", "Bạn muốn áp màu này cho nút **Đăng ký** luôn không?", 41),
    m("m4", "user", "Có, và thêm trạng thái disabled", 6, "answered"),
    m("m5", "claude", "Xong. Trạng thái disabled dùng độ mờ 40%.", 5),
    m("m6", "user", "Kiểm tra giúp màn Cài đặt có lệch lưới không", 1, "read"),
  ];

  function act(id, agoSec, op, title, summary, status, ms, inp, out) {
    return { id: id, kind: "act", ts: T - agoSec * 1000, op: op, title: title, summary: summary, status: status, ms: ms, client: "Mod V4 migration", page: "Page 1", detail: { in: inp, out: out } };
  }
  var workHistory = [
    m("m1", "user", "Thêm nút chọn nhiều acc ở màn Danh sách, rồi thêm nút gom họ thành nhóm", 6, "answered", { origin: "claude" }),
    act("a1", 330, "get_metadata", "Đọc cấu trúc", "", "ok", 180, "{\n  \"depth\": 2\n}", "{\n  \"nodes\": 37,\n  \"xml\": \"<page id=\\\"0:1\\\" name=\\\"Page 1\\\">… [4210 ký tự]\"\n}"),
    act("a2", 326, "search_design_system", "Tìm trong design system", "\"checkbox\"", "ok", 240, "{\n  \"query\": \"checkbox\",\n  \"types\": [\"components\"]\n}", "{\n  \"components\": [\n    { \"name\": \"Checkbox / On\", \"key\": \"c9f…\" }\n  ]\n}"),
    act("a3", 322, "create", "Tạo", "FRAME \"Thanh chọn nhiều\"", "ok", 90, "{\n  \"type\": \"FRAME\",\n  \"name\": \"Thanh chọn nhiều\",\n  \"layoutMode\": \"HORIZONTAL\",\n  \"parentId\": \"6:454\"\n}", "{\n  \"id\": \"12:40\",\n  \"name\": \"Thanh chọn nhiều\"\n}"),
    act("a4", 320, "create", "Tạo", "TEXT \"Đã chọn 3\"", "ok", 70, "{\n  \"type\": \"TEXT\",\n  \"characters\": \"Đã chọn 3\"\n}", "{\n  \"id\": \"12:41\"\n}"),
    act("a5", 318, "create", "Tạo", "FRAME \"Nút Nhóm\"", "ok", 85, "{\n  \"type\": \"FRAME\",\n  \"name\": \"Nút Nhóm\"\n}", "{\n  \"id\": \"12:42\"\n}"),
    act("a6", 314, "modify", "Sửa", "6:999", "error", 40, "{\n  \"id\": \"6:999\",\n  \"fill\": \"#0A4FB4\"\n}", "{\n  \"error\": \"node not found: 6:999\"\n}"),
    act("a7", 312, "modify", "Sửa", "12:42", "ok", 60, "{\n  \"id\": \"12:42\",\n  \"fill\": \"#0A4FB4\"\n}", "{\n  \"id\": \"12:42\"\n}"),
    act("a8", 308, "screenshot", "Chụp ảnh", "6:454", "ok", 1900, "{\n  \"id\": \"6:454\",\n  \"scale\": 1\n}", "{\n  \"dataUrl\": \"data:image/png;base64,iVBORw0KGgo… [182340 ký tự]\"\n}"),
    m("m2", "claude", "Xong. Đã thêm **thanh chọn nhiều** (hiện số acc đã chọn) và nút **Nhóm** ở màn Danh sách, dùng lại `Checkbox / On` từ design system.\n\nMột lệnh sửa màu bị lỗi vì `6:999` không còn tồn tại; mình đã áp màu lên `12:42` thay thế.", 5),
  ];
  var CL4 = { id: "c4", label: "mcp-4", name: "Mod V4 migration", status: "idle", cwd: "D:\\Mod", channel: false, wake: false, boundHere: true };
  var wakeState = { t: "wake.state", installed: false, partial: false, verified: false, settingsFile: "C:\\Users\\NgocSon\\.claude\\settings.json" };
  var S = {
    needwake: { history: [m("m1", "user", "Thiếu nút chọn các acc, sau đó thêm họ làm nhóm", 1, "inbox")], clients: [CL4], target: "c4" },
    waked: { history: [m("m1", "user", "Thiếu nút chọn các acc, sau đó thêm họ làm nhóm", 1, "delivered")], clients: [Object.assign({}, CL4, { wake: true })], target: "c4", wakeInstalled: true, wakeVerified: true },
    work: { history: workHistory, clients: [CL], target: "c1" },
    working: { history: workHistory.slice(0, 1).concat([act("a1", 6, "get_metadata", "Đọc cấu trúc", "", "ok", 180, "{}", "{}"), act("a2", 3, "create", "Tạo", "FRAME \"Thanh chọn nhiều\"", "running", undefined, "{\n  \"type\": \"FRAME\"\n}", "")]), clients: [Object.assign({}, CL, { status: "busy" })], target: "c1" },
    chat: { history: chatHistory, clients: [CL], target: "c1" },
    empty: { history: [], clients: [CL], target: "c1" },
    none: { history: [m("m1", "user", "Làm giúp mình màn Cài đặt bản mobile", 1, "queued")], clients: [], target: null },
    busy: { history: chatHistory.slice(0, 5).concat([m("m6", "user", "Kiểm tra giúp màn Cài đặt có lệch lưới không", 1, "working")]), clients: [Object.assign({}, CL, { status: "busy" })], target: "c1" },
    multi: { history: [], clients: [CL, CL2, CL3], target: null },
    error: { history: chatHistory.slice(0, 5).concat([m("m6", "user", "Gửi liền tay mấy tin thử tốc độ", 1, "failed", { reason: "rate-limited" })]), clients: [CL], target: "c1" },
    long: {
      history: [
        m("m1", "user", "Tóm tắt thay đổi vừa làm", 3, "answered"),
        m("m2", "claude", "Đã xong ba việc:\n\n- Đổi màu nút **Đăng nhập**\n- Thêm trạng thái `disabled`\n- Căn lại lưới 8px ở màn Cài đặt\n\nĐoạn token mình dùng:\n\n```css\n--button-bg: #0a4fb4;\n--button-bg-disabled: color-mix(in srgb, var(--button-bg) 40%, transparent);\n```\n\nChi tiết: https://example.com/changelog", 2),
      ], clients: [CL], target: "c1",
    },
    offline: { history: chatHistory, clients: [CL], target: "c1" },
    info: { history: chatHistory, clients: [CL], target: "c1" },
  };
  var sc = S[scenario] || S.chat;
  var openSheet = params.get("open") || (scenario === "multi" ? "pick" : scenario === "info" ? "info" : null);

  function MockWS(url) {
    var self = this; self.readyState = 0; self.url = url;
    setTimeout(function () {
      if (scenario === "offline") { self.readyState = 3; if (self.onclose) self.onclose({}); return; }
      self.readyState = 1; if (self.onopen) self.onopen({});
    }, 40);
  }
  function emit(ws, obj, delay) { setTimeout(function () { if (ws.onmessage) ws.onmessage({ data: JSON.stringify(obj) }); }, delay || 0); }
  function presence() { return { t: "presence", targetId: sc.target, clients: sc.clients }; }

  MockWS.prototype.send = function (data) {
    var ws = this, msg = JSON.parse(data);
    if (msg.t === "hello") {
      emit(ws, { t: "welcome", protocol: 3, version: "2.6.0", sessions: 1 });
      emit(ws, { t: "chat.history", messages: sc.history }, 10);
      emit(ws, presence(), 12);
      emit(ws, Object.assign({}, wakeState, { installed: !!sc.wakeInstalled, verified: !!sc.wakeVerified }), 14);
      if (openSheet) setTimeout(function () { document.getElementById(openSheet === "pick" ? "who" : "info").click(); }, 350);
    } else if (msg.t === "hb") {
      emit(ws, { t: "hb-ack", ts: msg.ts });
    } else if (msg.t === "chat.send") {
      var id = "m" + (++seq), queued = !sc.target;
      emit(ws, { t: "chat.msg", msg: { id: id, cid: msg.cid, from: "user", text: msg.text, ts: Date.now(), state: queued ? "queued" : "sent" } });
      if (auto && !queued) {
        emit(ws, { t: "chat.state", id: id, state: "delivered" }, 500);
        emit(ws, { t: "chat.state", id: id, state: "working" }, 1100);
        emit(ws, { t: "chat.msg", msg: { id: "m" + (++seq), from: "claude", text: "Mình đã nhận: **" + msg.text.slice(0, 40) + "**. Đang xử lý.", ts: Date.now() + 2000, state: null } }, 2600);
        emit(ws, { t: "chat.state", id: id, state: "answered" }, 2650);
      }
    } else if (msg.t === "wake.install" || msg.t === "wake.remove") {
      wakeState.installed = msg.t === "wake.install";
      emit(ws, Object.assign({}, wakeState));
    } else if (msg.t === "chat.pick") {
      sc.target = msg.clientId;
      emit(ws, presence());
    }
  };
  MockWS.prototype.close = function () { this.readyState = 3; if (this.onclose) this.onclose({}); };
  window.WebSocket = MockWS;
})();
