// ─── EXEC: RAW PLUGIN API (local fork) ───
// Runs caller code against the real `figma` global inside the plugin, the
// same model as Figma's official `use_figma` tool. Everything the Plugin API
// can do is reachable here, instead of only the allowlisted proxy ops.
//
// The code body may use top-level await and `return`. Helpers in scope:
//   console.log(...)          -> collected into `logs`
//   screenshot(node, opts)    -> PNG returned to the client as an image
// The return value is made JSON-safe: nodes become {id, name, type}.

var EXEC_MAX_DEPTH = 8;
var EXEC_MAX_ITEMS = 2000;

function execSerialize(value, depth, seen) {
  if (value === null || value === undefined) return value === undefined ? null : value;
  var t = typeof value;
  if (t === "symbol") return "mixed";
  if (t === "string" || t === "number" || t === "boolean") return value;
  if (t === "function") return "[function]";
  if (t === "bigint") return String(value);
  if (depth > EXEC_MAX_DEPTH) return "[depth limit]";
  if (value instanceof Uint8Array) return "[Uint8Array " + value.length + " bytes]";
  // Figma nodes are host objects: report identity, not every getter.
  if (value && typeof value.id === "string" && typeof value.type === "string" && "parent" in value) {
    return { id: value.id, name: value.name, type: value.type };
  }
  if (seen.indexOf(value) !== -1) return "[circular]";
  seen.push(value);
  var out;
  if (Array.isArray(value)) {
    out = [];
    for (var i = 0; i < value.length && i < EXEC_MAX_ITEMS; i++) out.push(execSerialize(value[i], depth + 1, seen));
    if (value.length > EXEC_MAX_ITEMS) out.push("[" + (value.length - EXEC_MAX_ITEMS) + " more]");
  } else {
    out = {};
    var keys = Object.keys(value);
    for (var k = 0; k < keys.length && k < EXEC_MAX_ITEMS; k++) out[keys[k]] = execSerialize(value[keys[k]], depth + 1, seen);
  }
  seen.pop();
  return out;
}

handlers.exec = async function (params) {
  var code = params && params.code;
  if (!code || typeof code !== "string") throw new Error("'code' is required");

  var logs = [];
  var shots = [];
  var fmt = function (args) {
    return Array.prototype.map.call(args, function (a) {
      if (typeof a === "string") return a;
      try { return JSON.stringify(execSerialize(a, 0, [])); } catch (e) { return String(a); }
    }).join(" ");
  };
  var execConsole = {
    log: function () { logs.push(fmt(arguments)); },
    info: function () { logs.push("[info] " + fmt(arguments)); },
    warn: function () { logs.push("[warn] " + fmt(arguments)); },
    error: function () { logs.push("[error] " + fmt(arguments)); },
  };
  var screenshot = async function (node, opts) {
    if (!node || typeof node.exportAsync !== "function") throw new Error("screenshot(node): node cannot be exported");
    var scale = opts && opts.scale ? opts.scale : 1;
    var bytes = await node.exportAsync({ format: "PNG", constraint: { type: "SCALE", value: scale } });
    shots.push({ nodeId: node.id, name: node.name, width: Math.round(node.width * scale), height: Math.round(node.height * scale), base64: figma.base64Encode(bytes) });
    return { nodeId: node.id, captured: true };
  };

  var AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  var fn;
  try {
    fn = new AsyncFunction("figma", "console", "screenshot", "page", code);
  } catch (e) {
    throw new Error("Syntax error in exec code: " + (e && e.message ? e.message : String(e)));
  }
  var result = await fn(figma, execConsole, screenshot, targetPage());
  return { result: execSerialize(result, 0, []), logs: logs, screenshots: shots };
};
