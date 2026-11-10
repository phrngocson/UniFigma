#!/usr/bin/env node
// figma_prototype: builders, graph and lint (pure), then the tool end to end against the real plugin handlers
// running on a mock Figma. Run: node scripts/test-prototype.mjs
import { loadPlugin } from "./lib/load-plugin.mjs";
import { buildReaction, buildTransition, buildEasing, buildTrigger } from "../server/prototype/reactions.js";
import { lint, toMermaid } from "../server/prototype/graph.js";
import { runPrototype } from "../server/prototype/tool.js";

let passed = 0, failed = 0;
const assert = (label, ok, detail = "") => {
  if (ok) { console.log("  ✓", label); passed++; } else { console.error("  ✗", label, detail ? "— " + detail : ""); failed++; }
};
const J = (x) => JSON.stringify(x);
const throws = (fn) => { try { fn(); return ""; } catch (e) { return e.message; } };

console.log("\n# Builders");
{
  assert("default transition: smart animate, 0.3 s, ease in and out", J(buildTransition()) === J({ type: "SMART_ANIMATE", easing: { type: "EASE_IN_AND_OUT" }, duration: 0.3 }));
  assert("transition null = instant", buildTransition(null) === null);
  assert("duration is seconds: 300 is refused with a hint", /seconds/.test(throws(() => buildTransition({ type: "DISSOLVE", duration: 300 }))));
  assert("directional transitions get a direction", buildTransition({ type: "PUSH", direction: "right" }).direction === "RIGHT");
  assert("bad direction", /LEFT, RIGHT/.test(throws(() => buildTransition({ type: "PUSH", direction: "up" }))));
  assert("unknown transition lists the types", /SMART_ANIMATE/.test(throws(() => buildTransition("FADE"))));
  assert("easing alias EASE_IN_OUT maps to Figma's name", buildEasing("ease_in_out").type === "EASE_IN_AND_OUT");
  assert("bezier easing", buildEasing({ bezier: [0.2, 0, 0, 1] }).easingFunctionCubicBezier.x2 === 0);
  assert("spring easing drops initialVelocity", J(buildEasing({ spring: { mass: 1, stiffness: 200, damping: 20, initialVelocity: 5 } }).easingFunctionSpring) === J({ mass: 1, stiffness: 200, damping: 20 }));
  assert("unknown easing", /BOUNCY/.test(throws(() => buildEasing("wobble"))));
  assert("after trigger needs a timeout in ms", /milliseconds/.test(throws(() => buildTrigger("after"))) && buildTrigger({ type: "after", timeout: 800 }).timeout === 800);
  assert("key trigger needs keyCodes", /keyCodes/.test(throws(() => buildTrigger("key"))));
  assert("mouse triggers carry a delay", buildTrigger("mouse_enter").delay === 0);
  assert("unknown trigger lists the names", /click, press/.test(throws(() => buildTrigger("tap"))));
  const nav = buildReaction({ trigger: "click", do: "navigate", to: "1:2" });
  assert("navigate reaction in Plugin API shape", nav.trigger.type === "ON_CLICK" && nav.actions[0].type === "NODE" && nav.actions[0].navigation === "NAVIGATE" && nav.actions[0].destinationId === "1:2" && nav.actions[0].transition.duration === 0.3, J(nav));
  assert("missing destination is explained", /needs 'to'/.test(throws(() => buildReaction({ do: "navigate" }))));
  assert("back / close need no destination", buildReaction({ do: "back" }).actions[0].type === "BACK" && buildReaction({ do: "close" }).actions[0].type === "CLOSE");
  assert("url must be http(s)", /http/.test(throws(() => buildReaction({ do: "url", url: "javascript:alert(1)" }))) && buildReaction({ do: "url", url: "https://a.b" }).actions[0].url === "https://a.b");
  const plan = (() => { try { buildReaction({ do: "SET_VARIABLE" }); } catch (e) { return e; } })();
  assert("variable actions are reported as plan-blocked", plan && plan.code === "PLAN" && /plan/.test(plan.message));
  assert("SCROLL_ANIMATE without scroll_to is refused", /scroll_to/.test(throws(() => buildReaction({ do: "navigate", to: "1:2", transition: { type: "SCROLL_ANIMATE" } }))));
  assert("scroll_to defaults to SCROLL_ANIMATE", buildReaction({ do: "scroll_to", to: "1:9" }).actions[0].transition.type === "SCROLL_ANIMATE");
  assert("several actions on one trigger", buildReaction({ trigger: "click", actions: [{ do: "navigate", to: "1:2" }, { do: "url", url: "https://a.b" }] }).actions.length === 2);
}

