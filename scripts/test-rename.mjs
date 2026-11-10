#!/usr/bin/env node
// The rename from figma-ui-mcp to UniFigma must not strand anyone: old env vars, the old data folder,
// old hooks, the old Channels flag and a hub still running under the old name all keep working.
// Run: node scripts/test-rename.mjs
import net from "node:net";
import http from "node:http";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

import { readEnv } from "../server/env.js";
import { migrateLegacyHome, HUB_PROTOCOL } from "../server/hub/paths.js";
import { detectChannelMode } from "../server/claude-session.js";
import { installHook, removeHook, inspectHook, MARK } from "../server/wake-install.js";
import { startHub } from "../server/hub/hub.js";
import { HubClient } from "../server/hub-client.js";
import { FakePlugin } from "./lib/fake-plugin.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, "..", "server", "cli.js");
let passed = 0, failed = 0;
const assert = (label, ok, detail = "") => {
  if (ok) { console.log("  ✓", label); passed++; } else { console.error("  ✗", label, detail ? "— " + detail : ""); failed++; }
};
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const until = async (fn, ms = 4000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await fn()) return true; await sleep(20); } return !!(await fn()); };
const freePort = () => new Promise(r => { const s = net.createServer(); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });
const health = (port) => new Promise(r => http.get({ hostname: "127.0.0.1", port, path: "/health" }, res => { let d = ""; res.on("data", c => d += c); res.on("end", () => r(JSON.parse(d))); }).on("error", () => r(null)));
const tmp = mkdtempSync(join(tmpdir(), "fmcp-rename-"));
process.on("exit", () => { try { rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ } });
const stopHub = (home) => { try { const i = JSON.parse(readFileSync(join(home, "hub.json"), "utf8")); return new Promise(r => { const q = http.request({ hostname: "127.0.0.1", port: i.port, path: "/shutdown?force=1", method: "POST", headers: { "x-hub-token": i.token } }, res => { res.resume(); r(); }); q.on("error", r); q.end(); }); } catch { return Promise.resolve(); } };

console.log("\n# Environment variables");
assert("new name is read", readEnv("PORT", { UNIFIGMA_PORT: "1" }) === "1");
assert("old name still works", readEnv("PORT", { FIGMA_MCP_PORT: "2" }) === "2");
assert("new name wins when both are set", readEnv("PORT", { UNIFIGMA_PORT: "1", FIGMA_MCP_PORT: "2" }) === "1");
assert("an empty value counts as unset", readEnv("PORT", { UNIFIGMA_PORT: "", FIGMA_MCP_PORT: "2" }) === "2" && readEnv("PORT", {}) === undefined);

console.log("\n# Data folder migration");
{
  const base = join(tmp, "new"), legacy = join(tmp, "old");
  mkdirSync(join(legacy, "chat"), { recursive: true });
  writeFileSync(join(legacy, "chat", "s-1.jsonl"), '{"op":"msg"}\n');
  writeFileSync(join(legacy, "trust.json"), '{"s-1":"hash"}');
  writeFileSync(join(legacy, "wake.json"), '{"verifiedAt":1}');
  writeFileSync(join(legacy, "hub.json"), '{"pid":1,"port":1,"token":"dead"}');
  const r = migrateLegacyHome(base, legacy);
  assert("history, trust and wake state are copied", r.migrated && existsSync(join(base, "chat", "s-1.jsonl")) && readFileSync(join(base, "trust.json"), "utf8").includes("hash") && existsSync(join(base, "wake.json")), JSON.stringify(r));
  assert("the stale hub.json is not copied", !existsSync(join(base, "hub.json")));
  assert("the old folder is left untouched", existsSync(join(legacy, "chat", "s-1.jsonl")) && existsSync(join(legacy, "hub.json")));
  writeFileSync(join(legacy, "trust.json"), '{"changed":true}');
  const again = migrateLegacyHome(base, legacy);
  assert("runs once: a second call does nothing", again.migrated === false && readFileSync(join(base, "trust.json"), "utf8").includes("hash"));
}
{
  const base = join(tmp, "new2"), legacy = join(tmp, "old2");
  mkdirSync(base, { recursive: true }); mkdirSync(legacy, { recursive: true });
  writeFileSync(join(base, "trust.json"), '{"mine":1}'); writeFileSync(join(legacy, "trust.json"), '{"theirs":1}');
  migrateLegacyHome(base, legacy);
  assert("never overwrites data the new folder already has", readFileSync(join(base, "trust.json"), "utf8") === '{"mine":1}');
  assert("nothing to migrate from a missing folder", migrateLegacyHome(join(tmp, "n3"), join(tmp, "does-not-exist")).migrated === false);
}

