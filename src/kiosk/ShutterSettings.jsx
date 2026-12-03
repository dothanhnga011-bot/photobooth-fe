import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronDown, Timer } from "lucide-react";
import { Button } from "../studio";
import { describePort } from "./bill-acceptor.js";
import { FolderCheck } from "./FolderCheck.jsx";
import {
  AUTO_SHUTTER_MODE, AUTO_SHUTTER_SECONDS,
  checkShutterPort, chooseShutterPort, fireShutter, hasShutterPort,
  SHUTTER_DELAYS, SHUTTER_SKETCH_URL, shutterSupported,
} from "./shutter.js";

export function ShutterSettings({ active, folder, mode, onChange, webcamTest, onUseCamera }) {
  const [open, setOpen] = useState(false);
  return (
    <details className="kiosk-shutter-settings" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>
        <Timer size={17} aria-hidden="true" /> <strong>Hẹn giờ chụp</strong>
        <span>{mode === AUTO_SHUTTER_MODE ? `Tự chụp ${AUTO_SHUTTER_SECONDS} giây` : mode ? `${mode} giây trên web` : ""}</span>
        <ChevronDown size={16} aria-hidden="true" />
      </summary>
      {active && open && <ShutterOptions folder={folder} mode={mode} onChange={onChange}
        webcamTest={webcamTest} onUseCamera={onUseCamera} />}
    </details>
  );
}

function ShutterOptions({ folder, mode, onChange, webcamTest, onUseCamera }) {
  const [open, setOpen] = useState(() => Boolean(mode || hasShutterPort()));
  return (
    <div className="kiosk-shutter-controls">
      {webcamTest && <div className="kiosk-shutter-status is-warn">
        <p>Tắt chế độ thử webcam để nhận ảnh từ máy Fujifilm.</p>
        <Button type="button" className="outline small" onClick={onUseCamera}>Tắt chế độ thử webcam</Button>
      </div>}
      <section className="kiosk-shutter-status is-native" aria-labelledby="fuji-xt3-timer-title">
        <strong id="fuji-xt3-timer-title">Fuji X‑T3 · Tự chụp mỗi 5 giây trên máy ảnh</strong>
        <ol className="kiosk-shutter-steps">
          <li>Xoay vòng <b>DRIVE</b> dưới núm ISO cho chữ <b>S</b> thẳng với vạch chỉ thị trên thân máy.</li>
          <li>Bấm <b>MENU/OK → Cài đặt chụp</b> (tab hình máy ảnh). Chọn <b>Chụp hẹn giờ cách quãng</b> (INTERVAL TIMER SHOOTING) ngay dưới <b>Tự định giờ</b>.</li>
          <li>Dùng phím trái/phải để chọn ô, lên/xuống để chỉnh số. Đặt <b>INTERVAL</b> thành <b>0h 00m 05s</b> và <b>NUMBER OF TIMES</b> theo số tấm của gói, ví dụ <b>004</b> là 4 tấm. Bấm <b>MENU/OK</b>.</li>
          <li>Mở lượt chụp trên PTB. Trên Fuji, đặt <b>START WAITING TIME</b> thành <b>0h 0m</b>, rồi bấm <b>MENU/OK</b> để chạy chuỗi.</li>
        </ol>
        <p>5 giây là khoảng cách giữa các tấm. Bấm <b>CANCEL</b> trên Fuji để dừng chuỗi.</p>
        <p>Để nghe tiếng màn trập cơ, đặt <b>Cài đặt chụp → Loại chớp sáng → MS</b>.</p>
        <a href="https://app.fujifilm-dsc.com/en/manual/x-t3/x-t3_omw_en_s_f.pdf#page=154" target="_blank" rel="noreferrer">Xem hình menu X‑T3 của Fuji</a>
        <details className="kiosk-shutter-advanced">
          <summary>Mục hẹn giờ cách quãng bị xám</summary>
          <ol className="kiosk-shutter-steps">
            <li>Kiểm tra vòng <b>DRIVE</b> đã ở <b>S</b>. Nếu núm tốc độ bên phải đang ở <b>B</b> (Bulb), xoay sang một tốc độ có số, ví dụ <b>125</b>, rồi mở lại menu.</li>
            <li>Nếu vẫn xám, đợi X Acquire chuyển xong ảnh rồi rút cáp USB nối Fuji với máy tính và thử mở lại mục này. Cắm lại cáp để tiếp tục chuyển ảnh qua X Acquire.</li>
          </ol>
        </details>
        <details className="kiosk-shutter-advanced">
          <summary>Dây bấm cắm vào Fuji X‑T3</summary>
          <p>Vào <b>SHOOTING SETTING → SELF-TIMER</b>. Chọn <b>OFF</b> để bấm là chụp, hoặc <b>2 SEC</b> hay <b>10 SEC</b> để đếm sau mỗi lần bấm dây.</p>
        </details>
      </section>
      <details className="kiosk-shutter-advanced" open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
        <summary>Hẹn giờ từ màn hình qua Arduino</summary>
        {open && <ShutterControls folder={folder} mode={mode} onChange={onChange} webcamTest={webcamTest} />}
      </details>
    </div>
  );
}

