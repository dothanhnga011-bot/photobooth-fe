import assert from "node:assert/strict";
import { test } from "node:test";
import { canvasSize, fitRect, sharpen } from "../src/projector/display-engine.js";
import { fitWithin, guestSession, isHeic, summarize } from "../src/projector/photo-prep.js";
import { guestText } from "../src/projector/texts.js";

const near = (a, b, message) => assert.ok(Math.abs(a - b) < 0.001, `${message}: ${a} ≠ ${b}`);

const covers = (r, w, h) => r.x <= 0.001 && r.y <= 0.001 && r.x + r.width >= w - 0.001 && r.y + r.height >= h - 0.001;

test("mọi ảnh phủ kín màn hình, giữ tỉ lệ, không viền đen", () => {
  for (const [w, h] of [[4000, 3000], [2100, 900], [1920, 1080], [3000, 4000], [2000, 2000]]) {
    for (const [cw, ch] of [[1920, 1080], [1080, 1920]]) {
      const r = fitRect(w, h, cw, ch);
      assert.ok(covers(r, cw, ch), `${w}×${h} trên ${cw}×${ch} còn viền`);
      near(r.width / r.height, w / h, "giữ tỉ lệ");
    }
  }
});

test("phải cắt trên dưới thì giữ phần đầu nhiều hơn, hai bên cắt đều", () => {
  const portrait = fitRect(3000, 4000, 1920, 1080);
  near(portrait.y, (1080 - portrait.height) * 0.3, "cắt đỉnh ít hơn đáy");
  const wide = fitRect(2100, 900, 1920, 1080);
  near(wide.x, (1920 - wide.width) / 2, "căn giữa hai bên");
});

test("tắt \"Phóng to ảnh\" thì ảnh hiện trọn vẹn, căn giữa", () => {
  const r = fitRect(3000, 4000, 1920, 1080, false);
  near(r.height, 1080, "vừa chiều cao");
  near(r.x, (1920 - r.width) / 2, "căn giữa");
  const landscape = fitRect(4000, 3000, 1920, 1080, false);
  assert.ok(landscape.x > 0 && landscape.y === 0);
});

test("canvas vẽ đúng độ phân giải thật của màn hình (Retina / 4K) và có trần bộ nhớ", () => {
  assert.deepEqual(canvasSize(1920, 1080, 1), { width: 1920, height: 1080 });
  assert.deepEqual(canvasSize(1440, 900, 2), { width: 2880, height: 1800 });
  assert.deepEqual(canvasSize(1920, 1080, 2), { width: 3840, height: 2160 });
  const huge = canvasSize(7680, 4320, 2);
  assert.ok(huge.width * huge.height <= 36_000_000);
  near(huge.width / huge.height, 16 / 9, "giữ tỉ lệ khi thu trần");
});

test("làm nét: vùng phẳng giữ nguyên, vùng có cạnh được tăng tương phản, Tắt không đổi gì", () => {
  const width = 8, height = 8;
  const flat = new Uint8ClampedArray(width * height * 4).fill(120);
  const before = new Uint8ClampedArray(flat);
  sharpen(flat, width, height, 0.8);
  assert.deepEqual(flat, before, "vùng phẳng không đổi");
  // Cạnh dọc: nửa trái 100, nửa phải 160.
  const edge = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = (y * width + x) * 4;
    edge[i] = edge[i + 1] = edge[i + 2] = x < 4 ? 100 : 160;
    edge[i + 3] = 255;
  }
  const original = new Uint8ClampedArray(edge);
  sharpen(edge, width, height, 0.4);
  const at = (data, x, y) => data[(y * width + x) * 4];
  assert.ok(at(edge, 3, 4) < at(original, 3, 4), "bên tối của cạnh tối hơn");
  assert.ok(at(edge, 4, 4) > at(original, 4, 4), "bên sáng của cạnh sáng hơn");
  assert.equal(at(edge, 1, 4), 100, "xa cạnh không đổi");
  assert.equal(edge[3], 255, "kênh trong suốt không đổi");
  const off = new Uint8ClampedArray(original);
  sharpen(off, width, height, 0);
  assert.deepEqual(off, original, "độ nét Tắt không đổi gì");
  // Mạnh hơn thì cạnh rõ hơn.
  const strong = new Uint8ClampedArray(original);
  sharpen(strong, width, height, 0.8);
  assert.ok(at(strong, 4, 4) > at(edge, 4, 4));
});

test("chỉ thu nhỏ khi cạnh dài quá 3840 px, không bao giờ phóng to", () => {
  assert.deepEqual(fitWithin(3840, 2160), { width: 3840, height: 2160 });
  assert.deepEqual(fitWithin(1000, 800), { width: 1000, height: 800 });
  assert.deepEqual(fitWithin(8000, 6000), { width: 3840, height: 2880 });
  assert.deepEqual(fitWithin(3000, 5000), { width: 2304, height: 3840 });
  assert.deepEqual(fitWithin(3841, 100), { width: 3840, height: 100 });
});

test("nhận ra ảnh HEIC theo loại tệp hoặc đuôi tệp (iPhone đôi khi không báo loại)", () => {
  assert.equal(isHeic({ type: "image/heic", name: "a" }), true);
  assert.equal(isHeic({ type: "image/heif", name: "a" }), true);
  assert.equal(isHeic({ type: "", name: "IMG_0001.HEIC" }), true);
  assert.equal(isHeic({ type: "image/jpeg", name: "a.jpg" }), false);
});

test("trạng thái hiển thị cho khách: chờ chiếu → đang được chiếu → cảm ơn", () => {
  assert.equal(summarize([{ state: "waiting", ahead: 2 }, { state: "waiting", ahead: 3 }]).phase, "waiting");
  assert.equal(summarize([{ state: "waiting", ahead: 2 }, { state: "waiting", ahead: 3 }]).ahead, 2);
  assert.equal(summarize([{ state: "shown" }, { state: "showing" }]).phase, "showing");
  assert.equal(summarize([{ state: "shown" }, { state: "waiting", ahead: 0 }]).phase, "waiting");
  assert.equal(summarize([{ state: "shown" }, { state: "shown" }]).phase, "done");
  assert.equal(summarize([{ state: "gone" }]).phase, "done");
});

test("mã phiên của khách ngẫu nhiên, giữ nguyên trong cùng phiên trình duyệt", () => {
  const store = new Map();
  const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
  const first = guestSession(storage);
  assert.match(first, /^[a-f0-9]{32}$/);
  assert.equal(guestSession(storage), first);
  const other = new Map();
  assert.notEqual(guestSession({ getItem: (k) => other.get(k) ?? null, setItem: (k, v) => other.set(k, v) }), first);
});

test("chữ trang khách: ô đã sửa thay chữ mặc định, ô trống giữ mặc định, con số được điền", () => {
  const t = guestText({ title: "Xin chào", choose: "   ", waitingMany: "Còn {count} tấm" });
  assert.equal(t("title"), "Xin chào");
  assert.equal(t("choose"), "Chọn ảnh");
  assert.equal(t("waitingMany", { count: 3 }), "Còn 3 tấm");
});