console.log("\n# Graph and lint");
{
  const nav = (to, dur = 0.3) => ({ type: "NODE", navigation: "NAVIGATE", destinationId: to, transition: { type: "SMART_ANIMATE", duration: dur } });
  const rx = (nodeId, nodeName, frameId, ...actions) => ({ nodeId, nodeName, frameId, reactions: [{ trigger: { type: "ON_CLICK" }, actions }] });
  const scan = {
    frames: [{ id: "f1", name: "Home" }, { id: "f2", name: "Settings" }, { id: "f3", name: "Orphan" }, { id: "f4", name: "Dead" }, { id: "f5", name: "Sheet" }],
    reactions: [rx("b1", "Open settings", "f1", nav("f2")), rx("b2", "Back", "f2", { type: "BACK" }), rx("b3", "Go dead", "f1", nav("f4", 0.8)), rx("b4", "Ghost", "f1", nav("zzz")), rx("b5", "Orphan link", "f3", nav("f1")), rx("b6", "Sheet", "f1", { type: "NODE", navigation: "OVERLAY", destinationId: "f5" })],
    flows: [{ nodeId: "f1", name: "Main" }],
  };
  const r = lint(scan), codes = r.issues.map(i => i.code);
  assert("missing destination is an error and fails the lint", codes.includes("missing-destination") && r.ok === false);
  assert("a reachable frame with no way out is a dead end", r.issues.some(i => i.code === "dead-end" && i.frameId === "f4"));
  assert("a frame with a Back action is not a dead end", !r.issues.some(i => i.code === "dead-end" && i.frameId === "f2"));
  assert("a frame nothing leads to is unreachable", r.issues.some(i => i.code === "unreachable" && i.frameId === "f3"));
  assert("an overlay without Close is flagged", r.issues.some(i => i.code === "overlay-no-close" && i.frameId === "f5"));
  assert("slow transitions are info", r.issues.some(i => i.code === "slow-transition" && i.level === "info"));
  assert("no flow start is flagged", lint({ ...scan, flows: [] }).issues.some(i => i.code === "no-start"));
  const dup = lint({ frames: scan.frames, flows: scan.flows, reactions: [{ nodeId: "x", nodeName: "Btn", frameId: "f1", reactions: [{ trigger: { type: "ON_CLICK" }, actions: [nav("f2")] }, { trigger: { type: "ON_CLICK" }, actions: [nav("f3")] }] }] });
  assert("duplicate triggers on one node", dup.issues.some(i => i.code === "duplicate-trigger"));
  const m = toMermaid(scan);
  assert("mermaid draws frames and edges, dotted for overlays", /^flowchart LR/.test(m) && m.includes('["Home"]') && m.includes("-.->") && m.includes("Open settings"), m);
  assert("mermaid skips links to missing frames", !m.includes("zzz"));
}

// ── mock Figma ──────────────────────────────────────────────────────────────
let nextId = 1;
const nodes = {}, calls = [];
function mk(type, extra = {}) {
  const n = {
    id: `5:${nextId++}`, type, name: type, x: 0, y: 0, width: 100, height: 100, children: [], parent: null, reactions: [], removed: false, opacity: 1,
    appendChild(c) { if (c.parent) c.parent.children = c.parent.children.filter(k => k !== c); c.parent = this; this.children.push(c); },
    async setReactionsAsync(r) { calls.push(["setReactionsAsync", this.id, r]); if (this.blockPlan && r.some(x => x.actions.some(a => a.type === "SET_VARIABLE"))) throw new Error("You cannot use SET_VARIABLE actions in Reactions with your current plan."); this.reactions = r; },
    findAll(fn) { const out = []; const walk = (k) => { for (const c of k.children || []) { if (fn(c)) out.push(c); walk(c); } }; walk(this); return out; },
    clone() { const c = mk(this.type, { name: this.name, width: this.width, height: this.height }); if (this.parent) this.parent.appendChild(c); return c; },
    async setFillsAsync(f) { this.fills = f; },
    findOne(fn) { return this.findAll(fn)[0] || null; },
    ...extra,
  };
  nodes[n.id] = n; return n;
}
const page = mk("PAGE", { name: "Screens", flowStartingPoints: [] });
const frame = (name, parent = page, extra = {}) => { const f = mk("FRAME", { name, overflowDirection: "NONE", numberOfFixedChildren: 0, clipsContent: true, ...extra }); parent.appendChild(f); return f; };
const home = frame("Home"), settings = frame("Settings"), nested = frame("Nested", home);
const btn = mk("RECTANGLE", { name: "Open settings" }); home.appendChild(btn);
const back = mk("RECTANGLE", { name: "Back" }); settings.appendChild(back);
const figma = {
  mixed: Symbol("m"), currentPage: page, root: { id: "0:0", children: [page] },
  getNodeByIdAsync: async (id) => nodes[id] || null,
  combineAsVariants(list, parent) { const s = mk("COMPONENT_SET", { name: "set" }); parent.appendChild(s); list.forEach(c => { s.appendChild(c); c.parent = s; }); return s; },
  commitUndo() { calls.push(["commitUndo"]); },
};
const sb = loadPlugin({ figma });
const send = async (op, params) => { calls.push([op]); if (!sb.handlers[op]) throw new Error("no handler " + op); return sb.handlers[op](params); };

