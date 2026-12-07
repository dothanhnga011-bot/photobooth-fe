// Webcam test mode of the kiosk (no Fujifilm camera): isolated API, Chromium's fake camera.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { build } from "vite";
import tailwindcss from "@tailwindcss/vite";
import { chromium } from "../../photobooth-be/node_modules/playwright/index.mjs";

let server, browser, fakeCamera, base;
const fixture = `
  import React from 'react';
  import { createRoot } from 'react-dom/client';
  import { MemoryRouter } from 'react-router-dom';
  import { StudioContext, ToastProvider } from '/src/studio.jsx';
  import { Kiosk } from '/src/kiosk/Kiosk.jsx';
  import { withEmbeddedPreview } from '/test/camera-jpeg.js';
  window.deliverCanonPhoto = async (number, orientation = 1) => {
    const folder = await navigator.storage.getDirectory();
    const file = await folder.getFileHandle('IMG_' + number + '.JPG', { create: true });
    const canvas = document.createElement('canvas'); canvas.width = 1200; canvas.height = 800;
    const ctx = canvas.getContext('2d'); ctx.fillStyle = number === 1 ? '#ed1923' : '#1e32e1'; ctx.fillRect(0, 0, 1200, 800);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', .95));
    // Real JPEG with a portrait EXIF orientation, as a physically rotated camera
    // sends it. HDMI rotation must not rotate this already-oriented preview again.
    const exif = Uint8Array.from([255,225,0,34,69,120,105,102,0,0,73,73,42,0,8,0,0,0,1,0,18,1,3,0,1,0,0,0,orientation,0,0,0,0,0,0,0]);
    const jpeg = orientation === 1 ? blob : new Blob([blob.slice(0,2),exif,blob.slice(2)],{type:'image/jpeg'});
    const write = await file.createWritable(); await write.write(jpeg); await write.close();
  };
  // Ảnh cỡ thật (có nhiễu hạt nên trên 200 KB): trái đỏ, phải xanh, để thấy ảnh có lật hay không.
  const noisePhoto = async (width, height, top = 0, quality = .9) => {
    const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
    const ctx = canvas.getContext('2d'), data = ctx.createImageData(width, height);
    for (let i = 0; i < data.data.length; i += 4) {
      const left = (i / 4) % width < width / 2, n = Math.random() * 60, bar = Math.floor(i / 4 / width) < top || Math.floor(i / 4 / width) >= height - top;
      data.data.set(bar ? [0, 0, 0, 255] : [left ? 190 + n : n, n, left ? n : 190 + n, 255], i);
    }
    ctx.putImageData(data, 0, 0);
    return new Uint8Array(await (await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', quality))).arrayBuffer());
  };
  const put = async (name, bytes, more = false) => {
    const folder = await navigator.storage.getDirectory();
    const write = await (await folder.getFileHandle(name, { create: true })).createWritable({ keepExistingData: more });
    await write.write({ type: 'write', position: more ? window.cameraFiles[name].sent : 0, data: bytes }); await write.close();
    if (window.cameraFiles[name]) window.cameraFiles[name].sent += bytes.length;
  };
  window.cameraFiles = {};
  window.deliverCameraPhoto = async (name, width = 1800, height = 1200) => {
    const bytes = await noisePhoto(width, height);
    await put(name, bytes);
    return bytes.length;
  };
  // Ảnh kiểu Fujifilm: có ảnh xem nhanh 640 × 480 (dải đen trên dưới) ở đầu tệp, ghi từng phần như phần mềm máy ảnh.
  window.startFujiPhoto = async (name, options) => {
    const bytes = withEmbeddedPreview(await noisePhoto(1800, 1200), await noisePhoto(640, 480, 27, .6), options);
    window.cameraFiles[name] = { bytes, sent: 0 };
    await put(name, bytes.subarray(0, Math.min(260000, bytes.length - 1000)));
  };
  window.finishFujiPhoto = (name) => put(name, window.cameraFiles[name].bytes.subarray(window.cameraFiles[name].sent), true);
  window.removeCameraFile = async (name) => (await navigator.storage.getDirectory()).removeEntry(name);
  // Giữ lại việc thu nhỏ ảnh (worker): cái hiện trên màn lúc này chỉ có thể là ảnh gốc.
  const post = Worker.prototype.postMessage, held = [];
  window.holdPhotoWorker = () => { Worker.prototype.postMessage = function (...args) { held.push(() => post.apply(this, args)); }; };
  window.releasePhotoWorker = () => { Worker.prototype.postMessage = post; held.splice(0).forEach(run => run()); };
  import '/src/tailwind.css';
  if (new URLSearchParams(location.search).has('canon-folder')) {
    // OPFS is already granted; it is only the fixture's source of camera JPEGs.
    Object.defineProperty(FileSystemHandle.prototype, 'queryPermission', { configurable: true, value: async () => 'granted' });
  }
  if (new URLSearchParams(location.search).has('folder-prompt')) {
    // Trang vừa tải lại giữa lượt, quyền đọc thư mục chưa được nhớ: trình duyệt phải hỏi lại.
    let granted = false;
    Object.defineProperty(FileSystemHandle.prototype, 'queryPermission', { configurable: true, value: async () => granted ? 'granted' : 'prompt' });
    Object.defineProperty(FileSystemHandle.prototype, 'requestPermission', { configurable: true, value: async () => { granted = true; return 'granted'; } });
  }
  // ?frames=1: hai khung có ảnh xem nhanh trên máy chủ (để kiểm tra khung được tải sẵn lúc đang chụp).
  const frame = (id) => ({ _id: id, name: 'Khung ' + id, printSize: 'full', active: true,
    image: '/api/frames/' + id + '/image?v=1', thumb: '/api/frames/' + id + '/image?v=1&size=thumb',
    slots: [{ x: 0.05, y: 0.05, w: 0.9, h: 0.9, kind: 'photo', photo: 1 }] });
  const frames = new URLSearchParams(location.search).has('frames') ? [frame('f1'), frame('f2')] : [];
  createRoot(document.getElementById('root')).render(React.createElement(React.StrictMode, null,
    React.createElement(MemoryRouter, { initialEntries: ['/kiosk?device=fixture-device'] },
      // ?select=45: quản trị đặt thời gian chọn ảnh 45 giây (Thiết lập → Chữ trên máy chụp).
      React.createElement(StudioContext.Provider, { value: { settings: new URLSearchParams(location.search).has('select')
        ? { selectSeconds: Number(new URLSearchParams(location.search).get('select')) } : {}, packages: [], frames } },
        React.createElement(ToastProvider, null, React.createElement(Kiosk))))));
`;

