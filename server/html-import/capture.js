// Headless capture of a page's layout through the Chrome DevTools Protocol, using an installed Edge or Chrome and
// Node's built-in WebSocket: no npm dependency. The browser is started offline (every host except localhost is
// unresolvable), so imported HTML cannot call out; it is killed and its profile removed afterwards.
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { readEnv } from "../env.js";

const CANDIDATES = [
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe", "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe", "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
  "/usr/bin/microsoft-edge", "/usr/bin/google-chrome", "/usr/bin/chromium", "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
];

export function findBrowser(env = process.env) {
  const own = readEnv("BROWSER", env);
  if (own) { if (!existsSync(own)) throw new Error(`UNIFIGMA_BROWSER points at "${own}", which does not exist`); return own; }
  const found = CANDIDATES.find(existsSync);
  if (!found) throw new Error("no Edge or Chrome found. Install one, or set UNIFIGMA_BROWSER to its executable path.");
  return found;
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// This function is serialised and run INSIDE the page. It must not reference anything from this module.
function capturePage(rootSel, maxNodes) {
  const root = document.querySelector(rootSel || "body");
  if (!root) throw new Error("selector not found: " + rootSel);
  const rr = root.getBoundingClientRect(), warn = {}, bump = (k) => { warn[k] = (warn[k] || 0) + 1; };
  let count = 0;
  const clear = (c) => !c || c === "transparent" || /^rgba\(\s*\d+,\s*\d+,\s*\d+,\s*0\s*\)$/.test(c);
  const px = (v) => parseFloat(v) || 0;
  const toData = (src) => fetch(src).then(r => r.blob()).then(b => new Promise(res => { if (/svg/.test(b.type)) { b.text().then(t => res({ svg: t })); return; } const f = new FileReader(); f.onload = () => res({ data: f.result }); f.readAsDataURL(b); })).catch(() => null);
  const transformText = (t, tt) => (tt === "uppercase" ? t.toUpperCase() : tt === "lowercase" ? t.toLowerCase() : tt === "capitalize" ? t.replace(/\b\w/g, c => c.toUpperCase()) : t);
  function radii(cs) { return [px(cs.borderTopLeftRadius), px(cs.borderTopRightRadius), px(cs.borderBottomRightRadius), px(cs.borderBottomLeftRadius)]; }
  function fontOf(cs) {
    const fam = (cs.fontFamily || "").split(",")[0].replace(/["']/g, "").trim();
    const lh = cs.lineHeight === "normal" ? null : px(cs.lineHeight), ls = cs.letterSpacing === "normal" ? 0 : px(cs.letterSpacing);
    return { family: fam, size: px(cs.fontSize), weight: parseInt(cs.fontWeight, 10) || 400, color: cs.color, lh, ls, align: cs.textAlign === "start" ? "left" : cs.textAlign === "end" ? "right" : cs.textAlign, underline: /underline/.test(cs.textDecorationLine), italic: cs.fontStyle === "italic" };
  }

  async function walk(el, isRoot) {
    if (count > maxNodes) { bump("truncated"); return []; }
    const cs = getComputedStyle(el), tag = el.tagName.toLowerCase();
    if (["script", "style", "link", "meta", "head", "title", "noscript", "template"].includes(tag)) return [];
    if (cs.display === "none" || cs.visibility === "hidden") return [];
    if (["canvas", "video", "iframe", "object", "embed"].includes(tag)) { bump("skipped " + tag); return []; }
    if (cs.transform && cs.transform !== "none") bump("transform ignored");
    const r = el.getBoundingClientRect();
    const kids = [];
    const x = r.left - rr.left, y = r.top - rr.top, w = r.width, h = r.height;
    if (tag === "svg") {
      const c = el.cloneNode(true); c.setAttribute("xmlns", "http://www.w3.org/2000/svg"); c.setAttribute("width", String(w)); c.setAttribute("height", String(h));
      if (!c.getAttribute("viewBox") && el.viewBox && el.viewBox.baseVal && el.viewBox.baseVal.width) c.setAttribute("viewBox", [el.viewBox.baseVal.x, el.viewBox.baseVal.y, el.viewBox.baseVal.width, el.viewBox.baseVal.height].join(" "));
      count++; return [{ k: "svg", x, y, w, h, markup: c.outerHTML.replace(/currentColor/g, cs.color), name: el.getAttribute("aria-label") || "svg" }];
    }
    if (tag === "img") {
      count++; const d = await toData(el.currentSrc || el.src);
      const base = { x, y, w, h, radius: radii(cs), name: el.alt || "image", fit: cs.objectFit };
      if (d && d.svg) return [{ ...base, k: "svg", markup: d.svg }];
      if (d && d.data) return [{ ...base, k: "img", data: d.data }];
      bump("image not loaded"); return [{ k: "box", x, y, w, h, bg: "rgba(128,128,128,0.2)", radius: radii(cs), sides: [], name: "image (missing)", kids: [] }];
    }
    const bg = clear(cs.backgroundColor) ? null : cs.backgroundColor;
    const bgImage = cs.backgroundImage && cs.backgroundImage !== "none" ? cs.backgroundImage : null;
    if (bgImage && !/gradient\(/.test(bgImage)) bump("background-image url ignored");
    const sides = ["Top", "Right", "Bottom", "Left"].map(s => ({ w: px(cs["border" + s + "Width"]), c: cs["border" + s + "Color"], s: cs["border" + s + "Style"] }));
    const shadow = cs.boxShadow && cs.boxShadow !== "none" ? cs.boxShadow : null;
    const clip = cs.overflow !== "visible" && cs.overflow !== "";
    const node = { k: "box", x, y, w, h, bg, bgImage: bgImage && /gradient\(/.test(bgImage) ? bgImage : null, radius: radii(cs), sides, shadow, opacity: parseFloat(cs.opacity), clip, name: tag + (el.id ? "#" + el.id : el.classList.length ? "." + el.classList[0] : ""), kids };
    count++;
    if (tag === "input" || tag === "textarea") {
      const t = el.value || el.placeholder || "";
      if (t) { const pl = px(cs.paddingLeft), pt = px(cs.paddingTop); kids.push({ k: "text", x: x + px(cs.borderLeftWidth) + pl, y: y + px(cs.borderTopWidth) + pt, w: w - 2 * pl, h: px(cs.fontSize) * 1.3, text: t, font: fontOf(cs), lines: 1, dim: !el.value }); count++; }
      return [node];
    }
    for (const c of el.childNodes) {
      if (c.nodeType === 3) {
        const raw = c.textContent; if (!raw || !raw.trim()) continue;
        const range = document.createRange(); range.selectNodeContents(c);
        const rects = [...range.getClientRects()].filter(q => q.width > 0.5), b = range.getBoundingClientRect();
        if (!rects.length) continue;
        const pre = /^pre/.test(cs.whiteSpace);
        let text = pre ? raw : raw.replace(/\s+/g, " ").trim();
        text = transformText(text, cs.textTransform);
        const tops = new Set(rects.map(q => Math.round(q.top / 2)));
        kids.push({ k: "text", x: b.left - rr.left, y: b.top - rr.top, w: b.width, h: b.height, text, font: fontOf(cs), lines: tops.size }); count++;
      } else if (c.nodeType === 1) {
        const sub = await walk(c, false); for (const s of sub) kids.push(s);
      }
    }
    return [node];
  }
  return (document.fonts && document.fonts.ready ? document.fonts.ready : Promise.resolve()).then(() => walk(root, true)).then(tree => ({ width: rr.width, height: rr.height, tree: tree[0], nodes: count, warnings: warn }));
}

class Cdp {
  constructor(ws) { this.ws = ws; this.id = 0; this.pending = new Map(); this.events = []; ws.addEventListener("message", ev => { const m = JSON.parse(ev.data); if (m.id && this.pending.has(m.id)) { const p = this.pending.get(m.id); this.pending.delete(m.id); if (m.error) p.rej(new Error(m.error.message)); else p.res(m.result); } else if (m.method) this.events.push(m.method); }); }
  send(method, params = {}) { const id = ++this.id; return new Promise((res, rej) => { this.pending.set(id, { res, rej }); this.ws.send(JSON.stringify({ id, method, params })); }); }
  async waitEvent(name, ms) { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (this.events.includes(name)) return true; await sleep(30); } return false; }
}

export async function captureHtml({ html, file, url, selector, width = 1280, height = 800, maxNodes = 1500, cwd = process.cwd(), env = process.env }) {
  const profile = mkdtempSync(path.join(tmpdir(), "unifigma-browser-"));
  let child, target;
  try {
    if (html) { const f = path.join(profile, "page.html"); writeFileSync(f, html); target = pathToFileURL(f).href; }
    else if (file) {
      const abs = path.resolve(cwd, file), rel = path.relative(cwd, abs);
      if (rel.startsWith("..") || path.isAbsolute(rel)) throw new Error(`refusing to read "${abs}": the HTML file must be inside the project folder`);
      if (!existsSync(abs)) throw new Error(`file not found: ${abs}`);
      target = pathToFileURL(abs).href;
    } else if (url) {
      if (!/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/i.test(url)) throw new Error("url must be a local dev server (http://localhost:PORT/...). For anything else, save the page into the project and pass file.");
      target = url;
    } else throw new Error("give html (markup), file (an .html in the project) or url (http://localhost:...)");

    const exe = findBrowser(env);
    child = spawn(exe, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", "--disable-gpu", "--hide-scrollbars", "--force-device-scale-factor=1", "--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE localhost , EXCLUDE 127.0.0.1", `--window-size=${width},${height}`, "about:blank"], { stdio: "ignore", windowsHide: true });
    let spawnErr = null; child.on("error", e => { spawnErr = e; });
    const portFile = path.join(profile, "DevToolsActivePort");
    for (let i = 0; i < 100 && !existsSync(portFile); i++) { if (spawnErr) throw new Error("could not start the browser: " + spawnErr.message); await sleep(100); }
    if (!existsSync(portFile)) throw new Error("the browser did not open its debugging port within 10 s");
    const port = Number(readFileSync(portFile, "utf8").split(/\r?\n/)[0]);
    let list = []; for (let i = 0; i < 50 && !list.length; i++) { try { list = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).filter(t => t.type === "page"); } catch { /* retry */ } if (!list.length) await sleep(100); }
    if (!list.length) throw new Error("the browser has no page to drive");
    const ws = new WebSocket(list[0].webSocketDebuggerUrl);
    await new Promise((res, rej) => { ws.addEventListener("open", res, { once: true }); ws.addEventListener("error", () => rej(new Error("could not connect to the browser")), { once: true }); });
    const cdp = new Cdp(ws);
    await cdp.send("Page.enable"); await cdp.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
    await cdp.send("Page.navigate", { url: target });
    if (!(await cdp.waitEvent("Page.loadEventFired", 20000))) throw new Error("the page did not finish loading within 20 s");
    const r = await cdp.send("Runtime.evaluate", { expression: `(${capturePage.toString()})(${JSON.stringify(selector || null)}, ${maxNodes})`, awaitPromise: true, returnByValue: true });
    ws.close();
    if (r.exceptionDetails) throw new Error("capture failed: " + ((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text));
    return r.result.value;
  } finally {
    // Edge keeps helper processes (gpu, crashpad) that hold files in the profile; on Windows kill the whole tree.
    try {
      if (child && child.pid) {
        if (process.platform === "win32") await new Promise(res => { const k = spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true }); k.on("error", res); k.on("exit", res); });
        else child.kill("SIGKILL");
      }
    } catch { /* already gone */ }
    for (let i = 0; i < 10; i++) {
      try { rmSync(profile, { recursive: true, force: true }); break; } catch { await sleep(300); }
    }
  }
}
