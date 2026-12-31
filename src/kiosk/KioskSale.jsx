import { useEffect, useRef, useState } from "react";
import {
  PiArrowLeftBold,
  PiArrowRightBold,
  PiBackspaceBold,
  PiMoneyWavyDuotone,
  PiMinusBold,
  PiPlusBold,
  PiTicketBold,
  PiTicketDuotone,
  PiWarningCircleBold,
} from "react-icons/pi";
import { money } from "../api";
import { Brand, Button, ErrorBox } from "../studio";
import { billAcceptor } from "./bill-acceptor.js";
import { useKioskText } from "./use-kiosk-text.js";
import {
  extraSheets,
  includedSheets,
  isStrip,
  MIN_PIECES,
  minSheets,
  pieceUnit,
  piecesLabel,
  piecesPerSheet,
  printSizeOf,
  saleTotal,
} from "./print-count.js";

const IDLE_SECONDS = 120;
// Khách đút dư tiền: máy nhận tiền không trả tiền thừa. Màn trả tiền dừng lại chừng này giây (hoặc tới khi
// khách bấm) để khách đọc lời nhắc ra quầy nhận tiền thừa, rồi mới mở lượt chụp. Giờ chụp chưa bắt đầu.
const CHANGE_NOTICE_SECONDS = 10;
const SIM_BILLS = [10000, 20000, 50000, 100000];
const FOLDER_NOTE = "Máy chụp chưa đọc được thư mục ảnh của máy ảnh — nhờ nhân viên mở “Cài đặt máy chụp” để chọn / cho phép thư mục.";

// Phòng photobooth: Chạm để bắt đầu → chọn cách thanh toán. Nhập mã: khách đã chuyển khoản ở quầy,
// nhập mã rồi vào chụp luôn. Tiền mặt: chọn loại tờ → số lượng → đút tiền → vào chụp.
export function KioskPayChoice({ onCode, onCash, onBack }) {
  const t = useKioskText();
  return (
    <section className="kiosk-flow method-screen">
      <header className="flow-head">
        <Brand />
        <h1>{t("method.title")}</h1>
        <p>{t("method.subtitle")}</p>
      </header>
      <div className="kiosk-method-grid" role="group" aria-label={t("method.title")}>
        <button type="button" className="kiosk-method is-code" onClick={onCode}>
          <PiTicketDuotone aria-hidden="true" />
          <strong>{t("method.code")}</strong>
          <small>{t("method.codeHint")}</small>
        </button>
        <button type="button" className="kiosk-method is-cash" onClick={onCash}>
          <PiMoneyWavyDuotone aria-hidden="true" />
          <strong>{t("method.cash")}</strong>
          <small>{t("method.cashHint")}</small>
        </button>
      </div>
      <footer className="flow-foot">
        <Button className="outline" onClick={onBack}>
          <PiArrowLeftBold aria-hidden="true" /> Quay lại
        </Button>
      </footer>
    </section>
  );
}

