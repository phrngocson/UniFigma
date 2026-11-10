// ─── METADATA + DESIGN-SYSTEM SEARCH ───
// get_metadata: compact XML outline of a subtree (ids, names, boxes) that costs far
//   fewer tokens than get_design. Mirrors the official MCP's get_metadata.
// search_design_system / get_libraries: find components, styles and variables by
//   name, including variable collections of enabled team libraries.
// Limit worth knowing: the Plugin API cannot list components or styles of an
// enabled library — only its variable collections. Library components appear only
// after they have been imported into this file.

function xmlEscape(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

async function metadataRoot(params) {
  var node = await resolveNode(params);
  if (node) return node;
  var sel = targetPage().selection;
  if (!params.id && !params.name && sel && sel.length) return sel[0];
  return targetPage();
}

handlers.get_metadata = async function (params) {
  params = params || {};
  var parsedDepth = parseInt(params.depth, 10);
  var maxDepth = params.depth === "full" ? 50 : (isNaN(parsedDepth) ? 3 : Math.max(0, parsedDepth));
  var includeHidden = !!params.includeHidden;
  var NODE_CAP = 3000;
  var count = 0, truncated = 0;
  var root = await metadataRoot(params);
  var lines = [];

  function box(n) {
    var a = "";
    if ("x" in n) a += ' x="' + Math.round(n.x) + '" y="' + Math.round(n.y) + '"';
    if ("width" in n) a += ' width="' + Math.round(n.width) + '" height="' + Math.round(n.height) + '"';
    return a;
  }

  function walk(n, depth) {
    if (!includeHidden && n.visible === false) return;
    if (count >= NODE_CAP) { truncated++; return; }
    count++;
    var tag = n.type.toLowerCase();
    var attrs = ' id="' + n.id + '" name="' + xmlEscape(n.name) + '"' + box(n);
    if (n.visible === false) attrs += ' hidden="true"';
    if (n.type === "TEXT") {
      var chars = n.characters || "";
      attrs += ' text="' + xmlEscape(chars.length > 40 ? chars.slice(0, 40) + "..." : chars) + '"';
    }
    var kids = "children" in n ? n.children : [];
    var pad = new Array(depth + 1).join("  ");
    if (!kids.length) { lines.push(pad + "<" + tag + attrs + " />"); return; }
    if (depth >= maxDepth) { lines.push(pad + "<" + tag + attrs + ' childCount="' + kids.length + '" />'); return; }
    lines.push(pad + "<" + tag + attrs + ">");
    for (var i = 0; i < kids.length; i++) walk(kids[i], depth + 1);
    lines.push(pad + "</" + tag + ">");
  }

  walk(root, 0);
  if (truncated) lines.push("<!-- truncated: " + truncated + " more node(s) beyond the " + NODE_CAP + " node cap; narrow with id or depth -->");
  return { rootId: root.id, nodes: count, xml: lines.join("\n") };
};

function matchesQuery(text, tokens) {
  var t = String(text || "").toLowerCase();
  for (var i = 0; i < tokens.length; i++) if (t.indexOf(tokens[i]) === -1) return false;
  return true;
}

async function libraryCollections() {
  if (!figma.teamLibrary || typeof figma.teamLibrary.getAvailableLibraryVariableCollectionsAsync !== "function") {
    return { collections: [], note: "teamLibrary API unavailable in this editor" };
  }
  try {
    var cols = await figma.teamLibrary.getAvailableLibraryVariableCollectionsAsync();
    return { collections: cols.map(function (c) { return { name: c.name, libraryName: c.libraryName, key: c.key }; }) };
  } catch (e) {
    return { collections: [], note: "teamLibrary call failed: " + (e && e.message ? e.message : e) };
  }
}

handlers.get_libraries = async function () {
  var r = await libraryCollections();
  var libs = {};
  r.collections.forEach(function (c) { (libs[c.libraryName] = libs[c.libraryName] || []).push({ name: c.name, key: c.key }); });
  return { libraries: Object.keys(libs).map(function (k) { return { libraryName: k, variableCollections: libs[k] }; }),
    note: r.note || "Libraries are listed by their variable collections; the Plugin API cannot list a library's components or styles." };
};

handlers.search_design_system = async function (params) {
  params = params || {};
  var query = String(params.query || "").trim().toLowerCase();
  if (!query) throw new Error("'query' is required");
  var tokens = query.split(/\s+/);
  var limit = parseInt(params.limit, 10) || 30;
  var kinds = Array.isArray(params.types) && params.types.length ? params.types : ["components", "styles", "variables", "libraries"];
  var out = { query: params.query, components: [], styles: [], variables: [], libraryVariables: [], notes: [] };

  if (kinds.indexOf("components") >= 0) {
    if (params.scope === "page") {
      var onPage = targetPage().findAllWithCriteria({ types: ["COMPONENT", "COMPONENT_SET"] });
      pushComponents(onPage);
    } else {
      await figma.loadAllPagesAsync();
      pushComponents(figma.root.findAllWithCriteria({ types: ["COMPONENT", "COMPONENT_SET"] }));
    }
  }
  function pushComponents(list) {
    for (var i = 0; i < list.length && out.components.length < limit; i++) {
      var c = list[i];
      if (c.parent && c.parent.type === "COMPONENT_SET") continue;     // report the set, not each variant
      if (matchesQuery(c.name + " " + (c.description || ""), tokens)) {
        out.components.push({ id: c.id, key: c.key, name: c.name, type: c.type, description: c.description || "" });
      }
    }
  }

  if (kinds.indexOf("styles") >= 0) {
    var groups = [
      ["PAINT", await figma.getLocalPaintStylesAsync()], ["TEXT", await figma.getLocalTextStylesAsync()],
      ["EFFECT", await figma.getLocalEffectStylesAsync()], ["GRID", await figma.getLocalGridStylesAsync()],
    ];
    groups.forEach(function (g) {
      g[1].forEach(function (s) {
        if (out.styles.length < limit && matchesQuery(s.name + " " + (s.description || ""), tokens)) {
          out.styles.push({ id: s.id, key: s.key, name: s.name, styleType: g[0], description: s.description || "" });
        }
      });
    });
  }

  if (kinds.indexOf("variables") >= 0) {
    var cols = await figma.variables.getLocalVariableCollectionsAsync();
    var colName = {};
    cols.forEach(function (c) { colName[c.id] = c.name; });
    var vars = await figma.variables.getLocalVariablesAsync();
    vars.forEach(function (v) {
      if (out.variables.length < limit && matchesQuery(v.name + " " + (colName[v.variableCollectionId] || ""), tokens)) {
        out.variables.push({ id: v.id, key: v.key, name: v.name, resolvedType: v.resolvedType, collection: colName[v.variableCollectionId] || null });
      }
    });
  }

  if (kinds.indexOf("libraries") >= 0) {
    var lib = await libraryCollections();
    if (lib.note) out.notes.push(lib.note);
    for (var i = 0; i < lib.collections.length && out.libraryVariables.length < limit; i++) {
      var col = lib.collections[i];
      var collectionHit = matchesQuery(col.name + " " + col.libraryName, tokens);
      try {
        var vs = await figma.teamLibrary.getVariablesInLibraryCollectionAsync(col.key);
        for (var j = 0; j < vs.length && out.libraryVariables.length < limit; j++) {
          if (collectionHit || matchesQuery(vs[j].name, tokens)) {
            out.libraryVariables.push({ key: vs[j].key, name: vs[j].name, resolvedType: vs[j].resolvedType, collection: col.name, library: col.libraryName });
          }
        }
      } catch (e) { out.notes.push("could not read collection " + col.name); }
    }
    out.notes.push("Library components/styles cannot be listed by the Plugin API; import them into the file first, then search with types: [\"components\"].");
  }
  return out;
};
