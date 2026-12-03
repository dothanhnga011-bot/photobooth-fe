import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronDown, Timer } from "lucide-react";
import { Button } from "../studio";
import { describePort } from "./bill-acceptor.js";
import { FolderCheck } from "./FolderCheck.jsx";
import {
  checkShutterPort, chooseShutterPort, fireShutter, hasShutterPort,
  SHUTTER_DELAYS, SHUTTER_SKETCH_URL, shutterSupported,
} from "./shutter.js";

export function ShutterSettings({ active, folder, seconds, onChange, webcamTest, onUseCamera }) {
  const [open, setOpen] = useState(false);
  return (
    <details className="kiosk-shutter-settings" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>
        <Timer size={17} aria-hidden="true" /> <strong>Hẹn giờ chụp</strong>
        <span>{seconds ? `${seconds} giây` : "Đang tắt"}</span>
        <ChevronDown size={16} aria-hidden="true" />
      </summary>
      {active && open && <ShutterControls folder={folder} seconds={seconds} onChange={onChange}
        webcamTest={webcamTest} onUseCamera={onUseCamera} />}
    </details>
  );
}

function ShutterControls({ folder, seconds, onChange, webcamTest, onUseCamera }) {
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
      {webcamTest && <div className="kiosk-shutter-status is-warn">
        <p>Tắt chế độ thử webcam để chụp thử với máy Fujifilm.</p>
        <Button type="button" className="outline small" onClick={onUseCamera}>Tắt chế độ thử webcam</Button>
      </div>}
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
        <select value={seconds} onChange={(event) => onChange(Number(event.target.value))}>
          {SHUTTER_DELAYS.map((delay) => (
            <option key={delay} value={delay} disabled={delay > 0 && (!connected || busy)}>
              {delay ? `${delay} giây` : "Tắt hẹn giờ"}
            </option>
          ))}
        </select>
      </label>
      <details className="kiosk-shutter-advanced">
        <summary>Lắp mạch và nạp chương trình</summary>
        <ol>
          <li>Cắm USB của Arduino vào máy tính và dùng cổng riêng với máy nhận tiền.</li>
          <li>Nối mạch cách ly vào cổng remote 2,5 mm trên Fuji X‑T3 theo sơ đồ trong chương trình.</li>
          <li>Chọn màn trập cơ, tắt Self‑Timer trên máy ảnh và mở X Acquire.</li>
        </ol>
        <a href={SHUTTER_SKETCH_URL} download>Tải chương trình Arduino</a>
      </details>
    </div>
  );
}
