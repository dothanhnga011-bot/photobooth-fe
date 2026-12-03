// Ảnh xem nhanh nhúng trong tệp của máy Fujifilm, và danh sách ảnh đang về của màn chụp.
import assert from "node:assert/strict";
import { test } from "node:test";
import { addQuick, addSharp, dropArrival, settleArrivals, shotsOnScreen } from "../src/kiosk/arrivals.js";
import { findPreview, HEAD_BYTES, previewCrop, previewKey } from "../src/kiosk/embedded-preview.js";
import { joinBytes, withEmbeddedPreview } from "./camera-jpeg.js";

// Vừa đủ cấu trúc: SOI, SOF0 6240 × 4160, SOS, dữ liệu, EOI.
const photo = (size = 300_000) => joinBytes(
  [0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, 0x10, 0x40, 0x18, 0x60, 3, 1, 0x21, 0, 2, 0x11, 1, 3, 0x11, 1, 0xff, 0xda, 0, 8, 1, 1, 0, 0, 63, 0],
  new Uint8Array(size).fill(7), [0xff, 0xd9]);
const preview = (seed, size = 30_000) => joinBytes([0xff, 0xd8, 0xff, 0xdb], new Uint8Array(size).fill(seed), [0xff, 0xd9]);

test("the embedded preview is found, whole, with the photo's size and orientation", () => {
  for (const parts of [1, 3]) {
    const found = findPreview(withEmbeddedPreview(photo(), preview(9), { orientation: 8, parts }));
    assert.deepEqual([found.width, found.height, found.orientation], [6240, 4160, 8]);
    assert.deepEqual(found.jpeg, preview(9), `${parts} segment(s)`);
  }
});

test("an unfinished start of the file says look again; a file without a preview says never", () => {
  const whole = withEmbeddedPreview(photo(), preview(9));
  const head = whole.findIndex((byte, i) => byte === 0xff && whole[i + 1] === 0xda && i > 30_000);
  for (const length of [0, 3, 100, 5000, head]) assert.equal(findPreview(whole.subarray(0, length)), undefined, `${length} bytes`);
  assert.ok(findPreview(whole.subarray(0, head + 10)), "the picture data itself is not needed");
  const reserved = new Uint8Array(400_000);
  assert.equal(findPreview(reserved), undefined, "space reserved, nothing written yet");
  reserved.set(whole.subarray(0, 8000));
  assert.equal(findPreview(reserved), undefined, "only part of the preview written");
  assert.equal(findPreview(photo()), null);
  assert.equal(findPreview(new Uint8Array(50).fill(65)), null, "not a JPEG");
  // Đoạn đầu dài bất thường: không tìm mãi.
  const long = joinBytes([0xff, 0xd8], ...Array.from({ length: 5 }, () => joinBytes([0xff, 0xe1, 0xff, 0xff], new Uint8Array(65_533))));
  assert.equal(findPreview(long.subarray(0, HEAD_BYTES)), null);
});

test("the same photo has the same key from a partial, a renamed or the whole file", () => {
  const whole = withEmbeddedPreview(photo(), preview(9));
  assert.match(previewKey(whole), /^quick-/);
  assert.equal(previewKey(whole.subarray(0, 40_000)), previewKey(whole));
  assert.notEqual(previewKey(withEmbeddedPreview(photo(), preview(8))), previewKey(whole));
  assert.equal(previewKey(photo()), "");
});

test("black bars around the embedded preview are cut off", () => {
  const bars = previewCrop({ width: 640, height: 480 }, { width: 6240, height: 4160 });
  assert.equal(bars.x, 0);
  assert.equal(bars.w, 640);
  assert.ok(bars.y > 27 && bars.y < 28.5 && bars.h > 424 && bars.h < 425, JSON.stringify(bars));
  const sides = previewCrop({ width: 640, height: 480 }, { width: 4160, height: 4160 });
  assert.deepEqual([sides.y, sides.h], [0, 480]);
  assert.ok(sides.x > 80 && sides.w < 480);
  assert.deepEqual(previewCrop({ width: 640, height: 480 }, { width: 4000, height: 3000 }), { x: 0, y: 0, w: 640, h: 480 });
});

test("photos appear in shooting order: quick first, then sharp, then saved, without losing the newest", () => {
  const saved = [{ key: "a", preview: "a-1600" }];
  let list = addQuick([], { key: "qb", quick: "b-quick" });
  list = addQuick(list, { key: "qc", quick: "c-quick" });
  assert.equal(addQuick(list, { key: "qc", quick: "again" }), list, "one photo is added once");
  let screen = shotsOnScreen(saved, list);
  assert.deepEqual(screen.shots.map((s) => s.preview), ["a-1600", "b-quick", "c-quick"]);
  assert.deepEqual([screen.latest.preview, screen.waiting, screen.rough], ["c-quick", 2, true]);
  // Tấm b nét xong sau khi c đã hiện: ô lớn vẫn là c.
  list = addSharp(list, { key: "qb", id: "b", image: "b-1600", mirrored: false });
  assert.equal(shotsOnScreen(saved, list).latest.preview, "c-quick");
  saved.push({ key: "b", preview: "b-1600" });
  list = settleArrivals(list, new Set(["a", "b"]));
  assert.deepEqual(list.map((a) => a.key), ["qc"]);
  list = addSharp(list, { key: "qc", id: "c", image: "c-1600", mirrored: false });
  assert.equal(list.length, 1);
  assert.deepEqual([shotsOnScreen(saved, list).latest.preview, shotsOnScreen(saved, list).rough], ["c-1600", false]);
  saved.push({ key: "c", preview: "c-1600" });
  assert.equal(settleArrivals(list, new Set(["a", "b", "c"])), list, "the newest stays as it is until another photo comes");
  screen = shotsOnScreen(saved, list);
  assert.deepEqual([screen.shots.length, screen.latest.preview, screen.waiting], [3, "c-1600", 0]);
  assert.equal(shotsOnScreen(saved, []).latest.preview, "c-1600");
  assert.equal(shotsOnScreen([], []).latest, undefined);
});

test("a camera without a preview shows its original mirrored; a failed or abandoned photo leaves the screen", () => {
  const list = addSharp([], { key: "x", id: "x", image: "original", mirrored: true });
  const screen = shotsOnScreen([], list);
  assert.deepEqual([screen.latest.preview, screen.latest.flip, screen.shots[0].flip], ["original", true, true]);
  assert.deepEqual(dropArrival(list, "x"), []);
  assert.equal(dropArrival(list, "y"), list);
  const abandoned = addQuick([], { key: "q", quick: "quick" });
  assert.equal(settleArrivals(abandoned, new Set()), abandoned, "still arriving");
  assert.deepEqual(settleArrivals(abandoned, new Set(), false), []);
});