before(async () => {
  const bundle = await build({
    configFile: false, logLevel: "error", esbuild: { jsx: "automatic" },
    define: { "process.env.NODE_ENV": '"development"', "import.meta.env.VITE_API_URL": '""' },
    build: { write: false, minify: false, rollupOptions: { input: "virtual:kiosk-webcam.jsx" } },
    plugins: [tailwindcss(), {
      name: "kiosk-webcam-fixture", enforce: "pre",
      resolveId: (id) => id.startsWith("virtual:") ? "\0" + id : null,
      load: (id) => id === "\0virtual:kiosk-webcam.jsx" ? fixture : null,
      transform(code, id) {
        if (!id.replaceAll("\\", "/").endsWith("/src/capture-store.js")) return;
        // Windows headless Chromium crashes when deserializing OPFS handles from
        // IndexedDB. Supply the Selfbooth room's camera folder directly; JPEG IO and the actual
        // kiosk folder watcher stay real. All other settings use the real store.
        const declaration = 'export const readSetting = (key) => run(';
        assert.ok(code.includes(declaration));
        return code.replace(declaration, `export const readSetting = (key) =>
          key === 'camera-folder-fujifilm' && new URLSearchParams(location.search).has('canon-folder')
            ? navigator.storage.getDirectory() : run(`);
      },
    }],
  });
  const assets = new Map(bundle.output.map((a) => ["/" + a.fileName, a.code || a.source]));
  const entry = bundle.output.find((a) => a.isEntry).fileName;
  const css = bundle.output.filter((a) => a.fileName.endsWith(".css"));
  server = createServer(async (req, res) => {
    const path = new URL(req.url, 'http://localhost').pathname;
    const type = path.endsWith('.css') ? 'text/css' : path.endsWith('.webp') ? 'image/webp'
      : path.endsWith('.jpg') ? 'image/jpeg' : path.endsWith('.woff2') ? 'font/woff2' : 'application/javascript';
    if (assets.has(path)) {
      res.setHeader("Content-Type", type);
      res.end(assets.get(path));
    } else if (/^\/fonts\/[\w-]+\.woff2$/.test(path) || path === '/logo-m-384.jpg') {
      res.setHeader('Content-Type', type);
      res.end(await readFile(new URL('../public' + path, import.meta.url)));
    } else {
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.end(`<div id="root"></div>${css.map((a) => `<link rel="stylesheet" href="/${a.fileName}">`).join("")}<script type="module" src="/${entry}"></script>`);
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  // Không có camera nào (máy tính không có máy ảnh lẫn webcam) và có webcam giả của Chromium.
  browser = await chromium.launch({ headless: true });
  fakeCamera = await chromium.launch({
    headless: true,
    args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"],
  });
});

after(async () => {
  await browser?.close();
  await fakeCamera?.close();
  await new Promise((resolve) => server?.close(resolve));
});

test('staff can check live video before a code is used; leaving settings releases the camera', async()=>{
  const b=await booth(fakeCamera,{webcam:false,room:{_id:'room',kind:'selfbooth'}});
  try{
    await b.page.evaluate(()=>sessionStorage.setItem('photo-capture-fixture-device','null'));
    await b.page.reload();
    await b.page.getByText('Cài đặt máy chụp (nhân viên)',{exact:false}).click();
    await b.page.getByRole('button',{name:'Kiểm tra hình trực tiếp',exact:true}).click();
    await b.page.getByRole('button',{name:'Tắt xem thử',exact:true}).waitFor();
    await b.page.evaluate(()=>{window.preflightTrack=document.querySelector('.kiosk-live-check video').srcObject.getVideoTracks()[0]});
    assert.equal(await b.page.evaluate(()=>window.preflightTrack.readyState),'live');
    await b.page.getByRole('button',{name:'Chạm để bắt đầu',exact:true}).click();
    await b.page.waitForFunction(()=>window.preflightTrack.readyState==='ended');
    assert.deepEqual(b.errors,[]);
  }finally{await b.close()}
});

// Thử máy bằng webcam: chờ hình trực tiếp sẵn sàng (không có nút chụp trên màn — tiệm dùng dây bấm).
async function liveReady(page) {
  await page.locator(".shoot-screen:not(.no-live)").waitFor({ timeout: 15000 });
  await page.locator(".shoot-webcam-badge", { hasText: "phím Space để chụp" }).waitFor();
  assert.equal(await page.getByRole("button", { name: "Chạm để chụp" }).count(), 0, "no tap-to-shoot button");
}

// Ảnh PNG 2 × 3 px làm ảnh khung mẫu.
const FRAME_PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAADCAYAAAC56t6BAAAAEUlEQVR4nGP4ULHgPwgzYDAA9FMSKzMCTzsAAAAASUVORK5CYII=", "base64");

async function booth(launched, { webcam, room = { _id: "room", flip: "device" }, extra = {}, lowPower = false, rotation = 0, viewport = { width: 1366, height: 768 }, query = "", waiting = false }) {
  const context = await launched.newContext({ viewport });
  if (launched === fakeCamera) await context.grantPermissions(["camera"]);
  const page = await context.newPage();
  const errors = [], videos = [], frameImages = [];
  page.on("request", (r) => {
    if (r.url().endsWith("/api/kiosk/video") && r.method() === "POST")
      videos.push({ type: r.headers()["content-type"], size: r.postDataBuffer()?.length || 0 });
    if (r.url().includes("/api/frames/")) frameImages.push(new URL(r.url()).pathname + new URL(r.url()).search);
  });
  page.on("pageerror", (e) => errors.push(e.message));
  const booking = {
    _id: "fixture-booking", packageName: "Gói thử", shots: 3, selectCount: 1, photos: [], ...extra,
    captureDuration: extra.captureDuration ?? 10, status: "checked_in",
    captureStartedAt: new Date().toISOString(),
    captureEndsAt: new Date(Date.now() + (extra.captureDuration ?? 10) * 60000).toISOString(),
  };
  // waiting: mã vừa nhận, màn chụp chờ khách bấm "Bắt đầu chụp"; máy chủ bắt đầu tính giờ ở /kiosk/start (hết 3‑2‑1).
  let current = booking;
  if (waiting) {
    const { captureStartedAt, captureEndsAt, ...opened } = booking;
    current = opened;
  }
  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.startsWith("/api/frames/")) return route.fulfill({ body: FRAME_PNG, contentType: "image/png" });
    if (path.endsWith("/kiosk/start") && !current.captureStartedAt)
      current = { ...current, captureStartedAt: new Date().toISOString(),
        captureEndsAt: new Date(Date.now() + current.captureDuration * 60000).toISOString() };
    // /kiosk/finish trả về chính lượt chụp (không bọc trong { booking }) như máy chủ thật.
    await route.fulfill({ json: path.endsWith("/kiosk/ping") ? { room }
      : path.endsWith("/health") ? { ok: true }
      : path.endsWith("/kiosk/photo") ? current
      : path.endsWith("/kiosk/finish") ? { ...current, status: "completed" } : { booking: current } });
  });
  await page.addInitScript(({ booking, webcam, lowPower, rotation, waiting }) => {
    window.__cameraRequests = [];
    const getUserMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = constraints => {
      window.__cameraRequests.push(constraints);
      return getUserMedia(constraints);
    };
    // Ghi lại cách tạo bộ ghi video (thử máy bằng webcam: VP8 phần mềm, bitrate thấp — không H.264).
    window.__recorders = [];
    if (window.MediaRecorder) {
      const Native = window.MediaRecorder;
      window.MediaRecorder = class extends Native {
        constructor(stream, options = {}) {
          super(stream, options);
          window.__recorders.push({ mimeType: options.mimeType || "", bitrate: options.videoBitsPerSecond || 0 });
        }
      };
    }
    if (sessionStorage.getItem("photo-capture-fixture-device")) return;
    localStorage.setItem("kiosk-webcam-test", webcam ? "1" : "0");
    localStorage.setItem("kiosk-low-power", lowPower ? "1" : "0");
    localStorage.setItem('kiosk-live-rotation:fixture-device', String(rotation));
    sessionStorage.setItem("photo-capture-fixture-device", JSON.stringify({
      captureToken: "fixture-capture", accessToken: "fixture-album", booking, mode: "remote",
      ...(waiting ? { phase: "ready", waitingStart: true } : { phase: "shoot" }),
    }));
  }, { booking: current, webcam, lowPower, rotation, waiting });
  await page.goto(base + (room.kind === 'selfbooth' ? '?canon-folder=1' : query));
  return { page, errors, videos, frameImages, close: () => context.close() };
}

