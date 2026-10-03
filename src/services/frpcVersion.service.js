/**
 * Tra phiên bản frpc của một Node.
 *
 * Admin API của frpc KHÔNG có endpoint version, nhưng frps biết version của từng client đang nối
 * vào (/api/v2/clients hoặc /api/clients -> trường `version`). Proxy trên frps chỉ mang (user, clientID),
 * nên đối chiếu theo chuỗi: tên proxy của Node -> proxy cùng tên trên frps -> (user, clientID)
 * -> client cùng (user, clientID|runID) -> version.
 *
 * Khi frpc không đặt clientID, frps có thể để trống hoặc điền runID vào clientID của proxy; hàm này
 * chấp nhận cả hai. Nếu vẫn còn nhiều client khớp, thu hẹp bằng số proxy đang chạy; nếu các client còn
 * lại khác version thì trả tất cả version và đánh dấu ambiguous.
 */

const isOnline = (c) => c.online === true || (c.status && c.status.phase === 'online');

/** Hostname của baseUrl (provider) để so với serverAddr của Node. */
export function hostOf(url) {
  try { return new URL(/^https?:\/\//i.test(url) ? url : `http://${url}`).hostname.toLowerCase(); }
  catch { return ''; }
}

/**
 * @param {object} p
 * @param {{serverAddr?:string,user?:string,clientID?:string}} p.identity  định danh từ config frpc
 * @param {string[]} p.proxyNames   tên proxy của Node (từ /api/status của frpc)
 * @param {number}   p.runningCount số proxy đang chạy trên Node
 * @param {Array<{id:string,name:string,proxies:Array,clients:Array}>} p.providers  dữ liệu frps
 * @returns {{found:boolean, version:string, ambiguous:boolean, provider?:{id,name}, client?:object, reason?:string}}
 */
export function matchClientVersion({ identity = {}, proxyNames = [], runningCount = 0, providers = [] }) {
  const nodeUser = identity.user || '';
  const clientID = identity.clientID || '';
  if (!clientID && !proxyNames.length) return { found: false, version: '', ambiguous: false, reason: 'no-proxies' };
  if (!providers.length) return { found: false, version: '', ambiguous: false, reason: 'no-provider' };

  const wanted = new Set();
  for (const n of proxyNames) { wanted.add(n); if (nodeUser) wanted.add(`${nodeUser}.${n}`); }

  let best = null;
  for (const prov of providers) {
    const clients = Array.isArray(prov.clients) ? prov.clients : [];
    let candidates = [];
    let matchedProxies = 0;
    if (clientID) {
      candidates = clients.filter((c) => (c.clientID || '') === clientID && (c.user || '') === nodeUser);
    } else {
      let proxies = (prov.proxies || []).filter((p) => wanted.has(p.name) && (!nodeUser || !p.user || p.user === nodeUser));
      const online = proxies.filter((p) => p.status === 'online');
      if (online.length) proxies = online;
      matchedProxies = proxies.length;
      if (!proxies.length) continue;
      const keys = new Set(proxies.map((p) => `${p.user || ''}\u0000${p.clientId || p.clientID || ''}`));
      candidates = clients.filter((c) => keys.has(`${c.user || ''}\u0000${c.clientID || ''}`) || (c.runID && keys.has(`${c.user || ''}\u0000${c.runID}`)));
    }
    if (!candidates.length) continue;
    const on = candidates.filter(isOnline);
    if (on.length) candidates = on;
    if (candidates.length > 1 && runningCount > 0) {
      const sameCount = candidates.filter((c) => c.status && c.status.proxyCount === runningCount);
      if (sameCount.length) candidates = sameCount;
    }
    const score = (clientID ? 1000 : matchedProxies) - candidates.length; // nhiều proxy khớp + ít client = chắc hơn
    if (!best || score > best.score) best = { score, prov, candidates };
  }

  if (!best) return { found: false, version: '', ambiguous: false, reason: 'not-matched' };
  const versions = [...new Set(best.candidates.map((c) => c.version || '').filter(Boolean))];
  const c = best.candidates[0];
  const client = { hostname: c.hostname || '', clientIP: c.clientIP || '', runID: c.runID || '', clientID: c.clientID || '', user: c.user || '', online: isOnline(c) };
  if (!versions.length) {
    return { found: false, version: '', ambiguous: false, provider: { id: best.prov.id, name: best.prov.name }, client, reason: 'no-version' };
  }
  return {
    found: true,
    version: versions.join(' / '),
    ambiguous: versions.length > 1 || best.candidates.length > 1,
    candidates: best.candidates.length,
    provider: { id: best.prov.id, name: best.prov.name },
    client,
  };
}
