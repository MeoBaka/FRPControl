import * as storage from '../services/storage.service.js';
import * as frps from '../services/frps.service.js';
import * as frpc from '../services/frpc.service.js';
import { canInstanceAction } from '../services/access.service.js';
import { getCached, invalidate, keepWarm } from '../services/cache.service.js';
import * as storeMeta from '../services/storeMeta.service.js';
import { matchClientVersion, hostOf } from '../services/frpcVersion.service.js';

// Cache overview theo instance: chặn gọi lại Admin API của frps/frpc khi re-render / đổi qua lại
// provider / tải nhiều provider cùng lúc. TTL ngắn để dữ liệu vẫn "gần real-time".
const OVERVIEW_TTL_MS = 10000;
export const overviewCacheKey = (id) => `overview:${id}`;
const clientsCacheKey = (id) => `clients:${id}`;
const storeCacheKey = (id) => `store:${id}`;
/** Bỏ mọi cache của 1 instance (overview + clients + store) khi dữ liệu đổi. */
function invalidateInstance(id) {
  invalidate(overviewCacheKey(id));
  invalidate(storeCacheKey(id));
}

/** Producer GIỮ ẤM: tự nạp lại instance theo id mỗi vòng nền (dùng secret hiện tại). Ném lỗi khi
 *  instance đã tắt/xóa -> cache.service tự bỏ key khỏi diện giữ ấm. */
function warmProducerFor(id) {
  return async () => {
    const inst = await storage.getInstanceWithSecret(id);
    if (!inst || inst.enabled === false) throw new Error('instance tắt/không tồn tại');
    return inst.role === 'frps' ? frps.getOverview(inst) : frpc.getOverview(inst);
  };
}

/** getOverview có cache (chỉ cache khi THÀNH CÔNG — lỗi/không kết nối không cache để còn hồi phục).
 *  Đồng thời "chạm" giữ ấm: instance vừa được xem -> nền tự làm mới, lần vào sau đọc thẳng cache. */
function cachedOverview(instance, fresh) {
  const key = overviewCacheKey(instance.id);
  keepWarm(key, warmProducerFor(instance.id), OVERVIEW_TTL_MS);
  return getCached(
    key,
    OVERVIEW_TTL_MS,
    () => (instance.role === 'frps' ? frps.getOverview(instance) : frpc.getOverview(instance)),
    { fresh },
  );
}

async function loadInstance(req, res) {
  const instance = await storage.getInstanceWithSecret(req.params.id);
  if (!instance) {
    res.status(404).json({ error: 'Không tìm thấy instance.' });
    return null;
  }
  return instance;
}

/** Overview cho 1 instance (tự động phân nhánh theo role). */
export async function overview(req, res, next) {
  const instance = await loadInstance(req, res);
  if (!instance) return;
  // Instance đã tắt: không gọi FRP API, trả trạng thái "disabled".
  if (instance.enabled === false) {
    return res.json({
      instance: { id: instance.id, name: instance.name, role: instance.role, baseUrl: instance.baseUrl },
      role: instance.role, reachable: false, disabled: true, error: 'Instance đã tắt.',
    });
  }
  try {
    const data = await cachedOverview(instance, req.query.fresh === '1');
    res.json({
      instance: { id: instance.id, name: instance.name, role: instance.role, baseUrl: instance.baseUrl },
      ...data,
    });
  } catch (err) {
    // Không ném lỗi 5xx — trả reachable:false để dashboard vẫn hiển thị được.
    res.json({
      instance: { id: instance.id, name: instance.name, role: instance.role, baseUrl: instance.baseUrl },
      role: instance.role,
      reachable: false,
      error: err.message,
      upstreamStatus: err.upstreamStatus,
    });
  }
}

/**
 * [frpc] Phiên bản frpc của một Node — frpc không tự báo version, nên tra ngược từ các Provider (frps)
 * mà user được giám sát: proxy của Node -> client trên frps -> trường version. Ưu tiên frps trùng
 * serverAddr của Node; chỉ quét các frps khác khi không tìm thấy. Kết quả cache 30 s.
 */