test('Selfbooth settings preview rotates, but capture uses external HDMI and keeps JPEG EXIF independent', async () => {
  const b = await booth(fakeCamera, {webcam:false,extra:{source:'selfbooth',printSize:'20x30'},room:{_id:'room',kind:'selfbooth',flip:'device'},viewport:{width:540,height:960}});
  try {
    const capture = await b.page.evaluate(()=>sessionStorage.getItem('photo-capture-fixture-device'));
    await b.page.evaluate(()=>sessionStorage.setItem('photo-capture-fixture-device','null'));
    await b.page.reload();
    await b.page.getByText('Cài đặt máy chụp (nhân viên)',{exact:false}).click();
    const choices = b.page.getByRole('group',{name:'Chiều hình trực tiếp'}).getByRole('button');
    await choices.first().waitFor();
    assert.equal(await choices.count(),4);
    await b.page.getByRole('button',{name:'Kiểm tra hình trực tiếp',exact:true}).click();
    await b.page.getByRole('button',{name:'Tắt xem thử',exact:true}).waitFor();
    await b.page.evaluate(()=>{window.orientationTrack=document.querySelector('.kiosk-live-check video').srcObject.getVideoTracks()[0]});
    for (const [index,angle] of [[1,270],[2,90],[3,180],[0,0],[2,90]]) {
      await choices.nth(index).click();
      assert.equal(await choices.nth(index).getAttribute('aria-pressed'),'true');
      assert.equal(await b.page.evaluate(()=>localStorage.getItem('kiosk-live-rotation:fixture-device')),String(angle));
      await b.page.waitForFunction(angle=>{
        const v=document.querySelector('.kiosk-live-check video');
        return v?.style.visibility==='visible' && (angle ? v.style.transform.includes('rotate('+angle+'deg)') : !v.style.transform.includes('rotate'));
      },angle);
      assert.equal(await b.page.evaluate(()=>window.orientationTrack===document.querySelector('.kiosk-live-check video').srcObject.getVideoTracks()[0]),true,'rotation does not reopen the camera');
    }
    const screenDir=join(tmpdir(),'photobooth-fe-kiosk-webcam');await mkdir(screenDir,{recursive:true});
    await b.page.locator('.kiosk-orientation').scrollIntoViewIfNeeded();
    await b.page.screenshot({path:join(screenDir,'selfbooth-orientation-settings.png')});
    await b.page.reload();
    await b.page.getByText('Cài đặt máy chụp (nhân viên)',{exact:false}).click();
    assert.equal(await choices.nth(2).getAttribute('aria-pressed'),'true');
    await b.page.evaluate(capture=>sessionStorage.setItem('photo-capture-fixture-device',capture),capture);
    await b.page.reload();
    await b.page.locator('.shoot-screen.is-external-live').waitFor();
    assert.equal(await b.page.locator('.shoot-stage video').count(),0);
    assert.equal(await b.page.evaluate(()=>window.__cameraRequests.length),0,'external HDMI capture must not open the browser camera');
    // JPEG is also physically portrait: its EXIF is honoured exactly once.
    await b.page.evaluate(()=>window.deliverCanonPhoto(81,6));
    const latest=b.page.locator('.shoot-latest-full img');
    await latest.waitFor({timeout:15000});
    await b.page.waitForFunction(()=>document.querySelector('.shoot-latest-full img')?.naturalWidth>0);
    const dimensions=await latest.evaluate(img=>[img.naturalWidth,img.naturalHeight,getComputedStyle(img).transform]);
    // Chỉ lật gương (ảnh gốc hiện thẳng, chưa qua bước thu nhỏ), không xoay.
    assert.deepEqual(dimensions,[800,1200,'matrix(-1, 0, 0, 1, 0, 0)'],'HDMI rotation must not turn the portrait JPEG back sideways');
    await b.page.locator('.camera-flash').waitFor({state:'detached'});
    await b.page.screenshot({path:join(screenDir,'selfbooth-external-live-jpeg.png')});
    assert.deepEqual(b.errors,[]);
  } finally {await b.close()}
});

for (const viewport of [{width:1920,height:1080},{width:540,height:960}]) test(`PTB opens live HDMI without webcam testing at ${viewport.width}×${viewport.height}`, async () => {
  const b=await booth(fakeCamera,{webcam:false,room:{_id:'room',kind:'photobooth',flip:'device'},extra:{printSize:'full',source:'counter'},viewport});
  try {
    await b.page.locator('.shoot-screen.has-live:not(.no-live)').waitFor({timeout:15000});
    const video=b.page.locator('.shoot-stage video');
    await video.waitFor();
    await b.page.waitForFunction(()=>document.querySelector('.shoot-stage video')?.style.visibility==='visible');
    assert.ok(await b.page.evaluate(()=>window.__cameraRequests.length>0));
    assert.equal(await video.evaluate(v=>v.srcObject.getVideoTracks()[0].readyState),'live');
    assert.equal(await b.page.locator('.shoot-webcam-badge,.shoot-latest-full').count(),0);
    assert.equal(await b.page.evaluate(()=>localStorage.getItem('kiosk-webcam-test')),'0');
    const screenDir=join(tmpdir(),'photobooth-fe-kiosk-webcam');await mkdir(screenDir,{recursive:true});
    await b.page.screenshot({path:join(screenDir,`ptb-restored-live-${viewport.width}.png`)});
    assert.deepEqual(b.errors,[]);
  } finally {await b.close()}
});

test('Selfbooth rotated low-power preview and webcam capture stay upright with swapped dimensions', async () => {
  const b=await booth(fakeCamera,{webcam:true,room:{_id:'room',kind:'selfbooth',flip:'device'},rotation:270,lowPower:true,viewport:{width:540,height:960}});
  try {
    await liveReady(b.page);
    await b.page.waitForFunction(()=>{
      const c=document.querySelector('.camera-preview-viewport canvas');
      return c?.width>0&&c.style.visibility==='visible'&&c.style.transform.includes('rotate(270deg)');
    });
    const input=await b.page.locator('.shoot-stage video').evaluate(v=>[v.videoWidth,v.videoHeight]);
    await b.page.keyboard.press('Space');
    const latest=b.page.locator('.shoot-latest-full img');await latest.waitFor({timeout:15000});
    await b.page.waitForFunction(()=>document.querySelector('.shoot-latest-full img')?.naturalWidth>0);
    assert.deepEqual(await latest.evaluate(img=>[img.naturalWidth,img.naturalHeight]),[input[1],input[0]]);
    assert.equal(await b.page.locator('.shoot-thumbs').count(),0);
    const preview=b.page.locator('.camera-preview-viewport');
    assert.equal(await preview.evaluate(node=>getComputedStyle(node).opacity),'0');
    await b.page.getByRole('button',{name:'Xem webcam',exact:true}).click();
    assert.equal(await latest.count(),0);
    assert.equal(await preview.evaluate(node=>getComputedStyle(node).opacity),'1');
    assert.deepEqual(b.errors,[]);
  } finally {await b.close()}
});

