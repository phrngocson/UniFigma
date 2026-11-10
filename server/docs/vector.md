# UniFigma — Vector toolkit (`figma_vector`)

One tool, many `action`s. Geometry is computed exactly on the server and applied as an **editable vector network**: anchors and handles stay editable in Figma, nothing is rasterised. Everything below was run on a real file (see `docs/api-probe.md`).

## Method: draw like a designer

1. **Plan the box.** Pick the artboard size (icon 24, illustration 400), one coordinate space, and put the main shape at known coordinates.
2. **Big shapes first, details last.** Silhouette, then inner shapes, then highlights and strokes. Name every layer (`name`).
3. **Prefer parametric shapes** (`draw_shape`) and the `library` over hand-typed numbers; compose them with `boolean`, `mirror`, `radial_repeat`.
4. **Look.** Pass `preview: true` after each major step; fix what you see with `edit_vector` instead of redrawing.
5. **Group the steps** with `batch` so the whole drawing is one undo step.

## Coordinates

`x`, `y` on a drawing action = where the drawing's **top-left** lands (omit to keep the coordinates you drew in). Handles are **offsets from their anchor**, exactly like Figma's pen tool: `{ x, y, in: {x:-20,y:0}, out: {x:20,y:0} }`. Angles are degrees, clockwise on screen (y points down); polygon/star start at the top (`rotation: -90`).

## Drawing

```js
// 1. From SVG path data (every command works: M L H V C S Q T A Z, absolute or relative)
figma_vector { action: "draw_path", d: "M 0 40 C 20 -10 60 -10 80 40 Z", fill: "#E5484D", name: "Drop" }

// 2. Through points (smooth = Catmull-Rom curve; number = tension)
figma_vector { action: "draw_path", points: [[0,0],[50,80],[100,10],[160,70]], smooth: true, stroke: "#111", strokeWeight: 4 }

// 3. Anchors with handles (precise control)
figma_vector { action: "draw_path", closed: true, subpaths: [{ closed: true, anchors: [
  { x: 0, y: 50, out: { x: 0, y: -28 } }, { x: 50, y: 0, in: { x: -28, y: 0 }, out: { x: 28, y: 0 } },
  { x: 100, y: 50, in: { x: 0, y: -28 } }, { x: 50, y: 100 } ] }] }
```

Holes: put several subpaths in one drawing and use `windingRule: "EVENODD"` (or draw the hole in the opposite direction with the default NONZERO).

### Shapes (`draw_shape`, `shape: …`)

| shape | main parameters |
|---|---|
| `polygon` | `cx, cy, radius, sides, rotation` |
| `star` | `cx, cy, outer, inner` or `ratio` (default 0.5), `points` |
| `ellipse` / `circle` | `cx, cy, rx, ry` (`radius` for circle); `start`, `end` degrees make an arc or sector; `innerRatio` makes a ring |
| `arc` / `ring` | ellipse with arc / hole defaults |
| `rect` | `x, y, width, height, radius` (number, or `[tl,tr,br,bl]`), `smoothing` 0–1 (iOS continuous corner = 1) |
| `line` | `x, y, length, angle` or `x2, y2` |
| `blob` | `cx, cy, radius, points, variance, seed` (deterministic) |
| `squircle` | `x, y, width, height, n` (4–5 = app-icon curve) |
| `wave` | `x, y, width, amplitude, wavelength` |
| `spiral` | `cx, cy, turns, startRadius, endRadius` |
| `gear` | `cx, cy, outer, inner, teeth, hole` |
| `arrow` | `x, y, length, headSize, thickness, angle` |
| `smooth_curve` | `points`, `closed`, `tension` |
| `library` | `name`, `x, y, width` (`height`) — see below |

`library { }` with no name lists the built-in shapes: heart, cloud, leaf, shield, bubble, drop, moon, bolt, check, cross, plus, chevron, pin.

Any drawing action accepts `ops: [...]` (see Editing) applied before it is created, e.g. one petal + `radial_repeat` = a flower in one call.

## Style (all drawing actions and `stroke_style`)

- `fills` / `strokes`: a colour string (`"#RRGGBB"`, `#RRGGBBAA`, `rgba()`, CSS name) or paint objects, several allowed (bottom first): `{ type: "SOLID", color, opacity, blendMode }`, `{ type: "LINEAR"|"RADIAL"|"ANGULAR"|"DIAMOND", stops: [{pos, color}], angle }`. Exact gradient handles in node-box units (0–1): linear `{start:{x,y}, end:{x,y}}`, others `{center:{x,y}, radius, angle}`. `{ type: "PATTERN", sourceNodeId, tileType, scalingFactor, spacing }` tiles another node. `fill` / `stroke` are shorthands.
- `strokeWeight`, `strokeAlign` (INSIDE|OUTSIDE|CENTER), `strokeCap` (NONE, ROUND, SQUARE, ARROW_LINES, ARROW_EQUILATERAL, TRIANGLE_FILLED, DIAMOND_FILLED, CIRCLE_FILLED), `strokeJoin`, `miterLimit`, `dashPattern: [dash, gap]`, `opacity`, `blendMode`, `effects`.
- **Variable width:** `variableWidth: "WEDGE" | "TAPER" | "QUARTER_TAPER" | "EYE" | "MIRRORED_TAPER"` or `{ profile: "CUSTOM", points: [{position: 0..1, width: 0..1}, …] }`.
- **Brush:** `brush: { brushType: "STRETCH", brushName: "HEIST", direction: "FORWARD" }` or `{ brushType: "SCATTER", brushName: "BUBBLEGUM", gap, wiggle, sizeJitter, angularJitter, rotation }`. The brush set is loaded for you.
- **Dynamic stroke:** `dynamic: { frequency, wiggle, smoothen }` — hand-drawn wobble.