// Mã chụp nhân viên tạo ở quầy sau khi khách chuyển khoản: mã đã gồm gói, khổ ảnh và số bản in.
// selfbooth: phòng Selfbooth (như web Selfbooth) — mã đã gồm layout và thời gian chụp, chữ riêng của phòng.
export function KioskCode({ code, setCode, onSubmit, onBack, busy, error, device, cameraReady, selfbooth = false }) {
  const t = useKioskText();
  // Gõ đủ 6 số rồi khách bấm "Bắt đầu chụp" mới vào chụp (13/11 chủ tiệm bỏ tự vào chụp khi đủ số):
  // khách kịp nhìn lại mã. Mã sai thì máy xoá để nhập lại.
  return (
    <section className={`kiosk-flow code-screen${selfbooth ? " is-selfbooth" : ""}`}>
      <header className="flow-head">
        <Brand />
        <h1>{t(selfbooth ? "selfbooth.codeTitle" : "code.title")}</h1>
        <p>{t(selfbooth ? "selfbooth.codeSubtitle" : "code.subtitle")}</p>
      </header>
      <ErrorBox error={error} />
      {!device && (
        <p className="soft-note">Máy chụp chưa được gán phòng. Mở liên kết Cài máy chụp trong Quản trị → Quản lý máy.</p>
      )}
      {!cameraReady && <p className="soft-note">{FOLDER_NOTE}</p>}
      <form className="payment-voucher code-card" onSubmit={onSubmit}>
        {/* Khách thấy còn thiếu mấy số (ô nhập chỉ hiện các số đã gõ) và biết khi nào bấm Bắt đầu chụp được. Cùng
            hàng với nhãn để không đẩy nút Bắt đầu chụp khỏi màn thấp (1366 × 768, 1024 × 600). */}
        <div className="code-label-row">
          <label htmlFor="kiosk-code">Mã chụp</label>
          <span className={`code-progress${code.length === 6 ? " is-ready" : ""}`} aria-live="polite">
            {code.length === 0 ? "Mã gồm 6 số" : code.length < 6 ? `Còn ${6 - code.length} số` : "Đủ 6 số ✓"}
          </span>
        </div>
        <input id="kiosk-code" type="text" inputMode="numeric" pattern="[0-9]{6}" maxLength={6}
          autoComplete="one-time-code" placeholder="••••••" value={code}
          onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))} />
        <div className="voucher-keypad" aria-label="Bàn phím nhập mã">
          {["1", "2", "3", "4", "5", "6", "7", "8", "9", "clear", "0", "back"].map((key) =>
            <button type="button" key={key} aria-label={key === "clear" ? "Xóa hết mã" : key === "back" ? "Xóa một số" : key}
              onClick={() => setCode((value) => key === "clear" ? "" : key === "back" ? value.slice(0, -1) : (value + key).slice(0, 6))}>
              {key === "clear" ? "Xóa" : key === "back" ? <PiBackspaceBold /> : key}
            </button>
          )}
        </div>
        {/* Quay lại nhỏ, nằm cùng hàng ngay cạnh nút Xác nhận mã (trước đây ở cuối màn, tách riêng).
            Button không có type mặc định: trong form phải ghi type="button" kẻo bấm Quay lại lại gửi mã. */}
        <div className="code-actions">
          <Button type="button" className="outline code-back" disabled={busy} onClick={onBack}>
            <PiArrowLeftBold aria-hidden="true" /> Quay lại
          </Button>
          <Button type="submit" className="code-submit" disabled={busy || !device || !cameraReady || code.length !== 6}>
            {busy ? "Đang kiểm tra…" : t("code.submit")} <PiArrowRightBold aria-hidden="true" />
          </Button>
        </div>
      </form>
    </section>
  );
}

// Chọn khổ ảnh từ những gói thật trong Bảng giá, giữ đúng giá đã cấu hình. Khách đã chuyển khoản
// ở quầy vẫn nhập được mã (nút phụ), ví dụ khi máy đọc tiền đang hỏng.
export function KioskPackages({ packages, onPick, onCode, onBack }) {
  const t = useKioskText();
  const [selectedId, setSelectedId] = useState("");
  const selected = packages.find((pack) => pack._id === selectedId);
  return (
    <section className="kiosk-flow package-screen size-screen">
      <header className="flow-head">
        <Brand />
        <h1>{t("package.title")}</h1>
        <p>{t("package.subtitle")}</p>
      </header>
      <div className="kiosk-size-grid" role="group" aria-label="Chọn khổ ảnh và gói chụp">
        {packages.map((pack) => (
          <button
            type="button"
            key={pack._id}
            className={`kiosk-size ${printSizeOf(pack)} ${selectedId === pack._id ? "active" : ""}`}
            aria-pressed={selectedId === pack._id}
            onClick={() => setSelectedId(pack._id)}
          >
            <span className="kiosk-size-art" aria-hidden="true"><i /><i /></span>
            <strong>{pack.name}</strong>
            <small>{pack.shots} lần chụp · kèm {piecesLabel(pack, includedSheets(pack))}</small>
            <b>{money(pack.price)}</b>
            {pack.description && <small>{pack.description}</small>}
          </button>
        ))}
        {!packages.length && <p className="soft-note">Chưa có gói chụp cho máy này. Nhờ nhân viên kiểm tra mục Khổ ảnh & bảng giá.</p>}
      </div>
      <footer className="flow-foot kiosk-step-nav">
        <Button className="outline" onClick={onBack}>
          <PiArrowLeftBold aria-hidden="true" /> Quay lại
        </Button>
        {onCode && (
          <Button className="outline" onClick={onCode}>
            <PiTicketBold aria-hidden="true" /> Đã có mã chụp
          </Button>
        )}
        <Button disabled={!selected} onClick={() => onPick(selected)}>
          Tiếp tục <PiArrowRightBold aria-hidden="true" />
        </Button>
      </footer>
    </section>
  );
}