test("without any camera the shoot screen explains it and offers the computer webcam for a test", async () => {
  const b = await booth(browser, { webcam: false });
  try {
    const card = b.page.getByRole("status").filter({ hasText: "Chưa có hình trực tiếp" });
    await card.waitFor();
    // Màn chụp sạch: không có chữ hướng dẫn bấm dây đè lên hình trực tiếp.
    await b.page.getByRole("button", { name: "Chụp xong, chọn ảnh" }).waitFor();
    assert.equal(await b.page.getByText("Nhấn nút trên dây bấm để chụp").count(), 0);
    assert.equal(await b.page.getByRole("button", { name: "Chụp xong, chọn ảnh" }).isDisabled(), true);
    await b.page.getByText("Chụp ít nhất 1 tấm").waitFor();
    await b.page.getByText("Ảnh vừa chụp sẽ hiện ở đây").waitFor();
    await card.getByRole("button", { name: /Dùng webcam máy tính/ }).click();
    await b.page.locator(".shoot-webcam-badge", { hasText: "Thử máy bằng webcam" }).waitFor();
    assert.equal(await b.page.evaluate(() => localStorage.getItem("kiosk-webcam-test")), "1");
    // Không có webcam thật: vẫn chưa có hình, chưa có nút chụp trên màn hình.
    assert.equal(await b.page.getByRole("button", { name: "Chạm để chụp" }).count(), 0);
    await b.page.getByRole("button", { name: "Tắt", exact: true }).click();
    assert.equal(await b.page.evaluate(() => localStorage.getItem("kiosk-webcam-test")), "0");
    assert.deepEqual(b.errors, []);
  } finally { await b.close(); }
});

test("frame images load while the guest is still shooting, ready for the frame-first screen", async () => {
  const b = await booth(fakeCamera, { webcam: true, query: "?frames=1" });
  try {
    await liveReady(b.page);
    // Chưa chụp tấm nào, vẫn ở màn chụp: ảnh khung gốc của khung đầu tiên và ảnh xem nhanh của mọi khung đã tải.
    for (let i = 0; i < 100 && b.frameImages.length < 3; i++) await b.page.waitForTimeout(100);
    assert.deepEqual([...new Set(b.frameImages)].sort(), [
      "/api/frames/f1/image?v=1",
      "/api/frames/f1/image?v=1&size=thumb",
      "/api/frames/f2/image?v=1&size=thumb",
    ]);
    assert.equal(await b.page.locator(".shoot-screen").count(), 1);
    assert.equal(await b.page.locator(".shoot-thumbs .shoot-thumb-no").count(), 0, "no photo taken yet");
    assert.deepEqual(b.errors, []);
  } finally { await b.close(); }
});

test("in webcam test mode the Space key counts down, takes a photo from the webcam and it can be chosen", async () => {
  const b = await booth(fakeCamera, { webcam: true, query: "?select=45" });
  try {
    await liveReady(b.page);
    await b.page.keyboard.press("Space");
    await b.page.getByRole("timer").filter({ hasText: /^3$/ }).waitFor();
    await b.page.locator(".shoot-thumbs .shoot-thumb-no", { hasText: "1" }).waitFor({ timeout: 15000 });
    await mkdir(join(tmpdir(), "photobooth-fe-kiosk-webcam"), { recursive: true });
    await b.page.screenshot({ path: join(tmpdir(), "photobooth-fe-kiosk-webcam", "shoot-landscape.png") });
    const saved = await b.page.evaluate(() => JSON.parse(sessionStorage.getItem("photo-capture-fixture-device")));
    assert.equal(saved.captureOrder.length, 1);
    // Webcam laptop vẫn quay video tua nhanh, nhưng các đoạn quay ở chế độ nhẹ: WebM VP8 (không quay
    // H.264 phần cứng liên tục — đã làm sập tab Chrome trên máy thật).
    const recorders = await b.page.evaluate(() => window.__recorders);
    assert.ok(recorders.length > 0, "the timelapse is recorded");
    for (const r of recorders) {
      assert.match(r.mimeType, /^video\/webm/, `recorder ${r.mimeType}`);
      assert.ok(r.bitrate <= 5_000_000, `bitrate ${r.bitrate}`);
    }
    await b.page.getByRole("button", { name: "Chụp xong, chọn ảnh" }).click();
    await b.page.getByRole('heading', { name: /để chọn khung ảnh/ }).waitFor({ timeout: 20000 });
    assert.equal(await b.page.getByRole('group', { name: 'Ảnh đã chụp' }).count(), 0);
    await b.page.getByRole('button', { name: 'Tiếp tục', exact: true }).click();
    await b.page.getByRole("heading", { name: /để chọn ảnh/ }).waitFor({ timeout: 20000 });
    // Thời gian chọn ảnh theo cài đặt của quản trị (45 giây), không phải 250 giây mặc định.
    assert.match(await b.page.getByRole("heading", { name: /để chọn ảnh/ }).innerText(), /Bạn có 4[2-5]s để chọn ảnh/);
    const picks = b.page.getByRole("group", { name: "Ảnh đã chụp" }).getByRole("button");
    await picks.first().waitFor();
    assert.equal(await picks.count(), 1);
    // Chụp xong: video tua nhanh ghép xong và gửi lên album. Thử bằng webcam: ghép bằng VP8 (WebM) như
    // lúc quay — bộ mã hóa H.264 phần cứng của laptop làm sập tab Chrome lúc ghép (STATUS_BREAKPOINT).
    for (let i = 0; i < 300 && !b.videos.length; i++) await b.page.waitForTimeout(100);
    assert.equal(b.videos.length, 1, "the timelapse video is uploaded");
    const output = /^video\/webm/;
    assert.match(b.videos[0].type, output);
    assert.ok(b.videos[0].size > 1000);
    const build = (await b.page.evaluate(() => window.__recorders)).slice(recorders.length);
    assert.ok(build.some((r) => output.test(r.mimeType)), `timelapse build: ${build.map((r) => r.mimeType)}`);
    // The generated video also plays on the QR screen, then releases its local
    // Blob URL when the next customer starts. Upload bytes above stay unchanged.
    await picks.first().click();
    await b.page.getByRole("button", { name: "Nhận ảnh", exact: true }).click();
    await b.page.waitForFunction(() => document.querySelector(".done-screen video")?.readyState >= 2);
    const videoUrl = await b.page.locator(".done-screen video").getAttribute("src");
    assert.match(videoUrl, /^blob:/);
    await b.page.evaluate(() => {
      window.releasedVideos = [];
      const revoke = URL.revokeObjectURL;
      URL.revokeObjectURL = url => { window.releasedVideos.push(url); revoke(url); };
    });
    await b.page.getByRole("button", { name: /Khách tiếp theo/ }).click();
    await b.page.waitForFunction(url => window.releasedVideos.includes(url), videoUrl);
    assert.deepEqual(b.errors, []);
  } finally { await b.close(); }
});

