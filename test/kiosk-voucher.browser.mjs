import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { after, before, test } from "node:test";
import { build } from "vite";
import tailwindcss from "@tailwindcss/vite";
import { chromium } from "../../photobooth-be/node_modules/playwright/index.mjs";

let server, browser, base;
const captures = resolve('.cache/selfbooth-selfbooth');
const fixture = `
  import React from 'react';
  import { createRoot } from 'react-dom/client';
  import { MemoryRouter } from 'react-router-dom';
  import { StudioContext, ToastProvider } from '/src/studio.jsx';
  import { Kiosk } from '/src/kiosk/Kiosk.jsx';
  import '/src/tailwind.css';
  const packs = [
    { _id: 'pack-strip', name: 'Khung nhỏ', printSize: 'strip', price: 70000, prints: 1, shots: 4 },
    { _id: 'pack-full', name: 'Khung to', printSize: 'full', price: 100000, prints: 2, shots: 4 },
    // Gói của phòng Selfbooth (tờ 20 × 30): bán ở quầy thành mã chụp, không bán ở máy.
    { _id: 'pack-selfbooth-2', name: 'Selfbooth đôi', printSize: 'large', price: 100000, prints: 1, shots: 8, countdownSeconds: 10, selectCount: 2 },
    { _id: 'pack-selfbooth-1', name: '1 ảnh to', printSize: 'large', price: 100000, prints: 1, shots: 8, countdownSeconds: 10, selectCount: 1 },
  ];
  // Chữ trên máy chụp tiệm đã sửa (Thiết lập → Chữ trên máy chụp).
  const kioskTexts = { 'selfbooth.codeTitle': 'Nhập mã Selfbooth' };
  createRoot(document.getElementById('root')).render(React.createElement(MemoryRouter,
    { initialEntries: ['/kiosk?device=fixture-device'] },
    React.createElement(StudioContext.Provider,
      { value: { settings: { extraPrintPrice: 20000, kioskTexts }, screens: [], packages: packs, frames: [] } },
      React.createElement(ToastProvider, null, React.createElement(Kiosk)))));
`;

before(async () => {
  const bundle = await build({
    configFile: false, logLevel: "error", esbuild: { jsx: "automatic" },
    define: { "process.env.NODE_ENV": '"development"', "import.meta.env.VITE_API_URL": '""' },
    build: { write: false, minify: false, rollupOptions: { input: "virtual:voucher.jsx" } },
    plugins: [tailwindcss(), {
      name: "voucher-fixture", enforce: "pre",
      resolveId: (id) => id.startsWith("virtual:") ? "\0" + id : null,
      load: (id) => id === "\0virtual:voucher.jsx" ? fixture : null,
    }],
  });
  const assets = new Map(bundle.output.map((a) => ["/" + a.fileName, a.code || a.source]));
  const entry = bundle.output.find((a) => a.isEntry).fileName;
  const styles = bundle.output.filter(a => a.fileName.endsWith('.css'));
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
      res.end(`${styles.map(a => `<link rel="stylesheet" href="/${a.fileName}">`).join('')}<div id="root"></div><script type="module" src="/${entry}"></script>`);
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({ headless: true });
  await mkdir(captures, { recursive: true });
});

after(async () => { await browser?.close(); await new Promise((resolve) => server?.close(resolve)); });

const booking = { _id: "booking-1", code: "123456", status: "checked_in", packageName: "Khung to", prints: 2,
  shots: 4, captureDuration: 10, photos: [] };

