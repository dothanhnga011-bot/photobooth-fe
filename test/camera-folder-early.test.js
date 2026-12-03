// Nhận ảnh ngay khi tệp có dấu kết thúc JPEG: không nhận ảnh dở, không nhận trùng, hỏng thì quay về cách cũ.
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { finishedJpeg, jpegEnd, sameJpeg, sameSignature } from "../src/kiosk/jpeg-end.js";
import { cameraPhotoIds } from "../src/kiosk/photo.js";
import { watchCameraFolder } from "../src/kiosk/watch-camera-folder.js";

const SIZE = 300_000;
// Dữ liệu như phần nén của JPEG: không có FF, kết thúc bằng FF D9.
const photo = (seed, size = SIZE) => {
  const bytes = new Uint8Array(size);
  for (let i = 0, n = seed * 7919 + 1; i < size; i++) { n = (n * 1103515245 + 12345) & 0x7fffffff; bytes[i] = 1 + (n >> 8) % 250; }
  bytes.set([0xff, 0xd8]); bytes.set([0xff, 0xd9], size - 2);
  return bytes;
};
const join = (...parts) => new Uint8Array(Buffer.concat(parts));
const file = (bytes, name = "a.jpg", lastModified = 1000) => new File([bytes], name, { lastModified });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check, message, ms = 4000) {
  const end = Date.now() + ms;
  while (!check()) { assert.ok(Date.now() < end, message); await sleep(5); }
}

const stops = [];
afterEach(() => { for (const stop of stops.splice(0)) stop(); delete globalThis.FileSystemObserver; });

// Thư mục giả: tệp đổi sau khi đã mở thì bản đã mở không đọc được nữa (như Chrome trên Windows).
async function booth({ onPhoto = () => true, onPeek, observer = true, initial = [] } = {}) {
  const files = new Map(initial), taken = [], reports = [];
  let notify = null;
  const handle = (name) => ({ kind: "file", name, getFile: async () => {
    if (!files.has(name)) throw new DOMException("gone", "NotFoundError");
    return files.get(name);
  } });
  if (observer) globalThis.FileSystemObserver = class {
    constructor(callback) { this.callback = callback; }
    async observe() { notify = (records) => this.callback(records, this); }
    disconnect() { notify = null; }
  };
  const folder = { name: "camera", async *entries() { for (const name of [...files.keys()]) yield [name, handle(name)]; } };
  const now = Date.now();
  const stop = watchCameraFolder({ folder,
    booking: { captureStartedAt: new Date(now - 500), captureEndsAt: new Date(now + 60000) },
    onPhoto: async (opened, path, options) => {
      const saved = await onPhoto(opened, path, options);
      if (saved) taken.push({ path, size: opened.size, early: options.early, at: Date.now() });
      return saved;
    },
    onPeek, notifyOnce: () => {}, onScanSuccess: () => {}, onScan: (info, writing) => reports.push({ ...info, writing }),
  });
  stops.push(stop);
  await until(() => reports.length, "first scan");
  return { files, taken, reports, stop,
    write(name, bytes, at = Date.now(), type = "modified") {
      files.set(name, file(bytes, name, at));
      notify?.([{ type, changedHandle: handle(name), relativePathComponents: [name] }]);
    },
    rename(from, to) {
      const old = files.get(from); files.delete(from);
      files.set(to, new File([old], to, { lastModified: old.lastModified }));
      notify?.([{ type: "moved", changedHandle: handle(to), relativePathComponents: [to], relativePathMovedFrom: [from] }]);
    },
    remove(name) {
      files.delete(name);
      notify?.([{ type: "disappeared", changedHandle: null, relativePathComponents: [name] }]);
    },
  };
}

test("the JPEG end marker is found behind camera padding and never in a partial file", async () => {
  const whole = photo(1);
  assert.equal(jpegEnd(whole), SIZE);
  assert.equal(jpegEnd(join(whole, new Uint8Array(900), new Uint8Array(3).fill(0xff))), SIZE);
  assert.equal(jpegEnd(whole.slice(0, -1)), -1);
  assert.equal(jpegEnd(whole.slice(0, 200_000)), -1);
  assert.equal(jpegEnd(new Uint8Array(0)), -1);
  assert.equal(jpegEnd(new Uint8Array(5000)), -1, "a pre-allocated empty file is not a photo");
  assert.equal((await finishedJpeg(file(whole))).end, SIZE);
  assert.equal((await finishedJpeg(file(join(whole, new Uint8Array(2048))))).end, SIZE);
  assert.equal(await finishedJpeg(file(whole.slice(0, 250_000))), null);
  assert.equal(await finishedJpeg(file(photo(1, 60_000))), null, "could still be the embedded thumbnail at the start");
  // Tệp được cấp sẵn đủ cỡ rồi mới ghi dần: phần chưa ghi là số 0.
  assert.equal(await finishedJpeg(file(join(whole.slice(0, 250_000), new Uint8Array(50_000)))), null);
});

