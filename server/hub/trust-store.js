// Trust on first use for Figma files. The plugin keeps a random secret inside the
// document (pluginData) and presents it on every connection; the hub remembers
// its hash per session id. Another local process can then not impersonate a file
// the hub already knows, because it cannot read the secret out of the document.
//   "new"    first sighting, hash stored
//   "ok"     secret matches
//   "bad"    secret missing or different for a known file -> reject
//   "legacy" no secret and the file is unknown (an old plugin): allowed, but no chat
import crypto from "node:crypto";
import { existsSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import { join } from "node:path";

const sha = (s) => crypto.createHash("sha256").update(String(s)).digest("hex");

export class TrustStore {
  constructor(home, { persist = true } = {}) {
    this.path = join(home, "trust.json");
    this.persist = persist;
    this.map = {};
    if (persist && existsSync(this.path)) {
      try { this.map = JSON.parse(readFileSync(this.path, "utf8")) || {}; } catch { this.map = {}; }
    }
  }

  check(sessionId, secret) {
    const known = this.map[sessionId];
    const hasSecret = typeof secret === "string" && secret.length >= 16;
    if (known) {
      if (!hasSecret) return "bad";
      const a = Buffer.from(known), b = Buffer.from(sha(secret));
      return a.length === b.length && crypto.timingSafeEqual(a, b) ? "ok" : "bad";
    }
    if (!hasSecret) return "legacy";
    this.map[sessionId] = sha(secret);
    this.#save();
    return "new";
  }

  forget(sessionId) { if (this.map[sessionId]) { delete this.map[sessionId]; this.#save(); } }

  #save() {
    if (!this.persist) return;
    const tmp = this.path + ".tmp";
    writeFileSync(tmp, JSON.stringify(this.map), { mode: 0o600 });
    renameSync(tmp, this.path);
  }
}
