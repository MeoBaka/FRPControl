/**
 * Auto-whitelist IPv4 THẬT của FRPS/FRPC đang quản lý — tránh firewall chặn oan.
 *
 * Vì sao: frps (FRPCustom) hỏi FRPControl qua /api/fw/check trước khi cho kết nối vào proxy (và tùy
 * chọn cổng control / dashboard). IP mạng nhà (FPT động…) hay lọt vào blocklist công khai -> frps có
 * thể chặn chính frpc của mình, chặn FRPControl gọi API frps, hoặc chặn mình khi vào proxy từ mạng nhà.
 *
 * Nguồn IP (KHÔNG tin baseUrl mù quáng):
 *  - FRPC : clientIP của mọi client ĐANG ONLINE trên các frps đang quản lý (frps thấy IP thật khi frpc
 *           nối vào; client đã qua token của mình = của mình, kể cả Node chưa thêm vào panel).
 *  - FRPS : serverAddr trong config frpc (địa chỉ frpc THỰC SỰ dùng -> đúng), phân giải DNS ra IPv4;
 *           host trong baseUrl của Provider nếu là IPv4 công khai / tên miền phân giải được;
 *           IP thật của frps khi nó gọi /api/fw bằng API key — địa chỉ socket TCP (không giả được), chỉ có
 *           khi frps nối thẳng tới FRPControl; đi qua tunnel/reverse-proxy thì là IP nội bộ -> tự bỏ qua.
 * Chỉ lấy IPv4 công khai (bỏ LAN, loopback, CGNAT, IPv6).
 *
 * Lưu vào whitelist dạng "IP gốc" (chỉ đọc với người dùng — không thêm/sửa/xóa tay được). Tự cập nhật mỗi
 * 5 phút: IP mới thêm ngay; IP không còn thấy quá 1 giờ thì gỡ (chống chập chờn khi frps khởi động lại).
 * Bấm "Cập nhật IP gốc" thì gỡ IP cũ NGAY. Lần nào có frps lỗi thì KHÔNG gỡ gì (an toàn khi mất kết nối).
 * Mục thêm tay không bao giờ bị động tới. Sau mỗi lượt, đẩy tiếp sang firewall các frps đã từng Sync.
 */
import dns from 'node:dns';
import net from 'node:net';
import * as storage from './storage.service.js';
import * as frps from './frps.service.js';
import * as frpc from './frpc.service.js';
import * as bl from './blacklist.service.js';
import { getSettings } from './settings.service.js';
import { getCached } from './cache.service.js';
import { hostOf } from './frpcVersion.service.js';
import * as frpsSync from './frpsFirewallSync.service.js';

export const SYNC_INTERVAL_MS = 5 * 60 * 1000;
export const GRACE_MS = 60 * 60 * 1000;

const fwCallers = new Map(); // ip -> { keyName, lastSeen } (frps/dịch vụ gọi /api/fw bằng key)
let timer = null;
let running = false;
let status = { enabled: true, lastRunAt: null, durationMs: 0, result: null, errors: [], targets: [], nextRunAt: null };

/** "::ffff:1.2.3.4" -> "1.2.3.4"; bỏ cổng "1.2.3.4:5678". */
export function normIp(ip) {
  let s = String(ip || '').trim();
  if (s.startsWith('::ffff:')) s = s.slice(7);
  const m = s.match(/^(\d{1,3}(?:\.\d{1,3}){3}):\d+$/);
  return m ? m[1] : s;
}

/** IPv4 công khai (loại private, loopback, link-local, CGNAT, multicast, dành riêng). */
export function isPublicV4(ip) {
  if (!net.isIPv4(ip)) return false;
  const [a, b] = ip.split('.').map(Number);
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 168) return false;
  if (a === 100 && b >= 64 && b <= 127) return false; // CGNAT
  if (a === 192 && b === 0) return false;
  if (a === 198 && (b === 18 || b === 19)) return false;
  return true;
}

/** Ghi nhận IP thật của bên gọi Firewall API (frps hỏi danh tiếng) — gọi từ apiKeyAuth. */
export function noteFirewallApiCaller(ip, keyName) {
  const v = normIp(ip);
  if (isPublicV4(v)) fwCallers.set(v, { keyName: String(keyName || ''), lastSeen: Date.now() });
}

async function resolveV4(host) {
  const h = String(host || '').trim().replace(/^\[|\]$/g, '');
  if (!h) return [];
  if (net.isIPv4(h)) return [h];
  if (net.isIPv6(h)) return [];
  try { return await dns.promises.resolve4(h); } catch { /* lùi về lookup (hosts file / mDNS) */ }
  try { return (await dns.promises.lookup(h, { family: 4, all: true })).map((x) => x.address); } catch { return []; }
}