function ShutterControls({ folder, mode, onChange, webcamTest }) {
  const [port, setPort] = useState(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const operation = useRef(false);
  const check = useCallback(async (choose) => {
    if (operation.current) return;
    operation.current = true;
    setProblem("");
    setBusy(true);
    try {
      setPort(await (choose ? chooseShutterPort() : checkShutterPort()));
    } catch (error) {
      if (!choose) setPort(null);
      if (error.name !== "NotFoundError") setProblem(error.message);
    } finally {
      operation.current = false;
      setBusy(false);
    }
  }, []);
  useEffect(() => {
    if (!shutterSupported) return;
    let timer;
    const refresh = () => {
      clearTimeout(timer);
      if (!hasShutterPort()) return;
      timer = setTimeout(() => operation.current ? refresh() : check(false), 200);
    };
    refresh();
    navigator.serial.addEventListener?.("connect", refresh);
    navigator.serial.addEventListener?.("disconnect", refresh);
    return () => {
      clearTimeout(timer);
      navigator.serial.removeEventListener?.("connect", refresh);
      navigator.serial.removeEventListener?.("disconnect", refresh);
    };
  }, [check]);
  const saved = hasShutterPort();
  const connected = Boolean(port);
  const status = !shutterSupported ? "Mở trang này bằng Chrome hoặc Edge trên máy chụp."
    : busy ? "Đang kiểm tra mạch chụp…"
      : problem || (port ? `Mạch đã phản hồi · ${describePort(port)}`
        : saved ? "Chưa kiểm tra cổng đã lưu." : "Chưa kết nối mạch chụp.");

  return (
    <div className="kiosk-shutter-controls">
      <p className="kiosk-device-note">Cổng COM dành cho mạch Arduino nối USB với máy tính.</p>
      <p className={`kiosk-shutter-status ${connected && !busy && !problem ? "is-ok" : "is-warn"}`} role="status">
        {status}
      </p>
      <div className="kiosk-device-row">
        <Button type="button" className="small" disabled={busy || !shutterSupported}
          onClick={() => check(!connected)}>
          {connected ? "Kiểm tra lại" : saved ? "Chọn lại cổng" : "Kết nối mạch chụp"}
        </Button>
        {connected && <Button type="button" className="outline small" disabled={busy} onClick={() => check(true)}>
          Đổi cổng
        </Button>}
      </div>
      {folder ? (
        <FolderCheck folder={folder} kind="photobooth" capture={fireShutter} captureDisabled={webcamTest || !connected || busy} />
      ) : (
        <p className="kiosk-device-note"><a href="#kiosk-photo-folder">Chọn thư mục ảnh</a> để kiểm tra JPEG sau khi chụp thử.</p>
      )}
      <label className="kiosk-shutter-delay">
        Đếm ngược mỗi tấm
        <select value={mode} onChange={(event) => {
          const value = event.target.value;
          onChange(value === AUTO_SHUTTER_MODE ? value : Number(value));
        }}>
          {SHUTTER_DELAYS.map((delay) => (
            <option key={delay} value={delay} disabled={delay > 0 && (!connected || busy)}>
              {delay ? `${delay} giây` : "Tắt hẹn giờ"}
            </option>
          ))}
          <option value={AUTO_SHUTTER_MODE} disabled={!connected || busy}>
            Tự chụp liên tiếp mỗi {AUTO_SHUTTER_SECONDS} giây
          </option>
        </select>
      </label>
      <details className="kiosk-shutter-advanced">
        <summary>Lắp mạch và nạp chương trình</summary>
        <ol>
          <li>Cắm USB của Arduino vào máy tính và dùng cổng riêng với máy nhận tiền.</li>
          <li>Nối mạch cách ly vào cổng remote 2,5 mm trên Fuji X‑T3 theo sơ đồ trong chương trình.</li>
          <li>Trên Fuji X‑T3, xoay <b>DRIVE</b> về <b>S</b>. Vào <b>MENU/OK → SHOOTING SETTING</b> và đặt <b>SELF-TIMER → OFF</b>, <b>SHUTTER TYPE → MECHANICAL SHUTTER</b>. Mở X Acquire để nhận JPEG.</li>
        </ol>
        <a href={SHUTTER_SKETCH_URL} download>Tải chương trình Arduino</a>
      </details>
    </div>
  );
}
