/**
 * Cache 2 tầng, tự xuống cấp mượt.
 *
 *   L1  — Map trong RAM, có TTL. LUÔN bật, 0 dependency, 0 port.
 *   L2  — Redis TÙY CHỌN (chỉ khi có biến môi trường REDIS_URL và kết nối được).
 *         Bất kỳ lỗi Redis nào -> bỏ qua L2, panel chạy y hệt bằng L1.
 *
 * Ngoài ra có SINGLEFLIGHT: nhiều request cùng key, cùng lúc, khi cache miss sẽ CHIA SẺ
 * đúng một lần chạy producer (chống "stampede" — quan trọng cho màn tải nhiều provider).
 *
 * Giá trị phải JSON-serializable (L2 lưu chuỗi JSON). L1 giữ nguyên object -> đọc L1 không tốn parse.
 */
import { createRedisClient } from './redis.client.js';
import { startEmbeddedRedis } from './redis.embedded.js';
import { getSettings } from './settings.service.js';

const l1 = new Map();            // key -> { val, exp(ms) }
const inflight = new Map();      // key -> Promise (singleflight)
let redis = null;
let l2Enabled = false;
let embedded = null;             // handle server nhúng (nếu tiến trình này đang host)
let l2Mode = 'off';              // 'off' | 'external' | 'embedded' — để hiển thị trong Configs
let l2Endpoint = '';             // endpoint đã che mật khẩu

// ---- Keep-warm (TÙY CHỌN, MẶC ĐỊNH TẮT — cấu hình trong web: System → Configs): giữ ấm cache
// cho instance vừa xem, để trang chỉ đọc cache. Đánh đổi: poll nền liên tục suốt cửa sổ nóng sau
// mỗi lần xem — sinh request đều đặn tới frps/frpc kể cả khi KHÔNG ai load lại (frontend không tự
// refresh). Cache + singleflight đã đủ chặn phép nhân theo user, nên chỉ bật khi lưu lượng cao.
const warm = new Map();
let warmTimer = null;
// Đọc cấu hình giữ ấm ĐỘNG từ settings (đổi trong web có hiệu lực ngay qua applyWarmSettings).
function warmCfg() {
  const s = getSettings();
  return {
    enabled: Boolean(s.cacheWarm),
    interval: Math.max(1000, (Number(s.cacheWarmIntervalSec) || 8) * 1000),
    window: Math.max(10000, (Number(s.cacheWarmWindowMin) || 3) * 60000),
    concurrency: Math.max(1, Number(s.cacheWarmConcurrency) || 6),
  };
}

/** Chạy worker theo lô có giới hạn đồng thời (dùng cho job giữ ấm). */
async function runLimited(items, limit, worker) {
  let i = 0;
  const lanes = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) { const idx = i++; await worker(items[idx]); }
  });
  await Promise.all(lanes);
}

/**
 * Khởi tạo L2 (gọi 1 lần lúc bootstrap). Ba chế độ:
 *   - REDIS_URL đặt sẵn            -> nối Redis ngoài đó.
 *   - REDIS_EMBEDDED=1 (không URL) -> Node TỰ dựng Redis nhúng trên REDIS_EMBEDDED_PORT (mặc định
 *                                     6379) rồi nối vào. Ai bind cổng trước thì host; sau -> client.
 *   - không gì cả                  -> chỉ L1.
 */
