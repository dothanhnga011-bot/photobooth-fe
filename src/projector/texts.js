// Chữ trên trang khách gửi ảnh. Quản trị viên sửa trong Quản lý → Màn hình chiếu; ô để trống thì dùng chữ mặc định.
// [mã, tên ô trong trang quản lý, chữ mặc định]. Thêm mã mới thì thêm cả vào TEXT_KEYS ở máy chủ.
export const GUEST_TEXTS = [
  ["kicker", "Tên tiệm (dòng nhỏ trên cùng)", "Mellow Photobooth"],
  ["title", "Tiêu đề", "Gửi ảnh lên màn hình"],
  ["lead", "Lời hướng dẫn ({max} = số ảnh tối đa)", "Chọn tối đa {max} ảnh trong điện thoại, bấm gửi là ảnh hiện lên màn hình của tiệm sau vài giây."],
  ["choose", "Nút chọn ảnh", "Chọn ảnh"],
  ["chooseMore", "Nút chọn thêm", "Chọn thêm ảnh"],
  ["limitNote", "Báo chọn quá số ảnh ({max}, {count} = số ảnh được lấy)", "Mỗi lần gửi tối đa {max} ảnh nên mình chỉ lấy {count} ảnh đầu thôi nhé."],
  ["clearAll", "Nút bỏ hết", "Bỏ hết, chọn lại"],
  ["confirm", "Nút gửi", "Xác nhận gửi ảnh"],
  ["preparing", "Nút khi đang xử lý ảnh", "Đang xử lý ảnh…"],
  ["sending", "Nút khi đang gửi", "Đang gửi…"],
  ["progress", "Tiến trình gửi ({current}, {total}, {percent})", "Đang gửi ảnh {current}/{total} · {percent}%"],
  ["retry", "Nút thử lại", "Thử lại"],
  ["sentTag", "Nhãn ảnh đã gửi", "Đã gửi"],
  ["waitingTitle", "Đang chờ: tiêu đề", "Đang chờ chiếu"],
  ["waitingOne", "Đang chờ: khi có 1 ảnh", "Ảnh của bạn đang xếp hàng."],
  ["waitingMany", "Đang chờ: khi có nhiều ảnh ({count})", "Còn {count} ảnh của bạn đang xếp hàng."],
  ["waitingAhead", "Đang chờ: số ảnh phía trước ({count})", "Phía trước còn {count} ảnh của các bạn khác."],
  ["waitingHint", "Đang chờ: lời nhắc", "Bạn cứ để màn hình này mở nhé."],
  ["showingTitle", "Đang chiếu: tiêu đề", "Ảnh của bạn đang được chiếu"],
  ["showingText", "Đang chiếu: lời nhắn", "Nhìn lên màn hình của tiệm nhé! Cảm ơn bạn đã gửi ảnh."],
  ["doneTitle", "Chiếu xong: tiêu đề", "Cảm ơn bạn đã gửi ảnh."],
  ["doneText", "Chiếu xong: lời nhắn", "Ảnh của bạn đã được chiếu xong rồi."],
  ["again", "Nút gửi ảnh khác", "Gửi ảnh khác"],
];

export function guestText(overrides) {
  const merged = Object.fromEntries(GUEST_TEXTS.map(([key, , fallback]) => [key, String(overrides?.[key] || "").trim() || fallback]));
  return (key, values = {}) => merged[key].replace(/\{(\w+)\}/g, (match, name) => (name in values ? values[name] : match));
}
