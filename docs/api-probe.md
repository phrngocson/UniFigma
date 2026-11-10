# Thăm dò Plugin API (chạy thật, 2026-11-10)

Chạy bằng `figma_exec` trên file "UniFigma" (Figma Desktop, `editorType: "figma"`, `apiVersion 1.0.0`, `documentAccess: dynamic-page`). Mọi nút thử đã được xoá, cờ luồng của trang đã khôi phục. Đây là **bằng chứng**, thay cho các ghi chú "chưa rõ" trong tài liệu.

## Vecto

| Thử | Kết quả |
|---|---|
| `v.setVectorNetworkAsync({vertices, segments, regions})` | Chạy. Tam giác 3 đỉnh → `vectorPaths` `M 0 0 L 100 0 L 50 80 L 0 0 Z`; nút tự co về hộp bao (đỉnh `y=0` thành toạ độ cục bộ khác). |
| Đoạn cong bằng `tangentStart/tangentEnd` (**tương đối so với đỉnh**) | Chạy → `M 0 45 C 30 -15 70 -15 100 45`. Đỉnh nhận `strokeCap` riêng. |
| `v.vectorPaths = [{windingRule, data}]` | Chạy; `EVENODD` với hai đường con cho ra lỗ; mạng đọc lại có đủ đỉnh/đoạn. |
| Hiệu năng `vectorPaths` | 2.000 và 20.000 đoạn lệnh: 5 ms và 12 ms. Không thấy giới hạn. |
| `variableWidthStrokeProperties` | Chạy: `WEDGE` (đọc lại thành 2 điểm 0.5→0), `CUSTOM` với `variableWidthPoints`. |
| `complexStrokeProperties` DYNAMIC | Chạy `{type, frequency, wiggle, smoothen}`. |
| Cọ (BRUSH) | **`await figma.loadBrushesAsync("STRETCH")`** (tham số là *chuỗi*, không phải mảng hay đối tượng; trả `undefined`), rồi `{type:"BRUSH", brushType:"STRETCH", brushName:"HEIST", direction:"FORWARD"}` chạy. SCATTER: nạp `"SCATTER"` rồi `brushName:"BUBBLEGUM"` + `gap, wiggle, sizeJitter, angularJitter, rotation`. Chưa nạp thì lỗi "Cannot find brush". |
| `strokeCap` ARROW_LINES, ARROW_EQUILATERAL, DIAMOND_FILLED, TRIANGLE_FILLED, CIRCLE_FILLED | Chạy. `strokeMiterLimit`, `dashPattern` chạy. |
| `figma.union/subtract/intersect/exclude([a,b], parent)` | Chạy → `BOOLEAN_OPERATION` với `booleanOperation` tương ứng, 2 con. |
| `figma.flatten([boolNode], parent)` | Chạy → `VECTOR`. (Lưu ý: đọc thuộc tính của nút *sau* khi flatten gây lỗi "node does not exist".) |
| **Chữ → đường viền**: `figma.flatten([textNode], parent)` | **Chạy** → `VECTOR` (3 đường cho chữ "Uni"). Không cần API riêng. |
| `outlineStroke()` | Chạy → `VECTOR`. |
| Hình mẫu | `createStar` (`pointCount`, `innerRadius`), `createPolygon` (`pointCount`), ellipse `arcData`, `cornerSmoothing`, bo từng góc, `createLine` + `rotation` đều chạy. |
| Mask | `isMask = true; maskType = "VECTOR"` chạy. |
| Gradient | LINEAR, RADIAL, ANGULAR, DIAMOND đều chạy (qua `setFillsAsync`); nhiều lớp tô và `blendMode` từng lớp chạy. |
| `PatternPaint` | Chạy (`sourceNodeId`, `tileType`, `scalingFactor`, `spacing`, `horizontalAlignment`). |
| **Hiệu ứng kính** | Tạo được: `{type:"GLASS", visible:true, radius, refraction, depth, lightAngle, lightIntensity, dispersion, splay}` (cả 7 trường). Thiếu trường thì lỗi báo nhầm về `offset/color`. Hình dạng này lấy từ node "Glass Effect" có sẵn trong file UniPad (đọc, không sửa). |
| `figma.createNodeFromSvg` | Trả `FRAME` chứa `VECTOR`. |
| `figma.commitUndo()` | Có (cũng có `triggerUndo`). |
| `figma.listAvailableShaders()` | Có; tài khoản này trả mảng rỗng. |
| `createShapeWithText`, `createConnector` | `undefined` trong editor thiết kế (chỉ FigJam). |