// Máy chụp có thư mục ảnh (OPFS giả lập) và API giả: ping trả phòng, claim / sale mở lượt chụp.
async function openKiosk(room, handlers = {}, { sale = null, context = browser, webcam = false, start = true } = {}) {
  const page = await context.newPage();
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(({ sale, webcam }) => {
    if (webcam) localStorage.setItem("kiosk-webcam-test", "1");
    window.showDirectoryPicker = async () => navigator.storage.getDirectory();
    // Lượt mua dở trong tab (vd. từ lúc phòng còn là phòng đút tiền).
    if (sale && !sessionStorage.getItem("sale-seeded")) {
      sessionStorage.setItem("kiosk-sale", JSON.stringify(sale));
      sessionStorage.setItem("sale-seeded", "1");
    }
  }, { sale, webcam });
  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    const handler = Object.entries(handlers).find(([end]) => path.endsWith(end));
    if (handler) return handler[1](route, JSON.parse(route.request().postData()));
    return route.fulfill({ json: path.endsWith("/kiosk/ping") ? { room }
      : path.endsWith("/health") ? { ok: true } : { booking } });
  });
  // Màn đầu tiên sau “Chạm để bắt đầu” theo loại phòng máy chủ báo về.
  const pinged = page.waitForResponse((r) => r.url().endsWith("/api/kiosk/ping"));
  await page.goto(base);
  await pinged;
  if (!webcam) {
    await page.getByText("Cài đặt máy chụp (nhân viên)").click();
    await page.getByRole("button", { name: "Chọn thư mục ảnh" }).click();
    await page.getByRole('button', { name: 'Đóng thông báo' }).first().waitFor();
    await page.getByRole('button', { name: 'Đóng thông báo' }).evaluateAll(buttons => buttons.forEach(button => button.click()));
    await page.locator('.toast').waitFor({ state: 'detached' });
  }
  if (start) await page.getByRole("button", { name: "Chạm để bắt đầu" }).click();
  return { page, errors };
}

test("photobooth room: touch → pay by code → 6 digits, 'Xác nhận mã' checks it → shooting waits for 'Bắt đầu chụp'", async () => {
  const claims = [];
  let starts = 0;
  const { page, errors } = await openKiosk({ _id: "room-1", flip: "device", kind: "photobooth" }, {
    "/kiosk/claim": (route, body) => {
      claims.push(body);
      if (body.code !== "123456") return route.fulfill({ status: 400, json: { message: "Mã chụp không đúng." } });
      return route.fulfill({ json: { booking, captureToken: "fixture-capture", accessToken: "fixture-album" } });
    },
    "/kiosk/start": (route) => {
      starts++;
      const now = Date.now();
      return route.fulfill({ json: { serverTime: now, booking: { ...booking,
        captureStartedAt: new Date(now).toISOString(), captureEndsAt: new Date(now + 10 * 60000).toISOString() } } });
    },
  });
  try {
    await page.getByRole("heading", { name: "Chọn cách thanh toán" }).waitFor();
    await page.getByRole("button", { name: /Nhập mã/ }).click();
    await page.getByRole("heading", { name: "Nhập mã chụp" }).waitFor();
    // Gõ đủ 6 số chưa gửi gì: khách bấm "Xác nhận mã" mới kiểm tra mã (13/11 chủ tiệm bỏ tự vào chụp).
    const start = page.getByRole("button", { name: /Xác nhận mã/ });
    await page.getByRole("textbox", { name: "Mã chụp" }).fill("000000");
    await page.waitForTimeout(500);
    assert.deepEqual(claims, [], "6 digits alone do not start anything");
    assert.equal(await page.locator(".shoot-screen").count(), 0);
    // Mã sai: báo lỗi và xoá để nhập lại.
    await start.click();
    await page.getByText("Mã chụp không đúng.").first().waitFor();
    assert.equal(await page.getByRole("textbox", { name: "Mã chụp" }).inputValue(), "");
    for (const digit of "123456") await page.getByRole("button", { name: digit, exact: true }).click();
    await page.waitForTimeout(500);
    assert.equal(claims.length, 1, "the keypad's 6th digit does not send the code either");
    await start.click();
    await page.locator(".shoot-screen").waitFor();
    assert.deepEqual(claims.map((c) => c.code), ["000000", "123456"]);
    // Mã đúng: màn chụp chờ khách bấm "Bắt đầu chụp" (27/11) — chưa đếm 3‑2‑1, máy chủ chưa tính giờ.
    await page.getByRole("heading", { name: "Sẵn sàng chụp chưa?" }).waitFor();
    await page.waitForTimeout(4500);
    assert.equal(starts, 0, "nothing starts until the guest presses the button");
    assert.equal(await page.locator(".shoot-screen.phase-ready").count(), 1);
    assert.equal(await page.locator(".shoot-timer strong").innerText(), "10:00", "the package time is shown, not running");
    await page.screenshot({ path: resolve(captures, "shoot-waiting-start-1366.png") });
    await page.getByRole("button", { name: "Bắt đầu chụp" }).click();
    await page.locator(".shoot-screen.phase-shoot").waitFor({ timeout: 10000 });
    assert.equal(starts, 1);
    assert.equal(await page.getByText("Sẵn sàng chụp chưa?").count(), 0);
    assert.deepEqual(errors, []);
  } finally { await page.close(); }
});

