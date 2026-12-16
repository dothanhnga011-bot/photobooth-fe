import { useCallback, useEffect, useRef, useState } from "react";
import { ImagePlus, RefreshCw, Send, X } from "lucide-react";
// Font dễ thương có đủ dấu tiếng Việt: Pacifico (tiêu đề) + Be Vietnam Pro (chữ thường, khai báo sẵn trong index.html).
import "@fontsource/pacifico/latin-400.css";
import "@fontsource/pacifico/vietnamese-400.css";
import "./projector.css";
import { MAX_PHOTOS, PrepError, guestSession, newUploadId, preparePhoto, summarize } from "./photo-prep.js";
import { fetchStatus, fetchTexts, uploadPhoto } from "./guest-api.js";
import { guestText } from "./texts.js";

const SENT_KEY = "projector-sent";
const TEXTS_KEY = "projector-texts";
// Nhớ chữ của lần trước để mở trang không bị nháy từ chữ mặc định sang chữ của tiệm.
const readTexts = () => {
  try { return JSON.parse(localStorage.getItem(TEXTS_KEY) || "{}"); } catch { return {}; }
};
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
  // Tải lại trang: chưa hỏi được máy chủ thì coi như đang chờ (không thoáng hiện "đã chiếu xong").
  const [statuses, setStatuses] = useState(() => sentIds.map((id) => ({ id, state: "waiting", ahead: 0 })));
  const itemsRef = useRef(items);
  itemsRef.current = items;

  const [texts, setTexts] = useState(readTexts);
  const t = guestText(texts);
  useEffect(() => {
    const controller = new AbortController();
    fetchTexts(controller.signal).then((value) => {
      setTexts(value);
      try { localStorage.setItem(TEXTS_KEY, JSON.stringify(value)); } catch { /* chế độ riêng tư */ }
    }).catch(() => { /* mất mạng: dùng chữ đang có */ });
    return () => controller.abort();
  }, []);
  const title = t("title");
  useEffect(() => {
    const previous = document.title;
    document.title = title;
    return () => { document.title = previous; };
  }, [title]);
  // Giải phóng ảnh xem trước khi rời trang.
  useEffect(() => () => itemsRef.current.forEach((item) => item.url && URL.revokeObjectURL(item.url)), []);

  const patchItem = useCallback((key, patch) =>
    setItems((list) => list.map((item) => (item.key === key ? { ...item, ...patch } : item))), []);

  async function choose(event) {
    const files = [...(event.target.files || [])];
    event.target.value = "";
    if (!files.length) return;
    const room = MAX_PHOTOS - itemsRef.current.length;
    setNotice(files.length > room ? t("limitNote", { max: MAX_PHOTOS, count: room }) : "");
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
      <div className="pg-lace pg-lace-top" aria-hidden="true" />
      <div className="pg-lace pg-lace-bottom" aria-hidden="true" />
      <div className="pg-hearts" aria-hidden="true">
        {[...Array(10)].map((_, index) => <i key={index}>♥</i>)}
      </div>
      <div className="pg-card">
        <p className="pg-kicker">{t("kicker")}</p>
        <h1 className="pg-title">{title}</h1>
        {sentIds.length ? (
          <SentView statuses={statuses} onAgain={again} t={t} />
        ) : (
          <>
            <p className="pg-lead">
              {t("lead", { max: MAX_PHOTOS })}
            </p>
            <input ref={input} className="pg-file" type="file" accept="image/*,.heic,.heif" multiple onChange={choose}
              disabled={sending} aria-hidden="true" tabIndex={-1} />
            {items.length < MAX_PHOTOS && (
              <button type="button" className="pg-button pg-big" onClick={() => input.current?.click()} disabled={sending}>
                <ImagePlus size={26} aria-hidden="true" /> {items.length ? t("chooseMore") : t("choose")}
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
                      {item.id && <span className="pg-sent-tag">{t("sentTag")}</span>}
                    </li>
                  ))}
                </ul>
                {!sending && (
                  <button type="button" className="pg-link" onClick={clearAll}>{t("clearAll")}</button>
                )}
              </>
            )}
            {sending && (
              <div className="pg-progress" role="status" aria-live="polite">
                <div className="pg-bar"><span style={{ width: `${percent}%` }} /></div>
                <p>{t("progress", { current: Math.min(progress.done + 1, progress.total), total: progress.total, percent })}</p>
              </div>
            )}
            {sendError && (
              <p className="pg-error" role="alert">{sendError}</p>
            )}
            {ready.length > 0 && (
              <button type="button" className="pg-button pg-confirm" onClick={send} disabled={sending || preparing}>
                {sendError && !sending ? <RefreshCw size={22} aria-hidden="true" /> : <Send size={22} aria-hidden="true" />}
                {sending ? t("sending") : preparing ? t("preparing") : sendError ? t("retry") : t("confirm")}
              </button>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function SentView({ statuses, onAgain, t }) {
  const { phase, waiting, ahead } = summarize(statuses);
  return (
    <div className="pg-sent" role="status" aria-live="polite">
      {phase === "waiting" && (
        <>
          <div className="pg-pulse" aria-hidden="true" />
          <h2>{t("waitingTitle")}</h2>
          <p>
            {waiting > 1 ? t("waitingMany", { count: waiting }) : t("waitingOne")}{" "}
            {ahead > 0 && `${t("waitingAhead", { count: ahead })} `}
            {t("waitingHint")}
          </p>
        </>
      )}
      {phase === "showing" && (
        <>
          <div className="pg-heart" aria-hidden="true">♥</div>
          <h2>{t("showingTitle")}</h2>
          <p>{t("showingText")}</p>
        </>
      )}
      {phase === "done" && (
        <>
          <div className="pg-heart" aria-hidden="true">♥</div>
          <h2>{t("doneTitle")}</h2>
          <p>{t("doneText")}</p>
        </>
      )}
      <button type="button" className="pg-button pg-big" onClick={onAgain}>
        <ImagePlus size={26} aria-hidden="true" /> {t("again")}
      </button>
    </div>
  );
}
