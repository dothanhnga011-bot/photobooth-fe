import { useEffect, useRef } from "react";
import { useParams } from "react-router-dom";
import "./projector.css";
import { startDisplay } from "./display-engine.js";

const fullscreenElement = () => document.fullscreenElement || document.webkitFullscreenElement;
function toggleFullscreen() {
  const root = document.documentElement;
  if (fullscreenElement()) (document.exitFullscreen || document.webkitExitFullscreen)?.call(document);
  else (root.requestFullscreen || root.webkitRequestFullscreen)?.call(root)?.catch?.(() => {});
}

// Màn hình chiếu (mở trên màn hình phụ / TV): CHỈ có ảnh. Không chữ, nút, logo, khung; con trỏ chuột tự ẩn khi để yên.
// Bấm đúp hoặc nhấn F để bật / tắt toàn màn hình.
export function ProjectorDisplay() {
  const { key } = useParams();
  const root = useRef(null);

  useEffect(() => {
    document.title = "Màn hình chiếu";
    document.documentElement.classList.add("projector-live");
    const stop = startDisplay(root.current, key);
    const onKey = (event) => {
      if ((event.key === "f" || event.key === "F") && !event.ctrlKey && !event.metaKey && !event.altKey) toggleFullscreen();
    };
    window.addEventListener("keydown", onKey);
    const screen = root.current;
    let idle = null;
    const onMove = () => {
      screen.classList.add("pj-pointer");
      clearTimeout(idle);
      idle = setTimeout(() => screen.classList.remove("pj-pointer"), 3000);
    };
    window.addEventListener("mousemove", onMove);
    // Giữ màn hình không tự tắt (Safari 16.4+, Chrome); xin lại khi quay về tab.
    let lock = null;
    const keepAwake = async () => {
      try { lock = await navigator.wakeLock?.request("screen"); } catch { /* không hỗ trợ / bị từ chối */ }
    };
    const onVisible = () => { if (!document.hidden) keepAwake(); };
    keepAwake();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      stop();
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mousemove", onMove);
      clearTimeout(idle);
      document.removeEventListener("visibilitychange", onVisible);
      lock?.release?.().catch(() => {});
      document.documentElement.classList.remove("projector-live");
    };
  }, [key]);

  return <div ref={root} className="pj-root" onDoubleClick={toggleFullscreen} />;
}
