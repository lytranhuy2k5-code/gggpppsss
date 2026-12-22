/* =============================================================
 *  WEB GIÁM SÁT HÀNH TRÌNH GPS – phần xử lý giao diện
 *  HTML/CSS/JS thuần + Leaflet (bản đồ), không cần build.
 *
 *  Nguồn dữ liệu (chọn trong config.js):
 *    firebase : đọc thẳng Firebase Realtime Database (REST + streaming)
 *    local    : đọc từ server.py (/api/... và realtime /api/stream)
 * ============================================================= */
'use strict';

const CFG = Object.assign(
  { source: 'local', firebaseUrl: '', firebaseRoot: 'tracker', tripGapMin: 10 },
  window.TRACKER_CONFIG || {},
);

/* ============================ Tiện ích ============================ */
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => Array.from(el.querySelectorAll(s));
const enc = encodeURIComponent;
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const numOrNull = (v) => (isNum(v) ? v : null);
const fmt = (v, d = 1) => (isNum(v) ? v.toFixed(d) : '--');

const fHMS = new Intl.DateTimeFormat('vi-VN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
const fHM = new Intl.DateTimeFormat('vi-VN', { hour: '2-digit', minute: '2-digit', hour12: false });
const fDMY = new Intl.DateTimeFormat('vi-VN', { day: '2-digit', month: '2-digit', year: 'numeric' });
const fDayLong = new Intl.DateTimeFormat('vi-VN', { weekday: 'long', day: 'numeric', month: 'numeric', year: 'numeric' });

let serverOffset = 0; // giờ server - giờ trình duyệt (ms), chỉ dùng với server.py
const now = () => Date.now() + serverOffset;

function ago(ts) {
  const s = Math.max(0, Math.round((now() - ts) / 1000));
  if (s < 5) return 'vừa xong';
  if (s < 60) return `${s} giây trước`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} phút trước`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} giờ trước`;
  return `${Math.floor(h / 24)} ngày trước`;
}
function fmtDur(ms) {
  const m = Math.round(ms / 60000);
  if (m < 1) return '< 1 phút';
  if (m < 60) return `${m} phút`;
  return `${Math.floor(m / 60)} giờ ${String(m % 60).padStart(2, '0')} phút`;
}
function fmtKm(m) {
  if (!isNum(m)) return '--';
  return m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(m < 10000 ? 2 : 1)} km`;
}
const compass = (deg) => ['Bắc', 'Đông Bắc', 'Đông', 'Đông Nam', 'Nam', 'Tây Nam', 'Tây', 'Tây Bắc'][Math.round(deg / 45) % 8];
function hdopLabel(h) {
  if (!isNum(h) || h >= 50) return '';
  return h <= 1 ? 'Rất tốt' : h <= 2 ? 'Tốt' : h <= 5 ? 'Trung bình' : 'Kém';
}
// Sóng 4G (dBm đổi từ AT+CSQ) và sóng WiFi có ngưỡng đánh giá khác nhau
function rssiLabel(r, net) {
  if (!isNum(r)) return '';
  const t = net === '4g' ? [-70, -85, -100] : [-60, -70, -80];
  return r >= t[0] ? 'Mạnh' : r >= t[1] ? 'Khá' : r >= t[2] ? 'Yếu' : 'Rất yếu';
}
// "4G Viettel" / "WiFi"; thiết bị đời cũ không gửi "net" thì coi là WiFi
function netText(dev) {
  if (dev.net === '4g') return dev.op ? `4G ${dev.op}` : '4G';
  return dev.net === 'wifi' || isNum(dev.rssi) ? 'WiFi' : '';
}
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function startOfDay(ts) { const d = new Date(ts); d.setHours(0, 0, 0, 0); return d.getTime(); }
function addDays(ts, n) { const d = new Date(ts); d.setDate(d.getDate() + n); return d.getTime(); }
function dateValue(ts) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
const store = {
  get(k, def) { try { const v = localStorage.getItem('gps.' + k); return v === null ? def : JSON.parse(v); } catch { return def; } },
  set(k, v) { try { localStorage.setItem('gps.' + k, JSON.stringify(v)); } catch { /* trình duyệt chặn lưu trữ */ } },
};
async function api(path, opts) {
  const r = await fetch(path, opts);
  let body = null;
  try { body = await r.json(); } catch { /* không phải JSON */ }
  if (!r.ok) throw new Error((body && body.error) || `Lỗi ${r.status}`);
  return body;
}

/* Loại cảnh báo: mã số ESP32 gửi (hoặc tên từ server.py) -> tên dùng trong web */
const EV_KIND = new Map([[1, 'impact'], [2, 'shake'], [3, 'light'], ['impact', 'impact'], ['shake', 'shake'], ['light', 'light']]);
const EV_NAME = { impact: 'Va chạm mạnh', light: 'Va chạm nhẹ', shake: 'Lắc mạnh' };
const evName = (ev) => EV_NAME[ev] || 'Cảnh báo';

/** Chuẩn hoá 1 mẫu (từ Firebase hoặc server.py) về cùng một dạng. */
function normPoint(p) {
  if (!p || typeof p !== 'object') return null;
  const ts = isNum(p.ts) ? p.ts : isNum(p.t) ? p.t : null;
  if (ts === null) return null;
  const fix = !!p.fix && isNum(p.lat) && isNum(p.lng);
  const out = {
    ts, fix,
    lat: fix ? p.lat : null,
    lng: fix ? p.lng : null,
    alt: fix ? numOrNull(p.alt) : null,
    spd: fix ? numOrNull(p.spd) : null,
    crs: fix ? numOrNull(p.crs) : null,
    fq: fix ? numOrNull(p.fq) : null,      // chất lượng fix: 1 GNSS, 2 SBAS, 6 dead reckoning
    sat: numOrNull(p.sat),
    hdop: numOrNull(p.hdop),
    tobj: numOrNull(p.tobj),
    tamb: numOrNull(p.tamb),
    tchip: numOrNull(p.tchip),
    roll: numOrNull(p.roll),
    pitch: numOrNull(p.pitch),
  };
  const ev = EV_KIND.get(p.ev);
  if (ev) { out.ev = ev; out.evg = numOrNull(p.evg); }
  return out;
}
const toPoints = (list) => list.map(normPoint).filter(Boolean).sort((a, b) => a.ts - b.ts);

/* ---- Tính quãng đường ---- */
function haversine(a, b) {
  const R = 6371000, rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}
function segDist(a, b) {
  const d = haversine(a, b), dt = (b.ts - a.ts) / 1000;
  if (dt > 0 && d / dt > 70) return 0;          // > 250 km/h: điểm nhiễu
  if (d < 5 && (b.spd || 0) < 3) return 0;      // đứng yên: GPS trôi vài mét
  return d;
}
function bearing(a, b) {
  const rad = Math.PI / 180;
  const y = Math.sin((b.lng - a.lng) * rad) * Math.cos(b.lat * rad);
  const x = Math.cos(a.lat * rad) * Math.sin(b.lat * rad) -
    Math.sin(a.lat * rad) * Math.cos(b.lat * rad) * Math.cos((b.lng - a.lng) * rad);
  return (Math.atan2(y, x) / rad + 360) % 360;
}
/** Tách các điểm có fix thành nhiều đoạn khi mất dữ liệu lâu hơn `gap` ms. */
function splitByGap(points, gap) {
  const segs = [];
  let cur = null, prev = null;
  for (const p of points) {
    if (!p.fix) continue;
    if (!cur || p.ts - prev.ts > gap) { cur = []; segs.push(cur); }
    cur.push(p);
    prev = p;
  }
  return segs;
}
function pathStats(points, gap) {
  let dist = 0, moving = 0, max = 0;
  for (const seg of splitByGap(points, gap)) {
    for (let i = 1; i < seg.length; i++) {
      const d = segDist(seg[i - 1], seg[i]);
      dist += d;
      if (d > 0) moving += seg[i].ts - seg[i - 1].ts;
    }
    for (const p of seg) if (isNum(p.spd) && p.spd > max) max = p.spd;
  }
  return { dist, moving, max };
}
/** Chia điểm trong ngày thành các hành trình (mất dữ liệu > gap ms => hành trình mới). */
function buildTrips(points, gap) {
  const trips = [];
  let cur = null, prev = null;
  for (const p of points) {
    if (!p.fix) continue;
    if (!cur || p.ts - prev.ts > gap) {
      cur = { start: p.ts, end: p.ts, points: 0, distance: 0, moving: 0, maxSpeed: 0 };
      trips.push(cur);
      prev = null;
    }
    if (prev) {
      const d = segDist(prev, p);
      cur.distance += d;
      if (d > 0) cur.moving += p.ts - prev.ts;
    }
    cur.points++;
    cur.end = p.ts;
    if (isNum(p.spd) && p.spd > cur.maxSpeed) cur.maxSpeed = p.spd;
    prev = p;
  }
  for (const t of trips) {
    t.duration = t.end - t.start;
    t.avgSpeed = t.moving > 0 ? (t.distance / (t.moving / 1000)) * 3.6 : 0;
    t.events = points.filter((p) => p.ev && p.ts >= t.start && p.ts <= t.end).length;
  }
  return trips.filter((t) => t.points >= 2);
}
function nearestIndex(arr, t, key = 't') {
  let lo = 0, hi = arr.length - 1;
  if (hi < 0) return -1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (arr[mid][key] < t) lo = mid + 1; else hi = mid;
  }
  if (lo > 0 && Math.abs(arr[lo - 1][key] - t) <= Math.abs(arr[lo][key] - t)) lo--;
  return lo;
}

/* ============================ NGUỒN DỮ LIỆU ============================ */

/**
 * Theo dõi 1 nhánh Firebase bằng REST streaming (EventSource).
 * Giữ bản sao dữ liệu của nhánh và báo lại khi có thay đổi.
 */
function fbWatch(streamUrl, h) {
  let es = null, data = null, closed = false, retry = 0;
  const split = (s) => String(s || '').split('/').filter(Boolean);
  const setAt = (parts, value) => {
    if (!parts.length) { data = value; return; }
    if (!data || typeof data !== 'object') data = {};
    let node = data;
    for (let i = 0; i < parts.length - 1; i++) {
      if (!node[parts[i]] || typeof node[parts[i]] !== 'object') node[parts[i]] = {};
      node = node[parts[i]];
    }
    const k = parts[parts.length - 1];
    if (value === null || value === undefined) delete node[k]; else node[k] = value;
  };
  const onMessage = (merge) => (e) => {
    let msg;
    try { msg = JSON.parse(e.data); } catch { return; }
    if (!msg || typeof msg.path !== 'string') return;
    const base = split(msg.path);
    if (!merge && !base.length) { data = msg.data; h.onReset(data); return; }
    const changed = [];
    if (merge) {
      for (const [k, v] of Object.entries(msg.data || {})) { const p = base.concat(split(k)); setAt(p, v); changed.push(p); }
    } else {
      setAt(base, msg.data);
      changed.push(base);
    }
    h.onChange(data, changed);
  };
  const open = () => {
    es = new EventSource(streamUrl);
    es.addEventListener('put', onMessage(false));
    es.addEventListener('patch', onMessage(true));
    es.addEventListener('cancel', () => { if (h.onDenied) h.onDenied('Permission denied'); });
    es.onopen = () => { retry = 0; if (h.onConn) h.onConn(true); };
    es.onerror = async () => {
      if (h.onConn) h.onConn(false);
      if (closed || es.readyState !== EventSource.CLOSED) return; // trình duyệt tự kết nối lại
      // Bị đóng hẳn – do Rules hoặc App Check. Hỏi lại để biết lý do, rồi thử lại sau.
      try {
        const r = await fetch(streamUrl);
        if ((r.status === 401 || r.status === 403) && h.onDenied) {
          const body = await r.json().catch(() => null);
          h.onDenied((body && body.error) || 'Permission denied');
        }
      } catch { /* mất mạng */ }
      if (!closed) setTimeout(open, Math.min(30000, 3000 * ++retry));
    };
  };
  open();
  return () => { closed = true; if (es) es.close(); };
}

/** Lỗi 401 của Firebase: "Missing appcheck token" (App Check) hoặc "Permission denied" (Rules). */
const isAppCheckError = (msg) => /app\s*check/i.test(String(msg || ''));
const denyText = (msg) => (isAppCheckError(msg)
  ? 'Firebase đang bắt buộc App Check – tắt bắt buộc App Check cho Realtime Database (xem README)'
  : 'Firebase từ chối truy cập – kiểm tra Rules');

/** Firebase Realtime Database (ESP32 gửi thẳng lên Firebase). */
function createFirebaseSource(cfg) {
  const base = `${String(cfg.firebaseUrl).replace(/\/+$/, '')}/${cfg.firebaseRoot}`;
  const url = (path, query) => `${base}${path ? `/${path}` : ''}.json${query ? `?${query}` : ''}`;
  const getJson = async (path, query) => {
    const r = await fetch(url(path, query));
    const body = await r.json().catch(() => null);
    if (r.status === 401) throw new Error(denyText(body && body.error));
    if (!r.ok) throw new Error((body && body.error) || `Lỗi ${r.status}`);
    return body;
  };
  const toDevice = (id, node) => {
    node = node || {};
    const st = node.status || {}, c = node.config || {};
    return {
      id,
      name: (typeof c.name === 'string' && c.name.trim()) || id,
      interval: isNum(c.interval) ? c.interval : isNum(st.interval) ? st.interval : 5,
      devInterval: isNum(st.interval) ? st.interval : null,
      lastSeen: isNum(st.lastSeen) ? st.lastSeen : 0,
      rssi: isNum(st.rssi) ? st.rssi : null,
      net: st.net === '4g' || st.net === 'wifi' ? st.net : null,
      op: typeof st.op === 'string' ? st.op.slice(0, 24) : null,
      fw: typeof st.fw === 'string' ? st.fw : null,
      gnss: st.gnss && typeof st.gnss === 'object' ? st.gnss : null,
      sms: node.sms && typeof node.sms === 'object' ? node.sms : null,   // { cfg, cmd, alert }, số đã che
      last: normPoint(node.last),
      lastFix: normPoint(node.lastFix),
    };
  };
  const listDevices = (data) => Object.entries(data && typeof data === 'object' ? data : {}).map(([id, n]) => toDevice(id, n));
  const dev = (id) => `devices/${enc(id)}`;
  /** Ghi vào nhánh riêng cho SMS. Mật khẩu nằm trong đường dẫn, Rules so với mật khẩu ESP32 đã ghi. */
  const writePrivate = async (id, pass, path, data, method) => {
    const r = await fetch(`${base}_private/${enc(id)}/in/${enc(pass)}/${path}.json?print=silent&x-http-method-override=${method}`, {
      method: 'POST', body: JSON.stringify(data),
    });
    if (r.status === 401) {
      const body = await r.json().catch(() => null);
      throw new Error(isAppCheckError(body && body.error) ? denyText(body.error)
        : 'sai mật khẩu thiết bị, hoặc Rules trên Firebase chưa cập nhật (xem README)');
    }
    if (!r.ok) throw new Error(`Lỗi ${r.status}`);
  };

  return {
    kind: 'firebase',
    path: base,
    start(h) {
      fbWatch(url('devices'), {
        onReset: (data) => h.onDevices(listDevices(data)),
        onChange: (data) => h.onDevices(listDevices(data)),
        onConn: h.onConn,
        onDenied: h.onDenied,
      });
    },
    watchToday(id, dayStart, cb) {
      return fbWatch(url(`points/${enc(id)}/${dateValue(dayStart)}`), {
        onReset: (data) => cb.onInit(toPoints(Object.values(data || {}))),
        onChange: (data, changed) => {
          const keys = new Set(changed.map((p) => p[0]).filter(Boolean));
          cb.onAdd(toPoints([...keys].map((k) => data && data[k])));
        },
        onDenied: (msg) => cb.onError(new Error(denyText(msg))),
      });
    },
    async loadDay(id, dayStart) {
      return toPoints(Object.values((await getJson(`points/${enc(id)}/${dateValue(dayStart)}`)) || {}));
    },
    async loadEvents(id, since) {
      const q = `orderBy=${enc('"$key"')}&startAt=${enc(`"${Math.floor(since)}"`)}&limitToLast=500`;
      return toPoints(Object.values((await getJson(`events/${enc(id)}`, q)) || {}));
    },
    async saveConfig(id, c) {
      // POST + x-http-method-override=PATCH: chỉ ghi các trường gửi lên, không cần preflight CORS
      const r = await fetch(url(`${dev(id)}/config`, 'print=silent&x-http-method-override=PATCH'), {
        method: 'POST', body: JSON.stringify(c),
      });
      if (r.status === 401) {
        const body = await r.json().catch(() => null);
        throw new Error(isAppCheckError(body && body.error) ? denyText(body.error) : 'Firebase không cho ghi cài đặt – kiểm tra Rules');
      }
      if (!r.ok) throw new Error(`Lỗi ${r.status}`);
      return null; // luồng realtime sẽ tự cập nhật thiết bị
    },
    /** Cài đặt SMS cảnh báo: { on, lv, to? } – không gửi `to` thì giữ số đang lưu. */
    saveSms: (id, pass, c) => writePrivate(id, pass, 'sms', c, 'PATCH'),
    /** Yêu cầu thiết bị nhắn link vị trí tới 1 số: { id, to, at }. */
    sendLocation: (id, pass, cmd) => writePrivate(id, pass, 'cmd', cmd, 'PUT'),
  };
}

/** server.py chạy trên máy tính (ESP32 gửi lên server.py trong mạng LAN). */
function createLocalSource() {
  const watchers = new Set();
  const toDevice = (d) => ({ ...d, last: normPoint(d.last), lastFix: normPoint(d.lastFix) });
  return {
    kind: 'local',
    info: null,
    async start(h) {
      try {
        this.info = await api('/api/info');
        if (isNum(this.info.serverTime)) serverOffset = this.info.serverTime - Date.now();
      } catch { /* server chưa chạy – EventSource sẽ tự thử lại */ }
      const es = new EventSource('/api/stream');
      es.addEventListener('hello', (e) => {
        const d = JSON.parse(e.data);
        serverOffset = d.serverTime - Date.now();
        h.onConn(true);
        h.onDevices(d.devices.map(toDevice));
      });
      es.addEventListener('update', (e) => {
        const d = JSON.parse(e.data);
        if (isNum(d.serverTime)) serverOffset = d.serverTime - Date.now();
        const device = toDevice(d.device), pts = toPoints(d.points || []);
        h.onDevice(device);
        for (const w of watchers) if (w.id === device.id) w.cb.onAdd(pts);
      });
      es.addEventListener('device', (e) => h.onDevice(toDevice(JSON.parse(e.data))));
      es.onerror = () => h.onConn(false);
    },
    watchToday(id, dayStart, cb) {
      const w = { id, cb };
      watchers.add(w);
      api(`/api/points?device=${enc(id)}&from=${dayStart}&to=${now() + 60000}`)
        .then((r) => { if (watchers.has(w)) cb.onInit(toPoints(r.points)); })
        .catch((e) => cb.onError(e));
      return () => watchers.delete(w);
    },
    async loadDay(id, dayStart) {
      const r = await api(`/api/points?device=${enc(id)}&from=${dayStart}&to=${addDays(dayStart, 1) - 1}&max=50000`);
      return toPoints(r.points);
    },
    async loadEvents(id, since) {
      const r = await api(`/api/events?device=${enc(id)}&from=${Math.floor(since)}&to=${now() + 60000}`);
      return toPoints(r.events);
    },
    async saveConfig(id, c) {
      const r = await api('/api/config', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ device: id, ...c }),
      });
      return toDevice(r.device);
    },
  };
}

const Source = CFG.source === 'firebase' && CFG.firebaseUrl ? createFirebaseSource(CFG) : createLocalSource();

/* ============================ Biểu tượng ============================ */
const ICON = {
  play: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l10.5-6.5z"/></svg>',
  pause: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z"/></svg>',
  ok: '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="m8 12.5 2.8 2.8L16.5 9.5"/></svg>',
  warn: '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3.5 2.5 20h19z"/><path d="M12 10v4.5M12 17.5v.01"/></svg>',
  off: '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M6 18 18 6"/></svg>',
  clock: '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
  impact: '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3.5 2.5 20h19z"/><path d="M12 10v4.5M12 17.5v.01"/></svg>',
  light: '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 7.5v5.5M12 16.5v.01"/></svg>',
  shake: '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M2.5 12c1.6-3.5 3.2-3.5 4.8 0s3.2 3.5 4.7 0 3.2-3.5 4.8 0 3.2 3.5 4.7 0"/></svg>',
  info: '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5v.01"/></svg>',
};

/* ============================ Trạng thái ============================ */
const S = {
  devices: new Map(),       // id -> thông tin thiết bị
  devicesReady: false,
  device: null,             // id đang xem
  unwatch: null,            // huỷ theo dõi điểm hôm nay
  tab: 'live',
  today: [],                // điểm hôm nay của thiết bị đang xem
  todaySeen: new Set(),
  todayStart: startOfDay(Date.now()),
  events: [],               // cảnh báo 7 ngày (mới nhất trước)
  unseen: 0,
  follow: store.get('follow', true),
  showPath: store.get('path', true),
  sound: store.get('sound', true),
  day: startOfDay(Date.now()),
  trips: [],
  dayPoints: [],
  trip: null,               // { idx, info, points, fixes }
  tripsStale: false,
  lastTripLoad: 0,
  metric: 'spd',
  chart: null,
  play: { on: false, t: 0, speed: 60, raf: 0, last: 0 },
  tok: { dev: 0, trips: 0 },
  settingsDirty: false,
  smsDirty: false,
  smsWait: null,            // cài đặt SMS vừa lưu, đang chờ thiết bị áp dụng
  locWait: null,            // yêu cầu gửi vị trí đang chờ kết quả: { dev, id, at }
  connected: false,
  hadConnection: false,
  denied: false,
};

/* Màu đường đi theo tốc độ: 1 tông xanh, nhạt → đậm (thang thứ bậc). */
const SPEED_STEPS = [
  { max: 10, color: '#86b6ef' },
  { max: 30, color: '#3987e5' },
  { max: 50, color: '#1c5cab' },
  { max: Infinity, color: '#0d366b' },
];
const speedStep = (v) => SPEED_STEPS.findIndex((b) => (isNum(v) ? v : 0) < b.max);
const COLOR_LIVE = '#2a78d6';

/* ============================ Bản đồ ============================ */
const map = L.map('map', {
  zoomControl: false,
  // 3 tuỳ chọn VietMap khuyên dùng để lớp bản đồ VietMap GL khớp với Leaflet
  minZoom: 1,
  maxBounds: [[180, -Infinity], [-180, Infinity]],
  maxBoundsViscosity: 1,
}).setView([16.05, 106.6], 6);
L.control.zoom({ position: 'bottomright', zoomInTitle: 'Phóng to', zoomOutTitle: 'Thu nhỏ' }).addTo(map);
L.control.scale({ imperial: false, position: 'bottomleft' }).addTo(map);

/* Danh sách bản đồ nền (chọn ở nút góc trên bên phải) */
const layersCtl = L.control.layers({}, null, { position: 'topright' }).addTo(map);
const bases = new Map(); // tên -> lớp bản đồ
function addBase(name, layer) {
  if (bases.has(name)) return;
  bases.set(name, layer);
  layersCtl.addBaseLayer(layer, name);
}
let switchingBase = false;
function showBase(name) {
  const want = bases.get(name) || bases.values().next().value;
  switchingBase = true;               // đổi bằng code -> không ghi nhớ như người dùng tự chọn
  for (const l of bases.values()) if (l !== want && map.hasLayer(l)) map.removeLayer(l);
  if (want && !map.hasLayer(want)) want.addTo(map);
  switchingBase = false;
}
// Nhớ bản đồ người dùng tự chọn (riêng cho lúc có / không có key VietMap)
const BASE_PREF = String(CFG.vietmapKey || '').trim() ? 'base-vietmap' : 'base';
map.on('baselayerchange', (e) => { if (!switchingBase) store.set(BASE_PREF, e.name); });

/* Dự phòng: OpenStreetMap (mạng chặn OSM thì tự chuyển sang Esri) và ảnh vệ tinh Esri */
const tilesOsm = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
  maxZoom: 19, className: 'tile-street', attribution: '&copy; OpenStreetMap',
});
const tilesEsri = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}', {
  maxZoom: 19, className: 'tile-street', attribution: 'Bản đồ &copy; Esri',
});
const osmMap = L.layerGroup([tilesOsm]);
let osmOk = false, osmErrors = 0;
tilesOsm.on('tileload', () => { osmOk = true; });
tilesOsm.on('tileerror', () => {
  if (!osmOk && ++osmErrors === 4) { osmMap.removeLayer(tilesOsm); osmMap.addLayer(tilesEsri); }
});
const esriSat = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
  maxZoom: 19, attribution: 'Ảnh vệ tinh &copy; Esri',
});
function useFallbackMaps() {
  addBase('OpenStreetMap', osmMap);
  addBase('Vệ tinh Esri', esriSat);
}

/* ---- Bản đồ VietMap (cần vietmapKey trong config.js) ---- */
const VM_KEY = String(CFG.vietmapKey || '').trim();
const VM_LIB = {
  css: 'https://unpkg.com/@vietmap/vietmap-gl-js@6.0.1/dist/vietmap-gl.css',
  js: 'https://unpkg.com/@vietmap/vietmap-gl-js@6.0.1/dist/vietmap-gl.js',
  leaflet: 'https://unpkg.com/@vietmap/vietmap-gl-leaflet@0.1.0/leaflet-vietmap-gl.js',
};
const darkMq = window.matchMedia('(prefers-color-scheme: dark)');
// Kiểu bản đồ VietMap: tm = đường phố, dm = nền tối, lm = nền sáng, hm = vệ tinh có tên đường
const vmStyleUrl = (code) => `https://maps.vietmap.vn/maps/styles/${code}/style.json?apikey=${enc(VM_KEY)}`;
let vmFailed = false;

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const s = Object.assign(document.createElement('script'), { src, onload: resolve, onerror: reject });
    document.head.appendChild(s);
  });
}
function vietmapFailed(msg) {
  if (vmFailed) return;
  vmFailed = true;
  useFallbackMaps();
  showBase('OpenStreetMap');
  toast(`<b>Không dùng được bản đồ VietMap</b><span>${esc(msg)} Đang dùng OpenStreetMap.</span>`, 'error', 15000);
}
const VM_KEY_HINT = 'Kiểm tra vietmapKey trong config.js và danh sách tên miền được phép của key.';
/*
 * Key sai / tên miền chưa được phép: VietMap trả lỗi 401 (không kèm CORS) nên các ô bản đồ
 * lỗi hết mà thư viện không báo. Cứ 4 giây đếm ô bản đồ: không ô nào tải được mà đã có
 * ô lỗi (2 lần liên tiếp), hoặc sau 20 giây vẫn chưa có ô nào -> chuyển sang bản đồ dự phòng.
 */
