// Máy nhận tiền và relay chụp đều là thiết bị USB-serial: mỗi thiết bị nhớ cổng nhân viên đã
// chọn (theo mã hãng / mã thiết bị USB và thứ tự) để lần sau tự mở đúng cổng, không nhầm sang nhau.
const keyOf = (name) => `serial-port-${name}`;
const infoOf = (port) => {
  const info = port.getInfo?.() || {};
  return { vendor: info.usbVendorId ?? null, product: info.usbProductId ?? null };
};
const same = (a, b) => a.vendor === b.vendor && a.product === b.product;

export async function choosePort(name) {
  const port = await navigator.serial.requestPort();
  await rememberPort(name, port);
  return port;
}

export async function rememberPort(name, port) {
  const ports = await navigator.serial.getPorts();
  const info = infoOf(port);
  const index = ports.filter((p) => same(infoOf(p), info)).indexOf(port);
  localStorage.setItem(keyOf(name), JSON.stringify({ ...info, index: Math.max(0, index) }));
}

export async function savedPort(name, { preferred, unique = false } = {}) {
  let saved;
  try {
    saved = JSON.parse(localStorage.getItem(keyOf(name)));
  } catch {
    saved = null;
  }
  if (!saved) return null;
  const matches = (await navigator.serial.getPorts()).filter((p) => same(infoOf(p), saved));
  if (matches.includes(preferred)) return preferred;
  if (unique && matches.length > 1) throw new Error("Có nhiều thiết bị USB cùng loại. Hãy chọn lại cổng.");
  return matches[saved.index] || matches[0] || null;
}
