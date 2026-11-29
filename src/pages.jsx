import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { useParams } from "react-router-dom";
import {
  PiArrowsClockwiseBold as RefreshCw,
  PiClockBold,
  PiTicketBold,
} from "react-icons/pi";
import { QRCodeSVG } from "qrcode.react";
import { Button, ErrorBox, useStudio, useToast } from "./studio";
import { labels, formatDate, formatDateTime } from "./api";
import { useLiveData } from "./use-live-data";
import { isConnectivityError } from "./network.js";
import { AlbumViewer } from "./album/AlbumViewer.jsx";
import { isSelfboothSize } from "./print-sizes.js";

const SelfboothAlbum = lazy(() =>
  import("./album/selfbooth/SelfboothAlbum.jsx").then((m) => ({
    default: m.SelfboothAlbum,
  })),
);

// Album coi là đã đủ khi đứng yên 3 phút (không thêm / bớt ảnh, video, ảnh ghép, không đổi trạng thái).
const ALBUM_SETTLE_MS = 3 * 60000;
const FIRST_MEDIA_WAIT_MS = 30000;
const FIRST_MEDIA_POLL_MS = 1000;
const usesSelfboothAlbum = (b) => isSelfboothSize(b.printSize) && Number(b.prints) > 0;
const hasAlbumPhoto = (b) =>
  b.photos?.some((p) => p.kind === "original") || Boolean(b.composite && !usesSelfboothAlbum(b));
const albumSignature = (b) => [
  b.status,
  (b.photos || []).map((p) => p.id || p._id).join(","),
  // Ảnh gốc độ nét cao còn đang tới (album hiện ảnh xem trước): còn làm mới nhanh tới khi đủ.
  (b.photos || []).filter((p) => p.originalPending).length,
  b.video?.size || 0,
  b.composite ? 1 : 0,
  b.mediaDeleted ? 1 : 0,
].join("|");

// Khách mở album bằng mã QR trên máy chụp. Album Selfbooth có thêm luồng ghép ảnh và gửi in.
export function AlbumPage() {
  const { token } = useParams();
  return <AlbumSession key={token} token={token} />;
}

// Album không mở được (mã sai, đã hết hạn lưu): chỉ khách cách liên hệ tiệm thay vì chỉ báo lỗi.
function StudioContact() {
  const { settings = {} } = useStudio();
  const phone = String(settings.phone || "").trim();
  const address = String(settings.address || "").trim();
  return (
    <p className="soft-note album-contact">
      Nếu bạn vừa chụp xong, hãy quét lại mã QR trên màn hình máy chụp.
      {(phone || address) && (
        <>
          {" "}Cần hỗ trợ, liên hệ {settings.name || "tiệm"}
          {phone && <>: <a href={`tel:${phone.replace(/[^\d+]/g, "")}`}>{phone}</a></>}
          {address && <> · {address}</>}
        </>
      )}
    </p>
  );
}

