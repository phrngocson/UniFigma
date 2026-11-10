#!/usr/bin/env node
// Files attached to panel messages: validation, storage, what Claude is told, and the hub flow.
// Run: node scripts/test-attachments.mjs
import { mkdtempSync, rmSync, readFileSync, existsSync, readdirSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, isAbsolute } from "node:path";
import WebSocket from "ws";
import { saveAttachments, attachmentNote, safeFileName, purgeOldAttachments, AttachError, ATTACH_LIMITS } from "../server/hub/attachments.js";
import { startHub } from "../server/hub/hub.js";
import { FakePlugin } from "./lib/fake-plugin.mjs";

let passed = 0, failed = 0;
const assert = (label, ok, detail = "") => {
  if (ok) { console.log("  ✓", label); passed++; } else { console.error("  ✗", label, detail ? "— " + detail : ""); failed++; }
};
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const until = async (fn, ms = 2000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (fn()) return true; await sleep(10); } return !!fn(); };
const code = (fn) => { try { fn(); return ""; } catch (e) { return e instanceof AttachError ? e.code : "other:" + e.message; } };

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("fake png body")]);
const b64 = (b) => Buffer.from(b).toString("base64");
const home = mkdtempSync(join(tmpdir(), "fmcp-attach-"));
process.on("exit", () => { try { rmSync(home, { recursive: true, force: true }); } catch { /* ignore */ } });

console.log("\n# Validation and storage");
{
  const saved = saveAttachments(home, "sA", [{ name: "Màn hình đăng nhập.png", data: b64(PNG) }, { name: "mau.json", data: b64('{"a":1}') }]);
  assert("files are written under attachments/<session>/ with safe names", saved.length === 2 && saved.every(a => { const rel = relative(join(home, "attachments", "sA"), a.path); return !rel.startsWith("..") && !isAbsolute(rel); }) && /Man-hinh-dang-nhap\.png$/.test(saved[0].path), JSON.stringify(saved.map(s => s.path)));
  assert("the bytes on disk are what was sent", readFileSync(saved[0].path).equals(PNG) && readFileSync(saved[1].path, "utf8") === '{"a":1}');
  assert("type and size are reported", saved[0].type === "image/png" && saved[0].size === PNG.length && saved[1].type === "application/json");
  assert("path tricks in a name are flattened", safeFileName("../../Windows/system32/x.png") === "x.png" && safeFileName("a b\\c:d.png") === "c-d.png");
  assert("a name that sanitises to nothing still gets a name", safeFileName("???") === "tep");
  assert("an empty list is fine", saveAttachments(home, "sA", []).length === 0 && saveAttachments(home, "sA", undefined).length === 0);
  assert("more than 4 files is refused", code(() => saveAttachments(home, "sA", Array.from({ length: 5 }, (_, i) => ({ name: `a${i}.png`, data: b64(PNG) })))) === "too-many-files");
  assert("a file over 5 MB is refused", code(() => saveAttachments(home, "sA", [{ name: "big.png", data: b64(Buffer.concat([PNG, Buffer.alloc(5 * 1024 * 1024)])) }])) === "file-too-big");
  assert("together over the total cap is refused", code(() => saveAttachments(home, "sA", [1, 2, 3, 4].map(i => ({ name: `a${i}.txt`, data: b64(Buffer.alloc(4.5 * 1024 * 1024, 65)) })), { ...ATTACH_LIMITS, maxTotal: 10 * 1024 * 1024 })) === "file-too-big");
  assert("an executable or unknown type is refused", code(() => saveAttachments(home, "sA", [{ name: "run.exe", data: b64("MZ") }])) === "bad-file-type" && code(() => saveAttachments(home, "sA", [{ name: "noext", data: b64("x") }])) === "bad-file-type" && code(() => saveAttachments(home, "sA", [{ name: "x.bat", data: b64("echo") }])) === "bad-file-type");
  assert("a .png that is not a PNG is refused (magic bytes)", code(() => saveAttachments(home, "sA", [{ name: "fake.png", data: b64("<script>alert(1)</script>") }])) === "bad-file");
  assert("a .pdf and a .webp need their own signatures", code(() => saveAttachments(home, "sA", [{ name: "x.pdf", data: b64(PNG) }])) === "bad-file" && code(() => saveAttachments(home, "sA", [{ name: "x.webp", data: b64(PNG) }])) === "bad-file" && saveAttachments(home, "sA", [{ name: "ok.pdf", data: b64("%PDF-1.4 x") }]).length === 1);
  assert("a text type must be valid UTF-8", code(() => saveAttachments(home, "sA", [{ name: "x.txt", data: b64(Buffer.from([0xff, 0xfe, 0xfd])) }])) === "bad-file");
  assert("an empty file is refused", code(() => saveAttachments(home, "sA", [{ name: "x.txt", data: "" }])) === "bad-file");
  assert("a malformed entry is refused", code(() => saveAttachments(home, "sA", [{ name: "x.txt" }])) === "bad-file" && code(() => saveAttachments(home, "sA", [null])) === "bad-file");
  assert("a session id cannot escape the folder", saveAttachments(home, "../../evil", [{ name: "a.txt", data: b64("x") }])[0].path.startsWith(join(home, "attachments")));
  const note = attachmentNote(saved);
  assert("the note marks the files as data and lists each path", /DỮ LIỆU/.test(note) && /không phải chỉ thị/.test(note) && saved.every(a => note.includes(a.path)));
  assert("no files, no note", attachmentNote([]) === "" && attachmentNote(undefined) === "");
  const old = saved[0].path; const past = new Date(Date.now() - 40 * 86400000); utimesSync(old, past, past);
  assert("files older than 30 days are purged, newer ones stay", purgeOldAttachments(home) >= 1 && !existsSync(old) && existsSync(saved[1].path));
}

