# Deti Bridge — đăng nhập Deti bằng phiên của trình duyệt

**Deti Bridge** là extension trình duyệt để Deti đăng nhập các nguồn ảnh / video (**Google Flow**, **Muse AI** …) bằng chính phiên đang đăng nhập trong Chrome / Edge / Brave của bạn — không mở cửa sổ đăng nhập riêng, không nhập lại mật khẩu hay 2FA.

Phiên luôn được **khoá cho đúng Deti** (X25519 + HKDF-SHA256 + AES-256-GCM, khoá tạm mỗi lần), ghi tên trang, hết hạn sau 10 phút và chỉ dùng được một lần. Deti mở ra, trao cookie cho bộ chạy của nguồn rồi bỏ đi, không lưu lại. Không bao giờ đọc mật khẩu hay mã 2FA. Cần Chrome / Edge / Brave bản 133 trở lên (WebCrypto X25519).

---

## Cài đặt vào trình duyệt (1 lần)

1. Mở `chrome://extensions` (Google Chrome), `edge://extensions` (Microsoft Edge) hoặc `brave://extensions` (Brave).
2. Bật **Developer mode** (Chế độ dành cho nhà phát triển).
3. Bấm **Load unpacked** (Tải tiện ích đã giải nén) và chọn thư mục của extension này.
4. Ghim (Pin) biểu tượng **Deti Bridge** lên thanh công cụ để dùng nhanh.

---

## Máy này: «Kết nối»

Deti chạy trên cùng máy với trình duyệt:

1. Đăng nhập trang của nguồn trong một tab (ví dụ `https://labs.google` cho **Google Flow**, `https://meta.ai` cho **Muse AI**).
2. Bấm biểu tượng **Deti Bridge**, rồi **Kết nối** ở dòng của nguồn đó. Xong.

Không cần ghép khoá: extension tự tìm Deti ở `http://127.0.0.1:7979` (hoặc địa chỉ bạn nhập nếu Deti dùng cổng khác), đọc khoá công khai của Deti, khoá phiên cho khoá đó và gửi thẳng cho Deti. Khoá được nhớ từ lần đầu; nếu Deti ở cổng đó đổi khoá (ví dụ cài lại Deti), extension báo và chỉ dùng khoá mới khi bạn bấm **Dùng khoá này**.

Tài khoản được đăng nhập: tài khoản mà trang quản trị đang chờ (nếu bạn vừa bấm «Kết nối» ở đó), nếu không thì tài khoản mặc định của nguồn, nếu chưa có thì một tài khoản mới.

---

## Máy khác: «Sao chép phiên»

Khi Deti chạy ở máy khác (trang quản trị qua VPS / tunnel):

1. Trên trang quản trị của Deti: **Ảnh & Video → Kết nối → Dán phiên**, bấm **Chép khoá Deti**.
2. Trong Deti Bridge, mục **Máy khác**: dán khoá Deti rồi **Lưu** (mỗi trình duyệt một lần). Kiểm dấu vân tay khớp với trang quản trị.
3. Bấm **Sao chép phiên** ở dòng Google Flow hoặc Muse AI, rồi dán vào ô của trang quản trị.

Đoạn sao chép không bao giờ hiện trên màn hình hay ghi log.

---

## Giao thức với Deti

Extension chỉ nói chuyện với trang quản trị của Deti trên `127.0.0.1` (không bao giờ với bộ chạy của nguồn — bộ chạy chỉ nhận phiên từ chính Deti, kèm mã bí mật Deti cấp mỗi lần khởi động):

- `GET /api/bridge/session-key` → `{ key: "deti-key.v1.…", fingerprint, ttlMs }`: khoá công khai của Deti.
- `POST /api/bridge/session` với `{ session: "deti-session.v1.<trang>.…" }` → `{ ok: true }` hoặc `{ ok: false, error, reason }`.

Cả hai chỉ trả lời yêu cầu từ chính máy này (không qua proxy / tunnel), từ extension hoặc chương trình cục bộ (không bao giờ từ một trang web), và giới hạn số lần mỗi phút.

Kiểm tra: `npm run build` (kiểm manifest, locale, cú pháp và chạy test của `session-seal.js`, `local-deti.js`).
