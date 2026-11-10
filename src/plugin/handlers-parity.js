// ─── PARITY HANDLERS ───
// Things the official Figma MCP does that were missing here: export a node's bytes (for writing to disk),
// the variables and styles a selection uses, a light Code Connect mapping, and FigJam boards.

// ── export_asset ────────────────────────────────────────────────────────────
var EXPORT_FORMATS = ["PNG", "JPG", "SVG", "PDF"];
var EXPORT_MAX_BYTES = 8 * 1024 * 1024;

handlers.export_asset = async function (params) {
  var node = await findNodeByIdAsync(params.id || params.nodeId);
  if (!node) throw new Error("Node not found: " + (params.id || params.nodeId));
  if (typeof node.exportAsync !== "function") throw new Error(node.type + " cannot be exported");
  var format = String(params.format || "PNG").toUpperCase();
  if (EXPORT_FORMATS.indexOf(format) < 0) throw new Error("format must be one of " + EXPORT_FORMATS.join(", "));
  var settings = { format: format };
  if (format === "PNG" || format === "JPG") settings.constraint = { type: "SCALE", value: params.scale || 2 };
  if (format === "SVG") { settings.svgOutlineText = params.outlineText !== false; settings.svgIdAttribute = !!params.svgIds; }
  var bytes = await node.exportAsync(settings);
  if (bytes.length > EXPORT_MAX_BYTES) throw new Error("export is " + Math.round(bytes.length / 1048576) + " MB; over the 8 MB limit per file. Lower the scale or export a smaller node.");
  return { base64: uint8ArrayToBase64(bytes), format: format.toLowerCase(), bytes: bytes.length, nodeId: node.id, nodeName: node.name, width: Math.round(node.width), height: Math.round(node.height) };
};

// ── get_variable_defs ───────────────────────────────────────────────────────
function collectAliases(value, out, depth) {
  if (!value || typeof value !== "object" || depth > 6) return;
  if (value.type === "VARIABLE_ALIAS" && value.id) { out[value.id] = true; return; }
  if (Array.isArray(value)) { for (var i = 0; i < value.length; i++) collectAliases(value[i], out, depth + 1); return; }
  for (var k in value) collectAliases(value[k], out, depth + 1);
}

function varValueToJson(v) {
  if (v && typeof v === "object" && "r" in v) return rgbToHex(v) + (v.a !== undefined && v.a < 1 ? " @" + Math.round(v.a * 100) + "%" : "");
  return v;
}

handlers.get_variable_defs = async function (params) {
  var ids = params.nodeIds || (params.id || params.nodeId ? [params.id || params.nodeId] : figma.currentPage.selection.map(function (n) { return n.id; }));
  if (!ids.length) throw new Error("pass nodeId / nodeIds, or select something");
  var aliases = {}, styleIds = {}, visited = 0;
  function visit(n) {
    if (visited++ > 5000) return;
    try { collectAliases(n.boundVariables, aliases, 0); } catch (e) {}
    ["fills", "strokes", "effects"].forEach(function (k) { try { var arr = n[k]; if (arr && arr.length) arr.forEach(function (p) { collectAliases(p && p.boundVariables, aliases, 0); }); } catch (e) {} });
    ["fillStyleId", "strokeStyleId", "textStyleId", "effectStyleId", "gridStyleId"].forEach(function (k) {
      try { var s = n[k]; if (typeof s === "string" && s) styleIds[s] = k.replace("StyleId", ""); } catch (e) {}
    });
    if (n.children) n.children.forEach(visit);
  }
  for (var i = 0; i < ids.length; i++) { var node = await findNodeByIdAsync(ids[i]); if (!node) throw new Error("Node not found: " + ids[i]); visit(node); }
  var variables = [], collections = {};
  async function describe(vid) {
    var v = await figma.variables.getVariableByIdAsync(vid);
    if (!v) return null;
    var col = collections[v.variableCollectionId] || (collections[v.variableCollectionId] = await figma.variables.getVariableCollectionByIdAsync(v.variableCollectionId));
    var modes = {};
    for (var m = 0; m < col.modes.length; m++) {
      var raw = v.valuesByMode[col.modes[m].modeId];
      if (raw && typeof raw === "object" && raw.type === "VARIABLE_ALIAS") { var target = await figma.variables.getVariableByIdAsync(raw.id); modes[col.modes[m].name] = { alias: target ? target.name : raw.id }; }
      else modes[col.modes[m].name] = varValueToJson(raw);
    }
    return { id: v.id, name: v.name, type: v.resolvedType, collection: col.name, remote: !!v.remote, description: v.description || undefined, values: modes };
  }
  for (var vid in aliases) { var d = await describe(vid); if (d) variables.push(d); }
  var styles = [];
  for (var sid in styleIds) {
    try { var st = await figma.getStyleByIdAsync(sid); if (st) styles.push({ id: st.id, name: st.name, kind: styleIds[sid], type: st.type, remote: !!st.remote }); } catch (e) {}
  }
  return { nodes: ids.length, scanned: visited, variables: variables, styles: styles };
};

