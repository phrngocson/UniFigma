// Turns a raw hub operation into something a person can read in the panel timeline:
// "Đã gửi lệnh tới Figma · Tạo khung "Card"", with the full payload one click away.
// Also bounds what is stored: payloads can carry base64 images or whole node trees.

const TITLES = {
  create: "Tạo", modify: "Sửa", delete: "Xoá", clone: "Nhân bản", group: "Gộp nhóm", ungroup: "Tách nhóm",
  flatten: "Làm phẳng", resize: "Đổi cỡ", append: "Chuyển vào", query: "Tìm phần tử", status: "Kiểm tra kết nối",
  listPages: "Liệt kê trang", setPage: "Chuyển trang", createPage: "Tạo trang", listComponents: "Liệt kê component",
  instantiate: "Tạo bản sao component", createComponent: "Tạo component", ensure_library: "Chuẩn bị thư viện",
  get_library_tokens: "Đọc token thư viện", createVariableCollection: "Tạo bộ biến", createVariable: "Tạo biến",
  applyVariable: "Gắn biến", modifyVariable: "Sửa biến", setupDesignTokens: "Dựng bộ token", setVariableValue: "Đặt giá trị biến",
  createPaintStyle: "Tạo style màu", createTextStyle: "Tạo style chữ", applyTextStyle: "Áp style chữ",
  set_selection: "Chọn phần tử", set_viewport: "Di chuyển khung nhìn", batch: "Chạy loạt lệnh", exec: "Chạy mã Figma",
  setReactions: "Đặt tương tác", removeReactions: "Xoá tương tác", setScrollBehavior: "Đặt cuộn",
  setComponentProperties: "Đặt thuộc tính component", swapComponent: "Đổi component",
  addComponentProperty: "Thêm thuộc tính component", loadAllPagesAsync: "Nạp mọi trang",
  get_selection: "Đọc vùng chọn", get_design: "Đọc thiết kế", get_page_nodes: "Đọc các khung trong trang",
  screenshot: "Chụp ảnh", export_svg: "Xuất SVG", export_image: "Xuất ảnh", get_styles: "Đọc style",
  get_local_components: "Đọc component", get_viewport: "Đọc khung nhìn", get_variables: "Đọc biến",
  get_node_detail: "Đọc chi tiết", search_nodes: "Tìm phần tử", scan_design: "Quét thiết kế", get_css: "Lấy CSS",
  get_design_context: "Lấy ngữ cảnh thiết kế", get_component_map: "Lập bản đồ component",
  get_unmapped_components: "Tìm component chưa gắn mã", getReactions: "Đọc tương tác",
  getComponentProperties: "Đọc thuộc tính component", get_metadata: "Đọc cấu trúc", search_design_system: "Tìm trong design system",
  get_libraries: "Đọc thư viện", get_annotations: "Đọc ghi chú", set_annotations: "Ghi chú cho dev",
  get_dev_status: "Đọc trạng thái Dev", set_dev_status: "Đặt trạng thái Dev", get_measurements: "Đọc số đo",
  add_measurement: "Thêm số đo", delete_measurement: "Xoá số đo", get_handoff: "Gom dữ liệu bàn giao",
  proto_connect: "Nối tương tác", proto_scan: "Quét nguyên mẫu", proto_flow: "Đặt điểm bắt đầu luồng", proto_scroll: "Đặt cuộn", proto_find: "Tìm lớp", proto_states: "Tạo trạng thái tương tác",
  import_tree: "Dựng cây phần tử", export_asset: "Xuất tệp", get_variable_defs: "Đọc biến đang dùng", cc_set: "Gắn mã cho component", cc_get: "Đọc ánh xạ mã", cc_list: "Liệt kê ánh xạ mã", figjam_draw: "Vẽ lên FigJam", figjam_read: "Đọc bảng FigJam",
  vector_create: "Vẽ vecto", vector_create_many: "Vẽ loạt vecto", vector_get: "Đọc vecto", vector_set: "Sửa vecto",
  vector_style: "Đặt nét/tô vecto", vector_boolean: "Phép toán hình", vector_flatten: "Gộp thành vecto",
  vector_outline_stroke: "Chuyển nét thành hình", vector_mask: "Tạo mặt nạ", vector_import_svg: "Nhập SVG", vector_commit: "Chốt bước hoàn tác",
};

const clip = (s, n) => { s = String(s).replace(/\s+/g, " ").trim(); return s.length > n ? s.slice(0, n - 1) + "…" : s; };

export function describeOp(operation, params = {}) {
  const title = TITLES[operation] || operation;
  const p = params || {};
  let summary = "";
  if (operation === "create") summary = [p.type, p.name && `"${p.name}"`].filter(Boolean).join(" ");
  else if (operation === "exec") summary = clip(String(p.code || "").split("\n").find(l => l.trim()) || "", 70);
  else if (operation === "batch") {
    const list = p.operations || p.ops || p.requests;
    summary = Array.isArray(list) ? list.length + " lệnh" : "";
  } else if (operation === "query") summary = p.name ? `"${p.name}"` : (p.q ? clip(JSON.stringify(p.q), 40) : "");
  else if (operation === "search_design_system") summary = p.query ? `"${p.query}"` : "";
  else summary = p.name ? `"${p.name}"` : (p.nodeName ? `"${p.nodeName}"` : (p.id || p.nodeId || p.parentId || ""));
  return { title, summary: clip(summary, 80) };
}

// JSON.stringify for display and storage: long strings (base64, code) and long arrays are cut.
export function shrink(value, max = 3500) {
  const seen = new WeakSet();
  const replacer = (_k, v) => {
    if (typeof v === "string" && v.length > 240) return v.slice(0, 160) + `… [${v.length} ký tự]`;
    if (Array.isArray(v) && v.length > 30) return [...v.slice(0, 30), `… +${v.length - 30} mục`];
    if (v && typeof v === "object") { if (seen.has(v)) return "[vòng lặp]"; seen.add(v); }
    return v;
  };
  let out;
  try { out = JSON.stringify(value === undefined ? null : value, replacer, 2); } catch { out = String(value); }
  return out.length > max ? out.slice(0, max) + "\n… (đã cắt)" : out;
}
