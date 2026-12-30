// Khách gửi ảnh lên màn hình chiếu: chuẩn bị ảnh trên điện thoại trước khi gửi.
// Ảnh đọc được → vẽ lên canvas (trình duyệt tự xoay đúng chiều theo thông tin EXIF) → JPEG chất lượng 93%.
// Chỉ thu nhỏ khi cạnh dài quá 3840 px. Ảnh iPhone HEIC mà trình duyệt không đọc được (Chrome) thì chuyển bằng heic2any.
export const MAX_PHOTOS = 4;
export const MAX_EDGE = 3840;
export const JPEG_QUALITY = 0.93;

export class PrepError extends Error {}

export const isHeic = (file) => /^image\/hei[cf]/i.test(file.type || "") || /\.(heic|heif)$/i.test(file.name || "");
export const looksLikeImage = (file) => /^image\//i.test(file.type || "") || isHeic(file);

// Kích thước sau khi thu nhỏ: giữ nguyên nếu cạnh dài không quá maxEdge, không bao giờ phóng to.
export function fitWithin(width, height, maxEdge = MAX_EDGE) {
  const long = Math.max(width, height);
  if (!(long > maxEdge)) return { width, height };
  const scale = maxEdge / long;
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

function loadImage(blob) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const image = new Image();
    image.onload = () => { URL.revokeObjectURL(url); resolve(image); };
    image.onerror = () => { URL.revokeObjectURL(url); reject(new Error("decode")); };
    image.src = url;
  });
}

async function convertHeic(file) {
  const { default: heic2any } = await import("heic2any");
  const result = await heic2any({ blob: file, toType: "image/jpeg", quality: 0.95 });
  return Array.isArray(result) ? result[0] : result;
}

// → { blob (JPEG), width, height }
export async function preparePhoto(file) {
  if (!looksLikeImage(file)) throw new PrepError("Tệp này không phải ảnh.");
  let image;
  try {
    image = await loadImage(file);
  } catch {
    if (!isHeic(file)) throw new PrepError("Không đọc được ảnh này. Vui lòng chọn ảnh JPG, PNG, WEBP hoặc HEIC.");
    try {
      image = await loadImage(await convertHeic(file));
    } catch {
      throw new PrepError("Không chuyển được ảnh HEIC này. Bạn thử chụp lại hoặc chọn ảnh khác nhé.");
    }
  }
  const { width, height } = fitWithin(image.naturalWidth, image.naturalHeight);
  if (!width || !height) throw new PrepError("Ảnh không hợp lệ.");
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  // Nền trắng cho ảnh PNG trong suốt (JPEG không có kênh trong suốt).
  context.fillStyle = "#fff";
  context.fillRect(0, 0, width, height);
  context.drawImage(image, 0, 0, width, height);
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", JPEG_QUALITY));
  canvas.width = canvas.height = 0;
  if (!blob) throw new PrepError("Điện thoại không đủ bộ nhớ để xử lý ảnh này. Hãy thử ảnh nhỏ hơn.");
  return { blob, width, height };
}

// ── Mã phiên và mã lần gửi ───────────────────────────────────────────────────────────────
const randomHex = (bytes) => {
  const data = new Uint8Array(bytes);
  (globalThis.crypto || {}).getRandomValues?.(data) ?? data.forEach((_, i) => (data[i] = Math.floor(Math.random() * 256)));
  return [...data].map((b) => b.toString(16).padStart(2, "0")).join("");
};
export const newUploadId = () => `u${randomHex(12)}`;
export function guestSession(storage) {
  try {
    storage ??= globalThis.sessionStorage;
    let id = storage.getItem("projector-session");
    if (!/^[a-f0-9]{16,64}$/.test(id || "")) {
      id = randomHex(16);
      storage.setItem("projector-session", id);
    }
    return id;
  } catch {
    return randomHex(16);
  }
}

// Tóm tắt trạng thái các ảnh của khách thành một giai đoạn để hiện:
//   waiting — còn ảnh chờ chiếu · showing — ảnh đang được chiếu · done — đã chiếu xong hết.
export function summarize(photos) {
  const live = photos.filter((p) => p.state !== "gone");
  const waiting = live.filter((p) => p.state === "waiting");
  if (waiting.length) return { phase: "waiting", waiting: waiting.length, ahead: Math.min(...waiting.map((p) => p.ahead ?? 0)) };
  if (live.some((p) => p.state === "showing")) return { phase: "showing", waiting: 0, ahead: 0 };
  return { phase: "done", waiting: 0, ahead: 0 };
}
