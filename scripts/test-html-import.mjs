#!/usr/bin/env node
// HTML -> Figma: converters (pure) and a real capture through an installed Edge/Chrome (skipped when none is found).
// Run: node scripts/test-html-import.mjs
import { mkdtempSync, writeFileSync, rmSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { splitTop, parseGradient, parseShadows, toSpec, countSpecs, deliver } from "../server/html-import/convert.js";
import { findBrowser, captureHtml } from "../server/html-import/capture.js";
import { runImportHtml } from "../server/parity.js";

let passed = 0, failed = 0;
const assert = (label, ok, detail = "") => {
  if (ok) { console.log("  ✓", label); passed++; } else { console.error("  ✗", label, detail ? "— " + detail : ""); failed++; }
};
const J = (x) => JSON.stringify(x);
const rejects = async (fn) => { try { await fn(); return ""; } catch (e) { return e.message; } };
const near = (a, b, e = 1) => Math.abs(a - b) <= e;

console.log("\n# CSS parsing");
{
  assert("splitTop ignores commas inside parentheses", J(splitTop("a(1,2), b, c(3,(4,5))")) === J(["a(1,2)", "b", "c(3,(4,5))"]));
  const g = parseGradient("linear-gradient(135deg, rgb(255, 0, 0) 0%, rgb(0, 0, 255) 100%)");
  assert("linear gradient: css 135deg becomes plugin angle 45, stops keep colour and position", g.type === "LINEAR_GRADIENT" && g.angle === 45 && g.stops.length === 2 && g.stops[1].pos === 1 && g.stops[0].color === "rgb(255, 0, 0)", J(g));
  assert("to right = plugin angle 0; default direction (to bottom) = 90", parseGradient("linear-gradient(to right, #000, #fff)").angle === 0 && parseGradient("linear-gradient(#000, #fff)").angle === 90);
  assert("stops without positions are spread evenly", J(parseGradient("linear-gradient(#000, #888, #fff)").stops.map(s => s.pos)) === "[0,0.5,1]");
  assert("radial gradients are recognised", parseGradient("radial-gradient(circle, #fff, #000)").type === "RADIAL_GRADIENT");
  assert("junk is not a gradient", parseGradient("url(x.png)") === null);
  const sh = parseShadows("rgba(0, 0, 0, 0.1) 0px 4px 6px -1px, inset 0 1px 0 #fff");
  assert("box shadows: offset, blur, spread, inset", sh.length === 2 && sh[0].offset.y === 4 && sh[0].radius === 6 && sh[0].spread === -1 && sh[0].color === "rgba(0, 0, 0, 0.1)" && sh[1].type === "INNER_SHADOW", J(sh));
}

console.log("\n# Converter");
{
  const warn = new Set();
  const tree = { k: "box", x: 0, y: 0, w: 400, h: 300, bg: "rgb(255, 255, 255)", radius: [0, 0, 0, 0], sides: [], name: "body", kids: [
    { k: "box", x: 20, y: 30, w: 200, h: 100, bg: "rgb(10, 20, 30)", radius: [8, 8, 8, 8], sides: [{ w: 2, c: "rgb(1, 1, 1)", s: "solid" }, { w: 2, c: "rgb(1, 1, 1)", s: "solid" }, { w: 2, c: "rgb(1, 1, 1)", s: "solid" }, { w: 2, c: "rgb(1, 1, 1)", s: "solid" }], shadow: "rgba(0, 0, 0, 0.2) 0px 2px 4px 0px", opacity: 0.5, name: "div.card", kids: [
      { k: "text", x: 30, y: 40, w: 80, h: 20, text: "Xin chào", font: { family: "Segoe UI", size: 16, weight: 600, color: "rgb(255, 255, 255)", lh: 20, ls: 0.5, align: "left" }, lines: 1 } ] },
    { k: "box", x: 20, y: 200, w: 300, h: 40, bg: null, radius: [0, 0, 0, 0], sides: [{ w: 0, c: "", s: "none" }, { w: 0, c: "", s: "none" }, { w: 1, c: "rgb(200, 200, 200)", s: "solid" }, { w: 0, c: "", s: "none" }], name: "div.row", kids: [] },
    { k: "box", x: 250, y: 20, w: 40, h: 40, bg: "rgb(0, 0, 0)", radius: [20, 0, 20, 0], sides: [], name: "div.leaf", kids: [] },
    { k: "text", x: 20, y: 250, w: 300, h: 40, text: "một đoạn dài", font: { family: "", size: 14, weight: 400, color: "rgb(0,0,0)", lh: null, ls: 0, align: "center" }, lines: 2 },
    { k: "img", x: 300, y: 100, w: 64, h: 64, data: "data:image/png;base64,AAAA", radius: [32, 32, 32, 32], fit: "cover", name: "avatar" },
    { k: "svg", x: 300, y: 200, w: 24, h: 24, markup: "<svg/>", name: "icon" },
  ] };
  const [root] = toSpec(tree, 0, 0, warn);
  const card = root.children[0], text = card.children[0];
  assert("root frame keeps size and fill", root.type === "FRAME" && root.width === 400 && root.fill === "rgb(255, 255, 255)");
  assert("a card: relative position, radius, uniform border as stroke, shadow, opacity", card.x === 20 && card.cornerRadius === 8 && card.stroke === "rgb(1, 1, 1)" && card.strokeWeight === 2 && card.effects[0].radius === 4 && card.opacity === 0.5, J(card));
  assert("text is positioned relative to its card and carries font details", text.x === 10 && text.y === 10 && text.fontSize === 16 && text.fontWeight === "SemiBold" && text.fontFamily === "Segoe UI" && text.lineHeight === 20 && text.letterSpacing === 0.5, J(text));
  const row = root.children[1];
  assert("a one-sided border becomes a thin rectangle at the bottom", row.stroke === undefined && row.children[0].name === "border-bottom" && row.children[0].y === 39 && row.children[0].height === 1, J(row.children));
  assert("mixed radii use per-corner values", root.children[2].topLeftRadius === 20 && root.children[2].topRightRadius === 0 && root.children[2].bottomRightRadius === 20);
  const para = root.children[3];
  assert("multi-line or aligned text gets a fixed width and auto height", para.textAutoResize === "HEIGHT" && para.width === 301 && para.textAlign === "CENTER" && !para.fontFamily);
  assert("images and svg become IMAGE and SVG nodes", root.children[4].type === "IMAGE" && root.children[4].scaleMode === "FILL" && root.children[4].cornerRadius === 32 && root.children[5].type === "SVG");
  assert("countSpecs counts every node", countSpecs(root) === 9, String(countSpecs(root)));
  const sent = []; let nextId = 1;
  const big = { type: "FRAME", name: "big", children: Array.from({ length: 5 }, (_, i) => ({ type: "FRAME", name: "g" + i, children: Array.from({ length: 4 }, (_, j) => ({ type: "RECTANGLE", name: `r${i}${j}` })) })) };
  const r = await deliver(big, async (op, p) => { sent.push(p); return { id: "n" + nextId++ }; }, { chunk: 8 });
  assert("an oversized tree is delivered in pieces, children under their new parent", r.nodes === 26 && sent.length === 6 && sent[0].tree.children === undefined && sent[1].parentId === "n1" && sent.every(p => countSpecs(p.tree) <= 8), J(sent.map(p => [p.parentId, countSpecs(p.tree)])));
  const small = await deliver({ type: "FRAME", name: "s", children: [{ type: "RECTANGLE" }] }, async () => ({ id: "x" }), { chunk: 300 });
  assert("a small tree is one call", small.calls === 1);
}

console.log("\n# Browser capture (real Edge/Chrome)");
let browser = null; try { browser = findBrowser(); } catch { /* none */ }
if (!browser) console.log("  (skipped: no Edge or Chrome found)");
else {
  const HTML = `<!doctype html><html><head><style>
    body { margin: 0; font-family: Arial, sans-serif; background: #fff; }
    .card { position: absolute; left: 20px; top: 30px; width: 240px; height: 120px; background: #1e90ff; border-radius: 12px; box-shadow: 0 4px 8px rgba(0,0,0,.3); padding: 10px; box-sizing: border-box; color: #fff; }
    .card h1 { margin: 0; font-size: 20px; font-weight: 700; }
    .grad { position: absolute; left: 20px; top: 170px; width: 240px; height: 40px; background: linear-gradient(90deg, #ff0000, #0000ff); border-bottom: 3px solid #333; }
    .hidden { display: none; }
    .tag { position: absolute; left: 280px; top: 40px; font-size: 14px; text-transform: uppercase; }
    .box::before { content: "ignored"; }
  </style></head><body>
    <div class="card"><h1>Xin chào</h1><p style="margin:4px 0 0;font-size:12px">dòng hai của thẻ</p></div>
    <div class="grad"></div><div class="hidden">secret</div><span class="tag">label</span>
    <svg width="24" height="24" viewBox="0 0 24 24" style="position:absolute;left:280px;top:80px"><circle cx="12" cy="12" r="10" fill="currentColor"/></svg>
    <img style="position:absolute;left:280px;top:120px;width:20px;height:20px;border-radius:10px" src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==">
    <input style="position:absolute;left:20px;top:230px;width:200px;height:28px" placeholder="Email">
  </body></html>`;
  const cap = await captureHtml({ html: HTML, width: 400, height: 300 });
  const flat = []; const walk = (n) => { flat.push(n); (n.kids || []).forEach(walk); }; walk(cap.tree);
  const card = flat.find(n => n.name === "div.card"), grad = flat.find(n => n.name === "div.grad");
  assert("the real layout is captured: card position and size", card && near(card.x, 20) && near(card.y, 30) && near(card.w, 240) && near(card.h, 120), J(card && [card.x, card.y, card.w, card.h]));
  assert("colours, radius and shadow come from computed styles", card.bg === "rgb(30, 144, 255)" && card.radius[0] === 12 && /rgba\(0, 0, 0, 0\.3\)/.test(card.shadow), J([card.bg, card.radius, card.shadow]));
  const t1 = flat.find(n => n.k === "text" && n.text === "Xin chào");
  assert("text is a run with its own font, weight, size and position inside the card", t1 && t1.font.size === 20 && t1.font.weight === 700 && /rgb\(255, 255, 255\)/.test(t1.font.color) && near(t1.x, 30) && near(t1.y, 40, 6), J(t1));
  assert("a linear gradient and a bottom border are read", /linear-gradient/.test(grad.bgImage) && grad.sides[2].w === 3 && grad.sides[0].w === 0, J([grad.bgImage, grad.sides.map(s => s.w)]));
  assert("display:none content is left out", !flat.some(n => n.text === "secret"));
  assert("text-transform is applied", flat.some(n => n.k === "text" && n.text === "LABEL"));
  const svg = flat.find(n => n.k === "svg");
  assert("inline svg is captured with its size and currentColor resolved", svg && svg.w === 24 && /rgb\(0, 0, 0\)/.test(svg.markup) && !/currentColor/.test(svg.markup), svg && svg.markup);
  assert("an image is read as data", flat.some(n => n.k === "img" && /^data:image\/png/.test(n.data)));
  assert("an input placeholder becomes dimmed text", flat.some(n => n.k === "text" && n.text === "Email" && n.dim));
  assert("::before content is not imported", !flat.some(n => n.text === "ignored"));

  const sent = [];
  const res = await runImportHtml({ html: HTML, width: 400, height: 300, name: "Import test", x: 50, y: 60 }, async (op, p) => { sent.push([op, p]); return { id: "root1" }; }, { cwd: process.cwd(), env: process.env });
  const rootSpec = sent[0][1].tree;
  assert("runImportHtml sends the whole tree to import_tree in one call", sent.length === 1 && sent[0][0] === "import_tree" && rootSpec.name === "Import test" && rootSpec.x === 50 && rootSpec.y === 60 && res.nodes === countSpecs(rootSpec) && res.calls === 1, J([sent.length, res.nodes]));
  assert("the gradient frame has a gradient fill and a bottom border rectangle", (() => { const g = rootSpec.children.find(c => c.name === "div.grad"); return g && g.fill.type === "LINEAR_GRADIENT" && g.fill.angle === 0 && g.children.some(c => c.name === "border-bottom"); })());

  const dir = mkdtempSync(path.join(tmpdir(), "unifigma-html-"));
  writeFileSync(path.join(dir, "p.html"), "<body style='margin:0'><div id='a' style='width:50px;height:20px;background:#f00'></div><div id='b' style='width:10px;height:10px;background:#0f0'></div></body>");
  const sub = await captureHtml({ file: "p.html", selector: "#b", cwd: dir });
  assert("file source with a selector captures only that subtree", sub.tree.name === "div#b" && sub.width === 10);
  assert("a file outside the project is refused", /inside the project/.test(await rejects(() => captureHtml({ file: path.join(dir, "..", "x.html"), cwd: dir }))));
  assert("a remote url is refused", /local dev server/.test(await rejects(() => captureHtml({ url: "https://example.com" }))));
  assert("a missing selector is explained", /selector not found/.test(await rejects(() => captureHtml({ html: "<p>x</p>", selector: "#nope" }))));
  assert("no source at all is explained", /html .*file .*url/.test(await rejects(() => captureHtml({}))));
  const offline = await captureHtml({ html: "<body style='margin:0'><img id='r' src='http://example.com/a.png' style='width:30px;height:30px'></body>" });
  assert("the browser is offline: a remote image does not load and is reported as missing", JSON.stringify(offline).includes("image (missing)") && offline.warnings["image not loaded"] === 1, J(offline.warnings));
  rmSync(dir, { recursive: true, force: true });
  const leftovers = readdirSync(tmpdir()).filter(n => n.startsWith("unifigma-browser-"));
  assert("the temporary browser profile is removed", leftovers.length === 0, J(leftovers));
}

console.log(`\n${passed + failed} tests: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
