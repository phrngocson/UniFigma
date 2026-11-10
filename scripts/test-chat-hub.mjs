#!/usr/bin/env node
// Hub chat: routing to the right Claude session, states, limits, trust, persistence.
// Run: node scripts/test-chat-hub.mjs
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
const until = async (fn, ms = 1500) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (fn()) return true; await sleep(10); } return !!fn(); };
const rejects = async (p) => { try { await p; return null; } catch (e) { return e; } };

// A raw stand-in for a Claude session's MCP process.
function claudeClient(port, token, label, info = {}) {
  const c = { label, chats: [], waiting: new Map(), rid: 0, id: "client-" + label };
  c.ws = new WebSocket(`ws://127.0.0.1:${port}/client?token=${token}`);
  c.ready = new Promise((resolve) => {
    c.ws.on("open", () => c.ws.send(JSON.stringify({ t: "hello", clientId: c.id, label })));
    c.ws.on("message", (raw) => {
      const m = JSON.parse(raw);
      if (m.t === "welcome") { if (Object.keys(info).length) c.ws.send(JSON.stringify({ t: "client.info", ...info })); resolve(); }
      else if (m.t === "chat") c.chats.push(m);
      else if (m.t === "res" && c.waiting.has(m.rid)) { c.waiting.get(m.rid)(m); c.waiting.delete(m.rid); }
    });
  });
  c.send = (o) => c.ws.send(JSON.stringify(o));
  c.request = (o) => new Promise((resolve) => { const rid = ++c.rid; c.waiting.set(rid, resolve); c.send({ ...o, rid }); });
  c.close = () => { try { c.ws.close(); } catch { /* ignore */ } };
  return c;
}

const home = mkdtempSync(join(tmpdir(), "fmcp-chat-"));
process.on("exit", () => { try { rmSync(home, { recursive: true, force: true }); } catch { /* ignore */ } });
const SECRET_A = "a".repeat(32), SECRET_B = "b".repeat(32);

let hub = await startHub({ port: 0, home, quiet: true, idleExitMs: 0, version: "t", chatLimits: { burst: 3, windowMs: 400, maxBytes: 64 } });
let port = hub.port;

console.log("\n# Trust: chat needs a file secret");
const legacy = await new FakePlugin({ port, sessionId: "old", fileName: "Old plugin" }).connect();
legacy.chatSend("hello?");
await until(() => legacy.rejects.length);
assert("plugin without secret may connect but chat is refused", legacy.rejects[0] && legacy.rejects[0].reason === "no-secret", JSON.stringify(legacy.rejects));
legacy.close();

const A = await new FakePlugin({ port, sessionId: "sA", fileName: "Alpha", secret: SECRET_A, pages: [{ id: "1:1", name: "Home" }] }).connect();
A.close(); await sleep(50);
const evil = await rejects(new FakePlugin({ port, sessionId: "sA", fileName: "Alpha", secret: "x".repeat(32) }).connect());
assert("known file with a different secret is rejected", evil && /bad-secret/.test(evil.message), evil && evil.message);
const noSecret = await rejects(new FakePlugin({ port, sessionId: "sA", fileName: "Alpha" }).connect());
assert("known file with no secret is rejected (no downgrade)", noSecret && /bad-secret/.test(noSecret.message), noSecret && noSecret.message);
const A2 = await new FakePlugin({ port, sessionId: "sA", fileName: "Alpha", secret: SECRET_A, pages: [{ id: "1:1", name: "Home" }] }).connect();
assert("same secret reconnects fine", A2.ws.readyState === 1);

console.log("\n# No Claude session yet -> queued");
const cid0 = A2.chatSend("first message");
await until(() => A2.byCid(cid0));
assert("message stored and shown as queued", A2.byCid(cid0) && A2.byCid(cid0).state === "queued", JSON.stringify(A2.byCid(cid0)));

console.log("\n# One Claude session attaches -> it becomes the partner");
const c1 = claudeClient(port, hub.token, "claude-1", { name: "Phien A", cwd: "D:\\x", status: "idle", channel: { enabled: true, source: "cmdline" } });
await c1.ready;
await until(() => c1.chats.length === 1);
assert("queued message flushed to the only session, in order", c1.chats.length === 1 && c1.chats[0].msg.text === "first message", JSON.stringify(c1.chats));
assert("payload names the file and current page", c1.chats[0].file.name === "Alpha" && c1.chats[0].page && c1.chats[0].page.id === "1:1");
await until(() => A2.states.get(c1.chats[0].msg.id) === "sent");
assert("panel sees state 'sent'", A2.states.get(c1.chats[0].msg.id) === "sent");
await until(() => A2.presence && A2.presence.clients.length === 1);
const p1 = A2.presence.clients[0];
assert("presence carries name, status, channel flag, target", p1.name === "Phien A" && p1.status === "idle" && p1.channel === true && A2.presence.targetId === c1.id, JSON.stringify(A2.presence));

