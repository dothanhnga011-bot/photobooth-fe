import { useCallback, useEffect, useRef, useState } from "react";
import { ImagePlus, RefreshCw, Send, X } from "lucide-react";
// Font dễ thương có đủ dấu tiếng Việt: Pacifico (tiêu đề) + Be Vietnam Pro (chữ thường, khai báo sẵn trong index.html).
import "@fontsource/pacifico/latin-400.css";
import "@fontsource/pacifico/vietnamese-400.css";
import "./projector.css";
import { MAX_PHOTOS, PrepError, guestSession, newUploadId, preparePhoto, summarize } from "./photo-prep.js";
import { fetchStatus, uploadPhoto } from "./guest-api.js";

const SENT_KEY = "projector-sent";
const readSent = () => {
  try {
    const ids = JSON.parse(sessionStorage.getItem(SENT_KEY) || "[]");
    return Array.isArray(ids) ? ids.filter((id) => /^[a-f\d]{24}$/i.test(id)).slice(0, 8) : [];
  } catch {
    return [];
  }
};
const saveSent = (ids) => {
  try { sessionStorage.setItem(SENT_KEY, JSON.stringify(ids)); } catch { /* bộ nhớ đầy / chế độ riêng tư */ }
};

let nextKey = 1;

export function GuestProjector() {
  const session = useRef(guestSession()).current;
  const input = useRef(null);
  const [items, setItems] = useState([]); // { key, status: "preparing" | "ready" | "error", blob, url, error, uploadId, id }
  const [notice, setNotice] = useState("");
  const [sending, setSending] = useState(false);
  const [progress, setProgress] = useState({ done: 0, total: 0, fraction: 0 });
  const [sendError, setSendError] = useState("");
  const [sentIds, setSentIds] = useState(readSent);
  const [statuses, setStatuses] = useState([]);
  const itemsRef = useRef(items);
  itemsRef.current = items;

  useEffect(() => {
    const previous = document.title;
    document.title = "Gửi ảnh lên màn hình";
    return () => { document.title = previous; };
  }, []);
  // Giải phóng ảnh xem trước khi rời trang.
  useEffect(() => () => itemsRef.current.forEach((item) => item.url && URL.revokeObjectURL(item.url)), []);

  const patchItem = useCallback((key, patch) =>
    setItems((list) => list.map((item) => (item.key === key ? { ...item, ...patch } : item))), []);

  async function choose(event) {
    const files = [...(event.target.files || [])];
    event.target.value = "";
    if (!files.length) return;
    const room = MAX_PHOTOS - itemsRef.current.length;
    setNotice(files.length > room ? `Mỗi lần gửi tối đa ${MAX_PHOTOS} ảnh nên mình chỉ lấy ${room} ảnh đầu thôi nhé.` : "");
    const added = files.slice(0, Math.max(0, room)).map((file) => ({ key: nextKey++, file, status: "preparing", uploadId: newUploadId() }));
    if (!added.length) return;
    setSendError("");
    setItems((list) => [...list, ...added]);
    // Xử lý lần lượt: mỗi ảnh gốc có thể rất lớn, làm cùng lúc dễ hết bộ nhớ điện thoại.
    for (const item of added) {
      try {
        const { blob } = await preparePhoto(item.file);
        patchItem(item.key, { status: "ready", blob, url: URL.createObjectURL(blob), file: null });
      } catch (error) {
        patchItem(item.key, { status: "error", file: null, error: error instanceof PrepError ? error.message : "Không đọc được ảnh này." });
      }
    }
  }

  const remove = (key) => {
    setItems((list) => {
      const gone = list.find((item) => item.key === key);
      if (gone?.url) URL.revokeObjectURL(gone.url);
      return list.filter((item) => item.key !== key);
    });
    setNotice("");
    setSendError("");
  };
  const clearAll = () => {
    itemsRef.current.forEach((item) => item.url && URL.revokeObjectURL(item.url));
    setItems([]);
    setNotice("");
    setSendError("");
  };

  async function send() {
    if (sending) return;
    const list = itemsRef.current.filter((item) => item.status === "ready");
    if (!list.length) return;
    setSending(true);
    setSendError("");
    const total = list.length;
    let done = list.filter((item) => item.id).length;
    setProgress({ done, total, fraction: 0 });
    try {
      // Ảnh đã gửi xong ở lần trước (item.id) không gửi lại khi bấm "Thử lại".
      for (const item of list.filter((entry) => !entry.id)) {
        const result = await uploadPhoto(item.blob, {
          session,
          uploadId: item.uploadId,
          onProgress: (fraction) => setProgress({ done, total, fraction }),
        });
        patchItem(item.key, { id: result.id });
        item.id = result.id;
        done++;
        setProgress({ done, total, fraction: 0 });
      }
      const ids = itemsRef.current.filter((item) => item.id).map((item) => item.id);
      saveSent(ids);
      setSentIds(ids);
      setStatuses(ids.map((id) => ({ id, state: "waiting", ahead: 0 })));
      clearAll();
    } catch (error) {
      setSendError(error.message);
      // Ảnh bị máy chủ từ chối (không phải lỗi mạng) thì đánh dấu để khách bỏ ảnh đó đi.
      if (error.retry === false) {
        const bad = list.find((item) => !item.id);
        if (bad) patchItem(bad.key, { status: "error", error: error.message });
      }
    } finally {
      setSending(false);
    }
  }

  // Theo dõi trạng thái ảnh đã gửi: 2 giây một lần, tạm dừng khi màn hình điện thoại tắt / chuyển tab.
  useEffect(() => {
    if (!sentIds.length) return undefined;
    let stopped = false;
    let timer;
    const controller = new AbortController();
    const poll = async () => {
      if (stopped) return;
      if (!document.hidden) {
        try {
          const photos = await fetchStatus(sentIds, session, controller.signal);
          if (!stopped) setStatuses(photos);
        } catch { /* mất mạng: giữ trạng thái cũ, lần sau hỏi lại */ }
      }
      if (!stopped) timer = setTimeout(poll, 2000);
    };
    poll();
    const wake = () => { if (!document.hidden) { clearTimeout(timer); poll(); } };
    document.addEventListener("visibilitychange", wake);
    return () => {
      stopped = true;
      clearTimeout(timer);
      controller.abort();
      document.removeEventListener("visibilitychange", wake);
    };
  }, [sentIds, session]);

  function again() {
    saveSent([]);
    setSentIds([]);
    setStatuses([]);
    setSendError("");
  }

  const ready = items.filter((item) => item.status === "ready");
  const preparing = items.some((item) => item.status === "preparing");
  const percent = progress.total ? Math.round(((progress.done + progress.fraction) / progress.total) * 100) : 0;

  return (
    <div className="pg-page">
      <div className="pg-card">
        <p className="pg-kicker">Mellow Photobooth</p>
        <h1 className="pg-title">Gửi ảnh lên màn hình</h1>
        {sentIds.length ? (
          <SentView statuses={statuses} onAgain={again} />
        ) : (
          <>
            <p className="pg-lead">
              Chọn tối đa {MAX_PHOTOS} ảnh trong điện thoại, bấm gửi là ảnh hiện lên màn hình của tiệm sau vài giây.
            </p>
            <input ref={input} className="pg-file" type="file" accept="image/*,.heic,.heif" multiple onChange={choose}
              disabled={sending} aria-hidden="true" tabIndex={-1} />
            {items.length < MAX_PHOTOS && (
              <button type="button" className="pg-button pg-big" onClick={() => input.current?.click()} disabled={sending}>
                <ImagePlus size={26} aria-hidden="true" /> {items.length ? "Chọn thêm ảnh" : "Chọn ảnh"}
              </button>
            )}
            {notice && <p className="pg-note" role="status">{notice}</p>}
            {items.length > 0 && (
              <>
                <ul className="pg-grid" aria-label="Ảnh đã chọn">
                  {items.map((item) => (
                    <li key={item.key} className={`pg-thumb pg-${item.status}`}>
                      {item.status === "ready" && <img src={item.url} alt="Ảnh đã chọn" />}
                      {item.status === "preparing" && <span className="pg-spin" role="status" aria-label="Đang xử lý ảnh" />}
                      {item.status === "error" && <span className="pg-thumb-error">{item.error}</span>}
                      {!sending && (
                        <button type="button" className="pg-remove" onClick={() => remove(item.key)} aria-label="Bỏ ảnh này">
                          <X size={18} aria-hidden="true" />
                        </button>
                      )}
                      {item.id && <span className="pg-sent-tag">Đã gửi</span>}
                    </li>
                  ))}
                </ul>
                {!sending && (
                  <button type="button" className="pg-link" onClick={clearAll}>Bỏ hết, chọn lại</button>
                )}
              </>
            )}
            {sending && (
              <div className="pg-progress" role="status" aria-live="polite">
                <div className="pg-bar"><span style={{ width: `${percent}%` }} /></div>
                <p>Đang gửi ảnh {Math.min(progress.done + 1, progress.total)}/{progress.total} · {percent}%</p>
              </div>
            )}
            {sendError && (
              <p className="pg-error" role="alert">{sendError}</p>
            )}
            {ready.length > 0 && (
              <button type="button" className="pg-button pg-confirm" onClick={send} disabled={sending || preparing}>
                {sendError && !sending ? <RefreshCw size={22} aria-hidden="true" /> : <Send size={22} aria-hidden="true" />}
                {sending ? "Đang gửi…" : preparing ? "Đang xử lý ảnh…" : sendError ? "Thử lại" : "Xác nhận gửi ảnh"}
              </button>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function SentView({ statuses, onAgain }) {
  const { phase, waiting, ahead } = summarize(statuses);
  return (
    <div className="pg-sent" role="status" aria-live="polite">
      {phase === "waiting" && (
        <>
          <div className="pg-pulse" aria-hidden="true" />
          <h2>Đang chờ chiếu</h2>
          <p>
            {waiting > 1 ? `Còn ${waiting} ảnh của bạn đang xếp hàng. ` : "Ảnh của bạn đang xếp hàng. "}
            {ahead > 0 ? `Phía trước còn ${ahead} ảnh của các bạn khác, ` : ""}bạn cứ để màn hình này mở nhé.
          </p>
        </>
      )}
      {phase === "showing" && (
        <>
          <div className="pg-heart" aria-hidden="true">♥</div>
          <h2>Ảnh của bạn đang được chiếu</h2>
          <p>Nhìn lên màn hình của tiệm nhé! Cảm ơn bạn đã gửi ảnh.</p>
        </>
      )}
      {phase === "done" && (
        <>
          <div className="pg-heart" aria-hidden="true">♥</div>
          <h2>Cảm ơn bạn đã gửi ảnh.</h2>
          <p>Ảnh của bạn đã được chiếu xong rồi.</p>
        </>
      )}
      <button type="button" className="pg-button pg-big" onClick={onAgain}>
        <ImagePlus size={26} aria-hidden="true" /> Gửi ảnh khác
      </button>
    </div>
  );
}
