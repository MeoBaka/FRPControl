/* Provider Proxies — proxy của 1 provider được chọn (ảnh 5). */
window.Pages = window.Pages || {};

// Biểu đồ traffic 7 ngày cho 1 proxy (frps trả {trafficIn:[7], trafficOut:[7]}, index cuối = hôm nay).
function trafficChartHtml(data) {
  const F = Fmt;
  const tin = data.trafficIn || [];
  const tout = data.trafficOut || [];
  const n = Math.max(tin.length, tout.length);
  if (!n) return '<p class="text-sm text-zinc-500 text-center py-6">Chưa có dữ liệu traffic cho proxy này.</p>';
  const max = Math.max(1, ...tin, ...tout);
  const H = 140;
  let bars = '';
  for (let i = 0; i < n; i++) {
    const inv = tin[i] || 0;
    const outv = tout[i] || 0;
    const label = i === n - 1 ? 'Hôm nay' : `-${n - 1 - i}d`;
    bars += `<div class="flex-1 flex flex-col items-center justify-end gap-1.5">
      <div class="flex items-end justify-center gap-1" style="height:${H}px" title="${label}: ↓ ${F.formatBytes(inv)} · ↑ ${F.formatBytes(outv)}">
        <div class="w-3 rounded-t bg-emerald-500/80 hover:bg-emerald-400" style="height:${Math.max(2, Math.round((inv / max) * H))}px"></div>
        <div class="w-3 rounded-t bg-sky-500/80 hover:bg-sky-400" style="height:${Math.max(2, Math.round((outv / max) * H))}px"></div>
      </div>
      <div class="text-[10px] text-zinc-500 whitespace-nowrap">${label}</div>
    </div>`;
  }
  const sumIn = tin.reduce((a, b) => a + b, 0);
  const sumOut = tout.reduce((a, b) => a + b, 0);
  return `<div class="flex items-end gap-2 px-1">${bars}</div>
    <div class="flex items-center justify-center gap-5 mt-4 text-xs text-zinc-300">
      <span class="flex items-center gap-1.5"><span class="inline-block w-2.5 h-2.5 rounded bg-emerald-500/80"></span> Vào — ${F.formatBytes(sumIn)}</span>
      <span class="flex items-center gap-1.5"><span class="inline-block w-2.5 h-2.5 rounded bg-sky-500/80"></span> Ra — ${F.formatBytes(sumOut)}</span>
      <span class="text-zinc-500">tổng 7 ngày</span>
    </div>`;
}
function proxyInfoHtml(p) {
  const F = Fmt;
  if (!p) return '';
  const item = (label, val) => `<div><div class="text-[11px] text-zinc-500">${label}</div><div class="text-sm text-zinc-200 mt-0.5">${val}</div></div>`;
  return `<div class="grid grid-cols-2 sm:grid-cols-4 gap-3 rounded-lg bg-zinc-800/40 border border-zinc-700/60 p-3 mb-4">
    ${item('Loại', F.typeTag(p.type))}
    ${item('Trạng thái', F.statusPill(p.status))}
    ${item('Remote Port', p.conf?.remotePort ?? '—')}
    ${item('Kết nối', p.curConns ?? 0)}
    ${item('Traffic hôm nay ↓', F.formatBytes(p.todayTrafficIn))}
    ${item('Traffic hôm nay ↑', F.formatBytes(p.todayTrafficOut))}
    ${item('Client', p.clientId ? F.escapeHtml(p.clientId) : '—')}
    ${item('User', p.user ? F.escapeHtml(p.user) : '—')}
    ${p.conf?.secure?.enable ? `<div class="col-span-2 sm:col-span-4 pt-2 border-t border-zinc-700/60">
      <div class="text-[11px] text-zinc-500">Secure Access <span class="text-zinc-600">— khách phải xuất trình key; frps không trả key về đây, sửa ở Node Proxies</span></div>
      <div class="text-sm text-zinc-200 mt-0.5">${F.escapeHtml(F.secureSummary(p.conf.secure, p.type))}</div>
      ${(p.conf.secure.allowIPs || []).length ? `<div class="text-[11px] text-zinc-400 mt-1">Allowed: <span class="font-mono">${F.escapeHtml(p.conf.secure.allowIPs.join(', '))}</span></div>` : ''}
      ${(p.conf.secure.trustedIPs || []).length ? `<div class="text-[11px] text-zinc-400 mt-0.5">Trusted: <span class="font-mono">${F.escapeHtml(p.conf.secure.trustedIPs.join(', '))}</span></div>` : ''}
    </div>` : ''}
  </div>`;
}
function proxyV2SpecHtml(v2) {
  const F = Fmt;
  if (!v2 || !v2.spec) return '';
  const spec = v2.spec;
  const typeSpec = spec[spec.type] || {};
  const transport = typeSpec.transport || {};
  const lbGroup = typeSpec.loadBalancer?.group;
  const domains = typeSpec.customDomains || [];
  const subdomain = typeSpec.subdomain;
  const locations = typeSpec.locations || [];
  const hostRewrite = typeSpec.hostHeaderRewrite;

  const badges = [];
  if (transport.useEncryption) badges.push('<span class="text-[10px] px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-400 border border-sky-500/30">🔒 Mã hoá</span>');
  if (transport.useCompression) badges.push('<span class="text-[10px] px-1.5 py-0.5 rounded bg-violet-500/15 text-violet-400 border border-violet-500/30">⚡ Nén</span>');
  if (transport.bandwidthLimit) badges.push(`<span class="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-400 border border-amber-500/30">↕ ${F.escapeHtml(transport.bandwidthLimit)}</span>`);
  if (lbGroup) badges.push(`<span class="text-[10px] px-1.5 py-0.5 rounded bg-zinc-700/40 text-zinc-300 border border-zinc-600/40">LB: ${F.escapeHtml(lbGroup)}</span>`);

  if (!badges.length && !domains.length && !subdomain && !locations.length && !hostRewrite) return '';

  let html = '<div class="rounded-lg bg-zinc-800/40 border border-zinc-700/60 p-3 mb-4">';
  html += '<div class="text-[11px] text-zinc-500 mb-2 flex items-center gap-1.5">Transport & Config <span class="text-zinc-700">— frps v2 API</span></div>';
  if (badges.length) html += `<div class="flex flex-wrap gap-1.5 mb-2">${badges.join('')}</div>`;
  if (domains.length) html += `<div class="text-xs mt-1"><span class="text-zinc-500">Custom Domains:</span> <span class="text-zinc-300 font-mono">${domains.map((d) => F.escapeHtml(d)).join(', ')}</span></div>`;
  if (subdomain) html += `<div class="text-xs mt-1"><span class="text-zinc-500">Subdomain:</span> <span class="text-zinc-300 font-mono">${F.escapeHtml(subdomain)}</span></div>`;
  if (locations.length) html += `<div class="text-xs mt-1"><span class="text-zinc-500">Locations:</span> <span class="text-zinc-300 font-mono">${locations.map((l) => F.escapeHtml(l)).join(', ')}</span></div>`;
  if (hostRewrite) html += `<div class="text-xs mt-1"><span class="text-zinc-500">Host Rewrite:</span> <span class="text-zinc-300 font-mono">${F.escapeHtml(hostRewrite)}</span></div>`;
  html += '</div>';
  return html;
}