c1.send({ t: "chat.ack", file: "sA", id: c1.chats[0].msg.id, how: "channel" });
await until(() => A2.states.get(c1.chats[0].msg.id) === "delivered");
assert("ack(channel) -> delivered", A2.states.get(c1.chats[0].msg.id) === "delivered");
c1.send({ t: "op", rid: 99, operation: "get_viewport", params: {}, session: "sA" });
await until(() => A2.states.get(c1.chats[0].msg.id) === "working");
assert("Claude acting on the file -> working", A2.states.get(c1.chats[0].msg.id) === "working");

const reply = await c1.request({ t: "chat.reply", text: "Da nhan, dang lam." });
assert("figma_reply accepted", reply.success === true && reply.data.file === "sA", JSON.stringify(reply));
await until(() => A2.texts("claude").length === 1);
assert("reply appears in the panel from claude", A2.texts("claude")[0] === "Da nhan, dang lam.");
assert("earlier message marked answered", A2.states.get(c1.chats[0].msg.id) === "answered");

console.log("\n# Two files, two Claude sessions: no cross-talk");
const B = await new FakePlugin({ port, sessionId: "sB", fileName: "Beta", secret: SECRET_B }).connect();
const c2 = claudeClient(port, hub.token, "claude-2", { name: "Phien B", status: "busy" });
await c2.ready;
await sleep(80);
const cidB = B.chatSend("hello beta");
await until(() => B.byCid(cidB));
assert("two sessions and nothing chosen -> queued, nobody gets it", B.byCid(cidB).state === "queued" && c1.chats.length === 1 && c2.chats.length === 0, JSON.stringify(B.byCid(cidB)));
B.pick(c2.id);
await until(() => c2.chats.length === 1);
assert("panel B picks session 2 -> delivered to 2 only", c2.chats[0].msg.text === "hello beta" && c1.chats.length === 1);
const cidA2 = A2.chatSend("still for alpha");
await until(() => c1.chats.length === 2);
assert("panel A keeps talking to session 1", c1.chats[1].msg.text === "still for alpha" && c2.chats.length === 1);
const replyB = await c2.request({ t: "chat.reply", text: "from two" });
await sleep(60);
assert("reply from session 2 lands in panel B only", B.texts("claude").includes("from two") && !A2.texts("claude").includes("from two"), JSON.stringify(replyB));
const bound = (await c2.request({ t: "sessions" })).data.binding;
assert("picking in the panel also binds the session's tool calls to that file", bound && bound.sessionId === "sB", JSON.stringify(bound));

console.log("\n# Limits and idempotence");
const dupCid = "dup-1";
A2.chatSend("same", dupCid); A2.chatSend("same", dupCid);
await sleep(120);
assert("same cid twice -> one message", A2.msgs.filter(m => m.cid === dupCid).length === 1);
A2.chatSend("x".repeat(100));
await until(() => A2.rejects.some(r => r.reason === "too-long"));
assert("over the size limit -> rejected", A2.rejects.some(r => r.reason === "too-long"));
A2.chatSend("   ");
await until(() => A2.rejects.some(r => r.reason === "empty"));
assert("blank message -> rejected", A2.rejects.some(r => r.reason === "empty"));
await sleep(450);                       // fresh rate window
for (let i = 0; i < 5; i++) A2.chatSend("burst " + i);
await until(() => A2.rejects.some(r => r.reason === "rate-limited"));
assert("flood -> rate limited", A2.rejects.some(r => r.reason === "rate-limited"));

console.log("\n# Session goes away");
await sleep(450);                       // let the flood's rate window pass
const cidLate = A2.chatSend("before detach");
await until(() => A2.byCid(cidLate));
c1.send({ t: "chat.ack", file: "sA", id: A2.byCid(cidLate).id, how: "inbox" });
await until(() => A2.states.get(A2.byCid(cidLate).id) === "inbox");
c1.close();
await until(() => A2.states.get(A2.byCid(cidLate).id) === "queued");
assert("not-yet-read messages go back to queued when the session leaves", A2.states.get(A2.byCid(cidLate).id) === "queued", A2.states.get(A2.byCid(cidLate).id));
await until(() => A2.presence && !A2.presence.clients.some(c => c.id === c1.id));
assert("presence drops the departed session", !A2.presence.clients.some(c => c.id === c1.id));

console.log("\n# Persistence");
const historyBefore = A2.msgs.map(m => m.id + ":" + m.text);
A2.close(); B.close(); c2.close();
await hub.stop();
hub = await startHub({ port: 0, home, quiet: true, idleExitMs: 0, version: "t" });
port = hub.port;
const A3 = await new FakePlugin({ port, sessionId: "sA", fileName: "Alpha", secret: SECRET_A }).connect();
await until(() => A3.msgs.length >= historyBefore.length);
assert("history survives a hub restart", JSON.stringify(A3.msgs.map(m => m.id + ":" + m.text)) === JSON.stringify(historyBefore), JSON.stringify(A3.msgs.map(m => m.id)));
const evil2 = await rejects(new FakePlugin({ port, sessionId: "sA", fileName: "Alpha", secret: "z".repeat(32) }).connect());
assert("trust survives a hub restart", evil2 && /bad-secret/.test(evil2.message));
A3.close();
await hub.stop();

console.log(`\n${passed + failed} tests: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