// Khách đếm theo tờ cầm trên tay (khổ nhỏ: 1 tờ 10 × 15 cắt đôi = 2 tờ nhỏ; khổ to: mỗi tờ là một
// tờ), tối thiểu 2. Giá gói đã gồm số tờ của gói; chỉ tờ in thêm mới cộng vào tổng tiền.
// Khổ nhỏ không ghi ở dòng dưới tiêu đề: dòng dưới số lượng đã nói rõ tờ 10 × 15 cắt đôi (trước đây nói hai lần).
const PRINT_NOTES = {
  strip: "",
  full: "ảnh lớn 10 × 15 cm nguyên tờ",
};
export function KioskPrintCount({ pack, sheets, extraPrintPrice, onChange, onNext, onBack }) {
  const t = useKioskText();
  const strip = isStrip(pack);
  const perSheet = piecesPerSheet(pack);
  const least = minSheets(pack);
  const extra = extraSheets(pack, sheets);
  const canAdd = Number.isFinite(extraPrintPrice) && extraPrintPrice >= 0;
  const unit = pieceUnit(pack);
  const word = "tờ";
  return (
    <section className="kiosk-flow print-screen">
      <header className="flow-head">
        <Brand />
        <h1>{t("print.title")}</h1>
        <p>
          {pack.name}{PRINT_NOTES[printSizeOf(pack)] && ` · ${PRINT_NOTES[printSizeOf(pack)]}`}
        </p>
      </header>
      <div className="print-choice">
        <div className="kiosk-counter" role="group" aria-label="Số bản in">
          <button type="button" aria-label="Giảm số bản in" disabled={sheets <= least} onClick={() => onChange(sheets - 1)}><PiMinusBold /></button>
          <output aria-live="polite">{sheets * perSheet}</output>
          <button type="button" aria-label="Tăng số bản in" disabled={!canAdd || extra >= 20} onClick={() => onChange(sheets + 1)}><PiPlusBold /></button>
        </div>
        <p className="print-unit">
          {unit}
          <small>Gợi ý: mỗi người một {word} — đi mấy người thì chọn bấy nhiêu {word}.</small>
          {strip && <small>In {sheets} tờ 10 × 15 cm, cắt đôi thành {sheets * perSheet} tờ nhỏ · mỗi lần bấm + thêm 2 tờ nhỏ</small>}
        </p>
        <div className="kiosk-price">
          <span>Tổng tiền</span>
          <strong>{money(saleTotal(pack, sheets, extraPrintPrice))}</strong>
          <small>
            {extra
              ? `${money(pack.price)} tiền gói + ${extra * perSheet} ${unit} in thêm (${money(extra * (Number(extraPrintPrice) || 0))})`
              : `Đã gồm ${piecesLabel(pack, sheets)} trong gói`}
          </small>
          {includedSheets(pack) < least && <small>In tối thiểu {MIN_PIECES} {word} — gói này kèm {piecesLabel(pack, includedSheets(pack))}.</small>}
          {!canAdd && <small>Nhân viên cần đặt “Giá in thêm” trong quản trị để khách chọn thêm bản in.</small>}
        </div>
      </div>
      <footer className="flow-foot kiosk-step-nav">
        <Button className="outline" onClick={onBack}><PiArrowLeftBold aria-hidden="true" /> Quay lại</Button>
        <Button onClick={onNext}>{t("print.next")} <PiArrowRightBold aria-hidden="true" /></Button>
      </footer>
    </section>
  );
}

