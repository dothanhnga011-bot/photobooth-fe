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

function Preview({ blob }) {
  const image = useRef(null);
  useEffect(() => {
    const url = URL.createObjectURL(blob);
    image.current.src = url;
    return () => URL.revokeObjectURL(url);
  }, [blob]);
  return <img ref={image} alt="Ảnh đã chọn" />;
}

export function GuestProjector() {
  const [session] = useState(guestSession);
  const input = useRef(null);
  const [items, setItems] = useState([]);
  const preparation = useRef(Promise.resolve());
  const pending = useRef(new Set());
  const [notice, setNotice] = useState("");
  const [sending, setSending] = useState(false);
  const [progress, setProgress] = useState({ done: 0, total: 0, fraction: 0 });
  const [sendError, setSendError] = useState("");
  const [sentIds, setSentIds] = useState(readSent);
  // Tải lại trang: chưa hỏi được máy chủ thì coi như đang chờ (không thoáng hiện "đã chiếu xong").
  const [statuses, setStatuses] = useState(() => sentIds.map((id) => ({ id, state: "waiting", ahead: 0 })));
  const ready = items.filter((item) => item.status === "ready");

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
  useEffect(() => {
    const keys = pending.current;
    return () => keys.clear();
  }, []);

  const patchItem = useCallback((key, patch) =>
    setItems((list) => list.map((item) => (item.key === key ? { ...item, ...patch } : item))), []);

  function choose(event) {
    const files = [...(event.target.files || [])];
    event.target.value = "";
    if (!files.length) return;
    const room = MAX_PHOTOS - items.length;
    setNotice(files.length > room ? t("limitNote", { max: MAX_PHOTOS, count: room }) : "");
    const added = files.slice(0, Math.max(0, room)).map((file) => ({ key: nextKey++, file, status: "preparing", uploadId: newUploadId() }));
    if (!added.length) return;
    setSendError("");
    setItems((list) => [...list, ...added]);
    // Chọn thêm khi đang xử lý vẫn chỉ giải mã một ảnh mỗi lần.
    for (const item of added) {
      pending.current.add(item.key);
      preparation.current = preparation.current.then(async () => {
        if (!pending.current.delete(item.key)) return;
        try {
          const { blob } = await preparePhoto(item.file);
          patchItem(item.key, { status: "ready", blob, file: null });
        } catch (error) {
          patchItem(item.key, { status: "error", file: null, error: error instanceof PrepError ? error.message : "Không đọc được ảnh này." });
        }
      });
    }
  }

  const remove = (key) => {
    pending.current.delete(key);
    setItems((list) => list.filter((item) => item.key !== key));
    setNotice("");
    setSendError("");
  };
  const clearAll = () => {
    pending.current.clear();
    setItems([]);
    setNotice("");
    setSendError("");
  };

  async function send() {
    if (sending || !ready.length) return;
    setSending(true);
    setSendError("");
    const total = ready.length;
    const ids = ready.filter((item) => item.id).map((item) => item.id);
    const unsent = ready.filter((item) => !item.id);
    let current;
    setProgress({ done: ids.length, total, fraction: 0 });
    try {
      // Ảnh đã gửi xong ở lần trước (item.id) không gửi lại khi bấm "Thử lại".
      for (const item of unsent) {
        current = item;
        const result = await uploadPhoto(item.blob, {
          session,
          uploadId: item.uploadId,
          onProgress: (fraction) => setProgress({ done: ids.length, total, fraction }),
        });
        patchItem(item.key, { id: result.id });
        ids.push(result.id);
        setProgress({ done: ids.length, total, fraction: 0 });
      }
      saveSent(ids);
      setSentIds(ids);
      setStatuses(ids.map((id) => ({ id, state: "waiting", ahead: 0 })));
      clearAll();
    } catch (error) {
      setSendError(error.message);
      // Ảnh bị máy chủ từ chối (không phải lỗi mạng) thì đánh dấu để khách bỏ ảnh đó đi.
      if (error.retry === false && current) patchItem(current.key, { status: "error", error: error.message });
    } finally {
      setSending(false);
    }
  }

  // Theo dõi trạng thái ảnh đã gửi: 2 giây một lần, tạm dừng khi màn hình điện thoại tắt / chuyển tab.
  useEffect(() => {
    if (!sentIds.length) return undefined;
    let stopped = false;
    let timer;
    let controller;
    const poll = async () => {
      if (stopped || document.hidden || controller) return;
      controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 10000);
      try {
        const photos = await fetchStatus(sentIds, session, controller.signal);
        if (!stopped) {
          setStatuses(photos);
          stopped = summarize(photos).phase === "done";
        }
      } catch { /* mất mạng: giữ trạng thái cũ, lần sau hỏi lại */ }
      finally {
        clearTimeout(timeout);
        controller = null;
      }
      if (!stopped && !document.hidden) timer = setTimeout(poll, 2000);
    };
    poll();
    const wake = () => { clearTimeout(timer); poll(); };
    document.addEventListener("visibilitychange", wake);
    return () => {
      stopped = true;
      clearTimeout(timer);
      controller?.abort();
      document.removeEventListener("visibilitychange", wake);
    };
  }, [sentIds, session]);

  function again() {
    saveSent([]);
    setSentIds([]);
    setStatuses([]);
    setSendError("");
  }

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
                      {item.status === "ready" && <Preview blob={item.blob} />}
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
