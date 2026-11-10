#!/usr/bin/env node
// Panel chat model: grouping, labels, safe markdown, presence summary.
// Run: node scripts/test-chat-model.mjs
await import("../src/ui/chat-model.js");
const M = globalThis.ChatModel;

let passed = 0, failed = 0;
const assert = (label, ok, detail = "") => {
  if (ok) { console.log("  ✓", label); passed++; } else { console.error("  ✗", label, detail ? "— " + detail : ""); failed++; }
};
const T0 = new Date(2026, 10, 10, 14, 0, 0).getTime();
const min = 60000;

console.log("\n# Grouping");
{
  const msgs = [
    { id: "m1", from: "user", ts: T0, text: "a" }, { id: "m2", from: "user", ts: T0 + 30000, text: "b" },
    { id: "m3", from: "claude", ts: T0 + 40000, text: "c" }, { id: "m4", from: "user", ts: T0 + 20 * min, text: "d" },
  ];
  const items = M.groupMessages(msgs);
  const bubbles = items.filter(i => i.kind === "bubble");
  assert("time stamp before the first message and after a 15+ minute gap", items.filter(i => i.kind === "time").length === 2);
  assert("two quick messages from one side group together", bubbles[0].groupEnd === false && bubbles[1].groupStart === false && bubbles[1].groupEnd === true);
  assert("a different sender starts a new group", bubbles[2].groupStart === true);
  assert("after a gap the same sender starts a new group", bubbles[3].groupStart === true);
  assert("last user message found", M.lastUserMessage(msgs).id === "m4");
}

console.log("\n# Labels and time");
assert("known state labels in Vietnamese", M.stateLabel("sent") === "Đã gửi" && M.stateLabel("queued") === "Chờ phiên Claude");
assert("answered has no label", M.stateLabel("answered") === "");
assert("unknown state -> empty, not 'undefined'", M.stateLabel("???") === "");
assert("reject reason mapped, unknown falls back", M.rejectLabel("rate-limited").startsWith("Gửi quá nhanh") && M.rejectLabel("weird") === "Gửi lỗi");
assert("same day shows HH:mm", M.formatTime(T0, T0 + 3 * 3600000) === "14:00");
assert("previous day", M.formatTime(T0, T0 + 24 * 3600000) === "Hôm qua 14:00");
assert("older date", M.formatTime(T0, T0 + 5 * 24 * 3600000) === "10/11 14:00");

console.log("\n# Markdown (never produces HTML)");
{
  const b = M.parseMarkdown("Xong **nut** `Login`.\n\n- mot\n- hai\n\n```js\nconst a = 1;\n```\nhttps://example.com/x");
  assert("paragraph, list, fenced code, link blocks", b.map(x => x.type).join(",") === "p,ul,code,p", b.map(x => x.type).join(","));
  assert("inline bold and code tokens", b[0].inline.some(t => t.t === "bold" && t.v === "nut") && b[0].inline.some(t => t.t === "code" && t.v === "Login"));
  assert("list items parsed", b[1].items.length === 2);
  assert("code keeps text and language", b[2].lang === "js" && b[2].text === "const a = 1;");
  assert("bare https link recognised", b[3].inline.some(t => t.t === "link" && t.href === "https://example.com/x"));
  const evil = M.parseMarkdown('<img src=x onerror=alert(1)> [x](javascript:alert(1)) javascript:alert(2)');
  const flat = JSON.stringify(evil);
  assert("HTML stays plain text tokens", evil[0].inline.every(t => t.t === "text" || t.t === "bold" || t.t === "code"), flat);
  assert("javascript: is never turned into a link", !/"t":"link"/.test(flat), flat);
  const unclosed = M.parseMarkdown("```\nno end");
  assert("unclosed fence does not hang or throw", unclosed.length === 1 && unclosed[0].type === "code");
  assert("ordered list", M.parseMarkdown("1. a\n2. b")[0].type === "ol");
  assert("heading becomes a bold paragraph", M.parseMarkdown("## Tieu de")[0].inline[0].t === "bold");
}