// ── Code Connect (light): a mapping stored on the component, no Dev Mode needed ─
var CC_NS = "unifigma", CC_KEY = "codeConnect";

function ccRead(node) {
  try { var raw = node.getSharedPluginData(CC_NS, CC_KEY); return raw ? JSON.parse(raw) : null; } catch (e) { return null; }
}

handlers.cc_set = async function (params) {
  var node = await findNodeByIdAsync(params.id || params.nodeId);
  if (!node) throw new Error("Node not found");
  if (node.type !== "COMPONENT" && node.type !== "COMPONENT_SET") throw new Error("map a COMPONENT or COMPONENT_SET; this is " + node.type);
  if (params.clear) { node.setSharedPluginData(CC_NS, CC_KEY, ""); return { id: node.id, cleared: true }; }
  if (!params.file) throw new Error("file (path of the code component) is required");
  var m = { file: String(params.file), exportName: params.exportName || null, import: params.import || null, props: params.props || {}, example: params.example || null, framework: params.framework || null };
  var json = JSON.stringify(m);
  if (json.length > 90000) throw new Error("mapping is too large (Figma allows 100 KB of shared data per entry)");
  node.setSharedPluginData(CC_NS, CC_KEY, json);
  return { id: node.id, name: node.name, mapping: m };
};

handlers.cc_get = async function (params) {
  var node = await findNodeByIdAsync(params.id || params.nodeId);
  if (!node) throw new Error("Node not found");
  var comp = node;
  if (node.type === "INSTANCE") comp = await node.getMainComponentAsync();
  if (!comp) return { id: node.id, mapping: null, note: "instance of a missing or remote component" };
  var m = ccRead(comp);
  if (!m && comp.parent && comp.parent.type === "COMPONENT_SET") { m = ccRead(comp.parent); comp = comp.parent; }
  return { id: node.id, componentId: comp.id, componentName: comp.name, mapping: m };
};

handlers.cc_list = async function () {
  var comps = figma.currentPage.findAll(function (n) { return n.type === "COMPONENT" || n.type === "COMPONENT_SET"; });
  var mapped = [], unmapped = 0;
  comps.forEach(function (c) {
    if (c.parent && c.parent.type === "COMPONENT_SET") return;
    var m = ccRead(c);
    if (m) mapped.push({ id: c.id, name: c.name, mapping: m }); else unmapped++;
  });
  return { mapped: mapped, unmapped: unmapped };
};

// ── FigJam ──────────────────────────────────────────────────────────────────
function requireFigJam() {
  if (figma.editorType !== "figjam") throw new Error("this needs a FigJam board: open a FigJam file and run UniFigma there (the plugin manifest lists figjam; re-import it once if the menu does not show UniFigma in FigJam)");
}

