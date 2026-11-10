#!/usr/bin/env node
// Smoke test for the built panel UI (plugin/ui.html) without a browser: run its inline script
// against a permissive fake DOM and drive the hub and main-thread protocols. It cannot judge
// looks, but it catches ReferenceErrors / TypeErrors on every path (an undeclared variable once
// shipped and silently kept the plugin from ever connecting).
// Run: npm run build:plugin && node scripts/test-ui-smoke.mjs
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
let passed = 0, failed = 0;
const assert = (label, ok, detail = "") => {
  if (ok) { console.log("  ✓", label); passed++; } else { console.error("  ✗", label, detail ? "— " + detail : ""); failed++; }
};
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

const html = readFileSync(process.env.UI_HTML || join(ROOT, "plugin", "ui.html"), "utf8");   // UI_HTML: used to prove the test catches a planted bug
const script = html.slice(html.indexOf("<script>") + 8, html.lastIndexOf("</script>"));

// A DOM element that accepts anything. Reading text content back is enough for our assertions.
function fakeEl(tag = "div") {
  const store = { tag, children: [], text: "", classes: new Set(), attrs: {}, listeners: {}, style: {}, value: "" };
  const target = function () {};
  const proxy = new Proxy(target, {
    get(_, key) {
      if (key === "__store") return store;
      if (key === "classList") return { add: (c) => store.classes.add(c), remove: (c) => store.classes.delete(c), contains: (c) => store.classes.has(c) };
      if (key === "style") return store.style;
      if (key === "children" || key === "childNodes") return store.children;
      if (key === "textContent") return store.text + store.children.map(c => (c && c.__store ? c.__store.text : "")).join("");
      if (key === "className") return store.className || "";
      if (key === "value") return store.value;
      if (key === "scrollHeight" || key === "scrollTop" || key === "clientHeight") return 0;
      if (key === "appendChild") return (c) => { store.children.push(c); return c; };
      if (key === "replaceChildren") return (...c) => { store.children = c; };
      if (key === "addEventListener") return (ev, fn) => { (store.listeners[ev] = store.listeners[ev] || []).push(fn); };
      if (key === "removeChild") return (c) => c;
      if (key === "setAttribute") return (k, v) => { store.attrs[k] = v; };
      if (key === "__fire") return (ev, arg) => (store.listeners[ev] || []).forEach(fn => fn(arg || { preventDefault() {}, key: "", pointerId: 1 }));
      if (key === Symbol.toPrimitive) return () => "";
      return store[key] !== undefined ? store[key] : (() => proxy);
    },
    set(_, key, val) { if (key === "textContent") { store.text = String(val); store.children = []; } else if (key === "innerHTML") { store.children = []; store.text = ""; } else store[key] = val; return true; },
  });
  return proxy;
}

const byId = new Map();
const posted = [];           // messages the UI sent to the main thread
const sockets = [];
class FakeWS {
  constructor(url) { this.url = url; this.readyState = 0; this.sent = []; sockets.push(this); setTimeout(() => { this.readyState = 1; this.onopen && this.onopen({}); }, 5); }
  send(d) { this.sent.push(JSON.parse(d)); }
  close() { this.readyState = 3; this.onclose && this.onclose({}); }
  hub(obj) { this.onmessage && this.onmessage({ data: JSON.stringify(obj) }); }
}
const errors = [];
const doc = {
  documentElement: fakeEl("html"), body: fakeEl("body"), visibilityState: "visible",
  getElementById: (id) => { if (!byId.has(id)) byId.set(id, fakeEl(id)); return byId.get(id); },
  createElement: (t) => fakeEl(t), createTextNode: (v) => ({ __store: { text: String(v) } }),
  createDocumentFragment: () => fakeEl("frag"), addEventListener: () => {}, execCommand: () => true,
};
// In a browser window === globalThis; keep that so chat-model.js (which writes to globalThis) reaches ui.js.
const ctx = vm.createContext({
  document: doc, parent: { postMessage: (m) => posted.push(m.pluginMessage) },
  location: { search: "" }, navigator: {}, WebSocket: FakeWS, console,
  crypto: { getRandomValues: (a) => { for (let i = 0; i < a.length; i++) a[i] = (i * 37 + 11) % 256; return a; } },
  innerWidth: 380, innerHeight: 600, open: () => {}, addEventListener: () => {},
  setTimeout, clearTimeout, setInterval, clearInterval, requestAnimationFrame: (f) => setTimeout(f, 0),
  Uint8Array, Date, Math, JSON, Object, Array, Map, Set, Promise, Error, String, Number, RegExp, URLSearchParams,
});
ctx.window = ctx;
const win = ctx;