function watchVietmapTiles(gl, layer) {
  let bad = 0, tries = 0;
  const check = () => {
    // dừng nếu: đã chuyển dự phòng, người dùng đã đổi sang bản đồ khác, hoặc đã kiểm tra đủ lâu
    if (vmFailed || !map.hasLayer(layer) || layer.getVietmapMap() !== gl || !gl.style || ++tries > 15) return;
    let loaded = 0, errored = 0, total = 0;
    for (const cache of Object.values(gl.style.sourceCaches || {})) {
      for (const t of Object.values(cache._tiles || {})) {
        total++;
        if (t.state === 'loaded') loaded++;
        else if (t.state === 'errored') errored++;
      }
    }
    if (loaded > 0) return;                                   // bản đồ hiển thị bình thường
    // lỗi 2 lần liên tiếp, hoặc đã 20 giây mà chưa ô nào tải được
    if ((errored > 0 && ++bad >= 2) || tries >= 5) {
      const styleLoaded = Object.keys(gl.style.sourceCaches || {}).length > 0;
      vietmapFailed(styleLoaded
        ? `VietMap không trả về ô bản đồ nào. ${VM_KEY_HINT}`
        : 'Không kết nối được máy chủ VietMap (mạng chặn hoặc máy chủ không phản hồi).');
      return;
    }
    setTimeout(check, 4000);
  };
  setTimeout(check, 4000);
}
async function setupVietmap() {
  try {
    document.head.appendChild(Object.assign(document.createElement('link'), { rel: 'stylesheet', href: VM_LIB.css }));
    if (!window.vietmapgl) await loadScript(VM_LIB.js);
    if (!L.vietmapGL) await loadScript(VM_LIB.leaflet);
  } catch {
    vietmapFailed('Không tải được thư viện VietMap (kiểm tra mạng).');
    return;
  }
  const make = (code) => {
    const layer = L.vietmapGL({
      style: vmStyleUrl(code),
      attributionControl: { customAttribution: '&copy; <a href="https://vietmap.vn" target="_blank" rel="noopener">VIETMAP</a>' },
    });
    layer.on('add', () => {
      const gl = layer.getVietmapMap();
      if (!gl) return;
      gl.on('error', (e) => {
        const status = e && e.error && e.error.status;
        if ([401, 403, 423].includes(status)) vietmapFailed(`VietMap từ chối API key (mã ${status}). ${VM_KEY_HINT}`);
      });
      watchVietmapTiles(gl, layer);    // không chờ sự kiện 'load': nó không chạy khi mọi ô bản đồ đều lỗi
    });
    return layer;
  };
  const vmStreet = make(darkMq.matches ? 'dm' : 'tm');
  addBase('VietMap', vmStreet);
  addBase('VietMap vệ tinh', make('hm'));
  useFallbackMaps();
  // Đổi chế độ sáng/tối của máy -> đổi kiểu bản đồ đường phố theo
  darkMq.addEventListener('change', () => {
    const url = vmStyleUrl(darkMq.matches ? 'dm' : 'tm');
    vmStreet.options.style = url;
    const gl = vmStreet.getVietmapMap();
    if (gl) gl.setStyle(url);
  });
  if (!vmFailed) showBase(store.get(BASE_PREF, 'VietMap'));
}

