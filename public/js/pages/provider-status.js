/* Provider Status — thông tin server của 1 provider được chọn (ảnh 2). */
window.Pages = window.Pages || {};
Pages['providers/status'] = {
  title: 'Provider Status',
  subtitle: 'Thông tin & cấu hình FRPS',
  async render(root) {
    App.setToolbar(UI.btn('<i class="fa-solid fa-rotate-right"></i>', { size: 'sm', attrs: 'id="refresh"' }),
      (el) => el.querySelector('#refresh')?.addEventListener('click', () => { sessionStorage.setItem('status.fresh', '1'); App.rerender(); }));

    const providers = Store.activeProviders();
    if (!providers.length) { root.innerHTML = `<div class="p-6">${UI.errorBox('Chưa có provider nào đang bật.', 'Tất cả provider đã tắt — bật lại ở trang Providers.')}</div>`; return; }
    const provider = Store.selectedProvider();
    const fresh = sessionStorage.getItem('status.fresh') === '1'; sessionStorage.removeItem('status.fresh');

    // Chế độ "Tất cả": bảng tổng 1 dòng/provider (chỉ >1 provider). Nhớ localStorage.
    if (providers.length > 1 && localStorage.getItem('frpc.provider-status.all') === '1') {
      return renderStatusAll(root, providers, fresh);
    }
    const toggleHtml = providers.length > 1 ? `<div class="inline-flex rounded-lg border border-zinc-700 overflow-hidden text-sm shrink-0">
        <button data-mode="one" class="px-3 py-1.5 bg-zinc-100 text-zinc-900 font-medium">Một provider</button>
        <button data-mode="all" class="px-3 py-1.5 bg-zinc-800 text-zinc-400 hover:text-zinc-200">Tất cả (${providers.length})</button>
      </div>` : '';
    const wireMode = (el) => el.addEventListener('click', (e) => { const m = e.target.closest('[data-mode]'); if (!m) return; localStorage.setItem('frpc.provider-status.all', m.dataset.mode === 'all' ? '1' : '0'); App.rerender(); });

    const bar = `<div class="flex flex-wrap items-center gap-3 mb-4">${toggleHtml}${UI.selectorBar('provider')}</div>`;
    root.innerHTML = `<div class="p-6">${bar}<div id="content">${UI.spinner()}</div></div>`;
    UI.wireSelector(root); wireMode(root);

    const content = root.querySelector('#content');
    const data = await API.overview(provider.id, fresh);
    if (!data.reachable) { content.innerHTML = UI.errorBox('Không kết nối được tới provider.', data.error || ''); return; }
    const info = data.serverInfo || {};
    const s = data.summary || {};
    const F = Fmt;

    const cfgItem = (label, value, accent = '') => `
      <div class="rounded-lg border border-zinc-800 bg-zinc-900/50 px-3 py-2.5">
        <div class="text-[11px] text-zinc-500">${label}</div>
        <div class="text-sm font-medium mt-0.5 ${accent}">${value}</div>
      </div>`;

    const proxyTypes = info.proxyTypeCount || {};
    const typeCards = Object.keys(proxyTypes).length
      ? Object.entries(proxyTypes).map(([t, n]) => `
          <div class="rounded-lg border border-zinc-800 bg-zinc-900/60 px-4 py-3 text-center min-w-[90px]">
            <div class="text-[11px] uppercase text-zinc-500">${F.escapeHtml(t)}</div>
            <div class="text-xl font-semibold mt-0.5">${n}</div>
          </div>`).join('')
      : `<div class="text-sm text-zinc-500">Không có proxy.</div>`;

    content.innerHTML = `
      <div class="space-y-4">
        <div class="grid grid-cols-2 lg:grid-cols-4 gap-3">
          ${UI.statCard({ label: 'Connected clients', value: s.clientCounts ?? 0, icon: '<i class="fa-solid fa-users text-brand-400"></i>', attrs: 'data-goto-clients="1" title="Xem client kết nối"' })}
          ${UI.statCard({ label: 'Active proxies', value: s.onlineProxies ?? 0, sub: `tổng ${s.totalProxies ?? 0}`, icon: '<i class="fa-solid fa-diagram-project text-emerald-400"></i>', attrs: 'data-goto-online="1" title="Xem proxy đang online"' })}
          ${UI.statCard({ label: 'Current connections', value: s.curConns ?? 0, icon: '<i class="fa-solid fa-plug text-sky-400"></i>', attrs: 'data-goto-conn="active" title="Xem proxy đang có kết nối"' })}
          ${UI.statCard({ label: 'Traffic hôm nay', value: F.formatBytes((s.totalTrafficIn||0)+(s.totalTrafficOut||0)), icon: '<i class="fa-solid fa-chart-line text-amber-400"></i>' })}
        </div>

        <div class="grid grid-cols-1 lg:grid-cols-2 gap-4">
          ${UI.card('Network Traffic <span class="text-[11px] text-zinc-500">(hôm nay)</span>', `
            <div class="p-5 grid grid-cols-2 gap-4">
              <div><div class="text-xs text-zinc-500 flex items-center gap-1.5"><i class="fa-solid fa-arrow-down text-emerald-400"></i> Inbound</div><div class="text-2xl font-semibold mt-1">${F.formatBytes(s.totalTrafficIn)}</div></div>
              <div><div class="text-xs text-zinc-500 flex items-center gap-1.5"><i class="fa-solid fa-arrow-up text-sky-400"></i> Outbound</div><div class="text-2xl font-semibold mt-1">${F.formatBytes(s.totalTrafficOut)}</div></div>
            </div>`)}
          ${UI.card('Proxy Types', `<div class="p-5 flex flex-wrap gap-3">${typeCards}</div>`)}
        </div>

        ${UI.card(`Server Configuration <span class="ml-2 text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-400 border border-emerald-500/30">v${F.escapeHtml(info.version || '?')}</span>`, `
          <div class="p-5 grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3">
            ${cfgItem('Bind Port', info.bindPort ?? '—')}
            ${cfgItem('Max Pool Count', info.maxPoolCount ?? '—')}
            ${cfgItem('Max Ports/Client', (info.maxPortsPerClient ? info.maxPortsPerClient : 'no limit'))}
            ${cfgItem('Allow Ports', info.allowPortsStr || 'all')}
            ${cfgItem('TLS Force', info.tlsForce ? '<span class="text-emerald-400">Enabled</span>' : '<span class="text-zinc-400">Disabled</span>')}
            ${cfgItem('Heartbeat Timeout', `${info.heartbeatTimeout ?? info.heartBeatTimeout ?? '—'}s`)}
            ${cfgItem('vhost HTTP Port', info.vhostHTTPPort || '—')}
            ${cfgItem('vhost HTTPS Port', info.vhostHTTPSPort || '—')}
            ${cfgItem('KCP Bind Port', info.kcpBindPort || '—')}
            ${cfgItem('QUIC Bind Port', info.quicBindPort || '—')}
            ${cfgItem('Subdomain Host', info.subdomainHost || '—')}
            ${cfgItem('TCPMux HTTP Connect', info.tcpmuxHTTPConnectPort || '—')}
          </div>`)}
      </div>`;

    // Các stat card bấm được -> điều hướng nhanh (giữ nguyên provider đang chọn)
    content.querySelector('[data-goto-conn]')?.addEventListener('click', () => {
      sessionStorage.setItem('open.proxyConn', 'active');
      App.navigate('#/providers/proxies');
    });
    content.querySelector('[data-goto-online]')?.addEventListener('click', () => {
      sessionStorage.setItem('open.proxyStatus', 'online');
      App.navigate('#/providers/proxies');
    });
    content.querySelector('[data-goto-clients]')?.addEventListener('click', () => {
      App.navigate('#/providers/clients');
    });
  },
};

