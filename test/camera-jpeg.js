// Tệp JPEG giống của máy Fujifilm cho kiểm thử (chạy được cả trong Node lẫn trình duyệt): chèn đoạn EXIF có hướng ảnh và
// ảnh xem nhanh (FlashPix, APP2 "FPXR") vào sau SOI. parts: chia ảnh xem nhanh thành mấy đoạn.
const ascii = (text) => [...text].map((c) => c.charCodeAt(0));
const be16 = (n) => [(n >> 8) & 255, n & 255];
const be32 = (n) => [...be16(n >>> 16), ...be16(n & 0xffff)];
const segment = (marker, body) => {
  const bytes = new Uint8Array(body.length + 4);
  bytes.set([0xff, marker, ...be16(body.length + 2)]);
  bytes.set(body, 4);
  return bytes;
};
export const joinBytes = (...parts) => {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  parts.reduce((at, part) => (out.set(part, at), at + part.length), 0);
  return out;
};

export function withEmbeddedPreview(jpeg, preview, { orientation = 1, parts = 1 } = {}) {
  const exif = segment(0xe1, [...ascii("Exif"), 0, 0, ...ascii("MM"), 0, 42, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, orientation, 0, 0, 0, 0, 0, 0]);
  // Máy thật: 47 byte đầu luồng, rồi ảnh JPEG, rồi vài byte đệm.
  const stream = joinBytes(new Uint8Array(47), preview, new Uint8Array(31));
  const list = segment(0xe2, [...ascii("FPXR"), 0, 0, 1, 0, 1, ...be32(stream.length), 0]);
  const data = [], size = Math.ceil(stream.length / parts);
  for (let at = 0; at < stream.length; at += size)
    data.push(segment(0xe2, joinBytes([...ascii("FPXR"), 0, 0, 2, ...be16(0), ...be32(at)], stream.subarray(at, at + size))));
  return joinBytes(jpeg.subarray(0, 2), exif, list, ...data, jpeg.subarray(2));
}
