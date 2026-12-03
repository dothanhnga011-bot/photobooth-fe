// Mạch Arduino Pro Micro đếm xung máy nhận tiền giấy (ICT A7 / V7 ở chế độ PULSE).
// Pro Micro (ATmega32U4; Nano / Uno / ESP32 cũng được) cắm USB vào máy tính của máy chụp.
// Trang máy chụp đọc và gửi lệnh qua cổng COM.
// Pro Micro: chân ngắt dùng được 0, 1, 2, 3, 7 — dùng chân 2 như dưới.
//
// ── Máy nhận tiền (kiểm tra lại sơ đồ chân trong tài liệu model đã mua) ──
//   Máy nhận tiền 12V DC (nguồn ≥ 2A, xem tem máy: có bản 24V / AC) lấy nguồn riêng;
//   GND của nguồn 12V nối chung GND Arduino. KHÔNG nối 12V vào Arduino.
//   Chân PULSE (xung ra, cực thu hở) → chân D2 Arduino (dùng điện trở kéo lên nội).
//   Chân INHIBIT (cấm nhận tiền)    → chân D4 Arduino (qua transistor / opto nếu máy cần 12V).
// Trên máy nhận tiền: DIP switch chọn chế độ Pulse (không dùng RS232 / MDB), mỗi xung =
// PULSE_VALUE đồng (vd. 10.000 đ: tờ 10k = 1 xung, 20k = 2 xung, 50k = 5 xung). Máy phải có
// firmware tiền Việt (polymer).
//
// Nạp chương trình: Arduino IDE → Tools → Board: "Arduino Leonardo" (Pro Micro 5V / 16 MHz;
// Nano / Uno chọn đúng tên board) → Port: cổng của mạch → Upload. Đổi PULSE_VALUE nếu DIP switch máy
// ICT đặt mỗi xung khác 10.000 đ.
//
// Lệnh (mỗi lệnh một dòng):
//   máy chụp → mạch: ENABLE / DISABLE (mở / khóa nhận tiền), PING (kiểm tra mạch còn chạy).
//   mạch → máy chụp: "READY pulse=<PULSE_VALUE>" khi khởi động và mỗi lần máy chụp mở cổng,
//                    "PONG pulse=<PULSE_VALUE>" trả lời PING, "BILL <số tiền>" khi nhận xong một tờ.
//                    Trang Máy nhận tiền dùng READY / PONG để nhận diện mạch và đọc giá trị mỗi xung.

const byte PULSE_PIN = 2;
const byte INHIBIT_PIN = 4;
const long PULSE_VALUE = 10000;       // số tiền mỗi xung (đồng)
const unsigned long BILL_GAP_MS = 400; // không có xung mới quá khoảng này = xong một tờ
const bool INHIBIT_ACTIVE_HIGH = true; // mức điện để CẤM nhận tiền (xem tài liệu máy)

volatile unsigned int pulses = 0;
volatile unsigned long lastPulse = 0;
String line;
bool hostOpen = false; // máy chụp đang mở cổng (DTR) — Pro Micro không tự khởi động lại khi mở cổng

void announce(const char* word) {
  Serial.print(word);
  Serial.print(" pulse=");
  Serial.println(PULSE_VALUE);
}

void onPulse() {
  unsigned long now = millis();
  // Bỏ nhiễu dội tiếp điểm (xung thật dài ~50 ms, cách nhau ~50–100 ms).
  if (now - lastPulse > 20) {
    pulses++;
    lastPulse = now;
  }
}

void setInhibit(bool inhibit) {
  digitalWrite(INHIBIT_PIN, inhibit == INHIBIT_ACTIVE_HIGH ? HIGH : LOW);
}

void setup() {
  Serial.begin(9600);
  pinMode(PULSE_PIN, INPUT_PULLUP);
  pinMode(INHIBIT_PIN, OUTPUT);
  setInhibit(true); // mặc định không nhận tiền cho tới khi máy chụp gửi ENABLE
  attachInterrupt(digitalPinToInterrupt(PULSE_PIN), onPulse, FALLING);
  announce("READY");
  hostOpen = (bool)Serial; // Uno / Nano: luôn true — không báo READY lần hai ở vòng lặp đầu
}

void loop() {
  // Máy chụp vừa mở cổng: báo READY để nó biết mạch đang chạy (Uno / Nano đã báo lúc khởi động lại).
  bool hostNow = (bool)Serial;
  if (hostNow && !hostOpen) announce("READY");
  hostOpen = hostNow;
  noInterrupts();
  unsigned int count = pulses;
  unsigned long last = lastPulse;
  interrupts();
  if (count > 0 && millis() - last > BILL_GAP_MS) {
    noInterrupts();
    pulses = 0;
    interrupts();
    Serial.print("BILL ");
    Serial.println((long)count * PULSE_VALUE);
  }
  while (Serial.available()) {
    char c = Serial.read();
    if (c == '\n' || c == '\r') {
      line.trim();
      if (line == "ENABLE") setInhibit(false);
      else if (line == "DISABLE") setInhibit(true);
      else if (line == "PING") announce("PONG");
      line = "";
    } else if (line.length() < 32) {
      line += c;
    }
  }
}
