#!/usr/bin/env node
// Serves the panel UI with a fake hub so it can be viewed and screenshotted without Figma.
//   node scripts/preview-ui.mjs [port]      then open http://localhost:5179/?s=chat
// Params: s=chat|empty|none|busy|multi|error|long|offline|info   theme=dark   both=1   auto=1   open=pick|info
import http from "node:http";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..");
const port = parseInt(process.argv[2] || "5179", 10);

const PAGE = `<!doctype html><html lang="vi"><head><meta charset="utf-8"><title>Panel preview</title>
<style>
  body{margin:0;min-height:100vh;background:#8a8f98;font:13px system-ui;display:flex;gap:32px;align-items:flex-start;justify-content:center;padding:32px;flex-wrap:wrap}
  figure{margin:0}
  figcaption{color:#fff;margin:0 0 8px 4px;font-weight:600;text-shadow:0 1px 2px rgba(0,0,0,.4)}
  iframe{display:block;border:0;border-radius:10px;box-shadow:0 12px 40px rgba(0,0,0,.35);width:380px;height:600px;background:#fff}
</style></head><body>
<script>
  var q = new URLSearchParams(location.search), both = q.get("both") === "1";
  var themes = both ? ["light", "dark"] : [q.get("theme") === "dark" ? "dark" : "light"];
  var frames = [], store = {}, secret = "";
  themes.forEach(function (t) {
    var p = new URLSearchParams(location.search); p.set("theme", t);
    var fig = document.createElement("figure"), cap = document.createElement("figcaption"), f = document.createElement("iframe");
    cap.textContent = t === "dark" ? "Tối" : "Sáng"; f.src = "/ui.html?" + p.toString();
    fig.appendChild(cap); fig.appendChild(f); document.body.appendChild(fig); frames.push(f);
  });
  function info() { return { type: "session-info", sessionId: "s-demo1234", secret: secret, fileName: "UniPad", pages: [{ id: "0:1", name: "Page 1" }], currentPageId: "0:1", editorType: "figma" }; }
  window.addEventListener("message", function (e) {
    var pm = e.data && e.data.pluginMessage; if (!pm) return;
    var post = function (o) { e.source.postMessage({ pluginMessage: o }, "*"); };
    if (pm.type === "ui-ready" || pm.type === "get-meta") post(info());
    else if (pm.type === "set-secret") { if (!secret) secret = pm.secret; post(info()); }
    else if (pm.type === "regen-session") { secret = ""; post(info()); }
    else if (pm.type === "storage-get") post({ type: "storage", key: pm.key, value: store[pm.key] === undefined ? null : store[pm.key] });
    else if (pm.type === "storage-set") store[pm.key] = pm.value;
    else if (pm.type === "resize") frames.forEach(function (f) { if (f.contentWindow === e.source) { f.style.width = Math.max(320, Math.min(720, pm.width)) + "px"; f.style.height = Math.max(420, Math.min(1000, pm.height)) + "px"; } });
  });
</script></body></html>`;

http.createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  if (url.pathname === "/") { res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }); return res.end(PAGE); }
  if (url.pathname === "/ui.html") {
    const html = readFileSync(join(ROOT, "plugin", "ui.html"), "utf8").replace("<head>", '<head><script src="/mock.js"></script>');
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
    return res.end(html);
  }
  if (url.pathname === "/mock.js") { res.writeHead(200, { "Content-Type": "text/javascript", "Cache-Control": "no-store" }); return res.end(readFileSync(join(HERE, "lib", "preview-mock.js"))); }
  res.writeHead(404); res.end("not found");
}).listen(port, "127.0.0.1", () => console.log("preview on http://localhost:" + port + "/?s=chat&both=1"));