console.log("\n# Loads and starts");
try { vm.runInContext(script, ctx, { filename: "ui.html(inline)" }); assert("inline script runs without throwing", true); }
catch (e) { assert("inline script runs without throwing", false, e.stack); }
assert("tells the main thread it is ready", posted.some(m => m.type === "ui-ready"));

const main = (obj) => { try { win.onmessage({ data: { pluginMessage: obj } }); return true; } catch (e) { errors.push(e); return false; } };
const info = (secret) => ({ type: "session-info", sessionId: "s-test", secret, fileName: "Demo", pages: [{ id: "0:1", name: "Page 1" }], currentPageId: "0:1", editorType: "figma" });

console.log("\n# Identity handshake");
assert("session-info without a secret is handled", main(info("")));
const setSecret = posted.find(m => m.type === "set-secret");
assert("UI generates a secret and asks main to store it", setSecret && setSecret.secret.length === 48, JSON.stringify(setSecret));
assert("does not connect before it has a secret", sockets.length === 0);
assert("session-info with the secret is handled", main(info(setSecret.secret)));
await sleep(30);
assert("connects to the hub once the secret exists", sockets.length === 1 && sockets[0].url === "ws://localhost:38451/plugin");
const hello = sockets[0].sent.find(m => m.t === "hello");
assert("hello carries sessionId, instance, secret, pages", hello && hello.sessionId === "s-test" && typeof hello.instance === "string" && hello.instance.length > 0 && hello.secret === setSecret.secret && hello.pages.length === 1, JSON.stringify(hello));

console.log("\n# Hub messages");
const ws = sockets[0];
const hubOk = (obj) => { try { ws.hub(obj); return true; } catch (e) { errors.push(e); return false; } };
assert("welcome", hubOk({ t: "welcome", version: "2.6.0", sessions: 1 }));
assert("welcome from an old hub (protocol 6) turns attachments off with a reason", hubOk({ t: "welcome", version: "3.5.0", protocol: 6 }) && doc.getElementById("attach").disabled === true && doc.getElementById("attach-sel").disabled === true && /bản cũ/.test(doc.getElementById("attachbar").children.map(c => c.textContent || "").join(" ") + (doc.getElementById("attachbar").textContent || "")));
assert("welcome from a current hub (protocol 7) turns them back on", hubOk({ t: "welcome", version: "3.6.0", protocol: 7 }) && doc.getElementById("attach").disabled === false);
assert("presence with one idle session", hubOk({ t: "presence", targetId: "c1", clients: [{ id: "c1", label: "mcp-1", name: "Phien A", status: "idle", channel: true, cwd: "D:\\x" }] }));
assert("history with markdown and a code fence", hubOk({ t: "chat.history", messages: [
  { id: "m1", from: "user", ts: Date.now() - 60000, text: "hi", state: "answered" },
  { id: "m2", from: "claude", ts: Date.now() - 50000, text: "**xong**\n\n- a\n- b\n\n```js\nlet x = 1\n```\nhttps://example.com", state: null },
] }));
assert("new message from claude", hubOk({ t: "chat.msg", msg: { id: "m3", from: "claude", ts: Date.now(), text: "tiếp", state: null } }));
assert("state change", hubOk({ t: "chat.state", id: "m1", state: "read" }));
assert("rejection", hubOk({ t: "chat.reject", cid: "nope", reason: "too-long" }));
assert("busy presence (typing dots path)", hubOk({ t: "presence", targetId: "c1", clients: [{ id: "c1", label: "mcp-1", status: "busy" }] }));
assert("heartbeat ack", hubOk({ t: "hb-ack", ts: Date.now() - 3 }));
assert("an op is forwarded to the main thread", (hubOk({ t: "op", id: "op-1", operation: "get_metadata", params: {}, page: "0:1" }), posted.some(m => m.id === "op-1" && m.operation === "get_metadata")));
assert("conflict asks main for a new id", (hubOk({ t: "conflict" }), posted.some(m => m.type === "regen-session")));

