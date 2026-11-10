#!/usr/bin/env node
// Activity timeline: every operation Claude sends to a file becomes a readable row.
// Run: node scripts/test-activity.mjs
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import WebSocket from "ws";

import { startHub } from "../server/hub/hub.js";
import { describeOp, shrink } from "../server/hub/activity.js";
import { FakePlugin } from "./lib/fake-plugin.mjs";

let passed = 0, failed = 0;
const assert = (label, ok, detail = "") => {
  if (ok) { console.log("  ✓", label); passed++; } else { console.error("  ✗", label, detail ? "— " + detail : ""); failed++; }
};
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const until = async (fn, ms = 2000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (fn()) return true; await sleep(10); } return !!fn(); };

console.log("\n# Describing operations");
{
  const c = describeOp("create", { type: "FRAME", name: "Card" });
  assert("create -> title and summary", c.title === "Tạo" && c.summary === 'FRAME "Card"', JSON.stringify(c));
  assert("exec -> first code line", describeOp("exec", { code: "\n  const n = 1;\nreturn n" }).summary === "const n = 1;");
  assert("unknown op falls back to its name", describeOp("brand_new_op", {}).title === "brand_new_op");
  assert("read ops are named in Vietnamese", describeOp("get_metadata", {}).title === "Đọc cấu trúc" && describeOp("screenshot", { id: "1:2" }).summary === "1:2");
  assert("long summaries are clipped", describeOp("create", { type: "FRAME", name: "x".repeat(300) }).summary.length <= 80);
  assert("null params do not throw", describeOp("create", null).title === "Tạo");
}

console.log("\n# Bounding what is stored");
{
  const big = { img: "A".repeat(100000), list: Array.from({ length: 100 }, (_, i) => i), ok: true };
  const out = shrink(big);
  assert("a 100 KB string is cut and its size noted", out.length < 1500 && /\[100000 ký tự\]/.test(out), out.length);
  assert("long arrays keep the head and say how many were dropped", /\+70 mục/.test(out));
  assert("normal values stay readable JSON", shrink({ a: 1 }) === '{\n  "a": 1\n}');
  const cyc = {}; cyc.self = cyc;
  assert("cycles do not throw", /vòng lặp/.test(shrink(cyc)));
  assert("overall length is capped", shrink({ s: Array.from({ length: 29 }, () => "y".repeat(230)) }).length <= 3500 + 20);
  assert("undefined becomes null", shrink(undefined) === "null");
}

console.log("\n# Rows through the hub");
const home = mkdtempSync(join(tmpdir(), "fmcp-act-"));
process.on("exit", () => { try { rmSync(home, { recursive: true, force: true }); } catch { /* ignore */ } });
let hub = await startHub({ port: 0, home, quiet: true, idleExitMs: 0, version: "t" });
const handler = async ({ operation, params }) => {
  if (operation === "boom") throw new Error("node not found");
  if (operation === "slow") { await sleep(120); return { ok: 1 }; }
  return { id: "9:9", name: params && params.name, big: "Z".repeat(5000) };
};
const P = await new FakePlugin({ port: hub.port, sessionId: "sA", fileName: "Alpha", secret: "a".repeat(32), handler }).connect();
const client = { ws: new WebSocket(`ws://127.0.0.1:${hub.port}/client?token=${hub.token}`), rid: 0, w: new Map() };
await new Promise(r => { client.ws.on("open", () => client.ws.send(JSON.stringify({ t: "hello", clientId: "c-claude", label: "Phien Mod" }))); client.ws.on("message", (raw) => { const m = JSON.parse(raw); if (m.t === "welcome") r(); else if (m.t === "res" && client.w.has(m.rid)) { client.w.get(m.rid)(m); client.w.delete(m.rid); } }); });
client.client_info = client.ws.send(JSON.stringify({ t: "client.info", name: "Mod V4 migration", status: "idle" }));
const op = (operation, params) => new Promise((resolve) => { const rid = ++client.rid; client.w.set(rid, resolve); client.ws.send(JSON.stringify({ t: "op", rid, operation, params, session: "sA" })); });

