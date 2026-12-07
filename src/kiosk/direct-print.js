import { printPackUpload } from '../album/print-upload.js';

export const LOCAL_PRINT_URL = 'http://127.0.0.1:8789';

// No automatic retries or cloud queue fallback: a disconnected response can follow a real print.
export async function checkDirectPrinter({ fetcher = fetch, base = LOCAL_PRINT_URL } = {}) {
  let response;
  try {
    response = await fetcher(`${base}/health`, { signal: AbortSignal.timeout(15000), targetAddressSpace: 'loopback' });
  } catch (cause) {
    if (cause.name === 'TimeoutError') {
      throw new Error('Chương trình in RX1 chưa trả lời. Đợi lệnh đang in kết thúc rồi kiểm tra lại. Nếu vẫn lỗi, mở lại chương trình in trên PC cắm RX1.', { cause });
    }
    const permission = await globalThis.navigator?.permissions?.query({ name: 'loopback-network' }).catch(() => null);
    if (permission?.state === 'denied') {
      throw new Error('Chrome đang chặn kết nối RX1. Bấm biểu tượng bên trái thanh địa chỉ → Cài đặt trang web → cho phép Ứng dụng trên thiết bị, rồi kiểm tra lại.', { cause });
    }
    throw new Error('Chưa kết nối được chương trình in RX1. Mở web trên PC cắm RX1, kiểm tra chương trình in đang chạy và cho phép Ứng dụng trên thiết bị hoặc Mạng cục bộ trong Chrome.', { cause });
  }
  if (!response.ok) throw new Error(`Chương trình in RX1 trả lỗi HTTP ${response.status}. Kiểm tra lại kết nối trên PC cắm RX1.`);
  let health;
  try {
    health = await response.json();
  } catch (cause) {
    throw new Error('Cổng in RX1 trả dữ liệu không hợp lệ. Kiểm tra chương trình in trên PC cắm RX1.', { cause });
  }
  if (health?.directPrint !== 2) {
    throw new Error('Chương trình in này chưa hỗ trợ in trực tiếp RX1. Tải lại “File cài máy in (Windows)” ở Quản lý máy và chạy trên PC cắm RX1.');
  }
  return health;
}

// Ô ảnh trên tờ: "x,y,rộng,cao;…" (tỉ lệ 0–1, tối đa 5 chữ số thập phân) cho header X-Print-Photos.
export const encodePhotoRegions = (photos) =>
  photos.slice(0, 40).map((rect) => rect.map((value) => String(Math.round(value * 1e5) / 1e5)).join(",")).join(";");

export async function sendDirectPrint(job, { fetcher = fetch, base = LOCAL_PRINT_URL } = {}) {
  const health = await checkDirectPrinter({ fetcher, base });
  const upload = printPackUpload(job);
  // Chỉ bộ in mới (báo photoRegions) nhận header này; bộ in cũ chặn header lạ (CORS) nên không gửi.
  if (health.photoRegions && job.photos?.length) upload.headers["X-Print-Photos"] = encodePhotoRegions(job.photos);
  if (upload.body.size > 64 * 1024 * 1024) throw new Error('File in vượt 64 MB. Nhờ nhân viên kiểm tra số bản in.');
  let response;
  try {
    response = await fetcher(`${base}/print`, {
      method: 'POST', body: upload.body,
      targetAddressSpace: 'loopback',
      headers: { ...upload.headers, 'Content-Type': 'application/octet-stream', 'X-Album-Token': job.token },
      signal: AbortSignal.timeout(180000),
    });
  } catch {
    throw new Error('Mất xác nhận in trực tiếp. Kiểm tra khay RX1 trước khi in lại; phần mềm không tự gửi lại để tránh in trùng.');
  }
  const result = await response.json();
  if (!response.ok || !result.sent) throw new Error(result.message || 'RX1 chưa nhận được ảnh. Nhờ nhân viên kiểm tra máy in.');
  return result;
}