function sessionsHtml(sessions) {
  const F = Fmt;
  if (!Array.isArray(sessions) || !sessions.length) {
    return '<p class="text-xs text-zinc-500 text-center py-3">Không có phiên nào đang mở khóa.</p>';
  }
  const rows = sessions.map((s) => {
    const loginAt = s.loginAt ? new Date(s.loginAt).toLocaleString('vi-VN') : '—';
    const expiresAt = s.expiresAt ? new Date(s.expiresAt).toLocaleString('vi-VN') : '—';
    return `<tr class="border-t border-zinc-700/40 text-xs">
      <td class="py-1.5 pr-3 font-mono text-zinc-200">${F.escapeHtml(s.ip || '—')}</td>
      <td class="py-1.5 pr-3 text-zinc-300">${F.escapeHtml(s.title || '—')}</td>
      <td class="py-1.5 pr-3 text-zinc-400">${loginAt}</td>
      <td class="py-1.5 pr-3 text-zinc-400">${expiresAt}</td>
      <td class="py-1.5 text-zinc-400 text-right">${s.connCount ?? 0}</td>
    </tr>`;
  }).join('');
  return `<table class="w-full text-left">
    <thead><tr class="text-[10px] text-zinc-500 uppercase">
      <th class="pb-1 pr-3">IP</th><th class="pb-1 pr-3">Key</th>
      <th class="pb-1 pr-3">Đăng nhập</th><th class="pb-1 pr-3">Hết hạn</th>
      <th class="pb-1 text-right">Conns</th>
    </tr></thead>
    <tbody>${rows}</tbody>
  </table>`;
}