if (VM_KEY) {
  setupVietmap();
} else {
  useFallbackMaps();
  showBase(store.get(BASE_PREF, 'OpenStreetMap'));
}
map.on('dragstart', () => { if (S.follow) setFollow(false); });

/* Nút "Về vị trí thiết bị": bật lại chế độ bám theo */
const LocateControl = L.Control.extend({
  options: { position: 'bottomright' },
  onAdd() {
    const btn = L.DomUtil.create('button', 'locate-btn');
    btn.type = 'button';
    btn.title = 'Về vị trí thiết bị';
    btn.setAttribute('aria-label', 'Về vị trí thiết bị');
    btn.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="7.5"/><circle cx="12" cy="12" r="2.5"/><path d="M12 1.5v3M12 19.5v3M1.5 12h3M19.5 12h3"/></svg>';
    L.DomEvent.disableClickPropagation(btn);
    L.DomEvent.on(btn, 'click', () => {
      if (S.tab === 'history') setTab('live');
      setFollow(true);
      const dev = S.devices.get(S.device);
      if (dev && dev.lastFix) map.setView([dev.lastFix.lat, dev.lastFix.lng], Math.max(map.getZoom(), 16));
    });
    return btn;
  },
});
const locateBtn = new LocateControl().addTo(map).getContainer();

const liveLayer = L.layerGroup().addTo(map);
const historyLayer = L.layerGroup();
const alertLayer = L.layerGroup();

const livePathCasing = L.polyline([], { color: '#ffffff', weight: 8, opacity: 0.85, interactive: false }).addTo(liveLayer);
const livePath = L.polyline([], { color: COLOR_LIVE, weight: 4, opacity: 0.95, lineJoin: 'round', lineCap: 'round', interactive: false }).addTo(liveLayer);
const accCircle = L.circle([0, 0], { radius: 5, color: COLOR_LIVE, weight: 1, opacity: 0.35, fillOpacity: 0.08, interactive: false });
const liveMarker = L.marker([0, 0], { icon: vehicleIcon('dot', 'live'), zIndexOffset: 1000, keyboard: false, title: 'Vị trí hiện tại' });
liveMarker._kind = 'dot';
liveMarker.bindPopup(() => livePopupHtml(), { offset: [0, -6] });
const playMarker = L.marker([0, 0], { icon: vehicleIcon('arrow', 'play'), zIndexOffset: 1100, keyboard: false, interactive: false });
playMarker._kind = 'arrow';
let liveShown = false;

function vehicleIcon(kind, role) {
  const inner = kind === 'arrow'
    ? '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.5 19.5 20.5 12 16.6 4.5 20.5Z"/></svg>'
    : '<span class="dot"></span>';
  return L.divIcon({ className: 'veh-icon', html: `<div class="veh ${kind} ${role}">${inner}</div>`, iconSize: [32, 32], iconAnchor: [16, 16] });
}
/** Mũi tên (đang chạy, xoay theo hướng) hoặc chấm tròn (đứng yên); xám khi mất tín hiệu. */
function setVehicle(marker, { moving, course, stale }) {
  const kind = moving ? 'arrow' : 'dot';
  if (marker._kind !== kind) {
    marker.setIcon(vehicleIcon(kind, marker === playMarker ? 'play' : 'live'));
    marker._kind = kind;
  }
  const el = marker.getElement() && marker.getElement().querySelector('.veh');
  if (!el) return;
  el.classList.toggle('stale', !!stale);
  el.style.transform = moving ? `rotate(${Math.round(course || 0)}deg)` : '';
}
function moveMarker(marker, ll, animate) {
  cancelAnimationFrame(marker._raf);
  const from = marker.getLatLng();
  if (!animate || !map.hasLayer(marker) ||
      haversine({ lat: from.lat, lng: from.lng }, { lat: ll[0], lng: ll[1] }) > 3000) {
    marker.setLatLng(ll);
    return;
  }
  const t0 = performance.now(), dur = 900;
  const step = (t) => {
    const k = Math.min(1, (t - t0) / dur), e = 1 - (1 - k) ** 3;
    marker.setLatLng([from.lat + (ll[0] - from.lat) * e, from.lng + (ll[1] - from.lng) * e]);
    if (k < 1) marker._raf = requestAnimationFrame(step);
  };
  marker._raf = requestAnimationFrame(step);
}
function showLayer(layer, on) {
  if (on && !map.hasLayer(layer)) layer.addTo(map);
  else if (!on && map.hasLayer(layer)) map.removeLayer(layer);
}
const pinIcon = (txt) => L.divIcon({ className: 'pin-icon', html: `<div class="pin">${txt}</div>`, iconSize: [26, 26], iconAnchor: [13, 13] });
const alertIcon = (ev) => L.divIcon({
  className: 'alert-icon', html: `<div class="amark ${ev}">${ev === 'shake' ? '≈' : '!'}</div>`, iconSize: [26, 26], iconAnchor: [13, 13],
});

function alertPopup(e) {
  return `<div class="pop"><b>${evName(e.ev)}</b>${isNum(e.evg) ? ` · ${e.evg.toFixed(1)} g` : ''}<br>` +
    `<span>${fHMS.format(e.ts)} · ${fDMY.format(e.ts)}</span>` +
    `${e.fix && isNum(e.spd) ? `<br><span>Tốc độ lúc đó: ${Math.round(e.spd)} km/h</span>` : ''}</div>`;
}
function livePopupHtml() {
  const dev = S.devices.get(S.device);
  if (!dev || !dev.lastFix) return '';
  const f = dev.lastFix;
  return `<div class="pop"><b>${esc(dev.name || dev.id)}</b><br>` +
    `<span>${fHMS.format(f.ts)} · ${fDMY.format(f.ts)}</span><br>` +
    `<span>${isNum(f.spd) ? `${Math.round(f.spd)} km/h · ` : ''}${f.lat.toFixed(6)}, ${f.lng.toFixed(6)}</span></div>`;
}

/* ============================ Thiết bị ============================ */
function gapMs(dev) {
  dev = dev || S.devices.get(S.device);
  return Math.max((CFG.tripGapMin || 10) * 60000, ((dev && dev.interval) || 5) * 3000);
}
function isOnline(dev) {
  if (!dev || !dev.lastSeen) return false;
  const iv = (dev.devInterval || dev.interval || 5) * 1000;
  return now() - dev.lastSeen < Math.max(20000, iv * 3 + 5000);
}
const sortedDevices = () => [...S.devices.values()].sort((a, b) => (b.lastSeen || 0) - (a.lastSeen || 0));
function renderDeviceSelect() {
  const sel = $('#deviceSelect');
  const list = sortedDevices();
  sel.innerHTML = list.length
    ? list.map((d) => `<option value="${esc(d.id)}">${esc(d.name || d.id)}</option>`).join('')
    : '<option value="">Chưa có thiết bị</option>';
  sel.disabled = !list.length;
  sel.value = S.device || '';
}

/* Nguồn dữ liệu báo về */
const UI = {
  onConn(ok) { setConn(ok); },
  onDenied(msg) { S.denied = msg || 'Permission denied'; setConn(false); renderDeviceSelect(); renderLive(); },
  onDevices(list) { mergeDevices(list, true); },
  onDevice(dev) { mergeDevices([dev], false); },
};

function mergeDevices(list, full) {
  const first = !S.devicesReady;
  const ids = new Set();
  let listChanged = first;
  for (const dev of list) {
    ids.add(dev.id);
    const prev = S.devices.get(dev.id);
    if (!prev || prev.name !== dev.name) listChanged = true;
    // Cảnh báo của thiết bị khác (thiết bị đang xem đã có luồng điểm riêng)
    if (!first && dev.id !== S.device && dev.last && dev.last.ev &&
        (!prev || !prev.last || dev.last.ts > prev.last.ts) && now() - dev.last.ts < 120000) {
      alertToast(dev.last, dev);
    }
    S.devices.set(dev.id, dev);
  }
  if (full) {
    for (const id of [...S.devices.keys()]) if (!ids.has(id)) { S.devices.delete(id); listChanged = true; }
  }
  if (S.denied || !S.connected) setConn(true);
  if (listChanged) renderDeviceSelect();
  if (first) {
    S.devicesReady = true;
    const saved = store.get('device', null);
    selectDevice(S.devices.has(saved) ? saved : (sortedDevices()[0] || {}).id || null);
    return;
  }
  if ((!S.device && S.devices.size) || (S.device && !S.devices.has(S.device))) {
    selectDevice((sortedDevices()[0] || {}).id || null);
    return;
  }
  if (S.devices.has(S.device)) {
    renderLive();
    renderSettings();
    updateLiveMarker(true);
  }
}

