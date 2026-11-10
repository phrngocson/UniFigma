// ─── VECTOR HELPERS ───
// Paint builders and network sanitising for the vector tools (handlers-vector.js).
// Geometry is computed on the Node side (server/vector/); the plugin only applies it.

function vecNum(v, fallback) {
  return typeof v === "number" && isFinite(v) ? v : fallback;
}

// Accepts the vectorNetwork shape built by server/vector/path.js (toNetwork) and returns a clean copy.
function sanitizeNetwork(net) {
  if (!net || !Array.isArray(net.vertices) || !Array.isArray(net.segments)) {
    throw new Error("network needs { vertices: [...], segments: [...] }");
  }
  var vertices = net.vertices.map(function (v, i) {
    if (!v || typeof v.x !== "number" || typeof v.y !== "number") throw new Error("vertices[" + i + "] needs numeric x and y");
    var o = { x: v.x, y: v.y };
    if (v.strokeCap) o.strokeCap = v.strokeCap;
    if (v.strokeJoin) o.strokeJoin = v.strokeJoin;
    if (typeof v.cornerRadius === "number") o.cornerRadius = v.cornerRadius;
    if (v.handleMirroring) o.handleMirroring = v.handleMirroring;
    return o;
  });
  var segments = net.segments.map(function (s, i) {
    if (!s || s.start < 0 || s.end < 0 || s.start >= vertices.length || s.end >= vertices.length) {
      throw new Error("segments[" + i + "] points at a vertex that does not exist (have " + vertices.length + ")");
    }
    var o = { start: s.start, end: s.end };
    if (s.tangentStart) o.tangentStart = { x: vecNum(s.tangentStart.x, 0), y: vecNum(s.tangentStart.y, 0) };
    if (s.tangentEnd) o.tangentEnd = { x: vecNum(s.tangentEnd.x, 0), y: vecNum(s.tangentEnd.y, 0) };
    return o;
  });
  var out = { vertices: vertices, segments: segments };
  if (Array.isArray(net.regions)) {
    out.regions = net.regions.map(function (r) {
      return { windingRule: r.windingRule || "NONZERO", loops: r.loops.map(function (l) { return l.slice(); }) };
    });
  }
  return out;
}

// Gradient transform from handles. Coordinates are normalised to the node box (0..1).
//   linear:  { start: {x,y}, end: {x,y} }
//   others:  { center: {x,y}, radius, angle? }   (angle in degrees rotates the gradient)
function gradientTransformFromHandles(kind, h) {
  if (kind === "GRADIENT_LINEAR") {
    var sx = h.start.x, sy = h.start.y, dx = h.end.x - sx, dy = h.end.y - sy;
    var L = Math.sqrt(dx * dx + dy * dy) || 1, ux = dx / L, uy = dy / L, vx = -uy, vy = ux;
    return [[ux / L, uy / L, -(sx * ux + sy * uy) / L], [vx / L, vy / L, 0.5 - (sx * vx + sy * vy) / L]];
  }
  var c = h.center || { x: 0.5, y: 0.5 }, r = (h.radius || 0.5) * 2;
  var a = (h.angle || 0) * Math.PI / 180, cs = Math.cos(a), sn = Math.sin(a);
  return [[cs / r, sn / r, 0.5 - (c.x * cs + c.y * sn) / r], [-sn / r, cs / r, 0.5 - (-c.x * sn + c.y * cs) / r]];
}

var VECTOR_GRADIENT_KINDS = {
  LINEAR: "GRADIENT_LINEAR", GRADIENT_LINEAR: "GRADIENT_LINEAR", LINEAR_GRADIENT: "GRADIENT_LINEAR",
  RADIAL: "GRADIENT_RADIAL", GRADIENT_RADIAL: "GRADIENT_RADIAL", RADIAL_GRADIENT: "GRADIENT_RADIAL",
  ANGULAR: "GRADIENT_ANGULAR", GRADIENT_ANGULAR: "GRADIENT_ANGULAR", CONIC: "GRADIENT_ANGULAR",
  DIAMOND: "GRADIENT_DIAMOND", GRADIENT_DIAMOND: "GRADIENT_DIAMOND",
};

function buildVectorPaint(spec) {
  if (spec === null || spec === undefined || spec === "NONE") return null;
  if (typeof spec === "string") { var s = solidFill(spec); return s.length ? s[0] : null; }
  if (typeof spec !== "object") throw new Error("paint must be a colour string or an object");
  var t = String(spec.type || "SOLID").toUpperCase();
  var paint;
  if (t === "SOLID") {
    var sf = solidFill(spec.color, spec.opacity);
    if (!sf.length) throw new Error("SOLID paint needs a valid colour: got " + JSON.stringify(spec.color));
    paint = sf[0];
  } else if (VECTOR_GRADIENT_KINDS[t]) {
    var kind = VECTOR_GRADIENT_KINDS[t];
    var stops = spec.stops || [];
    if (stops.length < 2) throw new Error("gradients need at least 2 stops");
    var gradientStops = stops.map(function (st) {
      var rgb = hexToRgb(st.color), ex = extractColorAlpha(st.color);
      var al = st.opacity !== undefined ? st.opacity : (ex !== null ? ex : 1);
      return { position: Math.min(1, Math.max(0, st.position !== undefined ? st.position : (st.pos !== undefined ? st.pos : 0))), color: { r: rgb.r, g: rgb.g, b: rgb.b, a: al } };
    });
    var transform;
    if (spec.transform) transform = spec.transform;
    else if (kind === "GRADIENT_LINEAR" && spec.start && spec.end) transform = gradientTransformFromHandles(kind, spec);
    else if (kind !== "GRADIENT_LINEAR" && (spec.center || spec.radius !== undefined)) transform = gradientTransformFromHandles(kind, spec);
    else {
      var ang = (spec.angle !== undefined ? spec.angle : 90) * Math.PI / 180, cs = Math.cos(ang), sn = Math.sin(ang);
      transform = [[cs, sn, (1 - cs - sn) / 2], [-sn, cs, (1 + sn - cs) / 2]];
    }
    paint = { type: kind, gradientStops: gradientStops, gradientTransform: transform };
    if (spec.opacity !== undefined) paint.opacity = spec.opacity;
  } else if (t === "PATTERN") {
    if (!spec.sourceNodeId) throw new Error("PATTERN paint needs sourceNodeId (the node to tile)");
    paint = {
      type: "PATTERN", sourceNodeId: spec.sourceNodeId, tileType: spec.tileType || "RECTANGULAR",
      scalingFactor: spec.scalingFactor !== undefined ? spec.scalingFactor : 1,
      spacing: spec.spacing || { x: 0, y: 0 },
      horizontalAlignment: spec.horizontalAlignment || "START",
    };
    if (spec.verticalAlignment) paint.verticalAlignment = spec.verticalAlignment;
    if (spec.opacity !== undefined) paint.opacity = spec.opacity;
  } else {
    throw new Error("unknown paint type \"" + spec.type + "\" (SOLID, LINEAR, RADIAL, ANGULAR, DIAMOND, PATTERN)");
  }
  if (spec.blendMode) paint.blendMode = spec.blendMode;
  if (spec.visible === false) paint.visible = false;
  return paint;
}

function buildVectorPaints(specs) {
  if (specs === undefined) return undefined;
  if (specs === null || specs === "NONE" || (Array.isArray(specs) && specs.length === 0)) return [];
  var list = Array.isArray(specs) ? specs : [specs];
  var out = [];
  for (var i = 0; i < list.length; i++) { var p = buildVectorPaint(list[i]); if (p) out.push(p); }
  return out;
}
