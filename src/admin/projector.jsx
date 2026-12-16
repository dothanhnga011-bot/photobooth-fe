import { useCallback, useEffect, useRef, useState } from "react";
import { QRCodeCanvas, QRCodeSVG } from "qrcode.react";
import { Download, ImagePlus, Link2, Maximize2, Monitor, Play, Printer, RefreshCw, Trash2, X } from "lucide-react";
import { api, formatDateTime, getApiUrl } from "../api";
import { Button, ErrorBox, useToast } from "../studio";
import { useLiveData } from "../use-live-data";
import { imageData } from "./image-data";
import "../projector/projector.css";
import { GUEST_TEXTS } from "../projector/texts.js";

const SHARPNESS = [["off", "Tắt"], ["medium", "Vừa"], ["strong", "Mạnh"]];
const STATUS = { waiting: "Đang chờ chiếu", showing: "Đã chiếu", shown: "Đã chiếu" };
const photoUrl = (id, query = "") => getApiUrl(`/api/admin/projector/photos/${id}/image${query}`);

function downloadQr() {
  const canvas = document.getElementById("projector-qr-download");
  if (!canvas) return;
  canvas.toBlob((blob) => {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = "qr-gui-anh-len-man-hinh.png";
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 2000);
  }, "image/png");
}
function printQr() {
  const canvas = document.getElementById("projector-qr-download");
  const popup = window.open("", "_blank", "width=700,height=900");
  if (!canvas || !popup) return false;
  popup.document.write(`<!doctype html><html lang="vi"><head><meta charset="utf-8"><title>Mã QR gửi ảnh</title>
    <style>body{margin:0;display:flex;flex-direction:column;align-items:center;justify-content:center;min-height:100vh;font-family:"Be Vietnam Pro",system-ui,sans-serif;color:#4a1630;text-align:center}
    img{width:min(80vw,520px);height:auto}h1{font-size:28px;margin:0 0 12px}p{font-size:18px;margin:12px 0 0}</style></head>
    <body><h1>Quét mã để gửi ảnh lên màn hình</h1><img src="${canvas.toDataURL("image/png")}" alt="Mã QR gửi ảnh"><p>Chọn ảnh trong điện thoại, bấm gửi là ảnh hiện lên màn hình của tiệm.</p></body></html>`);
  popup.document.close();
  // In đúng một lần, khi ảnh QR đã hiện (gọi print() hai lần là bật hộp thoại in hai lần liên tiếp).
  let printed = false;
  const go = () => {
    if (printed || popup.closed) return;
    printed = true;
    popup.focus();
    popup.print();
  };
  const image = popup.document.querySelector("img");
  (image?.decode ? image.decode() : Promise.resolve()).then(go, go);
  setTimeout(go, 1500);
  return true;
}

