# UniFigma — Prototype toolkit (`figma_prototype`)

Wires screens together with checked inputs. Every rule below was measured on a real file (`docs/api-probe.md`); the tool explains a violation before Figma gets the chance to answer vaguely.

## Rules that decide whether a link works

- **Targets of navigate / overlay / swap must be top-level frames on the same page** (a direct child of the page or of a section). A frame nested inside another frame is refused. Move it out first.
- **`change_to` only works between variants of one component set**, and the source must sit inside a variant of that same set.
- **`scroll_to` + `SCROLL_ANIMATE`** go together, and the target must be inside a scrolling frame.
- **Durations are in seconds** (`0.3` = 300 ms). Keep UI transitions under 0.4 s; `lint` flags slower ones.
- **Drag** (`trigger: "drag"`) is rejected by Figma for navigate/swap/overlay between top-level frames; the valid conditions are not documented. Use click/press for those.
- **Variable actions** (SET_VARIABLE, SET_VARIABLE_MODE, CONDITIONAL) are blocked by the Figma plan on this account. The tool says so instead of passing Figma's error through.
- **Not possible through the API:** overlay position, overlay background, close-on-outside-click (the properties can be assigned but have no effect), reading Figma Motion keyframes, exporting video. Set overlay behaviour by hand in Figma.

## Connecting

```js
// click a button -> go to another frame, smart animate 250 ms
figma_prototype { action: "connect", from: "12:34", trigger: "click", do: "navigate", to: "Settings",
                  transition: { type: "SMART_ANIMATE", duration: 0.25, easing: "EASE_OUT" } }

// slide in from the right, spring easing
figma_prototype { action: "connect", from: "12:34", do: "navigate", to: "Detail",
                  transition: { type: "PUSH", direction: "LEFT", duration: 0.35, easing: { spring: { mass: 1, stiffness: 180, damping: 22 } } } }

// timeout, back, close, url
figma_prototype { action: "connect", from: "20:1", trigger: { type: "after", timeout: 1500 }, do: "navigate", to: "Home" }
figma_prototype { action: "connect", from: "20:2", do: "back" }
figma_prototype { action: "connect", from: "20:3", do: "url", url: "https://example.com" }
```

- `trigger`: `click`, `press`, `hover`, `drag`, `after` (needs `timeout` in ms), `key` (needs `keyCodes`), `mouse_enter`, `mouse_leave`, `mouse_down`, `mouse_up` (optional `delay`). Default `click`.
- `do`: `navigate`, `overlay`, `swap`, `scroll_to`, `change_to`, `back`, `close`, `url`. Default `navigate`. `to` is a frame **name** or id.
- `transition`: a type name, or `{ type, duration, easing, direction }`. Types: DISSOLVE, SMART_ANIMATE, SCROLL_ANIMATE, MOVE_IN, MOVE_OUT, PUSH, SLIDE_IN, SLIDE_OUT. Directional ones take `direction` LEFT|RIGHT|TOP|BOTTOM. Default: SMART_ANIMATE, 0.3 s, ease in and out. `transition: null` = instant.
- `easing`: LINEAR, EASE_IN, EASE_OUT, EASE_IN_AND_OUT, EASE_IN_BACK, EASE_OUT_BACK, EASE_IN_AND_OUT_BACK, BOUNCY, GENTLE, QUICK, SLOW; or `{ bezier: [x1,y1,x2,y2] }`; or `{ spring: { mass, stiffness, damping } }` (initial velocity is ignored by Figma, so it is not offered).
- `mode: "add"` (default) keeps existing reactions; `"replace"` swaps them. Several reactions on one node are fine; two with the **same trigger** are not (only one fires; `lint` warns).
- `actions: [...]` puts several actions on one trigger.

## Wiring a whole flow at once

```js
figma_prototype { action: "auto_wire",
  links: [ { from: { frame: "Home", name: "Open settings" }, to: "Settings" },
           { from: { frame: "Home", name: "Profile" }, to: "Profile", transition: { type: "PUSH", direction: "LEFT" } } ],
  back: { name: "Back" } }          // every layer named "Back" in a non-start frame gets a Back action
figma_prototype { action: "flow", add: ["Home"] }      // entry point of the prototype
figma_prototype { action: "lint" }
```

`from: { frame, name }` finds a layer by name inside a frame; if several share the name pass `first: true` or use the id. `defaults` in `auto_wire` sets trigger/transition for every link.

## Reading, checking, drawing the map

- `scan`: frames, every reaction (trimmed), flow starting points.
- `graph`: edges between frames and a **Mermaid** diagram (paste into FigJam or docs).
- `lint`: `missing-destination` (error), `dead-end`, `no-start`, `unreachable`, `overlay-no-close`, `duplicate-trigger` (warn), `slow-transition` (info). Fix what it names, run it again.
- `get` / `remove` (`from`): one node's reactions.

## Flow starting points

`flow { add: ["Home", { nodeId: "1:2", name: "Onboarding" }], remove: [ids], rename: [{nodeId, name}], set: [...] }`. A flow can only start at a top-level frame (not locked or hidden).

## Scroll

`scroll { from: frameId, overflowDirection: "VERTICAL", numberOfFixedChildren: 2 }`: the **topmost N layers** stay fixed (header, tab bar) while the rest scroll. There is no `scrollBehavior` property in Figma; older notes that mention it were wrong.

## Interactive components

`states { from: componentId, states: ["Default","Hover","Pressed"], overrides: { Hover: { opacity: 0.92 }, Pressed: { fill: "#0A5FD6" } } }` turns a COMPONENT into a component set with a `State` property and these reactions: Default → Hover on mouse enter, Hover → Default on leave, Hover → Pressed on mouse down, Pressed → Hover on mouse up (Smart Animate 150 ms). Edit the variants' look afterwards; the reactions stay.