console.log("\n# Presence");
{
  const none = M.presenceSummary({ clients: [], targetId: null });
  assert("no sessions", none.tone === "none" && none.title === "Chưa có phiên Claude");
  const many = M.presenceSummary({ clients: [{ id: "a" }, { id: "b" }], targetId: null });
  assert("several sessions and none chosen", many.tone === "many" && many.count === 2);
  const idle = M.presenceSummary({ clients: [{ id: "a", name: "Phien A", status: "idle", channel: true }], targetId: "a" });
  assert("target idle with channel", idle.tone === "idle" && idle.title === "Phien A" && idle.sub === "rảnh");
  const busy = M.presenceSummary({ clients: [{ id: "a", label: "mcp-1", status: "busy", channel: false }], targetId: "a" });
  assert("busy session: header says so, in plain words, no jargon", busy.tone === "busy" && busy.sub === "đang xử lý" && busy.title === "mcp-1");
  assert("how a message reaches the session is derived, not shown in the header", idle.how === "channel" && busy.how === "tool" && M.presenceSummary({ clients: [{ id: "a", wake: true }], targetId: "a" }).how === "wake");
  const idleNoWake = M.presenceSummary({ clients: [{ id: "a", name: "A", status: "idle", channel: false, wake: false }], targetId: "a" });
  const off = { installed: false, partial: false, verified: false };
  const hint = M.wakeHint(idleNoWake, off);
  assert("idle session that cannot be woken: one hint with a button to fix it", hint && /rảnh/.test(hint.text) && hint.action === "open-wake" && /Bật/.test(hint.actionLabel), JSON.stringify(hint));
  assert("no hint while the session is busy (it picks messages up by itself)", M.wakeHint(M.presenceSummary({ clients: [{ id: "a", status: "busy" }], targetId: "a" }), off) === null);
  assert("no hint when Channels is on or a hook is armed", M.wakeHint(idle, off) === null && M.wakeHint(M.presenceSummary({ clients: [{ id: "a", status: "idle", wake: true }], targetId: "a" }), off) === null);
  assert("no hint before the hub has told us the hook state", M.wakeHint(idleNoWake, null) === null);
  assert("hook installed but this session started earlier: says to reopen, no button", (h => h && /mở lại/i.test(h.text) && h.action === null)(M.wakeHint(idleNoWake, { installed: true, partial: false, verified: false })));
  assert("half-installed hook offers a repair", M.wakeHint(idleNoWake, { installed: false, partial: true }).actionLabel === "Sửa");
  assert("status text for each hook state", M.wakeStatusText(off) === "Chưa bật" && M.wakeStatusText({ installed: true, verified: false }) === "Đã bật, chưa xác nhận" && M.wakeStatusText({ installed: true, verified: true }) === "Đã bật, đã xác nhận" && M.wakeStatusText({ partial: true }) === "Cài dở dang" && M.wakeStatusText(null) === "-" && M.wakeStatusText({ error: "x" }) === "Lỗi");
  const pres = { clients: [{ id: "a", status: "busy" }], targetId: "a" };
  assert("typing dots while busy with an unanswered message", M.shouldShowTyping(pres, [{ from: "user", state: "working" }]) === true);
  assert("no typing dots once Claude has replied", M.shouldShowTyping(pres, [{ from: "user", state: "answered" }, { from: "claude" }]) === false);
  assert("no typing dots when idle", M.shouldShowTyping({ clients: [{ id: "a", status: "idle" }], targetId: "a" }, [{ from: "user", state: "working" }]) === false);
}

