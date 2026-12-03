# Deti Bridge — All-in-One Browser Session Extension

**Deti Bridge** là extension trình duyệt dùng chung cho toàn bộ các plugin trong hệ sinh thái **Deti Plugins MCP** (hỗ trợ **Muse AI**, **Google Flow**, và mọi plugin Deti mới sau này).

Thay vì mở một cửa sổ Chromium tách biệt để đăng nhập lại từ đầu (dễ nhập sai tài khoản hoặc mất công vượt 2FA lại), bạn chỉ cần dùng chính Chrome / Edge / Brave đang đăng nhập sẵn tài khoản thật rồi bấm **Deti Bridge** để chuyển cookie phiên trực tiếp qua `127.0.0.1`.

---

## Cài đặt vào trình duyệt (1 lần)

1. Mở `chrome://extensions` (Google Chrome), `edge://extensions` (Microsoft Edge) hoặc `brave://extensions` (Brave).
2. Bật **Developer mode** (Chế độ dành cho nhà phát triển).
3. Bấm **Load unpacked** (Tải tiện ích đã giải nén) và chọn thư mục:
   `h:\Deti-Ecosystem\deti-plugins-mcp\deti-bridge-extension`
4. Ghim (Pin) biểu tượng **Deti Bridge** lên thanh công cụ để dùng nhanh.

---

## Cách dùng

1. Mở tab trình duyệt đang đăng nhập sẵn dịch vụ tương ứng (ví dụ `https://muse.ai` cho **Muse AI**, hoặc `https://labs.google` cho **Google Flow**).
2. Khi Deti hoặc plugin yêu cầu kết nối tài khoản (hoặc bất cứ lúc nào MCP plugin đang chạy), bấm vào biểu tượng **Deti Bridge** trên thanh công cụ.
3. Chọn đúng plugin trong danh sách (extension tự quét cổng `127.0.0.1:37421–37440` và tự ưu tiên plugin đang hiển thị `Waiting`).
4. (Tuỳ chọn) Nhập nhãn tài khoản (ví dụ `Personal`, `Work`) và bấm **Connect `<Plugin>`**.
5. Cookie phiên của đúng tên miền dịch vụ được chuyển cục bộ về `127.0.0.1` — **không bao giờ đọc mật khẩu hay mã 2FA**.

---

## Máy khác: «Sao chép phiên»

Khi Deti chạy ở máy khác (trang quản trị qua VPS / tunnel), trình duyệt này không đẩy được phiên qua `127.0.0.1`. Thay vào đó:

1. Trên trang quản trị của Deti: **Ảnh & Video → Kết nối → Dán phiên**, bấm **Chép khoá Deti**.
2. Trong Deti Bridge, mục **Máy khác**: dán khoá Deti rồi **Lưu** (mỗi trình duyệt một lần). Kiểm dấu vân tay khớp với trang quản trị.
3. Bấm **Sao chép phiên** ở dòng Google Flow hoặc Muse AI, rồi dán vào ô của trang quản trị.

Đoạn sao chép được khoá cho đúng Deti đó (X25519 + HKDF-SHA256 + AES-256-GCM, khoá tạm mỗi lần), ghi tên trang, hết hạn sau 10 phút và chỉ dùng được một lần. Nó không bao giờ hiện trên màn hình hay ghi log; Deti mở ra, chuyển cookie cho plugin rồi bỏ đi, không lưu lại. Cần Chrome / Edge / Brave bản 133 trở lên (WebCrypto X25519).

Kiểm tra: `npm run build` (kiểm manifest, locale, cú pháp và chạy test của `session-seal.js`).

---

## Giao thức Discovery cho Plugin Deti mới

Mọi plugin MCP hỗ trợ Deti Bridge chỉ cần mở HTTP bridge trên `127.0.0.1` trong dải cổng `37421..37440` với:

- `GET /status` → trả JSON:
  ```json
  {
    "running": true,
    "port": 37421,
    "pluginId": "muse-ai",
    "pluginTitle": "Muse AI",
    "server": "deti/muse-ai-mcp",
    "version": "0.1.0",
    "domains": ["muse.ai", "meta.ai", "meta.com", "facebook.com"],
    "waitingForBrowser": true,
    "queuedSession": false,
    "connectionRequestedAt": "2026-12-03T01:45:00.000Z"
  }
  ```
- `POST /session` → nhận `{ pluginId, cookies, browser, profile }`, kiểm tra `Origin` chỉ cho phép `chrome-extension://...` hoặc `extension://...` (hoặc `undefined` cho extension host permission), lọc đúng domain của plugin, và nạp cookie vào profile headless.
