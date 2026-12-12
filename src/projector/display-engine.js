import { getApiUrl } from "../api.js";

// Màn hình chiếu: chỉ vẽ ảnh. Máy chủ quyết định ảnh nào đang chiếu; trang này tải ảnh, vẽ đúng độ phân giải thật của
// màn hình (kể cả Retina / 4K), làm nét, chuyển ảnh mờ dần rồi báo máy chủ "đã hiện" (ack) để bắt đầu tính giờ.

// ── Phần thuần tính toán (có kiểm thử) ────────────────────────────────────────────────────
// Bật "phóng to kín màn hình" (mặc định): mọi ảnh phủ kín màn hình, không còn viền đen, cắt bớt phần thừa. Khi phải cắt
// trên/dưới thì cắt đỉnh ít hơn đáy (30/70) để không mất đầu người. Tắt thì ảnh hiện trọn vẹn, căn giữa.
export function fitRect(imageWidth, imageHeight, canvasWidth, canvasHeight, fill = true) {
  const scale = (fill ? Math.max : Math.min)(canvasWidth / imageWidth, canvasHeight / imageHeight);
  const width = imageWidth * scale, height = imageHeight * scale;
  const spare = canvasHeight - height;
  return { x: (canvasWidth - width) / 2, y: spare * (spare < 0 ? 0.3 : 0.5), width, height };
}

export const SHARPNESS = { off: 0, medium: 0.4, strong: 0.8 };

// Kích thước canvas theo điểm ảnh thật (CSS × devicePixelRatio), chặn trần để màn 5K+ không hết bộ nhớ.
export function canvasSize(cssWidth, cssHeight, ratio = 1, maxPixels = 36_000_000) {
  let width = Math.max(1, Math.round(cssWidth * ratio)), height = Math.max(1, Math.round(cssHeight * ratio));
  const pixels = width * height;
  if (pixels > maxPixels) {
    const shrink = Math.sqrt(maxPixels / pixels);
    width = Math.max(1, Math.floor(width * shrink));
    height = Math.max(1, Math.floor(height * shrink));
  }
  return { width, height };
}

// Làm nét bằng nhân chập 3×3 hình chữ thập (không dùng ctx.filter vì Safari hỗ trợ kém):
// mới = cũ + amount × (4·cũ − trên − dưới − trái − phải). Sửa trực tiếp mảng RGBA; bỏ qua viền 1 điểm ảnh.
export function sharpen(data, width, height, amount) {
  if (!(amount > 0) || width < 3 || height < 3) return data;
  const source = new Uint8ClampedArray(data);
  const stride = width * 4;
  for (let y = 1; y < height - 1; y++) {
    let i = y * stride + 4;
    for (let x = 1; x < width - 1; x++, i += 4) {
      for (let channel = 0; channel < 3; channel++) {
        const k = i + channel;
        const edge = 4 * source[k] - source[k - 4] - source[k + 4] - source[k - stride] - source[k + stride];
        data[k] = source[k] + amount * edge;
      }
    }
  }
  return data;
}

// ── Vẽ lên canvas ────────────────────────────────────────────────────────────────────────
// Thu nhỏ từng bước một nửa khi ảnh lớn hơn đích nhiều lần: giữ chi tiết tốt hơn một lần thu nhỏ mạnh.
function drawScaled(context, image, rect) {
  let source = image, width = image.width, height = image.height;
  const temporaries = [];
  while (width / 2 >= rect.width && height / 2 >= rect.height) {
    const step = document.createElement("canvas");
    width = Math.max(1, Math.floor(width / 2));
    height = Math.max(1, Math.floor(height / 2));
    step.width = width;
    step.height = height;
    const stepContext = step.getContext("2d");
    stepContext.imageSmoothingQuality = "high";
    stepContext.drawImage(source, 0, 0, width, height);
    temporaries.push(step);
    source = step;
  }
  context.drawImage(source, rect.x, rect.y, rect.width, rect.height);
  for (const step of temporaries) step.width = step.height = 0;
}

export function renderPhoto(image, canvas, { fillPortrait, sharpness }, size) {
  canvas.width = size.width;
  canvas.height = size.height;
  // willReadFrequently: mỗi lần vẽ đều đọc lại điểm ảnh để làm nét, nên giữ canvas trong bộ nhớ CPU (không đọc ngược từ GPU).
  const context = canvas.getContext("2d", { willReadFrequently: true });
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  context.fillStyle = "#000";
  context.fillRect(0, 0, size.width, size.height);
  const rect = fitRect(image.width, image.height, size.width, size.height, fillPortrait);
  drawScaled(context, image, rect);
  const amount = SHARPNESS[sharpness] ?? 0;
  if (amount > 0) {
    // Chỉ làm nét vùng có ảnh (phần đen hai bên không cần).
    const x = Math.max(0, Math.floor(rect.x)), y = Math.max(0, Math.floor(rect.y));
    const w = Math.min(size.width - x, Math.ceil(rect.width)), h = Math.min(size.height - y, Math.ceil(rect.height));
    if (w > 2 && h > 2) {
      const pixels = context.getImageData(x, y, w, h);
      sharpen(pixels.data, w, h, amount);
      context.putImageData(pixels, x, y);
    }
  }
}

// ── Bộ điều khiển màn hình chiếu ──────────────────────────────────────────────────────
const FADE_MS = 1200;
const POLL_MS = 4000;