function AlbumSession({ token }) {
  const toast = useToast();
  const [booking, setBooking] = useState(null);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  // A slow first reply does not prove the server is sleeping. Keep retrying without inventing an ETA.
  const [slow, setSlow] = useState(false);
  const loaded = Boolean(booking);
  useEffect(() => {
    if (loaded) return;
    const timer = setTimeout(() => setSlow(true), 6000);
    return () => clearTimeout(timer);
  }, [loaded]);
  const delivery = useRef({ status: "", since: 0, available: false });
  const lastError = useRef("");
  // Ảnh / video còn đang lên album (máy chụp gửi tiếp sau khi khách bấm Chụp xong, video ghép xong
  // sau đó): album đứng yên ALBUM_SETTLE_MS mới coi là đã đủ.
  const lastChange = useRef({ signature: "", at: 0 });
  const [pollInterval, setPollInterval] = useState(5000);
  const reload = useLiveData(
    `/albums/${token}`,
    (b) => {
      const now = Date.now();
      const signature = albumSignature(b);
      if (signature !== lastChange.current.signature)
        lastChange.current = { signature, at: now };
      const completed = b.status === "completed";
      const available = completed && !b.mediaDeleted && hasAlbumPhoto(b);
      const unchangedFor = now - lastChange.current.at;
      const pendingOriginals = b.photos?.some((p) => p.originalPending);
      const previous = delivery.current;
      const since = previous.status === b.status ? previous.since : now;
      const waitingForFirstMedia = !b.mediaDeleted && !available &&
        (b.status === "checked_in" || completed) && now - since < FIRST_MEDIA_WAIT_MS;
      if (waitingForFirstMedia) setPollInterval(FIRST_MEDIA_POLL_MS);
      else if (pendingOriginals) setPollInterval(2000);
      else if (completed && unchangedFor >= ALBUM_SETTLE_MS) setPollInterval(60000);
      else setPollInterval(5000);
      if (previous.status && !previous.available && available)
        toast.success("Album của bạn đã sẵn sàng!");
      delivery.current = { status: b.status, since, available };
      lastError.current = "";
      setBooking(b);
      setError("");
    },
    (e) => {
      if (!booking && isConnectivityError(e)) {
        setSlow(true);
        return;
      }
      setError(e.message);
      // Before the album shows, the error box is the page itself; a toast would repeat it.
      if (booking && lastError.current !== e.message) toast.error(e.message);
      lastError.current = e.message;
    },
    pollInterval,
    (b) => b.status === "cancelled" || b.mediaDeleted,
  );
  const ready = booking?.status === "completed" && !booking.mediaDeleted;
  // Phòng Selfbooth (tờ 20 × 30 máy DS820, có tờ in): khách chọn ảnh, làm đẹp, ghép khung và gửi in ngay trên điện thoại.
  const studio = ready && usesSelfboothAlbum(booking);
  const expires = formatDateTime(booking?.mediaExpiresAt);
  async function refreshAlbum() {
    setRefreshing(true);
    try { await reload(); }
    finally { setRefreshing(false); }
  }
  return (
    <section className={`page ${ready ? "studio-page" : "narrow"}`}>
      <ErrorBox error={error} />
      {!booking && error && (
        <>
          <StudioContact />
          <Button className="outline" disabled={refreshing} aria-busy={refreshing} onClick={refreshAlbum}>
            <RefreshCw aria-hidden="true" /> {refreshing ? "Đang mở lại…" : "Thử mở lại album"}
          </Button>
        </>
      )}
      {!booking && !error && (
        <div className="center" role="status">
          <p>Đang mở album…</p>
          {slow && (
            <p className="soft-note">
              Kết nối đang chậm. Album sẽ tự cập nhật khi có ảnh, bạn không cần tải lại.
            </p>
          )}
        </div>
      )}
      {ready && studio && (
        // Phòng Selfbooth: album như web Selfbooth (đầu trang "Ảnh của bạn", 4 bước Ảnh → Chủ đề → Ghép ảnh → Kết quả).
        <Suspense
          fallback={
            <div className="center page-loading" role="status">
              <span className="spinner" aria-hidden="true" /> Đang mở album…
            </div>
          }
        >
          <SelfboothAlbum token={token} booking={booking} setBooking={setBooking} reload={reload} />
        </Suspense>
      )}
      {ready && !studio && (
        <>
          <AlbumViewer token={token} booking={booking} showWaiting={pollInterval === FIRST_MEDIA_POLL_MS} />
          <div className="studio-meta">
            <div className="studio-meta-heading">
              <span className="studio-album-ticket">
                <PiTicketBold aria-hidden="true" /> Vé
                <strong>#{booking.code}</strong>
              </span>
              <span className="studio-album-retention">
                <PiClockBold aria-hidden="true" /> Lưu miễn phí 3 ngày
              </span>
              <Button
                className="outline small studio-album-refresh"
                disabled={refreshing}
                aria-busy={refreshing}
                onClick={refreshAlbum}
              >
                <RefreshCw aria-hidden="true" />{" "}
                {refreshing ? "Đang làm mới…" : "Làm mới ảnh"}
              </Button>
            </div>
            <p>Mỗi ảnh lưu 3 ngày kể từ lúc chụp, sau đó tự xoá. Tải về máy để giữ lâu hơn.</p>
            {expires && (
              <small>
                Ảnh sắp xóa gần nhất: <strong>{expires}</strong>
              </small>
            )}
          </div>
        </>
      )}
      {booking && !ready && (
        <div className="ticket-card">
          <div className="ticket-top">
            <span className={`badge ${booking.status}`}>
              {labels[booking.status]}
            </span>
            <p className="eyebrow">MÃ VÉ CỦA BẠN</p>
            <div className="ticket-code" aria-label={`Mã vé ${booking.code}`}>
              {booking.code}
            </div>
            <dl className="ticket-meta">
              <div>
                <dt>Gói chụp</dt>
                <dd>{booking.packageName}</dd>
              </div>
              <div>
                <dt>Phòng</dt>
                <dd>{booking.roomName || "Phòng trống bất kỳ"}</dd>
              </div>
              <div>
                <dt>Ngày</dt>
                <dd>{formatDate(booking.date)}</dd>
              </div>
            </dl>
          </div>
          <div className="ticket-tear" aria-hidden="true" />
          <div className="ticket-bottom">
            <QRCodeSVG value={window.location.href} size={116} />
            <div>
              <p>
                {booking.mediaDeleted
                  ? "Ảnh đã hết hạn lưu trữ (mỗi ảnh lưu 3 ngày kể từ lúc chụp)."
                  : booking.status === "cancelled"
                    ? "Vé đã được hủy. Vui lòng liên hệ lễ tân nếu cần hỗ trợ."
                    : booking.status === "checked_in"
                      ? "Ảnh sẽ tự xuất hiện tại đây khi bạn chụp xong."
                      : "Nhập mã vé trên màn hình trong phòng chụp để bắt đầu."}
              </p>
              {!booking.mediaDeleted && !["completed", "cancelled"].includes(booking.status) && (
                <p>Vé gồm {booking.prints ?? 1} tờ in {isSelfboothSize(booking.printSize) ? "20 × 30" : "10 × 15"} cm.</p>
              )}
              {!["completed", "cancelled"].includes(booking.status) && (
                <Button
                  className="outline small"
                  onClick={async () => {
                    if (await reload())
                      toast.info("Đã cập nhật trạng thái vé.");
                  }}
                >
                  <RefreshCw size={14} /> Cập nhật
                </Button>
              )}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
