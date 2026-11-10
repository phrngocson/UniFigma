#!/usr/bin/env node
// Transcript turn parser + tail. Fixtures are synthetic; no real conversation is read.
// Run: node scripts/test-transcript.mjs
import { mkdtempSync, mkdirSync, writeFileSync, appendFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { TurnParser, TranscriptTail, findTranscript } from "../server/transcript-tail.js";

let passed = 0, failed = 0;
const assert = (label, ok, detail = "") => {
  if (ok) { console.log("  ✓", label); passed++; } else { console.error("  ✗", label, detail ? "— " + detail : ""); failed++; }
};
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const iso = (n) => new Date(1_790_000_000_000 + n * 1000).toISOString();
const L = (o) => JSON.stringify(o) + "\n";
const user = (text, n, extra = {}) => L({ type: "user", timestamp: iso(n), message: { role: "user", content: text }, ...extra });
const toolResult = (n) => L({ type: "user", timestamp: iso(n), message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "ok" }] } });
const asst = (id, blocks, stop, n, extra = {}) => L({ type: "assistant", timestamp: iso(n), message: { id, role: "assistant", content: blocks, stop_reason: stop }, ...extra });
const text = (t) => ({ type: "text", text: t });
const toolUse = { type: "tool_use", id: "t1", name: "figma_write", input: {} };

console.log("\n# Parsing turns");
{
  const p = new TurnParser();
  const turns = p.feed(
    user("Them nut chon nhieu", 1) +
    asst("m1", [text("De minh xem cau truc.")], null, 2) + asst("m1", [toolUse], "tool_use", 3) +
    toolResult(4) +
    asst("m2", [text("Xong. Da them **thanh chon**.")], null, 5) + asst("m2", [text("Con mot loi nho.")], "end_turn", 6)
  );
  assert("one finished turn", turns.length === 1, JSON.stringify(turns));
  assert("it carries the prompt", turns[0].userText === "Them nut chon nhieu");
  assert("the final answer is the last assistant message, all its text blocks", turns[0].finalText === "Xong. Da them **thanh chon**.\n\nCon mot loi nho.", JSON.stringify(turns[0].finalText));
  assert("commentary before tool calls is not the final answer", !/xem cau truc/.test(turns[0].finalText));
  assert("timestamps come from the transcript", turns[0].startTs === Date.parse(iso(1)) && turns[0].endTs === Date.parse(iso(6)));
}
{
  const p = new TurnParser();
  const t1 = p.feed(user("a", 1) + asst("m1", [text("A.")], "end_turn", 2));
  const t2 = p.feed(user("b", 3) + asst("m2", [text("B.")], "end_turn", 4));
  assert("consecutive turns are reported separately, in order", t1.length === 1 && t2.length === 1 && t1[0].finalText === "A." && t2[0].finalText === "B.");
}
{
  const p = new TurnParser();
  const t = p.feed(user("x", 1) + asst("m1", [text("hello")], null, 2) + user("y", 3));
  assert("an interrupted turn (no end_turn) reports nothing", t.length === 0);
  const t2 = p.feed(asst("m2", [text("answer to y")], "end_turn", 4));
  assert("the next prompt starts a clean turn", t2.length === 1 && t2[0].userText === "y" && t2[0].finalText === "answer to y");
}
{
  const p = new TurnParser();
  const t = p.feed(user("x", 1) + asst("s1", [text("sub-agent says hi")], "end_turn", 2, { isSidechain: true }) + asst("m1", [text("real")], "end_turn", 3));
  assert("sub-agent (sidechain) messages are ignored", t.length === 1 && t[0].finalText === "real");
}
{
  const p = new TurnParser();
  const full = user("split", 1) + asst("m1", [text("whole answer")], "end_turn", 2);
  const cut = Math.floor(full.length * 0.6);
  const a = p.feed(full.slice(0, cut)), b = p.feed(full.slice(cut));
  assert("a line cut across two reads is reassembled", a.length === 0 && b.length === 1 && b[0].finalText === "whole answer");
  assert("garbage lines are skipped", new TurnParser().feed("not json\n{bad\n\n" + user("ok", 1) + asst("m", [text("fine")], "end_turn", 2)).length === 1);
  assert("a turn with only tool calls and no text yields no message", new TurnParser().feed(user("q", 1) + asst("m", [toolUse], "end_turn", 2)).length === 0);
  assert("content as text blocks (not a string) counts as a prompt", new TurnParser().feed(L({ type: "user", timestamp: iso(1), message: { role: "user", content: [text("block prompt")] } }) + asst("m", [text("r")], "end_turn", 2))[0].userText === "block prompt");
  const long = new TurnParser().feed(user("p", 1) + asst("m", [text("z".repeat(50000))], "end_turn", 2))[0];
  assert("very long answers are capped", long.finalText.length <= 20001);
}

console.log("\n# Tailing a real file");
const home = mkdtempSync(join(tmpdir(), "fmcp-tr-"));
process.on("exit", () => { try { rmSync(home, { recursive: true, force: true }); } catch { /* ignore */ } });
const SID = "11111111-2222-3333-4444-555555555555";
const dir = join(home, ".claude", "projects", "D--Some-Project");
mkdirSync(dir, { recursive: true });
const file = join(dir, SID + ".jsonl");
writeFileSync(file, user("OLD history prompt", 1) + asst("o1", [text("OLD answer")], "end_turn", 2));
assert("finds the transcript by session id across project folders", findTranscript(SID, home) === file);
assert("unknown or unsafe ids find nothing", findTranscript("../x", home) === null && findTranscript("deadbeef", home) === null);
const got = [];
const tail = new TranscriptTail({ sessionId: SID, home, pollMs: 40, onTurn: (t) => got.push(t) });
tail.start();
await sleep(150);
assert("history that existed before we started is never replayed", got.length === 0);
appendFileSync(file, user("New request", 10) + asst("n1", [text("New answer")], "end_turn", 11));
await sleep(250);
assert("a turn written later is reported", got.length === 1 && got[0].userText === "New request" && got[0].finalText === "New answer", JSON.stringify(got));
appendFileSync(file, user("Half", 20) + asst("h1", [text("partial")], "end_turn", 21).slice(0, 40));
await sleep(150);
appendFileSync(file, asst("h1", [text("partial")], "end_turn", 21).slice(40));
await sleep(250);
assert("a record written in two pieces still arrives once", got.length === 2 && got[1].finalText === "partial", JSON.stringify(got.map(g => g.finalText)));
writeFileSync(file, user("Rewritten", 30) + asst("r1", [text("after rewrite")], "end_turn", 31));
await sleep(200);
appendFileSync(file, user("Later", 40) + asst("l1", [text("later answer")], "end_turn", 41));
await sleep(250);
assert("a rewritten (shorter) file resyncs instead of breaking", got.some(g => g.finalText === "later answer"), JSON.stringify(got.map(g => g.finalText)));
tail.stop();
const ghost = new TranscriptTail({ sessionId: "00000000-0000-0000-0000-000000000000", home, pollMs: 30, onTurn: () => { throw new Error("must not fire"); } });
ghost.start(); await sleep(120); ghost.stop();
assert("a session with no transcript is simply quiet", true);

console.log(`\n${passed + failed} tests: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
