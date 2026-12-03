// Ảnh xem nhanh máy Fujifilm để sẵn trong phần đầu tệp JPEG (đoạn APP2 "FPXR", ~130 KB đầu: X-S10 640 × 480, X-T3
// 320 × 240, kèm dải đen trên dưới). Đọc và vẽ chỉ mất vài ms, không phải giải mã ảnh 26 MP; phần mềm máy ảnh ghi tệp
// dần dần thì lấy được cả khi tệp chưa về xong. Chỉ để hiện tạm cho tới khi ảnh gốc lên — không lưu, không in.
import { createImageCanvas } from "../image-canvas.js";

export const HEAD_BYTES = 262_144;
const text = (bytes, from, length) => String.fromCharCode(...bytes.subarray(from, from + length));
const u16 = (bytes, at) => (bytes[at] << 8) | bytes[at + 1];

// Hướng ảnh (1–8) trong đoạn EXIF; không rõ: 1.
function exifOrientation(segment) {
  const view = new DataView(segment.buffer, segment.byteOffset + 6, segment.length - 6);
  try {
    const little = view.getUint16(0) === 0x4949, at = view.getUint32(4, little);
    for (let i = 0, count = view.getUint16(at, little); i < count; i++)
      if (view.getUint16(at + 2 + i * 12, little) === 0x0112) {
        const value = view.getUint16(at + 10 + i * 12, little);
        return value >= 1 && value <= 8 ? value : 1;
      }
  } catch { /* EXIF hỏng: coi như ảnh không xoay */ }
  return 1;
}

// Phần JPEG trong dữ liệu FlashPix (bỏ phần đầu và phần đệm cuối).
function jpegInside(data) {
  let start = -1, end = -1;
  for (let i = 0; i + 2 < data.length && start < 0; i++)
    if (data[i] === 0xff && data[i + 1] === 0xd8 && data[i + 2] === 0xff) start = i;
  for (let i = data.length - 2; i > start && end < 0; i--)
    if (data[i] === 0xff && data[i + 1] === 0xd9) end = i + 2;
  return start >= 0 && end > 0 ? data.slice(start, end) : null;
}

// Đọc phần đầu tệp: { jpeg, width, height (của ảnh gốc, chưa xoay), orientation }. Tệp không có ảnh xem nhanh: null.
// Phần đầu chưa ghi đủ: undefined (xem lại khi tệp dài thêm).
export function findPreview(bytes) {
  const short = bytes.length >= HEAD_BYTES ? null : undefined;
  if (bytes.length < 4) return short;
  // Tệp được cấp sẵn chỗ nhưng chưa ghi gì: toàn số 0.
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return bytes[0] === 0 && bytes[1] === 0 ? undefined : null;
  const streams = new Map();
  let at = 2, orientation = 1, width = 0, height = 0;
  for (;;) {
    if (at + 4 > bytes.length) return short;
    if (bytes[at] !== 0xff) return bytes[at] === 0 ? undefined : null;
    const marker = bytes[at + 1];
    if (marker === 0xda) break;
    const size = u16(bytes, at + 2), from = at + 4, to = at + 2 + size;
    if (size < 2) return null;
    if (to > bytes.length) return short;
    if (marker === 0xe1 && text(bytes, from, 4) === "Exif") orientation = exifOrientation(bytes.subarray(from, to));
    // "FPXR" 0, phiên bản, loại 2 = dữ liệu, số thứ tự luồng (2 byte), vị trí (4 byte); ảnh lớn có thể chia nhiều đoạn.
    if (marker === 0xe2 && text(bytes, from, 4) === "FPXR" && bytes[from + 6] === 2) {
      const index = u16(bytes, from + 7);
      streams.set(index, [...(streams.get(index) || []), bytes.subarray(from + 13, to)]);
    }
    if (marker >= 0xc0 && marker <= 0xc2) {
      height = u16(bytes, from + 1);
      width = u16(bytes, from + 3);
    }
    at = to;
  }
  let jpeg = null;
  for (const parts of streams.values()) {
    const data = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
    parts.reduce((offset, part) => (data.set(part, offset), offset + part.length), 0);
    const found = jpegInside(data);
    if (found && found.length > (jpeg?.length || 0)) jpeg = found;
  }
  return jpeg && width && height ? { jpeg, width, height, orientation } : null;
}

// Nhận ra cùng một ảnh ở tệp tạm, tệp đã đổi tên và lúc nhận ảnh gốc. Không có ảnh xem nhanh: "".
export function previewKey(bytes) {
  const found = findPreview(bytes.subarray(0, HEAD_BYTES));
  return found ? keyOf(found.jpeg) : "";
}
function keyOf(jpeg) {
  let hash = 0x811c9dc5;
  for (const byte of jpeg) hash = Math.imul(hash ^ byte, 0x01000193);
  return `quick-${jpeg.length}-${(hash >>> 0).toString(16)}`;
}

// Vùng ảnh thật trong ảnh xem nhanh (bỏ dải đen; lùi thêm 1 điểm ở mép sát dải đen).
export function previewCrop(preview, photo) {
  const scale = Math.min(preview.width / photo.width, preview.height / photo.height);
  const side = (whole, size) => {
    const used = size * scale, gap = (whole - used) / 2;
    return gap >= 1 ? [gap + 1, used - 2] : [0, whole];
  };
  const [x, w] = side(preview.width, photo.width), [y, h] = side(preview.height, photo.height);
  return { x, y, w, h };
}

// Ma trận xoay / lật theo EXIF cho ảnh rộng w, cao h (chưa xoay).
const TURNS = {
  2: (w) => [-1, 0, 0, 1, w, 0], 3: (w, h) => [-1, 0, 0, -1, w, h], 4: (w, h) => [1, 0, 0, -1, 0, h],
  5: () => [0, 1, 1, 0, 0, 0], 6: (w, h) => [0, 1, -1, 0, h, 0], 7: (w, h) => [0, -1, -1, 0, h, w], 8: (w) => [0, -1, 1, 0, 0, w],
};

// Ảnh xem nhanh đứng đúng chiều, bỏ dải đen, lật như soi gương khi cần (giống ảnh xem trước 1600 px):
// { key, image }. Không có: null. Tệp chưa đủ phần đầu: undefined.
export async function quickPreview(file, mirrored) {
  const found = findPreview(new Uint8Array(await file.slice(0, HEAD_BYTES).arrayBuffer()));
  if (!found) return found;
  const bitmap = await createImageBitmap(new Blob([found.jpeg], { type: "image/jpeg" }));
  let canvas;
  try {
    const crop = previewCrop(bitmap, found);
    const w = Math.round(crop.w), h = Math.round((w * found.height) / found.width), turned = found.orientation >= 5;
    const size = [turned ? h : w, turned ? w : h];
    canvas = typeof OffscreenCanvas === "function" ? new OffscreenCanvas(...size) : createImageCanvas(...size);
    const ctx = canvas.getContext("2d");
    if (mirrored) ctx.setTransform(-1, 0, 0, 1, canvas.width, 0);
    if (TURNS[found.orientation]) ctx.transform(...TURNS[found.orientation](w, h));
    ctx.drawImage(bitmap, crop.x, crop.y, crop.w, crop.h, 0, 0, w, h);
    const image = canvas.convertToBlob ? await canvas.convertToBlob({ type: "image/jpeg", quality: 0.92 })
      : await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.92));
    return image && { key: keyOf(found.jpeg), image };
  } finally {
    bitmap.close();
  }
}
