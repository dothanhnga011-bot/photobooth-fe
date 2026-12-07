import {
  baseName,
  FOLDER_ACCESS_HINT,
  isJpeg,
  isRaw,
  listCameraFiles,
  RAW_ONLY_MESSAGE,
} from "./folder.js";
import { finishedJpeg, hasReadableEnd, sameJpeg, sameSignature } from "./jpeg-end.js";
import { toLocalTime } from "./server-clock.js";

const CROWDED = 300;
// Không đọc được dấu kết thúc JPEG: tệp phải đứng yên ít nhất chừng này mới coi là ghi xong.
const STABLE_MS = 250;
// Ảnh thấy rõ là chưa có phần cuối: phần mềm máy ảnh đang ghi dở và ngừng một lúc (USB nghẽn). Thử đọc sớm chỉ ra ảnh
// hỏng và một thông báo lỗi trước mặt khách.
const UNFINISHED_MS = 1500;

// Scan only this session; stop before replacing the session or folder.
// Ảnh mới tới theo hai đường: trình duyệt báo ngay khi thư mục đổi (FileSystemObserver, Chrome 133+: vài ms) và
// quét lại mỗi 300 ms như trước (trình duyệt cũ, hoặc khi lần báo bị lỡ).
// startedAt: lúc khách bấm "Bắt đầu chụp" (giờ máy này). Máy chủ chỉ bắt đầu tính giờ sau 3‑2‑1, nhưng ảnh khách bấm
// dây trong lúc đếm cũng là ảnh của lượt này.
export function watchCameraFolder({
  folder,
  booking,
  startedAt,
  onPhoto,
  onPeek,
  notifyOnce,
  onScan,
  onScanSuccess,
  accessHint = FOLDER_ACCESS_HINT,
}) {
  let stopped = false,
    timer,
    observer = null,
    lastInfo = null,
    first = true;
  // Chỉ lấy ảnh chụp trong phiên này (bỏ ảnh cũ trong thư mục, ảnh chụp sau khi hết giờ). Giờ phiên là
  // giờ máy chủ; giờ sửa tệp ảnh là giờ máy này — đổi về cùng một đồng hồ (mini PC chạy nhanh vài phút thì
  // trước đây ảnh những phút cuối bị bỏ).
  const since =
    Math.min(Date.now(), toLocalTime(booking.captureStartedAt), startedAt ?? Infinity) -
    2000;
  const until = toLocalTime(booking.captureEndsAt) + 5000;
  const known = new Map();
  // Tệp RAW mới chưa có JPEG cùng tên: máy ảnh có thể đang để chỉ chụp RAW.
  const raws = new Map();
  // Ảnh JPEG mới xuất hiện trong phiên, ảnh đã nhận, tệp mới nhất thấy được.
  const fresh = new Set();
  let imported = 0,
    scans = 0,
    newest = null;
  const queue = [];
  let processing = false;
  // Thư mục đông (trên CROWDED tệp): ảnh có sẵn từ trước phiên (của khách trước) chỉ kiểm tra lại
  // 10 giây/lần thay vì mỗi giây; ảnh của phiên này vẫn mỗi giây (máy ảnh có thể ghi đè cùng tên).
  let crowded = false;
  const notDue = (entry) => Date.now() < entry.checkAt + (entry.old && crowded ? 9000 : 0);
  // Tệp máy ảnh đang ghi dở (chưa đọc được) cũng tính là ảnh chưa lưu.
  const unsaved = () => {
    let writing = 0;
    for (const entry of known.values())
      if (!entry.done && !entry.processing) writing++;
    return writing;
  };
  const report = (changes) => {
    if (stopped || (!lastInfo && !changes)) return;
    lastInfo = { ...lastInfo, ...changes, fresh: fresh.size, imported,
      newest: newest?.name.slice(-250), newestAt: newest?.at };
    onScan(lastInfo, unsaved());
  };
  // Continue observing newly written files while the previous JPEG is being
  // converted/saved. Process one file at a time to bound bitmap allocations.
  const processNext = () => {
    if (stopped || processing || !queue.length) return;
    processing = true;
    const { file, handle, path, entry } = queue.shift();
    entry.queued = false;
    entry.processing = true;
    // Nhận sớm (entry.end): phần mềm máy ảnh có thể vừa đổi giờ tệp, làm bản đã mở không đọc được nữa — mở lại.
    const early = Boolean(entry.end);
    Promise.resolve().then(async () => stopped ? false
      : onPhoto(early ? await handle.getFile() : file, path, { early })).then(
      (saved) => {
        if (saved) {
          entry.done = true;
          entry.checkAt = Date.now() + 1000;
          imported++;
        } else retryLater(entry, early);
      },
      () => retryLater(entry, early),
    ).finally(() => {
      entry.processing = false;
      processing = false;
      // Xem lại ngay tệp vừa nhận sớm hỏng, không đợi lần quét sau.
      if (early && !entry.done && !entry.patient) look(path, handle, true).catch(() => {}).then(processNext);
      else processNext();
    });
  };
  // Nhận sớm không thành (giờ tệp vừa đổi lúc đang đọc): thử lại ngay một lần, rồi quay về cách chắc chắn là đợi tệp
  // đứng yên.
  const retryLater = (entry, early) => {
    if (!early) entry.retryAt = Date.now() + 1000;
    else Object.assign(entry, { end: null, patient: Boolean(entry.again), again: true, at: Date.now() });
  };
  // Tệp mới (kể cả khi chưa ghi xong): xem thử ảnh nhỏ nhúng ở đầu tệp, không chờ hàng nhận ảnh. onPeek trả về false khi
  // phần đầu chưa đủ / chưa đọc được: lần xem sau thử lại.
  const peeks = new Set();
  const peek = (path, file) => {
    if (!onPeek || peeks.has(path)) return;
    peeks.add(path);
    Promise.resolve(onPeek(file, path)).catch(() => false).then((done) => { if (!done) peeks.delete(path); });
  };
  const enqueue = (path, handle, file, entry) => {
    entry.queued = true;
    queue.push({ file, handle, path, entry });
    processNext();
  };
  // Một tệp JPEG: bỏ qua / chờ ghi xong / đưa vào hàng nhận. changed: trình duyệt vừa báo tệp này đổi.
  const examine = async (path, handle, changed) => {
    const before = known.get(path);
    if (before?.queued || before?.processing) return;
    if (before?.done && !changed && notDue(before)) return;
    const file = await handle.getFile();
    if (stopped) return;
    const seen = known.get(path);
    if (seen?.queued || seen?.processing) return;
    if (!newest || file.lastModified >= newest.at)
      newest = { name: path, at: file.lastModified };
    // The camera agent can replace a JPEG at the same path. Cache the version,
    // not just the filename, including files ignored at session startup.
    if (seen?.done && seen.size === file.size && seen.time === file.lastModified) {
      seen.checkAt = Date.now() + 1000;
      return;
    }
    if (seen?.done && seen.end && await sameJpeg(file, seen.end).catch(() => false)) {
      Object.assign(seen, { size: file.size, time: file.lastModified, checkAt: Date.now() + 1000 });
      return;
    }
    if (seen?.done) fresh.add(path);
    if (!first && !seen) fresh.add(path);
    // Lần quét đầu: ảnh có sẵn là của khách trước — trừ ảnh chụp trong phiên này (trang
    // tải lại giữa phiên). Ảnh xuất hiện sau đó luôn thuộc phiên này, không dựa vào giờ
    // ghi trên tệp (có thể theo đồng hồ máy ảnh, lệch với máy tính).
    if (
      (!seen || seen.done) &&
      (first
        ? file.lastModified < since || file.lastModified > until
        : Date.now() > until)
    ) {
      known.set(path, {
        done: true, size: file.size, time: file.lastModified, old: true,
        checkAt: Date.now() + 1000,
      });
      return;
    }
    if (seen?.done) peeks.delete(path);
    if (!first) peek(path, file);
    let entry = seen;
    const moved = !seen || seen.done || !file.size || seen.size !== file.size || seen.time !== file.lastModified;
    if (moved) {
      entry = { size: file.size, time: file.lastModified, at: Date.now(), again: !seen?.done && seen?.again };
      known.set(path, entry);
    }
    // Đã có dấu kết thúc JPEG: nhận ngay. Lần quét đầu (trang vừa tải lại) vẫn đợi như thường.
    if (!first && !entry.patient) {
      const end = await finishedJpeg(file).catch(() => null);
      if (stopped || known.get(path) !== entry || entry.queued || entry.processing || entry.done) return;
      if (end) {
        // Tệp tạm vừa nhận xong được đổi tên: cùng một ảnh, không nhận lần hai. Bản kia còn đang nhận thì chờ —
        // nếu nó hỏng giữa chừng (tên cũ không còn) thì lần xem sau nhận tệp này.
        const twin = [...known.values()].find((other) => other !== entry && sameSignature(other.end, end));
        if (twin && !twin.done) return;
        entry.end = end;
        if (twin) Object.assign(entry, { done: true, checkAt: Date.now() + 1000 });
        else enqueue(path, handle, file, entry);
        return;
      }
    }
    // Đợi máy ảnh ghi xong tệp: kích thước không đổi giữa hai lần xem cách nhau đủ lâu.
    const wait = !first && !entry.patient && hasReadableEnd(file) ? UNFINISHED_MS : STABLE_MS;
    if (moved || Date.now() - entry.at < wait) return;
    if (entry.retryAt && Date.now() < entry.retryAt) return;
    enqueue(path, handle, file, entry);
  };
  // Mỗi tệp chỉ xem một lượt một lúc (lần quét và lần báo có thể trùng nhau); báo tới giữa chừng thì xem lại.
  const looking = new Map();
  const look = async (path, handle, changed = false) => {
    const running = looking.get(path);
    if (running) {
      running.again ||= changed;
      return;
    }
    const turn = { again: false };
    looking.set(path, turn);
    try {
      await examine(path, handle, changed);
      while (turn.again && !stopped) {
        turn.again = false;
        await examine(path, handle, true);
      }
    } finally {
      looking.delete(path);
    }
  };
  // Tệp tạm đổi tên / bị xoá trước khi nhận: không còn là ảnh đang chờ.
  const forget = (path) => {
    const entry = known.get(path);
    if (entry && !entry.done && !entry.queued && !entry.processing) {
      known.delete(path);
      peeks.delete(path);
    }
  };
  const onChange = async (records) => {
    const paths = new Map();
    for (const { type, changedHandle, relativePathComponents: parts = [], relativePathMovedFrom: from } of records) {
      if (from?.length) forget(from.join("/"));
      const path = parts.join("/");
      if (type === "disappeared") forget(path);
      else if (changedHandle?.kind === "file" && isJpeg(path) && parts.length <= 2 &&
        !parts.some((name) => name.startsWith("."))) paths.set(path, changedHandle);
    }
    // Tệp đang bị khóa / vừa đổi tên: lần báo sau hoặc lần quét kế tiếp xem lại.
    await Promise.all([...paths].map(([path, handle]) => look(path, handle, true).catch(() => {})));
    report();
  };
  const observe = () => {
    if (observer || typeof FileSystemObserver !== "function") return;
    try {
      observer = new FileSystemObserver((records) => { if (!stopped) onChange(records); });
      Promise.resolve(observer.observe(folder, { recursive: true })).catch(() => {});
    } catch { /* trình duyệt không theo dõi được thư mục này: vẫn quét định kỳ */ }
  };
  const scan = async () => {
    const started = Date.now();
    const jpegs = new Set(), present = new Set();
    let rawCount = 0,
      problem = "";
    try {
      for await (const [path, handle] of listCameraFiles(folder)) {
        if (stopped) return;
        present.add(path);
        if (isRaw(path)) {
          rawCount++;
          if (!known.has(path)) {
            known.set(path, { done: true });
            if (!first) raws.set(baseName(path), Date.now());
          }
          continue;
        }
        jpegs.add(baseName(path));
        // Một tệp không đọc được (đang bị khóa, tệp hỏng…) không chặn các ảnh khác.
        try {
          await look(path, handle);
        } catch (e) {
          problem = `${path}: ${e.message}`;
        }
      }
      for (const [path, entry] of known)
        if (!present.has(path) && entry.at < started) forget(path);
      if (first) observe();
      first = false;
      for (const [base, at] of raws)
        if (jpegs.has(base)) raws.delete(base);
        else if (Date.now() - at > 4000) {
          raws.delete(base);
          notifyOnce("raw", "warning", RAW_ONLY_MESSAGE, 12000);
        }
      onScanSuccess();
    } catch (e) {
      problem = e.message || String(e);
      notifyOnce(
        "folder",
        "error",
        `Không đọc được thư mục ảnh của máy ảnh: ${problem}. ${accessHint}`,
        15000,
      );
    } finally {
      if (!stopped) {
        scans++;
        report({
          folder: folder.name.slice(0, 200),
          jpegs: jpegs.size,
          raws: rawCount,
          scans,
          error: problem.slice(0, 380),
        });
        crowded = jpegs.size + rawCount > CROWDED;
        // Quét lâu (thư mục rất đông, máy yếu): nghỉ gấp đôi thời gian quét, tối đa 2 giây.
        timer = setTimeout(scan, Math.min(2000, Math.max(300, (Date.now() - started) * 2)));
      }
    }
  };
  scan();
  return () => {
    stopped = true;
    clearTimeout(timer);
    observer?.disconnect();
    queue.length = 0;
  };
}