// Chế độ "Tất cả": bảng tổng 1 dòng/provider. Bấm 1 dòng -> mở chi tiết provider đó.
function renderStatusAll(root, providers, fresh) {
  const F = Fmt;
  const mi = UI.multiInstance({
    kind: 'provider-status', label: 'provider', instances: providers, selected: null, concurrency: 2,
    load: async (p) => { const ov = await API.overview(p.id, fresh); if (!ov.reachable) throw new Error(ov.error || 'Không kết nối được'); return ov; },
    pluck: (ov) => [ov], // 1 dòng = tổng quan của provider đó
  });

  const HEADERS = ['Provider', 'Trạng thái', 'Version', { label: 'Clients', align: 'right' }, { label: 'Proxies', align: 'right' }, { label: 'Conns', align: 'right' }, { label: 'Traffic hôm nay', align: 'right' }, 'Timeline'];
  const rowHtml = (ov) => {
    const s = ov.summary || {};
    const ver = s.version || (ov.serverInfo && ov.serverInfo.version) || '?';
    const inst = Store.getInstance(ov._iid) || {};
    return `<tr data-pid="${F.escapeHtml(ov._iid)}" class="border-b border-zinc-800/60 hover:bg-zinc-800/40 cursor-pointer">
      <td class="px-3 py-2 font-medium">${F.escapeHtml(ov._iname || '')}</td>
      <td class="px-3 py-2"><span class="text-[11px] px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-400 border border-emerald-500/30">Online</span></td>
      <td class="px-3 py-2 text-sm text-zinc-300">v${F.escapeHtml(ver)}</td>
      <td class="px-3 py-2 text-right tabular-nums">${s.clientCounts ?? 0}</td>
      <td class="px-3 py-2 text-right tabular-nums">${s.onlineProxies ?? 0}<span class="text-zinc-600">/${s.totalProxies ?? 0}</span></td>
      <td class="px-3 py-2 text-right tabular-nums ${(s.curConns ?? 0) > 0 ? 'text-emerald-400' : 'text-zinc-400'}">${s.curConns ?? 0}</td>
      <td class="px-3 py-2 text-right text-xs whitespace-nowrap tabular-nums"><span class="text-emerald-400">↓</span> ${F.formatBytes(s.totalTrafficIn)} &nbsp;<span class="text-sky-400">↑</span> ${F.formatBytes(s.totalTrafficOut)}</td>
      <td class="px-3 py-2">${F.timeline(inst.createdAt, inst.updatedAt)}</td>
    </tr>`;
  };

  root.innerHTML = `<div id="status-view" class="p-6">
    <div class="flex flex-wrap items-center gap-3 mb-4">
      <div class="inline-flex rounded-lg border border-zinc-700 overflow-hidden text-sm shrink-0">
        <button data-mode="one" class="px-3 py-1.5 bg-zinc-800 text-zinc-400 hover:text-zinc-200">Một provider</button>
        <button data-mode="all" class="px-3 py-1.5 bg-zinc-100 text-zinc-900 font-medium">Tất cả (${providers.length})</button>
      </div>
      <span class="text-xs text-zinc-500">Bấm 1 dòng để xem chi tiết provider.</span>
    </div>
    <div id="load-banner" class="text-xs mb-2"></div>
    <div id="tbl"></div>
  </div>`;
  const view = root.querySelector('#status-view');
  view.addEventListener('click', (e) => {
    const m = e.target.closest('[data-mode]');
    if (m) { localStorage.setItem('frpc.provider-status.all', m.dataset.mode === 'all' ? '1' : '0'); return App.rerender(); }
    const tr = e.target.closest('tr[data-pid]');
    if (tr) { Store.setProvider(tr.dataset.pid); localStorage.setItem('frpc.provider-status.all', '0'); App.rerender(); }
  });

  const redraw = () => {
    UI.paginatedTable(view.querySelector('#tbl'), { headers: HEADERS, rows: mi.combined().map(rowHtml), emptyText: 'Chưa có dữ liệu.' });
    view.querySelector('#load-banner').innerHTML = mi.bannerHtml();
  };
  redraw();
  mi.run(redraw);
}
