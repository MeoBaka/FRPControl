/**
 * Sync Firewall: đẩy whitelist của FRPControl (mục thêm tay + IP gốc FRPS/FRPC) thành rule ALLOW trong
 * firewall native của từng frps (FRPCustom).
 *
 * frps xét rule theo thứ tự, khớp đầu tiên thắng -> các rule allow này đặt ĐẦU danh sách, đúng nghĩa
 * whitelist "luôn cho qua". Rule do FRPControl quản lý nhận diện bằng id tiền tố "fcwl-"; rule khác của
 * frps giữ nguyên thứ tự và nội dung. Mỗi lần sync, tập rule "fcwl-" được thay bằng whitelist hiện tại
 * (IP đã gỡ khỏi whitelist -> rule bị gỡ khỏi frps).
 *
 * PUT /api/firewall của frps thay TOÀN BỘ cấu hình -> luôn đọc snapshot mới nhất, chỉ đổi `rules`, gửi lại
 * mọi field khác nguyên vẹn (provider + API key, công tắc port, field của bản frps cũ…).
 *
 * Tự Sync (cài đặt firewallAutoSyncFrps, mặc định BẬT): mọi frps hỗ trợ firewall được đẩy tự động mỗi 5 phút
 * (ngay sau lượt cập nhật IP gốc) và 5 giây sau khi whitelist đổi. TẮT -> chỉ Sync khi bấm nút.
 */
import * as storage from './storage.service.js';
import * as frps from './frps.service.js';
import * as bl from './blacklist.service.js';
import { canCap } from './access.service.js';
import { getSettings } from './settings.service.js';

export const MANAGED_PREFIX = 'fcwl-';
const NOTE_MAX = 160;

let lastRun = null; // { at, reason, results }
let running = null;
let resyncTimer = null;

export const isManaged = (r) => typeof r?.id === 'string' && r.id.startsWith(MANAGED_PREFIX);
export const ruleId = (input) => MANAGED_PREFIX + String(input).toLowerCase().replace(/[^0-9a-z]+/g, '-');
const anyPort = (p) => { const s = String(p ?? '').trim().toLowerCase(); return s === '' || s === '*' || s === 'all'; };

/** Whitelist hiện tại -> rule allow (gộp mục tay + IP gốc trùng input thành 1 rule). */
export function buildManagedRules() {
  const byInput = new Map();
  for (const w of bl.listWhitelist()) {
    const part = w.auto ? `IP gốc: ${w.reason || w.autoKind}` : (w.reason || 'thêm tay');
    const cur = byInput.get(w.input);
    if (cur) cur.parts.push(part); else byInput.set(w.input, { parts: [part] });
  }
  return [...byInput].map(([input, { parts }]) => ({
    id: ruleId(input), action: 'allow', cidr: input, port: '',
    note: `FRPControl whitelist · ${parts.join(' · ')}`.slice(0, NOTE_MAX),
  }));
}

/**
 * Ghép rule: [rule fcwl mới..., rule khác giữ nguyên]. Bỏ qua IP mà frps đã có rule allow của chính người
 * dùng (mọi port, vĩnh viễn) — khỏi trùng. Trả { rules, added, removed, kept, managed }.
 */
export function planRules(currentRules, managed) {
  const cur = Array.isArray(currentRules) ? currentRules : [];
  const others = cur.filter((r) => !isManaged(r));
  const userAllows = new Set(others.filter((r) => r.action === 'allow' && anyPort(r.port) && !r.expiresAt && !r.proxy && !r.user)
    .map((r) => String(r.cidr || '').trim()));
  const want = managed.filter((m) => !userAllows.has(m.cidr));
  const oldSet = new Set(cur.filter(isManaged).map((r) => r.cidr));
  const newSet = new Set(want.map((r) => r.cidr));
  return {
    rules: [...want, ...others],
    added: [...newSet].filter((c) => !oldSet.has(c)),
    removed: [...oldSet].filter((c) => !newSet.has(c)),
    kept: others.length,
    managed: want.length,
  };
}

const sameRules = (a, b) => JSON.stringify(a.map((r) => [r.id, r.action, r.cidr, r.port || '', r.note || '', r.expiresAt || 0]))
  === JSON.stringify(b.map((r) => [r.id, r.action, r.cidr, r.port || '', r.note || '', r.expiresAt || 0]));

/** Sync 1 frps. */
async function syncOne(meta, managed) {
  const base = { id: meta.id, name: meta.name };
  let inst;
  try { inst = await storage.getInstanceWithSecret(meta.id); } catch (err) { return { ...base, status: 'error', error: err.message }; }
  let snap;
  try { snap = await frps.getFirewall(inst); }
  catch (err) {
    if (err && err.upstreamStatus === 404) return { ...base, status: 'unsupported', error: 'frps không có firewall native (không phải FRPCustom).' };
    return { ...base, status: 'error', error: err.message };
  }
  if (!snap || typeof snap !== 'object' || !('rules' in snap || 'default' in snap)) {
    return { ...base, status: 'unsupported', error: 'Phản hồi /api/firewall không đúng định dạng.' };
  }
  const cur = Array.isArray(snap.rules) ? snap.rules : [];
  const plan = planRules(cur, managed);
  const info = { ...base, firewallEnabled: Boolean(snap.enabled), added: plan.added, removed: plan.removed, managed: plan.managed, kept: plan.kept };
  if (sameRules(cur, plan.rules)) return { ...info, status: 'unchanged' };
  try { await frps.putFirewall(inst, { ...snap, rules: plan.rules }); }
  catch (err) { return { ...info, status: 'error', error: err.message }; }
  return { ...info, status: 'synced' };
}

/**
 * Sync tới mọi frps đang bật. auth: người bấm (lọc theo quyền sửa provider); null = hệ thống (tự động).
 * Trả { at, reason, total, results: [...] }.
 */
export async function syncAll({ auth = null, reason = 'manual' } = {}) {
  if (running) await running.catch(() => {});
  running = (async () => {
    const managed = buildManagedRules();
    const metas = (await storage.listInstances()).filter((m) => m.role === 'frps' && m.enabled !== false);
    const results = await Promise.all(metas.map((m) => {
      if (auth && !canCap(auth, m, 'providers.update', 'update')) return { id: m.id, name: m.name, status: 'forbidden', error: 'Không có quyền sửa Provider này.' };
      return syncOne(m, managed);
    }));
    const run = { at: new Date().toISOString(), reason, total: managed.length, results };
    const touched = results.filter((r) => r.status === 'synced');
    lastRun = run;
    if (touched.length) {
      console.log(`[FRPControl] Sync Firewall (${reason}): ${touched.map((r) => `${r.name} +${r.added.length}/-${r.removed.length}`).join(', ')}`);
    }
    return run;
  })();
  try { return await running; } finally { running = null; }
}

export const autoEnabled = () => getSettings().firewallAutoSyncFrps !== false;
export function getStatus() { return { auto: autoEnabled(), last: lastRun }; }

/** Lượt tự động (chỉ khi bật Tự Sync). Trả kết quả, hoặc null nếu đang tắt. */
export async function autoSync(reason) {
  if (!autoEnabled()) return null;
  return syncAll({ reason });
}

/** Whitelist vừa đổi (thêm/xóa tay) -> 5 s sau tự Sync (gộp nhiều thay đổi liền nhau). */
export function scheduleResync(reason = 'whitelist-change') {
  if (!autoEnabled()) return;
  clearTimeout(resyncTimer);
  resyncTimer = setTimeout(() => { autoSync(reason).catch(() => {}); }, 5000);
  resyncTimer.unref?.();
}