console.log("\n# connect");
{
  const r = await runPrototype({ action: "connect", from: btn.id, to: "Settings", transition: { type: "PUSH", direction: "LEFT", duration: 0.35 } }, send);
  const rx = btn.reactions[0];
  assert("the reaction is written with the destination resolved from its name", r.total === 1 && rx.actions[0].destinationId === settings.id && rx.actions[0].transition.type === "PUSH", J(rx));
  await runPrototype({ action: "connect", from: btn.id, trigger: "hover", do: "overlay", to: "Settings" }, send);
  assert("mode add keeps the earlier reaction", btn.reactions.length === 2);
  await runPrototype({ action: "connect", from: btn.id, to: "Settings", mode: "replace" }, send);
  assert("mode replace swaps them", btn.reactions.length === 1);
  let msg = ""; try { await runPrototype({ action: "connect", from: btn.id, to: "Nested" }, send); } catch (e) { msg = e.message; }
  assert("a nested frame as destination is explained", /no top-level frame named "Nested".*nested inside another frame/.test(msg), msg);
  msg = ""; try { await runPrototype({ action: "connect", from: btn.id, to: nested.id }, send); } catch (e) { msg = e.message; }
  assert("the plugin refuses a nested frame given by id and says why", /nested inside FRAME "Home".*top-level/.test(msg), msg);
  msg = ""; try { await runPrototype({ action: "connect", from: btn.id, to: "Nowhere" }, send); } catch (e) { msg = e.message; }
  assert("an unknown frame name lists the frames", /no top-level frame named "Nowhere".*Home/.test(msg), msg);
  msg = ""; try { await runPrototype({ action: "connect", from: btn.id, do: "set_variable" }, send); } catch (e) { msg = e.message; }
  assert("plan-blocked actions say so", /plan/.test(msg), msg);
  msg = ""; try { await runPrototype({ action: "connect", from: "5:9999", to: "Settings" }, send); } catch (e) { msg = e.message; }
  assert("an unknown source node", /Node not found/.test(msg), msg);
  msg = ""; try { await runPrototype({ action: "connect", from: settings.id, do: "change_to", to: home.id }, send); } catch (e) { msg = e.message; }
  assert("change_to outside a component set is explained", /variant/.test(msg), msg);
  await runPrototype({ action: "remove", from: btn.id }, sb.handlers.removeReactions ? send : send).catch(() => {});
}

console.log("\n# auto_wire, flow, lint");
{
  btn.reactions = []; back.reactions = [];
  const r = await runPrototype({ action: "auto_wire", links: [{ from: { frame: "Home", name: "Open settings" }, to: "Settings", transition: { type: "DISSOLVE", duration: 0.2 } }], back: { name: "Back" } }, send);
  assert("auto_wire resolves layers by name and adds Back actions", r.wired === 2 && btn.reactions[0].actions[0].destinationId === settings.id && back.reactions[0].actions[0].type === "BACK", J(r));
  assert("it ends with an undo checkpoint request", calls.some(c => c[0] === "vector_commit"));
  await runPrototype({ action: "auto_wire", defaults: { mode: "replace" }, links: [{ from: { frame: "Home", name: "Open settings" }, to: "Settings" }] }, send);
  assert("defaults.mode replace makes re-running auto_wire idempotent", btn.reactions.length === 1, String(btn.reactions.length));
  let msg = ""; try { await runPrototype({ action: "auto_wire", links: [{ from: { frame: "Home", name: "Missing" }, to: "Settings" }] }, send); } catch (e) { msg = e.message; }
  assert("a link whose layer is missing says which and what was done", /links\[0\].*no layer named "Missing"/.test(msg), msg);
  const dupLayer = mk("RECTANGLE", { name: "Open settings" }); home.appendChild(dupLayer);
  msg = ""; try { await runPrototype({ action: "auto_wire", links: [{ from: { frame: "Home", name: "Open settings" }, to: "Settings" }] }, send); } catch (e) { msg = e.message; }
  assert("duplicate layer names ask for first:true or an id", /2 layers are named/.test(msg), msg);
  home.children = home.children.filter(c => c !== dupLayer);
  const f = await runPrototype({ action: "flow", add: ["Home"] }, send);
  assert("flow start is written", f.flows.length === 1 && page.flowStartingPoints[0].nodeId === home.id);
  msg = ""; try { await runPrototype({ action: "flow", add: ["Nested"] }, send); } catch (e) { msg = e.message; }
  assert("a nested frame cannot start a flow", /top-level/.test(msg), msg);
  const l = await runPrototype({ action: "lint" }, send);
  assert("lint on the wired page: Home -> Settings, Back present, no errors", l.ok && l.counts.links === 1, J(l));
  const g = await runPrototype({ action: "graph" }, send);
  assert("graph names frames and carries Mermaid", g.edges[0].from === "Home" && g.edges[0].to === "Settings" && /flowchart/.test(g.mermaid), J(g.edges));
}