for (const count of [1, 2]) test(`Selfbooth room (${count}-photo layout): 12 Fujifilm X-T3 JPEGs beyond the legacy quota, then the QR to choose on the phone`, async () => {
  const b = await booth(fakeCamera, {
    webcam: false,
    room: { _id: "room", flip: "device", kind: "selfbooth" },
    // Even a legacy booking with a countdown must use the physical shutter JPEGs.
    extra: { shots: 2, selectCount: count, countdownSeconds: 3, printSize: "large", captureDuration: count === 1 ? 3 : 5 },
  });
  try {
    await b.page.locator('.shoot-screen:not(.no-live)').waitFor();
    await b.page.waitForTimeout(3500);
    assert.equal(await b.page.locator('.shoot-thumbs .shoot-thumb-no').count(), 0, 'HDMI is preview only');
    assert.equal(await b.page.getByRole("button", { name: "Chạm để chụp" }).count(), 0);
    assert.equal(await b.page.getByText("Nhấn nút trên dây bấm để chụp").count(), 0);
    // Giao diện Mellow chung, không khung viền hoa văn vàng quanh hình trực tiếp (bỏ 13/11).
    assert.equal(await b.page.locator('.ornament-corner').count(), 0);
    assert.equal(await b.page.evaluate(() => document.documentElement.dataset.kioskTheme), undefined);
    // "Chụp xong" chỉ bấm được khi đã đủ số ảnh của layout (layout 2 ảnh: 1 tấm chưa đủ).
    const end = b.page.getByRole("button", { name: "Chụp xong, chọn ảnh" });
    assert.equal(await end.isDisabled(), true);
    await b.page.getByText(`Chụp ít nhất ${count} tấm`).waitFor();
    await b.page.evaluate(() => window.deliverCanonPhoto(1));
    const first = b.page.getByRole('img', { name: 'Ảnh 1 vừa chụp' });
    await first.waitFor({ timeout: 15000 });
    assert.equal(await end.isDisabled(), count > 1);
    await b.page.evaluate(async () => {
      for (let i = 2; i <= 12; i++) await window.deliverCanonPhoto(i);
    });
    const latest = b.page.getByRole('img', { name: 'Ảnh 12 vừa chụp' });
    await latest.waitFor({ timeout: 30000 });
    // Tấm trước còn nằm dưới một lúc trong khi tấm mới được vẽ, rồi chỉ còn tấm mới nhất.
    await b.page.waitForFunction(() => document.querySelectorAll('.shoot-latest-full img').length === 1);
    assert.equal(await b.page.locator('.shoot-thumbs').count(), 0);
    assert.equal(await b.page.locator('.shoot-screen.phase-shoot').count(), 1, 'does not auto-finish at the legacy quota');
    // Chụp xong: không chọn ảnh ở máy chụp — hiện mã QR để khách chọn ảnh, làm đẹp và in trên điện thoại.
    await end.click();
    await b.page.getByRole("heading", { name: "Quét mã QR để chọn ảnh, làm đẹp và in nhé!" }).waitFor({ timeout: 30000 });
    assert.equal(await b.page.locator(".done-cards.is-studio .done-qr svg").count(), 1);
    assert.equal(await b.page.getByRole("group", { name: "Ảnh đã chụp" }).count(), 0, "no photo selection on the booth");
    assert.equal((await b.page.evaluate(() => JSON.parse(sessionStorage.getItem('photo-capture-fixture-device') || "null")))?.phase === "select", false);
    // Phòng này không quay video tua nhanh: khách nhận ảnh gốc qua QR.
    assert.deepEqual(await b.page.evaluate(() => window.__recorders), [], "no timelapse recorder");
    await b.page.waitForTimeout(2000);
    assert.deepEqual(b.videos, [], "no video is uploaded");
    assert.deepEqual(b.errors, []);
  } finally { await b.close(); }
});

test("a resumed Selfbooth (X-T3) session stays a shutter-cable session and receives shutter JPEGs while the room ping is offline", async () => {
  const b = await booth(fakeCamera, { webcam: false,
    room: { _id: 'room', flip: 'device', kind: 'selfbooth' },
    extra: { printSize: 'large', selectCount: 1, prints: 1 },
  });
  try {
    await b.page.locator('.shoot-screen.phase-shoot').waitFor();
    await b.page.route('**/api/kiosk/ping', route => route.abort('failed'));
    await b.page.reload();
    await b.page.locator('.shoot-screen.phase-shoot').waitFor();
    // Chưa có phản hồi ping: vẫn nhận ra phiên phòng Selfbooth (bấm dây, không có nút chạm để chụp).
    assert.equal(await b.page.getByRole("button", { name: "Chạm để chụp" }).count(), 0);
    await b.page.evaluate(() => window.deliverCanonPhoto(1));
    await b.page.getByRole('img', { name: 'Ảnh 1 vừa chụp' }).waitFor({ timeout: 15000 });
    assert.deepEqual(b.errors, []);
  } finally { await b.close(); }
});

test("low-power mode draws the live view on a canvas, and the shot flash does not stay over it", async () => {
  const b = await booth(fakeCamera, { webcam: true, lowPower: true });
  try {
    await liveReady(b.page);
    // Hình trực tiếp hiện trên canvas (có hình thật), thẻ video vẫn chạy nhưng trong suốt.
    await b.page.waitForFunction(() => {
      const canvas = document.querySelector(".camera-preview-viewport.is-canvas canvas");
      if (!canvas?.width || getComputedStyle(canvas).visibility !== "visible") return false;
      const pixels = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data;
      for (let i = 0; i < pixels.length; i += 4 * 997) if (pixels[i] + pixels[i + 1] + pixels[i + 2] > 30) return true;
      return false;
    }, null, { timeout: 15000 });
    assert.equal(await b.page.locator(".camera-preview-viewport video").evaluate((v) => getComputedStyle(v).opacity), "0");
    // Lớp nháy chỉ có 0,4 giây: theo dõi DOM thay vì dò định kỳ (dò thưa có thể bỏ lỡ).
    await b.page.evaluate(() => {
      window.__flashSeen = false;
      new MutationObserver(() => {
        if (document.querySelector(".camera-flash")) window.__flashSeen = true;
      }).observe(document.body, { childList: true, subtree: true });
    });
    await b.page.keyboard.press("Space");
    await b.page.waitForFunction(() => window.__flashSeen, null, { timeout: 15000 });
    await b.page.locator(".camera-flash").waitFor({ state: "detached", timeout: 3000 });
    assert.deepEqual(b.errors, []);
  } finally { await b.close(); }
});

test("a portrait screen splits in two: the whole camera frame on top, the photo just taken large below", async () => {
  const b = await booth(fakeCamera, { webcam: true, viewport: { width: 540, height: 960 } });
  try {
    await liveReady(b.page);
    await b.page.locator(".shoot-screen.is-portrait").waitFor();
    await b.page.getByText("Ảnh vừa chụp sẽ hiện ở đây").first().waitFor();
    await b.page.keyboard.press("Space");
    const latest = b.page.locator(".shoot-latest img");
    await latest.waitFor({ timeout: 20000 });
    await b.page.waitForFunction(() => document.querySelector(".shoot-latest img")?.naturalWidth > 0);
    const [stage, rail, photo] = await Promise.all([
      b.page.locator(".shoot-stage").boundingBox(),
      b.page.locator(".shoot-rail").boundingBox(),
      latest.boundingBox(),
    ]);
    // Chia đôi màn: nửa trên hình trực tiếp, nửa dưới ảnh vừa chụp.
    assert.ok(Math.abs(stage.height - 480) <= 2 && Math.abs(rail.y - 480) <= 2, JSON.stringify({ stage, rail }));
    assert.ok(photo.y >= rail.y && photo.width >= 480 * 0.85, `ảnh vừa chụp phóng to: ${JSON.stringify(photo)}`);
    // Hình trực tiếp thấy đủ khung: phần còn thấy rộng đúng bằng màn (không bị cắt hai bên).
    const live = await b.page.locator(".camera-preview-viewport video").evaluate((v) => {
      const box = v.getBoundingClientRect();
      // inset(trên phải dưới trái): phần hình còn thấy = bề rộng video trừ phần cắt hai bên.
      // Trình duyệt rút gọn inset(a b c b) thành inset(a b c): trái bằng phải nếu thiếu.
      const [top, right = top, , left = right] = v.style.clipPath.match(/[\d.]+%/g).map(parseFloat);
      return { visible: box.width * (1 - (left + right) / 100), height: box.height };
    });
    assert.ok(Math.abs(live.visible - 540) < 2, `visible width ${live.visible}`);
    await b.page.getByText("Ảnh 1", { exact: true }).waitFor();
    const screenDir = join(tmpdir(), "photobooth-fe-kiosk-webcam");
    await mkdir(screenDir, { recursive: true });
    await b.page.screenshot({ path: join(screenDir, "shoot-portrait.png") });
    assert.deepEqual(b.errors, []);
  } finally { await b.close(); }
});


