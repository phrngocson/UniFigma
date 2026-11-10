#!/usr/bin/env node
// Hub tests. Run: node scripts/test-hub.mjs
import http from "node:http";
import net from "node:net";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import WebSocket from "ws";

import { startHub } from "../server/hub/hub.js";
import { HubClient } from "../server/hub-client.js";
import { FakePlugin } from "./lib/fake-plugin.mjs";

let passed = 0, failed = 0;
const assert = (label, ok, detail = "") => {
  if (ok) { console.log("  ✓", label); passed++; } else { console.error("  ✗", label, detail ? "— " + detail : ""); failed++; }
};
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const rejects = async (p) => { try { await p; return null; } catch (e) { return e; } };
const freePort = () => new Promise(r => { const s = net.createServer(); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });
const get = (port, path) => new Promise(r => http.get({ hostname: "127.0.0.1", port, path }, res => { let d = ""; res.on("data", c => d += c); res.on("end", () => r({ status: res.statusCode, body: d })); }).on("error", () => r(null)));
const wsOutcome = (url, opts) => new Promise(r => { const w = new WebSocket(url, opts); w.on("open", () => { w.close(); r("open"); }); w.on("unexpected-response", (_q, res) => r(res.statusCode)); w.on("error", () => r("error")); });

const home = mkdtempSync(join(tmpdir(), "fmcp-hub-"));
process.on("exit", () => { try { rmSync(home, { recursive: true, force: true }); } catch { /* ignore */ } });

const echo = async ({ operation, params, page }) => ({ operation, params, page });

// ── routing between two files ───────────────────────────────────────────────
console.log("\n# Routing: two files, two Claude sessions");
const hub = await startHub({ port: 0, home, quiet: true, version: "t", idleExitMs: 0, graceMs: 600 });
const port = hub.port;
const A = await new FakePlugin({ port, sessionId: "sA", fileName: "Alpha", pages: [{ id: "1:1", name: "Home" }, { id: "1:2", name: "Settings" }], handler: async (o) => ({ file: "A", ...(await echo(o)) }) }).connect();
const B = await new FakePlugin({ port, sessionId: "sB", fileName: "Beta", handler: async (o) => ({ file: "B", ...(await echo(o)) }) }).connect();
const c1 = new HubClient({ home, port, version: "t", label: "claude-1" });
const c2 = new HubClient({ home, port, version: "t", label: "claude-2" });

const amb = await rejects(c1.sendOperation("query", {}));
assert("no target chosen with 2 files -> ambiguity error", amb && amb.code === "AMBIGUOUS", amb && amb.message);

const rA = await c1.sendOperation("query", { n: 1 }, "Alpha");
const rB = await c2.sendOperation("query", { n: 2 }, "sB");
assert("explicit session by file name -> A", rA.file === "A");
assert("explicit session by id -> B", rB.file === "B");

await c1.use("Alpha", "Settings");
await c2.use("Beta");
const [x, y] = await Promise.all([c1.sendOperation("query", {}), c2.sendOperation("query", {})]);
assert("bound client 1 -> A with page resolved to id", x.file === "A" && x.page === "1:2", JSON.stringify(x));
assert("bound client 2 -> B, no page", y.file === "B" && !y.page);
const z = await c1.sendOperation("query", {}, undefined, "Home");
assert("per-call page overrides binding", z.page === "1:1", JSON.stringify(z));

const list = await c1.sessions();
assert("sessions lists both with pages", list.sessions.length === 2 && list.sessions.find(s => s.id === "sA").pages.length === 2);
assert("sessions shows who is bound", list.sessions.find(s => s.id === "sA").boundClients.includes("claude-1"));

// ── no loss, no duplicate across a plugin reconnect ─────────────────────────
console.log("\n# Reconnect: unanswered op survives, runs once");
A.handler = async () => { await sleep(300); return { ok: true }; };
const before = A.executed.length;
const slow = c1.sendOperation("modify", { v: 1 });
await sleep(60);
A.drop();                                    // network cut while the op is running
await sleep(80);
await A.connect();            // same plugin main thread, fresh socket
const slowRes = await slow;
await sleep(400);
assert("op still resolved after reconnect", slowRes && slowRes.ok === true);
assert("op executed exactly once", A.executed.length - before === 1, "ran " + (A.executed.length - before) + "x");

// ── grace expiry fails ops instead of hanging ───────────────────────────────
console.log("\n# Grace expiry");
A.handler = async () => new Promise(() => {});
const doomed = rejects(c1.sendOperation("modify", {}));
await sleep(50);
A.drop();
const err = await doomed;
assert("op fails once grace window passes", err && /did not come back/.test(err.message), err && err.message);

// ── security ────────────────────────────────────────────────────────────────
console.log("\n# Security");
assert("web Origin rejected on /plugin", await wsOutcome(`ws://127.0.0.1:${port}/plugin`, { headers: { Origin: "https://evil.example" } }) === 403);
assert("Origin 'null' (Figma iframe) accepted on /plugin", await wsOutcome(`ws://127.0.0.1:${port}/plugin`, { headers: { Origin: "null" } }) === "open");
assert("/client without token rejected", await wsOutcome(`ws://127.0.0.1:${port}/client`) === 401);
assert("/client with wrong token rejected", await wsOutcome(`ws://127.0.0.1:${port}/client?token=${"x".repeat(hub.token.length)}`) === 401);
const noCors = await new Promise(r => http.get({ hostname: "127.0.0.1", port, path: "/health" }, res => { res.resume(); r(res.headers["access-control-allow-origin"]); }));
assert("no CORS header on /health", noCors === undefined);