function selectDevice(id) {
  if (S.unwatch) { S.unwatch(); S.unwatch = null; }
  S.device = id || null;
  if (id) store.set('device', id);
  const tok = ++S.tok.dev;
  S.today = []; S.todaySeen = new Set(); S.events = []; S.unseen = 0; S.trips = []; S.dayPoints = [];
  S.settingsDirty = S.smsDirty = false;
  S.smsWait = null;
  closeTrip(false);
  historyLayer.clearLayers();
  alertLayer.clearLayers();
  hideLiveMarker();
  drawLivePath();
  renderDeviceSelect();
  renderAll();
  if (!id) return;

  const sod = startOfDay(Date.now());
  S.todayStart = sod;
  let fitted = false;
  S.unwatch = Source.watchToday(id, sod, {
    onInit(points) {
      if (tok !== S.tok.dev) return;
      S.today = [];
      S.todaySeen = new Set();
      addTodayPoints(points, false);
      drawLivePath();
      renderLive();
      updateLiveMarker(false);
      if (!fitted) {
        fitted = true;
        if (S.tab === 'alerts') fitAlerts();
        else if (S.tab !== 'history') fitLive(true);
      }
      if (S.day === sod) loadTrips();
    },
    onAdd(points) {
      if (tok !== S.tok.dev || !addTodayPoints(points, true)) return;
      drawLivePath();
      renderLive();
      updateLiveMarker(true);
    },
    onError(e) { if (tok === S.tok.dev) toast(`Không tải được dữ liệu hôm nay: ${esc(e.message)}`, 'error'); },
  });

  Source.loadEvents(id, now() - 7 * 86400000).then((evs) => {
    if (tok !== S.tok.dev) return;
    const seen = new Set(S.events.map((e) => e.ts));     // giữ cảnh báo vừa đến trong lúc tải
    for (const e of evs) if (!seen.has(e.ts)) S.events.push(e);
    S.events.sort((a, b) => b.ts - a.ts);
    renderAlerts();
    drawAlertMarkers();
    if (S.tab === 'alerts') fitAlerts();
  }).catch((e) => toast(`Không tải được cảnh báo: ${esc(e.message)}`, 'error'));

  if (S.day !== sod) loadTrips();
}

/** Thêm điểm hôm nay (bỏ trùng). live = điểm mới đến (để báo cảnh báo). */
function addTodayPoints(points, live) {
  let added = 0, newEvents = 0;
  for (const p of points) {
    if (!p || S.todaySeen.has(p.ts)) continue;
    S.todaySeen.add(p.ts);
    if (p.ts >= S.todayStart) { S.today.push(p); added++; }
    if (live && p.ev && !S.events.some((e) => e.ts === p.ts)) {
      S.events.unshift(p);
      newEvents++;
      const dev = S.devices.get(S.device);
      if (dev && now() - p.ts < 120000) alertToast(p, dev);
    }
  }
  if (added) S.today.sort((a, b) => a.ts - b.ts);
  if (newEvents) {
    S.events.sort((a, b) => b.ts - a.ts);
    if (S.tab !== 'alerts') S.unseen += newEvents;
    renderAlerts();
    drawAlertMarkers();
  }
  if (live && added && S.day === S.todayStart) S.tripsStale = true;
  return added + newEvents;
}

function renderAll() {
  renderLive();
  renderAlerts();
  renderSettings();
  renderTrips();
}

/* ============================ Tab ============================ */
function setTab(tab) {
  if (!['live', 'history', 'alerts', 'settings'].includes(tab)) tab = 'live';
  S.tab = tab;
  store.set('tab', tab);
  $$('.tab-btn').forEach((b) => {
    const on = b.dataset.tab === tab;
    b.classList.toggle('active', on);
    b.setAttribute('aria-selected', String(on));
    b.tabIndex = on ? 0 : -1;
  });
  $$('.tab').forEach((sec) => { sec.hidden = sec.id !== `tab-${tab}`; });
  showLayer(liveLayer, tab !== 'history');
  showLayer(historyLayer, tab === 'history');
  showLayer(alertLayer, tab === 'alerts');
  if (tab !== 'history') pausePlay();
  if (tab === 'live' || tab === 'settings') { updateLiveMarker(false); if (tab === 'live') fitLive(false); }
  if (tab === 'history') {
    if (S.trip) { drawTripOnMap(true); drawChart(); updatePlayback(); }
    else drawDayOverview(true);
    if (S.tripsStale) loadTrips();
  }
  if (tab === 'alerts') { updateLiveMarker(false); S.unseen = 0; renderBadge(); fitAlerts(); }
  if (tab === 'settings') renderSettings();
}

/* ============================ TRỰC TIẾP ============================ */
function drawLivePath() {
  const segs = S.showPath ? splitByGap(S.today, gapMs()).map((s) => s.map((p) => [p.lat, p.lng])) : [];
  livePath.setLatLngs(segs);
  livePathCasing.setLatLngs(segs);
}
function hideLiveMarker() {
  if (!liveShown) return;
  liveLayer.removeLayer(liveMarker);
  liveLayer.removeLayer(accCircle);
  liveShown = false;
}
function liveStale(dev) { return !isOnline(dev) || !(dev.last && dev.last.fix); }
function updateLiveMarker(animate) {
  const dev = S.devices.get(S.device);
  const fix = dev && dev.lastFix;
  if (!fix) { hideLiveMarker(); return; }
  const ll = [fix.lat, fix.lng];
  const cur = liveMarker.getLatLng();
  const moved = !liveShown || cur.lat !== ll[0] || cur.lng !== ll[1];
  if (!liveShown) {
    liveMarker.setLatLng(ll).addTo(liveLayer);
    accCircle.setLatLng(ll).addTo(liveLayer);
    liveShown = true;
    animate = false;
  }
  if (moved) moveMarker(liveMarker, ll, animate);
  accCircle.setLatLng(ll).setRadius(Math.max(4, (isNum(fix.hdop) && fix.hdop < 50 ? fix.hdop : 2) * 2.5));
  liveMarker._kind = map.hasLayer(liveMarker) ? liveMarker._kind : null;
  setVehicle(liveMarker, { moving: isNum(fix.spd) && fix.spd >= 2, course: fix.crs, stale: liveStale(dev) });
  if (animate && moved && S.follow && S.tab !== 'history') map.panTo(ll, { animate: true, duration: 0.8 });
}
function fitLive(initial) {
  const dev = S.devices.get(S.device);
  const fix = dev && dev.lastFix;
  if (!fix) return;
  const pathPts = livePath.getLatLngs().flat();
  if (initial && S.showPath && pathPts.length > 1) {
    map.fitBounds(livePath.getBounds(), { padding: [48, 48], maxZoom: 17 });
  } else if (initial || S.follow) {
    map.setView([fix.lat, fix.lng], Math.max(map.getZoom(), 16));
  }
}
function setFollow(on) {
  S.follow = on;
  store.set('follow', on);
  $('#followChk').checked = on;
  locateBtn.classList.toggle('on', on);
  if (on) {
    const dev = S.devices.get(S.device);
    if (dev && dev.lastFix) map.panTo([dev.lastFix.lat, dev.lastFix.lng]);
  }
}

function renderEmpty() {
  const how = $('#emptyHow');
  if (S.denied && isAppCheckError(S.denied)) {
    how.innerHTML = `<p><b>Firebase đang bắt buộc App Check (Missing appcheck token).</b></p>
      <p>Khi bật, Firebase từ chối mọi truy cập không có token App Check – ESP32 không tạo được token này.
      Vào Firebase Console → <b>App Check</b> → tab <b>APIs</b> → <b>Realtime Database</b> → <b>Unenforce</b> (tắt bắt buộc),
      đợi vài phút rồi tải lại trang. Dữ liệu vẫn được bảo vệ bằng Rules và Database secret.</p>`;
  } else if (S.denied) {
    how.innerHTML = `<p><b>Firebase từ chối đọc dữ liệu (Permission denied).</b></p>
      <p>Vào Firebase Console → Realtime Database → <b>Rules</b>, cho phép đọc nhánh <code>${esc(CFG.firebaseRoot)}</code> (đoạn Rules mẫu trong README), bấm <b>Publish</b> rồi tải lại trang.</p>`;
  } else if (Source.kind === 'firebase') {
    how.innerHTML = `<p>Nạp code <b>ESP32_GPS_Tracker</b> (để <code>USE_FIREBASE = true</code>). Dữ liệu sẽ hiện ở đây ngay khi ESP32 gửi lên:</p>
      <code class="block">${esc(Source.path)}</code>
      <p>Chưa có phần cứng? Chạy thử bằng dữ liệu giả lập:</p>
      <code class="block">python tools/simulate.py --firebase ${esc(CFG.firebaseUrl.replace(/\/+$/, ''))} --auth &lt;Database secret&gt;</code>`;
  } else {
    const info = Source.info;
    const urls = info && info.lanUrls && info.lanUrls.length ? info.lanUrls : [location.origin];
    how.innerHTML = `<p>Nạp code <b>ESP32_GPS_Tracker</b> (để <code>USE_FIREBASE = false</code>) và điền địa chỉ server:</p>
      <code class="block">SERVER_URL = "${esc(urls[0])}/api/upload"</code>
      <p>Chưa có phần cứng? Chạy thử bằng dữ liệu giả lập:</p>
      <code class="block">python tools/simulate.py</code>`;
  }
}

function renderLive() {
  const dev = S.devices.get(S.device);
  $('#emptyState').hidden = !!dev;
  $('#liveContent').hidden = !dev;
  if (!dev) {
    renderEmpty();
    renderStatus();
    return;
  }
  const last = dev.last || {};
  const cur = last.fix ? last : null;
  const fix = dev.lastFix;
  const moving = cur && isNum(cur.spd) && cur.spd >= 2;

  $('#vSpeed').textContent = cur && isNum(cur.spd) ? Math.round(cur.spd) : '--';
  $('#vCourse').textContent = moving && isNum(cur.crs) ? `${Math.round(cur.crs)}° ${compass(cur.crs)}` : '--';
  $('#vAlt').textContent = cur && isNum(cur.alt) ? `${Math.round(cur.alt)} m` : '--';
  $('#vSat').textContent = isNum(last.sat) ? last.sat : '--';
  $('#vHdop').textContent = isNum(last.hdop) && last.hdop < 50 ? last.hdop.toFixed(1) : '--';
  $('#vHdopLbl').textContent = hdopLabel(last.hdop) || ' ';
  $('#vRssiName').textContent = dev.net === '4g' ? 'Sóng 4G' : 'Sóng WiFi';
  $('#vRssi').textContent = isNum(dev.rssi) ? `${dev.rssi} dBm` : '--';
  $('#vRssiLbl').textContent = rssiLabel(dev.rssi, dev.net) || ' ';

  if (fix) {
    $('#vCoords').textContent = `${fix.lat.toFixed(6)}, ${fix.lng.toFixed(6)}`;
    $('#gmapsLink').href = `https://www.google.com/maps?q=${fix.lat},${fix.lng}`;
    $('#posActions').hidden = false;
  } else {
    $('#vCoords').textContent = 'Chưa có vị trí';
    $('#posActions').hidden = true;
  }

  $('#vTobj').textContent = isNum(last.tobj) ? `${last.tobj.toFixed(1)} °C` : '--';
  $('#vTamb').textContent = isNum(last.tamb) ? `${last.tamb.toFixed(1)} °C` : '--';
  $('#vTchip').textContent = isNum(last.tchip) ? `${last.tchip.toFixed(1)} °C` : '--';
  $('#vTilt').textContent = isNum(last.roll) ? `${last.roll.toFixed(1)}° / ${fmt(last.pitch, 1)}°` : '--';

  const st = pathStats(S.today, gapMs(dev));
  $('#tDist').textContent = fmtKm(st.dist);
  $('#tMove').textContent = fmtDur(st.moving);
  $('#tMax').textContent = `${Math.round(st.max)} km/h`;
  renderGnss(dev);
  renderStatus();
}

