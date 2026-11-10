// ─── VECTOR HANDLERS ───
// Thin appliers for the figma_vector tool. All geometry (paths, shapes, edits, fitting) is computed
// in Node (server/vector/); here we only touch the Plugin API. See docs/api-probe.md for what was
// measured on a real file: vectorNetwork tangents are relative to the vertex, brushes need
// loadBrushesAsync("STRETCH" | "SCATTER"), flatten also turns text into outlines.

var VECTOR_WIDTH_PROFILES = ["NONE", "WEDGE", "TAPER", "QUARTER_TAPER", "EYE", "MIRRORED_TAPER", "CUSTOM"];

async function setNodePaints(node, key, paints) {
  if (paints === undefined) return;
  var fn = key === "fills" ? "setFillsAsync" : "setStrokesAsync";
  if (typeof node[fn] === "function") await node[fn](paints);
  else node[key] = paints;
}

async function applyBrush(node, spec) {
  // spec: { type: "BRUSH", brushType: "STRETCH" | "SCATTER", brushName, direction?, gap?, wiggle?, ... }
  var kind = spec.brushType || "STRETCH";
  if (typeof figma.loadBrushesAsync !== "function") throw new Error("this Figma version has no brush strokes (loadBrushesAsync missing)");
  await figma.loadBrushesAsync(kind);
  node.complexStrokeProperties = spec;
}

async function applyVectorStyle(node, p) {
  if (p.fills !== undefined) await setNodePaints(node, "fills", buildVectorPaints(p.fills));
  if (p.strokes !== undefined) await setNodePaints(node, "strokes", buildVectorPaints(p.strokes));
  if (p.strokeWeight !== undefined) node.strokeWeight = p.strokeWeight;
  if (p.strokeAlign) node.strokeAlign = p.strokeAlign;
  if (p.strokeCap) node.strokeCap = p.strokeCap;
  if (p.strokeJoin) node.strokeJoin = p.strokeJoin;
  if (p.miterLimit !== undefined) node.strokeMiterLimit = p.miterLimit;
  if (p.dashPattern !== undefined) node.dashPattern = p.dashPattern;
  if (p.opacity !== undefined) node.opacity = p.opacity;
  if (p.blendMode) node.blendMode = p.blendMode;
  if (p.effects !== undefined) applyEffects(node, p.effects);
  if (p.variableWidth !== undefined) {
    var vw = p.variableWidth;
    if (vw === null || vw === "NONE") node.variableWidthStrokeProperties = { widthProfile: "NONE" };
    else {
      var prof = typeof vw === "string" ? vw : (vw.profile || vw.widthProfile);
      if (VECTOR_WIDTH_PROFILES.indexOf(prof) < 0) throw new Error("variableWidth profile must be one of " + VECTOR_WIDTH_PROFILES.join(", "));
      var props = { widthProfile: prof };
      if (prof === "CUSTOM") {
        var pts = vw.points || vw.variableWidthPoints;
        if (!pts || pts.length < 2) throw new Error("CUSTOM variableWidth needs points: [{ position: 0..1, width: 0..1 }, ...]");
        props.variableWidthPoints = pts.map(function (pt) { return { position: pt.position, width: pt.width }; });
      }
      node.variableWidthStrokeProperties = props;
    }
  }
  if (p.brush) await applyBrush(node, Object.assign({ type: "BRUSH" }, p.brush));
  if (p.dynamic) node.complexStrokeProperties = Object.assign({ type: "DYNAMIC" }, p.dynamic);
  if (p.name) node.name = p.name;
  if (p.rotation) node.rotation = p.rotation;
}

async function vectorParent(params) {
  if (!params.parentId) return targetPage();
  var parent = await findNodeByIdAsync(params.parentId);
  if (!parent) throw new Error("parentId not found: " + params.parentId);
  if (!("appendChild" in parent)) throw new Error("parent " + parent.type + " cannot hold children");
  return parent;
}

function vectorInfo(node) {
  var info = nodeToInfo(node);
  if (node.type === "VECTOR" && node.vectorNetwork) {
    info.vertices = node.vectorNetwork.vertices.length;
    info.segments = node.vectorNetwork.segments.length;
  }
  return info;
}

handlers.vector_create = async function (params) {
  var network = sanitizeNetwork(params.network);
  var node = figma.createVector();
  try {
    await node.setVectorNetworkAsync(network);
    var parent = await vectorParent(params);
    parent.appendChild(node);
    node.x = params.x !== undefined ? params.x : 0;
    node.y = params.y !== undefined ? params.y : 0;
    // A new Figma vector carries a default 1px black stroke. Say fill only and you get fill only (and vice versa).
    var style = Object.assign({}, params);
    if (style.fills !== undefined && style.strokes === undefined) style.strokes = [];
    if (style.strokes !== undefined && style.fills === undefined) style.fills = [];
    await applyVectorStyle(node, style);
  } catch (e) {
    try { node.remove(); } catch (e2) {}
    throw e;
  }
  return vectorInfo(node);
};

// Several shapes at once; one result entry per item. A failure stops the batch and reports where.
handlers.vector_create_many = async function (params) {
  var items = params.items || [], out = [];
  for (var i = 0; i < items.length; i++) {
    try { out.push(await handlers.vector_create(Object.assign({}, { parentId: params.parentId }, items[i]))); }
    catch (e) { throw new Error("items[" + i + "]: " + e.message + " (created " + out.length + " before the failure: " + out.map(function (o) { return o.id; }).join(", ") + ")"); }
  }
  return { created: out };
};