console.log("\n# Operation rows");
{
  const a = (id, status, op = "create") => ({ id, kind: "act", ts: Date.now() + (id === "a1" ? 0 : 500), op, title: "Tạo", summary: 'FRAME "Card"', status, ms: status === "running" ? undefined : 90, client: "Phien A", page: "0:1", detail: { in: '{ "type": "FRAME" }', out: status === "running" ? "" : '{ "id": "1:2" }' } });
  assert("a running operation row", hubOk({ t: "chat.msg", msg: a("a1", "running") }));
  assert("it finishes via a patch", hubOk({ t: "chat.patch", id: "a1", fields: { status: "ok", ms: 120, detail: { in: '{ "type": "FRAME" }', out: '{ "id": "1:2" }' } } }));
  assert("a second operation joins the chain", hubOk({ t: "chat.msg", msg: a("a2", "error", "modify") }));
  const thread = doc.getElementById("thread").__store.children;
  const group = thread.find(n => n && n.__store && /(^| )act( |$)/.test(String(n.__store.className || "")) && /group/.test(String(n.__store.className)));
  assert("the chain renders as one collapsed row", !!group, thread.map(n => n && n.__store && n.__store.className).join("|"));
  const headText = (n) => n.__store.children[0].__store.children.map(c => c.textContent).join(" ");
  assert("its header says how many and how many failed, with no ids", /Đã dùng UniFigma · 2 lệnh · 1 lỗi/.test(headText(group)) && !/a1|a2/.test(headText(group)), headText(group));
  assert("collapsed: the package is not in the DOM yet", !/FRAME/.test(JSON.stringify(group.__store.children.slice(1).map(c => c.textContent))));
  let ok = true; try { group.__store.children[0].__fire("click"); } catch (e) { ok = false; errors.push(e); }
  assert("clicking the header expands it without throwing", ok);
  const after = doc.getElementById("thread").__store.children.find(n => n && n.__store && /group/.test(String(n.__store.className)));
  assert("expanded: the chain lists its operations", after && /open/.test(String(after.__store.className)) && after.__store.children.length === 2, after && after.__store.className);
  const list = after.__store.children[1];
  const firstRow = list.__store.children[0];
  assert("each operation reads as a sentence", /Đã gửi lệnh tới Figma · Tạo FRAME/.test(headText(firstRow)), headText(firstRow));
  firstRow.__store.children[0].__fire("click");
  const opened = doc.getElementById("thread").__store.children.find(n => n && n.__store && /group/.test(String(n.__store.className)));
  const detail = opened.__store.children[1].__store.children[0].__store.children[1];
  assert("opening an operation shows its package: command and result", detail && /act-detail/.test(String(detail.__store.className)) && detail.__store.children.length >= 2, detail && detail.__store.className);
  assert("the hub can also report a failed operation lost after a restart", hubOk({ t: "chat.patch", id: "a2", fields: { status: "lost" } }));
}

console.log("\n# Waking an idle session");
{
  assert("hub reports the hook state", hubOk({ t: "wake.state", installed: false, partial: false, verified: false, settingsFile: "C:/Users/x/.claude/settings.json" }));
  assert("an idle session that cannot be woken", hubOk({ t: "presence", targetId: "c1", clients: [{ id: "c1", label: "mcp-1", name: "Phien A", status: "idle", channel: false, wake: false }] }));
  const bar = doc.getElementById("hintbar").__store;
  assert("a hint bar appears with a button", bar.hidden === false && /rảnh/.test(doc.getElementById("hint-text").textContent) && doc.getElementById("hint-btn").__store.hidden === false, JSON.stringify({ hidden: bar.hidden, text: doc.getElementById("hint-text").textContent }));
  let ok = true; try { doc.getElementById("hint-btn").__fire("click"); } catch (e) { ok = false; errors.push(e); }
  assert("the button opens the connection sheet", ok && /Chưa bật/.test(doc.getElementById("wake-status").textContent), doc.getElementById("wake-status").textContent);
  const before = ws.sent.filter(m => m.t === "wake.install").length;
  doc.getElementById("wake-btn").__fire("click");
  assert("first tap only asks for confirmation (it edits a settings file)", ws.sent.filter(m => m.t === "wake.install").length === before && /Xác nhận bật/.test(doc.getElementById("wake-btn").textContent), doc.getElementById("wake-btn").textContent);
  doc.getElementById("wake-btn").__fire("click");
  assert("second tap asks the hub to install", ws.sent.filter(m => m.t === "wake.install").length === before + 1);
  assert("the hub confirms: status updates, hint turns into 'reopen the session'", (hubOk({ t: "wake.state", installed: true, partial: false, verified: false, settingsFile: "C:/Users/x/.claude/settings.json" }), /Đã bật, chưa xác nhận/.test(doc.getElementById("wake-status").textContent) && /mở lại/i.test(doc.getElementById("hint-text").textContent)), doc.getElementById("hint-text").textContent);
  assert("once a hook is armed the hint disappears", (hubOk({ t: "presence", targetId: "c1", clients: [{ id: "c1", label: "mcp-1", status: "idle", channel: false, wake: true }] }), doc.getElementById("hintbar").__store.hidden === true));
  assert("remove path asks twice as well", (doc.getElementById("wake-btn").__fire("click"), doc.getElementById("wake-btn").__fire("click"), ws.sent.some(m => m.t === "wake.remove")));
  hubOk({ t: "presence", targetId: "c1", clients: [{ id: "c1", label: "mcp-1", name: "Phien A", status: "idle", channel: true }] });
}

