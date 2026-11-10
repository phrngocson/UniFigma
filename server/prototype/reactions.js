// Validated builders for Figma prototype reactions. The Plugin API accepts almost anything and then fails
// with messages that do not say what is wrong, so every rule measured on a real file (docs/api-probe.md)
// is checked here first and explained in plain words.

export const TRIGGERS = {
  click: "ON_CLICK", press: "ON_PRESS", hover: "ON_HOVER", drag: "ON_DRAG",
  after: "AFTER_TIMEOUT", timeout: "AFTER_TIMEOUT", key: "ON_KEY_DOWN",
  mouse_enter: "MOUSE_ENTER", mouse_leave: "MOUSE_LEAVE", mouse_down: "MOUSE_DOWN", mouse_up: "MOUSE_UP",
};
const TRIGGER_TYPES = new Set([...Object.values(TRIGGERS), "ON_MEDIA_HIT", "ON_MEDIA_END"]);
const NODE_ACTIONS = { navigate: "NAVIGATE", overlay: "OVERLAY", swap: "SWAP", scroll_to: "SCROLL_TO", change_to: "CHANGE_TO" };
export const TRANSITIONS = ["DISSOLVE", "SMART_ANIMATE", "SCROLL_ANIMATE", "MOVE_IN", "MOVE_OUT", "PUSH", "SLIDE_IN", "SLIDE_OUT"];
const DIRECTIONAL = new Set(["MOVE_IN", "MOVE_OUT", "PUSH", "SLIDE_IN", "SLIDE_OUT"]);
const EASING_NAMES = ["LINEAR", "EASE_IN", "EASE_OUT", "EASE_IN_AND_OUT", "EASE_IN_BACK", "EASE_OUT_BACK", "EASE_IN_AND_OUT_BACK", "BOUNCY", "GENTLE", "QUICK", "SLOW"];
const EASING_ALIAS = { EASE_IN_OUT: "EASE_IN_AND_OUT", EASE_IN_OUT_BACK: "EASE_IN_AND_OUT_BACK", EASE: "EASE_IN_AND_OUT" };
const VARIABLE_ACTIONS = new Set(["SET_VARIABLE", "SET_VARIABLE_MODE", "CONDITIONAL"]);

export function buildTrigger(t = "click") {
  const spec = typeof t === "string" ? { type: t } : { ...t };
  const raw = String(spec.type || spec.on || "click");
  const type = TRIGGERS[raw.toLowerCase()] || raw.toUpperCase();
  if (!TRIGGER_TYPES.has(type)) throw new Error(`unknown trigger "${raw}". Use: ${Object.keys(TRIGGERS).join(", ")}`);
  const out = { type };
  if (type === "AFTER_TIMEOUT") {
    const ms = spec.timeout ?? spec.ms ?? spec.delay;
    if (typeof ms !== "number" || ms < 0) throw new Error("an 'after' trigger needs timeout in milliseconds, e.g. { type: 'after', timeout: 1500 }");
    out.timeout = ms;
  } else if (["MOUSE_ENTER", "MOUSE_LEAVE", "MOUSE_DOWN", "MOUSE_UP"].includes(type)) {
    out.delay = spec.delay ?? 0;
  } else if (type === "ON_KEY_DOWN") {
    if (!Array.isArray(spec.keyCodes) || !spec.keyCodes.length) throw new Error("a 'key' trigger needs keyCodes: [..] (e.g. [13] for Enter)");
    out.device = spec.device || "KEYBOARD"; out.keyCodes = spec.keyCodes;
  }
  return out;
}

export function buildEasing(e) {
  if (e === undefined || e === null) return { type: "EASE_IN_AND_OUT" };
  if (typeof e === "string") {
    const n = EASING_ALIAS[e.toUpperCase()] || e.toUpperCase();
    if (!EASING_NAMES.includes(n)) throw new Error(`unknown easing "${e}". Names: ${EASING_NAMES.join(", ")}; or { bezier: [x1,y1,x2,y2] } or { spring: { mass, stiffness, damping } }`);
    return { type: n };
  }
  if (e.bezier) {
    const b = e.bezier; if (!Array.isArray(b) || b.length !== 4 || b.some(v => typeof v !== "number")) throw new Error("easing.bezier must be [x1, y1, x2, y2]");
    return { type: "CUSTOM_CUBIC_BEZIER", easingFunctionCubicBezier: { x1: b[0], y1: b[1], x2: b[2], y2: b[3] } };
  }
  if (e.spring) {
    const { mass = 1, stiffness = 100, damping = 15 } = e.spring;   // Figma ignores initialVelocity, so it is not offered
    if (![mass, stiffness, damping].every(v => typeof v === "number" && v > 0)) throw new Error("easing.spring needs positive mass, stiffness and damping");
    return { type: "CUSTOM_SPRING", easingFunctionSpring: { mass, stiffness, damping } };
  }
  throw new Error("easing must be a name, { bezier }, or { spring }");
}

