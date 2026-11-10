#!/usr/bin/env node
// Plugin main-thread tests (mock Figma): stable session id, page targeting without
// switching the visible page, duplicate-op protection, FIFO ordering, get_metadata.
// Run: node scripts/test-plugin-pages.mjs
import { loadPlugin } from "./lib/load-plugin.mjs";

let passed = 0, failed = 0;
const assert = (label, ok, detail = "") => {
  if (ok) { console.log("  ✓", label); passed++; } else { console.error("  ✗", label, detail ? "— " + detail : ""); failed++; }
};
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

function frame(id, name, x, y, w, h, children = []) {
  return { id, name, type: "FRAME", x, y, width: w, height: h, visible: true, children };
}
function makePage(id, name, children) {
  const page = { id, name, type: "PAGE", removed: false, selection: [], children, loaded: false,
    async loadAsync() { page.loaded = true; },
    findOne(fn) { const all = []; const walk = n => { all.push(n); (n.children || []).forEach(walk); }; children.forEach(walk); return all.find(fn) || null; },
    findAll(fn) { const all = []; const walk = n => { all.push(n); (n.children || []).forEach(walk); }; children.forEach(walk); return all.filter(fn); } };
  children.forEach(c => { c.parent = page; });
  return page;
}

function makeFigma(store) {
  const home = makePage("0:1", "Home", [frame("1:1", "Hero", 0, 0, 390, 200, [{ id: "1:2", name: "Title", type: "TEXT", characters: "Welcome home", x: 10, y: 10, width: 100, height: 20, visible: true }])]);
  const other = makePage("0:2", "Settings", [frame("2:1", "Panel", 5, 6, 300, 400), frame("2:2", "Hidden", 0, 0, 10, 10)]);
  other.children[1].visible = false;
  const posted = [];
  const figma = {
    root: { name: "Demo file", id: "0:0", type: "DOCUMENT", children: [home, other],
      getPluginData: (k) => store[k] || "", setPluginData: (k, v) => { store[k] = v; } },
    currentPage: home, editorType: "figma",
    ui: { postMessage: (m) => posted.push(m), onmessage: null, resize: (w, h) => { figma.__size = [w, h]; } },
    clientStorage: { __d: {}, async getAsync(k) { return figma.clientStorage.__d[k]; }, async setAsync(k, v) { figma.clientStorage.__d[k] = v; } },
    showUI() {}, on() {},
    async getNodeByIdAsync(id) { return [home, other].find(p => p.id === id) || null; },
    async setCurrentPageAsync(p) { figma.currentPage = p; figma.__switched = true; },
  };
  return { figma, posted, home, other };
}

function boot(store = {}) {
  const env = makeFigma(store);
  const sandbox = loadPlugin({ figma: env.figma, __html__: "", Promise, Map }, { entry: true });
  return { ...env, sandbox, send: (m) => env.figma.ui.onmessage(m), store };
}
const resultFor = (posted, id) => posted.filter(m => m.id === id);

console.log("\n# Session identity");
const store = {};
const a = boot(store);
a.send({ type: "ui-ready" });
const info1 = a.posted.find(m => m.type === "session-info");
assert("session id created and stored in document", /^s-/.test(info1.sessionId) && store.mcpSessionId === info1.sessionId);
assert("session info lists pages and file name", info1.fileName === "Demo file" && info1.pages.length === 2 && info1.currentPageId === "0:1");
const b = boot(store);   // plugin reopened on the same file
b.send({ type: "get-meta" });
assert("reopening the plugin keeps the same session id", b.posted.find(m => m.type === "session-info").sessionId === info1.sessionId);
b.send({ type: "regen-session" });
const info3 = b.posted.filter(m => m.type === "session-info").pop();
assert("regen-session issues a new id", info3.sessionId !== info1.sessionId && store.mcpSessionId === info3.sessionId);

