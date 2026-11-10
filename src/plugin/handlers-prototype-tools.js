// ─── PROTOTYPE TOOL HANDLERS ───
// Appliers and scanners for the figma_prototype tool (server/prototype/). Rules checked here were measured on
// a real file, see docs/api-probe.md: NAVIGATE/OVERLAY/SWAP need a top-level frame on the same page, CHANGE_TO
// only works between variants of one component set, variable actions are blocked by the Figma plan.

function isTopLevelFrame(node) {
  return !!node && !!node.parent && (node.parent.type === "PAGE" || node.parent.type === "SECTION");
}

function protoTopAncestor(node) {
  var n = node;
  while (n && n.parent && n.parent.type !== "PAGE" && n.parent.type !== "SECTION") n = n.parent;
  return n;
}

function friendlyProtoError(e) {
  var m = e && e.message ? e.message : String(e);
  if (/current plan/i.test(m)) return "Your Figma plan does not allow this prototype action (" + m + ")";
  return m;
}

async function protoCheckAction(source, a) {
  if (a.type !== "NODE") return;
  var nav = a.navigation;
  if (nav === "SCROLL_TO") return;
  var dest = a.destinationId ? await findNodeByIdAsync(a.destinationId) : null;
  if (!dest) throw new Error("destination " + a.destinationId + " does not exist");
  if (nav === "CHANGE_TO") {
    if (dest.type !== "COMPONENT" || !dest.parent || dest.parent.type !== "COMPONENT_SET") throw new Error("change_to must point at a variant (a COMPONENT inside a component set); " + dest.name + " is a " + dest.type);
    var sp = source; while (sp && sp.type !== "COMPONENT" && sp.parent) sp = sp.parent;
    if (!sp || !sp.parent || sp.parent.type !== "COMPONENT_SET" || sp.parent.id !== dest.parent.id) throw new Error("change_to only works from inside a variant of the same component set as the destination");
    return;
  }
  if (!isTopLevelFrame(dest)) throw new Error(nav.toLowerCase() + " destination \"" + dest.name + "\" is nested inside " + (dest.parent ? dest.parent.type + " \"" + dest.parent.name + "\"" : "nothing") + "; Figma only accepts top-level frames on the page (move it out first)");
  if (dest.parent.type === "PAGE" && dest.parent.id !== targetPage().id) throw new Error("destination \"" + dest.name + "\" is on another page; navigation targets must be on the same page");
}

handlers.proto_connect = async function (params) {
  var node = await findNodeByIdAsync(params.id || params.nodeId);
  if (!node) throw new Error("Node not found: " + (params.id || params.nodeId));
  if (!("setReactionsAsync" in node)) throw new Error("Node type " + node.type + " cannot have prototype reactions");
  var incoming = params.reactions || [];
  for (var i = 0; i < incoming.length; i++) for (var j = 0; j < incoming[i].actions.length; j++) {
    try { await protoCheckAction(node, incoming[i].actions[j]); } catch (e) { throw new Error("reactions[" + i + "].actions[" + j + "]: " + e.message); }
  }
  var existing = params.mode === "replace" ? [] : (node.reactions || []).map(function (r) { return { trigger: r.trigger, actions: r.actions || (r.action ? [r.action] : []) }; });
  var next = existing.concat(incoming);
  try { await node.setReactionsAsync(next); } catch (e) { throw new Error(friendlyProtoError(e)); }
  return { id: node.id, name: node.name, total: next.length, added: incoming.length };
};

function trimReaction(r) {
  var acts = (r.actions || (r.action ? [r.action] : [])).map(function (a) {
    var o = { type: a.type };
    if (a.navigation) o.navigation = a.navigation;
    if (a.destinationId) o.destinationId = a.destinationId;
    if (a.url) o.url = a.url;
    if (a.transition) o.transition = { type: a.transition.type, duration: a.transition.duration, direction: a.transition.direction };
    return o;
  });
  return { trigger: r.trigger ? { type: r.trigger.type, timeout: r.trigger.timeout, delay: r.trigger.delay } : null, actions: acts };
}

handlers.proto_scan = async function (params) {
  var page = targetPage();
  var frames = [];
  var tops = [];
  page.children.forEach(function (c) { if (c.type === "SECTION") (c.children || []).forEach(function (k) { tops.push(k); }); else tops.push(c); });
  tops.forEach(function (c) {
    if (["FRAME", "COMPONENT", "COMPONENT_SET", "INSTANCE"].indexOf(c.type) < 0) return;
    frames.push({ id: c.id, name: c.name, type: c.type, x: Math.round(c.x), y: Math.round(c.y), width: Math.round(c.width), height: Math.round(c.height) });
  });
  var withReactions = page.findAll(function (n) { try { return n.reactions && n.reactions.length > 0; } catch (e) { return false; } });
  var cap = (params && params.limit) || 2000, truncated = withReactions.length > cap;
  var reactions = withReactions.slice(0, cap).map(function (n) {
    var top = protoTopAncestor(n);
    return { nodeId: n.id, nodeName: n.name, nodeType: n.type, frameId: top ? top.id : null, reactions: n.reactions.map(trimReaction) };
  });
  var flows = [];
  try { flows = (page.flowStartingPoints || []).map(function (f) { return { nodeId: f.nodeId, name: f.name }; }); } catch (e) {}
  var out = { page: { id: page.id, name: page.name }, frames: frames, reactions: reactions, flows: flows };
  if (truncated) out.truncated = withReactions.length;
  return out;
};

