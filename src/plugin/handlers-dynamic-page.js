// ─── DYNAMIC-PAGE MAIN COMPONENT CACHE (local fork) ───
// Under documentAccess: dynamic-page, reading `instance.mainComponent`
// synchronously throws. The read walkers (extract-design-tree, component map,
// design context, node detail, scan design) are synchronous and wrapped the
// getter in try/catch, so component names were silently dropped.
//
// Fix: before those handlers run, resolve every INSTANCE in scope with
// getMainComponentAsync and cache the result; walkers call mainOf(node).

var __mainComponentCache = new Map();

function mainOf(node) {
  if (!node) return null;
  if (__mainComponentCache.has(node.id)) return __mainComponentCache.get(node.id);
  try { return node.mainComponent; } catch (e) { return null; }
}

var MAIN_COMPONENT_PRIME_LIMIT = 5000;

async function primeMainComponents(roots) {
  __mainComponentCache = new Map();
  var instances = [];
  for (var i = 0; i < roots.length; i++) {
    var r = roots[i];
    if (!r) continue;
    if (r.type === "INSTANCE") instances.push(r);
    if (typeof r.findAllWithCriteria === "function") {
      var found = r.findAllWithCriteria({ types: ["INSTANCE"] });
      for (var j = 0; j < found.length && instances.length < MAIN_COMPONENT_PRIME_LIMIT; j++) instances.push(found[j]);
    }
    if (instances.length >= MAIN_COMPONENT_PRIME_LIMIT) break;
  }
  await Promise.all(instances.map(async function (inst) {
    try {
      var mc = typeof inst.getMainComponentAsync === "function" ? await inst.getMainComponentAsync() : inst.mainComponent;
      __mainComponentCache.set(inst.id, mc || null);
    } catch (e) {
      __mainComponentCache.set(inst.id, null);
    }
  }));
  return instances.length;
}

// Scope of a read: the node named by id/name, else the selection, else the page.
async function readScopeRoots(params) {
  var id = params.id || params.nodeId;
  var name = params.name || params.nodeName;
  if (id) {
    var n = await findNodeByIdAsync(id);
    if (n) return [n];
  }
  if (name) {
    var byName = findNodeByName(name);
    if (byName) return [byName];
  }
  if (targetPage().selection.length) return targetPage().selection.slice();
  return [targetPage()];
}

["get_selection", "get_design", "get_node_detail", "get_component_map",
 "get_unmapped_components", "get_design_context", "scan_design"].forEach(function (op) {
  var original = handlers[op];
  if (typeof original !== "function") return;
  handlers[op] = async function (params) {
    params = params || {};
    try { await primeMainComponents(await readScopeRoots(params)); } catch (e) { /* fall back to sync getter */ }
    return original(params);
  };
});
