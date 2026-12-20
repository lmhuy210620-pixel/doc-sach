# Đọc Sách — app đọc PDF cho điện thoại (PWA)

- Thêm sách PDF từ máy, sách được lưu ngay trong app (IndexedDB của trình duyệt).
- Tự nhớ trang đang đọc cho từng cuốn, thoát app mở lại vẫn đúng trang.
- Nhấn giữ lên chữ để chọn câu → **Bôi vàng** hoặc **Ghi chú**. Chạm vào đoạn đã bôi để sửa/xoá.
- Nút ☰ xem lại mọi đoạn bôi vàng và ghi chú, chạm để nhảy tới trang đó.
- Vuốt ngang hoặc chạm mép trái/phải để lật trang; chạm số trang để nhảy trang.

Chạy thử trên máy tính: `python3 -m http.server 8000` trong thư mục này rồi mở http://localhost:8000.
Trên iPhone cần host qua HTTPS (vd. GitHub Pages), mở bằng Safari → Chia sẻ → Thêm vào MH chính.

Dùng pdf.js (Apache-2.0) trong thư mục `vendor/`.