test("the live view and the photos flip together: like a mirror by default, straight only when the room says so", async () => {
  // Chủ tiệm chọn "như soi gương" (7/11): hình trực tiếp, ảnh và video đều lật, luôn giống nhau.
  const mirrored = await booth(fakeCamera, { webcam: true });
  try {
    await liveReady(mirrored.page);
    await mirrored.page.locator(".camera-preview-viewport.is-mirrored video").waitFor({ state: "attached" });
    assert.equal(await mirrored.page.locator(".camera-preview-viewport video").evaluate((v) => getComputedStyle(v).transform),
      "matrix(-1, 0, 0, 1, 0, 0)", "the screen is mirrored exactly like the photos it saves");
    assert.deepEqual(mirrored.errors, []);
  } finally { await mirrored.close(); }
  const straight = await booth(fakeCamera, { webcam: true, room: { _id: "room", flip: "off" } });
  try {
    await liveReady(straight.page);
    assert.equal(await straight.page.locator(".camera-preview-viewport.is-mirrored").count(), 0);
    assert.equal(await straight.page.locator(".camera-preview-viewport video").evaluate((v) => getComputedStyle(v).transform),
      "none", "not flipped on screen, as the photos are not flipped");
    assert.deepEqual(straight.errors, []);
  } finally { await straight.close(); }
});

// Màu trung bình quanh một điểm của ảnh đang hiện trên màn: "đỏ" / "xanh".
async function colourAt(page, box, x) {
  const shot = await page.screenshot({ clip: { x: box.x + box.width * x - 4, y: box.y + box.height / 2 - 4, width: 8, height: 8 } });
  return page.evaluate(async (png) => {
    const image = await createImageBitmap(await (await fetch("data:image/png;base64," + png)).blob());
    const ctx = Object.assign(document.createElement("canvas"), { width: 8, height: 8 }).getContext("2d");
    ctx.drawImage(image, 0, 0);
    let red = 0, blue = 0;
    const { data } = ctx.getImageData(0, 0, 8, 8);
    for (let i = 0; i < data.length; i += 4) { red += data[i]; blue += data[i + 2]; }
    return red > blue * 1.5 ? "đỏ" : blue > red * 1.5 ? "xanh" : `? ${red}/${blue}`;
  }, shot.toString("base64"));
}

for (const kind of ["selfbooth", "photobooth"]) test(`the camera's own JPEG is on screen before it is resized and saved (${kind})`, async () => {
  const portrait = kind === "photobooth";
  const b = await booth(fakeCamera, { webcam: false, room: { _id: "room", kind, flip: "device" }, query: "?canon-folder=1",
    viewport: portrait ? { width: 1080, height: 1920 } : { width: 1366, height: 768 },
    extra: portrait ? { shots: 8, source: "counter", printSize: "full" } : { printSize: "large" } });
  const frame = portrait ? ".shoot-latest" : ".shoot-latest-full";
  const order = () => b.page.evaluate(() => JSON.parse(sessionStorage.getItem("photo-capture-fixture-device")).captureOrder?.length || 0);
  const steady = async (number) => {
    await b.page.locator(`${frame} img[alt="Ảnh ${number} vừa chụp"]`).waitFor({ timeout: 15000 });
    await b.page.locator(".camera-flash").waitFor({ state: "detached" });
    await b.page.waitForTimeout(400);
  };
  try {
    await b.page.locator(".shoot-screen.phase-shoot").waitFor();
    // Mạng hỏng: ảnh ở lại trên máy (máy chủ giả không giữ ảnh), để kiểm tra lúc tải lại trang.
    await b.page.route("**/api/kiosk/photo**", (route) => route.fulfill({ status: 503, json: { message: "offline" } }));
    await b.page.route("**/api/kiosk/photo/**", (route) => route.fulfill({ status: 503, json: { message: "offline" } }));
    await b.page.waitForTimeout(800);
    await b.page.evaluate(() => window.holdPhotoWorker());
    assert.ok(await b.page.evaluate(() => window.deliverCameraPhoto("DSCF0001.JPG")) > 200_000);
    await steady(1);
    assert.equal(await b.page.locator(`${frame} img`).evaluate((img) => img.naturalWidth), 1800, "this is the original, not the 1600 px preview");
    assert.equal(await order(), 0, "not counted as taken until it is saved on this computer");
    await b.page.getByText(portrait ? "Đã chụp 1/8 tấm" : "Đã chụp 1 ảnh").waitFor();
    assert.equal(await b.page.getByText("Đang nhận ảnh…").count(), 0);
    // Khung ảnh không bị ảnh gốc đẩy to ra; ảnh lật như soi gương giống ảnh xem trước.
    const [box, outer] = await Promise.all([b.page.locator(`${frame} img`).boundingBox(), b.page.locator(frame).boundingBox()]);
    assert.deepEqual([box.width, box.height].map(Math.round), [outer.width, outer.height].map(Math.round));
    assert.ok(outer.x >= 0 && outer.x + outer.width <= b.page.viewportSize().width + 1 && outer.y + outer.height <= b.page.viewportSize().height + 1);
    const before = [await colourAt(b.page, box, 0.25), await colourAt(b.page, box, 0.75)];
    const screenDir = join(tmpdir(), "photobooth-fe-kiosk-webcam");
    await mkdir(screenDir, { recursive: true });
    await b.page.screenshot({ path: join(screenDir, `original-first-${kind}.png`) });
    await b.page.evaluate(() => window.releasePhotoWorker());
    await b.page.waitForFunction(() => JSON.parse(sessionStorage.getItem("photo-capture-fixture-device")).captureOrder?.length === 1);
    assert.equal(await b.page.locator(`${frame} img`).evaluate((img) => img.naturalWidth), 1800, "no swap, no flicker once it is saved");
    // Tấm thứ hai: tấm đầu nằm dưới cho tới khi tấm mới vẽ xong, rồi chỉ còn một tấm.
    await b.page.evaluate(() => window.deliverCameraPhoto("DSCF0002.JPG"));
    await steady(2);
    await b.page.waitForFunction((selector) => document.querySelectorAll(selector).length === 1, `${frame} img`);
    await b.page.waitForFunction(() => JSON.parse(sessionStorage.getItem("photo-capture-fixture-device")).captureOrder?.length === 2);
    // Bấm liên tiếp: tấm ngay trước luôn nằm sát dưới tấm mới (không nháy lại tấm cũ hơn), tối đa 3 lớp, tấm mới ở trên cùng.
    const seen = await b.page.evaluate(async (selector) => {
      const orders = new Set();
      const look = () => orders.add([...document.querySelectorAll(selector)].map((img) => img.src).join(" "));
      const watch = new MutationObserver(look);
      watch.observe(document.body, { childList: true, subtree: true });
      for (const name of ["DSCF0011.JPG", "DSCF0012.JPG", "DSCF0013.JPG"]) await window.deliverCameraPhoto(name, 900, 600);
      await new Promise((resolve) => setTimeout(resolve, 2500));
      watch.disconnect();
      return [...orders].filter(Boolean).map((order) => order.split(" "));
    }, `${frame} img`);
    const arrival = seen.map((order) => order.at(-1)).filter((src, i, all) => all.indexOf(src) === i);
    assert.equal(arrival.length, 4, "the photo already on screen, then three more on top, one after another");
    for (const order of seen) {
      assert.ok(order.length <= 3);
      if (order.length > 1) assert.equal(order.at(-2), arrival[arrival.indexOf(order.at(-1)) - 1], "the photo right below is the previous one");
    }
    assert.equal(seen.at(-1).length, 1);
    // Ảnh dọc sau ảnh ngang: tấm ngang không lòi ra hai bên.
    await b.page.evaluate(() => window.deliverCameraPhoto("DSCF0003.JPG", 1200, 1800));
    await b.page.locator(`${frame} img[alt="Ảnh 6 vừa chụp"]`).waitFor({ timeout: 15000 });
    await b.page.waitForFunction((selector) => document.querySelectorAll(selector).length === 1, `${frame} img`, { timeout: 900 });
    // Tải lại trang: ảnh trên máy không nhận lần hai, ảnh xem trước lật cùng chiều với ảnh gốc lúc nãy.
    await b.page.waitForFunction(() => JSON.parse(sessionStorage.getItem("photo-capture-fixture-device")).captureOrder?.length === 6);
    await b.page.evaluate(() => window.deliverCameraPhoto("DSCF0004.JPG"));
    await steady(7);
    await b.page.waitForFunction(() => JSON.parse(sessionStorage.getItem("photo-capture-fixture-device")).captureOrder?.length === 7);
    await b.page.reload();
    await steady(7);
    assert.equal(await b.page.locator(`${frame} img`).evaluate((img) => img.naturalWidth), 1600);
    assert.deepEqual([await colourAt(b.page, box, 0.25), await colourAt(b.page, box, 0.75)], before, "original and preview face the same way");
    await b.page.waitForTimeout(1500);
    assert.equal(await order(), 7);
    assert.deepEqual(b.errors, []);
  } finally { await b.close(); }
});

