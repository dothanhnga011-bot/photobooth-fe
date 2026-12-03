import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  PiArrowClockwiseBold,
  PiCameraBold,
  PiCheckBold,
  PiImagesDuotone,
  PiVideoCameraSlashDuotone,
  PiWebcamBold,
} from "react-icons/pi";
import { Button } from '../studio';
import { CameraPreview } from './CameraPreview.jsx';
import { shotsOnScreen } from "./arrivals.js";
import { playCountdownBeep, playShutterSound } from "./kiosk-audio.js";
import { useKioskText } from "./use-kiosk-text.js";

// Ảnh trên máy (Blob) hoặc trên máy chủ (URL).
export function useObjectUrl(source) {
  const [object, setObject] = useState(null);
  // Layout effect: có địa chỉ ảnh ngay trong khung hình này, không vẽ ô trống một khung hình rồi mới tới ảnh.
  useLayoutEffect(() => {
    if (!(source instanceof Blob)) {
      setObject(null);
      return;
    }
    const next = URL.createObjectURL(source);
    setObject({ source, url: next });
    return () => URL.revokeObjectURL(next);
  }, [source]);
  // Never expose the previous guest's URL while the next effect is waiting.
  return typeof source === "string" ? source : object && object.source === source ? object.url : "";
}
// Ảnh gốc của máy ảnh chưa lật như ảnh xem trước: lật bằng CSS (chế độ gương).
const flip = (shot) => (shot?.flip ? { transform: "scaleX(-1)" } : undefined);
// Ảnh 26 MP cần ~0,3 giây để vẽ: giữ tấm đang hiện nằm dưới trong lúc đó, màn không nháy đen giữa hai tấm (khách bấm
// liên tiếp thì giữ vài tấm gần nhất). Hai tấm khác chiều (ngang / dọc) thì bỏ tấm cũ ngay khi tấm mới tải xong,
// không để nó lòi ra hai bên.
const SETTLE_MS = 1200;
const MAX_LAYERS = 3;
const isTall = (image) => image.naturalHeight > image.naturalWidth;
function useLayers(src, style) {
  const stack = useRef([]);
  const [, redraw] = useState(0);
  const now = src ? { src, style } : null;
  const keepOnly = (layer) => {
    stack.current = [layer];
    redraw((n) => n + 1);
  };
  const onLoad = (event) => {
    const under = event.currentTarget.previousElementSibling;
    if (event.currentTarget.getAttribute("src") !== src || under?.tagName !== "IMG" ||
      isTall(under) === isTall(event.currentTarget)) return;
    keepOnly(now);
  };
  useEffect(() => {
    if (!src) return;
    stack.current = [...stack.current.filter((layer) => layer.src !== src), { src, style }].slice(-MAX_LAYERS);
    const timer = setTimeout(() => keepOnly({ src, style }), SETTLE_MS);
    return () => clearTimeout(timer);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- style đi theo src (cùng một tấm ảnh)
  }, [src]);
  const layers = now ? [...stack.current.filter((layer) => layer.src !== src), now].slice(-MAX_LAYERS) : stack.current;
  return { layers, onLoad };
}
// Ô ảnh nhỏ: ảnh xem nhanh rồi ảnh xem trước, hình mới chồng lên hình cũ nên không có khung hình trống lúc đổi.
function Thumb({ shot }) {
  const { layers } = useLayers(useObjectUrl(shot.preview), flip(shot));
  return layers.length ? layers.map((layer) => (
    <img key={layer.src} decoding="async" src={layer.src} style={layer.style} alt="" />
  )) : <span className="shoot-thumb-empty" />;
}
// Monitor orientation controls the PTB split, independently of camera rotation.
function usePortrait() {
  const query = "(orientation: portrait)";
  const [portrait, setPortrait] = useState(() => globalThis.matchMedia?.(query).matches ?? false);
  useEffect(() => {
    const media = globalThis.matchMedia?.(query);
    if (!media) return;
    const change = () => setPortrait(media.matches);
    media.addEventListener("change", change);
    return () => media.removeEventListener("change", change);
  }, []);
  return portrait;
}
// Selfbooth shows the JPEG in the main stage; portrait PTB puts it below live view.
function Latest({ shot, number, receiving, full = false }) {
  const src = useObjectUrl(shot?.preview);
  const { layers, onLoad } = useLayers(src, flip(shot));
  return (
    <figure className={full ? 'shoot-latest-full' : 'shoot-latest'} aria-label="Ảnh vừa chụp">
      {shot && layers.length ? layers.map((layer) => (
        <img key={layer.src} decoding="async" src={layer.src} style={layer.style} onLoad={onLoad}
          alt={layer.src === src ? `Ảnh ${number} vừa chụp` : ""} />
      )) : (
        <span className={full ? 'shoot-latest-full-empty' : 'shoot-latest-empty'}>
          <PiImagesDuotone aria-hidden="true" />
          Ảnh vừa chụp sẽ hiện ở đây
        </span>
      )}
      {src && !full && <b className="shoot-latest-no">Ảnh {number}</b>}
      {receiving && (
        <span className={`shoot-latest-pending${receiving === "late" ? " is-late" : ""}`} role="status">
          <span className="spinner" aria-hidden="true" /> Đang nhận ảnh…
        </span>
      )}
    </figure>
  );
}
const clock = (s) =>
  `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;

// PTB: live view + captured photos. Selfbooth with its own HDMI monitor: latest
// JPEG + timer and finish control.
// minShots: số ảnh layout cần — chưa đủ thì chưa bấm "Chụp xong" được.
// waitingStart: lượt đã mở, chờ khách bấm "Bắt đầu chụp" (onBegin) — đồng hồ chưa chạy.
export function KioskShoot({
  showLive = true,
  selfbooth = false,
  videoRef,
  zoom,
  ready,
  phase,
  waitingStart = false,
  onBegin,
  preCount,
  showCountdown = true,
  sessionLeft,
  taken,
  quota,
  shots: saved,
  arrivals = [],
  flash,
  receiving: working,
  ending,
  onEnd,
  onReopenCamera,
  cameraIssue = null,
  cameraOpening = false,
  webcam = null,
  canvasPreview = false,
  mirror = false,
  rotation = 0,
  minShots = 1,
  shutterTimer = null,
}) {
  const portrait = usePortrait();
  const t = useKioskText();
  const enough = taken >= Math.max(1, minShots);
  const photoStage = selfbooth || !showLive;
  // Tấm vừa chụp hiện trước khi lưu xong vào máy: ảnh xem nhanh trong tệp, rồi ảnh gốc (giữ tới khi có tấm mới hơn).
  const { shots, latest: latestShot, waiting, rough } = shotsOnScreen(saved, arrivals);
  const receiving = working && !waiting;
  // Ảnh xem nhanh lên rồi mà ảnh gốc về chậm: sau 1,5 giây mới báo đang nhận (CSS).
  const latestReceiving = receiving || (working && rough ? "late" : false);
  const [webcamPreviewShot, setWebcamPreviewShot] = useState(null);
  const showPhoto = photoStage && (!showLive || (latestShot && latestShot.key !== webcamPreviewShot));
  const showLatest = !photoStage && portrait;
  const shooting = phase === "shoot" && !ending;
  const full = Boolean(quota) && taken >= quota;
  const testing = Boolean(webcam?.on && ready);
  const shotTimerCount = shutterTimer?.shot?.count;
  const snapCount = shotTimerCount || webcam?.count;
  const centerCount =
    showCountdown && phase === "ready"
      ? preCount
      : snapCount
        ? snapCount
        : showCountdown && shooting && sessionLeft > 0 && sessionLeft <= 3
          ? sessionLeft : null;
  // Thử máy bằng webcam (không có dây bấm): bấm phím Space / Enter để chụp.
  useEffect(() => {
    if (!testing || !shooting || full) return;
    const onKey = (event) => {
      if (!["Space", "Enter", "NumpadEnter"].includes(event.code) || event.repeat) return;
      if (/input|textarea|select|button/i.test(event.target?.tagName || "")) return;
      event.preventDefault();
      if (!webcam.count) webcam.onSnap();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [testing, shooting, full, webcam]);
  // Ảnh mới nhất: có ảnh mới thì cuộn thumbnail về đầu để khách thấy ngay.
  const rail = useRef(null);
  useEffect(() => {
    rail.current?.scrollTo({ top: 0, left: 0, behavior: "smooth" });
  }, [shots.length, receiving]);
  const shown = taken + waiting;
  const progress = quota ? Math.min(100, (shown / quota) * 100) : 0;
  // Phát âm thanh đếm ngược "3, 2, 1"
  const lastCount = useRef(null);
  useEffect(() => {
    if (centerCount && centerCount !== lastCount.current) {
      lastCount.current = centerCount;
      playCountdownBeep(centerCount);
    } else if (!centerCount) {
      lastCount.current = null;
    }
  }, [centerCount]);

  // Nháy trắng và phát tiếng màn trập lúc chụp.
  const [flashing, setFlashing] = useState(0);
  const lastFlash = useRef(flash);
  useEffect(() => {
    if (!flash || flash === lastFlash.current) return;
    lastFlash.current = flash;
    setFlashing(flash);
    playShutterSound();
    const timer = setTimeout(() => setFlashing(0), 400);
    return () => clearTimeout(timer);
  }, [flash]);
  return (
    <section className={`shoot-screen phase-${phase}${photoStage ? ' is-photo-stage' : ' has-live'}${!showLive ? ' is-external-live' : ''}${showLive && !ready && !showPhoto ? ' no-live' : ''}${showPhoto ? ' is-showing-photo' : ''}${portrait ? " is-portrait" : ""}`}>
      <div className="shoot-stage">
        {showLive && <>
          <CameraPreview videoRef={videoRef} zoom={zoom} canvas={canvasPreview} fit="contain" mirror={mirror} rotation={rotation} />
          {!ready && !showPhoto && <div className="shoot-no-camera" role="status">
            <span className="shoot-no-camera-icon" aria-hidden="true"><PiVideoCameraSlashDuotone /></span>
            <strong>Chưa có hình trực tiếp</strong>
            <p>{cameraIssue?.message || 'Máy ảnh chưa gửi hình qua thẻ ghi hình HDMI. Ảnh gốc vẫn được nhận khi bấm dây chụp.'}</p>
            <div className="shoot-no-camera-actions">
              <Button className="small" disabled={cameraOpening} onClick={onReopenCamera}>
                <PiArrowClockwiseBold aria-hidden="true" /> {cameraOpening ? 'Đang mở camera…' : 'Mở lại camera'}
              </Button>
              {webcam && !webcam.on && <Button className="outline small" onClick={() => webcam.onToggle(true)}>
                <PiWebcamBold aria-hidden="true" /> Dùng webcam máy tính (thử máy)
              </Button>}
            </div>
          </div>}
          {webcam?.on && <div className="shoot-webcam-badge" role="status">
            <PiWebcamBold aria-hidden="true" />
            <span>Thử máy bằng webcam{webcam.label ? ` · ${webcam.label}` : ''} · phím Space để chụp</span>
            {showPhoto && <button type="button" onClick={() => setWebcamPreviewShot(latestShot.key)}>Xem webcam</button>}
            <button type="button" onClick={() => webcam.onToggle(false)}>Tắt</button>
          </div>}
        </>}
        {showPhoto && <Latest shot={latestShot} number={shots.length} receiving={latestReceiving} full />}
        {centerCount ? (
          <strong className="shoot-count" key={`${phase}-${snapCount ? "snap" : ""}${centerCount}`} role="timer" aria-live="assertive">
            {centerCount}
          </strong>
        ) : null}
        {flashing > 0 && (
          <div className="camera-flash" key={flashing} aria-hidden="true" onAnimationEnd={() => setFlashing(0)} />
        )}
        {(ending || (!showCountdown && phase === "ready" && !waitingStart)) && (
          <div className="shoot-ending" role="status" aria-label={ending ? "Đang nhận ảnh" : "Đang mở lượt chụp"}>
            <span className="spinner big" aria-hidden="true" />
          </div>
        )}
        {/* Mã / tiền đã nhận: khách đứng vào vị trí (vẫn thấy hình trực tiếp phía sau) rồi tự bấm bắt đầu. */}
        {waitingStart && (
          <div className="shoot-start">
            <div className="shoot-start-card" role="group" aria-labelledby="shoot-start-title">
              <h2 id="shoot-start-title">{t("shoot.startTitle")}</h2>
              <p>{t("shoot.startHint")}</p>
              <Button className="shoot-start-button" onClick={onBegin}>
                <PiCameraBold aria-hidden="true" /> {t("shoot.start")}
              </Button>
            </div>
          </div>
        )}
      </div>

      <aside className="shoot-rail" aria-label={photoStage ? "Thời gian và nút chụp xong" : "Thời gian và ảnh đã chụp"}>
          {showLatest && <Latest shot={latestShot} number={shots.length} receiving={latestReceiving} />}
          {/* Còn dưới 1 phút: đồng hồ đỏ, nhấp nháy. */}
          <div className={`shoot-timer${phase === "shoot" && sessionLeft < 60 ? " is-urgent" : ""}`} role="timer">
            <span>THỜI GIAN CÒN LẠI</span>
            {/* Đang chờ bấm Bắt đầu chụp: hiện sẵn thời lượng của lượt (chưa chạy). */}
            <strong>{phase === "ready" && !waitingStart ? "—" : clock(sessionLeft)}</strong>
            <div className="shoot-progress">
              <small>
                {!quota ? <>Đã chụp <b>{shown}</b> ảnh</>
                  : <>Đã chụp <b>{Math.min(shown, quota)}</b>/{quota} tấm</>}
              </small>
              {quota > 0 && (
                <i aria-hidden="true">
                  <b style={{ width: `${progress}%` }} />
                </i>
              )}
            </div>
          </div>
          {!photoStage && <ol className="shoot-thumbs" ref={rail}
            aria-label="Ảnh vừa chụp, mới nhất ở trên">
            {receiving && (
              <li className="shoot-thumb-pending" role="status">
                <span className="spinner" aria-hidden="true" />
                Đang nhận ảnh…
              </li>
            )}
            {[...shots].reverse().map((shot, i) => (
              <li key={shots.length - i} className={i === 0 && !receiving ? "is-newest" : ""}>
                <Thumb shot={shot} />
                <b className="shoot-thumb-no">{shots.length - i}</b>
              </li>
            ))}
            {!shots.length && !receiving && (
              <li className="shoot-thumbs-empty">
                <PiImagesDuotone aria-hidden="true" />
                Ảnh vừa chụp sẽ hiện ở đây
              </li>
            )}
          </ol>}
          {phase === "shoot" && !ending && (
            <div className="shoot-end-wrap">
              {shutterTimer && <>
                {shotTimerCount || (shutterTimer.automatic && shutterTimer.shot) ? (
                  <Button className="shoot-end shoot-timed" onClick={shutterTimer.onCancel}>
                    {shutterTimer.automatic ? "Dừng tự chụp" : "Hủy hẹn giờ"}
                  </Button>
                ) : (
                  <Button className="shoot-end shoot-timed" onClick={shutterTimer.onShoot}
                    disabled={shutterTimer.disabled || !!shutterTimer.shot || (quota > 0 && shown >= quota)}>
                    <PiCameraBold aria-hidden="true" /> {shutterTimer.automatic ? "Bắt đầu tự chụp" : `Chụp sau ${shutterTimer.seconds}s`}
                  </Button>
                )}
                {shutterTimer.shot?.status && <small role="status">{shutterTimer.shot.status}</small>}
              </>}
              <button type="button" className="shoot-end" onClick={onEnd}
                disabled={!enough || shutterTimer?.shot?.pendingPhoto} aria-label="Chụp xong, chọn ảnh">
                <PiCheckBold aria-hidden="true" />
                <span>Chụp xong</span>
              </button>
              {!enough && <small>Chụp ít nhất {Math.max(1, minShots)} tấm</small>}
            </div>
          )}
      </aside>
    </section>
  );
}
