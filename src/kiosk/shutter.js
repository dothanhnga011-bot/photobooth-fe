import { rememberPort, savedPort } from "./serial-ports.js";

export const SHUTTER_SKETCH_URL = "/downloads/bill-acceptor-pulse.ino";
export const SHUTTER_DELAY_KEY = "kiosk-shutter-delay";
export const SHUTTER_DELAYS = [0, 3, 5, 10];
export const AUTO_SHUTTER_MODE = "auto-5";
export const AUTO_SHUTTER_SECONDS = 5;
export const shutterSupported = typeof navigator !== "undefined" && "serial" in navigator;

export function readShutterMode() {
  const saved = globalThis.localStorage?.getItem(SHUTTER_DELAY_KEY);
  if (saved === AUTO_SHUTTER_MODE) return saved;
  const delay = Number(saved);
  return SHUTTER_DELAYS.includes(delay) ? delay : 0;
}

export const hasShutterPort = () => Boolean(localStorage.getItem("serial-port-shutter"));

async function writeLine(port, line) {
  const writer = port.writable.getWriter();
  try { await writer.write(new TextEncoder().encode(`\n${line}\n`)); }
  finally { writer.releaseLock(); }
}

async function expectReply(reader, reply, send, { timeout, retries = [] }) {
  let buffer = "";
  const timers = [];
  const decoder = new TextDecoder();
  const wait = async () => {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return false;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop().slice(-128);
      if (lines.some((line) => line.trim() === reply)) return true;
    }
  };
  try {
    return await Promise.race([
      wait(),
      new Promise((resolve, reject) => {
        send().catch(reject);
        for (const delay of retries) timers.push(setTimeout(() => send().catch(reject), delay));
        timers.push(setTimeout(() => resolve(false), timeout));
      }),
    ]);
  } finally {
    timers.forEach(clearTimeout);
  }
}

let busy = false, selectedPort;
async function withShutter(choose, action) {
  if (!shutterSupported) throw new Error("Dùng Chrome hoặc Edge để kết nối mạch chụp.");
  if (busy) throw new Error("Mạch chụp đang bận.");
  busy = true;
  let port, reader, opened = false;
  try {
    port = choose ? await navigator.serial.requestPort() : await savedPort("shutter", {
      preferred: selectedPort, unique: true,
    });
    if (!port) throw new Error("Chưa nhận được cổng mạch chụp. Cắm lại USB hoặc chọn đúng cổng Arduino.");
    if (port === await savedPort("bill")) throw new Error("Hãy chọn cổng riêng của mạch chụp.");
    try {
      await port.open({ baudRate: 9600 });
    } catch (error) {
      if (["InvalidStateError", "NetworkError"].includes(error.name))
        throw new Error("Không mở được cổng. Đóng Arduino IDE hoặc tab khác đang dùng cổng rồi thử lại.", { cause: error });
      throw error;
    }
    opened = true;
    await port.setSignals?.({ dataTerminalReady: true })?.catch(() => {});
    reader = port.readable.getReader();
    const identified = await expectReply(reader, "SHUTTER READY", () => writeLine(port, "SHUTTER?"), {
      timeout: 3200, retries: [800, 2200],
    });
    if (!identified) throw new Error("Mạch chụp chưa trả lời. Chọn cổng Arduino đã nạp chương trình hẹn giờ.");
    if (choose) {
      await rememberPort("shutter", port);
      selectedPort = port;
    }
    return action ? await action(port, reader) : port;
  } finally {
    try {
      if (reader) {
        await reader.cancel().catch(() => {});
        reader.releaseLock();
      }
      if (opened) await port.close().catch(() => {});
    } finally {
      busy = false;
    }
  }
}

export const chooseShutterPort = () => withShutter(true);
export const checkShutterPort = () => withShutter(false);

export function withShutterRelease(action) {
  return withShutter(false, (port, reader) => action(async () => {
    if (!port.writable) throw new Error("Mạch chụp vừa ngắt kết nối.");
    const shot = await expectReply(reader, "SHOT", () => writeLine(port, "SHOOT"), { timeout: 2500 });
    if (!shot) throw new Error("Chưa nhận xác nhận từ mạch chụp. Hãy kiểm tra ảnh trước khi thử lại.");
    return true;
  }));
}

export const fireShutter = (ready = () => true) => withShutterRelease(async (release) =>
  (await ready()) && release());