function openTrafficModal(providerId, proxy) {
  const name = typeof proxy === 'string' ? proxy : proxy.name;
  const proxyObj = typeof proxy === 'object' ? proxy : null;
  const hasSecure = proxyObj?.conf?.secure?.enable;
  UI.openModal({
    title: `Chi tiết proxy — ${name}`,
    body: `${proxyInfoHtml(proxyObj)}<div id="v2-spec"></div>${hasSecure ? `<div class="rounded-lg bg-zinc-800/40 border border-zinc-700/60 p-3 mb-4"><div class="text-[11px] text-zinc-500 mb-2">Phiên Secure đang mở khóa</div><div id="sess-body">${UI.spinner()}</div></div>` : ''}<div id="tf-body" class="min-h-[180px] flex items-center justify-center">${UI.spinner()}</div>`,
    footer: UI.btn('Đóng', { attrs: 'data-modal-close' }),
    size: 'lg',
    onMount(root) {
      Promise.all([
        API.traffic(providerId, name).catch(() => null),
        API.proxyV2(providerId, name).catch(() => null),
        API.proxySecureSessions(providerId, name).catch(() => null),
      ]).then(([trafficData, v2, sessions]) => {
        const specEl = root.querySelector('#v2-spec');
        if (specEl && v2) specEl.innerHTML = proxyV2SpecHtml(v2);
        const sessEl = root.querySelector('#sess-body');
        if (sessEl) sessEl.innerHTML = sessionsHtml(sessions);
        const tfEl = root.querySelector('#tf-body');
        if (trafficData) tfEl.innerHTML = trafficChartHtml(trafficData);
        else tfEl.innerHTML = '<p class="text-sm text-zinc-500 text-center py-6">Chưa có dữ liệu traffic cho proxy này.</p>';
      }).catch((err) => {
        const tfEl = root.querySelector('#tf-body');
        if (tfEl) tfEl.innerHTML = UI.errorBox('Không lấy được dữ liệu.', err.message);
      });
    },
  });
}
// Chạy worker theo lô có GIỚI HẠN đồng thời (mặc định 2) — tránh đập N request tới N provider
// cùng lúc. Mỗi lần 1 provider xong sẽ gọi lại (qua worker) để cập nhật UI dần.
async function runLimited(items, limit, worker) {
  let i = 0;
  const lanes = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) { const idx = i++; await worker(items[idx], idx); }
  });
  await Promise.all(lanes);
}