console.log("\n# Main-thread messages");
assert("op result is relayed to the hub", (main({ id: "op-1", operation: "get_metadata", success: true, data: { ok: 1 } }), ws.sent.some(m => m.t === "res" && m.id === "op-1" && m.success === true)));
assert("op failure counted and relayed", (main({ id: "op-2", operation: "create", success: false, error: "boom" }), ws.sent.some(m => m.t === "res" && m.id === "op-2" && m.success === false)));
assert("advisory log message", main({ type: "log", message: "x", level: "error" }));
assert("draft storage reply", main({ type: "storage", key: "ui:draft:s-test", value: "nháp" }));

console.log("\n# Composer");
const input = doc.getElementById("input"), send = doc.getElementById("send");
input.value = "  làm giúp mình nút đăng nhập ";
input.__fire("input");
const fireSend = () => { try { send.__fire("click"); return true; } catch (e) { errors.push(e); return false; } };
assert("sending does not throw", fireSend());
const sent = ws.sent.find(m => m.t === "chat.send");
assert("chat.send has a cid and trimmed text", sent && /^c[0-9a-f]{10}$/.test(sent.cid) && sent.text === "làm giúp mình nút đăng nhập", JSON.stringify(sent));
assert("input cleared after sending", input.value === "");
assert("hub echo replaces the optimistic message", hubOk({ t: "chat.msg", msg: { id: "m9", cid: sent.cid, from: "user", ts: Date.now(), text: sent.text, state: "sent" } }));
input.value = "   "; assert("blank input sends nothing", (fireSend(), ws.sent.filter(m => m.t === "chat.send").length === 1));
let prevented = false;
input.value = "enter test";
input.__fire("keydown", { key: "Enter", shiftKey: false, isComposing: true, keyCode: 229, preventDefault() { prevented = true; } });
assert("Enter during IME composition does not send", ws.sent.filter(m => m.t === "chat.send").length === 1 && !prevented);
input.__fire("keydown", { key: "Enter", shiftKey: false, isComposing: false, keyCode: 13, preventDefault() { prevented = true; } });
assert("plain Enter sends", ws.sent.filter(m => m.t === "chat.send").length === 2 && prevented);

console.log("\n# Sheets and reconnect");
const click = (id) => { try { doc.getElementById(id).__fire("click"); return true; } catch (e) { errors.push(e); return false; } };
assert("open the session sheet", click("who"));
assert("open the info sheet", click("info"));
assert("reconnect button", click("reconnect"));
// minimise to the top bar and back
posted.length = 0;
assert("minimise button clicks without throwing", click("minimize"));
assert("asks main to shrink the window", posted.some(m => m.type === "mini" && m.on === true));
assert("the app is flagged mini (CSS hides everything but the bar)", doc.getElementById("app").classList.contains("mini"));
assert("the button now says restore", /Mở lại/.test((doc.getElementById("minimize").__store.attrs["aria-label"] || "")));
assert("second click restores", click("minimize") && posted.some(m => m.type === "mini" && m.on === false) && !doc.getElementById("app").classList.contains("mini"));
await sleep(30);
assert("reconnect opens a fresh socket", sockets.length >= 2);
ws.close();
assert("a dropped socket schedules a retry, no throw", errors.length === 0, errors.map(e => e.stack).join("\n"));
assert("hub 'reject: bad-secret' is handled", (() => { const w2 = sockets[sockets.length - 1]; try { w2.hub({ t: "reject", reason: "bad-secret" }); return true; } catch (e) { errors.push(e); return false; } })());

assert("no exception escaped anywhere", errors.length === 0, errors.map(e => e.stack).join("\n"));
console.log(`\n${passed + failed} tests: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
