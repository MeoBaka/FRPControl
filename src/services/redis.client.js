/**
 * Redis client TỐI GIẢN, zero-dependency (RESP2 qua node:net).
 *
 * Chỉ phục vụ tầng cache L2 tùy chọn — dùng đúng 4 lệnh: GET / SET (PX) / DEL / PING.
 * Cố ý KHÔNG thêm ioredis/redis vào dependency: L2 là tùy chọn (chỉ bật khi có REDIS_URL),
 * và dự án vốn tự viết client (http/net) để giữ tối giản. Muốn đổi sang ioredis sau này chỉ
 * việc thay module này — cache.service chỉ gọi { get, set, del, ping }.
 *
 * Triết lý: KHÔNG BAO GIỜ ném lỗi ra ngoài. Mọi lỗi kết nối/lệnh -> reject promise của lệnh đó;
 * cache.service bắt và tự xuống cấp về L1. Tự kết nối lại có backoff.
 */
import net from 'node:net';

/** Parse redis://[user:pass@]host:port[/db] (hoặc rediss:// cho TLS — chưa hỗ trợ, báo lỗi). */
function parseUrl(raw) {
  const u = new URL(raw);
  if (u.protocol !== 'redis:') throw new Error(`REDIS_URL chỉ hỗ trợ redis:// (nhận "${u.protocol}")`);
  const db = u.pathname && u.pathname !== '/' ? Number(u.pathname.slice(1)) : 0;
  return {
    host: u.hostname || '127.0.0.1',
    port: Number(u.port) || 6379,
    password: decodeURIComponent(u.password || ''),
    username: decodeURIComponent(u.username || ''),
    db: Number.isFinite(db) ? db : 0,
  };
}

/** Mã hóa 1 lệnh sang RESP: *N $len arg ... */
function encode(args) {
  let out = `*${args.length}\r\n`;
  for (const a of args) {
    const s = String(a);
    out += `$${Buffer.byteLength(s)}\r\n${s}\r\n`;
  }
  return Buffer.from(out, 'utf8');
}

/**
 * Parse 1 reply từ buffer bắt đầu ở offset.
 * Trả { value, next } nếu đủ dữ liệu; null nếu chưa đủ (chờ thêm chunk).
 * Chỉ xử lý các kiểu ta dùng: + (string), - (error), : (int), $ (bulk/null).
 */
function parseReply(buf, offset) {
  if (offset >= buf.length) return null;
  const type = buf[offset];
  const nl = buf.indexOf('\r\n', offset + 1, 'latin1');
  if (nl === -1) return null; // chưa nhận đủ dòng
  const line = buf.toString('utf8', offset + 1, nl);
  const after = nl + 2;

  if (type === 0x2b) return { value: line, next: after };                 // +OK
  if (type === 0x2d) return { value: new Error(line), next: after };      // -ERR ...
  if (type === 0x3a) return { value: Number(line), next: after };         // :123
  if (type === 0x24) {                                                    // $len bulk
    const len = Number(line);
    if (len === -1) return { value: null, next: after };                  // $-1 null
    const end = after + len;
    if (end + 2 > buf.length) return null;                                // chưa đủ payload + CRLF
    return { value: buf.toString('utf8', after, end), next: end + 2 };
  }
  // Kiểu khác (mảng *…) — ta không dùng; coi như lỗi để reject rõ ràng.
  return { value: new Error(`RESP reply không hỗ trợ: ${String.fromCharCode(type)}`), next: after };
}

/**
 * Tạo client. Trả { get, set, del, ping, close, isReady }.
 * @param {string} url REDIS_URL
 * @param {(msg:string)=>void} [log] hàm log (mặc định console.warn)
 */
export function createRedisClient(url, log = (m) => console.warn(m)) {
  const cfg = parseUrl(url);
  let sock = null;
  let ready = false;
  let buf = Buffer.alloc(0);
  const queue = [];          // FIFO {resolve, reject} — Redis trả lời theo đúng thứ tự gửi
  let connecting = false;
  let backoff = 500;
  let closed = false;

  function rejectAll(err) {
    while (queue.length) queue.shift().reject(err);
  }

  function onData(chunk) {
    buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
    let off = 0;
    for (;;) {
      const r = parseReply(buf, off);
      if (!r) break;
      off = r.next;
      const pending = queue.shift();
      if (pending) {
        if (r.value instanceof Error) pending.reject(r.value);
        else pending.resolve(r.value);
      }
    }
    buf = off > 0 ? buf.subarray(off) : buf;
  }

  function connect() {
    if (connecting || closed) return;
    connecting = true;
    const s = net.createConnection({ host: cfg.host, port: cfg.port });
    s.setNoDelay(true);
    s.on('connect', async () => {
      sock = s; connecting = false; backoff = 500;
      try {
        if (cfg.password) await raw(cfg.username ? ['AUTH', cfg.username, cfg.password] : ['AUTH', cfg.password]);
        if (cfg.db) await raw(['SELECT', String(cfg.db)]);
        ready = true;
        log(`[FRPControl] Cache L2: Redis đã kết nối ${cfg.host}:${cfg.port}${cfg.db ? ' db' + cfg.db : ''}.`);
      } catch (err) {
        log(`[FRPControl] Cache L2: Redis AUTH/SELECT lỗi — ${err.message}. Chỉ dùng cache L1.`);
        ready = false; s.destroy();
      }
    });
    s.on('data', onData);
    s.on('error', (err) => {
      if (ready) log(`[FRPControl] Cache L2: Redis lỗi kết nối — ${err.message}. Tạm dùng L1, sẽ thử lại.`);
      ready = false;
    });
    s.on('close', () => {
      ready = false; connecting = false; sock = null; buf = Buffer.alloc(0);
      rejectAll(new Error('redis: mất kết nối'));
      if (!closed) { const d = backoff; backoff = Math.min(backoff * 2, 30000); setTimeout(connect, d).unref?.(); }
    });
  }

  // Gửi lệnh thô (kể cả lúc chưa "ready", dùng cho AUTH/SELECT trong handshake).
  function raw(args) {
    return new Promise((resolve, reject) => {
      if (!sock || sock.destroyed) return reject(new Error('redis: chưa kết nối'));
      queue.push({ resolve, reject });
      sock.write(encode(args));
    });
  }
  // Lệnh thường: chỉ chạy khi ready, nếu không reject để cache.service xuống cấp L1.
  function cmd(args) {
    if (!ready) return Promise.reject(new Error('redis: chưa sẵn sàng'));
    return raw(args);
  }

  connect();

  return {
    isReady: () => ready,
    get: (key) => cmd(['GET', key]),
    set: (key, val, ttlMs) => (ttlMs > 0 ? cmd(['SET', key, val, 'PX', String(Math.round(ttlMs))]) : cmd(['SET', key, val])),
    // SET ... NX PX: chỉ đặt nếu key CHƯA có -> trả 'OK' (thắng) hoặc null (đã có ai giữ). Dùng làm khóa.
    setNX: (key, val, ttlMs) => cmd(['SET', key, val, 'NX', 'PX', String(Math.round(Math.max(1, ttlMs)))]),
    del: (key) => cmd(['DEL', key]),
    ping: () => cmd(['PING']),
    close: () => { closed = true; ready = false; sock?.destroy(); },
  };
}