test("a photo that cannot be saved on this computer leaves the screen and comes back when saving works", async () => {
  const b = await booth(fakeCamera, { webcam: false, room: { _id: "room", kind: "selfbooth", flip: "device" }, extra: { printSize: "large" } });
  try {
    await b.page.locator(".shoot-screen.phase-shoot").waitFor();
    await b.page.waitForTimeout(800);
    await b.page.evaluate(() => {
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (value, ...rest) {
        if (value?.image && window.diskFull) throw new DOMException("Đĩa đầy", "QuotaExceededError");
        return put.call(this, value, ...rest);
      };
      window.diskFull = true;
    });
    await b.page.evaluate(() => window.deliverCameraPhoto("DSCF0001.JPG"));
    await b.page.getByText("Không đọc được ảnh DSCF0001.JPG từ máy ảnh", { exact: false }).first().waitFor({ timeout: 15000 });
    assert.equal(await b.page.evaluate(() => JSON.parse(sessionStorage.getItem("photo-capture-fixture-device")).captureOrder?.length || 0), 0);
    await b.page.evaluate(() => { window.diskFull = false; });
    await b.page.waitForFunction(() => JSON.parse(sessionStorage.getItem("photo-capture-fixture-device")).captureOrder?.length === 1, null, { timeout: 15000 });
    await b.page.getByRole("img", { name: "Ảnh 1 vừa chụp" }).waitFor();
    await b.page.waitForTimeout(1500);
    assert.equal(await b.page.evaluate(() => JSON.parse(sessionStorage.getItem("photo-capture-fixture-device")).captureOrder.length), 1);
    assert.deepEqual(b.errors, []);
  } finally { await b.close(); }
});

const savedPhotos = (page) => page.evaluate(() => JSON.parse(sessionStorage.getItem("photo-capture-fixture-device")).captureOrder?.length || 0);
for (const [name, kind, viewport] of [["Selfbooth", "selfbooth", { width: 1366, height: 768 }], ["PTB portrait", "photobooth", { width: 1080, height: 1920 }],
  ["PTB landscape", "photobooth", { width: 1920, height: 1080 }]]) test(`${name}: the Fujifilm preview shows while the file is still being written, then the sharp photo, never a blank frame`, async () => {
  const ptb = kind === "photobooth";
  const b = await booth(fakeCamera, { webcam: false, room: { _id: "room", kind, flip: "device" }, query: "?canon-folder=1", viewport,
    extra: ptb ? { shots: 4, source: "counter", printSize: "full" } : { printSize: "large" } });
  const frame = !ptb ? ".shoot-latest-full" : viewport.height > viewport.width ? ".shoot-latest" : ".shoot-thumbs li:first-child";
  const sharp = () => b.page.locator(`${frame} img`).last();
  const width = (value) => b.page.waitForFunction(([selector, want]) => [...document.querySelectorAll(selector)].at(-1)?.naturalWidth === want, [`${frame} img`, value], { timeout: 15000 });
  try {
    await b.page.locator(".shoot-screen.phase-shoot").waitFor();
    await b.page.waitForTimeout(800);
    await b.page.evaluate(() => {
      window.flashes = 0; window.blanks = 0;
      new MutationObserver((records) => {
        for (const record of records) for (const node of record.addedNodes) {
          if (node.className === "camera-flash") window.flashes++;
          if (node.nodeType === 1 && (node.matches(".shoot-thumb-empty") || node.matches(".shoot-latest-empty, .shoot-latest-full-empty"))) window.blanks++;
        }
      }).observe(document.body, { childList: true, subtree: true });
    });
    await b.page.evaluate(() => window.startFujiPhoto("DSCF0001.JPG"));
    await width(640);
    assert.equal(await sharp().evaluate((img) => img.naturalHeight), 427, "black bars removed");
    await b.page.waitForTimeout(400);
    const box = await sharp().boundingBox();
    const colours = async () => [await colourAt(b.page, box, 0.25), await colourAt(b.page, box, 0.75)];
    assert.deepEqual(await colours(), ["xanh", "đỏ"], "mirrored like the live view");
    assert.equal(await savedPhotos(b.page), 0);
    assert.equal(await b.page.getByRole("button", { name: "Chụp xong, chọn ảnh" }).isDisabled(), true, "a photo that has not arrived does not count");
    const screenDir = join(tmpdir(), "photobooth-fe-kiosk-webcam");
    await mkdir(screenDir, { recursive: true });
    await b.page.screenshot({ path: join(screenDir, `quick-${name.replace(" ", "-")}.png`) });
    await b.page.evaluate(() => window.finishFujiPhoto("DSCF0001.JPG"));
    await width(1600);
    await b.page.waitForFunction(() => JSON.parse(sessionStorage.getItem("photo-capture-fixture-device")).captureOrder?.length === 1);
    await b.page.waitForTimeout(300);
    assert.deepEqual(await colours(), ["xanh", "đỏ"], "the sharp photo faces the same way");
    assert.equal(await b.page.evaluate(() => window.flashes), 1, "one flash for one photo");
    // Bấm liên tiếp khi máy đang bận thu nhỏ: tấm mới nhất lên ngay và không bị tấm trước đè lại.
    await b.page.evaluate(() => window.holdPhotoWorker());
    await b.page.evaluate(async () => {
      for (const file of ["DSCF0002.JPG", "DSCF0003.JPG"]) { await window.startFujiPhoto(file); await window.finishFujiPhoto(file); }
    });
    await b.page.getByText(ptb ? "Đã chụp 3/4 tấm" : "Đã chụp 3 ảnh").waitFor();
    await width(640);
    await b.page.waitForTimeout(400);
    const newest = await sharp().getAttribute("src");
    await b.page.evaluate(() => window.releasePhotoWorker());
    await b.page.waitForFunction(() => JSON.parse(sessionStorage.getItem("photo-capture-fixture-device")).captureOrder?.length === 2);
    assert.equal(await b.page.evaluate(([selector, src]) => [...document.querySelectorAll(selector)].some((img) => img.src === src), [`${frame} img`, newest]), true,
      "the second photo finishing does not replace the third");
    await b.page.waitForFunction(() => JSON.parse(sessionStorage.getItem("photo-capture-fixture-device")).captureOrder?.length === 3, null, { timeout: 15000 });
    await width(1600);
    // Máy ảnh xoay dọc (EXIF 6): ảnh xem nhanh cũng đứng thẳng.
    await b.page.evaluate(() => window.startFujiPhoto("DSCF0004.JPG", { orientation: 6 }));
    await width(427);
    // Tệp bỏ dở (rút cáp): ảnh hiện tạm tự mất, không tính là đã chụp.
    await b.page.evaluate(() => window.removeCameraFile("DSCF0004.JPG"));
    await b.page.getByText(ptb ? "Đã chụp 3/4 tấm" : "Đã chụp 3 ảnh").waitFor({ timeout: 8000 });
    assert.equal(await savedPhotos(b.page), 3);
    assert.equal(await b.page.evaluate(() => window.blanks), 0, "never an empty box between two images");
    assert.deepEqual(b.errors, []);
  } finally { await b.close(); }
});

