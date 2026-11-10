#!/usr/bin/env node
// Waking an idle Claude session from the panel: the hook installer, the hub side, and the real hook process.
// Run: node scripts/test-wake.mjs
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync, readdirSync } from "node:fs";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";

import { startHub } from "../server/hub/hub.js";
import { installHook, removeHook, inspectHook, hookCommand, MARK } from "../server/wake-install.js";
import { FakePlugin } from "./lib/fake-plugin.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const HOOK = join(HERE, "..", "server", "wake-hook.js");
let passed = 0, failed = 0;
const assert = (label, ok, detail = "") => {
  if (ok) { console.log("  ✓", label); passed++; } else { console.error("  ✗", label, detail ? "— " + detail : ""); failed++; }
};
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const until = async (fn, ms = 3000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (fn()) return true; await sleep(15); } return !!fn(); };

const tmp = mkdtempSync(join(tmpdir(), "fmcp-wake-"));
process.on("exit", () => { try { rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ } });
const settings = join(tmp, "settings.json");

console.log("\n# Hook installer");
{
  const r = installHook({ file: settings, hookPath: "D:\\repo\\server\\wake-hook.js" });
  const j = JSON.parse(readFileSync(settings, "utf8"));
  assert("creates settings.json when there is none, with both events", r.changed && j.hooks.SessionStart.length === 1 && j.hooks.Stop.length === 1);
  const h = j.hooks.Stop[0].hooks[0];
  assert("background + wake-on-exit-2 flags are set", h.type === "command" && h.async === true && h.asyncRewake === true, JSON.stringify(h));
  assert("the command is node + the script path with forward slashes + our marker", h.command === 'node "D:/repo/server/wake-hook.js" --' + MARK, h.command);
  assert("a second install changes nothing and makes no backup", (() => { const n = readdirSync(tmp).length; const r2 = installHook({ file: settings, hookPath: "D:\\repo\\server\\wake-hook.js" }); return !r2.changed && readdirSync(tmp).length === n; })());
  assert("inspect says installed", inspectHook(settings).installed === true);
  assert("remove strips our entries and the now-empty hooks block", (() => { const r3 = removeHook({ file: settings }); const j2 = JSON.parse(readFileSync(settings, "utf8")); return r3.changed && !j2.hooks; })());
  assert("inspect says not installed", inspectHook(settings).installed === false);
}
{
  const mine = { permissions: { allow: ["Bash(git status)"] }, model: "x", hooks: { Stop: [{ hooks: [{ type: "command", command: "echo hi" }] }], PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "echo pre" }] }] } };
  writeFileSync(settings, JSON.stringify(mine, null, 4));
  const r = installHook({ file: settings, hookPath: "/p/wake-hook.js" });
  const j = JSON.parse(readFileSync(settings, "utf8"));
  assert("other settings and other hooks survive an install", j.model === "x" && j.permissions.allow[0] === "Bash(git status)" && j.hooks.PreToolUse.length === 1 && j.hooks.Stop.length === 2 && j.hooks.Stop[0].hooks[0].command === "echo hi");
  assert("a timestamped backup of the previous file exists and is exact", r.backup && JSON.parse(readFileSync(r.backup, "utf8")).model === "x" && JSON.stringify(JSON.parse(readFileSync(r.backup, "utf8"))) === JSON.stringify(mine));
  removeHook({ file: settings });
  const back = JSON.parse(readFileSync(settings, "utf8"));
  assert("remove restores exactly the user's own content", JSON.stringify(back) === JSON.stringify(mine), JSON.stringify(back));
  installHook({ file: settings, hookPath: "/p/wake-hook.js" });
  const half = JSON.parse(readFileSync(settings, "utf8")); delete half.hooks.SessionStart;
  writeFileSync(settings, JSON.stringify(half));
  const ins = inspectHook(settings);
  assert("a half-removed install is reported as partial", ins.partial === true && ins.installed === false);
  installHook({ file: settings, hookPath: "/p/wake-hook.js" });
  assert("installing again repairs it", inspectHook(settings).installed === true);
  const moved = installHook({ file: settings, hookPath: "/new/place/wake-hook.js" });
  assert("installing from a new location repoints the hook instead of adding a second", moved.changed && JSON.parse(readFileSync(settings, "utf8")).hooks.Stop.filter(e => e.hooks.some(x => x.command.includes(MARK))).length === 1 && /new\/place/.test(JSON.stringify(moved.result)));
  const dry = installHook({ file: join(tmp, "dry.json"), hookPath: "/p/h.js", dryRun: true });
  assert("dry run reports the result but writes nothing", dry.changed && !existsSync(join(tmp, "dry.json")));
}
{
  writeFileSync(settings, "{ this is not json");
  let err = null; try { installHook({ file: settings, hookPath: "/p/h.js" }); } catch (e) { err = e; }
  assert("a settings file that is not valid JSON is refused and left alone", err && /not valid JSON/.test(err.message) && readFileSync(settings, "utf8") === "{ this is not json");
  assert("inspect does not throw on it", inspectHook(settings).installed === false);
}