// duration is in SECONDS (measured: 0.3 reads back as 0.3).
export function buildTransition(t) {
  if (t === null || t === false) return null;
  if (t === undefined) return { type: "SMART_ANIMATE", easing: { type: "EASE_IN_AND_OUT" }, duration: 0.3 };
  const spec = typeof t === "string" ? { type: t } : t;
  const type = String(spec.type || "SMART_ANIMATE").toUpperCase();
  if (!TRANSITIONS.includes(type)) throw new Error(`unknown transition "${spec.type}". Use: ${TRANSITIONS.join(", ")}`);
  const duration = spec.duration ?? 0.3;
  if (typeof duration !== "number" || !(duration > 0) || duration > 10) throw new Error("transition.duration is in seconds, between 0 and 10 (0.3 = 300 ms)");
  const out = { type, easing: buildEasing(spec.easing), duration };
  if (DIRECTIONAL.has(type)) {
    const dir = String(spec.direction || "LEFT").toUpperCase();
    if (!["LEFT", "RIGHT", "TOP", "BOTTOM"].includes(dir)) throw new Error("transition.direction must be LEFT, RIGHT, TOP or BOTTOM");
    out.direction = dir; out.matchLayers = !!spec.matchLayers;
  }
  return out;
}

// One action spec -> Plugin API action. `spec.do` is navigate|overlay|swap|scroll_to|change_to|back|close|url|set_variable|...
export function buildAction(spec) {
  const kind = String(spec.do || "navigate");   // not spec.action: that is the tool's own action name
  const lower = kind.toLowerCase();
  if (lower === "back") return { type: "BACK" };
  if (lower === "close") return { type: "CLOSE" };
  if (lower === "url") {
    if (!/^https?:\/\//i.test(spec.url || "")) throw new Error("a 'url' action needs url starting with http:// or https://");
    return { type: "URL", url: spec.url, openInNewTab: spec.openInNewTab !== false };
  }
  if (VARIABLE_ACTIONS.has(kind.toUpperCase())) {
    const e = new Error("variable actions (SET_VARIABLE, SET_VARIABLE_MODE, CONDITIONAL) are blocked by the Figma plan this account is on; the Plugin API refuses them whatever the data (measured 2026-11-10). On a plan that allows them, send them with figma_exec.");
    e.code = "PLAN";
    throw e;
  }
  const navigation = NODE_ACTIONS[lower] || (Object.values(NODE_ACTIONS).includes(kind.toUpperCase()) ? kind.toUpperCase() : null);
  if (!navigation) throw new Error(`unknown action "${kind}". Use: ${[...Object.keys(NODE_ACTIONS), "back", "close", "url"].join(", ")}`);
  const dest = spec.to ?? spec.destinationId;
  if (!dest) throw new Error(`a '${lower}' action needs 'to' (destination node id)`);
  const out = { type: "NODE", destinationId: dest, navigation, transition: buildTransition(spec.transition), preserveScrollPosition: !!spec.preserveScrollPosition };
  if (navigation === "OVERLAY" || navigation === "SWAP") {
    if (spec.overlayRelativePosition) out.overlayRelativePosition = spec.overlayRelativePosition;   // only honoured when the destination has MANUAL overlay position
  }
  if (navigation === "SCROLL_TO" && spec.transition === undefined) out.transition = buildTransition({ type: "SCROLL_ANIMATE" });
  if (out.transition && out.transition.type === "SCROLL_ANIMATE" && navigation !== "SCROLL_TO") throw new Error("SCROLL_ANIMATE only works together with a scroll_to action whose target sits inside a scrolling frame");
  return out;
}

// reaction spec: { trigger, do, to, transition, ...}  or { trigger, actions: [action specs] }
export function buildReaction(spec) {
  const trigger = buildTrigger(spec.trigger ?? spec.on ?? "click");
  const list = spec.actions || [spec];
  const actions = list.map(buildAction);
  if (trigger.type === "AFTER_TIMEOUT" && !actions.length) throw new Error("reaction has no action");
  return { trigger, actions };
}
