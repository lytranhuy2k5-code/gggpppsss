# Web giám sát hành trình GPS

Trang web theo dõi xe (ESP32 + GPS NEO-M8L + 4G A7680C) trực tiếp từ Firebase Realtime Database:
vị trí trên bản đồ, hành trình và phát lại, cảnh báo va chạm / lắc mạnh, đổi chu kỳ gửi từ xa.
Toàn bộ là file tĩnh (HTML, CSS, JavaScript) nên chạy được trên GitHub Pages, không cần server.

## Đưa lên GitHub Pages

1. Đưa các file `index.html`, `style.css`, `app.js`, `config.js` và `.nojekyll` vào thư mục gốc của repo
   (hoặc vào thư mục `docs/` nếu repo đã có nội dung khác).
2. Vào repo → **Settings** → **Pages** → mục **Build and deployment**, chọn Source: **Deploy from a branch**,
   chọn nhánh `main` và thư mục `/ (root)` (hoặc `/docs`) → **Save**.
3. Đợi 1–2 phút, trang web có địa chỉ `https://<tên-tài-khoản>.github.io/<tên-repo>/`.

## Cấu hình (`config.js`)

- `source`: giữ `'firebase'`. GitHub Pages không chạy được `server.py` nên chế độ `'local'` không dùng được.
- `firebaseUrl`, `firebaseRoot`: database mà ESP32 đang gửi dữ liệu lên.
- `vietmapKey`: để trống thì web dùng bản đồ OpenStreetMap. Muốn dùng VietMap thì dán Tilemap key vào,
  rồi trong trang quản lý key của VietMap giới hạn tên miền được phép là `<tên-tài-khoản>.github.io`,
  vì ai mở trang cũng xem được key.

## Firebase

Firebase Console → Realtime Database → **Rules**: cho phép đọc nhánh `tracker` và chỉ cho ghi phần cài đặt
(tên thiết bị, chu kỳ gửi). Mọi dữ liệu khác chỉ ESP32 ghi được bằng Database secret.

```json
{
  "rules": {
    ".read": false,
    ".write": false,
    "tracker": {
      ".read": true,
      "devices": {
        "$id": {
          "config": {
            ".write": true,
            ".validate": "newData.hasChildren(['interval'])",
            "interval": { ".validate": "newData.isNumber() && newData.val() >= 1 && newData.val() <= 3600" },
            "name": { ".validate": "newData.isString() && newData.val().length <= 40" },
            "$other": { ".validate": false }
          }
        }
      }
    }
  }
}
```

Nếu project bật **bắt buộc App Check** cho Realtime Database thì web bị từ chối ("Missing appcheck token"):
vào App Check → APIs → Realtime Database → **Unenforce**.

Lưu ý:
- Trang công khai: ai có link cũng xem được vị trí xe và đổi được chu kỳ gửi trong tab Cài đặt.
- Không bao giờ đưa Database secret vào web.
