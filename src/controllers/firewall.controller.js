import * as bl from '../services/blacklist.service.js';
import * as keys from '../services/firewallKeys.service.js';
import { getSettings } from '../services/settings.service.js';
import * as autoWl from '../services/autoWhitelist.service.js';
import * as frpsSync from '../services/frpsFirewallSync.service.js';

const MAX_BATCH = 10000;

/** Thu thập danh sách IP cần check từ query (?ip=) hoặc body {ips:[]}. */
function collectIps(req) {
  const out = [];
  const q = req.query.ip;
  if (Array.isArray(q)) out.push(...q);
  else if (q) out.push(q);
  if (Array.isArray(req.body?.ips)) out.push(...req.body.ips);
  else if (req.body?.ip) out.push(req.body.ip);
  return out.map((x) => String(x).trim()).filter(Boolean);
}

/** Tra cứu (dùng chung panel + public). */
export function check(req, res) {
  const ips = collectIps(req);
  if (!ips.length) return res.status(400).json({ error: 'Thiếu IP. Dùng ?ip=1.2.3.4 hoặc body {"ips":["..."]}.' });
  if (ips.length > MAX_BATCH) return res.status(413).json({ error: `Tối đa ${MAX_BATCH} IP mỗi request.` });
  // reason: lý do (whitelist/custom) hoặc nhãn cuối dòng trong list nguồn; source: 'whitelist' | 'custom' | 'list' | ''
  // whitelisted=true -> IP được cho qua dù nằm trong blacklist (overridden = mục chặn đáng lẽ áp dụng).
  const results = ips.map((ip) => {
    const r = bl.lookup(ip);
    return { ip, blacklisted: r.blacklisted, reason: r.reason, source: r.source, whitelisted: r.whitelisted, overridden: r.overridden };
  });
  res.json({
    ready: bl.isLoaded(),
    count: results.length,
    blacklisted: results.filter((r) => r.blacklisted).length,
    whitelisted: results.filter((r) => r.whitelisted).length,
    results,
  });
}

// ---------------- Panel (session + quyền) ----------------
export function stats(req, res) {
  const s = getSettings();
  res.json({
    ...bl.stats(),
    enabled: s.firewallEnabled,
    apiEnabled: s.firewallApiEnabled,
    mode: s.firewallMode,
    autoUpdate: s.firewallAutoUpdate,
    keyCount: keys.listKeys().length,
  });
}