export async function initCache() {
  let url = process.env.REDIS_URL;
  let mode = url ? 'external' : 'off';

  if (!url && process.env.REDIS_EMBEDDED && process.env.REDIS_EMBEDDED !== '0') {
    const port = Number(process.env.REDIS_EMBEDDED_PORT) || 6379;
    mode = 'embedded';
    try {
      const res = await startEmbeddedRedis({ port });
      if (res.hosted) embedded = res;
      else console.log(`[FRPControl] Cache: cổng ${port} đã có Redis (${res.reason}) — nối vào dùng chung.`);
      url = `redis://127.0.0.1:${port}`;
    } catch (err) {
      console.warn(`[FRPControl] Cache: dựng Redis nhúng lỗi (${err.message}) — chỉ dùng L1.`);
    }
  }

  if (url) {
    try {
      redis = createRedisClient(url);
      l2Enabled = true;
      l2Mode = mode;
      l2Endpoint = url.replace(/:[^:@/]*@/, ':***@');
      console.log(`[FRPControl] Cache: L1 + L2 Redis (${l2Endpoint}). Tự xuống cấp L1 nếu Redis lỗi.`);
    } catch (err) {
      redis = null; l2Enabled = false; l2Mode = 'off';
      console.warn(`[FRPControl] Cache: REDIS_URL lỗi (${err.message}) — chỉ dùng L1.`);
    }
  } else {
    console.log('[FRPControl] Cache: L1 (in-process). L2 tắt (không REDIS_URL / REDIS_EMBEDDED).');
  }
  const w = warmCfg();
  if (w.enabled) {
    startWarmLoop();
    console.log(`[FRPControl] Cache: giữ ấm nền BẬT — mỗi ${w.interval / 1000}s (tối đa ${w.concurrency} đồng thời), cửa sổ nóng ${w.window / 60000} phút.`);
  } else {
    console.log('[FRPControl] Cache: giữ ấm nền TẮT — trang chỉ gọi frps/frpc khi thật sự load; cache + singleflight vẫn chặn phép nhân theo user. (Bật trong Configs)');
  }
}

/** Áp cấu hình giữ ấm sau khi đổi settings (bật/tắt/đổi chu kỳ có hiệu lực ngay, không cần restart). */
export function applyWarmSettings() {
  if (warmCfg().enabled) { if (!warmTimer) startWarmLoop(); }
  else if (warmTimer) { clearTimeout(warmTimer); warmTimer = null; warm.clear(); }
}

/** Đóng gọn khi tắt panel: dừng loop giữ ấm + client + server nhúng (nếu đang host). */
export function closeCache() {
  if (warmTimer) { clearTimeout(warmTimer); warmTimer = null; }
  try { redis?.close(); } catch { /* ignore */ }
  try { embedded?.close(); } catch { /* ignore */ }
}

/**
 * Đăng ký (hoặc "chạm") 1 key vào diện giữ ấm. producer PHẢI tự nạp lại nguồn (vd đọc lại instance
 * theo id) để nền poll bằng dữ liệu hiện tại và tự bỏ khi instance tắt/xóa (producer ném lỗi).
 */
export function keepWarm(key, producer, ttlMs) {
  if (!warmCfg().enabled) return; // tắt -> không giữ ấm, tránh poll nền
  const w = warm.get(key);
  if (w) { w.lastAccess = Date.now(); w.producer = producer; w.ttlMs = ttlMs; }
  else warm.set(key, { producer, ttlMs, lastAccess: Date.now() });
}

/** Khóa chống poll TRÙNG giữa nhiều panel: chỉ 1 panel làm mới mỗi key mỗi vòng (qua Redis SET NX).
 *  Không có L2 (đơn tiến trình) -> luôn thắng. Redis lỗi -> fail-open (cứ làm, L1 vẫn đúng). */
async function tryWarmLock(key, ttlMs) {
  if (!l2Enabled || !redis?.isReady()) return true;
  try { return (await redis.setNX(`warmlock:${key}`, '1', ttlMs)) != null; }
  catch { return true; }
}

async function warmTick(cfg) {
  const t = Date.now();
  for (const [k, w] of warm) if (t - w.lastAccess > cfg.window) warm.delete(k); // rớt key nguội
  const due = [...warm.entries()];
  if (!due.length) return;
  await runLimited(due, cfg.concurrency, async ([key, w]) => {
    if (!(await tryWarmLock(key, cfg.interval))) return; // panel khác đang lo key này
    try {
      const val = await w.producer();
      l1Set(key, val, w.ttlMs);
      l2Set(key, val, w.ttlMs);
    } catch {
      warm.delete(key); // instance chết/xóa/tắt -> ngừng giữ ấm, để cache tự hết hạn
    }
  });
}

