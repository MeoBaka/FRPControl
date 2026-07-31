/**
 * Metadata thời gian cho store proxy/visitor của frpc.
 *
 * VÌ SAO CẦN: frpc KHÔNG lưu mốc thời gian nào — cả /api/status lẫn store đều chỉ có cấu hình.
 * Nên panel tự ghi createdAt/updatedAt mỗi khi THÊM/SỬA qua giao diện, để bảng Node Proxies /
 * Node Visitors có cột Timeline.
 *
 * GIỚI HẠN (cố ý, và cần biết rõ): đây là mốc thời gian THEO PANEL, không phải của frpc.
 *   - Mục sửa trực tiếp trên file store của frpc (không qua panel) -> không được ghi nhận.
 *   - Mục có TRƯỚC khi bật tính năng này -> chưa có mốc, hiển thị "—" cho tới lần sửa kế.
 *
 * Lưu tại data/store-meta/<instanceId>.json:
 *   { "proxy:<tên>": { createdAt, updatedAt }, "visitor:<tên>": { ... } }
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config.js';

const DIR = path.join(config.dataDir, 'store-meta');

const nowIso = () => new Date().toISOString();
const keyOf = (kind, name) => `${kind}:${name}`;
// id instance do panel sinh, nhưng vẫn chặn path traversal vì nó đi vào tên file.
const safeId = (id) => String(id || '').replace(/[^A-Za-z0-9_-]/g, '');
const fileFor = (instanceId) => path.join(DIR, `${safeId(instanceId)}.json`);

async function readAll(instanceId) {
  try { return JSON.parse(await fsp.readFile(fileFor(instanceId), 'utf8')) || {}; }
  catch { return {}; } // chưa có file / hỏng -> coi như rỗng
}

async function writeAll(instanceId, data) {
  await fsp.mkdir(DIR, { recursive: true });
  const f = fileFor(instanceId);
  const tmp = `${f}.tmp`;
  await fsp.writeFile(tmp, JSON.stringify(data), 'utf8');
  await fsp.rename(tmp, f); // ghi nguyên tử, tránh file rách khi tắt giữa chừng
}

/** Ghi nhận THÊM mới (giữ createdAt cũ nếu tên đã tồn tại — vd tạo lại sau khi xóa). */
export async function markCreated(instanceId, kind, name) {
  if (!instanceId || !name) return;
  try {
    const all = await readAll(instanceId);
    const k = keyOf(kind, name);
    const t = nowIso();
    all[k] = { createdAt: all[k]?.createdAt || t, updatedAt: t };
    await writeAll(instanceId, all);
  } catch { /* metadata phụ trợ: lỗi không được làm hỏng thao tác chính */ }
}

/** Ghi nhận SỬA. Chưa có bản ghi (mục cũ) -> tạo luôn, coi thời điểm này là mốc đầu biết được. */
export async function markUpdated(instanceId, kind, name) {
  if (!instanceId || !name) return;
  try {
    const all = await readAll(instanceId);
    const k = keyOf(kind, name);
    const t = nowIso();
    all[k] = { createdAt: all[k]?.createdAt || t, updatedAt: t };
    await writeAll(instanceId, all);
  } catch { /* ignore */ }
}

/** Xóa bản ghi khi mục bị xóa khỏi store (tránh file phình theo thời gian). */
export async function markDeleted(instanceId, kind, name) {
  if (!instanceId || !name) return;
  try {
    const all = await readAll(instanceId);
    delete all[keyOf(kind, name)];
    await writeAll(instanceId, all);
  } catch { /* ignore */ }
}

/** Xóa toàn bộ metadata của 1 instance (khi instance bị xóa khỏi panel). */
export async function dropInstance(instanceId) {
  try { await fsp.unlink(fileFor(instanceId)); } catch { /* chưa có file */ }
}

/**
 * Gắn createdAt/updatedAt vào từng phần tử của store (proxies + visitors).
 * Trả về BẢN SAO store đã bổ sung; không sửa đối tượng gốc (đang nằm trong cache).
 */
export async function decorateStore(instanceId, store) {
  if (!store || typeof store !== 'object') return store;
  const all = await readAll(instanceId);
  if (!Object.keys(all).length) return store;
  const add = (list, kind) => (Array.isArray(list) ? list.map((it) => {
    const m = all[keyOf(kind, it.name)];
    return m ? { ...it, createdAt: m.createdAt, updatedAt: m.updatedAt } : it;
  }) : list);
  return { ...store, proxies: add(store.proxies, 'proxy'), visitors: add(store.visitors, 'visitor') };
}

// Đảm bảo thư mục tồn tại sẵn (đồng bộ, chỉ chạy 1 lần lúc nạp module).
try { fs.mkdirSync(DIR, { recursive: true }); } catch { /* ignore */ }
