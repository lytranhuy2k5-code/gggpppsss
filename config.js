/* =============================================================
 *  CẤU HÌNH WEB – sửa ở đây
 * ============================================================= */
window.TRACKER_CONFIG = {
  // Nguồn dữ liệu:
  //   'firebase' : đọc từ Firebase Realtime Database (ESP32 để USE_FIREBASE = true)
  //   'local'    : đọc từ server.py chạy trên máy tính (ESP32 để USE_FIREBASE = false)
  source: 'firebase',

  firebaseUrl: 'https://radar-doan1-default-rtdb.firebaseio.com',
  firebaseRoot: 'tracker',   // phải giống FIREBASE_ROOT trong code ESP32

  tripGapMin: 10,            // mất dữ liệu quá 10 phút thì tách thành hành trình mới

  // Bản đồ VietMap: đăng ký miễn phí tại https://maps.vietmap.vn/console-v2/register,
  // tạo "Tilemap key" rồi dán vào giữa 2 dấu nháy. Để trống '' thì web dùng bản đồ OpenStreetMap.
  vietmapKey: '8851deb3c41206a49084cd878f4b43fc5f95afec3b0b5842',
};