handlers.proto_flow = async function (params) {
  var page = targetPage();
  var list = (page.flowStartingPoints || []).map(function (f) { return { nodeId: f.nodeId, name: f.name }; });
  if (params.set) list = params.set.map(function (f) { return { nodeId: f.nodeId, name: f.name }; });
  (params.remove || []).forEach(function (id) { list = list.filter(function (f) { return f.nodeId !== id; }); });
  for (var i = 0; i < (params.add || []).length; i++) {
    var a = params.add[i], node = await findNodeByIdAsync(a.nodeId || a);
    if (!node) throw new Error("flow start not found: " + (a.nodeId || a));
    if (!isTopLevelFrame(node)) throw new Error("a flow can only start at a top-level frame; \"" + node.name + "\" is nested");
    list = list.filter(function (f) { return f.nodeId !== node.id; });
    list.push({ nodeId: node.id, name: a.name || node.name });
  }
  (params.rename || []).forEach(function (r) { list.forEach(function (f) { if (f.nodeId === r.nodeId) f.name = r.name; }); });
  try { page.flowStartingPoints = list; } catch (e) { throw new Error("could not write flow starting points: " + e.message); }
  return { flows: list };
};

var PROTO_OVERFLOW = ["NONE", "HORIZONTAL", "VERTICAL", "BOTH"];
handlers.proto_scroll = async function (params) {
  var node = await findNodeByIdAsync(params.id || params.nodeId);
  if (!node) throw new Error("Node not found");
  if (!("overflowDirection" in node)) throw new Error("only frames scroll; " + node.type + " has no overflowDirection");
  if (params.overflowDirection !== undefined) {
    var d = String(params.overflowDirection).toUpperCase();
    if (PROTO_OVERFLOW.indexOf(d) < 0) throw new Error("overflowDirection must be one of " + PROTO_OVERFLOW.join(", "));
    node.overflowDirection = d;
  }
  if (params.numberOfFixedChildren !== undefined) {
    var n = Math.round(params.numberOfFixedChildren);
    if (!(n >= 0) || n > node.children.length) throw new Error("numberOfFixedChildren must be 0.." + node.children.length + " (the topmost N layers stay fixed while the rest scroll)");
    node.numberOfFixedChildren = n;
  }
  if (params.clipsContent !== undefined) node.clipsContent = !!params.clipsContent;
  return { id: node.id, name: node.name, overflowDirection: node.overflowDirection, numberOfFixedChildren: node.numberOfFixedChildren, clipsContent: node.clipsContent };
};

handlers.proto_find = async function (params) {
  var root = params.frameId ? await findNodeByIdAsync(params.frameId) : targetPage();
  if (!root) throw new Error("frame not found: " + params.frameId);
  var name = String(params.name || "");
  var found = root.findAll ? root.findAll(function (n) { return n.name === name && (!params.type || n.type === params.type); }) : [];
  return { matches: found.slice(0, params.limit || 20).map(function (n) { return { id: n.id, name: n.name, type: n.type }; }), total: found.length };
};

// Turn one component into a component set with interaction states and the reactions that move between them.
handlers.proto_states = async function (params) {
  var comp = await findNodeByIdAsync(params.id || params.nodeId);
  if (!comp) throw new Error("Node not found");
  if (comp.type !== "COMPONENT") throw new Error("states needs a COMPONENT (make one first); this is " + comp.type);
  if (comp.parent && comp.parent.type === "COMPONENT_SET") throw new Error("this component already belongs to a component set");
  var states = params.states && params.states.length ? params.states : ["Default", "Hover", "Pressed"];
  var prop = params.property || "State", baseName = comp.name;
  var parent = comp.parent || targetPage();
  var variants = [comp];
  comp.name = prop + "=" + states[0];
  for (var i = 1; i < states.length; i++) {
    var c = comp.clone(); c.name = prop + "=" + states[i];
    var o = params.overrides && params.overrides[states[i]];
    if (o) {
      if (o.opacity !== undefined) c.opacity = o.opacity;
      if (o.fill) await c.setFillsAsync(solidFill(o.fill));
    }
    variants.push(c);
  }
  var set = figma.combineAsVariants(variants, parent);
  set.name = params.name || baseName;
  var tr = { type: "SMART_ANIMATE", easing: { type: "EASE_OUT" }, duration: 0.15 };
  function go(trigger, target) { return { trigger: trigger, actions: [{ type: "NODE", destinationId: target.id, navigation: "CHANGE_TO", transition: tr, preserveScrollPosition: false }] }; }
  for (var k = 0; k < variants.length; k++) {
    var rs = [];
    if (k === 0 && variants[1]) rs.push(go({ type: "MOUSE_ENTER", delay: 0 }, variants[1]));
    if (k === 1) { rs.push(go({ type: "MOUSE_LEAVE", delay: 0 }, variants[0])); if (variants[2]) rs.push(go({ type: "MOUSE_DOWN", delay: 0 }, variants[2])); }
    if (k === 2) rs.push(go({ type: "MOUSE_UP", delay: 0 }, variants[1]));
    if (rs.length) { try { await variants[k].setReactionsAsync(rs); } catch (e) { throw new Error("created the set " + set.id + " but could not wire " + variants[k].name + ": " + friendlyProtoError(e)); } }
  }
  return { id: set.id, name: set.name, property: prop, variants: variants.map(function (v) { return { id: v.id, name: v.name }; }) };
};