test("the last photo of a PTB package shows before the booth moves on, and an extra press is not shown", async () => {
  const b = await booth(fakeCamera, { webcam: false, room: { _id: "room", kind: "photobooth", flip: "device" }, query: "?canon-folder=1",
    viewport: { width: 1080, height: 1920 }, extra: { shots: 2, source: "counter", printSize: "full" } });
  try {
    await b.page.locator(".shoot-screen.phase-shoot").waitFor();
    await b.page.waitForTimeout(800);
    await b.page.evaluate(() => window.holdPhotoWorker());
    await b.page.evaluate(async () => {
      for (const file of ["DSCF0001.JPG", "DSCF0002.JPG", "DSCF0003.JPG"]) { await window.startFujiPhoto(file); await window.finishFujiPhoto(file); }
    });
    await b.page.getByText("Đã chụp 2/2 tấm").waitFor();
    await b.page.waitForTimeout(800);
    assert.equal(await b.page.locator(".shoot-thumbs li").count(), 2, "the third press is beyond the package");
    await b.page.evaluate(() => window.releasePhotoWorker());
    await b.page.locator(".shoot-screen").waitFor({ state: "detached", timeout: 20000 });
    assert.equal(await savedPhotos(b.page), 2);
    assert.deepEqual(b.errors, []);
  } finally { await b.close(); }
});

// Đã lưu vào máy chụp (bộ đếm "Đã chụp" hiện ngay khi ảnh lên màn, trước khi lưu xong).
const waitSaved = (page, count) => page.waitForFunction((count) =>
  (JSON.parse(sessionStorage.getItem("photo-capture-fixture-device")).captureOrder?.length || 0) === count, count, { timeout: 15000 });

// 07/12 PTB: "Thử nhận ảnh" ở ngoài nhận ảnh nhưng vào màn chụp không nhận tấm nào. Ba đường từng làm màn chụp lặng lẽ
// bỏ ảnh bấm dây mà nút thử không gặp.
test("PTB: a cable press during the 3-2-1 after Bắt đầu chụp is kept, and the next presses arrive", async () => {
  const b = await booth(fakeCamera, { webcam: false, waiting: true, query: "?canon-folder=1",
    viewport: { width: 1080, height: 1920 }, extra: { shots: 4, source: "counter", printSize: "full" } });
  try {
    // Ảnh nhân viên vừa thử trước khi khách vào.
    await b.page.evaluate(() => window.deliverCameraPhoto("DSCF0011.JPG"));
    await b.page.waitForTimeout(2500);
    await b.page.getByRole("button", { name: "Bắt đầu chụp" }).click();
    await b.page.waitForTimeout(300);
    await b.page.evaluate(() => window.deliverCameraPhoto("DSCF0012.JPG"));
    await b.page.locator(".shoot-screen.phase-shoot").waitFor();
    await b.page.waitForFunction(() => JSON.parse(sessionStorage.getItem("photo-capture-fixture-device")).booking.captureStartedAt);
    await b.page.getByText("Đã chụp 1/4 tấm").waitFor({ timeout: 15000 });
    await b.page.evaluate(async () => { await window.startFujiPhoto("DSCF0013.JPG"); await window.finishFujiPhoto("DSCF0013.JPG"); });
    await b.page.getByText("Đã chụp 2/4 tấm").waitFor({ timeout: 15000 });
    await waitSaved(b.page, 2);
    await b.page.waitForTimeout(800);
    assert.equal(await savedPhotos(b.page), 2, "the staff's earlier test shot is not the guest's");
    assert.deepEqual(b.errors, []);
  } finally { await b.close(); }
});

test("PTB: webcam test mode left on still receives the cable photos from the camera folder", async () => {
  const b = await booth(fakeCamera, { webcam: true, query: "?canon-folder=1", extra: { shots: 4, source: "counter", printSize: "full" } });
  try {
    await b.page.locator(".shoot-webcam-badge").waitFor();
    await b.page.waitForTimeout(800);
    await b.page.evaluate(async () => { await window.startFujiPhoto("DSCF0021.JPG"); await window.finishFujiPhoto("DSCF0021.JPG"); });
    await b.page.getByText("Đã chụp 1/4 tấm").waitFor({ timeout: 15000 });
    await waitSaved(b.page, 1);
    assert.deepEqual(b.errors, []);
  } finally { await b.close(); }
});

test("PTB: when the folder can no longer be read mid-session, the shoot screen asks staff to allow it again", async () => {
  const b = await booth(fakeCamera, { webcam: false, query: "?canon-folder=1&folder-prompt=1", extra: { shots: 4, source: "counter", printSize: "full" } });
  try {
    const notice = b.page.locator(".shoot-folder-lost");
    await notice.getByText("Máy chụp chưa đọc được thư mục ảnh").waitFor();
    await notice.getByRole("button", { name: "Cho phép đọc thư mục ảnh" }).click();
    await notice.waitFor({ state: "detached" });
    await b.page.waitForTimeout(800);
    await b.page.evaluate(() => window.deliverCameraPhoto("DSCF0031.JPG"));
    await b.page.getByText("Đã chụp 1/4 tấm").waitFor({ timeout: 15000 });
    await waitSaved(b.page, 1);
    assert.deepEqual(b.errors, []);
  } finally { await b.close(); }
});