## Reading and editing

`get_vector { nodeId, detail }` returns SVG path data `d`, stats (anchors, curved anchors, length, box) and, with `detail: "anchors"`, every anchor with its handles. Only VECTOR nodes can be read; turn rectangles, ellipses, booleans or text into a vector first with `flatten`.

`edit_vector { nodeId, ops: [...] }` applies the ops in order, then writes the result once. `copy: true` (with optional `dx`, `dy`) edits a clone and keeps the original. The drawing does not move on screen when its box changes.

| op | fields |
|---|---|
| `move` | `sub, anchor`, and `dx, dy` or `x, y` |
| `delete` | `sub, anchor` |
| `split` | `sub, anchor` (segment leaving that anchor), `t` 0–1; keeps the exact curve |
| `handle` | `sub, anchor, in, out, mirror` (`ANGLE_AND_LENGTH`, `ANGLE`, `NONE`) |
| `remove_handles` | `sub`, optional `anchor` — makes it straight |
| `close` / `open` / `reverse` | `sub` |
| `join` | `a, b`, `reverseB` — merge two open subpaths |
| `corner_radius` | `sub`, optional `anchor`, `radius` |
| `smooth` | `tension`, optional `only` (subpath) — flowing handles through the anchors |
| `simplify` | `tolerance` (px) — fewer anchors, same shape (Schneider curve fitting) |
| `offset` | `distance` (+ right of travel) — parallel outline / inset; approximate, refit within `tolerance` |
| `transform` | any of `translate: [dx,dy]`, `rotate: deg`, `scale: n or [sx,sy]`, `skew: [ax,ay]`, `flipX`, `flipY`, `around: [x,y] \| "center"`, or a raw `matrix: [a,b,c,d,e,f]` |
| `align` | `width, height, h: left\|center\|right, v: top\|middle\|bottom` — in a frame of that size |
| `mirror` | `axis: "x"\|"y"`, `at`, `mode: "copy"\|"replace"` — symmetry |
| `radial_repeat` | `count, cx, cy, startAngle` — rotational pattern |
| `grid_repeat` | `columns, rows, dx, dy, rotation, scaleStep` |

Indexes are zero-based: `sub` is the subpath (default 0), `anchor` the anchor in it. A bad index is reported with the op's position, e.g. `ops[2] (move): no anchor 9 in subpath 0`.

## Combining and converting

- `boolean { nodeIds, op: "union"|"subtract"|"intersect"|"exclude", flatten?, name }` — subtract removes the later nodes from the first.
- `flatten { nodeIds }` — merge shapes into one editable vector. **With text this converts it to outlines** (measured on a real file).
- `outline_stroke { nodeId, removeOriginal? }` — turn a stroke into a filled shape.
- `mask { nodeIds: [maskShape, ...content] }` — the first node masks the rest (grouped).
- `import_svg { svg | d, x, y, width, height, name }` — SVG markup becomes a frame of editable vectors.
- `trace_raster { nodeId | image, colors, threshold, tolerance, minArea, resolution, x, y }` — raster to editable vectors. `colors: 2` (default) traces dark shapes on a light ground; `colors: n` (3–16) makes one vector per colour and drops the background. Source is a node (rendered at `resolution`, default 2x, result lands beside it in the same units) or a base64 PNG (8-bit). `tolerance` is in pixels (default 1.2; a pixel staircase is already ±0.7, so going below 1 produces more anchors, not a better shape). Limits: images over 4 megapixels are refused; anti-aliased edges can add a thin extra layer in colour mode (raise `minArea`, lower `colors`); sharp corners (turn over 55°) stay corners, everything else becomes a smooth curve.
- `compare { nodeId, referenceNodeId | referenceImage }` — similarity 0–1, the three worst regions of a 4×4 grid and a heat-map image (red = differs). Use it as the check in a draw, compare, edit loop. Images of different size are compared at the smaller size (`sizeMismatch: true`).
- `variants { shape, count, columns, gap, vary: { param: [min, max] }, seed, …shape params }` — N variations laid out on a grid; blobs get a different seed each.
- `palette { base: "#3366cc", scheme, count, background }` — harmony colours with WCAG contrast ratio on the background (`AA_text` ≥ 4.5, `AA_large` ≥ 3).
- `commit` — close the current undo step; `batch { steps: [...] }` runs several actions and ends with one.

## Limits (measured)

- `fills`/`strokes` objects use the Plugin API; very large drawings are fine (20,000 path commands took ~12 ms in the probe).
- `offset` and `simplify` are numerical approximations, good to the given tolerance but not exact for sharp inner corners.
- Brushes and some stroke types depend on the Figma version; an unsupported one fails with a message instead of drawing something different.