test("a photo is recognised after its time, its name or its tail changes; another photo is not", async () => {
  const one = photo(1), signature = await finishedJpeg(file(one));
  assert.equal(await sameJpeg(file(one, "a.jpg", 9), signature), true);
  assert.equal(await sameJpeg(file(join(one, photo(5, 4000))), signature), true);
  assert.equal(await sameJpeg(file(photo(2)), signature), false, "same size, other image");
  assert.equal(await sameJpeg(file(one.slice(0, 250_000)), signature), false);
  assert.equal(sameSignature(signature, await finishedJpeg(file(photo(2)))), false);
  assert.equal(sameSignature(null, signature), false);
  const ids = await cameraPhotoIds(file(one, "a.jpg", 1), "a.jpg");
  assert.equal(ids.length, 2);
  assert.ok(ids.every((id) => /^camera-[0-9a-f]{40}$/.test(id)));
  assert.equal((await cameraPhotoIds(file(one, "b.jpg", 99), "b.jpg"))[0], ids[0], "stored ID survives a new time or name");
  assert.notEqual((await cameraPhotoIds(file(photo(2), "a.jpg", 1), "a.jpg"))[0], ids[0], "reused filename is a new photo");
  // Tệp nhỏ / chưa rõ phần cuối: như trước, theo tên + kích thước + giờ.
  const small = await cameraPhotoIds(file(new Uint8Array(100), "c.jpg", 1), "c.jpg");
  assert.equal(small.length, 1);
  assert.notEqual((await cameraPhotoIds(file(new Uint8Array(100), "c.jpg", 2), "c.jpg"))[0], small[0]);
});

test("a finished file is taken the moment the browser reports it; a file still being written is not", async () => {
  const b = await booth();
  const bytes = photo(1);
  b.write("one.jpg", bytes.slice(0, 120_000), 1, "appeared");
  await sleep(20);
  b.write("one.jpg", bytes.slice(0, 260_000), 2);
  await sleep(40);
  assert.deepEqual(b.taken, []);
  assert.equal(b.reports.at(-1).writing, 1, "the booth already knows a photo is arriving");
  const written = Date.now();
  b.write("one.jpg", bytes, 3);
  await until(() => b.taken.length, "taken");
  assert.ok(b.taken[0].at - written < 200, `taken ${b.taken[0].at - written} ms after the last byte`);
  assert.equal(b.taken[0].early, true);
  await sleep(700);
  assert.equal(b.taken.length, 1);
  assert.equal(b.reports.at(-1).writing, 0);
});

test("without FileSystemObserver one scan is enough for a finished file", async () => {
  const b = await booth({ observer: false });
  b.write("one.jpg", photo(1));
  await until(() => b.taken.length, "taken");
  assert.equal(b.taken[0].early, true);
});

test("a file without an end marker still arrives by standing still, as before", async () => {
  const b = await booth();
  const started = Date.now();
  b.write("odd.jpg", photo(1).slice(0, 250_000));
  await until(() => b.taken.length, "taken");
  assert.equal(b.taken[0].early, false);
  assert.ok(b.taken[0].at - started >= 250);
});

test("a pause in the middle of writing is not taken for a finished photo", async () => {
  const tries = [];
  const b = await booth({ onPhoto: async (opened) => { tries.push(opened.size); return opened.size === SIZE; } });
  const bytes = photo(1);
  b.write("slow.jpg", bytes.slice(0, 220_000));
  await sleep(900);
  assert.deepEqual(tries, [], "half a photo is never decoded: no error in front of the guest");
  b.write("slow.jpg", bytes);
  await until(() => b.taken.length, "taken");
  assert.deepEqual(tries, [SIZE]);
});