const r1 = await op("create", { type: "FRAME", name: "Card" });
await until(() => P.acts().length === 1 && P.acts()[0].status === "ok");
const a1 = P.acts()[0];
assert("a row appears for the operation", a1 && a1.kind === "act" && a1.title === "Tạo" && a1.summary === 'FRAME "Card"', JSON.stringify(a1));
assert("it ends as ok with a duration", a1.status === "ok" && typeof a1.ms === "number");
assert("the row names the Claude session that sent it", a1.client === "Mod V4 migration", a1.client);
assert("the package is stored: input and output", /"Card"/.test(a1.detail.in) && /"9:9"/.test(a1.detail.out), JSON.stringify(a1.detail).slice(0, 200));
assert("a 5 KB result is cut before storing", a1.detail.out.length < 800, a1.detail.out.length);
assert("the caller still gets the full result", r1.success && r1.data.big.length === 5000);

const slowP = op("slow", {});
await until(() => P.acts().some(a => a.op === "slow"));
assert("a running operation shows as running", P.acts().find(a => a.op === "slow").status === "running");
await slowP;
await until(() => P.acts().find(a => a.op === "slow").status === "ok");
assert("and flips to ok when it finishes", P.acts().find(a => a.op === "slow").status === "ok");

const r3 = await op("boom", {});
await until(() => P.acts().some(a => a.op === "boom" && a.status === "error"));
const a3 = P.acts().find(a => a.op === "boom");
assert("a failing operation is recorded as error with the reason", r3.success === false && a3.status === "error" && /node not found/.test(a3.detail.out), JSON.stringify(a3.detail));

console.log("\n# History and limits");
P.chatSend("xin chao");
await until(() => P.texts("user").length === 1);
for (let i = 0; i < 60; i++) await op("create", { type: "RECTANGLE", name: "r" + i });
await sleep(100);
P.close(); await sleep(50);
const P2 = await new FakePlugin({ port: hub.port, sessionId: "sA", fileName: "Alpha", secret: "a".repeat(32), handler }).connect();
await until(() => P2.acts().length >= 60);
assert("reconnecting restores conversation and activity together", P2.texts("user").includes("xin chao") && P2.acts().length >= 60, P2.acts().length + " acts");
assert("history comes back in time order", P2.msgs.every((m, i, a) => i === 0 || a[i - 1].ts <= m.ts));
assert("a burst of operations did not push the message out", P2.texts("user").length === 1);

console.log("\n# A broken history folder never kills the hub");
{
  const home2 = mkdtempSync(join(tmpdir(), "fmcp-gone-"));
  const hub2 = await startHub({ port: 0, home: home2, quiet: true, idleExitMs: 0, version: "t" });
  const Pg = await new FakePlugin({ port: hub2.port, sessionId: "sG", fileName: "Gone", secret: "g".repeat(32), handler }).connect();
  rmSync(join(home2, "chat"), { recursive: true, force: true });         // the folder vanishes while the hub runs
  Pg.chatSend("sau khi mat thu muc");
  await until(() => Pg.texts("user").length === 1);
  assert("a message still goes through when the history folder is gone", Pg.texts("user").length === 1 && Pg.ws.readyState === 1);
  assert("the folder is recreated so history keeps being saved", existsSync(join(home2, "chat")));
  Pg.close(); await hub2.stop(); await sleep(150); rmSync(home2, { recursive: true, force: true });
}

console.log("\n# Survives a hub restart");
P2.close(); client.ws.close();
await hub.stop();
hub = await startHub({ port: 0, home, quiet: true, idleExitMs: 0, version: "t" });
const P3 = await new FakePlugin({ port: hub.port, sessionId: "sA", fileName: "Alpha", secret: "a".repeat(32), handler }).connect();
await until(() => P3.acts().length >= 60);
assert("activity rows persist", P3.acts().length >= 60 && P3.acts().some(a => a.op === "boom" && a.status === "error"));
assert("rows still carry their packages", P3.acts().find(a => a.op === "boom").detail.out.includes("node not found"));
P3.close();
await hub.stop();

console.log(`\n${passed + failed} tests: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
