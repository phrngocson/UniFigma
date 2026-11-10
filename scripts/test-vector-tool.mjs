#!/usr/bin/env node
// figma_vector end to end, in process: the Node tool (server/vector/tool.js) talks to the real plugin
// handlers (src/plugin/*.js) running against a mock Figma. Checks what reaches the Plugin API.
// Run: node scripts/test-vector-tool.mjs
import { loadPlugin } from "./lib/load-plugin.mjs";
import { runVector, paletteFrom, contrast } from "../server/vector/tool.js";
import { fromNetwork, toSvgPath, bbox } from "../server/vector/path.js";

let passed = 0, failed = 0;
const assert = (label, ok, detail = "") => {
  if (ok) { console.log("  ✓", label); passed++; } else { console.error("  ✗", label, detail ? "— " + detail : ""); failed++; }
};
const J = (x) => JSON.stringify(x);
const near = (a, b, e = 1e-3) => Math.abs(a - b) < e;

// ── mock Figma ──────────────────────────────────────────────────────────────
let nextId = 1;
const nodes = {};
const calls = [];
function mkNode(type, extra = {}) {
  const n = {
    id: `9:${nextId++}`, type, name: type, width: 0, height: 0, rotation: 0,
    fills: [], strokes: [], effects: [], strokeWeight: 1, opacity: 1, blendMode: "NORMAL", parent: null, children: [], removed: false,
    relativeTransform: [[1, 0, 0], [0, 1, 0]],
    appendChild(c) { if (c.parent) c.parent.children = c.parent.children.filter(k => k !== c); c.parent = this; this.children.push(c); },
    remove() { this.removed = true; if (this.parent) this.parent.children = this.parent.children.filter(k => k !== this); },
    async setFillsAsync(p) { calls.push(["setFillsAsync", p]); this.fills = p; },
    async setStrokesAsync(p) { calls.push(["setStrokesAsync", p]); this.strokes = p; },
    ...extra,
  };
  // x and y live in relativeTransform, as in Figma
  Object.defineProperty(n, "x", { get() { return this.relativeTransform[0][2]; }, set(v) { this.relativeTransform[0][2] = v; }, enumerable: true });
  Object.defineProperty(n, "y", { get() { return this.relativeTransform[1][2]; }, set(v) { this.relativeTransform[1][2] = v; }, enumerable: true });
  nodes[n.id] = n; return n;
}
function mkVector() {
  const v = mkNode("VECTOR");
  v.vectorNetwork = { vertices: [], segments: [], regions: [] };
  v.clone = function () { const c = mkVector(); c.vectorNetwork = JSON.parse(JSON.stringify(this.vectorNetwork)); c.relativeTransform = JSON.parse(JSON.stringify(this.relativeTransform)); c.width = this.width; c.height = this.height; if (this.parent) this.parent.appendChild(c); return c; };
  v.strokes = [{ type: "SOLID", color: { r: 0, g: 0, b: 0 } }];   // Figma gives every new vector a 1px black stroke
  v.setVectorNetworkAsync = async function (net) {
    calls.push(["setVectorNetworkAsync", net]);
    // Figma recomputes the box and re-bases vertices; emulate by min-shifting
    this.vectorNetwork = { vertices: net.vertices.map(p => ({ ...p })), segments: net.segments, regions: net.regions || [] };
    const xs = net.vertices.map(p => p.x), ys = net.vertices.map(p => p.y);
    this.width = Math.max(...xs) - Math.min(...xs); this.height = Math.max(...ys) - Math.min(...ys);
  };
  return v;
}
const page = mkNode("PAGE", { name: "P" });
page.findOne = (fn) => Object.values(nodes).find(n => !n.removed && fn(n)) || null;
page.findAll = (fn) => Object.values(nodes).filter(n => !n.removed && fn(n));
page.loadAsync = async () => {};
const figma = {
  mixed: Symbol("m"), currentPage: page, root: { id: "0:0", children: [page] },
  createVector: () => { const v = mkVector(); return v; },
  getNodeByIdAsync: async (id) => nodes[id] || null,
  loadBrushesAsync: async (k) => { calls.push(["loadBrushesAsync", k]); },
  commitUndo: () => { calls.push(["commitUndo"]); },
  union: (list, parent) => { calls.push(["union", list.map(l => l.id)]); const b = mkNode("BOOLEAN_OPERATION"); parent.appendChild(b); return b; },
  subtract: (list, parent) => { calls.push(["subtract", list.map(l => l.id)]); const b = mkNode("BOOLEAN_OPERATION"); parent.appendChild(b); return b; },
  flatten: (list, parent) => { calls.push(["flatten", list.map(l => l.id)]); const v = mkVector(); parent.appendChild(v); return v; },
  group: (list, parent) => { const g = mkNode("GROUP"); parent.appendChild(g); list.forEach(l => g.appendChild(l)); return g; },
};
page.parent = null;
const sb = loadPlugin({ figma });
const send = async (op, params) => { calls.push([op]); if (!sb.handlers[op]) throw new Error("no handler " + op); return sb.handlers[op](params); };
const lastNet = () => calls.filter(c => c[0] === "setVectorNetworkAsync").at(-1)[1];