Pages['providers/proxies'] = {
  title: 'Provider Proxies',
  subtitle: 'Toàn bộ proxy đang đăng ký trên FRPS',
  async render(root) {
    const F = Fmt;
    const providers = Store.activeProviders();

    // Nút Refresh buộc bỏ qua cache server (fresh=1) qua cờ 1 lần trong sessionStorage.
    const fresh = sessionStorage.getItem('proxies.fresh') === '1';
    sessionStorage.removeItem('proxies.fresh');

    App.setToolbar(
      UI.btn('<i class="fa-solid fa-rotate-right"></i> Refresh', { size: 'sm', attrs: 'id="refresh"' }) +
      (Store.can('proxies.delete') ? UI.btn('<i class="fa-solid fa-trash-can"></i> Clear Offline', { size: 'sm', variant: 'danger', attrs: 'id="clear-offline"' }) : ''),
      (el) => {
        el.querySelector('#refresh')?.addEventListener('click', () => { sessionStorage.setItem('proxies.fresh', '1'); App.rerender(); });
        el.querySelector('#clear-offline')?.addEventListener('click', async () => {
          const provider = Store.selectedProvider(); if (!provider) return;
          if (!confirm('Xóa các proxy offline khỏi FRPS?')) return;
          try { await API.clearOffline(provider.id); UI.toast('Đã xóa proxy offline.', 'success'); sessionStorage.setItem('proxies.fresh', '1'); App.rerender(); }
          catch (err) { UI.toast('Lỗi: ' + err.message, 'error'); }
        });
      }
    );
    if (!providers.length) { root.innerHTML = `<div class="p-6">${UI.errorBox('Chưa có provider nào đang bật.', 'Tất cả provider đã tắt — bật lại ở trang Providers.')}</div>`; return; }

    // Chế độ "Tất cả provider": chỉ có nghĩa khi >1 provider. Nhớ lựa chọn qua localStorage.
    const canAll = providers.length > 1;
    const allMode = canAll && localStorage.getItem('frpc.proxies.all') === '1';
    const loadList = allMode ? providers : [Store.selectedProvider()].filter(Boolean);
    if (!loadList.length) { root.innerHTML = `<div class="p-6">${UI.errorBox('Chưa chọn provider.')}</div>`; return; }

    const TYPES = ['ALL', 'TCP', 'UDP', 'HTTP', 'HTTPS', 'TCPMUX', 'STCP', 'XTCP', 'SUDP', 'XUDP', 'TCP+UDP', 'STCP+SUDP', 'XTCP+XUDP', 'MC', 'PE'];
    const preConn = sessionStorage.getItem('open.proxyConn'); sessionStorage.removeItem('open.proxyConn');
    const preStatus = sessionStorage.getItem('open.proxyStatus'); sessionStorage.removeItem('open.proxyStatus');
    const state = { type: 'ALL', q: '', client: '', conn: preConn === 'active' ? 'active' : 'all', status: preStatus || 'all', secure: 'all' };

    // results[id] = { status:'loading'|'ok'|'err', proxies:[], error }. Gộp proxy mọi provider,
    // gắn kèm _pid/_pname để lọc + điều hướng đúng provider.
    const results = {};
    const combined = () => {
      const out = [];
      for (const p of loadList) {
        const r = results[p.id];
        if (r && r.status === 'ok') for (const px of r.proxies) out.push({ ...px, _pid: p.id, _pname: p.name });
      }
      return out;
    };

    const HEADERS = [
      ...(allMode ? ['Provider'] : []),
      'Tên', 'Loại', 'Port', { label: 'Kết nối', align: 'right' }, 'Client', { label: 'Network', align: 'right' }, 'Trạng thái', 'Timeline',
    ];
    const rowHtml = (p) => `
      <tr data-pid="${F.escapeHtml(p._pid || '')}" class="border-b border-zinc-800/60 hover:bg-zinc-800/30">
        ${allMode ? `<td class="px-3 py-2 text-xs text-zinc-400 whitespace-nowrap">${F.escapeHtml(p._pname || '')}</td>` : ''}
        <td class="px-3 py-2 font-medium"><button data-open-node-proxy="${F.escapeHtml(p.name)}" title="Sang Node Proxies tìm proxy này" class="text-brand-400 hover:text-brand-300 hover:underline">${F.escapeHtml(p.name)}</button>${p.conf?.secure?.enable ? ` <i class="fa-solid fa-key text-amber-400 text-[11px] align-middle" title="Secure Access — ${F.escapeHtml(F.secureSummary(p.conf.secure, p.type))}"></i>` : ''}</td>
        <td class="px-3 py-2">${F.typeTag(p.type)}</td>
        <td class="px-3 py-2 tabular-nums">${p.conf?.remotePort ?? '—'}</td>
        <td class="px-3 py-2 text-right tabular-nums ${(p.curConns ?? 0) > 0 ? 'text-emerald-400 font-medium' : 'text-zinc-500'}">${p.curConns ?? 0}</td>
        <td class="px-3 py-2 font-mono text-xs">${p.clientId
          ? `<button data-open-client="${F.escapeHtml(p.clientId)}" class="text-brand-400 hover:text-brand-300 hover:underline">${F.escapeHtml(p.clientId)}</button>`
          : '<span class="text-zinc-400">—</span>'}</td>
        <td class="px-3 py-2 text-right text-xs whitespace-nowrap tabular-nums"><span class="text-emerald-400">↓</span> ${F.formatBytes(p.todayTrafficIn)} &nbsp;<span class="text-sky-400">↑</span> ${F.formatBytes(p.todayTrafficOut)}
          <button data-traffic="${F.escapeHtml(p.name)}" title="Xem chi tiết + traffic 7 ngày" class="ml-2 text-brand-400 hover:text-brand-300 hover:underline">Chi tiết</button></td>
        <td class="px-3 py-2">${F.statusPill(p.status)}</td>
        <td class="px-3 py-2">${F.timeline(p.lastStartTime, p.lastCloseTime, { c: 'Bật', u: 'Đóng' })}</td>
      </tr>`;

    const tabHtml = () => TYPES.map((t) => {
      const active = state.type === t;
      return `<button data-type="${t}" class="px-3 py-1 rounded-full text-xs transition ${active ? 'bg-zinc-100 text-zinc-900 font-medium' : 'bg-zinc-800/60 text-zinc-400 hover:text-zinc-200'}">${t}</button>`;
    }).join('');

    const applyFilter = () => combined().filter((p) => {
      const conns = p.curConns ?? 0;
      const q = state.q;
      const matchQ = !q || p.name.toLowerCase().includes(q) || String(p.conf?.remotePort ?? '').includes(q);
      return (state.type === 'ALL' || p.type.toUpperCase() === state.type) &&
        (!state.client || p.clientId === state.client) &&
        (state.status === 'all' || p.status === state.status) &&
        (state.conn === 'all' || (state.conn === 'active' ? conns > 0 : conns === 0)) &&
        (state.secure === 'all' || (state.secure === 'on') === Boolean(p.conf?.secure?.enable)) &&
        matchQ;
    });

    // Cập nhật option động cho lọc trạng thái/client theo dữ liệu đã tải (giữ nguyên lựa chọn hiện tại).
    const syncFilterOptions = () => {
      const rows = combined();
      const statuses = [...new Set(rows.map((p) => p.status).filter(Boolean))].sort();
      const clientIds = [...new Set(rows.map((p) => p.clientId).filter(Boolean))].sort();
      const sf = root.querySelector('#status-filter');
      if (sf) { sf.innerHTML = `<option value="all">Tất cả trạng thái</option>${statuses.map((s) => `<option value="${F.escapeHtml(s)}">${F.escapeHtml(s)}</option>`).join('')}`; sf.value = state.status; }
      const cf = root.querySelector('#client-filter');
      if (cf) { cf.innerHTML = `<option value="">All Clients</option>${clientIds.map((c) => `<option value="${F.escapeHtml(c)}">${F.escapeHtml(c)}</option>`).join('')}`; cf.value = state.client; }
    };

    const draw = () => {
      syncFilterOptions();
      UI.paginatedTable(root.querySelector('#tbl'), { headers: HEADERS, rows: applyFilter().map(rowHtml), emptyText: 'Không có proxy phù hợp.' });
    };

    // Thanh tiến trình tải + báo provider lỗi (chủ yếu cho chế độ Tất cả).
    const updateBanner = () => {
      const el = root.querySelector('#load-banner'); if (!el) return;
      const done = loadList.filter((p) => results[p.id] && results[p.id].status !== 'loading').length;
      const errs = loadList.filter((p) => results[p.id]?.status === 'err');
      const pending = done < loadList.length;
      const parts = [];
      if (allMode || pending) parts.push(`<span class="${pending ? 'text-amber-400' : 'text-zinc-500'}">${pending ? '<span class="inline-block w-3 h-3 border-2 border-amber-500/40 border-t-amber-400 rounded-full animate-spin align-middle mr-1"></span>' : ''}Đã tải ${done}/${loadList.length} provider</span>`);
      for (const p of errs) parts.push(`<span class="text-red-400" title="${F.escapeHtml(results[p.id].error || '')}">✕ ${F.escapeHtml(p.name)}</span>`);
      el.innerHTML = parts.join(' · ');
    };

    const modeToggle = canAll ? `<div class="inline-flex rounded-lg border border-zinc-700 overflow-hidden text-sm shrink-0">
        <button data-mode="one" class="px-3 py-1.5 ${allMode ? 'bg-zinc-800 text-zinc-400 hover:text-zinc-200' : 'bg-zinc-100 text-zinc-900 font-medium'}">Một provider</button>
        <button data-mode="all" class="px-3 py-1.5 ${allMode ? 'bg-zinc-100 text-zinc-900 font-medium' : 'bg-zinc-800 text-zinc-400 hover:text-zinc-200'}">Tất cả (${providers.length})</button>
      </div>` : '';

    root.innerHTML = `<div class="p-6">
      <div class="flex flex-wrap items-center gap-3 mb-3">
        ${modeToggle}
        ${allMode ? '' : UI.selectorBar('provider')}
        <input id="q" placeholder="Tìm theo tên hoặc port..." class="flex-1 min-w-[180px] rounded-lg bg-zinc-800 border border-zinc-700 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none" />
        <select id="status-filter" class="rounded-lg bg-zinc-800 border border-zinc-700 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none"><option value="all">Tất cả trạng thái</option></select>
        <select id="conn-filter" class="rounded-lg bg-zinc-800 border border-zinc-700 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none">
          <option value="all" ${state.conn === 'all' ? 'selected' : ''}>Tất cả kết nối</option>
          <option value="active" ${state.conn === 'active' ? 'selected' : ''}>Có kết nối (&gt;0)</option>
          <option value="idle" ${state.conn === 'idle' ? 'selected' : ''}>Không kết nối (0)</option>
        </select>
        <select id="secure-filter" class="rounded-lg bg-zinc-800 border border-zinc-700 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none">
          <option value="all">Secure: tất cả</option>
          <option value="on">Có khóa (Secure Access)</option>
          <option value="off">Không khóa</option>
        </select>
        <select id="client-filter" class="rounded-lg bg-zinc-800 border border-zinc-700 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none"><option value="">All Clients</option></select>
      </div>
      <div id="load-banner" class="text-xs mb-2"></div>
      <div id="tabs" class="flex flex-wrap gap-2 mb-4">${tabHtml()}</div>
      <div id="tbl"></div>
    </div>`;
    if (!allMode) UI.wireSelector(root);
    draw();
    updateBanner();

    // Nạp từng provider, tối đa 2 cùng lúc; xong cái nào cập nhật bảng cái đó.
    runLimited(loadList, 2, async (p) => {
      results[p.id] = { status: 'loading' };
      updateBanner();
      try {
        const ov = await API.overview(p.id, fresh);
        results[p.id] = ov.reachable ? { status: 'ok', proxies: ov.proxies || [] } : { status: 'err', error: ov.error || 'Không kết nối được' };
      } catch (err) {
        results[p.id] = { status: 'err', error: err.message };
      }
      draw();
      updateBanner();
    });

    root.addEventListener('click', async (e) => {
      const mode = e.target.closest('[data-mode]');
      if (mode) {
        localStorage.setItem('frpc.proxies.all', mode.dataset.mode === 'all' ? '1' : '0');
        return App.rerender();
      }
      const tr = e.target.closest('tr');
      const pid = (tr && tr.dataset.pid) || (loadList[0] && loadList[0].id);
      const tf = e.target.closest('[data-traffic]');
      if (tf) { const px = combined().find((x) => x.name === tf.dataset.traffic && x._pid === pid); return openTrafficModal(pid, px || tf.dataset.traffic); }
      const c = e.target.closest('[data-open-client]');
      if (c) { if (pid) Store.setProvider(pid); sessionStorage.setItem('open.client', c.dataset.openClient); return App.navigate('#/providers/clients'); }
      const np = e.target.closest('[data-open-node-proxy]');
      if (np) {
        const name = np.dataset.openNodeProxy;
        sessionStorage.setItem('node.proxysearch', name);
        const nodes = Store.activeNodes();
        if (nodes.length > 1) {
          np.disabled = true;
          try {
            const res = await Promise.all(nodes.map((n) =>
              API.overview(n.id).then((ov) => ({ id: n.id, has: (ov.proxies || []).some((p) => p.name === name) })).catch(() => ({ id: n.id, has: false }))));
            const owner = res.find((r) => r.has);
            if (owner) Store.setNode(owner.id);
            else UI.toast(`Proxy "${name}" không thuộc node nào được quản lý.`, 'info');
          } catch { /* ignore */ }
        }
        App.navigate('#/nodes/proxies');
      }
    });
    root.querySelector('#q').addEventListener('input', (e) => { state.q = e.target.value.toLowerCase(); draw(); });
    root.querySelector('#status-filter').addEventListener('change', (e) => { state.status = e.target.value; draw(); });
    root.querySelector('#conn-filter').addEventListener('change', (e) => { state.conn = e.target.value; draw(); });
    root.querySelector('#secure-filter').addEventListener('change', (e) => { state.secure = e.target.value; draw(); });
    root.querySelector('#client-filter').addEventListener('change', (e) => { state.client = e.target.value; draw(); });
    root.querySelector('#tabs').addEventListener('click', (e) => {
      const b = e.target.closest('[data-type]'); if (!b) return;
      state.type = b.dataset.type;
      root.querySelector('#tabs').innerHTML = tabHtml();
      draw();
    });
  },
};
