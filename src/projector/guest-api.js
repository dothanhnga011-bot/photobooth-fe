import { getApiUrl } from "../api.js";

// Gửi một ảnh bằng XMLHttpRequest để có tiến trình tải lên. Lỗi mạng → error.retry = true (ảnh vẫn còn trên máy,
// bấm "Thử lại" gửi tiếp, cùng uploadId nên máy chủ không tạo ảnh trùng).
export function uploadPhoto(blob, { session, uploadId, onProgress, signal }) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const fail = (message, retry = true) => reject(Object.assign(new Error(message), { retry }));
    xhr.open("POST", getApiUrl("/api/projector/photos"));
    xhr.timeout = 180_000;
    xhr.setRequestHeader("Content-Type", "image/jpeg");
    xhr.setRequestHeader("X-Projector-Session", session);
    xhr.setRequestHeader("X-Upload-Id", uploadId);
    xhr.upload.onprogress = (event) => event.lengthComputable && onProgress?.(event.loaded / event.total);
    xhr.onload = () => {
      let data = null;
      try { data = JSON.parse(xhr.responseText); } catch { /* không phải JSON */ }
      if (xhr.status >= 200 && xhr.status < 300 && data?.id) return resolve(data);
      if (xhr.status === 413) return fail("Ảnh quá lớn, vui lòng chọn ảnh khác.", false);
      if (xhr.status === 415 || xhr.status === 400) return fail(data?.message || "Ảnh này không gửi được.", false);
      if (xhr.status === 429) return fail(data?.message || "Bạn gửi hơi nhanh, vui lòng đợi một chút rồi thử lại.");
      fail(xhr.status >= 500 || xhr.status === 0
        ? "Máy chủ đang bận. Ảnh vẫn còn trên máy, bạn bấm “Thử lại” nhé."
        : data?.message || "Chưa gửi được ảnh. Bạn bấm “Thử lại” nhé.");
    };
    const network = () => fail("Mất kết nối mạng. Ảnh vẫn còn trên máy, bạn bấm “Thử lại” khi có mạng nhé.");
    xhr.onerror = network;
    xhr.ontimeout = network;
    xhr.onabort = () => reject(Object.assign(new Error("Đã dừng gửi."), { aborted: true }));
    signal?.addEventListener("abort", () => xhr.abort(), { once: true });
    xhr.send(blob);
  });
}

export async function fetchTexts(signal) {
  const response = await fetch(getApiUrl("/api/projector/texts"), { cache: "no-store", signal });
  if (!response.ok) throw new Error("texts");
  return (await response.json()).texts || {};
}

export async function fetchStatus(ids, session, signal) {
  const response = await fetch(getApiUrl(`/api/projector/status?ids=${ids.join(",")}`), {
    headers: { "X-Projector-Session": session },
    cache: "no-store",
    signal,
  });
  if (!response.ok) throw new Error("status");
  return (await response.json()).photos;
}