test("the quick look runs on a file that is still being written, again only while its start is incomplete", async () => {
  const looks = [];
  const b = await booth({ onPeek: async (opened) => { looks.push(opened.size); return opened.size >= 150_000; } });
  const bytes = photo(1);
  b.write("one.jpg", bytes.slice(0, 50_000));
  await sleep(30);
  b.write("one.jpg", bytes.slice(0, 150_000));
  await sleep(30);
  b.write("one.jpg", bytes.slice(0, 250_000));
  await sleep(30);
  b.write("one.jpg", bytes);
  await until(() => b.taken.length, "taken");
  await sleep(700);
  assert.deepEqual(looks, [50_000, 150_000]);
  b.write("one.jpg", photo(2));
  await until(() => b.taken.length === 2, "a new photo under the same name");
  assert.deepEqual(looks, [50_000, 150_000, SIZE], "a reused filename is looked at again");
  const old = await booth({ initial: [["old.jpg", file(bytes, "old.jpg", Date.now() - 600_000)]], onPeek: async () => { looks.push("old"); return true; } });
  await sleep(400);
  assert.ok(!looks.includes("old"), "earlier guests' photos are never shown");
  old.stop();
});

test("new file time or data appended after the image never imports the photo twice", async () => {
  const b = await booth();
  const bytes = photo(1);
  b.write("one.jpg", bytes, 1000);
  await until(() => b.taken.length, "taken");
  b.write("one.jpg", bytes, 5000);
  await sleep(50);
  b.write("one.jpg", join(bytes, photo(9, 5000)), 6000);
  await sleep(1500);
  assert.equal(b.taken.length, 1);
  // Cùng tên nhưng là ảnh khác (máy ảnh dùng lại tên): phải nhận.
  b.write("one.jpg", photo(2), 7000);
  await until(() => b.taken.length === 2, "a new photo under the same name");
});

test("a temporary file renamed after it was taken is one photo", async () => {
  const b = await booth();
  b.write("tmp.jpg", photo(1));
  await until(() => b.taken.length, "taken");
  b.rename("tmp.jpg", "DSCF0001.JPG");
  await sleep(1500);
  assert.deepEqual(b.taken.map((x) => x.path), ["tmp.jpg"]);
  assert.equal(b.reports.at(-1).writing, 0);
});

test("a temporary file renamed while it is being read is taken once, under its new name", async () => {
  let b, calls = 0;
  b = await booth({ onPhoto: async () => {
    if (++calls > 1) return true;
    b.rename("tmp.jpg", "DSCF0001.JPG");
    await sleep(30);
    return false;
  } });
  b.write("tmp.jpg", photo(1));
  await until(() => b.taken.length, "taken");
  await sleep(1500);
  assert.deepEqual(b.taken.map((x) => x.path), ["DSCF0001.JPG"]);
  assert.equal(b.reports.at(-1).writing, 0);
});

test("an early read that fails is retried at once, then by the patient way", async () => {
  const tries = [];
  const b = await booth({ onPhoto: async (_, path, { early }) => { tries.push({ early, at: Date.now() }); return tries.length > 2; } });
  b.write("one.jpg", photo(1));
  await until(() => b.taken.length, "taken");
  assert.deepEqual(tries.map((x) => x.early), [true, true, false]);
  assert.ok(tries[1].at - tries[0].at < 200, "second try does not wait for the next scan");
  await sleep(1200);
  assert.equal(tries.length, 3);
});

test("an unfinished file that disappears does not keep the booth waiting", async () => {
  const b = await booth();
  b.write("tmp.jpg", photo(1).slice(0, 210_000));
  await until(() => b.reports.at(-1).writing === 1, "arriving");
  b.remove("tmp.jpg");
  await until(() => b.reports.at(-1).writing === 0, "forgotten");
  const c = await booth({ observer: false });
  c.write("tmp.jpg", photo(1).slice(0, 210_000));
  await until(() => c.reports.at(-1).writing === 1, "arriving (scan only)");
  c.remove("tmp.jpg");
  await until(() => c.reports.at(-1).writing === 0, "forgotten (scan only)");
  assert.deepEqual([...b.taken, ...c.taken], []);
});

test("ten quick shots all arrive, once each and in order", async () => {
  const b = await booth({ onPhoto: async () => { await sleep(25); return true; } });
  const names = Array.from({ length: 10 }, (_, i) => `DSCF${1000 + i}.JPG`);
  for (const [i, name] of names.entries()) { b.write(name, photo(i + 1, SIZE + i)); await sleep(8); }
  await until(() => b.taken.length >= 10, "all taken");
  await sleep(700);
  assert.deepEqual(b.taken.map((x) => x.path), names);
});

test("photos of earlier guests in the folder stay out", async () => {
  const b = await booth({ initial: [["old.jpg", file(photo(1), "old.jpg", Date.now() - 600_000)]] });
  await sleep(700);
  assert.deepEqual(b.taken, []);
  b.write("new.jpg", photo(2));
  await until(() => b.taken.length, "taken");
  assert.deepEqual(b.taken.map((x) => x.path), ["new.jpg"]);
});