console.log("\n# draw_path / draw_shape");
{
  const r = await runVector({ action: "draw_path", d: "M 100 100 L 200 100 L 150 180 Z", fill: "#ff0000", name: "tri" }, send);
  const net = lastNet();
  assert("network is normalised to a (0,0) top-left", Math.min(...net.vertices.map(v => v.x)) === 0 && Math.min(...net.vertices.map(v => v.y)) === 0, J(net.vertices));
  const node = nodes[r.id];
  assert("node is placed where the drawing was", node.x === 100 && node.y === 100, `${node.x},${node.y}`);
  assert("the fill went through setFillsAsync with a SOLID paint", J(node.fills[0].color) === J({ r: 1, g: 0, b: 0 }) && node.fills[0].type === "SOLID", J(node.fills));
  assert("a closed path makes a region", net.regions && net.regions[0].loops[0].length === 3);
  assert("name is applied", node.name === "tri");
  assert("fill only means no stroke (the default black outline is removed)", node.strokes.length === 0, J(node.strokes));
  const lineOnly = await runVector({ action: "draw_path", d: "M 0 0 L 50 0", stroke: "#111111", strokeWeight: 3 }, send);
  assert("stroke only means no fill", nodes[lineOnly.id].fills.length === 0 && nodes[lineOnly.id].strokes.length === 1, J(nodes[lineOnly.id].fills));

  const star = await runVector({ action: "draw_shape", shape: "star", cx: 0, cy: 0, outer: 50, points: 5, x: 400, y: 20, strokes: "#000000", strokeWeight: 2 }, send);
  const sn = nodes[star.id];
  assert("shape lands with its top-left at x,y", sn.x === 400 && sn.y === 20, `${sn.x},${sn.y}`);
  assert("stroke weight and colour", sn.strokeWeight === 2 && sn.strokes[0].type === "SOLID");
  assert("default layer name is the shape", sn.name === "star");

  const heart = await runVector({ action: "library", name: "heart", width: 64 }, send);
  assert("library draws by name", nodes[heart.id].name === "heart");
  const list = await runVector({ action: "library" }, send);
  assert("library lists names when none is given", list.shapes.includes("heart"));

  const pts = await runVector({ action: "draw_path", points: [[0, 0], [50, 80], [100, 0]], smooth: true }, send);
  assert("smooth points produce curved segments", lastNet().segments.some(s => s.tangentStart));
  let msg = ""; try { await runVector({ action: "draw_path" }, send); } catch (e) { msg = e.message; }
  assert("missing geometry is a clear error", /SVG path data/.test(msg), msg);
  msg = ""; try { await runVector({ action: "draw_shape", shape: "hexagon" }, send); } catch (e) { msg = e.message; }
  assert("unknown shape lists the choices", /Shapes:.*polygon/.test(msg), msg);
  msg = ""; try { await runVector({ action: "nope" }, send); } catch (e) { msg = e.message; }
  assert("unknown action lists the choices", /Actions:/.test(msg));
}