/** Gom IPv4 thật cần whitelist. Trả { targets: Map<ip,{kind,labels}>, errors, providerErrors }. */
export async function collectTargets() {
  const targets = new Map();
  const errors = [];
  let providerErrors = 0;
  const add = (rawIp, kind, label) => {
    const ip = normIp(rawIp);
    if (!isPublicV4(ip)) return;
    const t = targets.get(ip) || { kind, labels: [] };
    if (t.kind !== kind && !t.kind.includes(kind)) t.kind = 'frps+frpc';
    if (!t.labels.includes(label)) t.labels.push(label);
    targets.set(ip, t);
  };
  const metas = await storage.listInstances();
  const providers = metas.filter((m) => m.role === 'frps' && m.enabled !== false);
  const nodes = metas.filter((m) => m.role === 'frpc' && m.enabled !== false);

  await Promise.all(providers.map(async (m) => {
    for (const ip of await resolveV4(hostOf(m.baseUrl))) add(ip, 'frps', `FRPS ${m.name} (baseUrl)`);
    try {
      const inst = await storage.getInstanceWithSecret(m.id);
      // fresh: luôn hỏi frps thật (cache có thể đang giữ dữ liệu cũ / che mất frps đã chết) — vẫn ghi lại cache.
      const clients = await getCached(`clients:${m.id}`, 10000, () => frps.getClients(inst), { fresh: true });
      for (const c of (Array.isArray(clients) ? clients : [])) {
        const online = c.online === true || (c.status && c.status.phase === 'online');
        if (online && c.clientIP) add(c.clientIP, 'frpc', `FRPC ${c.hostname || c.clientID || c.runID || '?'} (qua ${m.name})`);
      }
    } catch (err) { providerErrors += 1; errors.push({ instance: m.name, role: 'frps', error: err.message }); }
  }));

  await Promise.all(nodes.map(async (m) => {
    try {
      const inst = await storage.getInstanceWithSecret(m.id);
      const id = await getCached(`frpcid:${m.id}`, 60000, () => frpc.getIdentity(inst), { fresh: true });
      for (const ip of await resolveV4(id.serverAddr)) add(ip, 'frps', `FRPS ${id.serverAddr} (serverAddr của Node ${m.name})`);
    } catch (err) { errors.push({ instance: m.name, role: 'frpc', error: err.message }); }
  }));

  const now = Date.now();
  for (const [ip, v] of fwCallers) {
    if (now - v.lastSeen <= GRACE_MS) add(ip, 'frps', `gọi Firewall API bằng key "${v.keyName}"`);
    else fwCallers.delete(ip);
  }
  return { targets, errors, providerErrors };
}

/** Chạy 1 lần đồng bộ. reason: 'schedule' | 'manual' | 'startup'. */
export async function syncNow(reason = 'manual') {
  if (running) return status;
  running = true;
  const t0 = Date.now();
  try {
    const { targets, errors, providerErrors } = await collectTargets();
    // Có frps lỗi -> không gỡ mục nào lần này (frpc của frps đó vẫn đang được bảo vệ).
    // Bấm tay "Cập nhật IP gốc" = lấy đúng hiện trạng -> IP cũ gỡ ngay (không chờ 1 giờ).
    const result = bl.syncAutoWhitelist(targets, { graceMs: reason === 'manual' ? 0 : GRACE_MS, allowRemove: providerErrors === 0 });
    status = {
      enabled: getSettings().firewallAutoWhitelist !== false,
      lastRunAt: new Date(t0).toISOString(), durationMs: Date.now() - t0, reason,
      result: { ...result, removalSkipped: providerErrors > 0 },
      errors,
      targets: [...targets].map(([ip, t]) => ({ ip, kind: t.kind, labels: t.labels })),
      nextRunAt: timer ? new Date(Date.now() + SYNC_INTERVAL_MS).toISOString() : null,
    };
    if (result.added.length || result.removed.length) {
      console.log(`[FRPControl] Auto-whitelist: +${result.added.length} (${result.added.join(', ') || '-'}) · -${result.removed.length} (${result.removed.join(', ') || '-'})`);
    }
    // Tự Sync Firewall sang frps (nếu bật) — đẩy IP gốc mới ngay, và tự sửa nếu ai đó lưu đè cấu hình cũ.
    status.frps = await frpsSync.autoSync(`ip-goc-${reason}`).catch((err) => ({ error: err.message }));
  } catch (err) {
    status = { ...status, lastRunAt: new Date(t0).toISOString(), durationMs: Date.now() - t0, reason, errors: [{ instance: '-', role: '-', error: err.message }] };
  } finally { running = false; }
  return status;
}

export function getStatus() {
  return { ...status, enabled: getSettings().firewallAutoWhitelist !== false, running, intervalMs: SYNC_INTERVAL_MS, graceMs: GRACE_MS };
}

/** Lịch nền: lần đầu sau 15 s, rồi mỗi 5 phút. Cập nhật IP gốc (nếu bật) rồi Tự Sync Firewall (nếu bật). */
export function startAutoWhitelist() {
  if (timer) return;
  const tick = (reason) => {
    if (getSettings().firewallAutoWhitelist !== false) syncNow(reason).catch(() => {}); // đã gồm Tự Sync ở cuối
    else frpsSync.autoSync(reason).catch(() => {});
  };
  setTimeout(() => tick('startup'), 15000).unref?.();
  timer = setInterval(() => tick('schedule'), SYNC_INTERVAL_MS);
  timer.unref?.();
}