const FRPC_VERSION_TTL_MS = 30000;
export async function frpcVersion(req, res) {
  const instance = await loadInstance(req, res);
  if (!instance) return;
  if (instance.role !== 'frpc') return res.status(400).json({ error: 'Chỉ áp dụng cho Node (frpc).' });
  if (instance.enabled === false) return res.json({ found: false, version: '', reason: 'disabled' });
  const fresh = req.query.fresh === '1';
  try {
    const result = await getCached(`frpcver:${instance.id}`, FRPC_VERSION_TTL_MS, async () => {
      const [ov, identity] = await Promise.all([
        cachedOverview(instance, fresh),
        getCached(`frpcid:${instance.id}`, 60000, () => frpc.getIdentity(instance), { fresh }),
      ]);
      const proxyNames = (ov.proxies || []).map((p) => p.name).filter(Boolean);
      const runningCount = (ov.summary && ov.summary.runningProxies) || 0;
      const metas = (await storage.listInstances()).filter((m) => m.role === 'frps' && m.enabled !== false && canInstanceAction(req.auth, m, 'monitor'));
      const target = hostOf(identity.serverAddr || '');
      const groups = target
        ? [metas.filter((m) => hostOf(m.baseUrl) === target), metas.filter((m) => hostOf(m.baseUrl) !== target)]
        : [metas];
      let last = { found: false, version: '', ambiguous: false, reason: metas.length ? 'not-matched' : 'no-provider' };
      for (const group of groups) {
        if (!group.length) continue;
        const providers = (await Promise.all(group.map(async (m) => {
          try {
            const inst = await storage.getInstanceWithSecret(m.id);
            const [pov, clients] = await Promise.all([
              cachedOverview(inst, fresh),
              getCached(clientsCacheKey(inst.id), OVERVIEW_TTL_MS, () => frps.getClients(inst), { fresh }),
            ]);
            return { id: m.id, name: m.name, proxies: pov.proxies || [], clients: Array.isArray(clients) ? clients : [] };
          } catch { return null; } // frps không kết nối được: bỏ qua, thử frps khác
        }))).filter(Boolean);
        last = matchClientVersion({ identity, proxyNames, runningCount, providers });
        if (last.found || last.reason === 'no-proxies') break;
      }
      return last;
    }, { fresh });
    res.json(result);
  } catch (err) {
    res.json({ found: false, version: '', reason: 'error', error: err.message });
  }
}

/** Overview tổng hợp cho TẤT CẢ instance (dùng cho trang dashboard chính). */
export async function overviewAll(req, res, next) {
  try {
    // Chỉ tổng hợp instance mà user được phép giám sát (role toàn cục HOẶC Assign Item).
    const list = (await storage.listInstances()).filter((meta) => canInstanceAction(req.auth, meta, 'monitor'));
    const results = await Promise.all(
      list.map(async (meta) => {
        // Bỏ qua instance đã tắt (không gọi API), đánh dấu disabled cho dashboard.
        if (meta.enabled === false) {
          return { id: meta.id, name: meta.name, role: meta.role, group: meta.group, baseUrl: meta.baseUrl, reachable: false, disabled: true };
        }
        const instance = await storage.getInstanceWithSecret(meta.id);
        try {
          // Dùng CHUNG cache key với /overview -> dashboard và trang Proxies không gọi frps trùng.
          const data = await cachedOverview(instance, req.query.fresh === '1');
          return { id: meta.id, name: meta.name, role: meta.role, group: meta.group, baseUrl: meta.baseUrl, reachable: true, summary: data.summary };
        } catch (err) {
          return {
            id: meta.id,
            name: meta.name,
            role: meta.role,
            group: meta.group,
            baseUrl: meta.baseUrl,
            reachable: false,
            error: err.message,
            upstreamStatus: err.upstreamStatus,
          };
        }
      })
    );
    res.json({ instances: results });
  } catch (err) {
    next(err);
  }
}

/** [frpc] Lấy nội dung file cấu hình. */
export async function getConfig(req, res, next) {
  const instance = await loadInstance(req, res);
  if (!instance) return;
  if (instance.role !== 'frpc') {
    return res.status(400).json({ error: 'Chỉ frpc mới có /api/config.' });
  }
  try {
    const content = await frpc.getConfig(instance);
    res.json({ content: typeof content === 'string' ? content : JSON.stringify(content, null, 2) });
  } catch (err) {
    next(err);
  }
}