test("photobooth room: touch → cash → sheet type → count → bill reader; enough money opens the session", async () => {
  const sales = [];
  const { page, errors } = await openKiosk(
    { _id: "room-1", flip: "device", kind: "photobooth", paymentTest: true, cashCheckoutReady: true },
    {
      "/kiosk/sale": (route, body) => {
        sales.push(body);
        return route.fulfill({ status: 201, json: { booking, captureToken: "fixture-capture", accessToken: "fixture-album" } });
      },
    },
  );
  try {
    await page.getByRole("heading", { name: "Chọn cách thanh toán" }).waitFor();
    await page.getByRole("button", { name: /Tiền mặt/ }).click();
    await page.getByRole("heading", { name: "Chọn loại tờ" }).waitFor();
    // Phòng photobooth chỉ bán tờ bé / tờ to; gói 20 × 30 là của phòng Selfbooth.
    assert.equal(await page.getByRole("button", { name: /Selfbooth/ }).count(), 0);
    await page.getByRole("button", { name: /Khung nhỏ/ }).click();
    await page.getByRole("button", { name: /Tiếp tục/ }).click();
    await page.getByRole("heading", { name: "Chọn số lượng" }).waitFor();
    assert.equal(await page.locator(".kiosk-counter output").innerText(), "2");
    await page.getByRole("button", { name: "Tăng số bản in" }).click();
    assert.equal(await page.locator(".kiosk-counter output").innerText(), "4");
    await page.getByRole("button", { name: /Thanh toán tiền mặt/ }).click();
    await page.getByRole("heading", { name: "Thử thanh toán" }).waitFor();
    assert.match(await page.locator(".pay-board").innerText(), /90\.000/);
    // Chế độ thử: giả lập đút 2 tờ 50.000 — đủ 90.000 thì tự mở lượt chụp.
    await page.getByRole("button", { name: /50\.000/ }).click();
    assert.equal(sales.length, 0);
    await page.getByRole("button", { name: /50\.000/ }).click();
    await page.locator(".shoot-screen").waitFor();
    // Trả tiền xong cũng như nhập mã: chờ khách bấm "Bắt đầu chụp".
    await page.getByRole("heading", { name: "Sẵn sàng chụp chưa?" }).waitFor();
    assert.equal(sales.length, 1);
    assert.equal(sales[0].package, "pack-strip");
    assert.equal(sales[0].prints, 2, "two 10 × 15 sheets = four small prints");
    assert.equal(sales[0].expectedTotal, 90000);
    assert.equal(sales[0].skip, true);
    assert.deepEqual(errors, []);
  } finally { await page.close(); }
});

const staleSale = (bills = []) => ({
  pack: { _id: "pack-full", name: "Khung to", printSize: "full", price: 100000, prints: 2, shots: 4 },
  prints: 4, extraPrintPrice: 20000, stage: "pay", requestKey: "stale-key", bills,
});