/* Mục "Định vị GNSS": dữ liệu NEO-M8L gửi kèm trong trạng thái thiết bị (status.gnss) */
const SV_NAMES = ['GPS', 'GLONASS', 'Galileo', 'BeiDou'];
const FQ_TEXT = { 0: 'Chưa có fix', 1: 'GNSS', 2: 'GNSS + hiệu chỉnh SBAS', 4: 'RTK', 5: 'RTK float', 6: 'Dead reckoning (ước tính)' };
const ANT_TEXT = { 0: 'Đang khởi tạo', 1: 'Không xác định', 2: 'Bình thường', 3: 'Chập mạch', 4: 'Hở mạch – chưa cắm anten?' };
const DR_TEXT = { 0: 'Đang khởi tạo', 1: 'Đang hoạt động', 2: 'Tạm dừng', 3: 'Đã tắt' };
function renderGnss(dev) {
  const g = dev && dev.gnss;
  $('#gnssCard').hidden = !g;
  if (!g) return;
  $('#gModel').textContent = [typeof g.mod === 'string' ? g.mod : '', isNum(g.baud) ? `${g.baud} baud` : '']
    .filter(Boolean).join(' · ');
  const sv = Array.isArray(g.sv) ? g.sv : [], hd = Array.isArray(g.hd) ? g.hd : [];
  const tiles = SV_NAMES.map((n, i) => [n, sv[i], hd[i]]);
  if (Array.isArray(g.gn) && g.gn[0]) tiles.push(['Tổng', g.gn[0], g.gn[1]]);  // module gộp chung danh sách
  $('#gSv').innerHTML = tiles.map(([n, v, h]) =>
    `<div class="sv" title="${n}: nhìn thấy ${isNum(v) ? v : 0}, thu được sóng ${isNum(h) ? h : 0}"><span class="lbl">${n}</span>` +
    `<b>${isNum(v) ? v : 0}</b><small>${isNum(h) ? h : 0} có sóng</small></div>`).join('');
  const last = dev.last || {};
  const fq = last.fix && isNum(last.fq) ? last.fq : isNum(g.fq) ? g.fq : null;
  $('#gFix').textContent = fq === null ? '--' : `${FQ_TEXT[fq] || 'Khác'} (${fq})`;
  $('#gCno').textContent = isNum(g.cno) && g.cno > 0
    ? `${g.cno} dB-Hz · ${g.cno >= 30 ? 'tốt' : g.cno >= 20 ? 'yếu' : 'rất yếu'}` : '--';
  $('#gAnt').textContent = isNum(g.ant) ? (ANT_TEXT[g.ant] || '--') : '--';
  $('#gDr').textContent = isNum(g.dr) ? (DR_TEXT[g.dr] || '--') : 'Không có (module không hỗ trợ)';
}

/* Gọi mỗi giây: trạng thái trực tuyến, "x giây trước"… */
function renderStatus() {
  const dev = S.devices.get(S.device);
  const pill = $('#devStatus'), txt = pill.lastElementChild;
  if (!dev) {
    pill.dataset.state = 'none';
    txt.textContent = S.denied ? 'Không đọc được Firebase' : S.connected ? 'Chưa có thiết bị' : 'Chưa kết nối';
    return;
  }
  const on = isOnline(dev);
  pill.dataset.state = on ? 'online' : 'offline';
  txt.textContent = on ? 'Trực tuyến' : 'Ngoại tuyến';
  pill.title = dev.lastSeen ? `Dữ liệu cuối: ${fHMS.format(dev.lastSeen)} ${fDMY.format(dev.lastSeen)}` : '';
  $('#vUpdated').textContent = dev.lastSeen ? `Cập nhật ${ago(dev.lastSeen)}` : '';

  const last = dev.last || {};
  let cls, icon, html;
  if (!on) {
    cls = 'muted'; icon = ICON.off;
    html = `<b>Thiết bị ngoại tuyến</b>${dev.lastSeen ? ` · gửi dữ liệu lần cuối ${ago(dev.lastSeen)}` : ''}`;
  } else if (last.fix && last.fq === 6) {
    cls = 'warn'; icon = ICON.warn;
    html = '<b>Đang dẫn đường bằng cảm biến</b> · tạm mất sóng GNSS, vị trí đang được ước tính (dead reckoning)';
  } else if (last.fix) {
    cls = 'ok'; icon = ICON.ok;
    html = `<b>Đang định vị</b> · ${isNum(last.sat) ? `${last.sat} vệ tinh` : 'GPS tốt'}${last.fq === 2 ? ' · có hiệu chỉnh SBAS' : ''}`;
  } else {
    cls = 'warn'; icon = ICON.warn;
    html = `<b>Chưa có fix GPS</b> · đang tìm vệ tinh (${isNum(last.sat) ? last.sat : 0} vệ tinh). Đưa anten ra nơi thoáng, nhìn thấy bầu trời.`;
  }
  const banner = $('#fixBanner');
  const key = cls + html;
  if (banner._key !== key) {
    banner._key = key;
    banner.className = `banner ${cls}`;
    banner.innerHTML = `${icon}<span>${html}</span>`;
  }
  if (liveShown) {
    const el = liveMarker.getElement() && liveMarker.getElement().querySelector('.veh');
    if (el) el.classList.toggle('stale', liveStale(dev));
  }
}

async function copyCoords() {
  const txt = $('#vCoords').textContent;
  try {
    await navigator.clipboard.writeText(txt);
  } catch {
    const ta = Object.assign(document.createElement('textarea'), { value: txt });
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    if (!ok) { toast('Không sao chép được – hãy bôi đen toạ độ rồi nhấn Ctrl+C', 'error'); return; }
  }
  toast('Đã sao chép toạ độ', 'ok', 2500);
}

/* ============================ HÀNH TRÌNH ============================ */
function setDay(ts, reload = true) {
  const today = startOfDay(Date.now());
  S.day = Math.min(startOfDay(ts), today);
  $('#dayPick').value = dateValue(S.day);
  $('#dayPick').max = dateValue(today);
  $('#dayNext').disabled = S.day >= today;
  $('#dayLabel').textContent = S.day === today ? 'Hôm nay' : S.day === addDays(today, -1) ? 'Hôm qua' : fDayLong.format(S.day);
  closeTrip(false);
  if (reload) loadTrips();
}

async function loadTrips() {
  const list = $('#tripList');
  S.tripsStale = false;
  if (!S.device) { S.trips = []; S.dayPoints = []; renderTrips(); return; }
  const tok = ++S.tok.trips;
  S.lastTripLoad = Date.now();
  try {
    let pts;
    if (S.day === S.todayStart) {
      pts = S.today.slice();                       // hôm nay: dùng luôn dữ liệu đang theo dõi
    } else {
      list.classList.add('loading');
      pts = await Source.loadDay(S.device, S.day);
    }
    if (tok !== S.tok.trips) return;
    S.dayPoints = pts;
    S.trips = buildTrips(pts, gapMs());
    renderTrips();
    if (S.tab === 'history' && !S.trip) drawDayOverview(true);
  } catch (e) {
    if (tok === S.tok.trips) list.innerHTML = `<p class="error">Không tải được hành trình: ${esc(e.message)}</p>`;
  } finally {
    if (tok === S.tok.trips) list.classList.remove('loading');
  }
}

function renderTrips() {
  const list = $('#tripList'), sum = $('#daySummary');
  if (!S.device) { list.innerHTML = '<p class="empty-sm">Chưa có thiết bị.</p>'; sum.innerHTML = ''; return; }
  if (!S.trips.length) {
    sum.innerHTML = '';
    const when = S.day === startOfDay(Date.now()) ? 'hôm nay' : `ngày ${fDMY.format(S.day)}`;
    list.innerHTML = `<p class="empty-sm">Không có hành trình nào ${when}.</p>`;
    return;
  }
  const dist = S.trips.reduce((a, t) => a + t.distance, 0);
  const dur = S.trips.reduce((a, t) => a + t.duration, 0);
  sum.innerHTML =
    `<div class="stat"><span class="lbl">Quãng đường</span><b>${fmtKm(dist)}</b></div>` +
    `<div class="stat"><span class="lbl">Hành trình</span><b>${S.trips.length}</b></div>` +
    `<div class="stat"><span class="lbl">Thời gian</span><b>${fmtDur(dur)}</b></div>`;
  list.innerHTML = S.trips.map((t, i) => `
    <button class="trip-item" type="button" data-i="${i}">
      <span class="trip-no">${i + 1}</span>
      <span class="trip-main">
        <span class="trip-time">${fHM.format(t.start)} → ${fHM.format(t.end)}</span>
        <span class="trip-meta">${fmtDur(t.duration)} · TB ${fmt(t.avgSpeed, 0)} km/h · tối đa ${fmt(t.maxSpeed, 0)} km/h${
          t.events ? ` · <span class="warn-ico">${ICON.impact}</span> ${t.events} cảnh báo` : ''}</span>
      </span>
      <span class="trip-dist">${fmtKm(t.distance)}</span>
    </button>`).join('');
}

function drawDayOverview(fit) {
  if (S.trip) return;
  historyLayer.clearLayers();
  const all = [];
  S.trips.forEach((t, i) => {
    const pts = [];
    for (const p of S.dayPoints) if (p.fix && p.ts >= t.start && p.ts <= t.end) pts.push([p.lat, p.lng]);
    if (pts.length < 2) return;
    for (const ll of pts) all.push(ll);
    historyLayer.addLayer(L.polyline(pts, { color: '#ffffff', weight: 8, opacity: 0.85, interactive: false }));
    const line = L.polyline(pts, { color: COLOR_LIVE, weight: 4, opacity: 0.9, lineJoin: 'round' })
      .bindTooltip(`Hành trình ${i + 1} · ${fHM.format(t.start)} → ${fHM.format(t.end)} · ${fmtKm(t.distance)}`, { sticky: true });
    line.on('click', () => openTrip(i));
    historyLayer.addLayer(line);
    historyLayer.addLayer(L.marker(pts[0], { icon: pinIcon(i + 1), zIndexOffset: 600 }).on('click', () => openTrip(i)));
  });
  if (fit && all.length && map.hasLayer(historyLayer)) map.fitBounds(L.latLngBounds(all), { padding: [48, 48], maxZoom: 16 });
}

function openTrip(i) {
  const t = S.trips[i];
  if (!t) return;
  const points = S.dayPoints.filter((p) => p.ts >= t.start && p.ts <= t.end);
  S.trip = { idx: i, info: t, points, fixes: points.filter((p) => p.fix) };
  if (S.tab !== 'history') setTab('history');
  $('#dayView').hidden = true;
  $('#tripDetail').hidden = false;
  $('.panel').scrollTop = 0;
  pausePlay();
  S.play.t = t.start;
  renderTripDetail();
  drawTripOnMap(true);
  drawChart();
  updatePlayback();
}

function closeTrip(redraw = true) {
  pausePlay();
  S.trip = null;
  S.chart = null;
  $('#tripDetail').hidden = true;
  $('#dayView').hidden = false;
  if (redraw) drawDayOverview(true);
}

function renderTripDetail() {
  const T = S.trip, t = T.info;
  $('#tripTitle').textContent = `Hành trình ${T.idx + 1}`;
  $('#tripSub').textContent = `${fHM.format(t.start)} → ${fHM.format(t.end)} · ${fDayLong.format(t.start)}`;
  const stats = [
    ['Quãng đường', fmtKm(t.distance)],
    ['Thời gian', fmtDur(t.duration)],
    ['Tốc độ TB', `${fmt(t.avgSpeed, 0)} km/h`],
    ['Tối đa', `${fmt(t.maxSpeed, 0)} km/h`],
    ['Số điểm', String(T.points.length)],
    ['Cảnh báo', String(t.events || 0)],
  ];
  $('#tripStats').innerHTML = stats.map(([k, v]) => `<div class="stat"><span class="lbl">${k}</span><b>${v}</b></div>`).join('');
  renderTripTable();
}

function renderTripTable() {
  const pts = S.trip.points;
  const step = Math.max(1, Math.ceil(pts.length / 300));
  const rows = [];
  for (let i = 0; i < pts.length; i += step) rows.push(pts[i]);
  if (pts.length && rows[rows.length - 1] !== pts[pts.length - 1]) rows.push(pts[pts.length - 1]);
  $('#tripTableNote').textContent = step > 1
    ? `· ${rows.length}/${pts.length} điểm, tải CSV để xem đủ`
    : `· ${pts.length} điểm`;
  $('#tripTable tbody').innerHTML = rows.map((p) => `<tr>
      <td>${fHMS.format(p.ts)}</td>
      <td>${p.fix && isNum(p.spd) ? p.spd.toFixed(1) : '–'}</td>
      <td>${p.fix && isNum(p.alt) ? p.alt.toFixed(0) : '–'}</td>
      <td>${isNum(p.tobj) ? p.tobj.toFixed(1) : '–'}</td>
      <td>${p.fix ? `${p.lat.toFixed(5)}, ${p.lng.toFixed(5)}` : 'chưa có fix'}</td></tr>`).join('');
}