handlers.vector_get = async function (params) {
  var node = await resolveNode(params);
  if (!node) throw new Error("Node not found");
  if (node.type !== "VECTOR") {
    throw new Error("vector_get reads VECTOR nodes; this is " + node.type + ". Use vector_flatten first (it turns shapes, text, booleans into one editable vector).");
  }
  var net = node.vectorNetwork;
  return {
    id: node.id, name: node.name, x: node.x, y: node.y, width: node.width, height: node.height, rotation: node.rotation,
    network: { vertices: net.vertices, segments: net.segments, regions: net.regions },
    vectorPaths: node.vectorPaths,
    strokeWeight: node.strokeWeight, strokeCap: node.strokeCap, strokeJoin: node.strokeJoin, strokeAlign: node.strokeAlign,
    fills: node.fills, strokes: node.strokes,
    variableWidthStrokeProperties: node.variableWidthStrokeProperties,
    complexStrokeProperties: node.complexStrokeProperties,
  };
};

// Replace the geometry of an existing vector. Figma shrinks the node box to the geometry, so the caller
// passes the network normalised to a (0,0) top-left plus `offset`: where that corner sat in the node's old
// local space. We move the node by that offset so the drawing does not jump.
handlers.vector_set = async function (params) {
  var node = await resolveNode(params);
  if (!node) throw new Error("Node not found");
  if (node.type !== "VECTOR") throw new Error("vector_set needs a VECTOR node; this is " + node.type);
  var network = sanitizeNetwork(params.network);
  var m = node.relativeTransform;
  await node.setVectorNetworkAsync(network);
  var ox = params.offset ? vecNum(params.offset.x, 0) : 0, oy = params.offset ? vecNum(params.offset.y, 0) : 0;
  if (ox || oy) {
    node.relativeTransform = [[m[0][0], m[0][1], m[0][2] + m[0][0] * ox + m[0][1] * oy], [m[1][0], m[1][1], m[1][2] + m[1][0] * ox + m[1][1] * oy]];
  }
  await applyVectorStyle(node, params);
  return vectorInfo(node);
};

handlers.vector_style = async function (params) {
  var ids = params.nodeIds || (params.id || params.nodeId ? [params.id || params.nodeId] : []);
  if (!ids.length) throw new Error("pass nodeId or nodeIds");
  var out = [];
  for (var i = 0; i < ids.length; i++) {
    var node = await findNodeByIdAsync(ids[i]);
    if (!node) throw new Error("Node not found: " + ids[i]);
    await applyVectorStyle(node, params);
    out.push(nodeToInfo(node));
  }
  return { styled: out };
};

async function vectorNodes(ids, what) {
  if (!ids || ids.length < 1) throw new Error(what + " needs nodeIds");
  var nodes = [];
  for (var i = 0; i < ids.length; i++) {
    var n = await findNodeByIdAsync(ids[i]);
    if (!n) throw new Error("Node not found: " + ids[i]);
    nodes.push(n);
  }
  return nodes;
}

handlers.vector_boolean = async function (params) {
  var ops = { union: "union", subtract: "subtract", intersect: "intersect", exclude: "exclude" };
  var op = ops[String(params.op || "").toLowerCase()];
  if (!op) throw new Error("op must be one of union, subtract, intersect, exclude");
  var nodes = await vectorNodes(params.nodeIds, "vector_boolean");
  if (nodes.length < 2) throw new Error("a boolean operation needs at least 2 nodes");
  var parent = nodes[0].parent || targetPage();
  var result = figma[op](nodes, parent);
  if (params.flatten) result = figma.flatten([result], parent);
  if (params.name) result.name = params.name;
  await applyVectorStyle(result, Object.assign({}, params, { name: undefined }));
  return vectorInfo(result);
};

// Merge shapes, booleans or text into one VECTOR. With text this is the "convert to outlines" operation.
handlers.vector_flatten = async function (params) {
  var nodes = await vectorNodes(params.nodeIds || (params.id || params.nodeId ? [params.id || params.nodeId] : []), "vector_flatten");
  var parent = nodes[0].parent || targetPage();
  var flat = figma.flatten(nodes, parent);
  if (params.name) flat.name = params.name;
  return vectorInfo(flat);
};

handlers.vector_outline_stroke = async function (params) {
  var node = await resolveNode(params);
  if (!node) throw new Error("Node not found");
  if (typeof node.outlineStroke !== "function") throw new Error(node.type + " cannot outline its stroke");
  var out = node.outlineStroke();
  if (!out) throw new Error("nothing to outline (does the node have a visible stroke?)");
  if (params.name) out.name = params.name;
  if (params.removeOriginal) node.remove();
  return vectorInfo(out);
};

// The first node becomes the mask of the others, grouped together.
handlers.vector_mask = async function (params) {
  var nodes = await vectorNodes(params.nodeIds, "vector_mask");
  if (nodes.length < 2) throw new Error("a mask needs the mask shape first and at least one node to mask");
  var mask = nodes[0];
  mask.isMask = true;
  if (params.maskType) mask.maskType = params.maskType;
  var parent = mask.parent || targetPage();
  var group = figma.group(nodes, parent);
  if (params.name) group.name = params.name;
  return nodeToInfo(group);
};

handlers.vector_import_svg = async function (params) {
  if (!params.svg) throw new Error("svg markup is required");
  var node = figma.createNodeFromSvg(params.svg);
  var parent = await vectorParent(params);
  parent.appendChild(node);
  if (params.x !== undefined) node.x = params.x;
  if (params.y !== undefined) node.y = params.y;
  if (params.width && params.height) node.resize(params.width, params.height);
  if (params.name) node.name = params.name;
  var vectors = node.findAll ? node.findAll(function (n) { return n.type === "VECTOR"; }).length : 0;
  return { node: nodeToInfo(node), vectors: vectors };
};

handlers.vector_commit = async function () {
  if (typeof figma.commitUndo === "function") { figma.commitUndo(); return { committed: true }; }
  return { committed: false };
};