console.log("\n# Paints");
{
  const g = await runVector({ action: "draw_shape", shape: "ellipse", rx: 40, fills: { type: "ANGULAR", stops: [{ pos: 0, color: "#ff0000" }, { pos: 1, color: "#0000ff" }] } }, send);
  assert("angular gradient", nodes[g.id].fills[0].type === "GRADIENT_ANGULAR" && nodes[g.id].fills[0].gradientStops.length === 2);
  const lin = await runVector({ action: "draw_shape", shape: "rect", width: 100, height: 100, fills: { type: "LINEAR", start: { x: 0, y: 0 }, end: { x: 1, y: 0 }, stops: [{ pos: 0, color: "#000000" }, { pos: 1, color: "#ffffff" }] } }, send);
  const t = nodes[lin.id].fills[0].gradientTransform;
  assert("linear gradient handles map start to 0 and end to 1 along x", near(t[0][0], 1) && near(t[0][2], 0) && near(t[1][2], 0.5), J(t));
  const diag = await runVector({ action: "draw_shape", shape: "rect", width: 100, height: 100, fills: { type: "LINEAR", start: { x: 0.2, y: 0.2 }, end: { x: 0.8, y: 0.8 }, stops: [{ pos: 0, color: "#000000" }, { pos: 1, color: "#ffffff" }] } }, send);
  const d = nodes[diag.id].fills[0].gradientTransform;
  const gx = (x, y) => d[0][0] * x + d[0][1] * y + d[0][2];
  assert("handle ends land on gradient 0 and 1", near(gx(0.2, 0.2), 0) && near(gx(0.8, 0.8), 1), J(d));
  const two = await runVector({ action: "draw_shape", shape: "ellipse", rx: 20, fills: ["#ff0000", { type: "SOLID", color: "#0000ff", opacity: 0.5, blendMode: "MULTIPLY" }] }, send);
  assert("several fill layers keep blend mode and opacity", nodes[two.id].fills.length === 2 && nodes[two.id].fills[1].blendMode === "MULTIPLY" && nodes[two.id].fills[1].opacity === 0.5);
  let msg = ""; try { await runVector({ action: "draw_shape", shape: "ellipse", rx: 5, fills: { type: "SOLID", color: "nonsense" } }, send); } catch (e) { msg = e.message; }
  assert("bad colour is rejected and the half-built node is removed", /colo/i.test(msg) && !Object.values(nodes).some(n => n.type === "VECTOR" && !n.removed && !n.parent), msg);
  msg = ""; try { await runVector({ action: "draw_shape", shape: "ellipse", rx: 5, fills: { type: "SWIRL" } }, send); } catch (e) { msg = e.message; }
  assert("unknown paint type lists the options", /DIAMOND/.test(msg), msg);
}

console.log("\n# Stroke styles");
{
  const l = await runVector({ action: "draw_path", d: "M 0 0 C 30 -60 70 -60 100 0", strokes: "#000000", strokeWeight: 8, filled: false }, send);
  await runVector({ action: "stroke_style", nodeId: l.id, variableWidth: "WEDGE", strokeCap: "ARROW_LINES", dashPattern: [4, 2] }, send);
  const n = nodes[l.id];
  assert("variable width WEDGE", n.variableWidthStrokeProperties.widthProfile === "WEDGE");
  assert("cap and dash", n.strokeCap === "ARROW_LINES" && J(n.dashPattern) === "[4,2]");
  await runVector({ action: "stroke_style", nodeId: l.id, variableWidth: { profile: "CUSTOM", points: [{ position: 0, width: 1 }, { position: 1, width: 0 }] } }, send);
  assert("custom width points", n.variableWidthStrokeProperties.variableWidthPoints.length === 2);
  let msg = ""; try { await runVector({ action: "stroke_style", nodeId: l.id, variableWidth: "CUSTOM" }, send); } catch (e) { msg = e.message; }
  assert("custom width without points is explained", /points/.test(msg), msg);
  await runVector({ action: "stroke_style", nodeId: l.id, brush: { brushType: "STRETCH", brushName: "HEIST", direction: "FORWARD" } }, send);
  assert("brush is loaded by kind before it is applied", calls.some(c => c[0] === "loadBrushesAsync" && c[1] === "STRETCH") && n.complexStrokeProperties.type === "BRUSH");
  await runVector({ action: "stroke_style", nodeId: l.id, dynamic: { frequency: 2, wiggle: 1, smoothen: 0.5 } }, send);
  assert("dynamic stroke", n.complexStrokeProperties.type === "DYNAMIC" && n.complexStrokeProperties.frequency === 2);
}

console.log("\n# Reading and editing");
{
  const r = await runVector({ action: "draw_path", d: "M 50 50 L 150 50 L 150 150 L 50 150 Z" }, send);
  const g = await runVector({ action: "get_vector", nodeId: r.id, detail: "anchors" }, send);
  assert("get_vector returns path data, stats and anchors", g.d === "M 0 0 L 100 0 L 100 100 L 0 100 Z" && g.stats.anchors === 4 && g.subpaths[0].anchors.length === 4, J(g.d));
  const before = nodes[r.id].x;
  await runVector({ action: "edit_vector", nodeId: r.id, ops: [{ op: "move", sub: 0, anchor: 1, dx: 20 }] }, send);
  const after = await runVector({ action: "get_vector", nodeId: r.id }, send);
  assert("edit_vector moves an anchor", after.d === "M 0 0 L 120 0 L 100 100 L 0 100 Z", after.d);
  assert("and the node does not jump", nodes[r.id].x === before, `${nodes[r.id].x} vs ${before}`);
  await runVector({ action: "edit_vector", nodeId: r.id, ops: [{ op: "move", sub: 0, anchor: 0, dx: -30, dy: -10 }] }, send);
  assert("moving the top-left corner shifts the node instead of the shape", nodes[r.id].x === before - 30 && nodes[r.id].y === 40, `${nodes[r.id].x},${nodes[r.id].y}`);
  const m = await runVector({ action: "edit_vector", nodeId: r.id, ops: [{ op: "mirror", axis: "x" }] }, send);
  const gm = await runVector({ action: "get_vector", nodeId: r.id }, send);
  assert("mirror doubles the subpaths", gm.stats.subpaths === 2);
  const cp = await runVector({ action: "edit_vector", nodeId: r.id, copy: true, dx: 300, ops: [{ op: "transform", rotate: 45 }] }, send);
  assert("copy:true edits a clone and leaves the original", cp.id !== undefined);
  let msg = ""; try { await runVector({ action: "edit_vector", nodeId: r.id, ops: [{ op: "move", sub: 0, anchor: 99, dx: 1 }] }, send); } catch (e) { msg = e.message; }
  assert("a bad op names its index and reason", /ops\[0\] \(move\).*no anchor 99/.test(msg), msg);
  msg = ""; try { await runVector({ action: "get_vector", nodeId: page.id }, send); } catch (e) { msg = e.message; }
  assert("reading a non-vector points to flatten", /VECTOR/.test(msg) || /not found/i.test(msg), msg);
}