var FIGJAM_SHAPES = ["SQUARE", "ELLIPSE", "ROUNDED_RECTANGLE", "DIAMOND", "TRIANGLE_UP", "TRIANGLE_DOWN", "PARALLELOGRAM_RIGHT", "PARALLELOGRAM_LEFT", "ENG_DATABASE", "ENG_QUEUE", "ENG_FILE", "ENG_FOLDER"];

handlers.figjam_draw = async function (params) {
  requireFigJam();
  await figma.loadFontAsync({ family: "Inter", style: "Medium" });
  var made = {}, out = { nodes: [], connectors: [] };
  for (var i = 0; i < (params.nodes || []).length; i++) {
    var n = params.nodes[i];
    var s = figma.createShapeWithText();
    var shape = String(n.shape || "ROUNDED_RECTANGLE").toUpperCase();
    s.shapeType = FIGJAM_SHAPES.indexOf(shape) >= 0 ? shape : "ROUNDED_RECTANGLE";
    s.text.characters = String(n.label || n.id);
    s.x = n.x || 0; s.y = n.y || 0;
    if (n.width && n.height) s.resize(n.width, n.height);
    if (n.color) await s.setFillsAsync(solidFill(n.color));
    made[n.id] = s; out.nodes.push({ id: s.id, key: n.id });
  }
  for (var j = 0; j < (params.edges || []).length; j++) {
    var e = params.edges[j], a = made[e.from], b = made[e.to];
    if (!a || !b) throw new Error("edge " + e.from + " -> " + e.to + " names a node that was not drawn");
    var c = figma.createConnector();
    c.connectorStart = { endpointNodeId: a.id, magnet: "AUTO" };
    c.connectorEnd = { endpointNodeId: b.id, magnet: "AUTO" };
    c.connectorEndStrokeCap = "ARROW_LINES";
    if (e.label) c.text.characters = String(e.label);
    if (e.dashed) c.dashPattern = [6, 4];
    out.connectors.push(c.id);
  }
  return out;
};

handlers.figjam_read = async function (params) {
  requireFigJam();
  var nodes = [], limit = params.limit || 500;
  figma.currentPage.findAll(function (n) { return ["STICKY", "SHAPE_WITH_TEXT", "CONNECTOR", "SECTION", "TEXT", "CODE_BLOCK", "TABLE"].indexOf(n.type) >= 0; }).slice(0, limit).forEach(function (n) {
    var o = { id: n.id, type: n.type, x: Math.round(n.x), y: Math.round(n.y) };
    try { if (n.text && n.text.characters) o.text = n.text.characters; else if (n.characters) o.text = n.characters; else if (n.type === "SECTION") o.text = n.name; } catch (e) {}
    if (n.type === "CONNECTOR") { try { o.from = n.connectorStart.endpointNodeId; o.to = n.connectorEnd.endpointNodeId; } catch (e) {} }
    if (n.type === "SHAPE_WITH_TEXT") o.shape = n.shapeType;
    nodes.push(o);
  });
  return { page: figma.currentPage.name, count: nodes.length, nodes: nodes };
};

// ── import_tree: build a nested spec (from HTML import) in one call ─────────
handlers.import_tree = async function (params) {
  var made = 0;
  async function build(spec, parentId, path) {
    var kids = spec.children || [];
    var own = {};
    for (var k in spec) if (k !== "children") own[k] = spec[k];
    if (parentId) own.parentId = parentId;
    var info;
    try { info = await handlers.create(own); } catch (e) { throw new Error(path + " (" + (spec.type || "?") + " \"" + (spec.name || "") + "\"): " + e.message + " [built " + made + " nodes before this]"); }
    made++;
    for (var i = 0; i < kids.length; i++) await build(kids[i], info.id, path + ">" + (kids[i].name || kids[i].type));
    return info;
  }
  var root = await build(params.tree, params.parentId || null, params.tree.name || params.tree.type);
  return { id: root.id, name: root.name, built: made };
};