export async function refresh(req, res) {
  try {
    const meta = await bl.refresh('thủ công (UI)');
    res.json({ ok: true, meta });
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
}

export function listKeys(req, res) { res.json({ keys: keys.listKeys() }); }

export function createKey(req, res) {
  const created = keys.createKey(req.body?.name, req.body?.canAdd);
  req._auditDetail = `tạo API key firewall "${created.name}"${created.canAdd ? ' (được thêm IP chặn)' : ''}`;
  res.status(201).json({ key: created }); // raw hiện 1 lần
}

export function updateKey(req, res) {
  const rec = keys.updateKey(req.params.id, { canAdd: req.body?.canAdd, name: req.body?.name });
  if (!rec) return res.status(404).json({ error: 'Không tìm thấy API key.' });
  req._auditDetail = `sửa API key firewall "${rec.name}" (thêm IP chặn: ${rec.canAdd ? 'bật' : 'tắt'})`;
  res.json({ key: rec });
}

export function deleteKey(req, res) {
  const ok = keys.deleteKey(req.params.id);
  if (!ok) return res.status(404).json({ error: 'Không tìm thấy API key.' });
  res.json({ deleted: true });
}

// ---------------- Custom block (chặn thủ công) ----------------
function addBlockWith(req, res, by) {
  const ip = String(req.body?.ip || '').trim();
  if (!ip) return res.status(400).json({ error: 'Thiếu ip.' });
  try {
    const rec = bl.addCustom(ip, {
      days: req.body?.days,
      permanent: req.body?.permanent,
      reason: req.body?.reason,
      by,
    });
    req._auditDetail = `chặn IP "${ip}"${rec.permanent ? ' (vĩnh viễn)' : ` (${req.body?.days || 14} ngày)`}`;
    return res.status(201).json({ blocked: rec });
  } catch (err) {
    return res.status(err.status || 400).json({ error: err.message });
  }
}

export function listCustom(req, res) { res.json({ custom: bl.listCustom() }); }
export function addBlock(req, res) { addBlockWith(req, res, req.auth?.user?.username || 'admin'); }
export function removeBlock(req, res) {
  const ip = String(req.query.ip || req.body?.ip || '').trim();
  if (!ip) return res.status(400).json({ error: 'Thiếu ip.' });
  if (!bl.removeCustom(ip)) return res.status(404).json({ error: 'Không có IP này trong danh sách chặn thủ công.' });
  req._auditDetail = `bỏ chặn IP "${ip}"`;
  res.json({ removed: true });
}

// ---------------- Whitelist (cho phép đi qua dù bị chặn) ----------------
/** Trạng thái auto-whitelist IP thật của FRPS/FRPC. */
export function autoWhitelistStatus(req, res) { res.json(autoWl.getStatus()); }
/** Cập nhật IP gốc ngay (nút "Cập nhật IP gốc"). */
export async function autoWhitelistSync(req, res) {
  const st = await autoWl.syncNow('manual');
  const r = st.result || { added: [], removed: [] };
  req._auditDetail = `cập nhật IP gốc FRPS/FRPC: +${r.added.length} -${r.removed.length}`;
  res.json(autoWl.getStatus());
}
/** Kết quả Sync Firewall gần nhất. */
export function frpsSyncStatus(req, res) { res.json(frpsSync.getStatus()); }
/** Sync Firewall: đẩy whitelist thành rule allow lên mọi frps (người bấm phải có quyền sửa từng Provider). */
export async function frpsSyncRun(req, res) {
  const run = await frpsSync.syncAll({ auth: req.auth, reason: 'manual' });
  const ok = run.results.filter((r) => r.status === 'synced' || r.status === 'unchanged').map((r) => r.name);
  req._auditDetail = `Sync Firewall ${run.total} IP whitelist -> frps: ${ok.join(', ') || 'không frps nào'}`;
  res.json({ auto: frpsSync.autoEnabled(), last: run });
}
export function listWhitelist(req, res) { res.json({ whitelist: bl.listWhitelist() }); }
export function addWhitelist(req, res) {
  const ip = String(req.body?.ip || '').trim();
  if (!ip) return res.status(400).json({ error: 'Thiếu ip.' });
  try {
    const rec = bl.addWhitelist(ip, { reason: req.body?.reason, by: req.auth?.user?.username || 'admin' });
    req._auditDetail = `whitelist IP "${ip}"${rec.reason ? ` (${rec.reason})` : ''}`;
    frpsSync.scheduleResync(); // frps đã từng Sync Firewall -> cập nhật rule allow
    return res.status(201).json({ whitelisted: rec });
  } catch (err) {
    return res.status(err.status || 400).json({ error: err.message });
  }
}
export function removeWhitelist(req, res) {
  const ip = String(req.query.ip || req.body?.ip || '').trim();
  if (!ip) return res.status(400).json({ error: 'Thiếu ip.' });
  let removed;
  try { removed = bl.removeWhitelist(ip); } // IP gốc tự động -> 403
  catch (err) { return res.status(err.status || 400).json({ error: err.message }); }
  if (!removed) return res.status(404).json({ error: 'Không có IP này trong whitelist.' });
  req._auditDetail = `bỏ whitelist IP "${ip}"`;
  frpsSync.scheduleResync();
  res.json({ removed: true });
}

/** Public: thêm IP chặn — chỉ key có canAdd. */
export function publicAddBlock(req, res) {
  if (!req.fwKey?.canAdd) return res.status(403).json({ error: 'API key này không có quyền thêm IP chặn.' });
  return addBlockWith(req, res, `api:${req.fwKey.name}`);
}

// ---------------- Public API (xác thực bằng API key) ----------------
export function apiKeyAuth(req, res, next) {
  if (!getSettings().firewallApiEnabled) return res.status(403).json({ error: 'Firewall API đang tắt.' });
  const header = req.get('authorization') || '';
  const raw = req.get('x-api-key') || (req.query.key ? String(req.query.key) : '') || header.replace(/^Bearer\s+/i, '');
  const rec = keys.verifyKey(raw);
  if (!rec) return res.status(401).json({ error: 'API key không hợp lệ hoặc thiếu.' });
  req.fwKey = rec;
  // IP thật của frps gọi tra cứu -> auto-whitelist. Dùng địa chỉ socket, KHÔNG dùng X-Forwarded-For
  // (header giả được -> người có key chỉ-tra-cứu sẽ whitelist được IP tùy ý).
  autoWl.noteFirewallApiCaller(req.socket?.remoteAddress, rec.name);
  next();
}

/** Thống kê rút gọn cho public (không lộ nội bộ). */
export function publicStats(req, res) {
  const st = bl.stats();
  res.json({
    ready: st.loaded,
    ipv4Ranges: st.ipv4Ranges,
    ipv6Ranges: st.ipv6Ranges,
    ipv4AddressesCovered: st.ipv4AddressesCovered,
    builtAt: st.builtAt,
  });
}
