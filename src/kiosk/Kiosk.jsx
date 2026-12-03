import { useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { api, getApiUrl } from "../api";
import { isTransient, onNetworkRecovery } from "../network.js";
import { mergeUploadedPhotos } from "../album/upload-photos.js";
import { ErrorBox, useStudio, useToast } from "../studio";
import {
  savePending,
  readPending,
  removePending,
  readSetting,
  saveSetting,
  markOriginalPending,
  isPreviewPending,
} from "../capture-store";
import { transition } from "../transitions";
import { CAMERA_KEY, LOW_POWER_KEY, MIRROR_KEY, QR_SECONDS, WEBCAM_KEY } from "./constants.js";
import {
  CAMERA_ERROR,
  cameraProblem,
  openLiveVideo,
} from "./camera.js";
import {
  canPickFolder,
  folderAccessHint,
  folderPermission,
  isJpeg,
  listCameraFiles,
} from "./folder.js";
import { cameraPhotoIds, prepareCameraPhoto } from "./photo.js";
import { addQuick, addSharp, dropArrival, painted, settleArrivals } from "./arrivals.js";
import { quickPreview } from "./embedded-preview.js";
import { warmImageWorker } from "../image-processing.js";
import { cameraProfile } from "./camera-profile.js";
import { storageLink } from "../media-delivery.js";
import { saveOriginal, savePhoto, savePreview, saveVideo } from "./direct-upload.js";
import { priority, whenUplinkIdle } from "./uplink.js";
import { watchCameraFolder } from "./watch-camera-folder.js";
import {
  canApplyKioskPhoto,
  canApplyKioskState,
  createSingleFlight,
  drainPendingPhotos,
  flushPendingPhotos,
  flushOriginalPhotos,
  kioskPhotoPath,
  mergeKioskFinish,
  sameKioskSession,
} from "./network-tasks.js";
import { readCrop } from "./live-preview-layout.js";
import { addPhotoSlot, removePhotoSlot } from "./photo-selection.js";
import { drawLiveCapture, previewRotation, previewRotationKey, readPreviewRotation } from './preview-orientation.js';
import { buildTimelapse, createClipRecorder } from "./clip-recorder.js";
import {
  previewBitmap,
  frameCandidates,
  preloadFrameTiles,
  frameNeed,
  stageKioskPrint,
  runKioskComposites,
  runKioskPrints,
  watchKioskPrint,
  kioskPrintState,
} from "./compose.js";
import { billAcceptor } from "./bill-acceptor.js";
import {
  AUTO_SHUTTER_MODE, AUTO_SHUTTER_SECONDS, hasShutterPort, readShutterMode,
  SHUTTER_DELAY_KEY, shutterSupported, withShutterRelease,
} from "./shutter.js";
import { KioskDone } from "./KioskDone.jsx";
import { KioskEntry } from "./KioskEntry.jsx";
import { KioskSettings } from "./KioskSettings.jsx";
import { KioskShoot, useObjectUrl } from "./KioskShoot.jsx";
import { noteServerTime, serverNow } from "./server-clock.js";
import { KioskSelect, useShotBitmaps } from "./KioskSelect.jsx";
import { KioskFrames } from './KioskFrames.jsx';
import { NO_DECOR, filterChoices } from "./decor.js";
import { KioskCode, KioskPackages, KioskPayChoice, KioskPayment, KioskPrintCount } from "./KioskSale.jsx";
import { extraPriceFor, isSelfbooth, minSheets, saleTotal } from "./print-count.js";
import {
  NET_SLOTS, PICK_PHASES, PING_MS, READY_SECONDS, SALE_KEY,
  deviceRoom, phaseOf, readSale, secondsUntil, selectSecondsOf,
} from "./kiosk-session.js";
import { chosenLook, qrPreview, renderPrintJob, saveAlbumComposite } from "./finish-frame.js";
import { useWakeLock } from "./use-wake-lock.js";

export function Kiosk() {
  const [params] = useSearchParams(),
    toast = useToast();
  const { packages = [], frames: catalogFrames = [], settings = {}, stickers: shopStickers = [] } = useStudio();
  const device =
    params.get("device") || localStorage.getItem("harrod-device") || "";
  const rotationKey = previewRotationKey(deviceRoom(device) || device.slice(-24));
  const [liveRotation, setLiveRotation] = useState(() => readPreviewRotation(rotationKey));
  useEffect(() => setLiveRotation(readPreviewRotation(rotationKey)), [rotationKey]);
  const setRotation = value => {
    const angle = previewRotation(value);
    localStorage.setItem(rotationKey, String(angle));
    setLiveRotation(angle);
  };
  const [code, setCode] = useState(""),
    [step, setStep] = useState("start"),
    [session, setSession] = useState(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const [shutterMode, setShutterMode] = useState(readShutterMode);
  const [timedShot, setTimedShot] = useState(null);
  const shutterJob = useRef(null);
  const startAutomaticFor = useRef(null);
  const [mirror, setMirror] = useState(
      () => localStorage.getItem(MIRROR_KEY) !== "0",
    ),
    // Chế độ lật ảnh quản trị đặt cho phòng (Quản lý máy): "device" = theo cài đặt trên máy này.
    [remoteFlip, setRemoteFlip] = useState("device"),
    [roomId, setRoomId] = useState(() => deviceRoom(device)),
    // Cách trả tiền của phòng (Quản lý máy): mua mã ở quầy / đút tiền tại máy, và chế độ thử.
    [roomInfo, setRoomInfo] = useState(null),
    [folder, setFolder] = useState(null),
    [folderAccess, setFolderAccess] = useState("none"),
    [cameraId, setCameraId] = useState(
      () => localStorage.getItem(CAMERA_KEY) || "",
    ),
    [cameras, setCameras] = useState([]),
    [zoom, setZoom] = useState(readCrop),
    // Thử máy bằng webcam máy tính (không có máy ảnh): nhớ trên máy này tới khi tắt.
    [webcamTest, setWebcamState] = useState(() => localStorage.getItem(WEBCAM_KEY) === "1"),
    // Chế độ máy yếu (mini PC đời cũ): hình trực tiếp vẽ bằng canvas.
    [lowPower, setLowPowerState] = useState(() => localStorage.getItem(LOW_POWER_KEY) === "1"),
    [liveLabel, setLiveLabel] = useState(""),
    [snapCount, setSnapCount] = useState(0);
  const [ready, setReady] = useState(false),
    [cameraIssue, setCameraIssue] = useState(null),
    [cameraOpening, setCameraOpening] = useState(false),
    [flash, setFlash] = useState(0),
    // Ảnh đang về từ máy ảnh (arrivals.js): hiện ảnh xem nhanh nhúng trong tệp, rồi ảnh nét; việc lưu vào máy chạy phía sau.
    [arrivals, setArrivals] = useState([]),
    [done, setDone] = useState(null),
    [left, setLeft] = useState(0),
    [remaining, setRemaining] = useState(0),
    [pending, setPending] = useState([]),
    [ending, setEnding] = useState(false),
    [composing, setComposing] = useState(false),
    [, setTick] = useState(0),
    // Ảnh máy ảnh đang ghi vào thư mục / đang đọc để gửi lên (chế độ ảnh gốc máy ảnh).
    [detecting, setDetecting] = useState(0),
    [reading, setReading] = useState(0),
    [, setScanInfo] = useState(null),
    // Gói và tiền đã nhận trong tab hiện tại.
    [sale, setSaleState] = useState(readSale),
    [video, setVideo] = useState(null),
    [print, setPrint] = useState(null);
  const videoUrl = useObjectUrl(video?.blob);
  const video$ = useRef(null),
    stream = useRef(null),
    alive = useRef(true),
    finishing = useRef(false),
    finishRetry = useRef({ at: 0, failures: 0, timer: null }),
    current = useRef(session),
    photoRequests = useRef(createSingleFlight()),
    originalRequests = useRef(createSingleFlight({ trailing: true })),
    originalRetry = useRef(null),
    photoWake = useRef(null),
    stateRequests = useRef(createSingleFlight()),
    request = useRef(0),
    // Ảnh của lượt đang chụp còn trên máy (ảnh gốc + ảnh xem nhanh): chọn ảnh, ghép khung và in
    // không phải chờ ảnh gốc tải lên mạng.
    localShots = useRef(new Map()),
    recorder = useRef(createClipRecorder()),
    endingRef = useRef(false),
    webcamRef = useRef(webcamTest),
    snapping = useRef(false),
    opening = useRef(false);
  current.current = session;
  const phase = phaseOf(session);
  // Lượt đã mở nhưng khách chưa bấm "Bắt đầu chụp" (openSession).
  const waitingStart = phase === "ready" && Boolean(session?.waitingStart);
  // Booking metadata also identifies Canon sessions before the room ping returns.
  const manualCapture = roomInfo?.kind === "selfbooth" ||
    session?.booking.source === "selfbooth" || isSelfbooth(session?.booking);
  const key = "photo-capture-" + device.slice(-24);
  const shown = useRef({});
  const mirrorRef = useRef(mirror);
  mirrorRef.current = mirror;
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const rotationRef = useRef(0);
  rotationRef.current = manualCapture ? liveRotation : 0;
  const setSale = (next) => {
    setSaleState(next);
    if (next) sessionStorage.setItem(SALE_KEY, JSON.stringify(next));
    else sessionStorage.removeItem(SALE_KEY);
  };
  // Khách bỏ đi giữa chừng: về màn chờ. Đã nhận tiền thật thì giữ nguyên để nhân viên xử lý.
  const backToStart = () => {
    setSale(null);
    setCode("");
    setError("");
    transition(() => setStep("start"), "fade");
  };
  useEffect(() => {
    if (!["method", "code", "package", "print"].includes(step) || sale?.bills?.length || busy) return;
    let timer;
    const reset = () => {
      clearTimeout(timer);
      timer = setTimeout(backToStart, 120_000);
    };
    reset();
    window.addEventListener("pointerdown", reset);
    window.addEventListener("keydown", reset);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("pointerdown", reset);
      window.removeEventListener("keydown", reset);
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps -- backToStart tạo mới mỗi lần vẽ; hẹn giờ về màn chờ chỉ đặt lại khi đổi màn / có tiền / đang bận
  }, [step, sale?.bills?.length, busy]);
  function applyFlip(flip) {
    setRemoteFlip(flip || "device");
    if (flip !== "on" && flip !== "off") return;
    mirrorRef.current = flip === "on";
    setMirror(flip === "on");
    localStorage.setItem(MIRROR_KEY, flip === "on" ? "1" : "0");
  }
  // Báo máy còn mở mỗi phút (Quản lý máy hiện Online / Offline), nhận chế độ lật ảnh và cách trả
  // tiền quản trị đặt từ xa.
  useEffect(() => {
    if (!device) return;
    let stopped = false;
    const ping = () =>
      api("/kiosk/ping", { method: "POST", body: { device } }).then(
        ({ room }) => {
          if (stopped) return;
          setRoomId(room._id);
          setRoomInfo(room);
          applyFlip(room.flip);
        },
        () => {},
      );
    ping();
    const timer = setInterval(ping, PING_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [device]);
  // Máy nhận tiền: mở lại cổng đã cho phép, luôn khóa nhận tiền ngoài màn trả tiền.
  useEffect(() => {
    billAcceptor.connect(false).catch(() => {});
    // The browser may open before a USB serial acceptor finishes starting.
    const reconnectBill = setInterval(() => {
      if (!billAcceptor.connected) billAcceptor.connect(false).catch(() => {});
    }, 5000);
    runKioskPrints();
    runKioskComposites();
    // Trạng thái in hiện ở màn cuối cho khách (lời nhắn thân thiện); lỗi kỹ thuật (print agent,
    // hết phim…) báo cho nhân viên ở trang quản trị, không hiện trên màn hình của khách.
    const stopPrint = watchKioskPrint((token, state) => {
      if (token === current.current?.accessToken || token === doneRef.current?.token) setPrint(state);
    });
    return () => {
      clearInterval(reconnectBill);
      stopPrint();
    };
  }, []);
  // Gửi kèm khi báo trạng thái lên máy chủ: quản trị xem được vì sao ảnh máy ảnh không về.
  const scanRef = useRef(null),
    diagRef = useRef({});
  diagRef.current = {
    mode: "folder",
    folder: folder?.name,
    access: folderAccess,
    cameras: cameras
      .map((c) => c.label || "?")
      .join(", ")
      .slice(0, 300),
  };
  const cameraError = useRef("");
  const kioskDiag = () => ({
    ...diagRef.current,
    camera: stream.current?.getVideoTracks()[0]?.label || "",
    cameraError: cameraError.current.slice(0, 300),
    ...scanRef.current,
  });
  const doneRef = useRef(null);
  doneRef.current = done;
  const readingRef = useRef(0),
    detectingRef = useRef(0),
    pendingRef = useRef(pending);
  readingRef.current = reading;
  detectingRef.current = detecting;
  pendingRef.current = pending;
  const trackPending = (next) => {
    const rows = typeof next === "function" ? next(pendingRef.current) : next;
    pendingRef.current = rows;
    setPending(rows);
  };
  // peeked: ảnh đã hiện một lần trong lượt này (không nháy trắng lần hai cho cùng một ảnh).
  const arrivalsRef = useRef([]),
    peeked = useRef(new Set()),
    peekJobs = useRef(new Map());
  const trackArrivals = (change) => {
    arrivalsRef.current = change(arrivalsRef.current);
    setArrivals(arrivalsRef.current);
  };
  const clearArrivals = () => {
    peeked.current = new Set();
    peekJobs.current = new Map();
    trackArrivals(() => []);
  };
  const trackReading = (change) => {
    readingRef.current += change;
    setReading(readingRef.current);
  };
  const trackDetecting = (count) => {
    detectingRef.current = count;
    setDetecting(count);
  };
  const netError = useRef("");
  const showNetError = (slot, message, toastMessage) => {
    netError.current = message;
    setError(message);
    notifyOnce(slot, "warning", toastMessage || message);
  };
  const netRecovered = () => {
    if (!netError.current) return;
    const message = netError.current;
    netError.current = "";
    setError((e) => (e === message ? "" : e));
    for (const slot of NET_SLOTS) delete shown.current[slot];
    toast.success("Đã kết nối lại máy chủ — ảnh tiếp tục được lưu.");
  };
  const notifyOnce = (slot, type, message, duration) => {
    if (shown.current[slot] === message || (NET_SLOTS.includes(slot) && shown.current[slot]))
      return;
    shown.current[slot] = message;
    toast[type](message, duration);
  };
  // Thư mục ảnh của máy ảnh đã chọn trước đó (trình duyệt có thể hỏi lại quyền đọc).
  const cameraSetup = cameraProfile(roomInfo?.kind || (manualCapture ? "selfbooth" : undefined));
  const folderReady = Boolean(roomInfo) || manualCapture;
  useEffect(() => {
    if (!folderReady) return;
    let active = true;
    setFolder(null);
    setFolderAccess("none");
    readSetting(cameraSetup.folderKey).then(
      async (handle) => {
        if (!handle || !active) return;
        const access = await folderPermission(handle, false);
        if (!active) return;
        setFolder(handle);
        setFolderAccess(access);
      },
      () => {},
    );
    return () => { active = false; };
  }, [folderReady, cameraSetup.folderKey]);
  async function pickFolder() {
    try {
      const handle = await window.showDirectoryPicker({
        id: cameraSetup.id,
        mode: "read",
      });
      await saveSetting(cameraSetup.folderKey, handle);
      setFolder(handle);
      setFolderAccess("granted");
      let jpegs = 0;
      try {
        for await (const [path] of listCameraFiles(handle))
          if (isJpeg(path)) jpegs++;
      } catch {
        /* vẫn dùng thư mục; lúc chụp sẽ báo lỗi đọc nếu có */
      }
      if (jpegs)
        toast.success(
          `Đã chọn thư mục ảnh “${handle.name}” — đang có ${jpegs} ảnh JPG.`,
        );
      else
        toast.warning(
          `Đã chọn thư mục ảnh “${handle.name}” nhưng máy chụp chưa thấy ảnh JPG nào. Hãy chọn đúng thư mục ${cameraSetup.app} đang lưu JPEG, hoặc chụp thử 1 tấm rồi bấm “Thử nhận ảnh từ máy ảnh”. Thư mục có ảnh mà vẫn báo 0: ${folderAccessHint(cameraSetup.folder)}`,
          15000,
        );
    } catch (e) {
      if (e.name !== "AbortError")
        toast.error("Không mở được thư mục ảnh: " + e.message);
    }
  }
  async function grantFolder() {
    const access = await folderPermission(folder, true);
    setFolderAccess(access);
    if (access === "granted") toast.success("Đã cho phép đọc thư mục ảnh.");
    else toast.warning("Trình duyệt chưa cho phép đọc thư mục ảnh.");
  }
  // Máy chụp mở cả ngày: giữ màn hình luôn sáng.
  useWakeLock();
  // Đã mở lượt: khởi động sẵn worker thu nhỏ ảnh cho tấm đầu tiên.
  const captureOpen = ["ready", "shoot"].includes(phase);
  useEffect(() => { if (captureOpen) warmImageWorker(); }, [captureOpen]);
  // PTB keeps live view on the kiosk. Selfbooth uses a separate HDMI monitor
  // and shows the latest JPEG here; webcam testing still needs a video element.
  const showLive = !manualCapture || webcamTest;
  const liveCamera = ["ready", "shoot"].includes(phase) && showLive;
  const reopenRef = useRef(null);
  // Cắm / rút thiết bị: mở lại hình trực tiếp nếu đang thiếu — không mở chồng khi đang mở dở
  // (mở / tắt camera có thể làm trình duyệt báo đổi thiết bị lần nữa).
  reopenRef.current = () => {
    if (liveCamera && !ready && !opening.current && !endingRef.current && !doneRef.current) openCamera();
  };
  useEffect(() => {
    const media = navigator.mediaDevices;
    if (!media) return;
    const refresh = (event) =>
      media.enumerateDevices().then(
        (list) => {
          setCameras(list.filter((d) => d.kind === "videoinput"));
          if (event) reopenRef.current();
        },
        () => {},
      );
    refresh();
    media.addEventListener?.("devicechange", refresh);
    return () => media.removeEventListener?.("devicechange", refresh);
  }, []);
  useEffect(() => {
    alive.current = true;
    if (params.get("device")) localStorage.setItem("harrod-device", device);
    try {
      const saved = JSON.parse(sessionStorage.getItem(key));
      if (saved) {
        // A kiosk updated during an old timer session must not fire a software shot.
        const resumed = {
          ...saved,
          mode: "remote",
          phase: saved.phase === "mode" ? "ready" : phaseOf(saved),
          readyEndsAt: saved.phase === "mode" ? Date.now() + READY_SECONDS * 1000 : saved.readyEndsAt,
        };
        setSession(resumed);
        sessionStorage.setItem(key, JSON.stringify(resumed));
      }
    } catch {}
    return () => {
      alive.current = false;
      shutterJob.current?.abort();
      // eslint-disable-next-line react-hooks/exhaustive-deps -- request là bộ đếm lượt (không phải phần tử DOM)
      request.current++;
      stream.current?.getTracks().forEach((t) => t.stop());
      billAcceptor.setEnabled(false).catch(() => {});
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps -- chỉ khi mở / đóng trang máy chụp
  }, []);
  function update(next) {
    if (!alive.current) return;
    // A finish/state request can begin before a new JPEG is read. Keep capture
    // chronology from the live session as well as the incoming booking snapshot.
    if (sameKioskSession(next, current.current) && current.current.captureOrder)
      next = { ...next, captureOrder: [...new Set([
        ...current.current.captureOrder, ...(next.captureOrder || []),
      ])] };
    current.current = next;
    setSession(next);
    sessionStorage.setItem(key, JSON.stringify(next));
  }
  const patch = (changes) => current.current && update({ ...current.current, ...changes });
  function stop() {
    request.current++;
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
    setReady(false);
  }
  // Mặc định dùng thẻ ghi hình / máy ảnh, không dùng OBS; nhớ lựa chọn của nhân viên.
  async function openCamera(id = cameraId) {
    if (opening.current) return false;
    const mode = webcamRef.current;
    opening.current = true;
    setCameraOpening(true);
    try {
      return await openCameraNow(id);
    } finally {
      opening.current = false;
      if (alive.current) {
        setCameraOpening(false);
        if (mode !== webcamRef.current && ['ready', 'shoot'].includes(phaseOf(current.current)))
          queueMicrotask(() => openCamera());
      }
    }
  }
  async function openCameraNow(id) {
    const turn = ++request.current;
    stream.current?.getTracks().forEach(track => track.stop());
    stream.current = null;
    setReady(false);
    setCameraIssue(null);
    let media;
    try {
      const opened = await openLiveVideo({ id, webcam: webcamRef.current });
      media = opened.stream;
      if (!alive.current || turn !== request.current || !video$.current) {
        media.getTracks().forEach((t) => t.stop());
        return false;
      }
      stream.current = media;
      setCameras(opened.cameras);
      video$.current.srcObject = media;
      await video$.current.play();
      if (!alive.current || turn !== request.current) { media.getTracks().forEach(track => track.stop()); return false; }
      setLiveLabel(media.getVideoTracks()[0]?.label || "");
      setReady(true);
      setError((e) => (e === CAMERA_ERROR ? "" : e));
      cameraError.current = '';
      media.getVideoTracks()[0]?.addEventListener('ended', () => {
        if (stream.current !== media) return;
        stream.current = null;
        setReady(false);
        setCameraIssue({ message: 'Nguồn hình vừa ngắt. Kiểm tra lại USB của thẻ ghi hình rồi bấm Mở lại camera.' });
      }, { once: true });
      delete shown.current.camera;
      return true;
    } catch (e) {
      if (alive.current && turn === request.current) {
        cameraError.current = `${e.name}: ${e.message}`.trim();
        const problem = cameraProblem(e);
        setCameraIssue(problem);
        setReady(false);
        stream.current = null;
        if (webcamRef.current) {
          setError(CAMERA_ERROR);
          notifyOnce('camera', 'warning', problem.message, 15000);
        }
      }
      return false;
    } finally { if (media && stream.current !== media) media.getTracks().forEach(track => track.stop()); }
  }
  async function start(s) {
    try {
      const sentAt = Date.now();
      const result = await api("/kiosk/start", {
        method: "POST",
        retry: 1,
        body: { captureToken: s.captureToken },
      });
      noteServerTime(result.serverTime, sentAt, Date.now());
      if (!canApplyKioskState(s, current.current, {
        active: alive.current && !doneRef.current,
        finishing: finishing.current,
      })) return;
      update({ ...s, booking: result.booking,
        ...(manualCapture && { phase: "shoot", readyEndsAt: undefined }),
      });
      delete shown.current.start;
      netRecovered();
      return true;
    } catch (e) {
      if (!alive.current || !sameKioskSession(s, current.current) || doneRef.current) return;
      if ([401, 409].includes(e.status)) return leaveSession(e.message);
      if (isTransient(e)) {
        showNetError("start", e.message, "Chưa kết nối được máy chủ — đang tự thử lại.");
        return false;
      }
      setError(e.message);
      toast.error(e.message);
    }
  }
  // Mã vé đã mở ở máy chụp khác, bị hủy hoặc phiên quá hạn: trả máy về màn chờ.
  function leaveSession(message) {
    shutterJob.current?.abort();
    clearTimeout(finishRetry.current.timer);
    finishRetry.current = { at: 0, failures: 0, timer: null };
    stop();
    sessionStorage.removeItem(key);
    shown.current = {};
    transition(() => {
      setSession(null);
      clearArrivals();
      setStep("start");
      setCode("");
      setError("");
    }, "zoom");
    toast.warning(message, 8000);
  }

  // ─── Mở lượt chụp: mã từ quầy hoặc trả tiền tại máy ─────────────────────
  function openSession(opened) {
    applyFlip(opened.flip);
    localShots.current = new Map();
    clearArrivals();
    recorder.current = createClipRecorder();
    setVideo(null);
    setPrint(null);
    // Mọi phòng (27/11 chủ tiệm): nhập mã / trả tiền xong chưa vào chụp ngay — màn chụp chờ khách bấm "Bắt đầu
    // chụp" (waitingStart). Đồng hồ của lượt chỉ chạy từ lúc bấm (máy chủ tính giờ ở /kiosk/start).
    transition(() => update({
      ...opened,
      mode: "remote",
      phase: "ready",
      waitingStart: true,
      readyEndsAt: undefined,
    }), "zoom");
    shown.current = {};
  }
  // Chế độ tự chụp chỉ khởi động khi khách bấm, kể cả khi một phiên được khôi phục sau tải lại.
  function beginShooting() {
    const s = current.current;
    if (!s?.waitingStart || phaseOf(s) !== "ready") return;
    if (automaticShutter && canUseTimer) {
      startAutomaticFor.current = s.captureToken;
      patch({ waitingStart: false, phase: "shoot", readyEndsAt: undefined });
      return;
    }
    patch({ waitingStart: false, readyEndsAt: manualCapture ? undefined : Date.now() + READY_SECONDS * 1000 });
  }
  // Both rooms use the physical shutter cable and full-size JPEGs from transfer software.
  const needsFolder = () => !webcamRef.current;
  const checkFolder = () => {
    if (!needsFolder()) return true;
    if (!canPickFolder) {
      toast.warning("Máy chụp cần Chrome hoặc Edge trên máy tính (Windows / macOS) để nhận ảnh từ máy ảnh.");
      return false;
    }
    if (!folder || folderAccess !== "granted") {
      toast.warning("Máy chụp chưa đọc được thư mục ảnh của máy ảnh. Nhờ nhân viên mở “Cài đặt máy chụp” để chọn / cho phép thư mục.");
      return false;
    }
    return true;
  };
  async function claim(e) {
    e.preventDefault();
    if (!device)
      return toast.warning("Máy chụp chưa được gán phòng. Nhờ lễ tân mở liên kết Cài máy chụp.");
    if (!/^\d{6}$/.test(code)) return toast.warning("Mã vé gồm đúng 6 chữ số.");
    if (!checkFolder()) return;
    setBusy(true);
    setError("");
    try {
      const claimed = await api("/kiosk/claim", { method: "POST", body: { code, device } });
      if (claimed.completed) {
        setSale(null);
        applyFlip(claimed.flip);
        transition(() => showDone(claimed.booking, claimed.accessToken, {}), "zoom");
        toast.info("Mã này đã chụp xong — quét QR để nhận ảnh nhé.");
        return;
      }
      setSale(null);
      openSession(claimed);
      toast.success("Mã hợp lệ! Chúc bạn có buổi chụp thật vui.");
    } catch (e) {
      setError(e.message);
      toast.error(e.message);
      if (e.status === 400) setCode("");
    } finally {
      setBusy(false);
    }
  }
  // Đủ tiền (hoặc bỏ qua ở chế độ thử): máy chủ mở lượt chụp bằng đúng mã giao dịch đã lưu.
  async function buy(skip = false) {
    const s = readSale() || sale;
    if (!s?.pack || busy) return false;
    if (!checkFolder()) return false;
    setBusy(true);
    setError("");
    try {
      const sheets = sheetsOf(s);
      const opened = await api("/kiosk/sale", {
        method: "POST",
        retry: 2,
        body: {
          device, package: s.pack._id, requestKey: s.requestKey, skip, bills: s.bills,
          prints: sheets,
          expectedTotal: saleTotal(s.pack, sheets, s.extraPrintPrice),
        },
      });
      setSale(null);
      openSession(opened);
      return true;
    } catch (e) {
      setError(e.message);
      toast.error(e.message);
      return false;
    } finally {
      setBusy(false);
    }
  }
  const roomPackages = useMemo(
    () => packages.filter((p) => !p.branches?.length || p.branches.includes(roomInfo?.branch)),
    [packages, roomInfo?.branch],
  );
  // Số tờ 10 × 15 khách mua (khổ nhỏ: 1 tờ = 2 tờ nhỏ), không dưới mức tối thiểu của gói.
  const sheetsOf = (s) => Math.max(minSheets(s.pack), Number(s.prints) || 0);
  const saleSheets = sale?.pack ? sheetsOf(sale) : 0;
  // Có thư mục ảnh của máy ảnh, hoặc đang thử máy bằng webcam (ảnh lấy thẳng từ hình trực tiếp).
  const cameraReady = Boolean(folder && folderAccess === "granted") || !needsFolder();
  function setLowPower(on) {
    localStorage.setItem(LOW_POWER_KEY, on ? "1" : "0");
    setLowPowerState(on);
    toast.success(on
      ? "Đã bật chế độ máy yếu: hình trực tiếp vẽ bằng canvas."
      : "Đã tắt chế độ máy yếu.");
  }
  function setWebcamTest(on) {
    localStorage.setItem(WEBCAM_KEY, on ? "1" : "0");
    webcamRef.current = on;
    setWebcamState(on);
    toast[on ? "info" : "success"](on
      ? "Đang thử máy bằng webcam máy tính: bấm phím Space trên bàn phím để chụp. Nhớ tắt khi đón khách."
      : "Đã tắt thử máy bằng webcam — máy chụp dùng máy ảnh như bình thường.");
    if (liveCamera && (!manualCapture || on)) openCamera();
  }
  // Thử máy bằng webcam: đếm 3‑2‑1 rồi chụp một khung hình từ webcam, nhận như ảnh từ máy ảnh.
  async function snapWebcam() {
    if (snapping.current || phaseOf(current.current) !== "shoot") return;
    snapping.current = true;
    try {
      for (let n = 3; n > 0; n--) {
        setSnapCount(n);
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
      setSnapCount(0);
      if (!webcamRef.current) return;
      await grabLiveFrame();
    } finally {
      snapping.current = false;
      setSnapCount(0);
    }
  }
  // Thử máy bằng webcam: chụp một khung hình từ hình trực tiếp, nhận như một ảnh từ máy ảnh.
  async function grabLiveFrame() {
    const v = video$.current;
    if (!v?.videoWidth || phaseOf(current.current) !== "shoot") throw new Error("Chưa có hình trực tiếp để chụp.");
    const canvas = document.createElement("canvas");
    drawLiveCapture(canvas, v, rotationRef.current);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.92));
    canvas.width = canvas.height = 0;
    if (!blob) throw new Error("Không chụp được khung hình.");
    const name = `WEBCAM_${Date.now()}.jpg`;
    await importCameraPhoto(new File([blob], name, { type: "image/jpeg", lastModified: Date.now() }), `live/${name}`);
  }
  // Loại phòng (Quản lý máy → Cài máy chụp): photobooth (khách chọn Nhập mã / Tiền mặt, in DNP) hoặc
  // Selfbooth: khách trả tiền ở quầy, nhập mã của gói rồi chụp luôn, in tờ 20 × 30.
  const selfbooth = manualCapture;
  // Lượt mua dở (đã chọn gói / số tờ) chỉ có ở phòng photobooth. Phòng đã đổi sang Selfbooth: bỏ lượt
  // mua dở chưa nhận tiền, về màn chờ. Đã nhận tiền thật thì giữ lại để nhân viên xử lý.
  const roomKind = roomInfo?.kind;
  useEffect(() => {
    if (roomKind !== "selfbooth" || !sale || sale.bills?.length) return;
    setSale(null);
    if (["method", "code", "package", "print", "pay"].includes(step)) transition(() => setStep("start"), "fade");
  // eslint-disable-next-line react-hooks/exhaustive-deps -- chỉ khi đổi loại phòng hoặc lượt mua dở; step / sale đọc lúc đó
  }, [roomKind, sale?.pack, sale?.bills?.length]);
  const cashReady = Boolean(roomInfo?.cashCheckoutReady);
  // Phòng photobooth bán tờ bé / tờ to (DNP RX1); gói 20 × 30 là của phòng Selfbooth.
  const boothPackages = useMemo(() => roomPackages.filter((p) => !isSelfbooth(p)), [roomPackages]);
  // ─── Chụp ────────────────────────────────────────────────────────────────
  // Hình trực tiếp mở khi chuẩn bị chụp, tắt khi chuyển sang chọn ảnh.
  useEffect(() => {
    if (!session?.captureToken) return;
    if (liveCamera) {
      if (!stream.current) openCamera();
    } else stop();
  // eslint-disable-next-line react-hooks/exhaustive-deps -- mở / tắt hình trực tiếp theo lượt chụp; openCamera tạo mới mỗi lần vẽ
  }, [session?.captureToken, liveCamera]);
  // Máy chủ bắt đầu tính giờ trước khi chụp; luồng đếm giờ chỉ đếm khi đã mở phiên thành công.
  useEffect(() => {
    // Chưa bấm "Bắt đầu chụp": chưa báo máy chủ tính giờ.
    if (!session?.captureToken || waitingStart || (phase !== "shoot" && !(manualCapture && phase === "ready"))) return;
    let stopped = false, running = false, timer, failures = 0;
    const resume = async () => {
      if (stopped || running || doneRef.current || !sameKioskSession(session, current.current)) return;
      if (current.current.booking.captureStartedAt) {
        if (manualCapture && phase === "ready") patch({ phase: "shoot", readyEndsAt: undefined });
        return;
      }
      running = true;
      clearTimeout(timer);
      try {
        const ok = await start(current.current);
        if (!stopped && ok === false)
          timer = setTimeout(resume, Math.min(30000, 3000 * 2 ** Math.min(failures++, 4)));
      } finally {
        running = false;
      }
    };
    resume();
    const unsubscribe = onNetworkRecovery(resume);
    return () => {
      stopped = true;
      clearTimeout(timer);
      unsubscribe();
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps -- bắt đầu tính giờ một lần mỗi lượt / bước; start / patch đọc phiên mới nhất qua current.current
  }, [session?.captureToken, phase, manualCapture, waitingStart]);
  // Quay video tua nhanh trong lúc chụp (hình trực tiếp HDMI, hoặc webcam khi thử máy). Webcam máy
  // tính quay ở chế độ nhẹ (VP8 phần mềm, 720p): H.264 phần cứng với webcam laptop đã làm sập tab
  // Chrome (STATUS_BREAKPOINT). Phòng Selfbooth (tờ 20 × 30) không quay: khách nhận ảnh gốc qua QR.
  useEffect(() => {
    if (phase === "shoot" && ready && stream.current && !isSelfbooth(session?.booking))
      recorder.current.start(stream.current, { light: webcamRef.current });
  // eslint-disable-next-line react-hooks/exhaustive-deps -- bắt đầu quay video khi vào bước chụp; loại phòng không đổi giữa lượt
  }, [phase, ready, webcamTest]);
  // Đồng hồ các bước chuẩn bị / chọn ảnh / chọn khung: kiểm tra 4 lần mỗi giây nhưng chỉ vẽ lại khi
  // số giây hiển thị đổi (vẽ lại cả màn hình liên tục tranh CPU với việc ghép video tua nhanh).
  useEffect(() => {
    if (!["ready", ...PICK_PHASES].includes(phase) || (manualCapture && phase === "ready")) return;
    const timer = setInterval(() => {
      const s = current.current;
      setTick(`${secondsUntil(s?.readyEndsAt)}:${secondsUntil(s?.selectEndsAt || s?.frameEndsAt)}`);
    }, 250);
    return () => clearInterval(timer);
  }, [phase, manualCapture]);
  const preCount = manualCapture ? 0 : secondsUntil(session?.readyEndsAt);
  useEffect(() => {
    if (phase === "ready" && !waitingStart && !manualCapture && !preCount) patch({ phase: "shoot" });
  // eslint-disable-next-line react-hooks/exhaustive-deps -- patch tạo mới mỗi lần vẽ (ghi vào phiên mới nhất)
  }, [phase, preCount, manualCapture, waitingStart]);

  // Ảnh gốc 15 MB của máy ảnh: gửi sau ảnh xem trước, tối đa hai tệp nền (chung với video), khi không có việc
  // khách đang chờ (ảnh xem trước, tờ in, ảnh ghép — uplink.js). Lỗi mạng: thử lại sau 20 giây.
  // Ảnh lỗi được giữ lại và thử sau, không chặn ảnh của khách khác. Chỉ bỏ ảnh / album không còn
  // (410), hoặc 404 sau 1 ngày; không thay thời điểm gốc khi thử lại.
  function sendOriginals() {
    return originalRequests.current.run(async () => {
      clearTimeout(originalRetry.current);
      const retry = await flushOriginalPhotos({
        // The preview drain holds the uplink gate for its whole burst. A failed
        // preview stays durable but must not block already acknowledged photos.
        isActive: () => alive.current,
        beforeNext: whenUplinkIdle,
        // One extra original can prepare/send while two earlier commits are waiting.
        // direct-upload.js still caps the actual photo/video transfers at two.
        concurrency: 3,
        readPending,
        upload: (row) => saveOriginal(row.token, row),
        removePending,
        savePending,
        onError: (_row, error) => console.warn("Chưa gửi được ảnh gốc; giữ ảnh trên máy và tự thử lại.", error.status || error.code || "", error.message),
      });
      if (retry && alive.current) originalRetry.current = setTimeout(sendOriginals, 20000);
    }).catch((error) => console.warn("Chưa đọc/lưu được hàng ảnh gốc trên máy.", error.message));
  }
  useEffect(() => {
    sendOriginals();
    const timer = setInterval(sendOriginals, 30000);
    const unsubscribe = onNetworkRecovery(sendOriginals);
    return () => {
      clearInterval(timer);
      clearTimeout(originalRetry.current);
      unsubscribe();
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps -- vòng gửi ảnh gốc chạy suốt; sendOriginals đọc hàng đợi mới nhất
  }, []);
  async function sync() {
    if (!current.current || !alive.current) return;
    const started = current.current;
    photoWake.current?.();
    return photoRequests.current.run(async () => {
      try {
        await priority(() => drainPendingPhotos({
          isActive: () => alive.current && sameKioskSession(started, current.current) &&
            Boolean(kioskPhotoPath(current.current)),
          readPending: () => readPending(started.accessToken).then((rows) => rows.filter(isPreviewPending)),
          subscribe: (wake) => {
            photoWake.current = wake;
            return () => { if (photoWake.current === wake) photoWake.current = null; };
          },
          upload: (row) => {
            const live = current.current;
            const path = kioskPhotoPath(live);
            // Ảnh xem trước tới trước (~0,3 MB): album có ảnh trong vài giây; ảnh gốc gửi sau.
            if (row.preview instanceof Blob)
              return priority(() => savePreview(path, row, { captureToken: live.captureToken }));
            return savePhoto(path, row.image, {
              captureToken: live.captureToken,
              clientKey: row.id,
              mirrored: row.mirrored,
              preview: row.preview,
            });
          },
          onSaved: async (row, b) => {
            const live = current.current;
            if (canApplyKioskPhoto(started, live, b))
              update({ ...live, booking: { ...mergeUploadedPhotos(live.booking, b), status: b.status } });
            if (row.preview instanceof Blob) await markOriginalPending(row);
            else await removePending(row.id);
            trackPending((list) => list.filter((p) => p.id !== row.id));
            sendOriginals();
          },
        }));
        if (alive.current && sameKioskSession(started, current.current)) netRecovered();
      } catch (e) {
        if (!alive.current || !sameKioskSession(started, current.current)) return;
        // Phiên vừa chốt trong lúc ảnh đang gửi: lần đồng bộ sau gửi thẳng vào album, không phải
        // lỗi mạng nên không báo khách.
        if (e.status === 409) return;
        showNetError(
          "sync",
          "Ảnh đang giữ an toàn trên thiết bị, chưa đồng bộ: " + e.message,
          "Mạng chập chờn — ảnh vẫn được giữ an toàn trên máy và sẽ tự đồng bộ.",
        );
      }
    });
  }
  // Chốt phiên trên máy chủ (chạy nền, tự thử lại): khách đi tiếp sang chọn ảnh ngay, ảnh gốc
  // vẫn tiếp tục tải lên album phía sau.
  async function finishOnServer() {
    const s = current.current;
    if (!s || finishing.current || s.booking.status === "completed") return;
    finishing.current = true;
    try {
      const booking = await api("/kiosk/finish", {
        method: "POST",
        retry: 1,
        body: { captureToken: s.captureToken },
      });
      clearTimeout(finishRetry.current.timer);
      finishRetry.current = { at: 0, failures: 0, timer: null };
      netRecovered();
      if (sameKioskSession(s, current.current))
        update({ ...current.current, booking: mergeKioskFinish(current.current.booking, booking) });
      sync();
    } catch (e) {
      if (!sameKioskSession(s, current.current)) return;
      if (isTransient(e) || e.status >= 500) {
        const retry = finishRetry.current;
        const delay = Math.max(e.retryAfterMs || 0, Math.min(30000, 2000 * 2 ** Math.min(retry.failures++, 4)));
        retry.at = Date.now() + delay;
        clearTimeout(retry.timer);
        retry.timer = setTimeout(() => {
          if (alive.current && sameKioskSession(s, current.current)) finishOnServer();
        }, delay);
        showNetError("finish", e.message, "Chưa kết nối được máy chủ — máy chụp tự thử lại, bạn cứ chọn ảnh.");
      }
    } finally {
      finishing.current = false;
    }
  }
  // Ghép các clip thành video tua nhanh trong lúc khách chọn ảnh, rồi gửi lên album.
  async function makeVideo(clips, s) {
    if (!clips.length) return;
    setVideo({ token: s.accessToken, pending: true });
    let blob = null;
    try {
      blob = await buildTimelapse(clips, { zoom: zoomRef.current, light: webcamRef.current, mirror: mirrorRef.current });
    } catch {
      blob = null;
    }
    if (!blob) {
      setVideo((v) => (v?.token === s.accessToken ? { token: s.accessToken } : v));
      return;
    }
    // Only the current guest owns a local preview; the old guest's upload below
    // still finishes even if a new session has already started.
    if (alive.current && current.current?.accessToken === s.accessToken)
      setVideo((v) => (v?.token === s.accessToken || !v ? { token: s.accessToken, blob } : v));
    const body = new Blob([blob], { type: blob.type.split(";")[0] || "video/webm" });
    for (let attempt = 0; attempt < 6; attempt++) {
      try {
        // Thẳng lên kho R2 khi được, không thì qua máy chủ (direct-upload.js).
        // Large videos must not prevent the next original photo from starting its upload.
        await saveVideo(body, s.captureToken);
        return;
      } catch (e) {
        if (!isTransient(e) && !(e.status >= 500)) return;
        await new Promise((resolve) => setTimeout(resolve, 5000 * (attempt + 1)));
      }
    }
  }
  // Ảnh của lượt chụp theo thứ tự chụp: ảnh trên máy (nhanh) hoặc ảnh đã lưu trên máy chủ.
  const shotsOf = (s) => {
    if (!s) return [];
    const photos = s.booking.photos.filter((p) => p.kind === "original");
    const saved = new Map(photos.map((p) => [p.clientKey || String(p.id), p]));
    const order = [...new Set([...(s.captureOrder || []), ...photos.map((p) => p.clientKey || String(p.id))])];
    return order
      .map((shotKey) => {
        const local = localShots.current.get(shotKey);
        const server = saved.get(shotKey);
        if (!local && !server) return null;
        return {
          key: shotKey,
          preview: local?.preview ||
            getApiUrl(`/api/albums/${s.accessToken}/photos/${server.id}?size=preview`),
          media: server,
          thumbnail: !local?.preview && server ? storageLink(server, "thumbnail") : null,
          image: local?.image,
          mirrored: local ? local.mirrored : Boolean(server?.mirrored),
          serverId: server?.id,
          originalPending: !local?.image && server?.originalPending,
        };
      })
      .filter(Boolean);
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps -- shotsOf đọc pending (ảnh còn trên máy): tính lại khi phiên hoặc ảnh chờ gửi đổi
  const shots = useMemo(() => shotsOf(session), [session, pending]);
  const taken = shots.length;
  const shotQuota = manualCapture ? 0 : Number(session?.booking.shots) || 0;
  const shutterRoom = roomInfo?.kind === "photobooth" && !manualCapture;
  const automaticShutter = shutterMode === AUTO_SHUTTER_MODE;
  const shutterDelay = automaticShutter ? AUTO_SHUTTER_SECONDS : shutterMode;
  const canUseTimer = shutterRoom && !webcamTest && shutterSupported && shutterDelay > 0 && hasShutterPort();

  async function takeTimedShot() {
    const s = current.current;
    if (!canUseTimer || shutterJob.current) return;
    const savedPhotos = () => new Set(shotsOf(current.current).map(({ key }) => key));
    const hasRoomForPhoto = () => {
      if (!shotQuota) return true;
      const seen = savedPhotos();
      for (const { token, key, id } of arrivalsRef.current) {
        if (token === s?.accessToken) seen.add(id || key);
      }
      return seen.size < shotQuota;
    };
    const inSession = () => alive.current && !endingRef.current &&
      document.visibilityState === "visible" && phaseOf(current.current) === "shoot" &&
      !webcamRef.current && sameKioskSession(s, current.current);
    const canShoot = (seconds) => inSession() &&
      new Date(current.current.booking.captureEndsAt).getTime() > serverNow() + seconds * 1000 + 500 &&
      hasRoomForPhoto();
    if (!canShoot(shutterDelay)) return;
    const job = new AbortController();
    shutterJob.current = job;
    const active = () => !job.signal.aborted && inSession();
    const onVisibility = () => { if (document.hidden) job.abort(); };
    document.addEventListener("visibilitychange", onVisibility);
    const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const photoArrived = ({ before }) => [...savedPhotos()].some((key) => !before.has(key));
    const waitForPhoto = async (shot) => {
      if (photoArrived(shot)) return true;
      if (active()) setTimedShot({ status: "Đang nhận ảnh…", pendingPhoto: true });
      while (active()) {
        if (photoArrived(shot)) return true;
        if (performance.now() >= shot.deadline) throw new Error("Chưa nhận được ảnh. Kiểm tra X Acquire trước khi chụp lại.");
        await pause(250);
      }
      return false;
    };
    setTimedShot({ status: "Đang kết nối mạch chụp…" });
    try {
      await withShutterRelease(async (release) => {
        let lastShot;
        while (active() && canShoot(shutterDelay)) {
          if (lastShot && shotQuota && lastShot.before.size + 1 >= shotQuota) break;
          const deadline = performance.now() + shutterDelay * 1000;
          while (active()) {
            const ms = deadline - performance.now();
            const count = Math.ceil(ms / 1000);
            if (count <= 0) break;
            setTimedShot({ count, pendingPhoto: lastShot && !photoArrived(lastShot) });
            await pause(ms - (count - 1) * 1000);
          }
          // Đếm cho tấm tiếp theo trong lúc ảnh về, nhưng chỉ bấm khi đã thấy ảnh của tấm trước.
          if (lastShot && !(await waitForPhoto(lastShot))) break;
          if (!active() || !canShoot(0)) break;
          const before = savedPhotos();
          setTimedShot({ status: "Đang chụp…", pendingPhoto: true });
          await release();
          lastShot = { before, deadline: performance.now() + 12000 };
          if (!automaticShutter) break;
        }
        if (lastShot && active()) await waitForPhoto(lastShot);
      });
    } catch (cause) {
      if (active()) toast.warning(cause.message);
    } finally {
      document.removeEventListener("visibilitychange", onVisibility);
      shutterJob.current = null;
      if (alive.current) setTimedShot(null);
    }
  }
  useEffect(() => {
    if (!automaticShutter || !canUseTimer || phase !== "shoot" || !session?.booking.captureStartedAt ||
        !session.booking.captureEndsAt || startAutomaticFor.current !== session.captureToken) return;
    startAutomaticFor.current = null;
    takeTimedShot();
  // eslint-disable-next-line react-hooks/exhaustive-deps -- chỉ khởi động sau khi máy chủ mở đúng lượt khách vừa bấm
  }, [automaticShutter, canUseTimer, phase, session?.booking.captureStartedAt, session?.booking.captureEndsAt, session?.captureToken]);
  // PTB chọn khung trước; Selfbooth giữ bước QR để chọn ảnh trên điện thoại.
  async function endCapture(expired = false) {
    const s = current.current;
    if (!s || endingRef.current || phaseOf(s) !== "shoot") return;
    shutterJob.current?.abort();
    endingRef.current = true;
    setEnding(true);
    try {
      // Đợi ảnh đang đọc từ thư mục máy ảnh (trên máy, vài giây) — không đợi tải lên mạng.
      const deadline = Date.now() + (expired ? 15000 : 30000);
      while ((readingRef.current || detectingRef.current) && Date.now() < deadline)
        await new Promise((resolve) => setTimeout(resolve, 300));
      const clips = await recorder.current.stop();
      stop();
      finishOnServer();
      makeVideo(clips, s);
      const live = current.current;
      const list = shotsOf(live);
      if (!list.length) {
        transition(() => showDone(live.booking, live.accessToken, { expired }), "zoom");
        return;
      }
      // Phòng Selfbooth (tờ 20 × 30 máy DS820): không chọn ảnh ở máy chụp. Hết giờ (hoặc khách bấm Chụp xong) là
      // hiện mã QR: khách thả tim, làm đẹp, ghép khung và gửi in trên điện thoại.
      if (isSelfbooth(live.booking)) {
        transition(() => showDone(live.booking, live.accessToken, { expired, studio: true }), "zoom");
        if (expired) toast.info("Đã hết thời gian chụp — quét mã QR để chọn ảnh nhé.");
        return;
      }
      transition(() => update({
        ...live,
        phase: "frame-pick",
        selected: [],
        selectEndsAt: Date.now() + selectSecondsOf(settings) * 1000,
      }), "zoom");
      if (expired) toast.info("Đã hết thời gian chụp — mời bạn chọn khung ảnh.");
    } finally {
      endingRef.current = false;
      setEnding(false);
    }
  }
  // Ảnh chưa gửi lên được giữ trên máy và tự gửi tiếp trong lúc khách chọn ảnh & khung.
  useEffect(() => {
    if (!PICK_PHASES.includes(phase)) return;
    sync();
    const timer = setInterval(sync, 5000);
    const unsubscribe = onNetworkRecovery(sync);
    return () => {
      clearInterval(timer);
      unsubscribe();
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps -- đồng bộ mỗi 5 giây trong bước chọn; sync tạo mới mỗi lần vẽ
  }, [phase, session?.accessToken]);

  // ─── Chọn ảnh & khung ────────────────────────────────────────────────────
  const selectCount = Math.max(1, Number(session?.booking.selectCount) || 4);
  const frames = useMemo(
    () => frameCandidates(catalogFrames, {
      count: Math.min(selectCount, Math.max(1, shots.length)),
      printSize: session?.booking.printSize,
      themeOrder: (settings.themes || []).map((t) => t.name),
    }),
    [catalogFrames, selectCount, shots.length, session?.booking.printSize, settings.themes],
  );
  const flowShots = PICK_PHASES.includes(phase) ? shots : [];
  const { bitmaps, retryPreviews } = useShotBitmaps(flowShots, session?.accessToken, session?.selected);
  const frameIndex = Math.min(session?.frameIndex || 0, Math.max(0, frames.length - 1));
  // Nạp ảnh khung trong lúc chụp; màn khung riêng dùng trực tiếp ảnh danh mục.
  // Khóa theo danh sách khung để không nạp lại sau mỗi tấm máy ảnh gửi về.
  const preloadKey = ['ready', 'shoot', ...PICK_PHASES].includes(phase) ? frames.map((f) => f._id).join() : "";
  useEffect(() => {
    if (!preloadKey) return;
    const controller = new AbortController();
    const timer = setTimeout(() => preloadFrameTiles(frames, { first: frames[frameIndex], signal: controller.signal }), 1000);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps -- preloadKey = danh sách khung; khung đang xem đọc lúc bắt đầu nạp
  }, [preloadKey]);
  // Số ảnh cần chọn theo khung đang xem (khổ lớn / nhỏ: số ô của khung; Selfbooth: theo gói).
  const needOf = (frame) => frameNeed(frame, {
    count: selectCount, printSize: session?.booking.printSize, shots: shots.length,
  });
  const need = needOf(frames[frameIndex]);
  const selected = (session?.selected || []).slice(0, need);
  // Đổi sang khung ít ô hơn: giữ các tấm chọn trước, bỏ phần thừa.
  const changeFrame = (i) => {
    const keep = needOf(frames[i]);
    const list = current.current?.selected || [];
    patch({ frameIndex: i, ...(list.length > keep && { selected: list.slice(0, keep) }) });
  };
  // Ảnh lấp ô trống đầu tiên, không dồn các ô còn lại. Một ảnh dùng được cho nhiều ô (chạm lại ảnh đã
  // chọn = thêm vào ô trống tiếp theo); bỏ ảnh bằng cách chạm ô đó trên khung.
  const pickShot = (shotKey) => {
    const list = current.current.selected || [];
    patch({ selected: addPhotoSlot(list, need, shotKey) });
  };
  const removePick = (slot) => {
    const list = current.current.selected || [];
    patch({ selected: removePhotoSlot(list, need, slot) });
  };
  const clearPicks = () => patch({ selected: [] });
  // Existing select/frame sessions resume without losing their photos or decor.
  const choosing = PICK_PHASES.includes(phase);
  const selectLeft = secondsUntil(session?.selectEndsAt || session?.frameEndsAt);
  // Hết giờ: tự chọn các tấm đầu cho đủ rồi in.
  useEffect(() => {
    if (choosing && (session.selectEndsAt || session.frameEndsAt) && !selectLeft && !composing) confirmFrame();
  // eslint-disable-next-line react-hooks/exhaustive-deps -- chỉ khi hết giờ chọn; confirmFrame tự chặn khi đang ghép
  }, [phase, selectLeft]);
  // Màu ảnh (filter) và nhãn dán khách chọn, lưu cùng phiên để tải lại trang vẫn giữ.
  const filters = useMemo(() => filterChoices(settings), [settings]);
  const changeDecor = (changes) =>
    current.current && patch({ decor: { ...NO_DECOR, ...current.current.decor, ...changes } });
  // Ghép và lưu tờ in trước khi hiện QR. Việc gửi RX1 và tải album chạy riêng sau đó.
  async function confirmFrame() {
    const s = current.current;
    if (!s || composing || !PICK_PHASES.includes(phaseOf(s))) return;
    const frame = frames[Math.min(s.frameIndex || 0, Math.max(0, frames.length - 1))];
    // Ảnh xem trước ở màn QR, ảnh trong album và ảnh in cùng ảnh, màu ảnh, nhãn dán và phóng / dời / xoay
    // khách đã chọn; chưa chọn đủ (hết giờ) thì lấp ô trống (finish-frame.js).
    const { chosenShots, look } = chosenLook(s, shotsOf(s), needOf(frame), settings);
    setComposing(true);
    try {
      // Save the finished sheet even when the room printer is disconnected.
      let composite = "";
      const albumLink = `${window.location.origin}/album/${s.accessToken}`;
      const printsCount = Number(s.booking.prints) || 0;
      let printJob;
      if (frame) {
        ({ composite, printJob } = await renderPrintJob(frame, chosenShots, s, look, albumLink));
      } else {
        notifyOnce("no-frame", "warning", "Chưa có khung ảnh nào đang bật — thêm khung ở Quản lý → Khung ảnh để ghép và in.", 15000);
        const first = chosenShots[0];
        if (first) {
          const cached = bitmaps.get(first.key);
          const image = cached || await previewBitmap(first, s.accessToken).catch(() => null);
          try { if (image) composite = qrPreview(image); }
          finally { if (!cached) image?.close(); }
        }
      }
      // Keep the exact sheet on disk before leaving the editor. RX1 and the
      // photo album can then finish independently of the QR screen.
      const staged = printJob ? await stageKioskPrint(printJob, { saveOnly: !printsCount }) : null;
      const printing = staged?.printing.catch((e) => setPrint({ status: "failed", message: e.message }));
      transition(() => showDone(s.booking, s.accessToken, { composite, framed: Boolean(frame), prints: printsCount }), "zoom");
      if (printJob) {
        // Bản ghép chất lượng in: gửi vào album (khách xem / tải) và, nếu gói có in, ra máy in.
        (async () => {
          try {
            await saveAlbumComposite(frame, chosenShots, s, look, albumLink);
          } catch {
            toast.error("Chưa lưu được ảnh ghép vào album. Vui lòng báo nhân viên.");
          }
          await printing;
        })();
      }
    } catch (error) {
      setError(error.message);
      toast.error(error.message);
    } finally {
      setComposing(false);
    }
  }
  // studio: phòng Selfbooth — khách chọn ảnh, làm đẹp, ghép khung và gửi in trên điện thoại (quét QR).
  function showDone(booking, accessToken, { expired = false, composite = "", framed = true, prints, studio = false } = {}) {
    setLeft(QR_SECONDS);
    setPrint(kioskPrintState(accessToken) || null);
    setDone({
      token: accessToken,
      url: `${window.location.origin}/album/${accessToken}`,
      code: booking.code,
      printSize: booking.printSize,
      photos: booking.photos.filter((p) => p.kind === "original").length,
      composite,
      framed,
      prints: prints ?? 0,
      expired,
      studio,
      // Khách đút dư ở máy nhận tiền (máy không trả tiền thừa): nhắc ra quầy nhận lại.
      change: booking.source === "kiosk" && booking.paymentMethod === "cash" && booking.paid
        ? Math.max(0, (Number(booking.cashReceived) || 0) - (Number(booking.total) || 0)) : 0,
    });
  }
  // Màn QR tự đóng sau 2 phút để phòng sẵn sàng cho khách tiếp theo.
  function nextGuest() {
    clearTimeout(finishRetry.current.timer);
    finishRetry.current = { at: 0, failures: 0, timer: null };
    stop();
    sessionStorage.removeItem(key);
    // Ảnh gốc của khách vừa xong vẫn nằm trong hàng gửi (IndexedDB) nếu chưa tải lên hết.
    localShots.current = new Map();
    transition(() => {
      setDone(null);
      setSession(null);
      clearArrivals();
      setCode("");
      setStep("start");
      setError("");
      setVideo(null);
      setPrint(null);
      shown.current = {};
    }, "zoom");
  }
  useEffect(() => {
    if (!done) return;
    const timer = setInterval(() => setLeft((n) => n - 1), 1000);
    return () => clearInterval(timer);
  }, [done]);
  useEffect(() => {
    if (done && left <= 0) nextGuest();
  // eslint-disable-next-line react-hooks/exhaustive-deps -- màn QR hết giờ thì sang khách mới; nextGuest tạo mới mỗi lần vẽ
  }, [done, left]);
  // Ảnh còn kẹt trên máy (mất mạng lúc chụp) được gửi tiếp vào album khi có mạng.
  useEffect(() => {
    if (session && !done) return;
    let stopped = false;
    const isIdle = () => !stopped && alive.current &&
      (!current.current || doneRef.current);
    const flush = () => photoRequests.current.run(() => flushPendingPhotos({
      isIdle,
      readPending: () => readPending().then((rows) => rows.filter(isPreviewPending)),
      upload: (row) => row.preview instanceof Blob
        ? priority(() => savePreview(`/albums/${row.token}/photos`, row))
        : savePhoto(`/albums/${row.token}/photos`, row.image, { clientKey: row.id, mirrored: row.mirrored, preview: row.preview }),
      removePending: async (id, row) => {
        if (row?.preview instanceof Blob) await markOriginalPending(row);
        else await removePending(id);
      },
      onSaved: (row) => {
        trackPending((list) => list.filter((p) => p.id !== row.id));
        sendOriginals();
      },
    })).catch(() => {});
    flush();
    const timer = setInterval(flush, 15000);
    const unsubscribe = onNetworkRecovery(flush);
    return () => {
      stopped = true;
      clearInterval(timer);
      unsubscribe();
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps -- gửi tiếp ảnh còn kẹt khi máy rảnh; sendOriginals tạo mới mỗi lần vẽ
  }, [session, done]);
  // Đồng hồ phiên chụp và báo trạng thái: chỉ chạy trong lúc chụp.
  useEffect(() => {
    if (!session?.booking.captureEndsAt || phase !== "shoot" || done) return;
    let stopped = false;
    // Giờ kết thúc theo giờ máy chủ, so với giờ máy chủ (đã bù đồng hồ lệch của máy này): gói 10 phút
    // luôn bắt đầu từ 10:00 dù mini PC chạy nhanh / chậm.
    const clock = () => {
      const secondsLeft = Math.max(
        0,
        Math.ceil((new Date(current.current.booking.captureEndsAt) - serverNow()) / 1000),
      );
      setRemaining(secondsLeft);
      if (!secondsLeft) endCapture(true);
    };
    clock();
    const timer = setInterval(clock, 250);
    const pollState = () => stateRequests.current.run(async () => {
      const s = current.current;
      const isCurrent = () => canApplyKioskState(s, current.current, {
        active: !stopped && alive.current,
        finishing: finishing.current,
      });
      if (!s || !isCurrent()) return;
      try {
        const sentAt = Date.now();
        const result = await api("/kiosk/state", {
          method: "POST",
          timeout: 10000,
          body: { captureToken: s.captureToken, diag: kioskDiag() },
        });
        noteServerTime(result.serverTime, sentAt, Date.now());
        if (isCurrent()) update({ ...s, booking: result.booking });
        if (!stopped && alive.current && sameKioskSession(s, current.current)) sync();
      } catch (e) {
        if (!isCurrent()) return;
        if ([401, 409].includes(e.status)) return leaveSession(e.message);
        showNetError("poll", e.message, "Mất kết nối máy chủ — ảnh vẫn được giữ trên máy chụp và sẽ tự đồng bộ.");
      }
    });
    const retry = () => { pollState(); sync(); };
    const poll = setInterval(pollState, 5000);
    const unsubscribe = onNetworkRecovery(retry);
    return () => {
      stopped = true;
      clearInterval(timer);
      clearInterval(poll);
      unsubscribe();
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps -- đồng hồ phiên và báo trạng thái theo lượt / bước; các hàm gọi tới đọc phiên mới nhất qua current.current
  }, [session?.booking.captureEndsAt, phase, done]);
  // Tải lại trang giữa lượt chụp: ảnh chưa gửi lên vẫn còn trên máy, dùng lại để chọn và in.
  useEffect(() => {
    let live = true;
    if (!session?.accessToken) {
      trackPending([]);
      return;
    }
    readPending(session.accessToken).then(
      (rows) => {
        if (!live) return;
        for (const row of rows)
          if (!localShots.current.has(row.id))
            localShots.current.set(row.id, { image: row.image, preview: row.preview, mirrored: row.mirrored });
        // Ảnh đã lên album (chỉ còn chờ gửi ảnh gốc) không tính là ảnh chưa đồng bộ.
        trackPending(rows.filter(isPreviewPending));
      },
      () => {},
    );
    return () => { live = false; };
  }, [session?.accessToken]);
  const quotaOf = (s) => (s.booking.source === "selfbooth" || isSelfbooth(s.booking) ? Infinity : Number(s.booking.shots) || Infinity);
  // Hiện ngay ảnh xem nhanh nhúng trong tệp, kể cả khi tệp chưa ghi xong. false: phần đầu tệp chưa đủ, xem lại sau.
  function peekCameraPhoto(file, path) {
    const job = showQuickPreview(file);
    peekJobs.current.set(path, job.catch(() => false));
    return job;
  }
  async function showQuickPreview(file) {
    const s = current.current;
    if (!s || phaseOf(s) !== "shoot") return true;
    const found = await quickPreview(file, mirrorRef.current);
    if (found === undefined) return false;
    const live = current.current;
    if (!found || !alive.current || !sameKioskSession(s, live) || phaseOf(live) !== "shoot" || peeked.current.has(found.key)) return true;
    const saved = new Set(live.captureOrder || []);
    if (shotsOf(live).length + arrivalsRef.current.filter((a) => !saved.has(a.id)).length >= quotaOf(live)) return true;
    peeked.current.add(found.key);
    trackArrivals((list) => addQuick(list, { token: s.accessToken, key: found.key, quick: found.image }));
    setFlash((n) => n + 1);
    await painted();
    return true;
  }
  // Không còn tệp nào đang về: bỏ ảnh hiện tạm mà tệp của nó không bao giờ về đủ.
  useEffect(() => {
    if (!arrivals.length || reading || detecting) return;
    const timer = setTimeout(() => trackArrivals((list) =>
      settleArrivals(list, new Set(current.current?.captureOrder || []), false)), 3000);
    return () => clearTimeout(timer);
  }, [arrivals, reading, detecting]);
  // Nhận một ảnh: kiểm tra trùng trước khi đọc tệp (đọc lại thư mục không đọc lại ảnh đã nhận).
  // early: tệp vừa có dấu kết thúc JPEG, phần mềm máy ảnh có thể còn đổi giờ tệp — đọc hỏng thì im lặng, máy tự
  // nhận lại theo cách thường (watch-camera-folder.js).
  async function importCameraPhoto(file, path, { early = false } = {}) {
    const s = current.current;
    if (!s || phaseOf(s) !== "shoot") return true;
    const ids = await cameraPhotoIds(file, path), [id] = ids;
    if (ids.some((known) => localShots.current.has(known) || (s.captureOrder || []).includes(known) ||
      s.booking.photos.some((p) => p.clientKey === known))) return true;
    if (shotsOf(s).length + readingRef.current >= quotaOf(s)) return true;
    trackReading(1);
    let onScreen = false;
    try {
      // Ảnh xem nhanh lên màn trước, rồi mới tới việc nặng (đọc 15 MB, giải mã 26 MP) — chạy cùng lúc thì ảnh gốc giành
      // CPU và khách lại phải chờ nó.
      if (peekJobs.current.has(path)) {
        await Promise.race([peekJobs.current.get(path), new Promise((resolve) => setTimeout(resolve, 250))]);
        peekJobs.current.delete(path);
      }
      // Hiện ảnh nét; chỉ tính là đã chụp sau khi lưu xong vào máy (bên dưới).
      let shotKey = id;
      const show = (photo) => {
        if (!alive.current || !sameKioskSession(s, current.current)) return;
        onScreen = true;
        trackArrivals((list) => addSharp(list, { token: s.accessToken, key: shotKey, id, ...photo }));
        if (!peeked.current.has(shotKey)) setFlash((n) => n + 1);
        peeked.current.add(shotKey);
      };
      const { image, preview, mirrored } = await prepareCameraPhoto(file, () => mirrorRef.current, ({ key, ...photo }) => {
        shotKey = key || id;
        // Ảnh xem nhanh đã ở trên màn: khỏi giải mã ảnh 26 MP hai lần, đợi bản 1600 px. Chưa có gì: hiện thẳng ảnh gốc.
        if (!arrivalsRef.current.some((a) => a.key === shotKey)) show(photo);
      });
      if (!onScreen) show({ image: preview, mirrored: false });
      const row = { id, token: s.accessToken, image, preview, mirrored };
      await savePending(row);
      if (alive.current && sameKioskSession(s, current.current)) {
        localShots.current.set(id, { image, preview, mirrored });
        const live = current.current;
        if (!live.captureOrder?.includes(id))
          update({ ...live, captureOrder: [...(live.captureOrder || []), id] });
        trackPending((list) => (list.some((p) => p.id === id) ? list : [...list, row]));
        trackArrivals((list) => settleArrivals(list, new Set(current.current?.captureOrder || [])));
        recorder.current.cut();
        sync();
      }
      return true;
    } catch (e) {
      if (onScreen) trackArrivals((list) => dropArrival(list, id));
      if (!early && alive.current && sameKioskSession(s, current.current))
        notifyOnce("folder-photo", "error", `Không đọc được ảnh ${path} từ máy ảnh: ${e.message}`);
      return false;
    } finally {
      trackReading(-1);
    }
  }
  // Watch camera JPEGs for both Fujifilm and Canon rooms. HDMI is preview only.
  useEffect(() => {
    const s = session;
    if (webcamTest || done || phase !== "shoot" || !folder || folderAccess !== "granted" || !s?.booking.captureStartedAt)
      return;
    const stopWatching = watchCameraFolder({
      folder,
      accessHint: folderAccessHint(cameraSetup.folder),
      booking: s.booking,
      onPhoto: importCameraPhoto,
      onPeek: peekCameraPhoto,
      notifyOnce,
      onScanSuccess: () => delete shown.current.folder,
      onScan: (info, writing) => {
        setScanInfo((old) =>
          old && ["jpegs", "raws", "fresh", "imported", "newest", "error"].every((k) => old[k] === info[k])
            ? old
            : info,
        );
        scanRef.current = info;
        trackDetecting(writing);
      },
    });
    return () => {
      stopWatching();
      trackDetecting(0);
      setScanInfo(null);
      scanRef.current = null;
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps -- theo dõi thư mục ảnh theo lượt chụp; importCameraPhoto / notifyOnce tạo mới mỗi lần vẽ
  }, [webcamTest, done, phase, folder, folderAccess, cameraSetup.folder, session?.accessToken, session?.booking.captureStartedAt]);
  // Đủ số tấm của gói: sang chọn ảnh.
  useEffect(() => {
    if (phase !== "shoot" || !shotQuota || done || reading || detecting) return;
    if (taken >= shotQuota) endCapture();
  // eslint-disable-next-line react-hooks/exhaustive-deps -- đủ số tấm thì sang chọn ảnh; endCapture tạo mới mỗi lần vẽ
  }, [phase, taken, shotQuota, reading, detecting, done]);
  // ─── Màn hình ────────────────────────────────────────────────────────────
  if (done)
    return (
      <KioskDone
        done={{
          ...done,
          print,
          video: video?.token === done.token ? videoUrl : "",
          videoPending: video?.token === done.token && (video.pending || Boolean(video.blob && !videoUrl)),
        }}
        pending={pending.length}
        left={left}
        nextGuest={nextGuest}
      />
    );
  if (session && phase === 'frame-pick')
    return <KioskFrames frames={frames} needs={frames.map(needOf)} index={frameIndex} onPick={changeFrame}
      secondsLeft={selectLeft} busy={composing} onContinue={() => patch({ phase: 'select' })} />;
  if (session && choosing)
    return (
      <KioskSelect
        shots={shots}
        bitmaps={bitmaps}
        retryPreviews={retryPreviews}
        count={need}
        selected={selected}
        onPick={pickShot}
        onRemove={removePick}
        onClear={clearPicks}
        secondsLeft={selectLeft}
        frames={frames}
        index={frameIndex}
        onBack={() => patch({ phase: 'frame-pick' })}
        onConfirm={confirmFrame}
        busy={composing}
        prints={Number(session.booking.prints) || 0}
        qrUrl={`${window.location.origin}/album/${session.accessToken}`}
        filters={filters}
        decor={session.decor || NO_DECOR}
        onDecor={changeDecor}
        shopStickers={shopStickers}
      />
    );
  if (session)
    return (
      <>
        <KioskShoot
          showLive={showLive}
          selfbooth={selfbooth}
          videoRef={video$}
          zoom={zoom}
          ready={ready}
          phase={phase}
          waitingStart={waitingStart}
          onBegin={beginShooting}
          preCount={preCount}
          showCountdown={!manualCapture}
          sessionLeft={session.booking.captureEndsAt ? remaining : (Number(session.booking.captureDuration) || 0) * 60}
          taken={taken}
          quota={shotQuota}
          shots={shots}
          arrivals={arrivals.filter((a) => a.token === session.accessToken)}
          flash={flash}
          receiving={reading + detecting > 0}
          ending={ending}
          onEnd={() => endCapture(false)}
          onReopenCamera={() => openCamera()}
          cameraIssue={cameraIssue}
          cameraOpening={cameraOpening}
          webcam={{ on: webcamTest, label: liveLabel, count: snapCount, onSnap: snapWebcam, onToggle: setWebcamTest }}
          canvasPreview={lowPower}
          mirror={mirror}
          rotation={manualCapture ? liveRotation : 0}
          minShots={shotQuota ? Math.min(selectCount, shotQuota) : selectCount}
          shutterTimer={canUseTimer ? {
            seconds: shutterDelay,
            automatic: automaticShutter,
            shot: timedShot,
            disabled: !session.booking.captureStartedAt || !session.booking.captureEndsAt || remaining <= shutterDelay,
            onShoot: takeTimedShot,
            onCancel: () => shutterJob.current?.abort(),
          } : null}
        />
        {error && !(error === CAMERA_ERROR && !ready) && (
          <div className="shoot-error">
            <ErrorBox error={error} />
          </div>
        )}
      </>
    );
  const goTo = (next) => {
    setError("");
    transition(() => setStep(next), "fade");
  };
  // Nhập mã (khách đã chuyển khoản ở quầy) → vào chụp luôn.
  if (step === "code")
    return (
      <KioskCode
        code={code}
        setCode={setCode}
        onSubmit={claim}
        onBack={() => (selfbooth ? backToStart() : goTo("method"))}
        selfbooth={selfbooth}
        busy={busy}
        error={error}
        device={device}
        cameraReady={cameraReady}
      />
    );
  // Phòng photobooth: Chạm để bắt đầu → chọn cách thanh toán (Nhập mã / Tiền mặt).
  if (step === "method")
    return (
      <KioskPayChoice
        onCode={() => {
          setCode("");
          goTo("code");
        }}
        onCash={() => goTo("package")}
        onBack={backToStart}
      />
    );
  // Tiền mặt: loại tờ → số lượng → màn đọc tiền → đủ tiền là vào chụp.
  if (step === "package")
    return (
      <KioskPackages
        packages={boothPackages}
        onPick={(pack) => {
          if (!checkFolder()) return;
          setSale({ pack, prints: minSheets(pack), extraPrintPrice: extraPriceFor(pack, settings), stage: "print", requestKey: crypto.randomUUID(), bills: [] });
          goTo("print");
        }}
        onBack={() => goTo("method")}
      />
    );
  if (step === "print" && sale?.pack)
    return (
      <KioskPrintCount
        pack={sale.pack}
        sheets={saleSheets}
        extraPrintPrice={sale.extraPrintPrice}
        onChange={(prints) => setSale({ ...sale, prints })}
        onNext={() => {
          setSale({ ...sale, stage: "pay" });
          goTo("pay");
        }}
        onBack={() => goTo("package")}
      />
    );
  if (step === "pay" && sale?.pack)
    return (
      <KioskPayment
        pack={sale.pack}
        total={saleTotal(sale.pack, saleSheets, sale.extraPrintPrice)}
        sheets={saleSheets}
        bills={sale.bills}
        testMode={Boolean(roomInfo?.paymentTest)}
        busy={busy}
        error={error}
        cameraReady={cameraReady}
        cashReady={cashReady}
        onBill={(amount) => {
          const latest = readSale() || sale;
          setSale({ ...latest, bills: [...latest.bills, { amount, at: new Date().toISOString() }] });
        }}
        onPaid={() => buy(false)}
        onSkip={() => buy(true)}
        onBack={() => {
          setSale({ ...sale, stage: "print" });
          goTo("print");
        }}
        onIdle={backToStart}
      />
    );
  return (
    <KioskEntry
      onTap={() => {
        // Tải lại trong cùng tab: tiếp tục lượt dở nếu có. Tab mới vào bước đầu theo loại phòng.
        if (selfbooth && !sale?.bills?.length) setCode("");
        goTo(sale?.bills?.length ? "pay"
          : selfbooth ? "code"
          : sale?.pack ? (sale.stage === "pay" ? "pay" : "print") : "method");
      }}
      roomId={roomId}
    >
      <KioskSettings
        folder={folder}
        folderAccess={folderAccess}
        pickFolder={pickFolder}
        grantFolder={grantFolder}
        cameras={cameras}
        cameraId={cameraId}
        setCameraId={setCameraId}
        setCameras={setCameras}
        mirror={mirror}
        setMirror={setMirror}
        mirrorLocked={remoteFlip !== "device"}
        rotation={selfbooth ? liveRotation : 0}
        setRotation={setRotation}
        zoom={zoom}
        setZoom={setZoom}
        roomInfo={roomInfo}
        toast={toast}
        webcamTest={webcamTest}
        setWebcamTest={setWebcamTest}
        lowPower={lowPower}
        setLowPower={setLowPower}
        shutterTimer={shutterRoom ? {
          mode: shutterMode,
          onChange: (mode) => {
            localStorage.setItem(SHUTTER_DELAY_KEY, String(mode));
            setShutterMode(mode);
          },
        } : null}
      />
    </KioskEntry>
  );
}
