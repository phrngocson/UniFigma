// Follows the transcript of the Claude Code session that spawned this MCP process and reports
// each finished turn: the prompt that started it and the final answer. The hub shows these in the
// panel only for turns that touched a Figma file, so the panel reads: request, operations, answer.
//
// The transcript is Claude Code's own file (~/.claude/projects/<project>/<sessionId>.jsonl).
// Its layout is observed, not documented: every failure path here degrades to "no final message
// from the transcript" and the panel still has figma_reply.
import { existsSync, openSync, readSync, closeSync, statSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const MAX_PROMPT = 4000, MAX_FINAL = 20000;
const clip = (s, n) => (s.length > n ? s.slice(0, n) + "…" : s);

// Pulls finished turns out of a stream of JSONL text. Feed it chunks; it keeps the partial last line.
export class TurnParser {
  constructor() {
    this.buf = "";
    this.turn = null;            // { userText, startTs }
    this.texts = new Map();      // assistant message id -> text blocks seen so far
  }

  feed(chunk) {
    const done = [];
    this.buf += chunk;
    let nl;
    while ((nl = this.buf.indexOf("\n")) !== -1) {
      const line = this.buf.slice(0, nl); this.buf = this.buf.slice(nl + 1);
      if (!line.trim()) continue;
      let rec; try { rec = JSON.parse(line); } catch { continue; }
      const t = this.#line(rec);
      if (t) done.push(t);
    }
    return done;
  }

  #line(rec) {
    if (!rec || rec.isSidechain) return null;                      // sub-agent chatter is not the conversation
    const msg = rec.message;
    if (rec.type === "user" && msg) {
      const text = promptText(msg.content);
      if (text === null) return null;                              // a tool result, not a new prompt
      this.turn = { userText: clip(text, MAX_PROMPT), startTs: Date.parse(rec.timestamp) || Date.now() };
      this.texts.clear();
      return null;
    }
    if (rec.type === "assistant" && msg && Array.isArray(msg.content)) {
      const id = msg.id || "_";
      const blocks = this.texts.get(id) || [];
      for (const c of msg.content) if (c && c.type === "text" && typeof c.text === "string" && c.text.trim()) blocks.push(c.text);
      this.texts.set(id, blocks);
      if (msg.stop_reason === "end_turn" && this.turn) {
        const finalText = (this.texts.get(id) || []).join("\n\n").trim();
        const turn = { userText: this.turn.userText, finalText: clip(finalText, MAX_FINAL), startTs: this.turn.startTs, endTs: Date.parse(rec.timestamp) || Date.now() };
        this.turn = null; this.texts.clear();
        return finalText ? turn : null;
      }
    }
    return null;
  }
}

// A user line starts a turn only if it carries prompt text; tool results are user lines too.
function promptText(content) {
  if (typeof content === "string") return content.trim() ? content : null;
  if (!Array.isArray(content)) return null;
  if (content.some(c => c && c.type === "tool_result")) return null;
  const t = content.filter(c => c && c.type === "text" && typeof c.text === "string").map(c => c.text).join("\n").trim();
  return t || null;
}

export function findTranscript(sessionId, home = homedir()) {
  if (!sessionId || /[^A-Za-z0-9-]/.test(sessionId)) return null;
  const root = join(home, ".claude", "projects");
  try {
    for (const dir of readdirSync(root)) {
      const p = join(root, dir, sessionId + ".jsonl");
      if (existsSync(p)) return p;
    }
  } catch { /* no projects dir */ }
  return null;
}

// Tails the file from its current end; calls onTurn for each finished turn.
export class TranscriptTail {
  constructor({ sessionId, home, onTurn, pollMs = 1000 }) {
    Object.assign(this, { sessionId, home, onTurn, pollMs });
    this.parser = new TurnParser();
    this.path = null; this.offset = 0; this.timer = null;
  }

  start() {
    this.timer = setInterval(() => this.poll(), this.pollMs);
    if (this.timer.unref) this.timer.unref();
    this.poll();
  }
  stop() { clearInterval(this.timer); }

  poll() {
    try {
      if (!this.path) {
        this.path = findTranscript(this.sessionId, this.home);
        if (!this.path) return;
        this.offset = statSync(this.path).size;                    // start at the end: never replay history
        return;
      }
      const size = statSync(this.path).size;
      if (size < this.offset) { this.offset = size; this.parser = new TurnParser(); return; }   // rewritten: resync
      if (size === this.offset) return;
      const len = Math.min(size - this.offset, 4 * 1024 * 1024);
      const buf = Buffer.alloc(len);
      const fd = openSync(this.path, "r");
      try { readSync(fd, buf, 0, len, this.offset); } finally { closeSync(fd); }
      this.offset += len;
      for (const turn of this.parser.feed(buf.toString("utf8"))) this.onTurn(turn);
    } catch { /* transient: file locked or removed; try again next tick */ }
  }
}