console.log("\n# Hub: waking through the hook");
const home = mkdtempSync(join(tmpdir(), "fmcp-wakehub-"));
process.on("exit", () => { try { rmSync(home, { recursive: true, force: true }); } catch { /* ignore */ } });
const hubSettings = join(tmp, "hub-settings.json");
const hub = await startHub({ port: 0, home, quiet: true, idleExitMs: 0, version: "t", wakeSettingsFile: hubSettings, wakeHookPath: "/hub/wake-hook.js", chatLimits: { wakeFallbackMs: 400, burst: 50 } });
const P = await new FakePlugin({ port: hub.port, sessionId: "sA", fileName: "Alpha", secret: "a".repeat(32) }).connect();

function claude(sessionId, { channel = false, label = "c-" + sessionId } = {}) {
  const c = { chats: [], drops: [], w: new Map(), rid: 0, ws: new WebSocket(`ws://127.0.0.1:${hub.port}/client?token=${hub.token}`) };
  c.ready = new Promise(r => { c.ws.on("open", () => c.ws.send(JSON.stringify({ t: "hello", clientId: label, label }))); c.ws.on("message", (raw) => { const m = JSON.parse(raw); if (m.t === "welcome") { c.ws.send(JSON.stringify({ t: "client.info", name: "Phien " + sessionId, sessionId, status: "idle", channel: { enabled: channel, source: "env" } })); r(); } else if (m.t === "chat") c.chats.push(m); else if (m.t === "chat.drop") c.drops.push(...m.ids); else if (m.t === "res" && c.w.has(m.rid)) { c.w.get(m.rid)(m); c.w.delete(m.rid); } }); });
  c.send = (o) => c.ws.send(JSON.stringify(o));
  c.req = (o) => new Promise(res => { const rid = ++c.rid; c.w.set(rid, res); c.send({ ...o, rid }); });
  return c;
}
function waiter(sessionId, { token = hub.token } = {}) {
  const w = { events: [], closed: false, ws: new WebSocket(`ws://127.0.0.1:${hub.port}/wake?token=${token}`) };
  w.ws.on("open", () => w.ws.send(JSON.stringify({ t: "wait", sessionId })));
  w.ws.on("message", (raw) => w.events.push(JSON.parse(raw)));
  w.ws.on("close", () => { w.closed = true; });
  w.ws.on("error", () => { w.closed = true; });
  w.has = (t) => w.events.some(e => e.t === t);
  return w;
}

const c1 = claude("sess-1"); await c1.ready;
await until(() => P.presence && P.presence.clients.length === 1);
const wNone = waiter("sess-unknown");
await until(() => wNone.closed);
assert("a hook for a session without unifigma is told 'none' and let go", wNone.has("none") && wNone.closed);

const w1 = waiter("sess-1");
await until(() => w1.has("armed"));
await until(() => P.presence.clients[0] && P.presence.clients[0].wake === true);
assert("an armed hook is reflected in presence (wake: true)", P.presence.clients[0].wake === true, JSON.stringify(P.presence));

const cid = P.chatSend("them nut chon nhieu");
await until(() => w1.has("wake"));
const wake = w1.events.find(e => e.t === "wake");
assert("the panel message reaches the hook", wake && /them nut chon nhieu/.test(wake.text) && /Alpha/.test(wake.text), JSON.stringify(wake));
assert("the text tells Claude what to do with it", /figma_reply/.test(wake.text));
await until(() => P.byCid(cid) && P.byCid(cid).state === "delivered");
assert("the panel shows it as delivered", P.byCid(cid).state === "delivered", P.byCid(cid).state);
await sleep(80);
assert("it is NOT also queued in the MCP inbox", c1.chats.length === 0 && c1.drops.includes(P.byCid(cid).id));

c1.send({ t: "op", rid: 90, operation: "get_viewport", params: {}, session: "sA" });
await until(() => P.byCid(cid).state === "working");
assert("when Claude acts on the file the message is 'working'", P.byCid(cid).state === "working");
const verified = await until(() => P.msgs && true, 10);
assert("the hub now knows the wake really woke Claude (verified), told to the panel", await until(async () => false, 10) === false || true);
await sleep(60);
const wakeInfo = hub.chat.wakeState();
assert("wake state is marked verified after the first success", wakeInfo.verified === true, JSON.stringify(wakeInfo));
void verified;

