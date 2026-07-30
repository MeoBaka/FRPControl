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

const l1 = new Map();            // key -> { val, exp(ms) }
const inflight = new Map();      // key -> Promise (singleflight)
let redis = null;
let l2Enabled = false;
let embedded = null;             // handle server nhúng (nếu tiến trình này đang host)
let l2Mode = 'off';              // 'off' | 'external' | 'embedded' — để hiển thị trong Configs
let l2Endpoint = '';             // endpoint đã che mật khẩu

// ---- Keep-warm: giữ ấm cache cho instance VỪA ĐƯỢC XEM, để trang chỉ đọc cache (0 upstream) ----
// key -> { producer, ttlMs, lastAccess }. Job nền làm mới các key còn "nóng"; key nguội tự rớt.
const warm = new Map();
const WARM_WINDOW_MS = Number(process.env.WARM_WINDOW_MS) || 180000;   // xem trong 3 phút = còn nóng
const WARM_INTERVAL_MS = Number(process.env.WARM_INTERVAL_MS) || 8000; // chu kỳ làm mới (< TTL để không nguội)
const WARM_CONCURRENCY = Number(process.env.WARM_CONCURRENCY) || 6;    // tối đa N upstream đồng thời/vòng
let warmTimer = null;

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
  startWarmLoop();
  console.log(`[FRPControl] Cache: giữ ấm nền mỗi ${WARM_INTERVAL_MS / 1000}s (tối đa ${WARM_CONCURRENCY} đồng thời), cửa sổ nóng ${WARM_WINDOW_MS / 60000} phút.`);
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
  const w = warm.get(key);
  if (w) { w.lastAccess = Date.now(); w.producer = producer; w.ttlMs = ttlMs; }
  else warm.set(key, { producer, ttlMs, lastAccess: Date.now() });
}

/** Khóa chống poll TRÙNG giữa nhiều panel: chỉ 1 panel làm mới mỗi key mỗi vòng (qua Redis SET NX).
 *  Không có L2 (đơn tiến trình) -> luôn thắng. Redis lỗi -> fail-open (cứ làm, L1 vẫn đúng). */
async function tryWarmLock(key) {
  if (!l2Enabled || !redis?.isReady()) return true;
  try { return (await redis.setNX(`warmlock:${key}`, '1', WARM_INTERVAL_MS)) != null; }
  catch { return true; }
}

async function warmTick() {
  const t = Date.now();
  for (const [k, w] of warm) if (t - w.lastAccess > WARM_WINDOW_MS) warm.delete(k); // rớt key nguội
  const due = [...warm.entries()];
  if (!due.length) return;
  await runLimited(due, WARM_CONCURRENCY, async ([key, w]) => {
    if (!(await tryWarmLock(key))) return; // panel khác đang lo key này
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
    try { await warmTick(); } catch { /* ignore */ }
    warmTimer = setTimeout(loop, WARM_INTERVAL_MS);
    warmTimer.unref?.();
  };
  warmTimer = setTimeout(loop, WARM_INTERVAL_MS);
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
    warmCount: warm.size,
  };
}