// ── duplicated file: same sessionId from another window ─────────────────────
console.log("\n# Duplicate session id");
{
  const first = await new FakePlugin({ port, sessionId: "dup", fileName: "Original", handler: echo }).connect();
  const second = new FakePlugin({ port, sessionId: "dup", fileName: "Original copy", handler: echo });
  await second.connect().catch(() => {});
  await sleep(100);
  assert("second window told its id clashes", second.conflict === true);
  const live = (await new HubClient({ home, port, version: "t" }).sessions()).sessions.find(s => s.id === "dup");
  assert("first window keeps the session (no eviction loop)", live && live.connected && live.fileName === "Original", JSON.stringify(live));
  first.close();
}

// ── client lifecycle ────────────────────────────────────────────────────────
console.log("\n# Client lifecycle");
c2.close();
await sleep(100);
const stillUp = await get(port, "/health");
assert("hub survives a client closing", stillUp && stillUp.status === 200);
c1.close();
await hub.stop();
A.close(); B.close();

// ── spawn / reuse / upgrade (real child processes) ──────────────────────────
console.log("\n# Spawn, reuse, replace outdated hub");
const sp = await freePort();
const home2 = mkdtempSync(join(tmpdir(), "fmcp-hub2-"));
const mk = (version, label) => new HubClient({ home: home2, port: sp, version, label });
const pkgVersion = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
const k1 = mk(pkgVersion, "k1");
await k1.connect();
const pid1 = k1.hubInfo.pid;
assert("hub auto-spawned as separate process", pid1 !== process.pid && (await get(sp, "/health")).status === 200);
const k2 = mk(pkgVersion, "k2");
await k2.connect();
assert("second client reuses same hub", k2.hubInfo.pid === pid1);
k1.close();
await sleep(150);
assert("hub outlives the first client (the original bug)", (await get(sp, "/health")) !== null);
const st = await k2.status();
assert("remaining client still served", st.hub.pid === pid1);
k2.close();

// An outdated hub gets replaced. (The spawned hub reports package version; a client
// that expects a different version asks it to shut down and starts a new one.)
const k3 = mk("99.0.0", "k3");
const spawned = [];
k3.spawnHub = (env) => { spawned.push(env); HubClient.defaultSpawn({ ...env }); };
const res3 = await rejects(k3.connect());
await sleep(200);
const after = await get(sp, "/health");
assert("version mismatch triggers replacement attempt", spawned.length >= 1, res3 && res3.message);
// ── adapters: the app field and the app-neutral names ──────────────────────
console.log("\n# Adapters: app, doc, scopes");
{
  const p2 = await freePort(), h2 = mkdtempSync(join(tmpdir(), "fmcp-app-"));
  const hub2 = await startHub({ port: p2, home: h2, version: "t" });
  const plain = new FakePlugin({ port: p2, sessionId: "f1", fileName: "Design.fig", handler: echo }); await plain.connect();
  const rive = new FakePlugin({ port: p2, sessionId: "r1", fileName: "Hero.riv", pages: [{ id: "a1", name: "Main artboard" }], app: "rive", neutral: true, handler: echo }); await rive.connect();
  const bad = new FakePlugin({ port: p2, sessionId: "b1", fileName: "X", app: "Not Valid!", handler: echo }); await bad.connect();
  const list = (await new HubClient({ home: h2, port: p2, version: "t" }).sessions()).sessions;
  const by = (id) => list.find(s => s.id === id);
  assert("a hello without app is a figma session", by("f1").app === "figma");
  assert("doc and scopes mirror fileName and pages", by("f1").doc === "Design.fig" && by("f1").scopes.length === 1 && by("f1").scopes[0].name === "Page 1");
  assert("a hello with app 'rive' is a rive session", by("r1").app === "rive");
  assert("a plugin that only sends doc and scopes still fills fileName and pages", by("r1").fileName === "Hero.riv" && by("r1").pages[0].name === "Main artboard" && by("r1").scopes[0].id === "a1");
  assert("an invalid app name is ignored, not trusted", by("b1").app === "figma");
  for (const p of [plain, rive, bad]) try { p.close(); } catch { /* ignore */ }
  await hub2.stop(); rmSync(h2, { recursive: true, force: true });
}
// Clean up whichever hub is running.
try {
  const info = JSON.parse(readFileSync(join(home2, "hub.json"), "utf8"));
  await new Promise(r => { const q = http.request({ hostname: "127.0.0.1", port: info.port, path: "/shutdown?force=1", method: "POST", headers: { "x-hub-token": info.token } }, res => { res.resume(); r(); }); q.on("error", r); q.end(); });
} catch { /* already gone */ }
k3.close();
rmSync(home2, { recursive: true, force: true });
void after;

console.log(`\n${passed + failed} tests: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