/** [frpc] Cập nhật file cấu hình. */
export async function putConfig(req, res, next) {
  const instance = await loadInstance(req, res);
  if (!instance) return;
  if (instance.role !== 'frpc') {
    return res.status(400).json({ error: 'Chỉ frpc mới có /api/config.' });
  }
  try {
    const content = (req.body && req.body.content) ?? '';
    await frpc.putConfig(instance, content);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
}

/** [frpc] Reload cấu hình. */
export async function reload(req, res, next) {
  const instance = await loadInstance(req, res);
  if (!instance) return;
  if (instance.role !== 'frpc') {
    return res.status(400).json({ error: 'Chỉ frpc mới hỗ trợ reload.' });
  }
  try {
    await frpc.reload(instance);
    invalidateInstance(instance.id); // reload đổi trạng thái proxy -> bỏ cache
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
}

/** [frpc] Dừng frpc. */
export async function stop(req, res, next) {
  const instance = await loadInstance(req, res);
  if (!instance) return;
  if (instance.role !== 'frpc') {
    return res.status(400).json({ error: 'Chỉ frpc mới hỗ trợ stop.' });
  }
  try {
    await frpc.stop(instance);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
}

/** [frps] Lịch sử traffic của một proxy. */
export async function proxyTraffic(req, res, next) {
  const instance = await loadInstance(req, res);
  if (!instance) return;
  if (instance.role !== 'frps') {
    return res.status(400).json({ error: 'Chỉ frps mới có dữ liệu traffic.' });
  }
  try {
    const data = await frps.getProxyTraffic(instance, req.params.name);
    res.json(data);
  } catch (err) {
    next(err);
  }
}

/** [frps · fork] Đọc cấu hình firewall native của frps. */
export async function providerFirewall(req, res, next) {
  const instance = await loadFrps(req, res);
  if (!instance) return;
  try { res.json(await frps.getFirewall(instance)); }
  catch (err) { next(err); }
}

/** [frps · fork] Trạng thái sống của Anti-Attack (đang tấn công / tracked / ban). KHÔNG cache:
 *  đây là số liệu thời gian thực, cache 10s sẽ làm người vận hành đọc nhầm tình hình. */
export async function providerFirewallStatus(req, res, next) {
  const instance = await loadFrps(req, res);
  if (!instance) return;
  try { res.json(await frps.getFirewallStatus(instance)); }
  catch (err) { next(err); }
}

/** [frps · fork] Trạng thái reputation provider (ok / unavailable + lỗi gần nhất). KHÔNG cache: số liệu sống.
 *  Trang Firewall dùng chính endpoint này để NHẬN DIỆN bản frps mới (config không có field nào phân biệt),
 *  nên frps cũ trả 404 là chuyện bình thường -> trả { supported:false } thay vì lỗi (khỏi bẩn API Error Logs). */
export async function providerFirewallProvider(req, res, next) {
  const instance = await loadFrps(req, res);
  if (!instance) return;
  try { res.json({ supported: true, ...(await frps.getFirewallProvider(instance)) }); }
  catch (err) {
    if (err && err.upstreamStatus === 404) return res.json({ supported: false });
    next(err);
  }
}

/** [frps · fork] Tình trạng phân giải DNS của các rule đặt theo tên miền. */
export async function providerFirewallDomains(req, res, next) {
  const instance = await loadFrps(req, res);
  if (!instance) return;
  try { res.json({ domains: await frps.getFirewallDomains(instance) }); }
  catch (err) { next(err); }
}

/** [frps · fork] Gỡ toàn bộ ban tự động của Anti-Attack. */
export async function clearProviderFirewallBans(req, res, next) {
  const instance = await loadFrps(req, res);
  if (!instance) return;
  try {
    req._auditDetail = 'gỡ toàn bộ ban tự động (anti-attack)';
    res.json(await frps.clearFirewallBans(instance));
  } catch (err) { next(err); }
}

/** [frps · fork] Ghi cấu hình firewall native của frps. */
export async function putProviderFirewall(req, res, next) {
  const instance = await loadFrps(req, res);
  if (!instance) return;
  try {
    const body = req.body || {};
    const rules = Array.isArray(body.rules) ? body.rules.length : 0;
    req._auditDetail = `firewall frps: ${body.enabled ? 'bật' : 'tắt'}, default=${body.default}, ${rules} rule, provider=${body.provider?.mode || 'off'}`;
    res.json(await frps.putFirewall(instance, body));
  } catch (err) { next(err); }
}

// ==================== FRPS: Clients ====================

async function loadFrps(req, res) {
  const instance = await loadInstance(req, res);
  if (!instance) return null;
  if (instance.role !== 'frps') {
    res.status(400).json({ error: 'Chức năng này chỉ áp dụng cho frps (provider).' });
    return null;
  }
  return instance;
}

/** [frps] Danh sách client kết nối (có cache — chặn gọi lại frps khi nhiều user / all-mode). */
export async function providerClients(req, res, next) {
  const instance = await loadFrps(req, res);
  if (!instance) return;
  try {
    const clients = await getCached(
      clientsCacheKey(instance.id), OVERVIEW_TTL_MS,
      () => frps.getClients(instance), { fresh: req.query.fresh === '1' },
    );
    res.json({ clients: Array.isArray(clients) ? clients : [] });
  } catch (err) {
    next(err);
  }
}

/** [frps] Chi tiết 1 client + các proxy của client đó. */
export async function providerClient(req, res, next) {
  const instance = await loadFrps(req, res);
  if (!instance) return;
  const key = req.params.key;
  try {
    const [client, allProxies] = await Promise.all([
      frps.getClient(instance, key),
      frps.getAllProxies(instance),
    ]);
    const proxies = allProxies.filter((p) => p.clientId === key);
    const curConns = proxies.reduce((n, p) => n + (p.curConns || 0), 0);
    res.json({ client, proxies, curConns });
  } catch (err) {
    next(err);
  }
}

/** [frps] Chi tiết v2 của 1 proxy (spec đầy đủ: transport, loadBalancer, domains…). */
export async function providerProxy(req, res, next) {
  const instance = await loadFrps(req, res);
  if (!instance) return;
  try {
    res.json(await frps.getProxyV2(instance, req.params.name));
  } catch (err) { next(err); }
}

/** [frps] Các phiên Secure Access đang mở khóa của 1 proxy. */
export async function providerProxySecureSessions(req, res, next) {
  const instance = await loadFrps(req, res);
  if (!instance) return;
  try {
    const sessions = await frps.getProxySecureSessions(instance, req.params.name);
    res.json(Array.isArray(sessions) ? sessions : []);
  } catch (err) {
    if (err && err.upstreamStatus === 404) return res.json([]);
    next(err);
  }
}

/** [frps] Xóa các proxy offline. */
export async function clearOffline(req, res, next) {
  const instance = await loadFrps(req, res);
  if (!instance) return;
  try {
    const result = await frps.clearOfflineProxies(instance);
    invalidateInstance(instance.id); // danh sách proxy đổi -> overview cũ hết đúng
    res.json({ ok: true, result });
  } catch (err) {
    next(err);
  }
}

// ==================== FRPC: Store & Config ====================

/** Nạp instance và đảm bảo role là frpc. Trả về null nếu không hợp lệ (đã res). */
async function loadFrpc(req, res) {
  const instance = await loadInstance(req, res);
  if (!instance) return null;
  if (instance.role !== 'frpc') {
    res.status(400).json({ error: 'Chức năng này chỉ áp dụng cho frpc.' });
    return null;
  }
  return instance;
}

/** [frpc] Toàn bộ store: { enabled, proxies, visitors } (có cache). */
export async function store(req, res, next) {
  const instance = await loadFrpc(req, res);
  if (!instance) return;
  try {
    const raw = await getCached(
      storeCacheKey(instance.id), OVERVIEW_TTL_MS,
      () => frpc.getStore(instance), { fresh: req.query.fresh === '1' },
    );
    // Gắn createdAt/updatedAt do PANEL ghi (frpc không có) — decorate ngoài cache để mốc thời
    // gian luôn mới ngay sau khi sửa, không phải chờ cache hết hạn.
    res.json(await storeMeta.decorateStore(instance.id, raw));
  } catch (err) {
    next(err);
  }
}

/** [frpc] Cấu hình (ProxyDefinition) của 1 proxy đang chạy. */
export async function proxyConfig(req, res, next) {
  const instance = await loadFrpc(req, res);
  if (!instance) return;
  try {
    res.json(await frpc.getProxyConfig(instance, req.params.name));
  } catch (err) {
    next(err);
  }
}

/** [frpc] Cấu hình (VisitorDefinition) của 1 visitor. */
export async function visitorConfig(req, res, next) {
  const instance = await loadFrpc(req, res);
  if (!instance) return;
  try {
    res.json(await frpc.getVisitorConfig(instance, req.params.name));
  } catch (err) {
    next(err);
  }
}

// ---- Store Proxies (CRUD) ----

export async function listStoreProxies(req, res, next) {
  const instance = await loadFrpc(req, res);
  if (!instance) return;
  try {
    res.json(await frpc.listStoreProxies(instance));
  } catch (err) {
    next(err);
  }
}

export async function getStoreProxy(req, res, next) {
  const instance = await loadFrpc(req, res);
  if (!instance) return;
  try {
    res.json(await frpc.getStoreProxy(instance, req.params.name));
  } catch (err) {
    next(err);
  }
}

export async function createStoreProxy(req, res, next) {
  const instance = await loadFrpc(req, res);
  if (!instance) return;
  try {
    const out = await frpc.createStoreProxy(instance, req.body || {});
    invalidateInstance(instance.id);
    await storeMeta.markCreated(instance.id, 'proxy', (req.body || {}).name);
    res.status(201).json(out);
  } catch (err) {
    next(err);
  }
}

export async function updateStoreProxy(req, res, next) {
  const instance = await loadFrpc(req, res);
  if (!instance) return;
  try {
    const out = await frpc.updateStoreProxy(instance, req.params.name, req.body || {});
    invalidateInstance(instance.id);
    await storeMeta.markUpdated(instance.id, 'proxy', req.params.name);
    res.json(out);
  } catch (err) {
    next(err);
  }
}

export async function deleteStoreProxy(req, res, next) {
  const instance = await loadFrpc(req, res);
  if (!instance) return;
  try {
    await frpc.deleteStoreProxy(instance, req.params.name);
    invalidateInstance(instance.id);
    await storeMeta.markDeleted(instance.id, 'proxy', req.params.name);
    res.json({ ok: true, deleted: req.params.name });
  } catch (err) {
    next(err);
  }
}

// ---- Store Visitors (CRUD) ----

export async function listStoreVisitors(req, res, next) {
  const instance = await loadFrpc(req, res);
  if (!instance) return;
  try {
    res.json(await frpc.listStoreVisitors(instance));
  } catch (err) {
    next(err);
  }
}

export async function getStoreVisitor(req, res, next) {
  const instance = await loadFrpc(req, res);
  if (!instance) return;
  try {
    res.json(await frpc.getStoreVisitor(instance, req.params.name));
  } catch (err) {
    next(err);
  }
}

export async function createStoreVisitor(req, res, next) {
  const instance = await loadFrpc(req, res);
  if (!instance) return;
  try {
    const out = await frpc.createStoreVisitor(instance, req.body || {});
    invalidateInstance(instance.id);
    await storeMeta.markCreated(instance.id, 'visitor', (req.body || {}).name);
    res.status(201).json(out);
  } catch (err) {
    next(err);
  }
}

export async function updateStoreVisitor(req, res, next) {
  const instance = await loadFrpc(req, res);
  if (!instance) return;
  try {
    const out = await frpc.updateStoreVisitor(instance, req.params.name, req.body || {});
    invalidateInstance(instance.id);
    await storeMeta.markUpdated(instance.id, 'visitor', req.params.name);
    res.json(out);
  } catch (err) {
    next(err);
  }
}

export async function deleteStoreVisitor(req, res, next) {
  const instance = await loadFrpc(req, res);
  if (!instance) return;
  try {
    await frpc.deleteStoreVisitor(instance, req.params.name);
    invalidateInstance(instance.id);
    await storeMeta.markDeleted(instance.id, 'visitor', req.params.name);
    res.json({ ok: true, deleted: req.params.name });
  } catch (err) {
    next(err);
  }
}