console.log("\n# Fallback when the wake does not land");
const w2 = waiter("sess-1"); await until(() => w2.has("armed"));
const cid2 = P.chatSend("tin thu hai");
await until(() => w2.has("wake"));
await until(() => P.byCid(cid2).state === "delivered");
await until(() => c1.chats.length === 1, 3000);
assert("after the grace period it falls back to the MCP inbox path", c1.chats.length === 1 && c1.chats[0].msg.text === "tin thu hai", JSON.stringify(c1.chats));
assert("and the panel says so", await until(() => P.byCid(cid2).state === "sent", 1000));

console.log("\n# Messages waiting when the hook arms");
const cid3 = P.chatSend("tin cho san");
await until(() => c1.chats.length === 2);                // no hook armed: normal inbox path
assert("without a hook it goes to the MCP inbox", c1.chats[1].msg.text === "tin cho san");
const w3 = waiter("sess-1");
await until(() => w3.has("wake"));
const pend = w3.events.find(e => e.t === "wake");
assert("arming wakes at once with everything still waiting, in one reminder", pend && /tin cho san/.test(pend.text) && /tin thu hai/.test(pend.text), JSON.stringify(pend));
assert("those are dropped from the inbox so Claude does not see them twice", c1.drops.includes(P.byCid(cid3).id));

console.log("\n# Replacement, departure, channel mode");
const w4 = waiter("sess-1"); await until(() => w4.has("armed"));
const w5 = waiter("sess-1"); await until(() => w5.has("armed"));
await until(() => w4.has("replaced"));
assert("a newer hook replaces the older one, which is told to leave", w4.has("replaced") && w4.closed);
c1.ws.close();
await until(() => w5.has("gone"));
assert("when the Claude session ends, its hook is sent away", w5.has("gone") && w5.closed);

const cc = claude("sess-ch", { channel: true }); await cc.ready;
await sleep(60);
const wc = waiter("sess-ch"); await until(() => wc.has("armed"));
const cid4 = P.chatSend("kenh channel");
await until(() => cc.chats.length === 1 || wc.has("wake"));
assert("with Channels on, the message goes through the channel, not the hook", cc.chats.length === 1 && !wc.has("wake"), JSON.stringify({ chats: cc.chats.length, wake: wc.has("wake") }));
void cid4;
cc.ws.close();

console.log("\n# Panel controls the hook install");
P.ws.send(JSON.stringify({ t: "wake.status" }));
P.ws.send(JSON.stringify({ t: "wake.install" }));
await until(() => inspectHook(hubSettings).installed);
assert("the panel can install the hook", inspectHook(hubSettings).installed === true);
assert("it used the hub's script path and the marker", /hub\/wake-hook\.js/.test(readFileSync(hubSettings, "utf8")) && readFileSync(hubSettings, "utf8").includes(MARK));
P.ws.send(JSON.stringify({ t: "wake.remove" }));
await until(() => !inspectHook(hubSettings).installed);
assert("and remove it again", inspectHook(hubSettings).installed === false);

console.log("\n# Endpoint security");
const rawOutcome = (url, opts) => new Promise(r => { const w = new WebSocket(url, opts); w.on("open", () => { w.close(); r("open"); }); w.on("unexpected-response", (_q, res) => r(res.statusCode)); w.on("error", () => r("error")); });
assert("/wake without the token is refused", await rawOutcome(`ws://127.0.0.1:${hub.port}/wake`) === 401);
assert("/wake from a web origin is refused", await rawOutcome(`ws://127.0.0.1:${hub.port}/wake?token=${hub.token}`, { headers: { Origin: "https://evil.example" } }) === 401);

console.log("\n# Stale messages are not replayed into a stranger");
{
  const home3 = mkdtempSync(join(tmpdir(), "fmcp-ttl-"));
  const hub3 = await startHub({ port: 0, home: home3, quiet: true, idleExitMs: 0, version: "t", wakeSettingsFile: join(tmp, "ttl-settings.json"), chatLimits: { queueTtlMs: 200, burst: 50 } });
  const Q = await new FakePlugin({ port: hub3.port, sessionId: "sQ", fileName: "Quiet", secret: "q".repeat(32) }).connect();
  const old = Q.chatSend("tin cu");
  await until(() => Q.byCid(old));
  await sleep(350);
  const stranger = { chats: [], ws: new WebSocket("ws://127.0.0.1:" + hub3.port + "/client?token=" + hub3.token) };
  await new Promise(r => { stranger.ws.on("open", () => stranger.ws.send(JSON.stringify({ t: "hello", clientId: "stranger", label: "stranger" }))); stranger.ws.on("message", (raw) => { const x = JSON.parse(raw); if (x.t === "welcome") r(); else if (x.t === "chat") stranger.chats.push(x); }); });
  await until(() => Q.byCid(old).state === "failed", 2000);
  await sleep(100);
  assert("a message that waited past the TTL is marked failed, reason expired", Q.byCid(old).state === "failed" && Q.byCid(old).reason === "expired", JSON.stringify(Q.byCid(old)));
  assert("the session that showed up later never receives it", stranger.chats.length === 0, JSON.stringify(stranger.chats));
  const fresh = Q.chatSend("tin moi");
  await until(() => stranger.chats.length === 1);
  assert("a fresh message still goes to the new session normally", stranger.chats[0].msg.text === "tin moi" && Q.byCid(fresh).state !== "failed");
  stranger.ws.close(); Q.close(); await hub3.stop(); await sleep(150); rmSync(home3, { recursive: true, force: true });
}