/* ---------------- Tải CSV / GPX (tạo ngay trên trình duyệt) ---------------- */
function downloadFile(name, type, content) {
  const href = URL.createObjectURL(new Blob([content], { type }));
  const a = Object.assign(document.createElement('a'), { href, download: name });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(href), 2000);
}
function exportTrip(kind) {
  const T = S.trip;
  if (!T) return;
  const pad = (n) => String(n).padStart(2, '0');
  const local = (ts) => {
    const d = new Date(ts);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  };
  const name = `${S.device}_${local(T.info.start).slice(0, 16).replace(/[: ]/g, '-')}.${kind}`;
  if (kind === 'csv') {
    const cols = [
      ['thoi_gian', (p) => local(p.ts)], ['timestamp_ms', (p) => p.ts], ['fix', (p) => (p.fix ? 1 : 0)],
      ['vi_do', (p) => p.lat], ['kinh_do', (p) => p.lng], ['do_cao_m', (p) => p.alt], ['toc_do_kmh', (p) => p.spd],
      ['huong_do', (p) => p.crs], ['ve_tinh', (p) => p.sat], ['hdop', (p) => p.hdop], ['chat_luong_fix', (p) => p.fq],
      ['nhiet_do_vat_C', (p) => p.tobj], ['nhiet_do_moi_truong_C', (p) => p.tamb], ['nhiet_do_chip_C', (p) => p.tchip],
      ['roll_do', (p) => p.roll], ['pitch_do', (p) => p.pitch], ['canh_bao', (p) => p.ev || ''], ['canh_bao_g', (p) => p.evg],
    ];
    const lines = [cols.map((c) => c[0]).join(',')];
    for (const p of T.points) lines.push(cols.map((c) => { const v = c[1](p); return v === null || v === undefined ? '' : v; }).join(','));
    downloadFile(name, 'text/csv;charset=utf-8', `﻿${lines.join('\r\n')}\r\n`);   // BOM để Excel đọc đúng tiếng Việt
  } else {
    const pts = T.fixes.map((p) => `      <trkpt lat="${p.lat}" lon="${p.lng}">${isNum(p.alt) ? `<ele>${p.alt}</ele>` : ''}` +
      `<time>${new Date(p.ts).toISOString().replace(/\.\d{3}Z$/, 'Z')}</time></trkpt>`).join('\n');
    downloadFile(name, 'application/gpx+xml',
      `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="ESP32 GPS Tracker" xmlns="http://www.topografix.com/GPX/1/1">\n` +
      `  <trk><name>${esc(name)}</name>\n    <trkseg>\n${pts}\n    </trkseg>\n  </trk>\n</gpx>\n`);
  }
}

/** Vẽ đường đi tô màu theo tốc độ, điểm A/B, cảnh báo, mũi tên phát lại. */
function drawTripOnMap(fit) {
  historyLayer.clearLayers();
  const T = S.trip;
  const segs = splitByGap(T.fixes, gapMs());
  if (!segs.length) return;
  historyLayer.addLayer(L.polyline(segs.map((s) => s.map((p) => [p.lat, p.lng])), {
    color: '#ffffff', weight: 9, opacity: 0.9, interactive: false,
  }));
  for (const seg of segs) {
    let run = [seg[0]], cur = speedStep(seg[0].spd);
    for (let i = 1; i < seg.length; i++) {
      const st = speedStep(seg[i].spd);
      run.push(seg[i]);
      if (st !== cur || i === seg.length - 1) {
        historyLayer.addLayer(L.polyline(run.map((p) => [p.lat, p.lng]), {
          color: SPEED_STEPS[cur].color, weight: 5, opacity: 1, lineCap: 'round', lineJoin: 'round', interactive: false,
        }));
        run = [seg[i]];
        cur = st;
      }
    }
  }
  const a = T.fixes[0], b = T.fixes[T.fixes.length - 1];
  historyLayer.addLayer(L.marker([a.lat, a.lng], { icon: pinIcon('A'), zIndexOffset: 600 }).bindTooltip(`Bắt đầu · ${fHMS.format(a.ts)}`));
  historyLayer.addLayer(L.marker([b.lat, b.lng], { icon: pinIcon('B'), zIndexOffset: 600 }).bindTooltip(`Kết thúc · ${fHMS.format(b.ts)}`));
  for (const p of T.points) {
    if (p.ev && p.fix) historyLayer.addLayer(L.marker([p.lat, p.lng], { icon: alertIcon(p.ev), zIndexOffset: 700 }).bindPopup(alertPopup(p)));
  }
  playMarker._kind = null; // tạo lại icon khi gắn lên bản đồ
  historyLayer.addLayer(playMarker);
  if (fit && map.hasLayer(historyLayer)) {
    map.fitBounds(L.latLngBounds(T.fixes.map((p) => [p.lat, p.lng])), { padding: [48, 48], maxZoom: 17 });
  }
}

/* ---------------- Biểu đồ ---------------- */
const METRICS = {
  spd: { label: 'Tốc độ', unit: 'km/h', dec: 0, zero: true, get: (p) => (p.fix ? p.spd : null) },
  alt: { label: 'Độ cao', unit: 'm', dec: 0, zero: false, get: (p) => (p.fix ? p.alt : null) },
  tobj: { label: 'Nhiệt độ vật thể', unit: '°C', dec: 1, zero: false, get: (p) => p.tobj },
};

function niceTicks(lo, hi, n) {
  if (!(hi > lo)) { lo -= 0.5; hi += 0.5; }
  const raw = (hi - lo) / n, mag = 10 ** Math.floor(Math.log10(raw)), f = raw / mag;
  const step = (f >= 7.5 ? 10 : f >= 3.5 ? 5 : f >= 1.5 ? 2 : 1) * mag;
  const out = [];
  for (let v = Math.floor(lo / step) * step; v <= Math.ceil(hi / step) * step + step / 2; v += step) {
    out.push(Math.round(v * 1e6) / 1e6);
  }
  return out;
}
const fmtTick = (v) => (Number.isInteger(v) ? String(v) : v.toFixed(1));

function timeTicks(t0, t1, width) {
  const steps = [1, 2, 5, 10, 15, 30, 60, 120, 180, 360, 720].map((m) => m * 60000);
  const maxTicks = Math.max(2, Math.floor(width / 72));
  const step = steps.find((s) => (t1 - t0) / s <= maxTicks) || steps[steps.length - 1];
  const sod = startOfDay(t0);
  const out = [];
  for (let t = sod + Math.ceil((t0 - sod) / step) * step; t <= t1; t += step) out.push(t);
  return out;
}

function drawChart() {
  const box = $('#chart');
  const T = S.trip;
  const M = METRICS[S.metric];
  $('#chartTitle').textContent = `${M.label} (${M.unit})`;
  if (!T) { box.innerHTML = ''; S.chart = null; return; }
  const data = [];
  for (const p of T.points) { const v = M.get(p); if (isNum(v)) data.push({ t: p.ts, v }); }
  if (data.length < 2) {
    box.innerHTML = `<p class="chart-empty">Không có dữ liệu ${M.label.toLowerCase()} trong hành trình này.</p>`;
    S.chart = null;
    return;
  }
  const W = Math.max(260, Math.round(box.clientWidth || 340)), H = 172;
  const m = { l: 38, r: 12, t: 12, b: 24 };
  const iw = W - m.l - m.r, ih = H - m.t - m.b;
  const t0 = T.info.start, t1 = Math.max(T.info.end, t0 + 60000);
  let lo = Infinity, hi = -Infinity;
  for (const d of data) { if (d.v < lo) lo = d.v; if (d.v > hi) hi = d.v; }
  if (M.zero) { lo = 0; hi = Math.max(hi, 10); }
  const yt = niceTicks(lo, hi, 4);
  lo = yt[0];
  hi = yt[yt.length - 1];
  const x = (t) => m.l + ((t - t0) / (t1 - t0)) * iw;
  const y = (v) => m.t + (1 - (v - lo) / (hi - lo)) * ih;

  // Đường (và vùng tô nhạt khi trục bắt đầu từ 0); ngắt nét khi mất dữ liệu > 2 phút
  const gap = Math.max(120000, ((S.devices.get(S.device) || {}).interval || 5) * 3000);
  const base = y(lo).toFixed(1);
  let line = '', area = '', segStart = null, prev = null;
  const closeArea = () => { if (segStart !== null) area += `L${x(prev.t).toFixed(1)},${base}L${x(segStart).toFixed(1)},${base}Z`; };
  for (const d of data) {
    const px = x(d.t).toFixed(1), py = y(d.v).toFixed(1);
    if (!prev || d.t - prev.t > gap) {
      closeArea();
      line += `M${px},${py}`;
      area += `M${px},${py}`;
      segStart = d.t;
    } else {
      line += `L${px},${py}`;
      area += `L${px},${py}`;
    }
    prev = d;
  }
  closeArea();

  const xt = timeTicks(t0, t1, iw).filter((t) => x(t) >= m.l + 14 && x(t) <= W - 18);
  box.innerHTML = `
    <svg class="chart-svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" tabindex="0" role="img"
         aria-label="Biểu đồ ${esc(M.label)} theo thời gian. Dùng phím mũi tên trái, phải để xem từng điểm.">
      <g class="grid">${yt.slice(1).map((v) => `<line x1="${m.l}" x2="${W - m.r}" y1="${y(v).toFixed(1)}" y2="${y(v).toFixed(1)}"/>`).join('')}</g>
      <line class="base" x1="${m.l}" x2="${W - m.r}" y1="${base}" y2="${base}"/>
      <g>${yt.map((v) => `<text x="${m.l - 8}" y="${y(v).toFixed(1)}" dy="0.32em" text-anchor="end">${fmtTick(v)}</text>`).join('')}</g>
      <g>${xt.map((t) => `<text x="${x(t).toFixed(1)}" y="${H - 6}" text-anchor="middle">${fHM.format(t)}</text>`).join('')}</g>
      ${M.zero ? `<path class="area" d="${area}"/>` : ''}
      <path class="line" d="${line}"/>
      <line class="playhead" x1="${m.l}" x2="${m.l}" y1="${m.t}" y2="${H - m.b}"/>
      <line class="xhair" x1="0" x2="0" y1="${m.t}" y2="${H - m.b}" visibility="hidden"/>
      <circle class="hover-dot" r="4" cx="0" cy="0" visibility="hidden"/>
      <rect class="hit" x="${m.l - 6}" y="0" width="${iw + 12}" height="${H}"/>
    </svg>
    <div class="chart-tip" hidden></div>`;
  S.chart = { x, y, t0, t1, m, W, H, iw, data, M, idx: -1 };
  bindChart(box);
  updatePlayhead();
}