console.log("\n# Channels flag under either name");
{
  const flag = (name) => `claude.exe --dangerously-load-development-channels server:${name} --model x`;
  assert("server:unifigma is ours", detectChannelMode(flag("unifigma"), {}).enabled === true);
  assert("server:figma-ui-mcp (old config key) is still ours", detectChannelMode(flag("figma-ui-mcp"), {}).enabled === true);
  assert("another server name is not", detectChannelMode(flag("other"), {}).enabled === false);
  assert("the old env switch still forces it", detectChannelMode("claude.exe", { FIGMA_MCP_CHANNEL: "on" }).enabled === true);
  assert("the new env switch wins over the old", detectChannelMode(flag("unifigma"), { UNIFIGMA_CHANNEL: "off", FIGMA_MCP_CHANNEL: "on" }).enabled === false);
}

console.log("\n# Hooks installed under the old name");
{
  const file = join(tmp, "settings.json");
  const old = { hooks: { SessionStart: [{ hooks: [{ type: "command", command: 'node "D:/x/wake-hook.js" --figma-ui-mcp-wake', async: true, asyncRewake: true }] }], Stop: [{ hooks: [{ type: "command", command: 'node "D:/x/wake-hook.js" --figma-ui-mcp-wake', async: true, asyncRewake: true }] }] } };
  writeFileSync(file, JSON.stringify(old));
  assert("an old hook is still recognised as installed", inspectHook(file).installed === true);
  const r = installHook({ file, hookPath: "D:/new/wake-hook.js" });
  const j = JSON.parse(readFileSync(file, "utf8"));
  assert("installing upgrades it in place: new mark, one entry per event", r.changed && j.hooks.Stop.length === 1 && j.hooks.Stop[0].hooks[0].command === 'node "D:/new/wake-hook.js" --' + MARK, JSON.stringify(j.hooks.Stop));
  writeFileSync(file, JSON.stringify(old));
  removeHook({ file });
  assert("removing strips old-name hooks too", !JSON.parse(readFileSync(file, "utf8")).hooks);
}

console.log("\n# A hub still running under the old name is replaced");
{
  const legacyDir = join(tmp, "legacy-hub"), newDir = join(tmp, "new-hub");
  const port = await freePort();
  const oldHub = await startHub({ port, home: legacyDir, quiet: true, idleExitMs: 0, version: "2.8.0" });
  assert("the old hub is up and holds the port", (await health(port)) !== null);
  const pkgVersionForClient = JSON.parse(readFileSync(join(HERE, "..", "package.json"), "utf8")).version;
  const c = new HubClient({ home: newDir, port, version: pkgVersionForClient, legacyHome: legacyDir });
  await c.connect();
  const h = await health(port);
  const pkgVersion = JSON.parse(readFileSync(join(HERE, "..", "package.json"), "utf8")).version;
  assert("the new client took the port: a separate hub process of this package version answers", h && h.pid !== process.pid && h.version === pkgVersion && h.protocol === HUB_PROTOCOL, JSON.stringify(h));
  assert("the new hub lives in the new data folder", existsSync(join(newDir, "hub.json")));
  c.close();
  await stopHub(newDir);
  await oldHub.stop().catch(() => {});
  await sleep(300);
}
{
  const legacyDir = join(tmp, "busy-hub"), newDir = join(tmp, "busy-new");
  const port = await freePort();
  const oldHub = await startHub({ port, home: legacyDir, quiet: true, idleExitMs: 0, version: "2.8.0" });
  const P = await new FakePlugin({ port, sessionId: "sB", fileName: "Busy", handler: () => new Promise(() => {}) }).connect();
  const busyClient = new HubClient({ home: legacyDir, port, version: "2.8.0", legacyHome: null });
  await busyClient.connect();
  busyClient.sendOperation("slow", {}, "sB").catch(() => {});         // an operation that never finishes
  await sleep(150);
  const c = new HubClient({ home: newDir, port, version: "3.0.0", legacyHome: legacyDir });
  const t0 = Date.now();
  let err = null; try { await c.connect(); } catch (e) { err = e; }
  assert("a hub with work in flight is not killed: a clear error instead", err && /still busy/.test(err.message), err && err.message);
  assert("and the old hub is still alive afterwards", (await health(port)) !== null);
  void t0;
  busyClient.close(); c.close(); P.close();
  await oldHub.stop();
}

console.log("\n# A real MCP process using only the old env names");
{
  const home = join(tmp, "legacy-env"), port = await freePort();
  const env = { ...process.env, FIGMA_MCP_HOME: home, FIGMA_MCP_PORT: String(port) };
  delete env.UNIFIGMA_HOME; delete env.UNIFIGMA_PORT;
  const client = new Client({ name: "compat", version: "1" }, { capabilities: {} });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [CLI], env, stderr: "pipe" }));
  assert("the hub starts in the folder and on the port the old variables named", await until(() => existsSync(join(home, "hub.json")), 8000));
  const st = JSON.parse((await client.callTool({ name: "figma_status", arguments: {} })).content[0].text);
  assert("status reports the new hub", st.hub && st.hub.port === port, JSON.stringify(st.hub));
  assert("the server calls itself unifigma", client.getServerVersion().name === "unifigma", JSON.stringify(client.getServerVersion()));
  await client.close();
  await stopHub(home);
}

console.log(`\n${passed + failed} tests: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