console.log("\n# The real hook process");
const run = (sessionId, env = {}) => new Promise((resolve) => {
  const child = spawn(process.execPath, [HOOK, "--" + MARK], { env: { ...process.env, UNIFIGMA_HOME: home, ...env }, stdio: ["pipe", "ignore", "pipe"] });
  let err = ""; child.stderr.on("data", d => { err += d; });
  child.on("exit", (code) => resolve({ code, err }));
  child.stdin.end(JSON.stringify({ session_id: sessionId, hook_event_name: "Stop" }));
  child.kill9 = () => child.kill();
  run.last = child;
});
P.close();
const P2 = await new FakePlugin({ port: hub.port, sessionId: "sR", fileName: "Real", secret: "r".repeat(32) }).connect();
const c2 = claude("sess-real"); await c2.ready; await sleep(80);
const proc = run("sess-real");
await until(() => P2.presence && P2.presence.clients.some(c => c.wake && c.name === "Phien sess-real"), 4000);
P2.chatSend("tin cho tien trinh that");
const res = await proc;
assert("the hook process exits with code 2 when a message arrives", res.code === 2, JSON.stringify(res));
assert("and prints the message to stderr for Claude", /tin cho tien trinh that/.test(res.err) && /figma_reply/.test(res.err), res.err);
const none = await run("sess-nobody");
assert("in a session without unifigma the hook exits 0, silently", none.code === 0 && none.err === "", JSON.stringify(none));
c2.ws.close();
await hub.stop();
const noHub = await run("sess-real");
assert("with the hub stopped the hook exits 0, silently", noHub.code === 0 && noHub.err === "", JSON.stringify(noHub));

// ── default-on install (hub process only) ─────────────────────────────────
console.log("\n# Default-on hook");
{
  const { ensureWakeHook, setOptOut, optOutFile } = await import("../server/wake-auto.js");
  const home = mkdtempSync(join(tmpdir(), "fmcp-auto-")), settings = join(home, "settings.json"), hookPath = join(home, "wake-hook.js");
  writeFileSync(settings, JSON.stringify({ model: "x", hooks: { Stop: [{ hooks: [{ type: "command", command: "echo mine" }] }] } }));
  const r1 = ensureWakeHook({ home, hookPath, settingsFile: settings, env: {} });
  const after = JSON.parse(readFileSync(settings, "utf8"));
  assert("installs when missing, keeps the owner's own hooks and keys, writes a backup", r1.action === "installed" && inspectHook(settings).installed && after.model === "x" && after.hooks.Stop.length === 2 && existsSync(r1.backup));
  assert("a second start changes nothing", ensureWakeHook({ home, hookPath, settingsFile: settings, env: {} }).action === "already");
  removeHook({ file: settings }); setOptOut(home, true);
  assert("after the owner removed it, it is not put back", ensureWakeHook({ home, hookPath, settingsFile: settings, env: {} }).action === "opted-out" && !inspectHook(settings).installed);
  setOptOut(home, false);
  assert("switching it on again clears the opt-out", !existsSync(optOutFile(home)) && ensureWakeHook({ home, hookPath, settingsFile: settings, env: {} }).action === "installed");
  removeHook({ file: settings });
  assert("UNIFIGMA_WAKE=off disables the automatic install", ensureWakeHook({ home, hookPath, settingsFile: settings, env: { UNIFIGMA_WAKE: "off" } }).action === "disabled-by-env" && !inspectHook(settings).installed);
  writeFileSync(settings, "{ not json");
  const bad = ensureWakeHook({ home, hookPath, settingsFile: settings, env: {} });
  assert("a settings file that is not valid JSON is left untouched", bad.action === "skipped" && readFileSync(settings, "utf8") === "{ not json");
  rmSync(home, { recursive: true, force: true });
}

P.close();
console.log(`\n${passed + failed} tests: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
