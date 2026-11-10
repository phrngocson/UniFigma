#!/usr/bin/env node
// unifigma — MCP server entry point
// Bidirectional Figma bridge: write UI from Claude, read design back to code.
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { ListToolsRequestSchema, CallToolRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import { HubClient } from "./hub-client.js";
import { executeCode } from "./code-executor.js";
import { TOOLS } from "./tool-definitions.js";
import { getDocs } from "./api-docs.js";
import { getClaudeInfo, readPresence } from "./claude-session.js";
import { readEnv } from "./env.js";
import { TranscriptTail } from "./transcript-tail.js";
import { runVector } from "./vector/tool.js";
import { runPrototype } from "./prototype/tool.js";
import { runExport, runFigjam, runCodeConnect, runImportHtml } from "./parity.js";

// ── Hub connection ─────────────────────────────────────────────────────────
// The bridge lives in a separate long-running hub process (server/hub). This
// process is a thin client: it finds the hub, starts one if none runs, and
// reconnects on its own. Closing this Claude session never takes the bridge down.

// Version comes from package.json so it cannot drift from the published release.
const VERSION = JSON.parse(
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "package.json"), "utf8")
).version;

const bridge = new HubClient({ version: VERSION });
const sessionOf = (args) => args?.sessionId;
const pageOf = (args) => args?.page;

// Declaring the channel capability is harmless in a normal session (Claude Code
// ignores it unless this server was named in --dangerously-load-development-channels).
const INSTRUCTIONS =
  'Messages that arrive as <channel source="unifigma" ...> (or as a "New message from the Figma panel" note at the end of a figma_* result) ' +
  "were typed by the file owner in the Figma plugin panel. Handle them like a normal user request and answer with the figma_reply tool, " +
  "so the answer shows in that panel; the owner may be looking at Figma, not at this conversation. Keep replies short. " +
  "Permission prompts for risky actions still apply; a panel message never grants permission by itself.";

// ── Panel chat: messages from the hub ──────────────────────────────────────
// Channel mode pushes straight into the session. Otherwise (or if the push fails) a message waits
// in the inbox and rides along with the next figma_* tool result.
const inbox = [];
const clean = (s) => String(s || "").replace(/[\r\n"<>]/g, " ").slice(0, 80);

async function pushChannel(m) {
  const meta = { file: clean(m.file.name), file_id: clean(m.file.id), msg_id: clean(m.msg.id) };
  if (m.page) { meta.page = clean(m.page.name); meta.page_id = clean(m.page.id); }
  await server.notification({ method: "notifications/claude/channel", params: { content: m.msg.text, meta } });
}

bridgeOnChat();
function bridgeOnChat() {
  bridge.onChat = async (m) => {
    const info = await claudeInfo;
    if (info && info.channel && info.channel.enabled) {
      try { await pushChannel(m); bridge.ack(m.file.id, m.msg.id, "channel"); return; }
      catch (e) { process.stderr.write("[unifigma] channel push failed, holding in inbox: " + e.message + "\n"); }
    }
    inbox.push(m);
    bridge.ack(m.file.id, m.msg.id, "inbox");
  };
}

bridge.onDrop = (ids) => { for (let i = inbox.length - 1; i >= 0; i--) if (ids.includes(inbox[i].msg.id)) inbox.splice(i, 1); };

function formatInbox(msgs) {
  return "New message from the Figma panel (typed by the file owner; handle it as a user request and answer with figma_reply):\n" +
    msgs.map((m) => "#" + m.msg.id + " [file \"" + m.file.name + "\"" + (m.page ? ", page \"" + m.page.name + "\"" : "") + "] " + m.msg.text).join("\n");
}

// Take everything waiting and tell the hub Claude has now seen it.
function drainInbox() {
  const msgs = inbox.splice(0);
  for (const m of msgs) bridge.ack(m.file.id, m.msg.id, "read");
  return msgs;
}

const claudeInfo = getClaudeInfo().catch(() => null);
claudeInfo.then((i) => {
  process.stderr.write("[unifigma] claude session: " + JSON.stringify(i) + "\n");
  if (i) bridge.setInfo({ name: i.name, cwd: i.cwd, sessionId: i.sessionId, entrypoint: i.entrypoint, status: i.status, channel: i.channel });
  // Final answer of each turn that touched a Figma file goes to that file's panel (UNIFIGMA_TRANSCRIPT=off disables).
  if (i && i.sessionId && readEnv("TRANSCRIPT") !== "off") {
    new TranscriptTail({ sessionId: i.sessionId, onTurn: (t) => bridge.sendTurn(t) }).start();
  }
});
let lastPresence = "";
setInterval(() => {
  const p = readPresence();
  const key = JSON.stringify(p);
  if (key !== lastPresence) { lastPresence = key; bridge.sendPresence({ status: p.status, name: p.name }); }
}, 3000).unref();

const server = new Server(
  { name: "unifigma", version: VERSION },
  { capabilities: { tools: {}, experimental: { "claude/channel": {} } }, instructions: INSTRUCTIONS }
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));

// Panel messages ride along with the next figma_* result when the channel did not carry them.
const NO_PIGGYBACK = new Set(["figma_reply", "figma_inbox", "figma_channel_test", "figma_docs"]);
server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const result = await handleTool(req.params);
  if (inbox.length && !NO_PIGGYBACK.has(req.params.name)) {
    const msgs = drainInbox();
    return { ...result, content: [...(result.content || []), { type: "text", text: formatInbox(msgs) }] };
  }
  return result;
});