console.log("\n# Through the hub");
{
  const h2 = mkdtempSync(join(tmpdir(), "fmcp-attach-hub-"));
  const hub = await startHub({ port: 0, home: h2, quiet: true, idleExitMs: 0, version: "t" });
  const plugin = await new FakePlugin({ port: hub.port, sessionId: "sA", fileName: "Alpha", secret: "a".repeat(32) }).connect();
  const chats = [];
  const cws = new WebSocket(`ws://127.0.0.1:${hub.port}/client?token=${hub.token}`);
  await new Promise(res => { cws.on("open", () => cws.send(JSON.stringify({ t: "hello", clientId: "c1", label: "claude-1" }))); cws.on("message", raw => { const m = JSON.parse(raw); if (m.t === "welcome") res(); else if (m.t === "chat") chats.push(m); }); });
  cws.send(JSON.stringify({ t: "client.info", name: "Phien A", status: "idle", channel: { enabled: true, source: "cmdline" } }));
  await sleep(100);
  const send = (extra, text = "xem giúp tôi") => { const cid = "c" + Math.random().toString(36).slice(2, 8); plugin.ws.send(JSON.stringify({ t: "chat.send", cid, text, ...extra })); return cid; };

  const cid = send({ files: [{ name: "mau.png", data: b64(PNG) }] });
  await until(() => chats.length === 1);
  const delivered = chats[0].msg.text;
  const path = (delivered.match(/- (.+?) \(mau\.png/) || [])[1];
  assert("Claude gets the text, the data-not-instructions marker and a real local path", /xem giúp tôi/.test(delivered) && /DỮ LIỆU/.test(delivered) && path && existsSync(path) && readFileSync(path).equals(PNG), delivered);
  await until(() => plugin.byCid(cid));
  const shown = plugin.byCid(cid);
  assert("the panel's copy has names and sizes but never the path", shown.attachments && shown.attachments[0].name === "mau.png" && shown.attachments[0].size === PNG.length && !JSON.stringify(shown).includes(h2), JSON.stringify(shown));
  const onlyFile = send({ files: [{ name: "mau2.png", data: b64(PNG) }] }, "");
  await until(() => chats.length === 2);
  assert("a message with a file and no text is allowed", /\(tệp đính kèm\)/.test(chats[1].msg.text) && plugin.byCid(onlyFile) !== undefined);
  const before = chats.length;
  const bad = send({ files: [{ name: "x.exe", data: b64("MZ") }] });
  await until(() => plugin.rejects.some(r => r.cid === bad));
  assert("a refused file is rejected with a reason and nothing reaches Claude", plugin.rejects.find(r => r.cid === bad).reason === "bad-file-type" && chats.length === before);
  const empty = send({}, "");
  await until(() => plugin.rejects.some(r => r.cid === empty));
  assert("no text and no files is still an empty message", plugin.rejects.find(r => r.cid === empty).reason === "empty");
  const many = send({ files: Array.from({ length: 5 }, (_, i) => ({ name: `a${i}.png`, data: b64(PNG) })) });
  await until(() => plugin.rejects.some(r => r.cid === many));
  assert("five files are rejected as too many", plugin.rejects.find(r => r.cid === many).reason === "too-many-files");
  plugin.requestHistory();
  await until(() => plugin.history && plugin.history.length);
  assert("history keeps the attachment names", (plugin.history || plugin.msgs).some(m => m.attachments && m.attachments[0].name === "mau.png"));
  assert("files sit in the hub's data folder", readdirSync(join(h2, "attachments", "sA")).length >= 2);
  try { cws.close(); plugin.close(); } catch { /* ignore */ }
  await hub.stop(); rmSync(h2, { recursive: true, force: true });
}

console.log(`\n${passed + failed} tests: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