console.log("\n# Activity rows");
{
  const act = (id, ts, status, over = {}) => ({ id, kind: "act", ts, op: "create", title: "Tạo", summary: 'FRAME "Card"', status, ms: 90, detail: { in: "{}", out: "{}" }, ...over });
  assert("one finished operation reads as a sentence, no codes", M.actLabel(act("a1", T0, "ok")) === 'Đã gửi lệnh tới Figma · Tạo FRAME "Card"');
  assert("running", M.actLabel(act("a1", T0, "running")).startsWith("Đang gửi lệnh tới Figma"));
  assert("error", M.actLabel(act("a1", T0, "error")).startsWith("Lệnh lỗi"));
  assert("lost (hub died mid-way) is said plainly", M.actLabel(act("a1", T0, "lost")).startsWith("Mất kết nối"));
  assert("label never shows an id", !/a1/.test(M.actLabel(act("a1", T0, "ok"))));
  assert("durations are human", M.fmtMs(90) === "90 ms" && M.fmtMs(1900) === "1,9 giây" && M.fmtMs(undefined) === "");

  const items = [
    { id: "m1", from: "user", ts: T0, text: "lam di" },
    act("a1", T0 + 2000, "ok"), act("a2", T0 + 4000, "ok", { op: "modify", title: "Sửa", summary: "12:42" }), act("a3", T0 + 6000, "error", { ms: 40 }),
    { id: "m2", from: "claude", ts: T0 + 9000, text: "xong" },
    { id: "m3", from: "claude", ts: T0 + 12000, text: "them" },
  ];
  const tl = M.buildTimeline(items);
  assert("prompt, one folded chain, final message", tl.map(e => e.kind).join(",") === "time,bubble,acts,bubble,bubble", tl.map(e => e.kind).join(","));
  const chain = tl.find(e => e.kind === "acts");
  assert("the chain holds its three operations and counts the failure", chain.acts.length === 3 && chain.errors === 1 && chain.running === false);
  assert("chain header: how many, how many failed", M.actGroupLabel(chain) === "Đã dùng UniFigma · 3 lệnh · 1 lỗi", M.actGroupLabel(chain));
  assert("a single operation's header is the operation itself", M.actGroupLabel({ acts: [act("a1", T0, "ok")], errors: 0, running: false }) === 'Đã gửi lệnh tới Figma · Tạo FRAME "Card"');
  const bubbles = tl.filter(e => e.kind === "bubble");
  assert("bubbles on either side of a chain do not group across it", bubbles[0].groupEnd === true && bubbles[1].groupStart === true);
  assert("two claude messages in a row still group", bubbles[1].groupEnd === false && bubbles[2].groupStart === false);
  const running = M.buildTimeline([act("a1", T0, "ok"), act("a2", T0 + 1000, "running")]);
  assert("a running operation marks the whole chain running", running[1].running === true && /^Đang gửi lệnh tới Figma · 2 lệnh/.test(M.actGroupLabel(running[1])));
  const gap = M.buildTimeline([act("a1", T0, "ok"), act("a2", T0 + 60000, "ok")]);
  assert("a quiet minute starts a new chain", gap.filter(e => e.kind === "acts").length === 2);
  assert("patching an operation updates it in place", (() => { let l = [act("a1", T0, "running")]; l = M.applyPatch(l, "a1", { status: "ok", ms: 120 }); return l[0].status === "ok" && l[0].ms === 120 && l.length === 1; })());
  assert("empty input -> empty timeline", M.buildTimeline([]).length === 0);
}

console.log("\n# Connection and sending");
assert("connected -> no banner", M.connectionBanner({ state: "connected", attempts: 0 }) === null);
assert("reconnecting banner", M.connectionBanner({ state: "reconnecting", attempts: 2 }).tone === "warn");
assert("hub down for long -> red", M.connectionBanner({ state: "reconnecting", attempts: 11 }).tone === "bad");
assert("rejected offers to reset identity", M.connectionBanner({ state: "rejected", attempts: 0 }).action === "regen");
assert("blank text cannot be sent", M.canSend("   \n") === false && M.canSend(" a ") === true && M.canSend(null) === false);
{
  let list = [{ cid: "c1", id: "local-c1", from: "user", ts: 5, text: "x", state: "pending" }];
  list = M.mergeMessage(list, { id: "m1", cid: "c1", from: "user", ts: 6, text: "x", state: "sent" });
  assert("hub echo replaces the optimistic message (no duplicate)", list.length === 1 && list[0].id === "m1" && list[0].state === "sent");
  list = M.mergeMessage(list, { id: "m0", from: "claude", ts: 1, text: "hi" });
  assert("new messages are kept in time order", list[0].id === "m0" && list.length === 2);
}

console.log(`\n${passed + failed} tests: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
