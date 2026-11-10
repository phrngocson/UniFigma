// Panel chat UI. Runs inside the Figma plugin iframe; talks to the hub over WebSocket
// and to the plugin main thread over parent.postMessage. Uses ChatModel (chat-model.js).
(function () {
  "use strict";
  var M = window.ChatModel;
  var HUB_URL = "ws://localhost:38451/plugin";
  var HB_MS = 10000;            // app-level heartbeat (browsers hide protocol pings from pages)
  var ACK_TIMEOUT_MS = 25000;   // silence this long = connection is dead
  var READ_OPS = ["get_selection", "get_design", "get_page_nodes", "screenshot", "get_styles", "get_local_components", "get_viewport", "get_variables", "export_svg", "get_node_detail", "export_image", "search_nodes", "scan_design", "getReactions", "getComponentProperties", "get_css", "get_design_context", "get_component_map", "get_unmapped_components", "get_metadata", "search_design_system", "get_libraries", "get_annotations", "get_dev_status", "get_measurements", "get_handoff"];

  if (/[?&]theme=dark/.test(location.search)) document.documentElement.classList.add("figma-dark");   // preview only

  function rand(n) {
    var a = new Uint8Array(Math.ceil(n / 2));
    (window.crypto || {}).getRandomValues ? window.crypto.getRandomValues(a) : a.forEach(function (_, i) { a[i] = Math.floor(Math.random() * 256); });
    return Array.prototype.map.call(a, function (b) { return (b < 16 ? "0" : "") + b.toString(16); }).join("").slice(0, n);
  }

  var instance = rand(12);      // identifies this plugin window to the hub (see duplicate-file handling)

  var S = {
    meta: null, ws: null, attempts: 0, retryTimer: null, hbTimer: null, lastFrameAt: 0, rtt: null,
    conn: { state: "reconnecting", attempts: 0 }, hubVersion: null,
    msgs: [], presence: null,
    counters: { w: 0, r: 0, e: 0 }, log: [],
    sheet: null, draftTimer: null, secretAsked: false, nodes: new Map(), settled: false, draftLoaded: false,
    open: new Set(),            // ids of expanded operation rows / chains
    wake: null, wakeConfirm: false,   // hook that lets a message wake an idle Claude session
  };

  function $(id) { return document.getElementById(id); }
  function el(tag, cls, text) { var n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; }
  function toMain(msg) { parent.postMessage({ pluginMessage: msg }, "*"); }
  function sendToHub(obj) { if (S.ws && S.ws.readyState === 1) { S.ws.send(JSON.stringify(obj)); return true; } return false; }

  var ICON_COPY = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="11" height="11" rx="2.5"/><path d="M5 15V6.5A2.5 2.5 0 0 1 7.5 4H15"/></svg>';
  var ICON_OK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';

  // ── log / counters ────────────────────────────────────────────────────────
  // Diagnostics go to the console only: operations are shown in the thread, not as raw log lines.
  function addLog(text, cls) {
    S.log.push({ ts: Date.now(), text: text, cls: cls || "" });
    if (S.log.length > 120) S.log.shift();
    if (cls === "err" && window.console) console.warn("[unifigma] " + text);
  }

  // ── transport ─────────────────────────────────────────────────────────────
  function helloMessage() {
    var h = { t: "hello", app: "figma", sessionId: S.meta.sessionId, instance: instance, fileName: S.meta.fileName, pages: S.meta.pages, currentPageId: S.meta.currentPageId };
    if (S.meta.secret) h.secret = S.meta.secret;
    return h;
  }

  function setConn(state) {
    S.conn = { state: state, attempts: S.attempts };
    renderHeader();
    if (S.sheet === "info") renderInfo();
  }

  function startHeartbeat() {
    stopHeartbeat();
    S.hbTimer = setInterval(function () {
      if (!S.ws || S.ws.readyState !== 1) return;
      if (Date.now() - S.lastFrameAt > ACK_TIMEOUT_MS) { addLog("Hub im lặng quá lâu, nối lại", "err"); try { S.ws.close(); } catch (e) {} return; }
      toMain({ type: "get-meta" });
      sendToHub({ t: "hb", ts: Date.now(), fileName: S.meta.fileName, pages: S.meta.pages, currentPageId: S.meta.currentPageId });
    }, HB_MS);
  }
  function stopHeartbeat() { clearInterval(S.hbTimer); S.hbTimer = null; }

  function scheduleRetry() {
    clearTimeout(S.retryTimer);
    var delay = Math.min(250 * Math.pow(2, S.attempts), 5000) * (0.7 + Math.random() * 0.6);
    S.attempts++;
    setConn("reconnecting");
    S.retryTimer = setTimeout(connect, delay);
  }

  function connect() {
    clearTimeout(S.retryTimer);
    if (!S.meta || !S.meta.sessionId) return;
    if (!S.meta.secret && window.crypto && window.crypto.getRandomValues) return;   // wait for the secret round trip
    if (S.ws && S.ws.readyState <= 1) return;
    var sock;
    try { sock = new WebSocket(HUB_URL); } catch (e) { scheduleRetry(); return; }
    S.ws = sock;
    sock.onopen = function () { sock.send(JSON.stringify(helloMessage())); };
    sock.onmessage = function (ev) {
      var m; try { m = JSON.parse(ev.data); } catch (e) { return; }
      S.lastFrameAt = Date.now();
      onHubMessage(m);
    };
    sock.onclose = function () {
      if (S.ws !== sock) return;
      S.ws = null; stopHeartbeat();
      if (S.conn.state === "rejected") return;   // do not hammer a hub that said no
      scheduleRetry();
    };
    sock.onerror = function () { /* onclose follows */ };
  }

  function reconnect() {
    S.attempts = 0;
    if (S.conn.state === "rejected") S.conn = { state: "reconnecting", attempts: 0 };
    setConn("reconnecting");
    if (S.ws) { var old = S.ws; S.ws = null; stopHeartbeat(); try { old.close(); } catch (e) {} }
    connect();
  }

  function onHubMessage(m) {
    switch (m.t) {
      case "welcome":
        S.attempts = 0; S.hubVersion = m.version; S.hubProtocol = m.protocol; setConn("connected"); updateAttachAvailability();
        addLog("Đã nối hub v" + m.version, "");
        startHeartbeat();
        S.msgs.forEach(function (x) { if (x.state === "pending") transmit(x); });   // resend what was typed offline
        break;
      case "hb-ack": if (m.ts) { S.rtt = Date.now() - m.ts; if (S.sheet === "info") renderInfo(); } break;
      case "conflict": addLog("Id file trùng với cửa sổ khác, lấy id mới", ""); toMain({ type: "regen-session" }); break;
      case "reject":
        if (m.reason === "bad-secret") { S.conn = { state: "rejected", attempts: 0 }; addLog("Hub từ chối: sai bí mật của file", "err"); renderHeader(); }
        break;
      case "op":
        addLog("→ " + m.operation + (m.page ? " @" + m.page : ""), "");
        toMain({ id: m.id, operation: m.operation, params: m.params, page: m.page });
        break;
      case "chat.history":
        m.messages.forEach(function (x) { S.msgs = M.mergeMessage(S.msgs, x); });
        render(true);
        break;
      case "chat.msg": S.msgs = M.mergeMessage(S.msgs, m.msg); render(m.msg.from === "user"); break;
      case "chat.state": S.msgs.forEach(function (x) { if (x.id === m.id) x.state = m.state; }); render(false); break;
      case "wake.state": S.wake = m; S.wakeConfirm = false; renderHeader(); if (S.sheet === "info") renderInfo(); break;
      case "chat.patch": S.msgs = M.applyPatch(S.msgs, m.id, m.fields); render(false); break;
      case "chat.reject":
        S.msgs.forEach(function (x) { if (m.cid && x.cid === m.cid) { x.state = "failed"; x.reason = m.reason; } });
        addLog("Tin bị từ chối: " + m.reason, "err");
        render(false);
        break;
      case "presence": S.presence = m; renderHeader(); if (S.sheet === "pick") renderPick(); render(false); break;
    }
  }

  // ── sending ───────────────────────────────────────────────────────────────
  function transmit(m) {
    var out = { t: "chat.send", cid: m.cid, text: m.hasText === false ? "" : m.text };
    if (m.files && m.files.length) out.files = m.files.map(function (f) { return { name: f.name, data: f.data }; });
    sendToHub(out);
  }

  function sendMessage() {
    var input = $("input");
    var text = input.value, files = S.attach.slice();
    if (!M.canSend(text, files.length)) return;
    var cid = "c" + rand(10);
    var local = { id: "local-" + cid, cid: cid, from: "user", ts: Date.now(), text: text.trim() || "(tệp đính kèm)", hasText: text.trim().length > 0, state: "pending" };
    if (files.length) { local.files = files; local.attachments = files.map(function (f) { return { name: f.name, type: f.type, size: f.size, preview: f.preview }; }); }
    S.attach = []; renderAttach();
    S.msgs = M.mergeMessage(S.msgs, local);
    input.value = ""; autoGrow(); updateSend(); saveDraft("");
    transmit(local);
    render(true);
  }

  function retry(m) {
    m.cid = "c" + rand(10); m.state = "pending"; m.reason = null; m.ts = Date.now();
    S.nodes.delete(m.id);
    transmit(m);
    render(true);
  }

  // ── rendering ─────────────────────────────────────────────────────────────
  function inlineNodes(tokens) {
    return tokens.map(function (t) {
      if (t.t === "bold") return el("strong", "", t.v);
      if (t.t === "code") return el("code", "", t.v);
      if (t.t === "link") {
        var a = el("a", "", t.v); a.href = t.href; a.rel = "noopener noreferrer";
        a.addEventListener("click", function (e) { e.preventDefault(); window.open(t.href, "_blank"); });
        return a;
      }
      return document.createTextNode(t.v);
    });
  }

  function copyText(text, btn) {
    function done() { btn.innerHTML = ICON_OK; setTimeout(function () { btn.innerHTML = ICON_COPY; }, 1200); }
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) { navigator.clipboard.writeText(text).then(done, fallback); return; }
    } catch (e) {}
    fallback();
    function fallback() {
      var ta = el("textarea"); ta.value = text; ta.style.cssText = "position:fixed;opacity:0;top:0;left:0";
      document.body.appendChild(ta); ta.select();
      try { document.execCommand("copy"); done(); } catch (e) { addLog("Không chép được vào clipboard", "err"); }
      document.body.removeChild(ta);
    }
  }

  function renderBlocks(text) {
    var frag = document.createDocumentFragment();
    M.parseMarkdown(text).forEach(function (b) {
      if (b.type === "p") { var p = el("p"); inlineNodes(b.inline).forEach(function (n) { p.appendChild(n); }); frag.appendChild(p); }
      else if (b.type === "ul" || b.type === "ol") {
        var list = el(b.type);
        b.items.forEach(function (it) { var li = el("li"); inlineNodes(it).forEach(function (n) { li.appendChild(n); }); list.appendChild(li); });
        frag.appendChild(list);
      } else if (b.type === "code") {
        frag.appendChild(codeBlock(b.text));
      }
    });
    return frag;
  }

  function codeBlock(text) {
    var wrap = el("div", "codeblock"), pre = el("pre"), code = el("code", "", text);
    pre.appendChild(code); wrap.appendChild(pre);
    var btn = el("button", "copy"); btn.type = "button"; btn.setAttribute("aria-label", "Chép"); btn.innerHTML = ICON_COPY;
    btn.addEventListener("click", function () { copyText(text, btn); });
    wrap.appendChild(btn);
    return wrap;
  }

  // ── operations Claude sent to this file (quiet rows, like tool use in the Claude app) ──
  var ICON_CHEV = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 6l6 6-6 6"/></svg>';

  // Expanding must not yank the thread to the bottom: the row you just touched has to stay put.
  function toggleOpen(id) {
    if (S.open.has(id)) S.open["delete"](id); else S.open.add(id);
    S.holdScroll = true; render(false); S.holdScroll = false;
  }

  function statusMark(status) {
    var m = el("span", "mark " + status);
    if (status === "ok") m.innerHTML = ICON_OK;
    return m;
  }

  function detailSection(title, text) {
    var s = el("div", "detail-sec");
    s.appendChild(el("div", "detail-title", title));
    s.appendChild(codeBlock(text || "(trống)"));
    return s;
  }

  function detailNode(a) {
    var box = el("div", "act-detail");
    box.appendChild(detailSection("Lệnh gửi tới Figma", a.detail && a.detail.in));
    if (a.status !== "running") box.appendChild(detailSection(a.status === "error" ? "Lỗi" : "Kết quả", a.detail && a.detail.out));
    var meta = [a.client, a.op, a.ms !== undefined && a.ms !== null ? M.fmtMs(a.ms) : null, a.page ? "trang " + a.page : null].filter(Boolean).join(" · ");
    if (meta) box.appendChild(el("div", "detail-meta", meta));
    return box;
  }

  function actHead(status, text, open, onClick) {
    var head = el("button", "act-head"); head.type = "button";
    head.setAttribute("aria-expanded", open ? "true" : "false");
    head.appendChild(statusMark(status));
    head.appendChild(el("span", "act-text", text));
    var chev = el("span", "chev"); chev.innerHTML = ICON_CHEV; head.appendChild(chev);
    head.addEventListener("click", onClick);
    return head;
  }

  function actRow(a) {
    var open = S.open.has(a.id);
    var row = el("div", "act st-" + a.status + (open ? " open" : ""));
    row.appendChild(actHead(a.status, M.actLabel(a), open, function () { toggleOpen(a.id); }));
    if (open) row.appendChild(detailNode(a));
    return row;
  }

  function actsNode(g) {
    var sig = JSON.stringify([S.open.has(g.key), g.running, g.errors, g.acts.map(function (a) { return [a.id, a.status, a.ms, S.open.has(a.id)]; })]);
    var cached = S.nodes.get(g.key);
    if (cached && cached.sig === sig) return cached.el;
    var node;
    if (g.acts.length === 1) node = actRow(g.acts[0]);          // a lone operation: its row is the whole entry
    else {
      var open = S.open.has(g.key), tone = g.running ? "running" : g.errors ? "error" : "ok";
      node = el("div", "act group st-" + tone + (open ? " open" : ""));
      node.appendChild(actHead(tone, M.actGroupLabel(g), open, function () { toggleOpen(g.key); }));
      if (open) { var list = el("div", "act-list"); g.acts.forEach(function (a) { list.appendChild(actRow(a)); }); node.appendChild(list); }
    }
    S.nodes.set(g.key, { sig: sig, el: node });
    return node;
  }

  function keyOf(m) { return m.cid || m.id; }

  function bubbleNode(item) {
    var m = item.msg, key = keyOf(m);
    var sig = [m.text, m.state, item.groupStart, item.groupEnd, m.from, m.origin, (m.attachments || []).length].join("\u0001");
    var cached = S.nodes.get(key);
    if (cached && cached.sig === sig) return cached.el;
    var row = el("div", "row " + (m.from === "user" ? "out" : "in") + (item.groupStart ? " gs" : "") + (item.groupEnd ? " ge" : "") + (S.settled && !cached ? " enter" : ""));
    var b = el("div", "bubble" + (m.state === "failed" ? " failed" : ""));
    if (!(m.attachments && m.attachments.length && m.text === "(tệp đính kèm)")) b.appendChild(renderBlocks(m.text));
    if (m.attachments && m.attachments.length) {
      var fl = el("div", "files");
      m.attachments.forEach(function (a) { fl.appendChild(fileChip(a, false)); });
      b.appendChild(fl);
    }
    if (m.origin === "claude") {                 // a request typed in the Claude session, not in this panel
      var stack = el("div", "stack");
      stack.appendChild(el("div", "cap", "Từ phiên Claude"));
      stack.appendChild(b);
      row.appendChild(stack);
    } else row.appendChild(b);
    S.nodes.set(key, { sig: sig, el: row });
    return row;
  }

  function statusNode(m) {
    var label = m.state === "failed" ? (m.reason ? M.rejectLabel(m.reason) + ". " : "") + "Chạm để gửi lại" : M.stateLabel(m.state);
    if (!label) return null;
    var n = el("div", "status" + (m.state === "failed" ? " failed" : ""), label);
    if (m.state === "failed") { n.setAttribute("role", "button"); n.tabIndex = 0; n.addEventListener("click", function () { retry(m); }); }
    return n;
  }

  function emptyNode() {
    var s = M.presenceSummary(S.presence), box = el("div", "empty");
    if (s.tone === "none") {
      box.appendChild(el("h2", "", "Chưa có cuộc trò chuyện"));
      box.appendChild(el("p", "", "Chưa có phiên Claude nào nối với file này. Cứ nhắn trước: tin sẽ chờ đến khi có phiên."));
    } else if (s.tone === "many") {
      box.appendChild(el("h2", "", "Chọn phiên Claude"));
      box.appendChild(el("p", "", "Có " + s.count + " phiên đang mở. Chọn phiên sẽ trò chuyện về file này."));
      var cta = el("button", "cta", "Chọn phiên"); cta.type = "button"; cta.addEventListener("click", function () { openSheet("pick"); });
      box.appendChild(cta);
    } else {
      box.appendChild(el("h2", "", "Nhắn cho Claude"));
      box.appendChild(el("p", "", "Tin của bạn vào đúng phiên “" + s.title + "”, đang gắn với file này."));
    }
    return box;
  }

  function typingNode() {
    var row = el("div", "row in gs ge typing"), b = el("div", "bubble");
    b.appendChild(el("i")); b.appendChild(el("i")); b.appendChild(el("i"));
    row.appendChild(b);
    return row;
  }

  function render(forceBottom) {
    var thread = $("thread");
    var nearBottom = thread.scrollHeight - thread.scrollTop - thread.clientHeight < 90;
    var items = M.buildTimeline(S.msgs), lastUser = M.lastUserMessage(S.msgs), nodes = [];
    if (!items.length) nodes.push(emptyNode());
    items.forEach(function (it) {
      if (it.kind === "time") { nodes.push(el("div", "time", M.formatTime(it.ts))); return; }
      if (it.kind === "acts") { nodes.push(actsNode(it)); return; }
      nodes.push(bubbleNode(it));
      if (lastUser && it.msg === lastUser) { var st = statusNode(lastUser); if (st) nodes.push(st); }
    });
    if (M.shouldShowTyping(S.presence, S.msgs)) nodes.push(typingNode());
    var keepTop = thread.scrollTop;
    thread.replaceChildren.apply(thread, nodes);
    if (S.holdScroll) thread.scrollTop = keepTop;
    else if (forceBottom || nearBottom) thread.scrollTop = thread.scrollHeight;
  }

  function renderHeader() {
    var s = M.presenceSummary(S.presence);
    $("file").textContent = S.meta ? S.meta.fileName : "Đang chờ Figma…";
    $("partner-dot").className = "dot " + (s.tone === "idle" || s.tone === "busy" || s.tone === "many" ? s.tone : "");
    $("partner-text").textContent = s.tone === "none" || s.tone === "many" ? s.title : s.title + " · " + s.sub;
    var conn = $("conn");
    conn.className = "conn" + (S.conn.state === "connected" ? "" : S.conn.state === "rejected" || S.attempts > 10 ? " bad" : " warn");
    var banner = M.connectionBanner({ state: S.conn.state, attempts: S.attempts }), bn = $("banner");
    if (!banner) { bn.hidden = true; }
    else {
      bn.hidden = false; bn.className = "banner " + banner.tone; bn.textContent = banner.text;
      if (banner.action) {
        var b = el("button", "", banner.actionLabel); b.type = "button";
        b.addEventListener("click", function () { toMain({ type: "regen-session" }); S.conn = { state: "reconnecting", attempts: 0 }; });
        bn.appendChild(b);
      }
    }
    var hint = M.wakeHint(s, S.wake), hb = $("hintbar");
    if (!hint) hb.hidden = true;
    else {
      hb.hidden = false;
      $("hint-text").textContent = hint.text;
      var hbtn = $("hint-btn");
      hbtn.hidden = !hint.action; hbtn.textContent = hint.actionLabel || "";
    }
    var placeholder = s.tone === "none" ? "Nhắn cho Claude (tin sẽ chờ phiên)" : "Nhắn cho Claude";
    if ($("input").placeholder !== placeholder) $("input").placeholder = placeholder;
  }

  // ── sheets ────────────────────────────────────────────────────────────────
  function baseName(p) { return p ? String(p).replace(/[\\/]+$/, "").split(/[\\/]/).pop() : ""; }

  function renderPick() {
    var body = $("pick-body"), clients = (S.presence && S.presence.clients) || [];
    body.textContent = "";
    if (!clients.length) {
      body.appendChild(el("p", "hint", "Chưa có phiên Claude nào. Mở Claude trong thư mục dự án có UniFigma, rồi nhắn lại."));
      return;
    }
    clients.forEach(function (c) {
      var b = el("button", "item"); b.type = "button";
      var tone = c.status === "busy" ? "busy" : c.status === "idle" ? "idle" : "";
      b.appendChild(el("span", "dot " + tone));
      var main = el("span", "main");
      main.appendChild(el("span", "name", c.name || c.label));
      var meta = [c.status === "busy" ? "đang xử lý" : c.status === "idle" ? "rảnh" : "đã nối", baseName(c.cwd), c.channel ? "Channels bật" : "tin đến khi gọi tool"].filter(Boolean).join(" · ");
      main.appendChild(el("span", "meta", meta));
      b.appendChild(main);
      if (c.id === S.presence.targetId) { var tick = el("span", "tick"); tick.innerHTML = ICON_OK; b.appendChild(tick); }
      b.addEventListener("click", function () { sendToHub({ t: "chat.pick", clientId: c.id }); closeSheets(); });
      body.appendChild(b);
    });
    body.appendChild(el("p", "hint", "Chọn xong, các lệnh figma_* của phiên đó cũng chạy trên file này."));
  }

  function renderInfo() {
    $("n-write").textContent = S.counters.w; $("n-read").textContent = S.counters.r; $("n-err").textContent = S.counters.e;
    var st = { connected: "Đã kết nối", reconnecting: "Đang nối lại (" + S.attempts + ")", rejected: "Bị từ chối" }[S.conn.state] || S.conn.state;
    $("kv-state").textContent = st;
    $("kv-hub").textContent = S.hubVersion ? "v" + S.hubVersion + " · cổng 38451" : "chưa nối";
    $("kv-rtt").textContent = S.rtt === null ? "-" : S.rtt + " ms";
    $("kv-file").textContent = S.meta ? S.meta.sessionId : "-";
    var w = S.wake;
    $("wake-status").textContent = M.wakeStatusText(w);
    $("wake-note").textContent = !w ? "Chưa nhận được trạng thái từ hub."
      : w.error ? w.error
      : w.installed ? "Đã thêm 2 hook (SessionStart, Stop) vào " + w.settingsFile + ". Phiên Claude mở trước đó cần mở lại để áp dụng."
      : "Sẽ thêm 2 hook (SessionStart, Stop) vào " + w.settingsFile + " (có bản sao lưu, gỡ được). Nhờ đó tin gõ ở đây đánh thức được phiên Claude đang rảnh.";
    var wb = $("wake-btn");
    wb.hidden = !w;
    wb.textContent = !w ? "" : w.installed ? (S.wakeConfirm ? "Xác nhận tắt" : "Tắt") : (S.wakeConfirm ? "Xác nhận bật" : (w.partial ? "Sửa" : "Bật"));
  }

  function openSheet(name) {
    closeSheets();
    S.sheet = name;
    var sheet = $("sheet-" + name);
    if (name === "pick") renderPick(); else renderInfo();
    $("scrim").classList.add("show"); sheet.classList.add("show"); sheet.setAttribute("aria-hidden", "false");
  }
  function closeSheets() {
    S.sheet = null; S.wakeConfirm = false;
    $("scrim").classList.remove("show");
    ["pick", "info"].forEach(function (n) { var s = $("sheet-" + n); s.classList.remove("show"); s.setAttribute("aria-hidden", "true"); });
  }

  // ── composer ──────────────────────────────────────────────────────────────
  function autoGrow() { var i = $("input"); i.style.height = "auto"; i.style.height = Math.min(i.scrollHeight + 2, 112) + "px"; }
  function updateSend() { $("send").disabled = !M.canSend($("input").value, S.attach.length); }

  // ── attachments ───────────────────────────────────────────────────────────
  var ATTACH_OK = ["png", "jpg", "jpeg", "webp", "svg", "pdf", "txt", "md", "json", "html"], MAX_FILES = 4, MAX_BYTES = 5 * 1024 * 1024;
  S.attach = [];
  var ATTACH_MIN_PROTOCOL = 7, OLD_HUB_MSG = "Hub đang chạy bản cũ nên chưa nhận tệp. Mở lại phiên Claude để cập nhật hub.";
  function attachOk() { return !S.hubProtocol || S.hubProtocol >= ATTACH_MIN_PROTOCOL; }       // unknown yet: allow, the hub answers with a reason
  function updateAttachAvailability() {
    var ok = attachOk();
    ["attach", "attach-sel"].forEach(function (id) { var b = $(id); b.disabled = !ok; if (ok) b.classList.remove("off"); else b.classList.add("off"); if (!ok) b.title = OLD_HUB_MSG; });
    if (!ok) renderAttach(OLD_HUB_MSG);
  }
  function shortName(n) { n = String(n); return n.length <= 26 ? n : n.slice(0, 12) + "…" + n.slice(-11); }   // keeps the extension visible
  function fmtSize(n) { return n >= 1048576 ? (n / 1048576).toFixed(1) + " MB" : Math.max(1, Math.round(n / 1024)) + " KB"; }
  function extOf(name) { var p = String(name).split("."); return p.length > 1 ? p.pop().toLowerCase() : ""; }
  function fileChip(a, removable) {
    var c = el("div", "chip");
    if (a.preview) { var im = document.createElement("img"); im.src = a.preview; im.alt = ""; c.appendChild(im); }
    else c.appendChild(el("span", "ico", extOf(a.name).toUpperCase().slice(0, 4)));
    var nm = el("span", "nm", shortName(a.name)); nm.title = a.name; c.appendChild(nm); c.appendChild(el("span", "sz", fmtSize(a.size)));
    if (removable) {
      var x = el("button", "", "×"); x.type = "button"; x.setAttribute("aria-label", "Bỏ " + a.name);
      x.addEventListener("click", function () { S.attach = S.attach.filter(function (f) { return f !== a; }); renderAttach(); updateSend(); });
      c.appendChild(x);
    }
    return c;
  }
  function renderAttach(err) {
    var bar = $("attachbar"); bar.textContent = "";
    S.attach.forEach(function (a) { bar.appendChild(fileChip(a, true)); });
    if (err) bar.appendChild(el("div", "err", err));
    bar.hidden = !(S.attach.length || err);
    if (err) setTimeout(function () { if (!S.attach.length) renderAttach(); else bar.querySelectorAll(".err").forEach(function (n) { n.remove(); }); }, 4000);
  }
  function addBase64(name, type, size, b64, preview) {
    if (S.attach.length >= MAX_FILES) { renderAttach("Tối đa " + MAX_FILES + " tệp mỗi tin"); return; }
    S.attach.push({ name: name, type: type, size: size, data: b64, preview: preview || null });
    renderAttach(); updateSend();
  }
  function addFiles(list) {
    if (!attachOk()) { renderAttach(OLD_HUB_MSG); return; }
    Array.prototype.slice.call(list || []).forEach(function (file) {
      var ext = extOf(file.name || "dan." + (String(file.type).split("/")[1] || "png"));
      var name = file.name || ("anh-dan." + (ext || "png"));
      if (ATTACH_OK.indexOf(ext) < 0 && ATTACH_OK.indexOf(extOf(name)) < 0) { renderAttach("Loại tệp chưa hỗ trợ: " + name); return; }
      if (file.size > MAX_BYTES) { renderAttach(name + " quá lớn (tối đa 5 MB)"); return; }
      var r = new FileReader();
      r.onload = function () {
        var url = String(r.result), b64 = url.slice(url.indexOf(",") + 1);
        addBase64(name, file.type || "", file.size, b64, /^image\/(png|jpe?g|webp)/.test(file.type) ? url : null);
      };
      r.onerror = function () { renderAttach("Không đọc được " + name); };
      r.readAsDataURL(file);
    });
  }
  $("attach").addEventListener("click", function () { $("file-input").click(); });
  $("file-input").addEventListener("change", function (e) { addFiles(e.target.files); e.target.value = ""; });
  $("attach-sel").addEventListener("click", function () { if (!attachOk()) { renderAttach(OLD_HUB_MSG); return; } toMain({ type: "capture-selection" }); });
  $("input").addEventListener("paste", function (e) {
    var files = e.clipboardData && e.clipboardData.files;
    if (files && files.length) { e.preventDefault(); addFiles(files); }
  });
  var dragDepth = 0;
  document.addEventListener("dragenter", function (e) { if (e.dataTransfer && e.dataTransfer.types && Array.prototype.indexOf.call(e.dataTransfer.types, "Files") >= 0) { dragDepth++; document.documentElement.classList.add("dropping"); } });
  document.addEventListener("dragleave", function () { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) document.documentElement.classList.remove("dropping"); });
  document.addEventListener("dragover", function (e) { e.preventDefault(); });
  document.addEventListener("drop", function (e) { e.preventDefault(); dragDepth = 0; document.documentElement.classList.remove("dropping"); if (e.dataTransfer) addFiles(e.dataTransfer.files); });
  function draftKey() { return "ui:draft:" + (S.meta ? S.meta.sessionId : "x"); }
  function saveDraft(v) { clearTimeout(S.draftTimer); S.draftTimer = setTimeout(function () { toMain({ type: "storage-set", key: draftKey(), value: v === undefined ? $("input").value : v }); }, 400); }

  $("input").addEventListener("input", function () { autoGrow(); updateSend(); saveDraft(); });
  $("input").addEventListener("keydown", function (e) {
    // Vietnamese IME (Telex/VNI) uses Enter to commit a composition; do not send then.
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); sendMessage(); }
  });
  $("send").addEventListener("click", sendMessage);
  $("who").addEventListener("click", function () { openSheet("pick"); });
  $("info").addEventListener("click", function () { openSheet("info"); });
  $("scrim").addEventListener("click", closeSheets);
  $("hint-btn").addEventListener("click", function () { openSheet("info"); });
  $("wake-btn").addEventListener("click", function () {
    if (!S.wake) return;
    if (!S.wakeConfirm) { S.wakeConfirm = true; renderInfo(); return; }     // second tap confirms: it edits a settings file
    S.wakeConfirm = false;
    sendToHub({ t: S.wake.installed ? "wake.remove" : "wake.install" });
    renderInfo();
  });
  document.addEventListener("keydown", function (e) { if (e.key === "Escape") closeSheets(); });
  $("reconnect").addEventListener("click", function () { reconnect(); });

  // minimise: shrink the window to the top bar; the connection keeps running behind it
  $("minimize").addEventListener("click", function () {
    var app = $("app"), btn = $("minimize"), glyph = $("mini-glyph");
    if (!S.mini) {
      closeSheets();
      S.restore = { w: window.innerWidth, h: window.innerHeight };
      S.mini = true; app.classList.add("mini");
      toMain({ type: "mini", on: true });
      btn.setAttribute("aria-label", "Mở lại cửa sổ"); btn.title = "Mở lại";
      glyph.setAttribute("d", "M7 7h10v10H7z");
    } else {
      S.mini = false; app.classList.remove("mini");
      toMain({ type: "mini", on: false, width: S.restore && S.restore.w, height: S.restore && S.restore.h });
      btn.setAttribute("aria-label", "Thu nhỏ cửa sổ"); btn.title = "Thu nhỏ";
      glyph.setAttribute("d", "M6 17h12");
    }
  });

  // corner grip -> ask the main thread to resize the window
  (function () {
    var grip = $("grip"), start = null, raf = 0;
    grip.addEventListener("pointerdown", function (e) { grip.setPointerCapture(e.pointerId); start = { x: e.clientX, y: e.clientY, w: window.innerWidth, h: window.innerHeight }; });
    grip.addEventListener("pointermove", function (e) {
      if (!start || raf) return;
      var w = start.w + (e.clientX - start.x), h = start.h + (e.clientY - start.y);
      raf = requestAnimationFrame(function () { raf = 0; toMain({ type: "resize", width: w, height: h }); });
    });
    grip.addEventListener("pointerup", function () { start = null; });
  })();

  // ── main-thread messages ──────────────────────────────────────────────────
  window.onmessage = function (event) {
    var msg = event.data && event.data.pluginMessage;
    if (!msg) return;

    if (msg.type === "selection-image") {
      if (msg.error) renderAttach(msg.error);
      else addBase64(msg.name, "image/png", msg.size, msg.base64, "data:image/png;base64," + msg.base64);
      return;
    }

    if (msg.type === "session-info") {
      var first = !S.meta, idChanged = S.meta && S.meta.sessionId !== msg.sessionId;
      S.meta = msg;
      if (!msg.secret && !S.secretAsked && window.crypto && window.crypto.getRandomValues) { S.secretAsked = true; toMain({ type: "set-secret", secret: rand(48) }); }
      if (msg.secret) S.secretAsked = false;
      renderHeader();
      if (first) { addLog("Phiên " + msg.sessionId + " (" + msg.fileName + ")", ""); toMain({ type: "storage-get", key: draftKey() }); }
      if (idChanged) { S.msgs = []; S.nodes.clear(); render(true); reconnect(); }
      else if (msg.secret && (!S.ws || S.ws.readyState > 1) && S.conn.state !== "rejected") connect();
      else sendToHub({ t: "meta", fileName: S.meta.fileName, pages: S.meta.pages, currentPageId: S.meta.currentPageId });
      return;
    }
    if (msg.type === "storage") {
      if (msg.key === draftKey() && !S.draftLoaded) {
        S.draftLoaded = true;
        if (typeof msg.value === "string" && msg.value && !$("input").value) { $("input").value = msg.value; autoGrow(); updateSend(); }
      }
      return;
    }
    if (msg.type === "log") { addLog(msg.message, msg.level === "error" ? "err" : ""); return; }
    if (!msg.id) return;

    var isRead = READ_OPS.indexOf(msg.operation) >= 0;
    if (msg.success) { if (isRead) S.counters.r++; else S.counters.w++; addLog("ok " + msg.id.slice(-6), ""); }
    else { S.counters.e++; addLog("lỗi " + msg.id.slice(-6) + " " + msg.error, "err"); }
    sendToHub({ t: "res", id: msg.id, success: msg.success, data: msg.data !== undefined ? msg.data : null, error: msg.error });
    if (S.sheet === "info") renderInfo();
  };

  document.addEventListener("visibilitychange", function () {
    if (document.visibilityState !== "visible" || !S.meta) return;
    if (!S.ws || S.ws.readyState > 1) { S.attempts = 0; connect(); return; }
    if (Date.now() - S.lastFrameAt > ACK_TIMEOUT_MS) { addLog("Tỉnh dậy với kết nối cũ, nối lại", ""); reconnect(); }
  });
  window.addEventListener("online", function () { if (!S.ws || S.ws.readyState > 1) { S.attempts = 0; connect(); } });

  renderHeader();
  render(true);
  setTimeout(function () { S.settled = true; }, 400);    // animate only bubbles that arrive after the first paint
  toMain({ type: "ui-ready" });
})();