// Màn đọc tiền: máy nhận tiền chỉ nhận tờ tiền ở màn này, mỗi tờ được cộng ngay trên màn hình.
// Đủ tiền thì tự mở lượt chụp. Chế độ thử (chưa lắp máy nhận tiền) có nút bỏ qua và các nút giả
// lập đút tiền — lượt thử không tính tiền.
export function KioskPayment({ pack, total, sheets, bills, onBill, onPaid, onSkip, onBack, onIdle, testMode, busy, error, cameraReady, cashReady }) {
  const t = useKioskText();
  const [status, setStatus] = useState(billAcceptor.status);
  const [acceptingCash, setAcceptingCash] = useState(false);
  const [idle, setIdle] = useState(IDLE_SECONDS);
  const [simulated, setSimulated] = useState(0);
  const received = bills.reduce((sum, bill) => sum + bill.amount, 0) + simulated;
  const remaining = Math.max(0, total - received);
  const change = Math.max(0, received - total);
  const awaitingBill = Boolean(billAcceptor.pendingEscrow);
  const canCollect = cashReady && cameraReady && remaining > 0 && !busy && !testMode;
  const acceptorReady = canCollect && !awaitingBill && acceptingCash && billAcceptor.ready && billAcceptor.enabled;
  const cashUnavailable = remaining > 0 && (awaitingBill || (!acceptorReady && !testMode));
  const paidOnce = useRef(false);
  // Tờ tiền về bất cứ lúc nào: luôn gọi onBill mới nhất mà không phải kết nối lại máy nhận tiền mỗi lần vẽ.
  const latestOnBill = useRef(onBill);
  useEffect(() => { latestOnBill.current = onBill; });
  // Giây còn lại của lời nhắc tiền thừa (0: không hiện). Mở lượt chụp đúng một lần, dù khách bấm hay hết giờ.
  const [changeNotice, setChangeNotice] = useState(0);
  const opened = useRef(false);
  const openSession = () => {
    if (opened.current) return;
    opened.current = true;
    setChangeNotice(0);
    onPaid();
  };
  useEffect(() => billAcceptor.onStatus(setStatus), []);
  useEffect(() => {
    return billAcceptor.onBill((amount) => {
      setIdle(IDLE_SECONDS);
      latestOnBill.current(amount);
    });
  }, []);
  // An open COM port only confirms the USB adapter. Start taking cash after a reply from the reader.
  useEffect(() => {
    setAcceptingCash(false);
    if (!canCollect || paidOnce.current) return;
    billAcceptor.accepting = () => billAcceptor.enabled && billAcceptor.ready && !paidOnce.current;
    const stop = billAcceptor.watchAcceptance(setAcceptingCash);
    return () => {
      stop();
      billAcceptor.accepting = () => billAcceptor.enabled;
    };
  }, [canCollect]);
  useEffect(() => {
    if (!cameraReady || !total || received < total || paidOnce.current) return;
    paidOnce.current = true;
    billAcceptor.setEnabled(false).catch(() => {});
    if (simulated) onSkip();
    else if (received > total) setChangeNotice(CHANGE_NOTICE_SECONDS);
    else openSession();
  // eslint-disable-next-line react-hooks/exhaustive-deps -- chỉ xét khi số tiền đã nhận / máy ảnh đổi; paidOnce chặn mở lượt chụp hai lần
  }, [received, cameraReady]);
  useEffect(() => {
    if (!changeNotice) return;
    const timer = setTimeout(() => (changeNotice <= 1 ? openSession() : setChangeNotice(changeNotice - 1)), 1000);
    return () => clearTimeout(timer);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- đếm ngược thông báo tiền thừa, mỗi giây một lần
  }, [changeNotice]);
  // Không ai thao tác: chưa đút tiền thì về màn chờ; đã đút tiền thì giữ lại (gọi nhân viên).
  useEffect(() => {
    const timer = setInterval(() => setIdle((n) => Math.max(0, n - 1)), 1000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    if (!idle && !bills.length && !awaitingBill && !busy) onIdle();
  // eslint-disable-next-line react-hooks/exhaustive-deps -- chỉ khi hết giờ chờ hoặc có kết quả tờ tiền đang xử lý
  }, [idle, awaitingBill]);
  return (
    <section className="kiosk-flow pay-screen">
      <header className="flow-head">
        <h1>{testMode ? "Thử thanh toán" : acceptorReady ? t("pay.title") : "Thanh toán tiền mặt"}</h1>
        <p>{pack.name} · {piecesLabel(pack, sheets)}{acceptorReady && " · đưa tờ tiền thẳng, không gấp"}</p>
      </header>
      <ErrorBox error={error} />
      {!cameraReady && <p className="soft-note">{FOLDER_NOTE} Máy nhận tiền đang khóa.</p>}
      <div className="pay-board">
        <div>
          <span>Tổng tiền</span>
          <strong>{money(total)}</strong>
        </div>
        <div>
          <span>Đã nhận{bills.length ? ` · ${bills.length} tờ tiền` : ""}</span>
          <strong className="pay-received">{money(received)}</strong>
        </div>
        <div className={remaining ? "pay-due" : "pay-done"}>
          <span>{remaining ? "Còn thiếu" : "Đã đủ tiền"}</span>
          <strong>{remaining ? money(remaining) : "✓"}</strong>
        </div>
      </div>
      <div className={`pay-machine${change ? " is-change" : acceptorReady ? " is-accepting" : cashUnavailable ? " is-unavailable" : ""}`}>
        <PiMoneyWavyDuotone aria-hidden="true" />
        <p role={change || cashUnavailable ? "alert" : undefined}>
          {change
            ? <>Bạn đã đút dư <strong>{money(change)}</strong> — máy không trả tiền thừa. Chụp xong, mời bạn ra quầy để nhân viên thối lại {money(change)} nhé.</>
            : awaitingBill
              ? "Đang chờ máy xác nhận tờ tiền. Vui lòng đợi và báo nhân viên nếu tiền đã vào hộp."
              : busy || remaining === 0
                ? "Đã đủ tiền — đang mở lượt chụp…"
                : acceptorReady
                  ? "Máy nhận tiền ở phía dưới màn hình. Máy nhận các tờ 10.000 – 500.000 đ."
                  : testMode
                    ? "Dùng nút giả lập bên dưới để thử thanh toán."
                    : <><strong>Không đút tiền lúc này.</strong> Máy nhận tiền chưa sẵn sàng. Vui lòng báo nhân viên hoặc dùng mã chụp từ quầy.</>}
        </p>
        {/* Khách không hiểu "Chưa kết nối" / lỗi cổng: chưa nối được máy nhận tiền thì nhờ nhân viên. */}
        <small className={acceptorReady ? "" : "is-warn"} title={status}>
          {busy ? "Đang mở lượt chụp…"
            : acceptorReady || awaitingBill ? status : null}
        </small>
      </div>
      {changeNotice > 0 && !busy && (
        <Button className="kiosk-next" onClick={openSession}>
          Đã hiểu — vào chụp ({changeNotice}s) <PiArrowRightBold aria-hidden="true" />
        </Button>
      )}
      {received >= total && error && !busy && (
        <Button className="kiosk-next" onClick={simulated ? onSkip : onPaid}>
          Thử mở lượt chụp lại <PiArrowRightBold aria-hidden="true" />
        </Button>
      )}
      {testMode && (
        <div className="pay-test" aria-label="Chế độ thử">
          <span>
            <PiWarningCircleBold aria-hidden="true" /> Chế độ thử — chưa lắp máy nhận tiền. Lượt thử không tính doanh thu.
          </span>
          <div>
            {SIM_BILLS.map((amount) => (
              <Button key={amount} className="outline small" disabled={busy || awaitingBill || bills.length > 0}
                onClick={() => setSimulated((n) => n + amount)}>
                + {money(amount)}
              </Button>
            ))}
          </div>
        </div>
      )}
      <footer className="flow-foot">
        <Button className="outline" disabled={busy || awaitingBill || bills.length > 0} onClick={onBack}>
          <PiArrowLeftBold aria-hidden="true" /> {bills.length ? `Đã nhận tiền (${idle}s)` : `Quay lại (${idle}s)`}
        </Button>
        {testMode && (
          <Button className="kiosk-next" disabled={busy || awaitingBill || bills.length > 0} onClick={onSkip}>
            Tiếp — bỏ qua đút tiền (thử) <PiArrowRightBold aria-hidden="true" />
          </Button>
        )}
      </footer>
    </section>
  );
}