function QrCard() {
  const toast = useToast();
  const [big, setBig] = useState(false);
  // Địa chỉ cố định: chỉ phụ thuộc tên miền của tiệm, không có mã thay đổi nên in ra dán ở quầy được lâu dài.
  const url = `${window.location.origin}/gui-anh`;
  useEffect(() => {
    if (!big) return undefined;
    const onKey = (event) => event.key === "Escape" && setBig(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [big]);
  return (
    <section className="panel pa-section" aria-label="Mã QR cho khách">
      <h3>Mã QR cho khách</h3>
      <p className="muted">Khách quét mã bằng camera điện thoại để chọn và gửi ảnh. Mã QR cố định, không bao giờ đổi — in ra dán ở quầy dùng lâu dài.</p>
      <div className="pa-qr-row">
        <div className="pa-qr"><QRCodeSVG value={url} size={176} marginSize={2} level="M" title="Mã QR gửi ảnh" /></div>
        <div className="pa-qr-side">
          <code className="pa-url">{url}</code>
          <div className="pa-actions">
            <Button type="button" className="outline small" onClick={() => setBig(true)}><Maximize2 size={16} aria-hidden="true" /> Phóng to</Button>
            <Button type="button" className="outline small" onClick={() => downloadQr()}><Download size={16} aria-hidden="true" /> Tải về</Button>
            <Button type="button" className="outline small" onClick={() => { if (!printQr()) toast.error("Trình duyệt đang chặn cửa sổ in. Vui lòng cho phép cửa sổ bật lên."); }}>
              <Printer size={16} aria-hidden="true" /> In
            </Button>
          </div>
        </div>
      </div>
      {/* Ảnh QR lớn, độ phân giải cao cho nút Tải về / In. */}
      <div className="pa-hidden" aria-hidden="true">
        <QRCodeCanvas id="projector-qr-download" value={url} size={1024} marginSize={4} level="M" />
      </div>
      {big && (
        <div className="pa-lightbox" role="dialog" aria-modal="true" aria-label="Mã QR phóng to" onClick={() => setBig(false)}>
          <button type="button" className="pa-lightbox-close" onClick={() => setBig(false)} aria-label="Đóng"><X size={22} /></button>
          <div className="pa-lightbox-qr" onClick={(event) => event.stopPropagation()}>
            <QRCodeSVG value={url} size={640} marginSize={2} level="M" style={{ width: "100%", height: "auto" }} />
          </div>
        </div>
      )}
    </section>
  );
}

function DisplayCard({ data, reload, notify }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const link = `${window.location.origin}/chieu/${data.displayKey}`;
  const open = () => {
    const popup = window.open(link, "projector-display", "popup=yes,width=1280,height=720");
    if (!popup) toast.error("Trình duyệt đang chặn cửa sổ mới. Vui lòng cho phép cửa sổ bật lên rồi bấm lại.");
  };
  async function copy() {
    try {
      await navigator.clipboard.writeText(link);
      notify("Đã sao chép link màn hình chiếu.");
    } catch {
      toast.error("Không sao chép được. Hãy bôi đen link rồi sao chép thủ công.");
    }
  }
  async function renew() {
    if (!window.confirm("Tạo link mới cho màn hình chiếu? Link cũ (đang mở trên TV hoặc đã lưu) sẽ ngừng hoạt động ngay, bạn cần mở lại bằng link mới.")) return;
    setBusy(true);
    try {
      await api("/admin/projector/display-link", { method: "POST" });
      reload();
      notify("Đã tạo link mới. Link cũ không còn dùng được.");
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="panel pa-section" aria-label="Màn hình chiếu">
      <h3>Màn hình chiếu</h3>
      <p className="muted">
        Mở trang chiếu ở màn hình phụ. Trong trang chiếu: bấm đúp hoặc nhấn phím F để bật toàn màn hình.
        {" "}<strong>{data.displays > 0 ? `Đang có ${data.displays} màn hình mở.` : "Chưa có màn hình nào đang mở."}</strong>
      </p>
      <div className="pa-actions">
        <Button onClick={open}><Monitor size={16} aria-hidden="true" /> Mở màn hình phụ</Button>
      </div>
      <div className="pa-field">
        <span id="projector-link-label">Link riêng để mở trên TV (không cần mật khẩu, chỉ xem được ảnh đang chiếu)</span>
        <div className="pa-copy">
          <input readOnly value={link} onFocus={(event) => event.target.select()} aria-labelledby="projector-link-label" />
          <Button type="button" className="outline" onClick={copy}><Link2 size={16} aria-hidden="true" /> Sao chép</Button>
          <Button type="button" className="outline" onClick={renew} disabled={busy}><RefreshCw size={16} aria-hidden="true" /> Tạo link mới</Button>
        </div>
      </div>
    </section>
  );
}

function Settings({ settings, save, toast }) {
  const [seconds, setSeconds] = useState(String(settings.seconds));
  const editing = useRef(false);
  const timer = useRef(null);
  // Số giây: giữ chữ khách đang gõ; chỉ nhận số từ máy chủ khi không đang sửa.
  useEffect(() => { if (!editing.current) setSeconds(String(settings.seconds)); }, [settings.seconds]);
  const value = Number(seconds);
  const valid = Number.isInteger(value) && value >= 3 && value <= 3600;
  const commitSeconds = (text) => {
    clearTimeout(timer.current);
    const number = Number(text);
    if (Number.isInteger(number) && number >= 3 && number <= 3600 && number !== settings.seconds) save({ seconds: number });
  };
  async function background(event) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    try {
      if (!/^image\//.test(file.type)) throw new Error("Vui lòng chọn một ảnh.");
      if (file.size > 25 * 1024 * 1024) throw new Error("Ảnh nền quá lớn (tối đa 25 MB).");
      const image = await imageData(file, 1920, "image/jpeg", 0.88);
      await save(null, () => api("/admin/projector/background", { method: "PUT", body: { image } }), "Đã đổi ảnh nền màn hình chiếu.");
    } catch (e) {
      toast.error(e.message || "Không đọc được ảnh này.");
    }
  }
  return (
    <section className="panel pa-section" aria-label="Cài đặt chiếu ảnh">
      <h3>Cài đặt</h3>
      <p className="muted">Thay đổi có tác dụng ngay trên màn hình chiếu và được lưu lại.</p>
      <div className="pa-settings">
        <label className="pa-check">
          <input type="checkbox" checked={settings.keepLast} onChange={(e) => save({ keepLast: e.target.checked })} />
          <span><strong>Giữ nguyên ảnh đang chiếu</strong><small>Ảnh ở nguyên trên màn hình cho tới khi có ảnh mới. Nhiều ảnh đang chờ thì mỗi ảnh vẫn chiếu đủ số giây rồi chuyển; ảnh cuối cùng được giữ lại.</small></span>
        </label>
        <label className="pa-field pa-seconds">
          <span>Số giây chiếu mỗi ảnh (từ 3 đến 3600)</span>
          <input type="number" inputMode="numeric" min={3} max={3600} step={1} value={seconds}
            onFocus={() => { editing.current = true; }}
            onChange={(e) => {
              setSeconds(e.target.value);
              clearTimeout(timer.current);
              const text = e.target.value;
              timer.current = setTimeout(() => commitSeconds(text), 700);
            }}
            onBlur={() => { editing.current = false; commitSeconds(seconds); }}
            onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()} />
          {!valid && <small className="field-error" role="alert">Nhập số nguyên từ 3 đến 3600.</small>}
        </label>
        <label className={`pa-check ${settings.keepLast ? "is-off" : ""}`}>
          <input type="checkbox" checked={settings.loopOld} disabled={settings.keepLast} onChange={(e) => save({ loopOld: e.target.checked })} />
          <span><strong>Chiếu lặp lại ảnh cũ khi không có ảnh mới</strong><small>{settings.keepLast ? "Chỉ dùng được khi tắt “Giữ nguyên ảnh đang chiếu”." : "Hết ảnh mới thì quay vòng các ảnh đã gửi."}</small></span>
        </label>
        <label className="pa-check">
          <input type="checkbox" checked={settings.fillPortrait} onChange={(e) => save({ fillPortrait: e.target.checked })} />
          <span><strong>Phóng to ảnh cho kín màn hình</strong><small>Mọi ảnh phủ kín màn hình, cắt bớt phần thừa. Tắt đi thì ảnh hiện trọn vẹn, có viền đen.</small></span>
        </label>
        <fieldset className="pa-field pa-radio">
          <legend>Độ nét</legend>
          <div className="pa-segment" role="radiogroup" aria-label="Độ nét">
            {SHARPNESS.map(([key, label]) => (
              <label key={key} className={settings.sharpness === key ? "on" : ""}>
                <input type="radio" name="sharpness" checked={settings.sharpness === key} onChange={() => save({ sharpness: key })} />
                {label}
              </label>
            ))}
          </div>
        </fieldset>
        <div className="pa-field pa-bg">
          <span>Nền màn hình khi không có ảnh</span>
          <div className="pa-bg-row">
            <label className="pa-color">
              <input type="color" value={settings.bgColor} onChange={(e) => save({ bgColor: e.target.value })} aria-label="Màu nền" />
              <code>{settings.bgColor}</code>
            </label>
            <label className="button outline pa-upload">
              <ImagePlus size={16} aria-hidden="true" /> Tải ảnh nền lên
              <input type="file" accept="image/png,image/jpeg,image/webp" onChange={background} />
            </label>
            {settings.hasBackground && (
              <Button type="button" className="outline" onClick={() => save(null, () => api("/admin/projector/background", { method: "PUT", body: { clear: true } }), "Đã bỏ ảnh nền.")}>
                <Trash2 size={16} aria-hidden="true" /> Bỏ ảnh nền
              </Button>
            )}
          </div>
          <div className="pa-bg-preview" style={{ backgroundColor: settings.bgColor }} aria-label="Xem trước nền">
            {settings.hasBackground && <img src={getApiUrl(`/api/admin/projector/background?v=${settings.bgVersion}`)} alt="Ảnh nền đang dùng" />}
            <small>{settings.hasBackground ? "Đang dùng ảnh nền đã tải lên" : "Đang dùng màu nền"}</small>
          </div>
        </div>
      </div>
    </section>
  );
}

// Sửa chữ trên trang khách. Bấm Lưu mới áp dụng (trang quản lý tự làm mới mỗi vài giây nên không tự lưu khi đang gõ).
function Texts({ texts, save }) {
  const [draft, setDraft] = useState(() => ({ ...texts }));
  const [busy, setBusy] = useState(false);
  const submit = async (next) => {
    setBusy(true);
    const clean = Object.fromEntries(Object.entries(next).map(([key, value]) => [key, value.trim()]).filter(([, value]) => value));
    await save(clean);
    setBusy(false);
  };
  return (
    <section className="panel pa-section" aria-label="Chữ trên trang khách">
      <h3>Chữ trên trang khách</h3>
      <p className="muted">Sửa chữ khách nhìn thấy khi quét mã QR. Ô để trống thì dùng chữ mặc định (chữ mờ trong ô). Các phần trong ngoặc nhọn như {"{count}"} sẽ được thay bằng con số.</p>
      <form onSubmit={(event) => { event.preventDefault(); submit(draft); }}>
        <div className="pa-texts">
          {GUEST_TEXTS.map(([key, label, fallback]) => (
            <label key={key} className="pa-field">
              <span>{label}</span>
              <textarea rows={fallback.length > 45 ? 2 : 1} maxLength={300} placeholder={fallback} value={draft[key] || ""}
                onChange={(e) => setDraft((current) => ({ ...current, [key]: e.target.value }))} />
            </label>
          ))}
        </div>
        <div className="pa-actions pa-texts-actions">
          <Button type="submit" disabled={busy}>Lưu chữ</Button>
          <Button type="button" className="outline" disabled={busy}
            onClick={() => { if (window.confirm("Đưa tất cả chữ về mặc định?")) { setDraft({}); submit({}); } }}>
            Về mặc định
          </Button>
        </div>
      </form>
    </section>
  );
}

function Photos({ data, act }) {
  const [busyId, setBusyId] = useState("");
  const run = async (id, fn) => {
    setBusyId(id);
    try { await fn(); } finally { setBusyId(""); }
  };
  return (
    <section className="panel pa-section" aria-label="Ảnh khách đã gửi">
      <h3>Ảnh khách đã gửi ({data.photos.length})</h3>
      <p className="muted">Mới nhất ở trên. Máy chủ giữ tối đa 200 ảnh, quá số đó ảnh cũ nhất tự xóa.</p>
      {!data.photos.length ? (
        <p className="muted pa-empty">Chưa có ảnh nào. Khách quét mã QR để gửi ảnh nhé.</p>
      ) : (
        <ul className="pa-photos">
          {data.photos.map((photo) => (
            <li key={photo.id} className={`pa-photo ${photo.current ? "is-current" : ""}`}>
              <div className="pa-thumb">
                <img src={photoUrl(photo.id, "?size=thumb")} alt={`Ảnh khách gửi lúc ${formatDateTime(photo.createdAt)}`} loading="lazy" />
                <span className={`pa-badge ${photo.current ? "live" : photo.status}`}>{photo.current ? "Đang chiếu" : STATUS[photo.status]}</span>
              </div>
              <p className="pa-time">{formatDateTime(photo.createdAt)}</p>
              <div className="pa-photo-actions">
                <Button type="button" className="outline small" disabled={busyId === photo.id || photo.current} onClick={() => run(photo.id, () => act.show(photo))}>
                  <Play size={15} aria-hidden="true" /> Chiếu ngay
                </Button>
                <a className="button outline small" href={photoUrl(photo.id, "?download=1")} download>
                  <Download size={15} aria-hidden="true" /> Tải về
                </a>
                <Button type="button" className="outline small danger" disabled={busyId === photo.id} onClick={() => run(photo.id, () => act.remove(photo))}>
                  <Trash2 size={15} aria-hidden="true" /> Xóa
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

// Trang quản lý "Màn hình chiếu": mã QR cho khách, link màn hình chiếu, cài đặt và danh sách ảnh khách đã gửi.
export function ProjectorManager({ notify }) {
  const toast = useToast();
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const reload = useLiveData("/admin/projector", (value) => { setData(value); setError(""); }, (e) => setError(e.message), 3000);

  // Lưu cài đặt: hiện giá trị mới ngay, lưu lên máy chủ, lỗi thì báo và nạp lại giá trị thật.
  const save = useCallback(async (patch, request, message) => {
    if (patch) setData((current) => current && { ...current, settings: { ...current.settings, ...patch } });
    try {
      const settings = await (request ? request() : api("/admin/projector/settings", { method: "PUT", body: patch }));
      setData((current) => current && { ...current, settings });
      if (message) notify(message);
    } catch (e) {
      toast.error(e.message);
      reload?.();
    }
  }, [notify, reload, toast]);

  const saveTexts = async (texts) => {
    try {
      const result = await api("/admin/projector/texts", { method: "PUT", body: { texts } });
      setData((current) => current && { ...current, texts: result.texts });
      notify("Đã lưu chữ trên trang khách.");
    } catch (e) { toast.error(e.message); }
  };

  const act = {
    show: async (photo) => {
      try {
        await api(`/admin/projector/photos/${photo.id}/show`, { method: "POST" });
        notify("Đã chuyển ảnh lên màn hình chiếu.");
        reload?.();
      } catch (e) { toast.error(e.message); }
    },
    remove: async (photo) => {
      if (!window.confirm("Xóa ảnh này? Ảnh sẽ biến mất khỏi màn hình chiếu và không khôi phục được.")) return;
      try {
        await api(`/admin/projector/photos/${photo.id}`, { method: "DELETE" });
        notify("Đã xóa ảnh.");
        reload?.();
      } catch (e) { toast.error(e.message); }
    },
  };

  return (
    <div className="projector-admin">
      <ErrorBox error={error} />
      <QrCard />
      {!data ? <p className="muted" role="status">Đang tải…</p> : (
        <>
          <DisplayCard data={data} reload={reload} notify={notify} />
          <Photos data={data} act={act} />
          <Settings settings={data.settings} save={save} toast={toast} />
          <Texts texts={data.texts || {}} save={saveTexts} />
        </>
      )}
    </div>
  );
}
