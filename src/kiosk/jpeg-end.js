// Biết ngay một tệp JPEG máy ảnh đã ghi xong, thay vì đợi thấy cùng kích thước ở hai lần quét (300–600 ms): ảnh
// JPEG luôn kết thúc bằng FF D9, còn giữa dữ liệu ảnh thì FF không bao giờ đứng trước D9.
const TAIL_BYTES = 65536;
const SIGNATURE_BYTES = 4096;
// Dưới cỡ này có thể mới ghi tới ảnh thu nhỏ nằm ở đầu tệp (cũng kết thúc bằng FF D9): không kết luận sớm.
const MIN_CAMERA_JPEG = 200_000;

// Vị trí ngay sau FF D9 cuối cùng (bỏ phần đệm 00 / FF một số máy thêm ở cuối tệp), -1 nếu ảnh chưa hết.
export function jpegEnd(bytes) {
  let end = bytes.length;
  while (end > 2 && (bytes[end - 1] === 0 || bytes[end - 1] === 0xff)) end--;
  return end >= 2 && bytes[end - 2] === 0xff && bytes[end - 1] === 0xd9 ? end : -1;
}

const read = async (file, from, to) => new Uint8Array(await file.slice(from, to).arrayBuffer());

// Đủ lớn để phần cuối cho biết ảnh đã xong hay chưa (ảnh X-S10 / X-T3 luôn kết thúc đúng bằng FF D9).
export const hasReadableEnd = (file) => typeof file.slice === "function" && file.size >= MIN_CAMERA_JPEG;

// Tệp đã ghi xong: { end, bytes } — vài KB cuối của ảnh, để nhận ra chính ảnh đó về sau. Chưa xong: null.
export async function finishedJpeg(file) {
  if (!hasReadableEnd(file)) return null;
  const from = file.size - Math.min(TAIL_BYTES, file.size);
  const tail = await read(file, from, file.size);
  const end = jpegEnd(tail);
  if (end < 0) return null;
  return { end: from + end, bytes: tail.slice(Math.max(0, end - SIGNATURE_BYTES), end) };
}

const sameBytes = (a, b) => a.length === b.length && a.every((byte, i) => byte === b[i]);
// Hai tệp là cùng một ảnh (tệp tạm vừa đổi tên).
export const sameSignature = (a, b) => Boolean(a && b) && a.end === b.end && sameBytes(a.bytes, b.bytes);

// Phần mềm máy ảnh có thể đổi giờ tệp hoặc nối thêm dữ liệu sau khi ghi xong ảnh: vẫn là ảnh đã nhận, không phải
// ảnh mới ghi đè cùng tên.
export async function sameJpeg(file, signature) {
  if (!signature || file.size < signature.end) return false;
  return sameBytes(await read(file, signature.end - signature.bytes.length, signature.end), signature.bytes);
}