console.log("\n# scroll, states, scan");
{
  const col = frame("Feed"); for (let i = 0; i < 4; i++) col.appendChild(mk("RECTANGLE"));
  const s = await runPrototype({ action: "scroll", from: col.id, overflowDirection: "vertical", numberOfFixedChildren: 2 }, send);
  assert("scroll sets direction and fixed layers", s.overflowDirection === "VERTICAL" && s.numberOfFixedChildren === 2);
  let msg = ""; try { await runPrototype({ action: "scroll", from: col.id, numberOfFixedChildren: 9 }, send); } catch (e) { msg = e.message; }
  assert("too many fixed layers is explained", /0\.\.4/.test(msg), msg);
  msg = ""; try { await runPrototype({ action: "scroll", from: btn.id, overflowDirection: "VERTICAL" }, send); } catch (e) { msg = e.message; }
  assert("a non-frame cannot scroll", /only frames scroll/.test(msg), msg);
  const old = await sb.handlers.setScrollBehavior({ id: col.id, scrollBehavior: "FIXED", numberOfFixedChildren: 1 });
  assert("the old setScrollBehavior no longer writes a made-up property", old.ignored && /numberOfFixedChildren/.test(old.ignored) && col.numberOfFixedChildren === 1, J(old));
  const comp = mk("COMPONENT", { name: "Button" }); page.appendChild(comp);
  const st = await runPrototype({ action: "states", from: comp.id, overrides: { Hover: { opacity: 0.9 }, Pressed: { fill: "#0A5FD6" } } }, send);
  const [d, h, p] = st.variants.map(v => nodes[v.id]);
  assert("states builds State=Default/Hover/Pressed in one set", st.variants.map(v => v.name).join() === "State=Default,State=Hover,State=Pressed" && d.parent.type === "COMPONENT_SET");
  assert("overrides are applied to the right variant", h.opacity === 0.9 && p.fills && p.fills[0].type === "SOLID");
  assert("Default -> Hover on mouse enter; Hover -> Default and Pressed; Pressed -> Hover", d.reactions[0].trigger.type === "MOUSE_ENTER" && d.reactions[0].actions[0].destinationId === h.id && h.reactions.length === 2 && h.reactions[1].actions[0].destinationId === p.id && p.reactions[0].actions[0].destinationId === h.id, J(h.reactions.map(r => r.trigger.type)));
  const inVariant = await runPrototype({ action: "connect", from: d.id, trigger: "press", do: "change_to", to: p.id }, send);
  assert("change_to inside one set is accepted", inVariant.added === 1);
  msg = ""; try { await runPrototype({ action: "states", from: d.id }, send); } catch (e) { msg = e.message; }
  assert("states on a component already in a set is refused", /already belongs/.test(msg), msg);
  const scan = await runPrototype({ action: "scan" }, send);
  assert("scan lists top-level frames and reactions with their owner frame", scan.frames.some(f => f.name === "Home") && scan.reactions.some(r => r.nodeName === "Open settings" && r.frameId === home.id) && scan.flows.length === 1);
  msg = ""; try { await runPrototype({ action: "bogus" }, send); } catch (e) { msg = e.message; }
  assert("unknown action lists the choices", /Actions:.*auto_wire/.test(msg));
  btn.blockPlan = true;
  msg = ""; try { await sb.handlers.proto_connect({ id: btn.id, reactions: [{ trigger: { type: "ON_CLICK" }, actions: [{ type: "SET_VARIABLE" }] }] }); } catch (e) { msg = e.message; }
  assert("Figma's plan error is rewritten in plain words", /Your Figma plan does not allow/.test(msg), msg);
}

console.log(`\n${passed + failed} tests: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