function bindChart(box) {
  const svg = $('svg', box), hit = $('.hit', svg), tip = $('.chart-tip', box);
  const xh = $('.xhair', svg), dot = $('.hover-dot', svg);
  const show = (i) => {
    const C = S.chart;
    if (!C || i < 0) return;
    C.idx = i;
    const d = C.data[i], px = C.x(d.t), py = C.y(d.v);
    xh.setAttribute('x1', px); xh.setAttribute('x2', px); xh.setAttribute('visibility', 'visible');
    dot.setAttribute('cx', px); dot.setAttribute('cy', py); dot.setAttribute('visibility', 'visible');
    const v = document.createElement('b');
    v.textContent = `${d.v.toFixed(C.M.dec)} ${C.M.unit}`;
    const k = document.createElement('span');
    k.className = 'tip-key';
    k.textContent = C.M.label;
    const tm = document.createElement('span');
    tm.className = 'tip-time';
    tm.textContent = fHMS.format(d.t);
    tip.replaceChildren(v, k, tm);
    tip.hidden = false;
    const scale = svg.getBoundingClientRect().width / C.W;
    const tw = tip.offsetWidth;
    let left = px * scale + 12;
    if (left + tw > box.clientWidth) left = px * scale - tw - 12;
    tip.style.left = `${Math.max(0, left)}px`;
    tip.style.top = `${Math.max(0, Math.min(py * scale - 30, C.H * scale - tip.offsetHeight))}px`;
  };
  const hide = () => {
    xh.setAttribute('visibility', 'hidden');
    dot.setAttribute('visibility', 'hidden');
    tip.hidden = true;
  };
  const indexAt = (clientX) => {
    const C = S.chart, r = svg.getBoundingClientRect();
    const px = (clientX - r.left) * (C.W / r.width);
    return nearestIndex(C.data, C.t0 + ((px - C.m.l) / C.iw) * (C.t1 - C.t0));
  };
  hit.addEventListener('pointermove', (e) => show(indexAt(e.clientX)));
  hit.addEventListener('pointerleave', hide);
  hit.addEventListener('click', (e) => { const i = indexAt(e.clientX); if (i >= 0) seek(S.chart.data[i].t); });
  svg.addEventListener('keydown', (e) => {
    const C = S.chart;
    if (!C || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
    e.preventDefault();
    let i = C.idx < 0 ? nearestIndex(C.data, S.play.t) : C.idx;
    if (e.key === 'ArrowLeft') i = Math.max(0, i - 1);
    else if (e.key === 'ArrowRight') i = Math.min(C.data.length - 1, i + 1);
    else if (e.key === 'Home') i = 0;
    else i = C.data.length - 1;
    show(i);
    seek(C.data[i].t);
  });
  svg.addEventListener('blur', hide);
}

function updatePlayhead() {
  const C = S.chart;
  if (!C) return;
  const ph = $('#chart .playhead');
  if (!ph) return;
  const px = Math.min(C.m.l + C.iw, Math.max(C.m.l, C.x(S.play.t))).toFixed(1);
  ph.setAttribute('x1', px);
  ph.setAttribute('x2', px);
}

/* ---------------- Phát lại hành trình ---------------- */
function posAt(t) {
  const f = S.trip.fixes;
  if (!f.length) return null;
  if (t <= f[0].ts) return { ...f[0], crs: f[1] ? bearing(f[0], f[1]) : f[0].crs || 0 };
  if (t >= f[f.length - 1].ts) return { ...f[f.length - 1] };
  let lo = 0, hi = f.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (f[mid].ts <= t) lo = mid; else hi = mid;
  }
  const a = f[lo], b = f[hi], k = (t - a.ts) / (b.ts - a.ts || 1);
  return {
    lat: a.lat + (b.lat - a.lat) * k,
    lng: a.lng + (b.lng - a.lng) * k,
    spd: (a.spd || 0) + ((b.spd || 0) - (a.spd || 0)) * k,
    crs: haversine(a, b) > 1 ? bearing(a, b) : a.crs || 0,
    ts: t,
  };
}
function updatePlayback() {
  const T = S.trip;
  if (!T) return;
  const pos = posAt(S.play.t);
  if (!pos) return;
  const ll = [pos.lat, pos.lng];
  playMarker.setLatLng(ll);
  setVehicle(playMarker, { moving: true, course: pos.crs, stale: false });
  const span = Math.max(1, T.info.end - T.info.start);
  $('#playSlider').value = Math.round(((S.play.t - T.info.start) / span) * 1000);
  $('#playTime').textContent = `${fHMS.format(S.play.t)} · ${Math.round(pos.spd || 0)} km/h`;
  updatePlayhead();
  if (S.play.on && map.hasLayer(historyLayer) && !map.getBounds().pad(-0.15).contains(ll)) map.panTo(ll, { animate: false });
}
function playFrame(ts) {
  const P = S.play;
  if (!P.on || !S.trip) return;
  if (P.last) P.t += (ts - P.last) * P.speed;
  P.last = ts;
  if (P.t >= S.trip.info.end) { P.t = S.trip.info.end; P.on = false; setPlayBtn(); }
  updatePlayback();
  if (P.on) P.raf = requestAnimationFrame(playFrame);
}
function togglePlay() {
  const P = S.play;
  if (!S.trip) return;
  if (P.on) { pausePlay(); return; }
  if (P.t >= S.trip.info.end) P.t = S.trip.info.start;
  P.on = true;
  P.last = 0;
  setPlayBtn();
  P.raf = requestAnimationFrame(playFrame);
}
function pausePlay() {
  S.play.on = false;
  cancelAnimationFrame(S.play.raf);
  setPlayBtn();
}
function seek(t) {
  if (!S.trip) return;
  S.play.t = Math.min(S.trip.info.end, Math.max(S.trip.info.start, t));
  updatePlayback();
}
function setPlayBtn() {
  const b = $('#playBtn');
  b.innerHTML = S.play.on ? ICON.pause : ICON.play;
  b.setAttribute('aria-label', S.play.on ? 'Tạm dừng' : 'Phát lại hành trình');
}

/* ============================ CẢNH BÁO ============================ */
function renderBadge() {
  const b = $('#alertBadge');
  b.hidden = !S.unseen;
  b.textContent = S.unseen > 99 ? '99+' : String(S.unseen);
}
function renderAlerts() {
  const ul = $('#alertList');
  $('#alertCount').textContent = S.events.length ? `${S.events.length} trong 7 ngày qua` : '';
  renderBadge();
  if (!S.device) { ul.innerHTML = ''; return; }
  if (!S.events.length) {
    ul.innerHTML = '<li class="empty-sm">Chưa có cảnh báo nào trong 7 ngày qua.</li>';
    return;
  }
  ul.innerHTML = S.events.slice(0, 300).map((e, i) => {
    return `<li><button class="alert-item ${e.ev}" type="button" data-i="${i}"${e.fix ? '' : ' aria-disabled="true"'}>
      <span class="a-icon">${ICON[e.ev]}</span>
      <span class="a-main">
        <span class="a-title">${evName(e.ev)}${isNum(e.evg) ? `<b>${e.evg.toFixed(1)} g</b>` : ''}</span>
        <span class="a-time">${fHMS.format(e.ts)} · ${fDMY.format(e.ts)}</span>
      </span>
      <span class="a-go">${e.fix ? 'Xem trên bản đồ' : 'Không có vị trí'}</span>
    </button></li>`;
  }).join('');
}
function drawAlertMarkers() {
  alertLayer.clearLayers();
  for (const e of S.events) {
    if (!e.fix) continue;
    e._marker = L.marker([e.lat, e.lng], { icon: alertIcon(e.ev), zIndexOffset: 500 }).bindPopup(alertPopup(e));
    alertLayer.addLayer(e._marker);
  }
}
function fitAlerts() {
  const pts = S.events.filter((e) => e.fix).map((e) => [e.lat, e.lng]);
  if (pts.length) map.fitBounds(L.latLngBounds(pts), { padding: [60, 60], maxZoom: 16 });
}
function focusAlert(e) {
  if (!e || !e.fix) return;
  setFollow(false);
  map.flyTo([e.lat, e.lng], 17, { duration: 0.8 });
  if (e._marker) setTimeout(() => e._marker.openPopup(), 850);
}

/* ============================ CÀI ĐẶT ============================ */
function renderSettings() {
  const dev = S.devices.get(S.device);
  $('#settingsForm').hidden = !dev;
  $('#infoCard').hidden = !dev;
  $('#settingsEmpty').hidden = !!dev;
  if (dev) {
    if (!S.settingsDirty) {
      $('#setName').value = dev.name || dev.id;
      $('#setInterval').value = dev.interval;
    }
    markChips();
    const ap = dev.devInterval, st = $('#intervalState');
    if (!isNum(ap)) {
      st.dataset.state = '';
      st.innerHTML = `${ICON.info}<span>Thiết bị chưa báo chu kỳ đang dùng.</span>`;
    } else if (ap === dev.interval) {
      st.dataset.state = 'ok';
      st.innerHTML = `${ICON.ok}<span>Thiết bị đang dùng chu kỳ <b>${ap} giây</b>.</span>`;
    } else {
      st.dataset.state = 'wait';
      st.innerHTML = `${ICON.clock}<span>Đang chờ thiết bị áp dụng – hiện vẫn dùng <b>${ap} giây</b>.</span>`;
    }
    $('#infoId').textContent = dev.id;
    $('#infoFw').textContent = dev.fw || '--';
    const nt = netText(dev);
    $('#infoRssi').textContent = !nt ? '--'
      : isNum(dev.rssi) ? `${nt} · ${dev.rssi} dBm (${rssiLabel(dev.rssi, dev.net)})` : nt;
    $('#infoSeen').textContent = dev.lastSeen ? `${fHMS.format(dev.lastSeen)} · ${fDMY.format(dev.lastSeen)}` : '--';
  }
  renderSms();
  if (Source.kind === 'firebase') {
    $('#connTitle').textContent = 'Firebase';
    $('#connHint').innerHTML = 'ESP32 gửi thẳng lên Firebase Realtime Database qua 4G (A7680C) hoặc WiFi. Trong code ESP32 để <code>USE_FIREBASE = true</code> và:';
    $('#lanUrls').innerHTML = `<code>FIREBASE_URL  = "${esc(CFG.firebaseUrl.replace(/\/+$/, ''))}"</code>` +
      `<code>FIREBASE_ROOT = "${esc(CFG.firebaseRoot)}"</code>`;
  } else {
    const info = Source.info;
    const urls = info && info.lanUrls && info.lanUrls.length ? info.lanUrls : [location.origin];
    $('#connTitle').textContent = 'Kết nối ESP32';
    $('#connHint').innerHTML = 'Trong code ESP32 để <code>USE_FIREBASE = false</code> và điền một trong các địa chỉ sau vào <code>SERVER_URL</code>. ESP32 và máy chạy server phải cùng mạng WiFi.';
    $('#lanUrls').innerHTML = urls.map((u) => `<code>${esc(u)}/api/upload</code>`).join('');
  }
  $('#soundChk').checked = S.sound;
}
function markChips() {
  const v = Number($('#setInterval').value);
  $$('#intervalChips button').forEach((b) => b.classList.toggle('on', Number(b.dataset.v) === v));
}
async function saveSettings(ev) {
  ev.preventDefault();
  if (!S.device) return;
  const interval = Math.round(Number($('#setInterval').value));
  if (!(interval >= 1 && interval <= 3600)) { toast('Chu kỳ phải từ 1 đến 3600 giây', 'error'); return; }
  const name = $('#setName').value.trim().slice(0, 40) || S.device;
  try {
    const updated = await Source.saveConfig(S.device, { name, interval });
    const cur = S.devices.get(S.device);
    S.devices.set(S.device, updated || { ...cur, name, interval });
    S.settingsDirty = false;
    renderDeviceSelect();
    renderSettings();
    toast('Đã lưu cài đặt. Thiết bị sẽ áp dụng ở lần gửi tiếp theo.', 'ok');
  } catch (e) {
    toast(`Không lưu được: ${esc(e.message)}`, 'error');
  }
}

/* ============================ TIN NHẮN SMS ============================ */
const SMS_WHY = {
  nomodem: 'Firmware đang để <code>NET_WIFI</code> nên không dùng module 4G, không nhắn SMS được.',
  module: 'Module 4G này không hỗ trợ gửi SMS.',
  nopass: 'Chưa đặt <code>WEB_PASSWORD</code> (từ 8 ký tự) trong code ESP32 nên web chưa đổi được số.',
};
const SMS_ERR = {
  noreg: 'module 4G chưa có sóng',
  module: 'module 4G không hỗ trợ gửi SMS',
  limit: 'đã hết số tin cho phép trong ngày (SMS_MAX_PER_DAY trong code ESP32)',
  timeout: 'module 4G không trả lời',
  error: 'module 4G báo lỗi khi gửi',
  badnum: 'số điện thoại không hợp lệ',
  expired: 'yêu cầu đã quá 10 phút nên thiết bị bỏ qua',
  nofix: 'thiết bị chưa có vị trí GPS nào',
};
const smsErr = (c) => (/^cms:/.test(c) ? `nhà mạng từ chối (${esc(c.slice(4))}). Kiểm tra SIM còn tiền và nhắn tin được không`
  : SMS_ERR[c] || 'không rõ lý do');
const dots = (m) => esc(String(m || '').replace(/\*/g, '•'));
const smsTime = (t) => `${fHMS.format(t)} · ${fDMY.format(t)}`;