console.log("\n# Panel support: secret, size, storage");
{
  const s = boot({});
  s.send({ type: "get-meta" });
  assert("no secret yet -> empty string in session-info", s.posted.filter(x => x.type === "session-info").pop().secret === "");
  s.send({ type: "set-secret", secret: "short" });
  assert("too-short secret is ignored", s.store.mcpSecret === undefined);
  s.send({ type: "set-secret", secret: "k".repeat(32) });
  assert("secret stored in the document and echoed", s.store.mcpSecret === "k".repeat(32) && s.posted.filter(x => x.type === "session-info").pop().secret === "k".repeat(32));
  s.send({ type: "set-secret", secret: "n".repeat(32) });
  assert("an existing secret is never overwritten", s.store.mcpSecret === "k".repeat(32));
  s.send({ type: "regen-session" });
  assert("regen-session clears the secret so the UI makes a new one", (s.store.mcpSecret || "") === "" && s.posted.filter(x => x.type === "session-info").pop().secret === "");
  s.send({ type: "resize", width: 5000, height: 10 });
  assert("resize is clamped to sane bounds", s.figma.__size[0] === 720 && s.figma.__size[1] === 420, JSON.stringify(s.figma.__size));
  s.send({ type: "storage-set", key: "ui:draft:x", value: "nhap" });
  s.send({ type: "storage-get", key: "ui:draft:x" });
  await sleep(20);
  const got = s.posted.find(x => x.type === "storage");
  assert("storage round-trips a draft", got && got.key === "ui:draft:x" && got.value === "nhap", JSON.stringify(got));
  s.send({ type: "storage-set", key: "evil", value: "1" });
  assert("only ui: keys are writable", s.figma.clientStorage.__d.evil === undefined);
}

console.log("\n# Page targeting");
const p = boot();
p.send({ id: "m1", operation: "get_metadata", params: {} });
await sleep(20);
let r = resultFor(p.posted, "m1")[0];
assert("no page -> current page outline", r.success && r.data.xml.includes('name="Hero"') && !r.data.xml.includes("Panel"), r.error);
p.send({ id: "m2", operation: "get_metadata", params: {}, page: "0:2" });
await sleep(20);
r = resultFor(p.posted, "m2")[0];
assert("page id -> that page's outline", r.success && r.data.xml.includes('name="Panel"') && !r.data.xml.includes("Hero"), r.error);
assert("hidden nodes skipped by default", !r.data.xml.includes("Hidden"));
p.send({ id: "m3", operation: "get_metadata", params: {}, page: "Settings" });
await sleep(20);
assert("page by name works", resultFor(p.posted, "m3")[0].success);
assert("target page was loaded", p.other.loaded === true);
assert("visible page never changed", p.figma.currentPage.id === "0:1" && !p.figma.__switched);
p.send({ id: "m4", operation: "get_metadata", params: {}, page: "Nope" });
await sleep(20);
r = resultFor(p.posted, "m4")[0];
assert("unknown page -> clear error listing pages", !r.success && /Page not found/.test(r.error) && /Settings/.test(r.error), r.error);
p.send({ id: "m5", operation: "get_metadata", params: {} });
await sleep(20);
assert("target resets after an op", resultFor(p.posted, "m5")[0].data.xml.includes("Hero"));
p.send({ id: "m6", operation: "get_metadata", params: { depth: 0 } });
await sleep(20);
assert("depth 0 shows childCount instead of children", /childCount="1"/.test(resultFor(p.posted, "m6")[0].data.xml));

console.log("\n# Duplicate delivery and ordering");
const d = boot();
let writeRuns = 0, readRuns = 0;
d.sandbox.handlers.test_write = async () => { writeRuns++; await sleep(30); return { made: "node" }; };
d.sandbox.handlers.test_read = async () => { readRuns++; return { v: 1 }; };
d.send({ id: "w1", operation: "test_write", params: {} });
d.send({ id: "w1", operation: "test_write", params: {} });       // redelivered while running
await sleep(80);
d.send({ id: "w1", operation: "test_write", params: {} });       // redelivered after finishing
await sleep(20);
assert("write executed exactly once", writeRuns === 1, "ran " + writeRuns);
assert("finished write answered again from cache", resultFor(d.posted, "w1").length === 2 && resultFor(d.posted, "w1").every(m => m.success));
// only get_* style reads are re-run; a test op is unknown to the read list so it is treated as a write
d.sandbox.handlers.get_viewport = async () => { readRuns++; return { v: 1 }; };
d.send({ id: "r1", operation: "get_viewport", params: {} });
await sleep(20);
d.send({ id: "r1", operation: "get_viewport", params: {} });
await sleep(20);
assert("read re-delivered after completion simply runs again", readRuns === 2, "ran " + readRuns);

const order = [];
d.sandbox.handlers.slow = async (pr) => { order.push("start " + pr.n); await sleep(pr.ms); order.push("end " + pr.n); return {}; };
d.send({ id: "s1", operation: "slow", params: { n: 1, ms: 40 } });
d.send({ id: "s2", operation: "slow", params: { n: 2, ms: 5 } });
await sleep(120);
assert("ops never interleave (FIFO)", order.join(",") === "start 1,end 1,start 2,end 2", order.join(","));

console.log("\n# Unknown operation");
d.send({ id: "u1", operation: "definitely_not_real", params: {} });
await sleep(20);
assert("reported as an error, not a hang", resultFor(d.posted, "u1")[0].success === false);

console.log(`\n${passed + failed} tests: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
