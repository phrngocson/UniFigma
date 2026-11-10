// Pure logic for the panel chat. Plain script (no modules): it is inlined into ui.html
// and also imported by Node tests; both read the same global, ChatModel.
(function (root) {
  "use strict";

  var GAP_MS = 15 * 60 * 1000;     // a time stamp appears after this much silence
  var GROUP_MS = 2 * 60 * 1000;    // consecutive messages from one side group within this window

  var STATE_LABELS = {
    pending: "Đang gửi…",
    queued: "Chờ phiên Claude",
    sent: "Đã gửi",
    delivered: "Đã chuyển cho Claude",
    inbox: "Chờ phiên Claude nhận tin",
    working: "Claude đang xử lý",
    read: "Claude đã đọc",
    answered: "",
    failed: "Gửi lỗi. Chạm để gửi lại",
  };

  var REJECT_LABELS = {
    "too-long": "Tin quá dài (tối đa 8 KB)",
    "rate-limited": "Gửi quá nhanh, thử lại sau vài giây",
    "empty": "Tin trống",
    "no-secret": "Plugin chưa đăng ký với hub",
    "client-gone": "Phiên Claude đã rời",
    "expired": "Tin chờ quá lâu nên chưa gửi",
    "bad-request": "Yêu cầu không hợp lệ",
    "too-many-files": "Tối đa 4 tệp mỗi tin",
    "file-too-big": "Tệp quá lớn (tối đa 5 MB mỗi tệp)",
    "bad-file-type": "Loại tệp chưa được hỗ trợ",
    "bad-file": "Tệp không hợp lệ hoặc hỏng",
    "attach-failed": "Không lưu được tệp đính kèm",
  };

  function stateLabel(state) { return Object.prototype.hasOwnProperty.call(STATE_LABELS, state) ? STATE_LABELS[state] : ""; }
  function rejectLabel(reason) { return REJECT_LABELS[reason] || "Gửi lỗi"; }

  function pad2(n) { return n < 10 ? "0" + n : String(n); }

  function formatTime(ts, nowTs) {
    var d = new Date(ts), n = new Date(nowTs === undefined ? Date.now() : nowTs);
    var hm = pad2(d.getHours()) + ":" + pad2(d.getMinutes());
    var startOf = function (x) { return new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime(); };
    var dayDiff = Math.round((startOf(n) - startOf(d)) / 86400000);
    if (dayDiff === 0) return hm;
    if (dayDiff === 1) return "Hôm qua " + hm;
    return d.getDate() + "/" + (d.getMonth() + 1) + " " + hm;
  }

  // Messages -> flat list of "time" and "bubble" items, with grouping flags for the corner radii.
  function groupMessages(msgs) {
    var items = [], prev = null, prevBubble = null;
    for (var i = 0; i < msgs.length; i++) {
      var m = msgs[i], timeAdded = false;
      if (!prev || m.ts - prev.ts > GAP_MS) { items.push({ kind: "time", ts: m.ts }); timeAdded = true; }
      var same = !!prev && !timeAdded && prev.from === m.from && m.ts - prev.ts <= GROUP_MS;
      var item = { kind: "bubble", msg: m, groupStart: !same, groupEnd: true };
      if (same && prevBubble) prevBubble.groupEnd = false;
      items.push(item);
      prev = m; prevBubble = item;
    }
    return items;
  }

  function lastUserMessage(msgs) {
    for (var i = msgs.length - 1; i >= 0; i--) if (msgs[i].from === "user") return msgs[i];
    return null;
  }

  // ── inline + block markdown (minimal, safe: the UI builds DOM nodes, never HTML) ──
  var INLINE_RE = /(\*\*[^*\n]+\*\*)|(`[^`\n]+`)|(https?:\/\/[^\s<>"')\]]+)/g;

  function parseInline(text) {
    var out = [], last = 0, m;
    INLINE_RE.lastIndex = 0;
    while ((m = INLINE_RE.exec(text)) !== null) {
      if (m.index > last) out.push({ t: "text", v: text.slice(last, m.index) });
      if (m[1]) out.push({ t: "bold", v: m[1].slice(2, -2) });
      else if (m[2]) out.push({ t: "code", v: m[2].slice(1, -1) });
      else out.push({ t: "link", v: m[3], href: m[3] });
      last = INLINE_RE.lastIndex;
    }
    if (last < text.length) out.push({ t: "text", v: text.slice(last) });
    return out;
  }

  function parseMarkdown(text) {
    var lines = String(text).replace(/\r\n/g, "\n").split("\n");
    var blocks = [], para = [], list = null, i = 0;
    function flushPara() { if (para.length) { blocks.push({ type: "p", inline: parseInline(para.join("\n")) }); para = []; } }
    function flushList() { if (list) { blocks.push(list); list = null; } }
    while (i < lines.length) {
      var line = lines[i];
      var fence = /^```\s*([\w-]*)\s*$/.exec(line);
      if (fence) {
        flushPara(); flushList();
        var code = [];
        i++;
        while (i < lines.length && !/^```\s*$/.test(lines[i])) { code.push(lines[i]); i++; }
        blocks.push({ type: "code", lang: fence[1] || "", text: code.join("\n") });
        i++;
        continue;
      }
      var ul = /^\s*[-*]\s+(.*)$/.exec(line), ol = /^\s*\d+[.)]\s+(.*)$/.exec(line);
      if (ul || ol) {
        flushPara();
        var kind = ul ? "ul" : "ol";
        if (!list || list.type !== kind) { flushList(); list = { type: kind, items: [] }; }
        list.items.push(parseInline((ul || ol)[1]));
        i++;
        continue;
      }
      if (/^\s*$/.test(line)) { flushPara(); flushList(); i++; continue; }
      var head = /^#{1,6}\s+(.*)$/.exec(line);
      if (head) { flushPara(); flushList(); blocks.push({ type: "p", inline: [{ t: "bold", v: head[1] }] }); i++; continue; }
      flushList();
      para.push(line);
      i++;
    }
    flushPara(); flushList();
    return blocks;
  }

  // ── presence -> what the header shows ──
  function presenceSummary(presence) {
    var clients = (presence && presence.clients) || [];
    if (!clients.length) return { tone: "none", title: "Chưa có phiên Claude", sub: "Tin sẽ chờ đến khi có phiên", target: null, count: 0 };
    var target = null;
    for (var i = 0; i < clients.length; i++) if (clients[i].id === presence.targetId) target = clients[i];
    if (!target) return { tone: "many", title: "Chọn phiên Claude", sub: clients.length + " phiên đang mở", target: null, count: clients.length };
    var name = target.name || target.label || "Claude";
    var sub = target.status === "busy" ? "đang xử lý" : target.status === "idle" ? "rảnh" : "đã nối";
    // How a panel message reaches this session: pushed (Channels), by a waiting hook (wake), or only
    // when Claude next touches Figma (tool).
    var how = target.channel ? "channel" : target.wake ? "wake" : "tool";
    return { tone: target.status === "busy" ? "busy" : "idle", title: name, sub: sub, target: target, count: clients.length, how: how };
  }

  // A one-line hint above the composer, only when a message would sit and wait.
  function wakeHint(summary, wake) {
    if (!summary.target || summary.how !== "tool" || summary.target.status === "busy" || !wake) return null;
    if (wake.partial) return { text: "Phần nhận tin tự động cài dở dang.", action: "open-wake", actionLabel: "Sửa" };
    if (wake.installed) return { text: "Claude đang rảnh nhưng chưa nhận được tin tự động (phiên mở trước khi bật). Tin sẽ tới khi Claude làm việc với Figma lần sau; muốn nhận ngay, mở lại phiên Claude.", action: null };
    return { text: "Phiên đang rảnh nên chưa nhận tin ngay.", action: "open-wake", actionLabel: "Bật nhận tin tự động" };
  }

  function wakeStatusText(wake) {
    if (!wake) return "-";
    if (wake.error) return "Lỗi";
    if (wake.partial) return "Cài dở dang";
    if (!wake.installed) return "Chưa bật";
    return wake.verified ? "Đã bật, đã xác nhận" : "Đã bật, chưa xác nhận";
  }

  // Typing dots: partner is busy and there is something it has not answered yet.
  function shouldShowTyping(presence, msgs) {
    var s = presenceSummary(presence);
    if (!s.target || s.target.status !== "busy") return false;
    for (var i = msgs.length - 1; i >= 0; i--) {
      var m = msgs[i];
      if (m.from === "claude") return false;
      if (m.from === "user" && m.state && m.state !== "failed" && m.state !== "answered" && m.state !== "queued") return true;
    }
    return false;
  }

  function connectionBanner(conn) {
    if (conn.state === "connected") return null;
    if (conn.state === "rejected") return { tone: "bad", text: "Hub từ chối: định danh file không khớp.", action: "regen", actionLabel: "Đặt lại định danh" };
    if (conn.attempts > 10) return { tone: "bad", text: "Hub chưa chạy. Mở một phiên Claude có UniFigma." };
    return { tone: "warn", text: "Đang nối lại…" };
  }

  // ── activity: operations Claude sent to this file ──
  var CHAIN_GAP_MS = 45 * 1000;     // a quiet spell this long starts a new chain of operations

  function fmtMs(ms) {
    if (typeof ms !== "number") return "";
    if (ms < 1000) return ms + " ms";
    return (Math.round(ms / 100) / 10).toString().replace(".", ",") + " giây";
  }

  function actText(a) { return a.title + (a.summary ? " " + a.summary : ""); }

  // One operation, as a person reads it (no ids, no codes).
  function actLabel(a) {
    if (a.status === "running") return "Đang gửi lệnh tới Figma · " + actText(a);
    if (a.status === "error") return "Lệnh lỗi · " + actText(a);
    if (a.status === "lost") return "Mất kết nối khi đang gửi · " + actText(a);
    return "Đã gửi lệnh tới Figma · " + actText(a);
  }

  // A chain of operations (collapsed): "Đã dùng UniFigma · 7 lệnh · 2,4 giây".
  function actGroupLabel(g) {
    var n = g.acts.length;
    if (n === 1) return actLabel(g.acts[0]);
    var ms = g.acts.reduce(function (s, a) { return s + (a.ms || 0); }, 0);
    var tail = (g.errors ? " · " + g.errors + " lỗi" : "") + (!g.running && ms >= 1000 ? " · " + fmtMs(ms) : "");
    if (g.running) return "Đang gửi lệnh tới Figma · " + n + " lệnh" + tail;
    return "Đã dùng UniFigma · " + n + " lệnh" + tail;
  }

  // Conversation and activity interleaved by time -> what the thread draws.
  // Bubbles group only with adjacent bubbles; consecutive operations fold into one chain.
  function buildTimeline(items) {
    var out = [], prevTs = null, lastBubble = null, chain = null, lastBubbleMsg = null;
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      if (prevTs === null || it.ts - prevTs > GAP_MS) { out.push({ kind: "time", ts: it.ts }); lastBubble = null; chain = null; lastBubbleMsg = null; }
      if (it.kind === "act") {
        if (!chain || it.ts - chain.lastTs > CHAIN_GAP_MS) {
          chain = { kind: "acts", key: "g:" + it.id, acts: [], running: false, errors: 0, lastTs: it.ts };
          out.push(chain);
        }
        chain.acts.push(it); chain.lastTs = it.ts;
        lastBubble = null; lastBubbleMsg = null;
      } else {
        var same = !!lastBubbleMsg && lastBubbleMsg.from === it.from && it.ts - lastBubbleMsg.ts <= GROUP_MS;
        var b = { kind: "bubble", msg: it, groupStart: !same, groupEnd: true };
        if (same && lastBubble) lastBubble.groupEnd = false;
        out.push(b);
        lastBubble = b; lastBubbleMsg = it; chain = null;
      }
      prevTs = it.ts;
    }
    out.forEach(function (e) {
      if (e.kind !== "acts") return;
      e.running = e.acts.some(function (a) { return a.status === "running"; });
      e.errors = e.acts.filter(function (a) { return a.status === "error" || a.status === "lost"; }).length;
    });
    return out;
  }

  function applyPatch(list, id, fields) {
    for (var i = 0; i < list.length; i++) if (list[i].id === id) { list[i] = Object.assign({}, list[i], fields); break; }
    return list;
  }

  function canSend(text, attachCount) { return (typeof text === "string" && text.trim().length > 0) || (attachCount > 0); }

  function mergeMessage(list, incoming) {
    // Replace an optimistic local message (same cid) or a known id; otherwise append in time order.
    for (var i = 0; i < list.length; i++) {
      if ((incoming.cid && list[i].cid === incoming.cid) || (incoming.id && list[i].id === incoming.id)) {
        list[i] = Object.assign({}, list[i], incoming);
        return list;
      }
    }
    list.push(Object.assign({}, incoming));
    list.sort(function (a, b) { return a.ts - b.ts; });
    return list;
  }

  root.ChatModel = {
    stateLabel: stateLabel, rejectLabel: rejectLabel, formatTime: formatTime, groupMessages: groupMessages,
    lastUserMessage: lastUserMessage, parseInline: parseInline, parseMarkdown: parseMarkdown,
    presenceSummary: presenceSummary, shouldShowTyping: shouldShowTyping, connectionBanner: connectionBanner,
    canSend: canSend, mergeMessage: mergeMessage,
    wakeHint: wakeHint, wakeStatusText: wakeStatusText,
    fmtMs: fmtMs, actLabel: actLabel, actGroupLabel: actGroupLabel, buildTimeline: buildTimeline, applyPatch: applyPatch,
  };
})(typeof globalThis !== "undefined" ? globalThis : this);