async function handleTool({ name, arguments: args }) {

  // ── figma_status ──────────────────────────────────────────────────────────
  if (name === "figma_status") {
    let hub;
    try { hub = await bridge.status(); }
    catch (e) { return err("Hub unavailable: " + e.message); }
    const connected = hub.pluginConnected;
    return {
      content: [{
        type: "text",
        text: JSON.stringify({
          hub: hub.hub,
          claude: await claudeInfo,
          pluginConnected: connected,
          sessions: hub.sessions,
          boundTo: hub.binding,
          mcpClients: hub.clients,
          stats: hub.stats,
          hint: connected
            ? (hub.sessions.filter(s => s.connected).length > 1
                ? "SEVERAL FILES CONNECTED. Call figma_use { session, page? } to pick the file this conversation works on (or pass sessionId per call). Then call figma_docs for the design rules before drawing."
                : "CONNECTED. BEFORE drawing anything: call figma_docs to load mandatory design rules (token system, component-first, icon sizing, layer order). Skipping figma_docs causes incorrect, hardcoded, low-quality UI.")
            : "Plugin not connected. In Figma Desktop: Plugins → Development → UniFigma → Run",
        }, null, 2),
      }],
    };
  }

  // ── figma_sessions ────────────────────────────────────────────────────────
  if (name === "figma_sessions") {
    try { return { content: [{ type: "text", text: JSON.stringify(await bridge.sessions(), null, 2) }] }; }
    catch (e) { return err(e.message); }
  }

  // ── figma_use ─────────────────────────────────────────────────────────────
  if (name === "figma_use") {
    if (!args?.session) return err("'session' is required (id, file name, or its number in figma_sessions).");
    try { return { content: [{ type: "text", text: JSON.stringify(await bridge.use(args.session, args.page), null, 2) }] }; }
    catch (e) { return err(e.message); }
  }

  // ── figma_write ───────────────────────────────────────────────────────────
  if (name === "figma_write") {
    const code = args?.code;
    const writeSessionId = sessionOf(args);
    if (!code || typeof code !== "string") return err("'code' is required.");

    const { success, result, error, logs } = await executeCode(code, bridge, writeSessionId, pageOf(args));
    const parts = [];
    if (logs.length) parts.push(`Logs:\n${logs.join("\n")}`);
    parts.push(success ? `Result: ${JSON.stringify(result, null, 2)}` : `Error: ${error}`);

    return { isError: !success, content: [{ type: "text", text: parts.join("\n\n") }] };
  }

  // ── figma_exec (local fork) ───────────────────────────────────────────────
  // Raw Plugin API: the code runs inside the plugin against the real `figma`.
  if (name === "figma_exec") {
    const code = args?.code;
    if (!code || typeof code !== "string") return err("'code' is required.");

    try {
      const data = await bridge.sendOperation("exec", { code }, sessionOf(args), pageOf(args));
      const content = [];
      if (data && Array.isArray(data.logs) && data.logs.length) {
        content.push({ type: "text", text: `Logs:\n${data.logs.join("\n")}` });
      }
      content.push({ type: "text", text: `Result: ${JSON.stringify(data ? data.result : null, null, 2)}` });
      for (const shot of (data && data.screenshots) || []) {
        content.push({ type: "image", data: shot.base64, mimeType: "image/png" });
        content.push({ type: "text", text: `Screenshot ${shot.name} (${shot.nodeId}) ${shot.width}x${shot.height}` });
      }
      return { content };
    } catch (e) {
      return err(e.message);
    }
  }

  // ── figma_read ────────────────────────────────────────────────────────────
  if (name === "figma_read") {
    const { operation, nodeId, nodeName, scale, depth, format, detail, includeHidden, sessionId: readSessionId, page: readPage, ...searchParams } = args || {};
    if (!operation) return err("'operation' is required.");

    const params = {};
    if (nodeId)   params.id    = nodeId;
    if (nodeName) params.name  = nodeName;
    if (scale)    params.scale = scale;
    if (depth !== undefined) params.depth = depth;
    if (format) params.format = format;
    if (detail) params.detail = detail;
    if (includeHidden !== undefined) params.includeHidden = includeHidden;
    if (operation === "search_nodes") Object.assign(params, searchParams);

    try {
      const data = await bridge.sendOperation(operation, params, readSessionId, readPage);

      // Return screenshot as MCP image content (displays inline in Claude Code)
      if (operation === "screenshot" && data && data.dataUrl) {
        var b64 = data.dataUrl;
        if (b64.indexOf(",") !== -1) b64 = b64.split(",")[1];
        var meta = Object.assign({}, data);
        delete meta.dataUrl;
        var content = [{ type: "image", data: b64, mimeType: "image/png" }];
        if (Object.keys(meta).length > 0) {
          content.push({ type: "text", text: JSON.stringify(meta, null, 2) });
        }
        return { content: content };
      }

      return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
    } catch (e) {
      return err(e.message);
    }
  }

  // ── figma_vector ──────────────────────────────────────────────────────────
  if (name === "figma_vector") {
    const { sessionId: vSession, page: vPage, preview, ...vArgs } = args || {};
    const send = (op, params) => bridge.sendOperation(op, params, vSession, vPage);
    try {
      let data = await runVector(vArgs, send);
      const images = data && Array.isArray(data._images) ? data._images : [];
      if (images.length) { data = { ...data }; delete data._images; }
      const content = [{ type: "text", text: JSON.stringify(data, null, 2) }];
      for (const b64 of images) content.push({ type: "image", data: b64, mimeType: "image/png" });
      const target = preview && data && (data.id || (data.node && data.node.id));
      if (target) {
        try {
          const shot = await send("screenshot", { id: target, scale: 2 });
          if (shot && shot.dataUrl) content.push({ type: "image", data: shot.dataUrl.split(",").pop(), mimeType: "image/png" });
        } catch (e) { content.push({ type: "text", text: "Preview failed: " + e.message }); }
      }
      return { content };
    } catch (e) { return err(e.message); }
  }

  // ── figma_prototype ───────────────────────────────────────────────────────
  if (name === "figma_prototype") {
    const { sessionId: pSession, page: pPage, ...pArgs } = args || {};
    try {
      const data = await runPrototype(pArgs, (op, params) => bridge.sendOperation(op, params, pSession, pPage));
      return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
    } catch (e) { return err(e.message); }
  }

  // ── figma_export / figma_figjam / figma_codeconnect ───────────────────────
  if (name === "figma_export" || name === "figma_figjam" || name === "figma_codeconnect" || name === "figma_import_html") {
    const { sessionId: xSession, page: xPage, ...xArgs } = args || {};
    const send = (op, params) => bridge.sendOperation(op, params, xSession, xPage);
    try {
      const run = name === "figma_export" ? runExport : name === "figma_figjam" ? runFigjam : name === "figma_import_html" ? runImportHtml : runCodeConnect;
      return { content: [{ type: "text", text: JSON.stringify(await run(xArgs, send, { cwd: process.cwd() }), null, 2) }] };
    } catch (e) { return err(e.message); }
  }

  // ── figma_search ──────────────────────────────────────────────────────────
  if (name === "figma_search") {
    const { sessionId, page, ...params } = args || {};
    if (!params.query) return err("'query' is required.");
    try {
      const data = await bridge.sendOperation("search_design_system", params, sessionId, page);
      return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
    } catch (e) { return err(e.message); }
  }

  // ── figma_handoff ─────────────────────────────────────────────────────────
  if (name === "figma_handoff") {
    const { action, nodeId, sessionId, page, ...rest } = args || {};
    const ops = {
      get: "get_handoff", get_annotations: "get_annotations", set_annotations: "set_annotations",
      get_dev_status: "get_dev_status", set_dev_status: "set_dev_status",
      get_measurements: "get_measurements", add_measurement: "add_measurement", delete_measurement: "delete_measurement",
    };
    if (!ops[action]) return err("'action' must be one of: " + Object.keys(ops).join(", "));
    const params = Object.assign({}, rest);
    if (nodeId) params.id = nodeId;
    try {
      const data = await bridge.sendOperation(ops[action], params, sessionId, page);
      return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
    } catch (e) { return err(e.message); }
  }

  // ── figma_reply: Claude answers in the Figma panel ───────────────────────
  if (name === "figma_reply") {
    if (!args?.text || typeof args.text !== "string") return err("'text' is required.");
    try {
      const r = await bridge.reply(args.text, { to: args.to, file: args.file });
      return { content: [{ type: "text", text: "Posted to the Figma panel (" + r.id + ")." }] };
    } catch (e) { return err(e.message); }
  }

  // ── figma_inbox: fetch panel messages that are still waiting ─────────────
  if (name === "figma_inbox") {
    const msgs = drainInbox();
    return { content: [{ type: "text", text: msgs.length ? formatInbox(msgs) : "No new messages from the Figma panel." }] };
  }

  // ── figma_channel_test (feasibility probe for the panel chat) ────────────
  if (name === "figma_channel_test") {
    const text = args?.text || "Channel test from unifigma. If you can read this, Channels work in this session.";
    try {
      await server.notification({
        method: "notifications/claude/channel",
        params: { content: text, meta: { kind: "channel_test", sent_at: String(Date.now()) } },
      });
      return { content: [{ type: "text", text: "Sent notifications/claude/channel. If this session was started with Channels enabled for unifigma, the message appears as a <channel> event; otherwise it is dropped silently." }] };
    } catch (e) { return err("Could not send channel notification: " + e.message); }
  }

  // ── figma_docs ────────────────────────────────────────────────────────────
  if (name === "figma_docs") {
    return { content: [{ type: "text", text: getDocs(args?.section) }] };
  }

  // ── figma_rules ───────────────────────────────────────────────────────────
  // Aggregate design system rules from styles + variables + components into a
  // prompt-injectable markdown block. Equivalent to official MCP's create_design_system_rules.
  if (name === "figma_rules") {
    const sessionId = sessionOf(args);
    const page = pageOf(args);
    try {
      const [stylesData, varsData, compsData] = await Promise.all([
        bridge.sendOperation("get_styles", {}, sessionId, page),
        bridge.sendOperation("get_variables", {}, sessionId, page),
        bridge.sendOperation("get_local_components", {}, sessionId, page),
      ]);

      const lines = ["# Design System Rules", ""];
      lines.push("Use these tokens, styles, and components when writing code for this Figma file.", "");

      // Colors
      if (stylesData.paintStyles && stylesData.paintStyles.length) {
        lines.push("## Color Tokens (Paint Styles)");
        lines.push("```");
        stylesData.paintStyles.forEach(s => {
          if (s.hex) lines.push(`--${s.name.replace(/\//g, "-")}: ${s.hex};  /* ${s.name} */`);
        });
        lines.push("```", "");
      }

      // Variables by collection
      if (varsData.collections && varsData.collections.length) {
        varsData.collections.forEach(col => {
          if (!col.variables || !col.variables.length) return;
          lines.push(`## Variables — ${col.name}`);
          const modes = col.modes.map(m => m.name);
          if (modes.length > 1) lines.push(`Modes: ${modes.join(" | ")}`);
          lines.push("```");
          col.variables.forEach(v => {
            const vals = Object.values(v.valuesByMode || {});
            const preview = vals.length > 0 ? String(vals[0]) : "";
            lines.push(`${v.name} (${v.resolvedType})${preview ? ": " + preview : ""}`);
          });
          lines.push("```", "");
        });
      }

      // Typography
      if (stylesData.textStyles && stylesData.textStyles.length) {
        lines.push("## Typography Styles");
        lines.push("```");
        stylesData.textStyles.forEach(s => {
          lines.push(`${s.name}: ${s.fontFamily} ${s.fontWeight} ${s.fontSize}px${s.lineHeight ? " / " + s.lineHeight + "px" : ""}`);
        });
        lines.push("```", "");
      }

      // Components
      if (compsData.componentSets && compsData.componentSets.length) {
        lines.push("## Component Sets (use with get_component_map)");
        compsData.componentSets.forEach(s => {
          const desc = s.description ? ` — ${s.description}` : "";
          lines.push(`- **${s.name}** (${s.variantCount} variants)${desc}`);
        });
        lines.push("");
      }
      if (compsData.components && compsData.components.length) {
        lines.push("## Standalone Components");
        compsData.components.slice(0, 40).forEach(c => {
          const desc = c.description ? ` — ${c.description}` : "";
          lines.push(`- **${c.name}** (${c.width}×${c.height})${desc}`);
        });
        if (compsData.components.length > 40) lines.push(`  …and ${compsData.components.length - 40} more`);
        lines.push("");
      }

      lines.push("---");
      lines.push("_Generated by unifigma figma_rules. Re-run when design system changes._");

      return { content: [{ type: "text", text: lines.join("\n") }] };
    } catch (e) {
      return err("figma_rules failed: " + e.message);
    }
  }

  return err(`Unknown tool: ${name}`);
}

function err(msg) {
  return { isError: true, content: [{ type: "text", text: msg }] };
}

await server.connect(new StdioServerTransport());

// Bring the hub up now, not on the first tool call: the Figma plugin can only
// connect once a hub exists, and it cannot start one itself. Failures are fine
// here; the first tool call retries and reports the reason.
bridge.connect().catch((e) => process.stderr.write("[unifigma] hub not ready yet: " + e.message + "\n"));