test("Photobooth keeps shutter settings visible while webcam testing is enabled", async () => {
  const { page, errors } = await openKiosk({ _id: "room-1", kind: "photobooth" }, {}, { webcam: true, start: false });
  try {
    await page.getByText("Cài đặt máy chụp (nhân viên)").click();
    const webcam = page.getByRole("checkbox", { name: /Thử máy bằng webcam máy tính/ });
    assert.equal(await webcam.isChecked(), true);
    await page.getByText("Hẹn giờ chụp", { exact: true }).click();
    await page.getByRole("button", { name: "Tắt chế độ thử webcam" }).click();
    assert.equal(await webcam.isChecked(), false);
    assert.equal(await page.getByText("Hẹn giờ chụp", { exact: true }).isVisible(), true);
    const section = page.locator(".kiosk-shutter-settings");
    assert.match(await section.innerText(), /Chụp hẹn giờ cách quãng \(INTERVAL TIMER SHOOTING\)[\s\S]*0h 00m 05s[\s\S]*NUMBER OF TIMES[\s\S]*START WAITING TIME/);
    await section.getByText("Mục hẹn giờ cách quãng bị xám", { exact: true }).click();
    assert.match(await section.innerText(), /DRIVE đã ở S.*B \(Bulb\)[\s\S]*rút cáp USB nối Fuji với máy tính/);
    await section.getByText("Dây bấm cắm vào Fuji X‑T3", { exact: true }).click();
    assert.match(await section.innerText(), /Dây bấm cắm vào Fuji[\s\S]*2 SEC.*10 SEC/);
    assert.equal(await section.getByRole("button", { name: "Kết nối mạch chụp" }).isVisible(), false);
    assert.deepEqual(errors, []);
  } finally { await page.close(); }
});

function mockShutter(context, mode) {
  return context.addInitScript((mode) => {
    localStorage.setItem("kiosk-shutter-delay", mode);
    localStorage.setItem("kiosk-sound", "0");
    localStorage.setItem("serial-port-shutter", JSON.stringify({ vendor: 0x2341, product: 0x8036, index: 0 }));
    window.shutterCommands = [];
    const port = {
      getInfo: () => ({ usbVendorId: 0x2341, usbProductId: 0x8036 }),
      async open() {
        let output;
        this.readable = new ReadableStream({ start(controller) { output = controller; } });
        this.writable = new WritableStream({ write(bytes) {
          const command = new TextDecoder().decode(bytes).trim();
          window.shutterCommands.push(command);
          const reply = command === "SHUTTER?" ? "SHUTTER READY" : command === "SHOOT" ? "SHOT" : "";
          if (reply) output.enqueue(new TextEncoder().encode(reply + "\r\n"));
        } });
      },
      async close() { this.readable = null; this.writable = null; },
    };
    Object.defineProperty(navigator, "serial", { value: { getPorts: async () => [port] } });
  }, mode);
}

