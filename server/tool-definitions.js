// MCP tool schema definitions
export const TOOLS = [
  {
    name: "figma_status",
    description:
      "Check whether the Figma plugin bridge is connected. " +
      "Always call this first to confirm the plugin is running before any other tool.",
    inputSchema: { type: "object", properties: {}, required: [] },
  },
  {
    name: "figma_write",
    description:
      "Execute JavaScript code to CREATE or MODIFY designs in Figma. " +
      "⚠️ MANDATORY: Call figma_docs BEFORE writing any design code. Skipping figma_docs causes hardcoded colors, wrong sizing, broken layouts, and low-quality UI. " +
      "Use the `figma` proxy object — all methods return Promises, use async/await. " +
      "Operations: create, modify, delete, clone, group, ungroup, flatten, resize, " +
      "set_selection, set_viewport, batch (multiple ops in one call). " +
      "Design Tokens: createVariableCollection, createVariable, setVariableValue, " +
      "addVariableMode, renameVariableMode, removeVariableMode, applyVariable, " +
      "setFrameVariableMode, clearFrameVariableMode, " +
      "createPaintStyle, createTextStyle, createComponent. " +
      "Prototyping: setReactions, getReactions, removeReactions (click/hover/press → navigate/overlay/swap with Smart Animate transitions). " +
      "Scroll: setScrollBehavior (overflowDirection: NONE/HORIZONTAL/VERTICAL/BOTH). " +
      "Variants: setComponentProperties, swapComponent, getComponentProperties. " +
      "Component property definitions (master-side, required for instance text overrides to recalc auto-layout): " +
      "addComponentProperty (TEXT/BOOLEAN/INSTANCE_SWAP), bindComponentPropertyToText, removeComponentProperty. " +
      "The code runs in a sandboxed VM: no access to require, process, fs, fetch, or network.",
    inputSchema: {
      type: "object",
      properties: {
        code: {
          type: "string",
          description: "JavaScript using figma.create(), figma.modify(), figma.setPage(), etc.",
        },
        page: {
          type: "string",
          description: "Page id or name to work on, without changing the page the user is viewing. Omit to use the page chosen with figma_use, else the current page.",
        },
        sessionId: {
          type: "string",
          description: "Target a specific Figma file/tab when multiple are connected. Omit to auto-select.",
        },
      },
      required: ["code"],
    },
  },
  {
    name: "figma_exec",
    description:
      "Run JavaScript directly against the real Figma Plugin API inside the plugin (same model as Figma's official use_figma). " +
      "Use it for anything the figma_write proxy does not cover: components and variants, instances, component properties, " +
      "variables and bindings, styles, auto-layout details, pages, prototyping, vector editing. " +
      "The code body supports top-level await and must `return` its output; nodes in the result are reduced to {id, name, type}. " +
      "In scope: `figma` (the real global), `console.log`, and `screenshot(node, { scale })` which returns the PNG inline. " +
      "Rules: colors are 0-1 floats; load fonts with figma.loadFontAsync before editing text; under dynamic-page use " +
      "getNodeByIdAsync, getMainComponentAsync, getLocal*Async and `await figma.setCurrentPageAsync(page)`; " +
      "return every created or changed node id. No state persists between calls.",
    inputSchema: {
      type: "object",
      properties: {
        code: { type: "string", description: "Plugin API JavaScript body. Use await and return." },
        page: {
          type: "string",
          description: "Page id or name to work on, without changing the page the user is viewing. Omit to use the page chosen with figma_use, else the current page.",
        },
        sessionId: { type: "string", description: "Target a specific Figma file/tab when multiple are connected. Omit to auto-select." },
        page: { type: "string", description: "Page id or name to work on without switching the visible page. Omit for the page chosen with figma_use, else the current page." },
      },
      required: ["code"],
    },
  },
  {
    name: "figma_read",
    description:
      "READ design data from Figma — extract node trees, colors, typography, spacing, and screenshots. " +
      "Use to understand an existing design before generating code, or to inspect what's on the canvas.",
    inputSchema: {
      type: "object",
      properties: {
        operation: {
          type: "string",
          enum: [
            "get_selection", "get_design", "get_page_nodes", "screenshot", "export_svg",
            "get_styles", "get_local_components", "get_viewport", "get_variables",
            "get_node_detail", "get_css",
            "get_design_context", "get_component_map", "get_unmapped_components",
            "export_image",
            "search_nodes",
            "scan_design",
            "get_metadata", "search_design_system", "get_libraries",
            "get_annotations", "get_dev_status", "get_measurements", "get_handoff",
            "getReactions", "getComponentProperties", "proto_scan", "get_variable_defs"
          ],
          description:
            "── Design-to-code (use these for code generation) ──\n" +
            "get_design_context: AI-optimized payload for a node — flex layout, token-resolved colors, typography with style names, component instances with variant properties. Best single call for design→React/Vue/Swift code.\n" +
            "get_css: ready-to-use CSS string for a single node — background, flex, border, radius, shadow, typography, opacity, transform.\n" +
            "get_component_map: list every component instance in a frame with componentSetName, variantLabel, properties, and suggestedImport path. Use to scaffold import statements.\n" +
            "get_unmapped_components: find component instances that have no description in Figma (likely no code mapping yet). Prompts AI to ask user for correct import paths.\n" +
            "── Inspect ──\n" +
            "get_node_detail: structured properties for a single node — fills, bound variables (resolved to name+value), style refs (resolved to name+hex), instance overrides (full field list), componentSetName/variantLabel.\n" +
            "get_selection: full design tree of selected node(s) + design tokens summary.\n" +
            "get_design: full node tree for a frame/page (depth param: number or 'full').\n" +
            "get_page_nodes: top-level frames on the current page.\n" +
            "── Styles & tokens ──\n" +
            "get_styles: all local paint, text, effect, grid styles.\n" +
            "get_variables: all local Design Token variables — collections, modes, resolved values.\n" +
            "get_local_components: component listing with descriptions + variant property definitions.\n" +
            "── Export ──\n" +
            "screenshot: PNG of a node — displays inline in Claude Code.\n" +
            "export_svg: SVG markup string.\n" +
            "export_image: base64 PNG/JPG for saving to disk (scale param for resolution).\n" +
            "── Search ──\n" +
            "search_nodes: filter by type, namePattern (wildcard *), fill color, fontFamily, fontSize, hasImage, hasIcon.\n" +
            "scan_design: structured summary of large frames — all text, colors, fonts, images, icons, sections.\n" +
            "── Official-MCP parity ──\n" +
            "get_metadata: compact XML outline (id, name, type, x/y/width/height; depth param, default 3) — far cheaper than get_design for large files.\n" +
            "search_design_system: find components, styles, variables and enabled-library variables by name (pass query, optional types, limit, scope 'page'). Prefer the figma_search tool.\n" +
            "get_libraries: enabled team libraries (by variable collection).\n" +
            "get_annotations / get_dev_status / get_measurements / get_handoff: Dev Mode data for a frame. Prefer the figma_handoff tool.\n" +
            "── Viewport ──\n" +
            "get_viewport: current viewport center, zoom, bounds.",
        },
        nodeId:   { type: "string", description: "Target node ID (optional — omit to use current selection)." },
        nodeName: { type: "string", description: "Target node name (alternative to nodeId)." },
        scale:    { type: "number", description: "Export scale for screenshot (default 1)." },
        depth:    { type: "string", description: "Tree depth for get_design/get_selection. Number (default 10) or 'full' for unlimited. Higher = more detail but larger output." },
        format:   { type: "string", description: "Image format for export_image: 'png' (default) or 'jpg'." },
        detail:   { type: "string", description: "Detail level for get_design/get_selection: 'minimal' (~5% tokens), 'compact' (~30%), 'full' (default, 100%). Use minimal for large files." },
        includeHidden: { type: "boolean", description: "Include invisible nodes (visible:false) in results. Default false — hidden layers are skipped to reduce noise." },
        page: {
          type: "string",
          description: "Page id or name to work on, without changing the page the user is viewing. Omit to use the page chosen with figma_use, else the current page.",
        },
        sessionId: { type: "string", description: "Target a specific Figma file/tab when multiple are connected. Omit to auto-select." },
        page: { type: "string", description: "Page id or name to work on without switching the visible page. Omit for the page chosen with figma_use, else the current page." },
      },
      required: ["operation"],
    },
  },
  {
    name: "figma_docs",
    description:
      "Get the API reference and design rules for figma_write. " +
      "Call with no args first — returns quick-start guide + critical rules. " +
      "Then load specific sections as needed: " +
      "section='rules' (design principles, token rules, layer order, component-first), " +
      "section='layout' (auto-layout, button/card/badge/progress/mobile rules), " +
      "section='api' (create/modify/delete/clone/batch/read operations + workflow), " +
      "section='tokens' (variables, multi-mode, paint styles, text styles), " +
      "section='icons' (loadImage, loadIcon, loadIconIn, icon libraries, coloring, sizing). " +
      "Always call figma_docs BEFORE any figma_write code.",
    inputSchema: {
      type: "object",
      properties: {
        section: {
          type: "string",
          enum: ["rules", "layout", "api", "tokens", "icons", "vector", "prototype", "parity"],
          description:
            "Which section to load. Omit (or null) for quick-start + critical rules. " +
            "Load layout before any auto-layout work. Load api for full operation reference. " +
            "Load tokens for variable/multi-mode work. Load icons for image/icon placement.",
        },
      },
      required: [],
    },
  },
  {
    name: "figma_rules",
    description:
      "Generate a design system rule sheet from the current Figma file — aggregates color tokens, " +
      "typography styles, variables (all modes), and component catalog into a single markdown block. " +
      "Equivalent to official Figma MCP's create_design_system_rules. " +
      "Call once at the start of a design-to-code session to give the AI full context: " +
      "what tokens to use, what text styles exist, which components are available. " +
      "Re-run when the design system changes.",
    inputSchema: {
      type: "object",
      properties: {
        page: {
          type: "string",
          description: "Page id or name to work on, without changing the page the user is viewing. Omit to use the page chosen with figma_use, else the current page.",
        },
        sessionId: {
          type: "string",
          description: "Target a specific Figma file/tab. Omit to auto-select.",
        },
      },
      required: [],
    },
  },
  {
    name: "figma_sessions",
    description:
      "List every connected Figma file (session), its pages, which one this conversation is bound to, and which other Claude sessions are bound where. " +
      "Use when several files are open, before figma_use.",
    inputSchema: { type: "object", properties: {}, required: [] },
  },
  {
    name: "figma_use",
    description:
      "Bind this conversation to a Figma file and optionally a page. Later calls default to it, so two Claude sessions can work on two files (or two pages) at the same time. " +
      "With a page set, reads and new nodes target that page without switching the page the user is looking at. " +
      "Not needed when only one file is connected.",
    inputSchema: {
      type: "object",
      properties: {
        session: { type: "string", description: "Session id, file name (or unique part of it), or its 1-based number from figma_sessions." },
        page: { type: "string", description: "Page id or name inside that file (optional)." },
      },
      required: ["session"],
    },
  },
  {
    name: "figma_search",
    description:
      "Search the file's design system by name: components and component sets, paint/text/effect/grid styles, local variables, and variables of enabled team libraries. " +
      "Use before drawing, so existing components and tokens are reused. " +
      "Limit: the Plugin API cannot list a library's components or styles; import them into the file first.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Words to match in names/descriptions (all must match, case-insensitive)." },
        types: { type: "array", items: { type: "string", enum: ["components", "styles", "variables", "libraries"] }, description: "Restrict the search. Default: all." },
        limit: { type: "number", description: "Max results per kind (default 30)." },
        scope: { type: "string", enum: ["file", "page"], description: "Components: whole file (loads every page, default) or only the target page." },
        page: { type: "string", description: "Page id or name (see figma_use)." },
        sessionId: { type: "string", description: "Target a specific Figma file when several are connected." },
      },
      required: ["query"],
    },
  },
  {
    name: "figma_handoff",
    description:
      "Design-to-code handoff data in Dev Mode terms. Actions: " +
      "get (one bundle for a frame: dev status, annotations, measurements, design context, CSS), " +
      "get_annotations, set_annotations (annotations: [{label|labelMarkdown, categoryId?, properties?: ['width','fills',...]}], mode replace|append|clear), " +
      "get_dev_status, set_dev_status (status READY_FOR_DEV | COMPLETED | null; only for nodes directly under a page or section), " +
      "get_measurements, add_measurement (Dev Mode only: startId, endId, startSide, endSide, optional freeText), delete_measurement (Dev Mode only).",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["get", "get_annotations", "set_annotations", "get_dev_status", "set_dev_status", "get_measurements", "add_measurement", "delete_measurement"] },
        nodeId: { type: "string", description: "Target node id (omit for the selection / page)." },
        annotations: { type: "array", items: { type: "object" }, description: "For set_annotations." },
        mode: { type: "string", enum: ["replace", "append", "clear"], description: "For set_annotations (default replace)." },
        status: { type: ["string", "null"], description: "For set_dev_status." },
        description: { type: "string", description: "Optional note stored with the dev status." },
        startId: { type: "string" }, endId: { type: "string" },
        startSide: { type: "string", enum: ["TOP", "RIGHT", "BOTTOM", "LEFT"] },
        endSide: { type: "string", enum: ["TOP", "RIGHT", "BOTTOM", "LEFT"] },
        freeText: { type: "string" }, measurementId: { type: "string" },
        page: { type: "string", description: "Page id or name (see figma_use)." },
        sessionId: { type: "string", description: "Target a specific Figma file when several are connected." },
      },
      required: ["action"],
    },
  },
  {
    name: "figma_vector",
    description:
      "Vector drawing toolkit. Geometry is computed precisely on the server and applied to Figma as an editable vector network (anchors and handles stay editable). Call figma_docs section 'vector' for the method and examples. Actions: " +
      "draw_path (d: SVG path data, or points: [[x,y],..] with smooth/closed, or subpaths: [{closed, anchors:[{x,y,in?,out?}]}]; handles are offsets from the anchor), " +
      "draw_shape (shape: polygon|star|ellipse|circle|arc|ring|rect|line|blob|squircle|wave|spiral|gear|arrow|smooth_curve|library, plus that shape's own params), " +
      "library (name: heart|cloud|leaf|shield|bubble|drop|moon|bolt|check|cross|plus|chevron|pin; omit name to list), " +
      "get_vector (nodeId, detail summary|anchors|full) reads a vector back as path data and stats, " +
      "edit_vector (nodeId, ops: [...] applied in order; ops: move, delete, split, handle, remove_handles, close, open, join, reverse, corner_radius, smooth, simplify, offset, transform, align, mirror, radial_repeat, grid_repeat; copy:true edits a clone), " +
      "stroke_style (nodeId(s); variableWidth: WEDGE|TAPER|QUARTER_TAPER|EYE|MIRRORED_TAPER|{profile:'CUSTOM',points}; brush:{brushType:'STRETCH'|'SCATTER',brushName,...}; dynamic:{frequency,wiggle,smoothen}; strokeCap incl. ARROW_LINES, ARROW_EQUILATERAL, TRIANGLE_FILLED, DIAMOND_FILLED, CIRCLE_FILLED), " +
      "boolean (nodeIds, op union|subtract|intersect|exclude, flatten?), flatten (nodeIds; also turns text into outlines), outline_stroke (nodeId), mask (nodeIds: mask first, then content), " +
      "trace_raster (nodeId to render, or image base64 PNG; colors 2 = dark shapes, n = n colour layers; threshold, tolerance, minArea; returns editable vectors), compare (nodeId vs referenceNodeId or referenceImage; similarity score, worst regions, heat map image), variants (shape + vary:{param:[min,max]}, count, columns, gap, seed), import_svg (svg markup, or d), palette (base #hex, scheme analogous|complementary|triadic|tetradic|split|monochrome; returns contrast ratios), commit (undo checkpoint), " +
      "batch (steps: [{action,...}] in one call, one undo step). " +
      "Style params on any drawing action: fills / strokes (colour string, or paint objects: SOLID, LINEAR/RADIAL/ANGULAR/DIAMOND with stops and angle or handles, PATTERN), strokeWeight, strokeAlign, strokeCap, strokeJoin, miterLimit, dashPattern, opacity, blendMode, effects, name, parentId, x/y (where the drawing's top-left lands). " +
      "Pass preview:true to get a screenshot of the result.",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["draw_path", "draw_shape", "library", "get_vector", "edit_vector", "stroke_style", "boolean", "flatten", "outline_stroke", "mask", "import_svg", "palette", "trace_raster", "compare", "variants", "commit", "batch"] },
        nodeId: { type: "string" }, nodeIds: { type: "array", items: { type: "string" } },
        d: { type: "string", description: "SVG path data (M L H V C S Q T A Z, absolute or relative)." },
        points: { type: "array", description: "[[x,y],...] or anchors [{x,y,in?,out?}]." },
        subpaths: { type: "array", items: { type: "object" } },
        closed: { type: "boolean" }, smooth: { type: ["boolean", "number"], description: "Run a smooth curve through points (number = tension, default 0.5)." },
        shape: { type: "string" },
        ops: { type: "array", items: { type: "object" }, description: "Edit pipeline. Each item: { op, sub?, anchor?, ... }." },
        steps: { type: "array", items: { type: "object" }, description: "For batch." },
        fills: {}, strokes: {}, fill: {}, stroke: {},
        strokeWeight: { type: "number" }, strokeAlign: { type: "string", enum: ["INSIDE", "OUTSIDE", "CENTER"] },
        strokeCap: { type: "string" }, strokeJoin: { type: "string", enum: ["MITER", "BEVEL", "ROUND"] },
        miterLimit: { type: "number" }, dashPattern: { type: "array", items: { type: "number" } },
        opacity: { type: "number" }, blendMode: { type: "string" }, effects: { type: "array", items: { type: "object" } },
        variableWidth: {}, brush: { type: "object" }, dynamic: { type: "object" },
        windingRule: { type: "string", enum: ["NONZERO", "EVENODD"] },
        name: { type: "string" }, parentId: { type: "string" },
        x: { type: "number" }, y: { type: "number" }, rotation: { type: "number" },
        op: { type: "string", description: "For boolean: union|subtract|intersect|exclude." },
        flatten: { type: "boolean" }, copy: { type: "boolean", description: "edit_vector: edit a clone instead of the original." },
        detail: { type: "string", enum: ["summary", "anchors", "full"] },
        image: { type: "string", description: "base64 PNG for trace_raster." }, referenceNodeId: { type: "string" }, referenceImage: { type: "string" },
        colors: { type: "number" }, threshold: { type: "number" }, tolerance: { type: "number" }, minArea: { type: "number" }, resolution: { type: "number" },
        count: { type: "number" }, columns: { type: "number" }, gap: { type: "number" }, vary: { type: "object" }, seed: { type: "number" },
        svg: { type: "string" }, base: { type: "string" }, scheme: { type: "string" },
        preview: { type: "boolean", description: "Attach a screenshot of the resulting node." },
        page: { type: "string", description: "Page id or name (see figma_use)." },
        sessionId: { type: "string", description: "Target a specific Figma file when several are connected." },
      },
      required: ["action"],
      additionalProperties: true,
    },
  },
  {
    name: "figma_prototype",
    description:
      "Prototype wiring with validation (clear errors instead of Figma's vague ones). Call figma_docs section 'prototype' first. Actions: " +
      "connect (from: node id; trigger click|press|hover|drag|after{timeout ms}|key{keyCodes}|mouse_enter|mouse_leave|mouse_down|mouse_up; do navigate|overlay|swap|scroll_to|change_to|back|close|url; to: frame name or id; transition: DISSOLVE|SMART_ANIMATE|MOVE_IN|MOVE_OUT|PUSH|SLIDE_IN|SLIDE_OUT with duration in SECONDS, easing name | {bezier:[x1,y1,x2,y2]} | {spring:{mass,stiffness,damping}}, direction; mode add|replace), " +
      "auto_wire (links: [{from: id | {frame, name}, to: frame name, ...}], back: {name:'Back'} adds a Back action to that layer in every non-start frame), " +
      "get / remove (from), scan (frames, every reaction, flow starts), frames, graph (edges + Mermaid), lint (dead ends, unreachable frames, missing destinations, overlays that cannot close, duplicate triggers, slow transitions), mermaid, " +
      "flow (add: [frame names or {nodeId,name}], remove, rename, set; flow starting points), scroll (from: frame; overflowDirection NONE|HORIZONTAL|VERTICAL|BOTH, numberOfFixedChildren), " +
      "states (from: a COMPONENT; builds a component set State=Default/Hover/Pressed with change_to reactions; states, property, overrides {Hover:{opacity,fill}}). " +
      "Not possible through the Plugin API: overlay position/background/close-on-outside-click, reading Figma Motion keyframes. Variable actions are blocked by some Figma plans.",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["connect", "auto_wire", "get", "remove", "scan", "frames", "graph", "lint", "mermaid", "flow", "scroll", "states"] },
        from: { description: "Node id (or {frame, name} for auto_wire links)." },
        to: { type: "string", description: "Destination frame name or id." },
        trigger: { description: "Trigger name or object." }, do: { type: "string" },
        transition: { description: "Name or { type, duration (seconds), easing, direction }." },
        actions: { type: "array", items: { type: "object" }, description: "Several actions on one trigger." },
        mode: { type: "string", enum: ["add", "replace"] },
        url: { type: "string" }, links: { type: "array", items: { type: "object" } }, back: { type: "object" }, defaults: { type: "object" },
        add: { type: "array" }, remove: { type: "array" }, rename: { type: "array" }, set: { type: "array" },
        overflowDirection: { type: "string" }, numberOfFixedChildren: { type: "number" }, clipsContent: { type: "boolean" },
        states: { type: "array", items: { type: "string" } }, property: { type: "string" }, overrides: { type: "object" }, name: { type: "string" },
        page: { type: "string", description: "Page id or name (see figma_use)." },
        sessionId: { type: "string", description: "Target a specific Figma file when several are connected." },
      },
      required: ["action"],
      additionalProperties: true,
    },
  },
  {
    name: "figma_export",
    description:
      "Render nodes in Figma and WRITE the files to disk (png, jpg, svg, pdf). Files go under the project folder (default ./figma-export); anything outside the project, or outside roots in UNIFIGMA_EXPORT_ROOTS, is refused. Existing files are never overwritten unless overwrite:true (a -2 suffix is added instead). PNG/JPG get an @2x style suffix. At most 100 nodes per call, 8 MB per file.",
    inputSchema: {
      type: "object",
      properties: {
        nodeIds: { type: "array", items: { type: "string" }, description: "Nodes to export." },
        items: { type: "array", items: { type: "object" }, description: "Per-node overrides: [{ id, name?, format?, scale? }]." },
        names: { type: "array", items: { type: "string" }, description: "File names for nodeIds, same order (default: layer names)." },
        format: { type: "string", enum: ["png", "jpg", "svg", "pdf"], description: "Default png." },
        scale: { type: "number", description: "PNG/JPG scale, default 2." },
        dir: { type: "string", description: "Folder under the project. Default figma-export." },
        overwrite: { type: "boolean" }, outlineText: { type: "boolean", description: "SVG: convert text to outlines (default true)." },
        page: { type: "string" }, sessionId: { type: "string" },
      },
      required: [],
    },
  },
  {
    name: "figma_import_html",
    description:
      "Code to design: turn HTML/CSS into editable Figma layers. The page is rendered in a headless Edge/Chrome that is installed on this machine (offline: only localhost resolves), every box, text run, image, inline SVG, border, radius, shadow and linear/radial gradient is read from the real layout and rebuilt as frames, text, images and SVG with absolute positions (not auto layout). Source: html (markup), file (an .html inside the project), or url (http://localhost:PORT/...). selector picks a subtree (default body); width/height set the viewport (default 1280x800). Not imported: ::before/::after, CSS transforms, video, canvas, iframe, url() background images. Fonts missing in Figma fall back to Inter. Result lists warnings.",
    inputSchema: {
      type: "object",
      properties: {
        html: { type: "string" }, file: { type: "string" }, url: { type: "string" }, selector: { type: "string" },
        width: { type: "number" }, height: { type: "number" }, name: { type: "string" }, x: { type: "number" }, y: { type: "number" }, parentId: { type: "string" },
        maxNodes: { type: "number", description: "Safety cap, default 1500." },
        page: { type: "string" }, sessionId: { type: "string" },
      },
      required: [],
    },
  },
  {
    name: "figma_figjam",
    description:
      "FigJam boards (run UniFigma inside a FigJam file; the plugin manifest now lists figjam, so re-import it once). Actions: " +
      "diagram (mermaid: a flowchart/graph; LR TD RL BT; shapes [] () {} (()) [()]; edge labels; laid out in layers and drawn as shapes with connectors; x, y, gap, colors {nodeId: '#hex'}), " +
      "draw (nodes: [{id,label,x,y,width?,height?,shape?,color?}], edges: [{from,to,label?,dashed?}]), read (every sticky, shape, connector, section, text on the board). " +
      "Sequence, class, state and ER diagrams are not supported: use draw. Tip: figma_prototype { action: 'mermaid' } produces a flowchart of a prototype that diagram can draw.",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["diagram", "draw", "read"] }, mermaid: { type: "string" },
        nodes: { type: "array", items: { type: "object" } }, edges: { type: "array", items: { type: "object" } },
        x: { type: "number" }, y: { type: "number" }, gap: { type: "number" }, colors: { type: "object" }, limit: { type: "number" },
        page: { type: "string" }, sessionId: { type: "string" },
      },
      required: ["action"],
    },
  },
  {
    name: "figma_codeconnect",
    description:
      "Light Code Connect: map design components to code and read the mapping back, stored on the component in the file (works without Dev Mode). Actions: set (nodeId: COMPONENT or COMPONENT_SET; file, exportName?, import?, props? {figmaProp: codeProp}, example?, framework?), get (nodeId: a component or an instance; falls back to the component set), list (every mapped component on the page), clear. Pairs with figma_read get_design_context for design-to-code.",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["set", "get", "list", "clear"] }, nodeId: { type: "string" },
        file: { type: "string" }, exportName: { type: "string" }, import: { type: "string" }, props: { type: "object" }, example: { type: "string" }, framework: { type: "string" },
        page: { type: "string" }, sessionId: { type: "string" },
      },
      required: ["action"],
    },
  },
  {
    name: "figma_channel_test",
    description:
      "Probe: push one test message through Claude Code Channels (notifications/claude/channel). " +
      "Works only if this session was started with --dangerously-load-development-channels server:unifigma; otherwise nothing appears.",
    inputSchema: { type: "object", properties: { text: { type: "string", description: "Message body (optional)." } }, required: [] },
  },
  {
    name: "figma_reply",
    description:
      "Answer the owner in the Figma plugin panel. Use it whenever a message arrived from the Figma panel " +
      "(a <channel source=\"unifigma\"> event or a 'New message from the Figma panel' note). Keep it short; the panel is small.",
    inputSchema: {
      type: "object",
      properties: {
        text: { type: "string", description: "The reply, plain text with light markdown (bold, code, lists)." },
        to: { type: "string", description: "Id of the panel message this answers (e.g. m12). Omit to answer all open ones." },
        file: { type: "string", description: "Session id of the Figma file, only needed if this Claude session serves several files." },
      },
      required: ["text"],
    },
  },
  {
    name: "figma_inbox",
    description: "Fetch messages typed in the Figma panel that have not reached you yet. Normally they arrive on their own; call this to check.",
    inputSchema: { type: "object", properties: {}, required: [] },
  },
];
