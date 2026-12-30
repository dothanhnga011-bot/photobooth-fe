# Lưu ảnh 24 giờ, giữ sổ doanh thu

- Backend: `MEDIA_TTL_HOURS=24` (mặc định trong mã, `render.yaml` và `.env.example`). Giá trị thật là biến môi trường
  của dịch vụ Render: sửa ở Render → Environment rồi triển khai lại backend. Biến này quyết định cả hạn ảnh,
  hạn file in, khoảng thời gian lịch sử đơn trong trang quản trị và lúc xoá tên / số điện thoại khách.
- Mỗi ảnh và mọi bản sao của ảnh (gốc, preview, thumbnail, nguồn in, bản tải về) hết hạn sau 24 giờ
  kể từ lúc chụp. Video/ảnh ghép xoá theo ảnh cuối của album; file in hết hạn 24 giờ sau khi gửi.
- Backend chạy dọn lúc khởi động và mỗi 15 phút. File hết hạn bị chặn truy cập ngay; thời điểm xoá vật lý
  có thể trễ đến lượt dọn kế tiếp khi máy chủ đang chạy. Nếu kho ảnh lỗi, giữ tham chiếu để thử xoá lại.
- Khi vé hoàn tất hoặc đã huỷ quá hạn, hết ảnh/video/ảnh ghép/lệnh in: dọn tên, số điện thoại,
  link album và dữ liệu phiên chụp. Không xoá vé đang chụp hoặc vé hẹn tương lai.
- Giữ số tiền, ngày thu, phương thức thanh toán, chi nhánh, gói, số tờ, tiền bán thêm và mã đối soát
  để xem lại doanh thu và thu tiền theo ca. Các khoá chống ghi nhận tiền hai lần vẫn được giữ.
- Không thay đổi chất lượng ảnh trong thời gian được lưu. Đổi `MEDIA_TTL_HOURS` áp dụng cho cả ảnh cũ còn tồn tại;
  ảnh đã bị xoá theo hạn cũ không được khôi phục.

Triển khai backend trước rồi frontend. Tải lại trang không cập nhật được cấu hình backend.
Trong R2, rule xoá `media/` chỉ là dự phòng khi backend ngủ: đặt dài hơn hạn lưu (với 24 giờ thì ít nhất 2 ngày).
Rule 4 ngày của cấu hình 72 giờ cũ vẫn dùng được, chỉ dọn muộn hơn. Khoá R2 hiện có không cho đọc cấu hình lifecycle
(HTTP 403), nên cần kiểm tra rule này trong Cloudflare Dashboard.
