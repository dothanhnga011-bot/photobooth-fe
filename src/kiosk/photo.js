// Keep the camera's JPEG bytes for editing and printing. Only the kiosk preview
// is resized and mirrored, so the full-resolution capture never gets re-encoded.
import { prepareCameraImageAsync } from "../image-processing.js";
import { previewKey } from "./embedded-preview.js";
import { finishedJpeg, jpegEnd } from "./jpeg-end.js";

const sha1 = async (text) =>
  [
    ...new Uint8Array(
      await crypto.subtle.digest("SHA-1", new TextEncoder().encode(text)),
    ),
  ]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");

// Mã cố định theo tệp: tải lại trang / đọc lại thư mục không bị trùng ảnh. Tính được trước khi đọc 15 MB của tệp.
// Mã đầu tiên là mã dùng để lưu: theo vài KB cuối của ảnh (phần mềm máy ảnh có thể đổi giờ tệp, đổi tên tệp sau khi
// ảnh đã được nhận sớm), tệp chưa rõ phần cuối thì theo tên + kích thước + giờ ghi. Mã theo giờ ghi luôn có trong danh
// sách để nhận ra ảnh đã lưu bằng mã đó.
export async function cameraPhotoIds(file, path) {
  const version = "camera-" + (await sha1(`${path}:${file.size}:${file.lastModified}`));
  const end = await finishedJpeg(file).catch(() => null);
  return end ? ["camera-" + (await sha1(`${end.end}:${end.bytes}`)), version] : [version];
}

// onImage: gọi ngay khi đã đọc trọn tệp, trước khi thu nhỏ (giải mã 26 MP + nén ~0,5 giây) — màn chụp hiện thẳng
// ảnh gốc ở bước này. Tệp chưa có dấu kết thúc JPEG thì không gọi (ảnh có thể còn thiếu phần dưới).
export async function prepareCameraPhoto(file, isMirrored, onImage) {
  const mirrored = Boolean(isMirrored());
  // The capture app may overwrite the same path while the browser is reading it.
  // Snapshot the bytes once and derive the preview from that exact snapshot.
  const bytes = await file.arrayBuffer();
  const image = new Blob([bytes], { type: "image/jpeg" });
  const data = new Uint8Array(bytes);
  if (jpegEnd(data) > 0) onImage?.({ image, mirrored, key: previewKey(data) });
  const preview = await prepareCameraImageAsync(image, mirrored);
  return { image, preview, mirrored };
}
