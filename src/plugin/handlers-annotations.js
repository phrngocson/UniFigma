// ─── ANNOTATIONS, DEV STATUS, MEASUREMENTS, HANDOFF ───
// For design → code handoff. API facts (checked against developers.figma.com):
//  - node.annotations is assignable; categories live on figma.annotations.
//  - devStatus: { type: "READY_FOR_DEV" | "COMPLETED", description? } | null, settable
//    only on a node directly under a page or section.
//  - measurements are PageNode methods; add/edit/delete work only in Dev Mode.

var ANNOTATION_PROPERTY_TYPES = ["width", "height", "maxWidth", "minWidth", "maxHeight", "minHeight", "fills", "strokes",
  "effects", "strokeWeight", "cornerRadius", "textStyleId", "textAlignHorizontal", "fontFamily", "fontStyle", "fontSize",
  "fontWeight", "lineHeight", "letterSpacing", "itemSpacing", "padding", "layoutMode", "alignItems", "opacity",
  "mainComponent", "gridRowGap", "gridColumnGap", "gridRowCount", "gridColumnCount", "gridRowAnchorIndex",
  "gridColumnAnchorIndex", "gridRowSpan", "gridColumnSpan"];

async function requireNode(params) {
  var node = await resolveNode(params);
  if (!node) throw new Error("Node not found. Pass id (or name).");
  return node;
}

function pageOfNode(node) {
  var p = node;
  while (p && p.type !== "PAGE") p = p.parent;
  return p;
}

function summarizeAnnotations(list) {
  return (list || []).map(function (a) {
    return {
      label: a.labelMarkdown || a.label || "",
      categoryId: a.categoryId || null,
      properties: (a.properties || []).map(function (p) { return p.type; }),
    };
  });
}

async function annotationCategories() {
  if (!figma.annotations || typeof figma.annotations.getAnnotationCategoriesAsync !== "function") return [];
  try {
    var cats = await figma.annotations.getAnnotationCategoriesAsync();
    return cats.map(function (c) { return { id: c.id, label: c.label, color: c.color }; });
  } catch (e) { return []; }
}

handlers.get_annotations = async function (params) {
  params = params || {};
  var root = await metadataRoot(params);
  var found = [];
  function consider(n) {
    if (found.length >= 500) return;
    if ("annotations" in n && n.annotations && n.annotations.length) {
      found.push({ id: n.id, name: n.name, type: n.type, annotations: summarizeAnnotations(n.annotations) });
    }
  }
  consider(root);
  if (typeof root.findAll === "function") root.findAll(function (n) { consider(n); return false; });
  return { rootId: root.id, count: found.length, nodes: found, categories: await annotationCategories() };
};

handlers.set_annotations = async function (params) {
  params = params || {};
  var node = await requireNode(params);
  if (!("annotations" in node)) throw new Error("Node type " + node.type + " does not support annotations");
  var mode = params.mode || "replace";
  if (mode === "clear") { node.annotations = []; return { id: node.id, annotations: [] }; }
  var incoming = (params.annotations || []).map(function (a) {
    if (!a.label && !a.labelMarkdown) throw new Error("Each annotation needs 'label' or 'labelMarkdown'");
    var out = {};
    if (a.labelMarkdown) out.labelMarkdown = a.labelMarkdown; else out.label = a.label;
    if (a.categoryId) out.categoryId = a.categoryId;
    if (a.properties && a.properties.length) {
      out.properties = a.properties.map(function (p) {
        var type = typeof p === "string" ? p : p.type;
        if (ANNOTATION_PROPERTY_TYPES.indexOf(type) < 0) throw new Error("Unsupported annotation property '" + type + "'. Allowed: " + ANNOTATION_PROPERTY_TYPES.join(", "));
        return { type: type };
      });
    }
    return out;
  });
  node.annotations = mode === "append" ? (node.annotations || []).concat(incoming) : incoming;
  return { id: node.id, annotations: summarizeAnnotations(node.annotations) };
};

handlers.get_dev_status = async function (params) {
  params = params || {};
  var root = await metadataRoot(params);
  function st(n) { return "devStatus" in n ? (n.devStatus || null) : undefined; }
  var out = { id: root.id, name: root.name, devStatus: st(root) === undefined ? null : st(root), children: [] };
  var kids = "children" in root ? root.children : [];
  for (var i = 0; i < kids.length && out.children.length < 200; i++) {
    var s = st(kids[i]);
    if (s !== undefined) out.children.push({ id: kids[i].id, name: kids[i].name, type: kids[i].type, devStatus: s });
  }
  return out;
};

handlers.set_dev_status = async function (params) {
  params = params || {};
  var node = await requireNode(params);
  if (!("devStatus" in node)) throw new Error("Node type " + node.type + " does not support devStatus");
  var status = params.status;
  if (status === null || status === "NONE" || status === "none") node.devStatus = null;
  else if (status === "READY_FOR_DEV" || status === "COMPLETED") {
    node.devStatus = params.description ? { type: status, description: String(params.description) } : { type: status };
  } else throw new Error("status must be READY_FOR_DEV, COMPLETED, or null");
  return { id: node.id, devStatus: node.devStatus || null };
};

function describeMeasurement(m) {
  return { id: m.id, start: { nodeId: m.start.node.id, side: m.start.side }, end: { nodeId: m.end.node.id, side: m.end.side },
    offset: m.offset, freeText: m.freeText || "" };
}

handlers.get_measurements = async function (params) {
  params = params || {};
  var page = targetPage();
  var node = await resolveNode(params);
  if (node) page = pageOfNode(node) || page;
  if (typeof page.getMeasurements !== "function") return { measurements: [], note: "Measurements API unavailable" };
  var list = node && node.type !== "PAGE" ? page.getMeasurementsForNode(node) : page.getMeasurements();
  return { page: page.name, count: list.length, measurements: list.map(describeMeasurement) };
};

function requireDevMode() {
  if (figma.editorType !== "dev") throw new Error("Adding or removing measurements works only in Dev Mode. Open this file in Dev Mode and run the plugin there.");
}

handlers.add_measurement = async function (params) {
  params = params || {};
  requireDevMode();
  var a = await findNodeByIdAsync(params.startId), b = await findNodeByIdAsync(params.endId);
  if (!a || !b) throw new Error("startId and endId must both resolve to nodes");
  var page = pageOfNode(a);
  var opts = {};
  if (params.offset) opts.offset = params.offset;
  if (params.freeText) opts.freeText = params.freeText;
  var m = page.addMeasurement({ node: a, side: params.startSide || "RIGHT" }, { node: b, side: params.endSide || "LEFT" }, opts);
  return describeMeasurement(m);
};

handlers.delete_measurement = async function (params) {
  params = params || {};
  requireDevMode();
  var page = targetPage();
  page.deleteMeasurement(params.measurementId);
  return { deleted: params.measurementId };
};

// One call that gathers everything an engineer or a code-gen step needs for a frame.
handlers.get_handoff = async function (params) {
  params = params || {};
  var node = await requireNode(params);
  var bundle = { node: nodeToInfo(node), devStatus: ("devStatus" in node) ? (node.devStatus || null) : null };
  bundle.annotations = (await handlers.get_annotations({ id: node.id })).nodes;
  try { bundle.measurements = (await handlers.get_measurements({ id: node.id })).measurements; } catch (e) { bundle.measurements = []; }
  try { bundle.designContext = await handlers.get_design_context({ id: node.id }); } catch (e) { bundle.designContextError = e.message; }
  try { bundle.css = await handlers.get_css({ id: node.id }); } catch (e) { bundle.cssError = e.message; }
  return bundle;
};
