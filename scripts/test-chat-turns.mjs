#!/usr/bin/env node
// A finished Claude turn that touched a file shows up in that file's panel: request, then (after the
// operation rows) the final answer. Turns that touched nothing, or other files, stay out.
// Run: node scripts/test-chat-turns.mjs
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import WebSocket from "ws";

import { startHub } from "../server/hub/hub.js";
import { FakePlugin } from "./lib/fake-plugin.mjs";

let passed = 0, failed = 0;
const assert = (label, ok, detail = "") => {
  if (ok) { console.log("  ✓", label); passed++; } else { console.error("  ✗", label, detail ? "— " + detail : ""); failed++; }
};
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const until = async (fn, ms = 2000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (fn()) return true; await sleep(10); } return !!fn(); };

const home = mkdtempSync(join(tmpdir(), "fmcp-turn-"));
process.on("exit", () => { try { rmSync(home, { recursive: true, force: true }); } catch { /* ignore */ } });
const hub = await startHub({ port: 0, home, quiet: true, idleExitMs: 0, version: "t" });
const handler = async () => ({ ok: 1 });
const A = await new FakePlugin({ port: hub.port, sessionId: "sA", fileName: "Alpha", secret: "a".repeat(32), handler }).connect();
const B = await new FakePlugin({ port: hub.port, sessionId: "sB", fileName: "Beta", secret: "b".repeat(32), handler }).connect();

const c = { rid: 0, w: new Map(), ws: new WebSocket(`ws://127.0.0.1:${hub.port}/client?token=${hub.token}`) };
await new Promise(r => { c.ws.on("open", () => c.ws.send(JSON.stringify({ t: "hello", clientId: "c1", label: "mcp-1" }))); c.ws.on("message", (raw) => { const m = JSON.parse(raw); if (m.t === "welcome") r(); else if (m.t === "res" && c.w.has(m.rid)) { c.w.get(m.rid)(m); c.w.delete(m.rid); } }); });
const send = (o) => c.ws.send(JSON.stringify(o));
const req = (o) => new Promise((resolve) => { const rid = ++c.rid; c.w.set(rid, resolve); send({ ...o, rid }); });
const op = (file, operation = "create", params = { type: "FRAME", name: "X" }) => req({ t: "op", operation, params, session: file });
send({ t: "client.info", name: "Phien A", status: "idle" });

console.log("\n# A turn that touched one file");
const t0 = Date.now();
await op("sA"); await op("sA", "modify", { id: "1:2" });
const t1 = Date.now();
send({ t: "client.turn", userText: "Them nut chon nhieu", finalText: "Xong, da them thanh chon.", startTs: t0 - 500, endTs: t1 + 50 });
await until(() => A.texts("claude").length === 1);
assert("the final answer appears in the panel", A.texts("claude")[0] === "Xong, da them thanh chon.", JSON.stringify(A.texts()));
const prompt = A.msgs.find(m => m.from === "user" && m.origin === "claude");
assert("the request that started the turn appears, marked as coming from the Claude session", prompt && prompt.text === "Them nut chon nhieu", JSON.stringify(A.msgs.map(m => [m.from, m.origin])));
const order = A.msgs.map(m => m.kind === "act" ? "act" : m.from + ":" + (m.origin || ""));
assert("order in time: request, operations, answer", order.join(",") === "user:claude,act,act,claude:turn", order.join(","));
assert("the other file hears nothing", B.msgs.length === 0, JSON.stringify(B.msgs));

console.log("\n# Not duplicated, not leaked");
send({ t: "client.turn", userText: "Them nut chon nhieu", finalText: "Xong, da them thanh chon.", startTs: t0 - 500, endTs: t1 + 50 });
await sleep(150);
assert("the same turn reported twice is shown once", A.texts("claude").length === 1 && A.msgs.filter(m => m.origin === "claude").length === 1);
send({ t: "client.turn", userText: "Hoi ve CSS o repo khac", finalText: "Day la cau tra loi khong lien quan", startTs: t1 + 5000, endTs: t1 + 9000 });
await sleep(150);
assert("a turn that touched no file is not copied anywhere", !A.texts().some(t => /CSS/.test(t)) && !B.texts().some(t => /CSS/.test(t)));

console.log("\n# Panel messages and figma_reply");
const cid = A.chatSend("lam them mau xanh");
await until(() => A.byCid(cid));
const msgId = A.byCid(cid).id;
send({ t: "chat.ack", file: "sA", id: msgId, how: "inbox" }); send({ t: "chat.ack", file: "sA", id: msgId, how: "read" });
await until(() => A.states.get(msgId) === "read");
const t2 = Date.now();
await op("sA");
send({ t: "client.turn", userText: "New message from the Figma panel (typed by the file owner): lam them mau xanh", finalText: "Da xong mau xanh.", startTs: t2 - 300, endTs: Date.now() + 20 });
await until(() => A.texts("claude").includes("Da xong mau xanh."));
assert("a prompt that is just the panel's own message is not echoed back", !A.msgs.some(m => m.origin === "claude" && /New message from the Figma panel/.test(m.text)));
assert("its final answer is shown", A.texts("claude").includes("Da xong mau xanh."));
await until(() => A.states.get(msgId) === "answered");
assert("the panel message is marked answered", A.states.get(msgId) === "answered", A.states.get(msgId));

const t3 = Date.now();
await op("sA");
const rep = await req({ t: "chat.reply", text: "Tom tat qua figma_reply." });
send({ t: "client.turn", userText: "tiep tuc", finalText: "Tom tat qua figma_reply. (lap lai)", startTs: t3 - 300, endTs: Date.now() + 20 });
await sleep(200);
assert("when Claude already used figma_reply, the final answer is not shown twice", rep.success && A.texts("claude").filter(t => /Tom tat/.test(t)).length === 1, JSON.stringify(A.texts("claude")));

console.log("\n# Bad input");
send({ t: "client.turn", userText: 5, finalText: {}, startTs: "x", endTs: null });
send({ t: "client.turn" });
await sleep(100);
assert("malformed turn events are ignored", A.ws.readyState === 1);

A.close(); B.close(); c.ws.close();
await hub.stop();
console.log(`\n${passed + failed} tests: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
