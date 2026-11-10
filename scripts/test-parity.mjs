#!/usr/bin/env node
// Official-MCP parity set: export to disk, variable defs, Code Connect (light), FigJam diagrams.
// Run: node scripts/test-parity.mjs
import { mkdtempSync, readFileSync, existsSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { loadPlugin } from "./lib/load-plugin.mjs";
import { exportAssets, resolveOutDir, exportRoots, safeName } from "../server/export.js";
import { parseMermaid, layout } from "../server/figjam.js";
import { runExport, runFigjam, runCodeConnect } from "../server/parity.js";

let passed = 0, failed = 0;
const assert = (label, ok, detail = "") => {
  if (ok) { console.log("  ✓", label); passed++; } else { console.error("  ✗", label, detail ? "— " + detail : ""); failed++; }
};
const J = (x) => JSON.stringify(x);
const rejects = async (fn) => { try { await fn(); return ""; } catch (e) { return e.message; } };

const tmp = mkdtempSync(path.join(tmpdir(), "unifigma-parity-"));
process.on("exit", () => { try { rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ } });

console.log("\n# Export to disk");
{
  const png = Buffer.from("PNGBYTES").toString("base64");
  const send = async (op, p) => ({ base64: png, bytes: 8, nodeName: p.id === "1:1" ? "Đăng nhập / Màn hình" : "Card", width: 10, height: 10 });
  const r = await exportAssets({ items: [{ id: "1:1" }, { id: "1:2" }, { id: "1:3", name: "Card" }], format: "PNG", scale: 2, dir: "out" }, send, { cwd: tmp, env: {} });
  const files = readdirSync(path.join(tmp, "out")).sort();
  assert("files are written under the project folder with a scale suffix", files.includes("Dang-nhap-Man-hinh@2x.png") && files.includes("Card@2x.png"), J(files));
  assert("two nodes with the same name get -2, nothing is overwritten", files.includes("Card-2@2x.png"), J(files));
  assert("the bytes on disk are the decoded payload", readFileSync(r.written[0].file, "utf8") === "PNGBYTES");
  const again = await exportAssets({ items: [{ id: "1:2" }], dir: "out" }, send, { cwd: tmp, env: {} });
  assert("a second run does not overwrite", again.written[0].file.endsWith("Card-3@2x.png"), again.written[0].file);
  const ow = await exportAssets({ items: [{ id: "1:2" }], dir: "out", overwrite: true }, send, { cwd: tmp, env: {} });
  assert("overwrite:true reuses the first name", ow.written[0].file.endsWith("Card@2x.png"));
  const svg = await exportAssets({ items: [{ id: "1:2" }], format: "svg", dir: "out" }, send, { cwd: tmp, env: {} });
  assert("svg has no scale suffix", svg.written[0].file.endsWith("Card.svg"));
  assert("a path escaping the project is refused", /refusing to write outside/.test(await rejects(() => exportAssets({ items: [{ id: "1:1" }], dir: "../../etc" }, send, { cwd: tmp, env: {} }))));
  assert("an absolute path elsewhere is refused", /refusing/.test(await rejects(() => exportAssets({ items: [{ id: "1:1" }], dir: path.resolve(tmp, "..", "elsewhere") }, send, { cwd: tmp, env: {} }))));
  const other = mkdtempSync(path.join(tmpdir(), "unifigma-root-"));
  const okRoot = resolveOutDir(path.join(other, "x"), exportRoots(tmp, { UNIFIGMA_EXPORT_ROOTS: other }));
  assert("extra roots from UNIFIGMA_EXPORT_ROOTS are honoured", okRoot.startsWith(other)); rmSync(other, { recursive: true, force: true });
  assert("bad format is reported per item", (await exportAssets({ items: [{ id: "1:1", format: "gif" }, { id: "1:2" }], dir: "o2" }, send, { cwd: tmp, env: {} })).failed[0].error.includes("png, jpg, svg or pdf"));
  assert("all items failing is an error", /nothing exported/.test(await rejects(() => exportAssets({ items: [{ id: "1:1" }], dir: "o3" }, async () => { throw new Error("Node not found"); }, { cwd: tmp, env: {} }))));
  assert("no nodes is an error", /nodeIds/.test(await rejects(() => runExport({}, send, { cwd: tmp }))));
  assert("file names are safe", safeName("../../a b:c*?.png") === "a-b-c-.png" || !safeName("../../a b:c*?.png").includes("/"), safeName("../../a b:c*?.png"));
  assert("tool front end maps nodeIds + names", (await runExport({ nodeIds: ["1:2"], names: ["hero"], dir: "o4" }, send, { cwd: tmp })).written[0].file.endsWith("hero@2x.png"));
}

console.log("\n# Mermaid to FigJam");
{
  const g = parseMermaid("flowchart LR\n  A[Start] --> B{Ok?}\n  B -->|yes| C((Done))\n  B -- no --> A\n  C --> D[(DB)] & E([Soft])");
  assert("nodes, shapes and labels", g.nodes.length === 5 && g.nodes.find(n => n.id === "B").shape === "DIAMOND" && g.nodes.find(n => n.id === "C").shape === "ELLIPSE" && g.nodes.find(n => n.id === "D").shape === "ENG_DATABASE" && g.nodes.find(n => n.id === "A").label === "Start", J(g.nodes));
  assert("edges with both label syntaxes and fan-out", g.edges.length === 5 && g.edges.find(e => e.from === "B" && e.to === "C").label === "yes" && g.edges.find(e => e.from === "B" && e.to === "A").label === "no", J(g.edges));
  assert("direction", g.direction === "LR" && parseMermaid("graph TB\nA-->B").direction === "TD");
  const chain = parseMermaid("graph TD\nA --> B --> C");
  assert("chains make consecutive edges", chain.edges.length === 2 && chain.edges[1].from === "B");
  assert("dotted arrows are dashed", parseMermaid("graph TD\nA -.-> B").edges[0].dashed === true);
  assert("semicolons separate statements on one line", parseMermaid("graph LR; A-->B; B-->C").edges.length === 2);
  assert("comments and style lines are ignored", parseMermaid("graph TD\n%% note\nstyle A fill:#fff\nA --> B").edges.length === 1);
  assert("sequence diagrams are refused with advice", /only flowcharts/.test((() => { try { parseMermaid("sequenceDiagram\nA->>B: hi"); } catch (e) { return e.message; } })()));
  assert("garbage header is refused", /must start with/.test((() => { try { parseMermaid("hello"); } catch (e) { return e.message; } })()));
  const L = layout(g);
  const at = (id) => L.nodes.find(n => n.id === id);
  assert("LR layout: layers increase in x", at("A").x < at("B").x && at("B").x < at("C").x && at("C").x < at("D").x, J(L.nodes.map(n => [n.id, n.x, n.y])));
  assert("the back edge B->A does not push A to a later layer", at("A").x === 0);
  assert("siblings D and E share a layer and do not overlap", at("D").x === at("E").x && Math.abs(at("D").y - at("E").y) >= at("D").height, J([at("D"), at("E")].map(n => [n.y, n.height])));
  const T = layout(parseMermaid("graph TD\nA-->B\nA-->C"));
  assert("TD layout: children below the parent, side by side", T.nodes.find(n => n.id === "B").y > T.nodes[0].y && T.nodes.find(n => n.id === "B").x !== T.nodes.find(n => n.id === "C").x);
  const cyc = layout(parseMermaid("graph LR\nA-->B\nB-->C\nC-->A"));
  assert("a pure cycle still lays out", cyc.nodes.length === 3 && cyc.nodes.every(n => Number.isFinite(n.x)));
  const rl = layout(parseMermaid("graph RL\nA-->B"));
  assert("RL mirrors the layers", rl.nodes.find(n => n.id === "A").x > rl.nodes.find(n => n.id === "B").x);
  assert("a single node with no edges", layout(parseMermaid("graph TD\nA[Alone]")).nodes.length === 1);
  const sent = []; await runFigjam({ action: "diagram", mermaid: "graph LR\nA-->B", x: 100, y: 50, colors: { A: "#ff0000" } }, async (op, p) => { sent.push([op, p]); return { nodes: [] }; });
  assert("diagram sends laid-out nodes, offset and colours to the plugin", sent[0][0] === "figjam_draw" && sent[0][1].nodes[0].x === 100 && sent[0][1].nodes[0].color === "#ff0000" && sent[0][1].edges.length === 1);
  assert("draw needs nodes", /nodes/.test(await rejects(() => runFigjam({ action: "draw" }, async () => ({})))));
}

// ── mock Figma for the plugin handlers ──────────────────────────────────────
let nextId = 1; const nodes = {};
const mk = (type, extra = {}) => { const n = { id: `7:${nextId++}`, type, name: type, children: [], parent: null, fills: [], strokes: [], effects: [], boundVariables: {}, ...extra }; n.setSharedPluginData = (ns, k, v) => { (n.__spd ||= {})[ns + "/" + k] = v; }; n.getSharedPluginData = (ns, k) => (n.__spd && n.__spd[ns + "/" + k]) || ""; nodes[n.id] = n; return n; };
const page = mk("PAGE", { selection: [] });
page.findAll = (fn) => Object.values(nodes).filter(n => n !== page && fn(n));
page.findOne = (fn) => page.findAll(fn)[0] || null;
const exported = [];
const cols = { C1: { id: "C1", name: "Brand", modes: [{ modeId: "m1", name: "Light" }, { modeId: "m2", name: "Dark" }] } };
const vars = {
  V1: { id: "V1", name: "color/primary", resolvedType: "COLOR", variableCollectionId: "C1", remote: false, valuesByMode: { m1: { r: 0, g: 0.4, b: 1, a: 1 }, m2: { type: "VARIABLE_ALIAS", id: "V2" } } },
  V2: { id: "V2", name: "color/primary-dark", resolvedType: "COLOR", variableCollectionId: "C1", remote: false, valuesByMode: { m1: { r: 0.2, g: 0.5, b: 1, a: 0.5 }, m2: { r: 0, g: 0, b: 0, a: 1 } } },
  V3: { id: "V3", name: "space/md", resolvedType: "FLOAT", variableCollectionId: "C1", remote: false, valuesByMode: { m1: 16, m2: 16 } },
};
let editorType = "figma";
const connectors = [], shapes = [];
const figma = {
  mixed: Symbol("m"), currentPage: page, root: { id: "0:0", children: [page] },
  get editorType() { return editorType; },
  getNodeByIdAsync: async (id) => nodes[id] || null,
  getStyleByIdAsync: async (id) => (id === "S1" ? { id: "S1", name: "Text/Body", type: "TEXT", remote: false } : null),
  variables: { getVariableByIdAsync: async (id) => vars[id] || null, getVariableCollectionByIdAsync: async (id) => cols[id] },
  loadFontAsync: async () => {},
  createShapeWithText: () => { const s = mk("SHAPE_WITH_TEXT", { text: { characters: "" }, resize() {}, async setFillsAsync(f) { this.fills = f; } }); shapes.push(s); return s; },
  createConnector: () => { const c = mk("CONNECTOR", { text: { characters: "" } }); connectors.push(c); return c; },
};
const sb = loadPlugin({ figma });
void exported;

console.log("\n# get_variable_defs");
{
  const frame = mk("FRAME", { name: "Card", boundVariables: { itemSpacing: { type: "VARIABLE_ALIAS", id: "V3" } }, fills: [{ type: "SOLID", boundVariables: { color: { type: "VARIABLE_ALIAS", id: "V1" } } }], fillStyleId: "" });
  const text = mk("TEXT", { name: "T", textStyleId: "S1", fills: [{ type: "SOLID", boundVariables: { color: { type: "VARIABLE_ALIAS", id: "V1" } } }] });
  frame.children.push(text); text.parent = frame;
  const r = await sb.handlers.get_variable_defs({ id: frame.id });
  assert("finds variables in bound props and in paints, once each", r.variables.length === 2 && r.variables.map(v => v.name).sort().join() === "color/primary,space/md", J(r.variables.map(v => v.name)));
  const p = r.variables.find(v => v.name === "color/primary");
  assert("resolves per-mode values: hex, and alias to its name", p.values.Light === "#0066ff" && J(p.values.Dark) === J({ alias: "color/primary-dark" }) && p.collection === "Brand", J(p));
  assert("finds the text style of a descendant", r.styles.length === 1 && r.styles[0].name === "Text/Body" && r.styles[0].kind === "text");
  assert("counts what it scanned", r.nodes === 1 && r.scanned === 2);
  page.selection = [frame];
  assert("with no id it uses the selection", (await sb.handlers.get_variable_defs({})).variables.length === 2);
  page.selection = [];
  assert("nothing selected and no id is explained", /pass nodeId/.test(await rejects(() => sb.handlers.get_variable_defs({}))));
}

console.log("\n# Code Connect (light)");
{
  const comp = mk("COMPONENT", { name: "Button" }), set = mk("COMPONENT_SET", { name: "Chip" }), variant = mk("COMPONENT", { name: "State=On", parent: set }); set.children.push(variant);
  const inst = mk("INSTANCE", { name: "Button 1", getMainComponentAsync: async () => comp }), inst2 = mk("INSTANCE", { name: "Chip 1", getMainComponentAsync: async () => variant });
  const send = async (op, p) => sb.handlers[op](p);
  const set1 = await runCodeConnect({ action: "set", nodeId: comp.id, file: "src/Button.tsx", exportName: "Button", props: { Label: "children" }, framework: "react" }, send);
  assert("set stores the mapping on the component", set1.mapping.file === "src/Button.tsx" && JSON.parse(comp.getSharedPluginData("unifigma", "codeConnect")).props.Label === "children");
  const g = await runCodeConnect({ action: "get", nodeId: inst.id }, send);
  assert("get on an instance reads its main component's mapping", g.mapping && g.mapping.exportName === "Button" && g.componentId === comp.id);
  await runCodeConnect({ action: "set", nodeId: set.id, file: "src/Chip.tsx" }, send);
  const g2 = await runCodeConnect({ action: "get", nodeId: inst2.id }, send);
  assert("a variant instance falls back to the component set's mapping", g2.mapping && g2.mapping.file === "src/Chip.tsx" && g2.componentId === set.id);
  const list = await runCodeConnect({ action: "list" }, send);
  assert("list shows mapped components and counts the rest", list.mapped.length === 2 && list.unmapped === 0);
  assert("only components can be mapped", /COMPONENT or COMPONENT_SET/.test(await rejects(() => runCodeConnect({ action: "set", nodeId: inst.id, file: "x" }, send))));
  assert("file is required", /file/.test(await rejects(() => runCodeConnect({ action: "set", nodeId: comp.id }, send))));
  await runCodeConnect({ action: "clear", nodeId: comp.id }, send);
  assert("clear removes it", (await runCodeConnect({ action: "get", nodeId: inst.id }, send)).mapping === null);
  assert("an instance of a missing component is explained", (await send("cc_get", { id: mk("INSTANCE", { getMainComponentAsync: async () => null }).id })).note !== undefined);
}

console.log("\n# FigJam in the plugin");
{
  const send = async (op, p) => sb.handlers[op](p);
  assert("drawing outside FigJam says what to do", /FigJam board/.test(await rejects(() => runFigjam({ action: "diagram", mermaid: "graph LR\nA-->B" }, send))));
  editorType = "figjam";
  const r = await runFigjam({ action: "diagram", mermaid: "graph LR\nA[Start]-->|go|B{Ok?}" }, send);
  assert("shapes and a labelled connector are created and connected", shapes.length === 2 && connectors.length === 1 && shapes[1].shapeType === "DIAMOND" && connectors[0].text.characters === "go" && connectors[0].connectorStart.endpointNodeId === shapes[0].id && connectors[0].connectorEnd.endpointNodeId === shapes[1].id && connectors[0].connectorEndStrokeCap === "ARROW_LINES", J(r));
  assert("shape text is set", shapes[0].text.characters === "Start");
  assert("an edge to an undrawn node is explained", /not drawn/.test(await rejects(() => send("figjam_draw", { nodes: [{ id: "a", label: "A" }], edges: [{ from: "a", to: "zzz" }] }))));
  const read = await runFigjam({ action: "read" }, send);
  assert("read lists shapes and connectors with their ends", read.count >= 3 && read.nodes.some(n => n.type === "CONNECTOR" && n.to === shapes[1].id), J(read.nodes.map(n => n.type)));
}

console.log(`\n${passed + failed} tests: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