test("Photobooth lets a guest cancel the timer, then fires the verified camera port once", async () => {
  const context = await browser.newContext();
  await mockShutter(context, "3");
  let currentBooking = booking;
  try {
    const { page, errors } = await openKiosk({ _id: "room-1", kind: "photobooth" }, {
      "/kiosk/claim": (route) => route.fulfill({ json: { booking, captureToken: "camera", accessToken: "album" } }),
      "/kiosk/start": (route) => {
        const now = Date.now();
        currentBooking = { ...booking, captureStartedAt: new Date(now).toISOString(), captureEndsAt: new Date(now + 600000).toISOString() };
        return route.fulfill({ json: { serverTime: now, booking: currentBooking } });
      },
      "/kiosk/state": (route) => route.fulfill({ json: { serverTime: Date.now(), booking: currentBooking } }),
    }, { context });
    await page.getByRole("button", { name: /Nhập mã/ }).click();
    await page.getByRole("textbox", { name: "Mã chụp" }).fill("123456");
    await page.getByRole("button", { name: /Xác nhận mã/ }).click();
    await page.getByRole("button", { name: "Bắt đầu chụp" }).click();
    const timed = page.getByRole("button", { name: /Chụp sau 3s/ });
    const cancel = page.getByRole("button", { name: "Hủy hẹn giờ" });
    assert.deepEqual(await page.evaluate(() => window.shutterCommands), []);
    await timed.click();
    await cancel.click();
    assert.deepEqual(await page.evaluate(() => window.shutterCommands), ["SHUTTER?"]);
    await timed.click();
    await cancel.waitFor();
    assert.deepEqual(await page.evaluate(() => window.shutterCommands), ["SHUTTER?", "SHUTTER?"]);
    await page.locator(".shoot-end-wrap").getByRole("status").filter({ hasText: "Đang nhận ảnh" }).waitFor();
    assert.deepEqual(await page.evaluate(() => window.shutterCommands), ["SHUTTER?", "SHUTTER?", "SHOOT"]);
    assert.equal(await timed.isDisabled(), true);
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test("Photobooth auto mode counts down again and waits for the previous JPEG before firing", async () => {
  const context = await browser.newContext();
  await mockShutter(context, "auto-5");
  const autoBooking = { ...booking, shots: 2 };
  let currentBooking = autoBooking;
  try {
    const { page, errors } = await openKiosk({ _id: "room-1", kind: "photobooth" }, {
      "/kiosk/claim": (route) => route.fulfill({ json: { booking: autoBooking, captureToken: "camera", accessToken: "auto-album" } }),
      "/kiosk/start": (route) => {
        const now = Date.now();
        currentBooking = { ...autoBooking, captureStartedAt: new Date(now).toISOString(), captureEndsAt: new Date(now + 600000).toISOString() };
        return route.fulfill({ json: { serverTime: now, booking: currentBooking } });
      },
      "/kiosk/state": (route) => route.fulfill({ json: { serverTime: Date.now(), booking: currentBooking } }),
    }, { context });
    const commands = () => page.evaluate(() => window.shutterCommands);
    const emitJpeg = (number) => page.evaluate(async (number) => {
      const canvas = document.createElement("canvas");
      canvas.width = 640;
      canvas.height = 480;
      const image = canvas.getContext("2d");
      image.fillStyle = number === 1 ? "#843" : "#48a";
      image.fillRect(0, 0, canvas.width, canvas.height);
      const jpeg = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", .95));
      const folder = await navigator.storage.getDirectory();
      const file = await folder.getFileHandle(`FUJI000${number}.JPG`, { create: true });
      const writer = await file.createWritable();
      await writer.write(jpeg);
      await writer.close();
    }, number);
    await page.getByRole("button", { name: /Nhập mã/ }).click();
    await page.getByRole("textbox", { name: "Mã chụp" }).fill("123456");
    await page.getByRole("button", { name: /Xác nhận mã/ }).click();
    const start = page.getByRole("button", { name: "Bắt đầu chụp", exact: true });
    await start.waitFor();
    assert.deepEqual(await commands(), []);
    await start.click();
    const countdown = page.locator(".shoot-count");
    await countdown.filter({ hasText: /^5$/ }).waitFor();
    assert.deepEqual(await commands(), ["SHUTTER?"]);
    await page.waitForFunction(() => window.shutterCommands.includes("SHOOT"));
    await countdown.filter({ hasText: /^5$/ }).waitFor();
    await page.locator(".shoot-end-wrap").getByText("Đang nhận ảnh…").waitFor();
    assert.deepEqual(await commands(), ["SHUTTER?", "SHOOT"]);
    await emitJpeg(1);
    await page.waitForFunction(() => window.shutterCommands.filter((command) => command === "SHOOT").length === 2);
    await emitJpeg(2);
    await page.locator(".shoot-screen").waitFor({ state: "detached" });
    assert.deepEqual(await commands(), ["SHUTTER?", "SHOOT", "SHOOT"]);
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test("closing the Photobooth tab after a cash sale error starts a new checkout at zero", async () => {
  const context = await browser.newContext();
  const sales = [];
  const room = { _id: "room-1", flip: "device", kind: "photobooth", cashCheckoutReady: true };
  const handlers = {
    "/kiosk/sale": (route, body) => {
      sales.push(body);
      if (sales.length === 1) return route.fulfill({ status: 409, json: { message: "Giá vừa thay đổi." } });
      return route.fulfill({ status: 201, json: { booking, captureToken: "fixture-capture", accessToken: "fixture-album" } });
    },
  };
  const chooseCash = async (page) => {
    await page.getByRole("heading", { name: "Chọn cách thanh toán" }).waitFor();
    await page.getByRole("button", { name: /Tiền mặt/ }).click();
    await page.getByRole("button", { name: /Khung to/ }).click();
    await page.getByRole("button", { name: /Tiếp tục/ }).click();
    await page.getByRole("button", { name: /Thanh toán tiền mặt/ }).click();
    await page.getByRole("heading", { name: "Đút tiền để bắt đầu chụp" }).waitFor();
  };
  const insertBill = (page) => page.keyboard.press("1");
  try {
    const first = await openKiosk(room, handlers, { context, webcam: true });
    await first.page.evaluate(() => {
      localStorage.setItem("kiosk-bill", JSON.stringify({ protocol: "keyboard", pulseValue: 50000 }));
    });
    await chooseCash(first.page);
    await insertBill(first.page);
    await first.page.locator(".pay-received").filter({ hasText: "50.000" }).waitFor();

    await first.page.reload();
    await first.page.getByRole("button", { name: "Chạm để bắt đầu" }).click();
    await first.page.getByRole("heading", { name: "Đút tiền để bắt đầu chụp" }).waitFor();
    assert.match(await first.page.locator(".pay-received").innerText(), /50\.000/);
    await insertBill(first.page);
    await first.page.getByText("Giá vừa thay đổi.").first().waitFor();
    assert.equal(sales.length, 1);
    // Dữ liệu của bản cũ có thể vẫn còn trên cùng trình duyệt.
    await first.page.evaluate(() => localStorage.setItem("kiosk-sale", sessionStorage.getItem("kiosk-sale")));
    await first.page.close();

    const second = await openKiosk(room, handlers, { context, webcam: true });
    await chooseCash(second.page);
    assert.match(await second.page.locator(".pay-received").innerText(), /^0\s*₫$/);
    await insertBill(second.page);
    await second.page.locator(".pay-received").filter({ hasText: "50.000" }).waitFor();
    assert.equal(sales.length, 1);
    await insertBill(second.page);
    await second.page.getByRole("heading", { name: "Sẵn sàng chụp chưa?" }).waitFor();
    assert.equal(sales.length, 2);
    assert.notEqual(sales[1].requestKey, sales[0].requestKey);
    assert.deepEqual(sales[1].bills.map((bill) => bill.amount), [50000, 50000]);
    assert.equal(sales[1].skip, false);
    assert.deepEqual([...first.errors, ...second.errors], []);
  } finally { await context.close(); }
});

test("a selfbooth room drops a cash sale left from the photobooth flow and opens the code screen", async () => {
  const { page, errors } = await openKiosk({ _id: "room-1", flip: "device", kind: "selfbooth" }, {}, { sale: staleSale() });
  try {
    await page.getByRole("heading", { name: "Nhập mã Selfbooth" }).waitFor();
    assert.equal(await page.locator(".pay-screen").count(), 0);
    assert.equal(await page.evaluate(() => sessionStorage.getItem("kiosk-sale")), null, "the stale sale is gone");
    assert.deepEqual(errors, []);
  } finally { await page.close(); }
});

test("the same tab keeps inserted cash even if the room switches to selfbooth", async () => {
  const bills = [{ amount: 50000, at: "2026-10-30T13:00:00.000Z" }];
  const { page, errors } = await openKiosk({ _id: "room-1", flip: "device", kind: "selfbooth" }, {}, { sale: staleSale(bills) });
  try {
    await page.getByRole("heading", { name: "Thanh toán tiền mặt" }).waitFor();
    assert.match(await page.locator(".pay-board").innerText(), /50\.000/);
    assert.notEqual(await page.evaluate(() => sessionStorage.getItem("kiosk-sale")), null);
    assert.deepEqual(errors, []);
  } finally { await page.close(); }
});

test("selfbooth (Selfbooth) room: touch → enter the code bought at the counter → shoot screen with the gold border", async () => {
  const claims = [];
  const selfboothBooking = { ...booking, packageName: "Selfbooth đôi", printSize: "large", selectCount: 2, prints: 1, captureDuration: 5 };
  const { page, errors } = await openKiosk({ _id: "room-1", flip: "device", kind: "selfbooth" }, {
    "/kiosk/claim": (route, body) => {
      claims.push(body);
      // Mã của gói photobooth không mở ở phòng Selfbooth (máy chủ báo lỗi, mã vẫn còn).
      if (body.code !== "654321")
        return route.fulfill({ status: 400, json: { message: "Mã này dành cho phòng Photobooth, không dùng ở phòng Selfbooth." } });
      return route.fulfill({ json: { booking: selfboothBooking, captureToken: "fixture-capture", accessToken: "fixture-album" } });
    },
    "/kiosk/selfbooth": () => assert.fail("the kiosk no longer sells Selfbooth layouts itself"),
    "/kiosk/start": route => route.fulfill({ json: { booking: { ...selfboothBooking,
      captureStartedAt: new Date().toISOString(), captureEndsAt: new Date(Date.now() + 5 * 60000).toISOString(),
    } } }),
  });
  try {
    // Không chọn layout, không chọn cách thanh toán: vào thẳng màn nhập mã (chữ tiệm đã sửa).
    await page.getByRole("heading", { name: "Nhập mã Selfbooth" }).waitFor();
    assert.equal(await page.getByRole("heading", { name: "Chọn cách thanh toán" }).count(), 0);
    assert.equal(await page.getByRole("heading", { name: "Chọn layout" }).count(), 0);
    assert.match(await page.locator(".flow-head p").innerText(), /thanh toán ở quầy/);
    // Giao diện Mellow chung (không bật giao diện cổ điển), không còn khung viền hoa văn vàng (bỏ 13/11).
    assert.equal(await page.evaluate(() => document.documentElement.dataset.kioskTheme), undefined);
    assert.equal(await page.locator(".code-card .ornament-corner").count(), 0);
    await page.getByRole('button', { name: 'Đóng thông báo' }).evaluateAll(buttons => buttons.forEach(button => button.click()));
    await page.locator('.toast').waitFor({ state: 'detached' });
    for (const viewport of [{ width: 1366, height: 768 }, { width: 1920, height: 1080 }, { width: 1024, height: 600 }]) {
      await page.setViewportSize(viewport);
      const layout = await page.locator('.code-card').evaluate(card => {
        const box = card.getBoundingClientRect(), submit = card.querySelector('button[type=submit]').getBoundingClientRect();
        return { left: box.left, right: box.right, top: box.top, bottom: submit.bottom, width: innerWidth, height: innerHeight };
      });
      assert.ok(layout.left >= 0 && layout.right <= layout.width && layout.top >= 0 && layout.bottom <= layout.height, JSON.stringify(layout));
      await page.mouse.move(0, 0);
      await page.screenshot({ path: resolve(captures, `code-${viewport.width}.png`), fullPage: true });
    }
    await page.setViewportSize({ width: 1366, height: 768 });
    // Quay lại: về màn chờ (phòng Selfbooth không có màn chọn cách thanh toán).
    await page.getByRole("button", { name: "Quay lại" }).click();
    await page.getByRole("button", { name: "Chạm để bắt đầu" }).click();
    await page.getByRole("heading", { name: "Nhập mã Selfbooth" }).waitFor();
    await page.getByRole("textbox", { name: "Mã chụp" }).fill("123456");
    await page.getByRole("button", { name: /Xác nhận mã/ }).click();
    await page.getByText("Mã này dành cho phòng Photobooth").first().waitFor();
    await page.setViewportSize({ width: 1024, height: 600 });
    const submitBottom = await page.locator('.code-card button[type=submit]').evaluate(button => button.getBoundingClientRect().bottom);
    assert.ok(submitBottom <= 600, 'an invalid code must not push the submit button below the kiosk screen');
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.getByRole("textbox", { name: "Mã chụp" }).fill("654321");
    await page.getByRole("button", { name: /Xác nhận mã/ }).click();
    // Màn chụp như Selfbooth: hình trực tiếp, cột bên có đồng hồ và ô ảnh vừa chụp.
    // Mã đúng: chờ khách bấm "Bắt đầu chụp" rồi mới tính giờ (27/11).
    await page.getByRole("button", { name: "Bắt đầu chụp" }).click();
    await page.locator(".shoot-screen.phase-shoot").waitFor();
    assert.equal(await page.locator(".shoot-stage .ornament-corner").count(), 0);
    assert.match(await page.locator(".shoot-timer").innerText(), /THỜI GIAN CÒN LẠI\s*\d\d:\d\d/);
    assert.deepEqual(claims.map((c) => c.code), ["123456", "654321"]);
    assert.deepEqual(errors, []);
  } finally { await page.close(); }
});

test("the shoot timer shows the package's time even when the booth PC clock is 3 minutes slow", async () => {
  // Máy chủ chạy trước máy chụp 3 phút. Gói 5 phút: đồng hồ phải bắt đầu từ 05:00 (trước đây hiện 08:00).
  const skew = 3 * 60000;
  const selfboothBooking = { ...booking, packageName: "Selfbooth đôi", printSize: "large", selectCount: 2, prints: 1, captureDuration: 5 };
  let started = null;
  const startedBooking = () => (started ??= { ...selfboothBooking,
    captureStartedAt: new Date(Date.now() + skew).toISOString(),
    captureEndsAt: new Date(Date.now() + skew + 5 * 60000).toISOString() });
  const { page, errors } = await openKiosk({ _id: "room-1", flip: "device", kind: "selfbooth" }, {
    "/kiosk/claim": (route) => route.fulfill({ json: { booking: selfboothBooking, captureToken: "fixture-capture", accessToken: "fixture-album" } }),
    "/kiosk/start": (route) => route.fulfill({ json: { booking: startedBooking(), serverTime: Date.now() + skew } }),
    "/kiosk/state": (route) => route.fulfill({ json: { booking: startedBooking(), serverTime: Date.now() + skew } }),
  });
  try {
    await page.getByRole("heading", { name: "Nhập mã Selfbooth" }).waitFor();
    await page.getByRole("textbox", { name: "Mã chụp" }).fill("654321");
    await page.getByRole("button", { name: /Xác nhận mã/ }).click();
    // Mã đúng: chờ khách bấm "Bắt đầu chụp" rồi mới tính giờ (27/11).
    await page.getByRole("button", { name: "Bắt đầu chụp" }).click();
    await page.locator(".shoot-screen.phase-shoot").waitFor();
    await page.waitForTimeout(1200);
    const shown = await page.locator(".shoot-timer strong").innerText();
    assert.ok(["05:00", "04:59", "04:58", "04:57"].includes(shown), `timer ${shown}`);
    assert.deepEqual(errors, []);
  } finally { await page.close(); }
});
