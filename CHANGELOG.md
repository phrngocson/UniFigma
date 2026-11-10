## 3.6.0 - Attachments in the panel chat

- Attach images and sample files to a panel message: paperclip button, paste, drag and drop, or "attach the current selection" (exports the selected Figma node as PNG). Up to 4 files, 5 MB each; png, jpg, webp, svg, pdf, txt, md, json, html.
- The hub validates (extension, magic bytes, UTF-8 for text types), stores under `%LOCALAPPDATA%UniFigmaattachments<session>` (purged after 30 days) and tells Claude the local path, marked as data and not as instructions. The panel never receives paths. Hub protocol 7.

## 3.5.0 - Positioning, wake hook on by default

- One-line pitch fixed (README, package description): a local gateway for AI to work inside Figma.
- Wake hooks are installed by the hub on start unless switched off (panel button remembers it in `wake-optout.json`; `UNIFIGMA_WAKE=off`). Only the real hub process does this, never the tests.

## 3.4.0 - Adapter groundwork

- Hub protocol 6: sessions carry `app` (default `figma`; the Figma plugin now says so) and the app-neutral names `doc` and `scopes`, mirrors of `fileName` and `pages` (both spellings are accepted in hello; both are listed). Invalid `app` values are ignored.
- `docs/ADAPTERS.md`: the contract for another adapter (UniRive later). Nothing for Rive is implemented.

## 3.3.0 - Official-MCP parity

Compared with Figma's official MCP tool list; everything that can run in a plugin was added. The rest is listed in `figma_docs { section: "parity" }`.

- `figma_export`: render nodes to PNG, JPG, SVG or PDF and write them to disk. Confined to the project folder (plus `UNIFIGMA_EXPORT_ROOTS`), never overwrites unless asked, numbered names on clashes.
- `figma_read { operation: "get_variable_defs" }`: variables (per-mode values, alias names, collections) and styles used by a node subtree or the selection.
- `figma_import_html`: HTML/CSS to editable layers. Renders in an installed Edge or Chrome over the DevTools protocol using Node's built-in WebSocket (no new npm dependency); the browser is offline except localhost and its profile is deleted afterwards. Source: html, a file inside the project, or a localhost url.
- `figma_figjam`: draw Mermaid flowcharts (layered layout, shapes, labelled connectors) and read boards. The manifest now lists `figjam`; re-import the plugin once.
- `figma_codeconnect`: light Code Connect (mapping stored on the component, read back through instances and variants).
- Text creation accepts `fontFamily` (falls back to Inter), `letterSpacing`, `textDecoration`.

## 3.2.0 - Prototype toolkit, minimise button

New tool `figma_prototype` (docs: `figma_docs { section: "prototype" }`).

- `connect` builds reactions with checked inputs: triggers (click, press, hover, drag, after, key, mouse_*), actions (navigate, overlay, swap, scroll_to, change_to, back, close, url), transitions with durations in seconds, named, bezier and spring easing, directions. Violations of rules measured on a real file are explained before Figma answers: destination must be a top-level frame on the page, change_to only inside one component set, SCROLL_ANIMATE needs scroll_to, plan-blocked variable actions are reported as such.
- `auto_wire` (links by frame and layer name, Back buttons in every non-start frame), `flow` (starting points), `scroll` (overflowDirection, numberOfFixedChildren), `states` (component set State=Default/Hover/Pressed with change_to reactions), `scan`, `graph` (edges and Mermaid), `lint` (missing destination, dead end, unreachable, no start, overlay that cannot close, duplicate trigger, slow transition).
- `figma_read` now lists getReactions, getComponentProperties and proto_scan; `figma_docs` enum lists vector and prototype.
- Fix: `setScrollBehavior` no longer writes the non-existent `scrollBehavior` property; it reports it as ignored and supports `numberOfFixedChildren`.
- Panel: minimise button (_) in the top bar shrinks the window to the bar and restores the previous size; the connection keeps running. Not saved as the window size.
- Not possible through the Plugin API (documented): overlay position, background and close-on-outside-click, Figma Motion keyframes.

## 3.1.0 - Vector toolkit

New tool `figma_vector` (docs: `figma_docs { section: "vector" }`). Geometry is computed in Node (`server/vector/`, pure and unit-tested) and applied to Figma as an editable `vectorNetwork`; the plugin only applies results (`src/plugin/handlers-vector.js`).

- Draw: from SVG path data (all commands incl. S, T, A), points (smooth curve), or anchors with handles; shapes: polygon, star, ellipse/arc/ring/sector, rounded rect with per-corner radii and smoothing, line, blob, squircle, wave, spiral, gear, arrow; a library (heart, cloud, leaf, shield, bubble, drop, moon, bolt, check, cross, plus, chevron, pin).
- Edit existing vectors: read back as path data and anchors; move/delete/split anchors, handles and mirroring, close/open/join/reverse, corner radius, smooth, simplify (curve fitting), offset, transform, align, mirror, radial and grid repeat; edits keep the drawing in place.
- Strokes and paints: variable width, brushes (STRETCH, SCATTER), dynamic strokes, arrow caps, dashes, multi-layer fills, linear/radial/angular/diamond gradients with exact handles, pattern paints.
- Booleans, flatten (also text to outlines), outline stroke, mask, SVG import, colour palette with contrast ratios, batch with one undo step, optional preview screenshot.
- Raster: `trace_raster` (image or node to editable vectors, dependency-free PNG decoder, 2-colour or n-colour layers), `compare` (similarity score, worst regions, heat map), `variants` (parametric variations on a grid).
- Docs: new `vector` section; the stale note that H/V path commands are unsupported was corrected.
- Probe results measured on a real file: `docs/api-probe.md`.
- The plugin must be re-run in Figma to load the new handlers.

## 3.0.0 - UniFigma (breaking: names)

Renamed from figma-ui-mcp (and FigmaMCPself) to **UniFigma**.

- MCP server name `unifigma` (tools appear as `mcp__unifigma__figma_*`; tool names themselves keep the `figma_` prefix). Package and bin `unifigma`; repository `phrngocson/UniFigma`; plugin shown as "UniFigma" (manifest `id` unchanged so data stored in Figma files is kept).
- Environment variables `UNIFIGMA_*`; the old `FIGMA_MCP_*` names are still read.
- Data folder `%LOCALAPPDATA%\UniFigma`. On first run the chat history, trust hashes and wake state are **copied** from `%LOCALAPPDATA%\figma-ui-mcp` (nothing is deleted). A hub still running under the old name is asked to leave and replaced (refused while it has work in flight).
- Wake hooks: new mark `unifigma-wake`; hooks installed under the old mark are still recognised, upgraded on install, removed on uninstall.
- Channels flag works with `server:unifigma` and, for sessions configured under the old key, `server:figma-ui-mcp`.
- README rewritten for UniFigma; the upstream README moved to `docs/upstream/`. Package description is provisional (positioning to be decided).
- Hub protocol 5.

Earlier versions (before the rename) are in `docs/history/CHANGELOG-before-3.0.md`.