## Prototype

| Thử | Kết quả |
|---|---|
| NAVIGATE + SMART_ANIMATE | Chạy. **`duration` tính bằng giây** (0.3 đọc lại 0.3). Đích của NAVIGATE/OVERLAY/SWAP phải là **frame cấp cao nhất** trên cùng trang; khung lồng bị từ chối. |
| Transition | DISSOLVE, MOVE_IN, MOVE_OUT, PUSH (cubic-bezier), SLIDE_IN, SLIDE_OUT, easing tên (EASE_IN_BACK, BOUNCY, QUICK, GENTLE…), `CUSTOM_SPRING` chạy với `{mass, stiffness, damping}` (**không** nhận `initialVelocity`). `SCROLL_ANIMATE` chỉ hợp lệ cùng `SCROLL_TO` tới đích **nằm trong khung cuộn được**. |
| Trigger | ON_HOVER, ON_PRESS, AFTER_TIMEOUT (`timeout` đọc lại nguyên giá trị, đơn vị ms), MOUSE_ENTER/LEAVE/DOWN/UP (`delay`), ON_KEY_DOWN (`device`, `keyCodes`) chạy. `MOUSE_ENTER` **không nhận** khoá `deprecatedVersion`. **ON_DRAG bị từ chối** với NAVIGATE/SWAP/OVERLAY giữa frame cấp cao nhất (điều kiện hợp lệ chưa rõ). |
| Hành động | BACK, CLOSE, URL, OVERLAY, SWAP chạy; `CHANGE_TO` chạy trong component set (tạo bằng `combineAsVariants`). Nhiều phản ứng trên một nút chạy. `overlayRelativePosition` chỉ khi đích có overlayPosition MANUAL. |
| **Hành động biến** | **SET_VARIABLE, SET_VARIABLE_MODE, CONDITIONAL bị khoá theo gói**: "You cannot use … actions in Reactions with your current plan." Không làm được trên tài khoản này, bất kể hình dạng dữ liệu. |
| Cờ luồng | `page.flowStartingPoints = [{nodeId, name}]` **ghi được**, nhưng chỉ với frame cấp cao nhất hợp lệ làm nguồn prototype (không nhóm, không bị khoá/ẩn). |
| Thuộc tính frame | `overflowDirection` và `numberOfFixedChildren` ghi được. **`overlayPositionType`, `overlayBackground`, `overlayBackgroundInteraction` gán xong không có hiệu lực** (đọc lại vẫn CENTER/NONE/NONE), kể cả khi frame đã là đích OVERLAY. Không có `scrollBehavior` (mã cũ ghi một thuộc tính không tồn tại). Trang không có `prototypeDevice`; có `prototypeStartNode`, `prototypeBackgrounds` (đọc). |

## Hệ quả cho thiết kế

- Công cụ vecto dùng **`vectorNetwork`** làm đường chính (giữ điểm neo và tay nắm sửa được), `vectorPaths` cho đường SVG thô.
- Chữ→đường viền, kính, cọ, độ dày biến thiên, pattern, nét động đều **làm được**; cọ phải nạp theo kiểu chuỗi.
- Prototype: kiểm tra trước các quy tắc "đích phải là frame cấp cao", "SCROLL_ANIMATE cần SCROLL_TO", "ON_DRAG", và **báo rõ** khi gói Figma chặn hành động biến, thay vì chuyển nguyên lỗi.
- **Không hứa** cấu hình overlay (vị trí, nền, đóng khi bấm ngoài): API hiện không áp dụng.