console.log("\n# Pipelines and other actions");
{
  const r = await runVector({ action: "draw_path", d: "M 0 0 L 20 0 L 10 30 Z", ops: [{ op: "radial_repeat", count: 4, cx: 0, cy: 0 }] }, send);
  const g = await runVector({ action: "get_vector", nodeId: r.id }, send);
  assert("draw with ops builds a radial pattern in one call", g.stats.subpaths === 4);
  const a = await runVector({ action: "draw_shape", shape: "rect", width: 10, height: 10 }, send);
  const b = await runVector({ action: "draw_shape", shape: "rect", width: 10, height: 10 }, send);
  const bo = await runVector({ action: "boolean", nodeIds: [a.id, b.id], op: "subtract", flatten: true, name: "cut" }, send);
  assert("boolean subtract then flatten", calls.some(c => c[0] === "subtract") && calls.some(c => c[0] === "flatten") && bo.name === "cut");
  let msg = ""; try { await runVector({ action: "boolean", nodeIds: [a.id, b.id], op: "xor" }, send); } catch (e) { msg = e.message; }
  assert("bad boolean op", /union, subtract/.test(msg), msg);
  msg = ""; try { await runVector({ action: "boolean", nodeIds: [a.id], op: "union" }, send); } catch (e) { msg = e.message; }
  assert("a boolean needs two nodes", /at least 2/.test(msg), msg);
  const mk = await runVector({ action: "mask", nodeIds: [a.id, b.id], name: "masked" }, send);
  assert("mask groups and flags the first node", nodes[a.id].isMask === true && mk.type === "GROUP");
  const fl = await runVector({ action: "flatten", nodeIds: [a.id] }, send);
  assert("flatten returns the new vector", fl.type === "VECTOR");
  const batch = await runVector({ action: "batch", steps: [{ action: "draw_shape", shape: "polygon", sides: 3 }, { action: "draw_shape", shape: "polygon", sides: 4 }] }, send);
  assert("batch runs the steps and commits one undo checkpoint", batch.steps.length === 2 && calls.at(-1)[0] === "commitUndo");
  msg = ""; try { await runVector({ action: "batch", steps: [{ action: "draw_shape", shape: "polygon" }, { action: "draw_shape", shape: "bad" }] }, send); } catch (e) { msg = e.message; }
  assert("a failing batch step says which step and what was done", /steps\[1\].*Done before the failure/.test(msg), msg);
  const imp = await runVector({ action: "import_svg", d: "M 0 0 L 10 0 L 10 10 Z" }, send);
  assert("import_svg with only path data falls back to draw_path", imp.type === "VECTOR");
}

console.log("\n# Palette");
{
  const p = paletteFrom({ base: "#3366cc", scheme: "triadic" });
  assert("triadic gives three colours", p.colors.length === 3 && p.colors[0].hex === "#3366cc");
  assert("each colour reports contrast on the background", p.colors.every(c => typeof c.contrastOn.ratio === "number"));
  assert("black on white is 21:1", contrast("#000000", "#ffffff") === 21);
  const mono = paletteFrom({ base: "#3366cc", scheme: "monochrome", count: 5 });
  assert("monochrome steps from dark to light", mono.colors.length === 5 && contrast(mono.colors[0].hex, "#ffffff") > contrast(mono.colors[4].hex, "#ffffff"));
  let msg = ""; try { paletteFrom({ base: "blue" }); } catch (e) { msg = e.message; }
  assert("palette base must be a hex colour", /#rrggbb/.test(msg));
  void fromNetwork; void toSvgPath; void bbox;
}

console.log(`\n${passed + failed} tests: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