function startWarmLoop() {
  if (warmTimer) return;
  const loop = async () => {
    const cfg = warmCfg();
    if (!cfg.enabled) { warmTimer = null; warm.clear(); return; } // bị tắt giữa chừng -> dừng hẳn
    try { await warmTick(cfg); } catch { /* ignore */ }
    warmTimer = setTimeout(loop, cfg.interval);
    warmTimer.unref?.();
  };
  warmTimer = setTimeout(loop, warmCfg().interval);
  warmTimer.unref?.();
}

const now = () => Date.now();

function l1Get(key) {
  const e = l1.get(key);
  if (!e) return undefined;
  if (e.exp <= now()) { l1.delete(key); return undefined; }
  return e.val;
}
function l1Set(key, val, ttlMs) {
  l1.set(key, { val, exp: now() + ttlMs });
}

/** Đọc L2 (Redis). Trả object đã parse, hoặc undefined nếu miss/lỗi/không bật. */
async function l2Get(key) {
  if (!l2Enabled || !redis?.isReady()) return undefined;
  try {
    const raw = await redis.get(key);
    if (raw == null) return undefined;
    return JSON.parse(raw);
  } catch { return undefined; } // lỗi Redis -> coi như miss
}
/** Ghi L2 (fire-and-forget) — không chặn, không ném. */
function l2Set(key, val, ttlMs) {
  if (!l2Enabled || !redis?.isReady()) return;
  try { redis.set(key, JSON.stringify(val), ttlMs).catch(() => {}); } catch { /* ignore */ }
}

/**
 * Lấy theo cache; miss thì chạy producer() rồi ghi cả 2 tầng.
 * @param {string} key
 * @param {number} ttlMs
 * @param {() => Promise<any>} producer
 * @param {{fresh?: boolean}} [opts] fresh=true -> bỏ qua đọc cache, luôn chạy producer (vẫn ghi lại).
 */
export async function getCached(key, ttlMs, producer, opts = {}) {
  if (!opts.fresh) {
    const hit = l1Get(key);
    if (hit !== undefined) return hit;
    const l2 = await l2Get(key);
    if (l2 !== undefined) { l1Set(key, l2, ttlMs); return l2; }
    const flying = inflight.get(key);
    if (flying) return flying; // đã có người chạy producer cho key này -> chờ chung
  }

  const p = (async () => {
    const val = await producer();
    l1Set(key, val, ttlMs);
    l2Set(key, val, ttlMs);
    return val;
  })();
  inflight.set(key, p);
  try { return await p; }
  finally { inflight.delete(key); }
}

/** Xóa 1 key ở cả 2 tầng (dùng khi dữ liệu thay đổi — vd sửa/tắt/xóa instance). */
export async function invalidate(key) {
  l1.delete(key);
  if (l2Enabled && redis?.isReady()) { try { await redis.del(key); } catch { /* ignore */ } }
}

/** Xóa mọi key có tiền tố (chỉ L1 — L2 để TTL tự hết, tránh SCAN nặng). */
export function invalidatePrefixL1(prefix) {
  for (const k of l1.keys()) if (k.startsWith(prefix)) l1.delete(k);
}

export function cacheStats() {
  return {
    l1Size: l1.size,
    l2Enabled,
    l2Ready: Boolean(l2Enabled && redis?.isReady()),
    l2Mode,                         // 'off' | 'external' | 'embedded'
    l2Endpoint,                     // đã che mật khẩu
    l2Hosting: Boolean(embedded),   // tiến trình này có đang HOST Redis nhúng không
    warmEnabled: warmCfg().enabled,
    warmCount: warm.size,
  };
}