/** "0912 345 678", "+84912345678" -> "+84912345678". Không phải số di động Việt Nam -> null. */
function normPhone(s) {
  const d = String(s).replace(/[\s.()-]/g, '').replace(/^\+?84/, '0');
  return /^0[35789]\d{8}$/.test(d) ? `+84${d.slice(1)}` : null;
}
function setState(el, kind, icon, html) {
  el.dataset.state = kind;
  el.innerHTML = `${icon}<span>${html}</span>`;
}
function renderSms() {
  const dev = S.devices.get(S.device), box = $('#smsBox');
  $('#smsPosBtn').hidden = !Source.saveSms;
  box.hidden = !dev || !Source.saveSms;      // server.py (chế độ local) không điều khiển được SMS
  if (box.hidden) return;
  const { cfg = null, alert = null, cmd = null } = dev.sms || {};

  // ---- Số nhận cảnh báo ----
  const w = S.smsWait;
  if (w && cfg && !!cfg.on === w.on && cfg.lv === w.lv && (!w.tail || String(cfg.to).endsWith(w.tail))) S.smsWait = null;
  if (cfg && !S.smsDirty && !S.smsWait) {    // đang sửa hoặc chờ thiết bị áp dụng thì giữ nguyên ô người dùng chọn
    $('#smsOn').checked = !!cfg.on;
    $('#smsLv').value = cfg.lv === 2 ? '2' : '1';
  }
  $('#smsTo').placeholder = cfg && cfg.to ? `Để trống để giữ số ${String(cfg.to).replace(/\*/g, '•')}` : '0912 345 678';
  const st = $('#smsState');
  if (!cfg) setState(st, '', ICON.info, 'Thiết bị chưa báo trạng thái SMS. Cần nạp firmware từ bản 1.4.');
  else if (SMS_WHY[cfg.why]) setState(st, 'bad', ICON.warn, SMS_WHY[cfg.why]);
  else if (S.smsWait) setState(st, 'wait', ICON.clock, 'Đã lưu, đang chờ thiết bị áp dụng…');
  else if (cfg.on && cfg.to) setState(st, 'ok', ICON.ok, `Đang bật: nhắn tới <b>${dots(cfg.to)}</b> khi có va chạm ${cfg.lv === 2 ? 'nhẹ hoặc mạnh' : 'mạnh'}.`);
  else setState(st, '', ICON.off, 'Đang tắt, có va chạm cũng không nhắn SMS.');

  const la = $('#smsLast');
  la.hidden = !alert || !isNum(alert.t);
  if (!la.hidden) {
    const what = `${evName(EV_KIND.get(alert.ev))}${isNum(alert.evg) ? ` ${alert.evg.toFixed(1)} g` : ''}`;
    if (alert.st === 'ok') setState(la, 'ok', ICON.ok, `Tin gần nhất: ${what}, nhắn tới ${dots(alert.to)} lúc ${smsTime(alert.t)}.`);
    else setState(la, 'bad', ICON.warn, `${what} lúc ${smsTime(alert.t)}: không nhắn được, ${smsErr(String(alert.err || ''))}.`);
  }

  // ---- Gửi link vị trí ----
  const ls = $('#locState');
  const p = S.locWait && S.locWait.dev === dev.id ? S.locWait : null;
  const mine = p && cmd && cmd.id === p.id;
  const waited = p ? Date.now() - p.at : 0;
  let busy = false;
  if (p && (!mine || cmd.st === 'send')) {
    busy = waited < 90000;
    if (waited > 660000) {
      S.locWait = null;
      setState(ls, 'bad', ICON.warn, 'Thiết bị không nhận yêu cầu trong 10 phút nên yêu cầu đã hết hạn.');
    } else if (mine) setState(ls, 'wait', ICON.clock, busy ? 'Thiết bị đang nhắn tin…' : 'Chưa nhận được kết quả từ thiết bị. Kiểm tra điện thoại nhận trước khi gửi lại.');
    else setState(ls, 'wait', ICON.clock, busy ? 'Đã gửi yêu cầu, đang chờ thiết bị (thường 15–40 giây)…'
      : 'Thiết bị chưa nhận yêu cầu, có thể đang ngoại tuyến. Có mạng lại trong 10 phút thì tin vẫn được nhắn.');
  } else if (cmd && isNum(cmd.t)) {
    if (cmd.st === 'ok') setState(ls, 'ok', ICON.ok, `Đã nhắn link vị trí tới <b>${dots(cmd.to)}</b> lúc ${smsTime(cmd.t)}.`);
    else setState(ls, 'bad', ICON.warn, `Lần gửi lúc ${smsTime(cmd.t)} không được: ${smsErr(String(cmd.err || ''))}.`);
    if (mine) {
      S.locWait = null;
      if (cmd.st === 'ok') toast('Thiết bị đã nhắn link vị trí', 'ok');
      else toast(`Không nhắn được vị trí: ${smsErr(String(cmd.err || ''))}`, 'error', 10000);
    }
  } else setState(ls, '', ICON.info, 'Thiết bị nhắn link Google Maps của vị trí mới nhất.');
  $('#locSend').disabled = busy;
}
/** Đọc ô nhập, sai thì báo và đưa con trỏ về ô đó. */
function readField(sel, parse, msg) {
  const el = $(sel), v = parse(el.value.trim());
  el.setAttribute('aria-invalid', String(!v));
  if (!v) { toast(msg, 'error'); el.focus(); }
  return v;
}
const readPass = () => readField('#smsPass', (v) => (/^[\w-]{8,40}$/.test(v) ? v : null),
  'Nhập mật khẩu thiết bị: WEB_PASSWORD trong code ESP32, 8–40 ký tự gồm chữ, số, - và _');

async function saveSms(ev) {
  ev.preventDefault();
  const dev = S.devices.get(S.device);
  if (!dev) return;
  const pass = readPass();
  if (!pass) return;
  const on = $('#smsOn').checked, lv = Number($('#smsLv').value);
  const saved = dev.sms && dev.sms.cfg && dev.sms.cfg.to;
  let to = null;
  $('#smsTo').setAttribute('aria-invalid', 'false');
  if ($('#smsTo').value.trim() || (on && !saved)) {
    to = readField('#smsTo', normPhone, 'Nhập số di động Việt Nam gồm 10 chữ số, ví dụ 0912 345 678');
    if (!to) return;
  }
  try {
    await Source.saveSms(dev.id, pass, to ? { on, lv, to } : { on, lv });
    S.smsDirty = false;
    S.smsWait = { on, lv, tail: to ? to.slice(-3) : null };
    $('#smsTo').value = '';
    renderSms();
    toast('Đã lưu cảnh báo SMS. Thiết bị áp dụng trong khoảng 15–30 giây.', 'ok');
  } catch (e) {
    toast(`Không lưu được: ${esc(e.message)}`, 'error', 10000);
  }
}
async function sendLocation(ev) {
  ev.preventDefault();
  const dev = S.devices.get(S.device);
  if (!dev) return;
  const pass = readPass();
  if (!pass) return;
  const to = readField('#locTo', normPhone, 'Nhập số di động Việt Nam gồm 10 chữ số, ví dụ 0912 345 678');
  if (!to) return;
  const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  $('#locSend').disabled = true;
  try {
    await Source.sendLocation(dev.id, pass, { id, to, at: { '.sv': 'timestamp' } });
    store.set('locTo', $('#locTo').value.trim());      // nhớ số trên trình duyệt này cho lần sau
    S.locWait = { dev: dev.id, id, at: Date.now() };
  } catch (e) {
    toast(`Không gửi được yêu cầu: ${esc(e.message)}`, 'error', 10000);
  }
  renderSms();
}

/* ============================ Thông báo nổi ============================ */
function toast(html, type = 'info', ms = 6000, onClick) {
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  const icon = type === 'alert' ? ICON.impact : type === 'ok' ? ICON.ok : type === 'error' ? ICON.warn : ICON.info;
  el.innerHTML = `${icon}<div class="t-body">${html}</div>`;
  $('#toasts').appendChild(el);
  requestAnimationFrame(() => el.classList.add('show'));
  const close = () => { el.classList.remove('show'); setTimeout(() => el.remove(), 300); };
  el.addEventListener('click', () => { if (onClick) onClick(); close(); });
  setTimeout(close, ms);
}
function alertToast(p, dev) {
  toast(`<b>${evName(p.ev)}</b><span>${esc(dev.name || dev.id)} · ${fHMS.format(p.ts)}${isNum(p.evg) ? ` · ${p.evg.toFixed(1)} g` : ''}</span>`,
    'alert', 10000, () => {
      if (dev.id !== S.device) { selectDevice(dev.id); return; }
      setTab('alerts');
      focusAlert(S.events.find((e) => e.ts === p.ts && e.ev === p.ev));
    });
  if (S.sound) beep();
}
let audioCtx = null;
document.addEventListener('pointerdown', () => {
  try {
    if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') audioCtx.resume();
  } catch { /* không hỗ trợ âm thanh */ }
}, { passive: true });
function beep() {
  if (!audioCtx || audioCtx.state !== 'running') return;
  [0, 0.32].forEach((delay) => {
    const o = audioCtx.createOscillator(), g = audioCtx.createGain();
    o.type = 'sine';
    o.frequency.value = 880;
    g.gain.setValueAtTime(0.0001, audioCtx.currentTime + delay);
    g.gain.exponentialRampToValueAtTime(0.15, audioCtx.currentTime + delay + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, audioCtx.currentTime + delay + 0.25);
    o.connect(g).connect(audioCtx.destination);
    o.start(audioCtx.currentTime + delay);
    o.stop(audioCtx.currentTime + delay + 0.26);
  });
}

/* ============================ Kết nối ============================ */
function setConn(ok) {
  const reconnected = ok && S.hadConnection && !S.connected;
  S.connected = ok;
  if (ok) { S.hadConnection = true; S.denied = false; }
  const b = $('#connBanner');
  if (S.denied) {
    b.textContent = isAppCheckError(S.denied)
      ? 'Firebase đang bắt buộc App Check nên từ chối mọi truy cập (Missing appcheck token). Vào Firebase Console → App Check → APIs → Realtime Database → Unenforce, đợi vài phút rồi tải lại trang.'
      : `Firebase từ chối đọc dữ liệu (Permission denied). Mở Firebase Console → Realtime Database → Rules, cho phép đọc nhánh "${CFG.firebaseRoot}" (xem README).`;
    b.hidden = false;
  } else {
    b.textContent = Source.kind === 'firebase'
      ? 'Mất kết nối tới Firebase – đang thử kết nối lại…'
      : 'Mất kết nối tới server – đang thử kết nối lại…';
    b.hidden = ok;
  }
  renderStatus();
  // server.py không gửi lại phần bị lỡ khi mất kết nối -> tải lại thiết bị đang xem
  if (reconnected && Source.kind === 'local' && S.device) selectDevice(S.device);
}

function tick() {
  renderStatus();
  if (S.locWait) renderSms();
  if (S.device && startOfDay(Date.now()) !== S.todayStart) { selectDevice(S.device); return; }  // sang ngày mới
  if (S.tripsStale && S.tab === 'history' && !S.trip && Date.now() - S.lastTripLoad > 15000) loadTrips();
}

/* ============================ Gắn sự kiện ============================ */
function bindUI() {
  $$('.tab-btn').forEach((b) => b.addEventListener('click', () => setTab(b.dataset.tab)));
  $('.tabs').addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    const tabs = $$('.tab-btn'), i = tabs.findIndex((b) => b.dataset.tab === S.tab);
    const next = tabs[(i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length];
    setTab(next.dataset.tab);
    next.focus();
  });
  $('#deviceSelect').addEventListener('change', (e) => selectDevice(e.target.value));

  $('#followChk').checked = S.follow;
  locateBtn.classList.toggle('on', S.follow);
  $('#followChk').addEventListener('change', (e) => setFollow(e.target.checked));
  $('#pathChk').checked = S.showPath;
  $('#pathChk').addEventListener('change', (e) => { S.showPath = e.target.checked; store.set('path', S.showPath); drawLivePath(); });
  $('#copyBtn').addEventListener('click', copyCoords);

  $('#dayPrev').addEventListener('click', () => setDay(addDays(S.day, -1)));
  $('#dayNext').addEventListener('click', () => setDay(addDays(S.day, 1)));
  $('#dayToday').addEventListener('click', () => setDay(Date.now()));
  $('#dayPick').addEventListener('change', (e) => {
    const [y, mo, d] = e.target.value.split('-').map(Number);
    if (y && mo && d) setDay(new Date(y, mo - 1, d).getTime());
  });
  $('#tripList').addEventListener('click', (e) => {
    const b = e.target.closest('.trip-item');
    if (b) openTrip(Number(b.dataset.i));
  });
  $('#tripBack').addEventListener('click', () => closeTrip(true));
  $('#metricSeg').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    S.metric = b.dataset.m;
    $$('#metricSeg button').forEach((x) => x.classList.toggle('on', x === b));
    drawChart();
  });
  $('#playBtn').addEventListener('click', togglePlay);
  $('#playSpeed').addEventListener('change', (e) => { S.play.speed = Number(e.target.value); });
  $('#playSlider').addEventListener('input', (e) => {
    if (!S.trip) return;
    seek(S.trip.info.start + (Number(e.target.value) / 1000) * (S.trip.info.end - S.trip.info.start));
  });
  $('#expCsv').addEventListener('click', () => exportTrip('csv'));
  $('#expGpx').addEventListener('click', () => exportTrip('gpx'));

  $('#alertList').addEventListener('click', (e) => {
    const b = e.target.closest('.alert-item');
    if (b) focusAlert(S.events[Number(b.dataset.i)]);
  });

  $('#settingsForm').addEventListener('submit', saveSettings);
  $('#setName').addEventListener('input', () => { S.settingsDirty = true; });
  $('#setInterval').addEventListener('input', () => { S.settingsDirty = true; markChips(); });
  $('#intervalChips').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    $('#setInterval').value = b.dataset.v;
    S.settingsDirty = true;
    markChips();
  });
  $('#soundChk').addEventListener('change', (e) => { S.sound = e.target.checked; store.set('sound', S.sound); });

  $('#smsForm').addEventListener('submit', saveSms);
  $('#smsForm').addEventListener('input', () => { S.smsDirty = true; });
  $('#locForm').addEventListener('submit', sendLocation);
  $('#locTo').value = store.get('locTo', '');
  $('#smsPosBtn').addEventListener('click', () => {
    setTab('settings');
    $('#locForm').scrollIntoView({ block: 'center' });
    $($('#smsPass').value ? '#locTo' : '#smsPass').focus();
  });

  let raf = 0;
  new ResizeObserver(() => {
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(() => { if (S.trip && !$('#tripDetail').hidden) drawChart(); });
  }).observe($('#chart'));
}

function init() {
  bindUI();
  setPlayBtn();
  setDay(Date.now(), false);
  setTab(store.get('tab', 'live'));
  renderAll();
  Source.start(UI);
  setInterval(tick, 1000);
}

init();