export function startDisplay(root, key) {
  const base = getApiUrl(`/api/projector/display/${encodeURIComponent(key)}`);
  const layers = [document.createElement("canvas"), document.createElement("canvas")];
  layers.forEach((canvas) => { canvas.style.transition = "none"; root.appendChild(canvas); });
  const hideTimers = [null, null];
  const cache = new Map(); // mã ảnh → Promise<ImageBitmap>
  let stopped = false, running = false, again = false;
  let active = -1, shownId = null, ackedSeq = null, bitmap = null, settings = null, backgroundKey = "";

  const sizeNow = () => canvasSize(root.clientWidth || window.innerWidth, root.clientHeight || window.innerHeight, window.devicePixelRatio || 1);

  function applyBackground(next) {
    root.style.backgroundColor = next.bgColor || "#000000";
    const wanted = next.hasBackground ? `${base}/background?v=${next.bgVersion}` : "";
    if (wanted !== backgroundKey) {
      backgroundKey = wanted;
      root.style.backgroundImage = wanted ? `url("${wanted}")` : "none";
    }
  }

  async function fetchJson(path, init) {
    const response = await fetch(`${base}${path}`, { cache: "no-store", ...init });
    if (!response.ok) throw new Error(String(response.status));
    return response.json();
  }

  function load(id) {
    if (!cache.has(id)) {
      const promise = fetch(`${base}/photo/${id}`)
        .then((response) => { if (!response.ok) throw new Error("photo"); return response.blob(); })
        .then((blob) => createImageBitmap(blob));
      promise.catch(() => cache.delete(id));
      cache.set(id, promise);
      // Giữ tối đa 3 ảnh đã giải mã (mỗi ảnh 4K ≈ 33 MB).
      while (cache.size > 3) {
        const oldest = cache.keys().next().value;
        cache.get(oldest).then((old) => old !== bitmap && old.close?.(), () => {});
        cache.delete(oldest);
      }
    }
    return cache.get(id);
  }

  // Ảnh mới hiện đè lên trên ảnh cũ rồi mờ dần vào: không bao giờ có khoảnh khắc màn hình đen.
  function show(image) {
    const next = active === 0 ? 1 : 0;
    const old = active;
    renderPhoto(image, layers[next], settings, sizeNow());
    clearTimeout(hideTimers[next]);
    const canvas = layers[next];
    canvas.style.transition = "none";
    canvas.style.opacity = "0";
    canvas.style.zIndex = "2";
    if (old >= 0) layers[old].style.zIndex = "1";
    void canvas.offsetWidth;
    canvas.style.transition = `opacity ${FADE_MS}ms ease`;
    canvas.style.opacity = "1";
    active = next;
    if (old >= 0) {
      clearTimeout(hideTimers[old]);
      hideTimers[old] = setTimeout(() => {
        if (active !== old) { layers[old].style.transition = "none"; layers[old].style.opacity = "0"; }
      }, FADE_MS + 100);
    }
  }
  function fadeOut() {
    if (active >= 0) {
      layers[active].style.transition = `opacity ${FADE_MS}ms ease`;
      layers[active].style.opacity = "0";
    }
    active = -1;
    bitmap = null;
  }
  // Đổi kích thước cửa sổ / đổi cài đặt phóng to, độ nét: vẽ lại ngay trên canvas đang hiện (không nháy).
  function redraw() {
    if (active >= 0 && bitmap && settings) renderPhoto(bitmap, layers[active], settings, sizeNow());
  }

  async function sync() {
    if (running) { again = true; return; }
    running = true;
    try {
      do {
        again = false;
        await syncOnce();
      } while (again && !stopped);
    } finally {
      running = false;
    }
  }

  async function sendAck(seq) {
    try {
      await fetchJson("/ack", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ seq }) });
      ackedSeq = seq;
    } catch { /* mất mạng: lần hỏi sau gửi lại */ }
  }

  async function syncOnce() {
    let state;
    try {
      state = await fetchJson("/state");
    } catch {
      return; // mất mạng: giữ nguyên ảnh đang chiếu, vòng hỏi sau tự kết nối lại
    }
    if (stopped) return;
    const changed = !settings || settings.fillPortrait !== state.settings.fillPortrait || settings.sharpness !== state.settings.sharpness;
    settings = state.settings;
    applyBackground(settings);
    if (changed) redraw();
    const { current, next } = state;
    if (!current) {
      if (shownId !== null) fadeOut();
      shownId = null;
      ackedSeq = null;
    } else if (current.id !== shownId) {
      let image;
      try {
        image = await load(current.id);
      } catch {
        return; // chưa tải được: giữ ảnh cũ, lần sau thử lại
      }
      if (stopped) return;
      bitmap = image;
      show(image);
      shownId = current.id;
      ackedSeq = null;
      await sendAck(current.seq);
    } else if (ackedSeq !== current.seq) {
      await sendAck(current.seq);
    }
    // Tải trước ảnh kế tiếp để chuyển ảnh không phải chờ.
    if (next?.id) load(next.id).catch(() => {});
  }

  // Cập nhật tức thời qua SSE; vòng hỏi định kỳ làm lưới an toàn (mạng chập chờn, trình duyệt cắt kết nối).
  let events = null;
  try {
    events = new EventSource(`${base}/stream`);
    events.addEventListener("state", () => sync());
  } catch { /* trình duyệt không hỗ trợ: chỉ hỏi định kỳ */ }
  const poll = setInterval(sync, POLL_MS);
  const onOnline = () => sync();
  let resizeTimer;
  const onResize = () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(redraw, 200); };
  window.addEventListener("online", onOnline);
  window.addEventListener("resize", onResize);
  sync();

  return function stop() {
    stopped = true;
    events?.close();
    clearInterval(poll);
    clearTimeout(resizeTimer);
    hideTimers.forEach(clearTimeout);
    window.removeEventListener("online", onOnline);
    window.removeEventListener("resize", onResize);
    for (const promise of cache.values()) promise.then((image) => image.close?.(), () => {});
    cache.clear();
    layers.forEach((canvas) => canvas.remove());
  };
}
