/* Provider Clients — client của 1 provider được chọn (ảnh 3) + chi tiết (ảnh 4). */
window.Pages = window.Pages || {};
Pages['providers/clients'] = {
  title: 'Provider Clients',
  subtitle: 'Client (frpc) kết nối tới FRPS',
  async render(root) {
    App.setToolbar(UI.btn('<i class="fa-solid fa-rotate-right"></i>', { size: 'sm', attrs: 'id="refresh"' }),
      (el) => el.querySelector('#refresh')?.addEventListener('click', () => { sessionStorage.setItem('clients.fresh', '1'); App.rerender(); }));
    const providers = Store.activeProviders();
    if (!providers.length) { root.innerHTML = `<div class="p-6">${UI.errorBox('Chưa có provider nào đang bật.', 'Tất cả provider đã tắt — bật lại ở trang Providers.')}</div>`; return; }
    const provider = Store.selectedProvider();
    // Nếu được điều hướng kèm yêu cầu mở 1 client cụ thể (từ trang Proxies)
    const openKey = sessionStorage.getItem('open.client');
    if (openKey) { sessionStorage.removeItem('open.client'); await renderDetail(root, provider, openKey); return; }
    await renderList(root, providers, provider);
  },
};

function renderList(root, providers, provider) {
  const F = Fmt;
  const fresh = sessionStorage.getItem('clients.fresh') === '1'; sessionStorage.removeItem('clients.fresh');
  const mi = UI.multiInstance({
    kind: 'provider-clients', label: 'provider', instances: providers, selected: provider, concurrency: 2,
    load: async (p) => (await API.clients(p.id, fresh)).clients || [],
    pluck: (clients) => clients,
  });
  const allMode = mi.allMode;

  const HEADERS = ['', ...(allMode ? ['Provider'] : []), 'Client ID', 'Hostname', 'Version', 'Protocol', 'IP', 'Kết nối lúc', 'Trạng thái', 'Timeline'];
  const rowHtml = (c) => `
    <tr data-client="${F.escapeHtml(c.key)}" data-pid="${F.escapeHtml(c._iid || (provider && provider.id) || '')}" class="client-row border-b border-zinc-800/60 hover:bg-zinc-800/40 cursor-pointer">
      <td class="px-3 py-2">${F.reachDot(c.online)}</td>
      ${allMode ? `<td class="px-3 py-2 text-xs text-zinc-400 whitespace-nowrap">${F.escapeHtml(c._iname || '')}</td>` : ''}
      <td class="px-3 py-2 font-medium">${F.escapeHtml(c.key)}</td>
      <td class="px-3 py-2 text-zinc-400">${F.escapeHtml(c.hostname || '—')}</td>
      <td class="px-3 py-2">${c.version ? `<span class="text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-400 border border-emerald-500/30">v${F.escapeHtml(c.version)}</span>` : '—'}</td>
      <td class="px-3 py-2 text-zinc-400">${F.escapeHtml(c.wireProtocol || '—')}</td>
      <td class="px-3 py-2 font-mono text-xs text-zinc-300">${F.escapeHtml(c.clientIP || '—')}</td>
      <td class="px-3 py-2 text-xs text-zinc-500">${F.timeAgo(c.lastConnectedAt)}</td>
      <td class="px-3 py-2">${c.online
        ? '<span class="text-[11px] px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-400 border border-emerald-500/30">Online</span>'
        : '<span class="text-[11px] px-2 py-0.5 rounded-full bg-zinc-600/20 text-zinc-400 border border-zinc-600/40">Offline</span>'}</td>
      <td class="px-3 py-2">${F.timeline(c.firstConnectedAt, c.lastConnectedAt)}</td>
    </tr>`;

  const state = { q: '', status: 'all' };
  const rowsFiltered = () => {
    const q = state.q; const sf = state.status;
    return mi.combined().filter((c) => {
      if (sf === 'online' && !c.online) return false;
      if (sf === 'offline' && c.online) return false;
      return !q || (c.key + (c.hostname || '') + (c.clientIP || '')).toLowerCase().includes(q);
    });
  };

  const statusTabsHtml = () => {
    const all = mi.combined(); const on = all.filter((c) => c.online).length;
    const counts = { all: all.length, online: on, offline: all.length - on };
    return ['all', 'online', 'offline'].map((s) => {
      const labels = { all: 'Tất cả', online: 'Online', offline: 'Offline' };
      const active = state.status === s;
      const dot = s === 'online' ? 'bg-emerald-400' : s === 'offline' ? 'bg-zinc-500' : 'bg-zinc-400';
      return `<button data-status="${s}" class="flex items-center gap-1.5 px-3 py-1 rounded-full border text-xs transition-colors ${active ? 'bg-zinc-200 text-zinc-900 border-zinc-300 font-semibold' : 'bg-zinc-800/60 text-zinc-400 border-zinc-700 hover:text-zinc-200 hover:border-zinc-600'}">
        <span class="w-1.5 h-1.5 rounded-full ${dot}"></span>${labels[s]} <span class="ml-0.5 text-zinc-500">${counts[s]}</span>
      </button>`;
    }).join('');
  };

  root.innerHTML = `<div id="clients-view" class="p-6">
    <div class="flex flex-wrap items-center gap-3 mb-4">
      ${mi.toggleHtml()}
      ${allMode ? '' : UI.selectorBar('provider')}
      <div id="status-tabs" class="flex items-center gap-1.5"></div>
      <input id="client-search" placeholder="Tìm client..." class="ml-auto rounded-lg bg-zinc-800 border border-zinc-700 px-3 py-2 text-sm w-64 focus:border-brand-500 focus:outline-none" />
    </div>
    <div id="load-banner" class="text-xs mb-2"></div>
    <div id="tbl"></div>
  </div>`;
  if (!allMode) UI.wireSelector(root);
  mi.wireToggle(root);

  const view = root.querySelector('#clients-view');
  const redraw = () => {
    UI.paginatedTable(view.querySelector('#tbl'), { headers: HEADERS, rows: rowsFiltered().map(rowHtml), emptyText: 'Chưa có client nào kết nối.' });
    view.querySelector('#status-tabs').innerHTML = statusTabsHtml();
    view.querySelector('#load-banner').innerHTML = mi.bannerHtml();
  };
  redraw();
  mi.run(redraw);

  const search = view.querySelector('#client-search');
  search?.addEventListener('input', () => { state.q = search.value.toLowerCase(); redraw(); });

  view.addEventListener('click', (e) => {
    const tab = e.target.closest('[data-status]');
    if (tab) { state.status = tab.dataset.status; redraw(); return; }
    const row = e.target.closest('.client-row'); if (!row) return;
    const prov = Store.getInstance(row.dataset.pid) || provider;
    renderDetail(root, prov, row.dataset.client);
  });
}

async function renderDetail(root, provider, key) {
  const F = Fmt;
  root.innerHTML = UI.spinner('Đang tải client...');
  const { client, proxies, curConns } = await API.client(provider.id, key);

  const info = (label, value) => `<div><span class="text-zinc-500 text-xs">${label}:</span> <span class="text-sm font-medium">${value}</span></div>`;
  const rows = proxies.map((p) => `
    <tr class="border-b border-zinc-800/60 hover:bg-zinc-800/30">
      <td class="px-3 py-2 font-medium">${F.escapeHtml(p.name)}</td>
      <td class="px-3 py-2">${F.typeTag(p.type)}</td>
      <td class="px-3 py-2">${F.statusPill(p.status)}</td>
      <td class="px-3 py-2 text-right tabular-nums">${p.curConns ?? 0}</td>
      <td class="px-3 py-2 text-right tabular-nums text-emerald-400">${F.formatBytes(p.todayTrafficIn)}</td>
      <td class="px-3 py-2 text-right tabular-nums text-sky-400">${F.formatBytes(p.todayTrafficOut)}</td>
    </tr>`);

  root.innerHTML = `<div class="p-6 space-y-4">
    <button id="back" class="text-sm text-zinc-400 hover:text-zinc-200"><i class="fa-solid fa-arrow-left"></i> Clients</button>
    <div class="rounded-xl border border-zinc-800 bg-zinc-900/50 p-5">
      <div class="flex items-center justify-between flex-wrap gap-3">
        <div class="flex items-center gap-3">
          <div class="w-12 h-12 rounded-lg bg-brand-600/80 flex items-center justify-center font-semibold">${F.escapeHtml((client.hostname || client.key || '?').slice(0,2))}</div>
          <div>
            <div class="flex items-center gap-2">
              <span class="font-semibold">${F.escapeHtml(client.key)}</span>
              <span class="text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-400 border border-emerald-500/30">v${F.escapeHtml(client.version || '?')}</span>
              <span class="text-[10px] px-1.5 py-0.5 rounded bg-zinc-700/40 text-zinc-300">Protocol ${F.escapeHtml(client.wireProtocol || '?')}</span>
            </div>
            <div class="text-sm text-zinc-500 mt-0.5">${F.escapeHtml(client.clientIP || '')} ${client.hostname ? '· ' + F.escapeHtml(client.hostname) : ''}</div>
          </div>
        </div>
        <span class="text-[11px] px-2.5 py-1 rounded-full ${client.online ? 'bg-emerald-500/15 text-emerald-400 border border-emerald-500/30' : 'bg-zinc-600/20 text-zinc-400 border border-zinc-600/40'}">${client.online ? 'Online' : 'Offline'}</span>
      </div>
      <div class="flex flex-wrap gap-x-8 gap-y-2 mt-4 pt-4 border-t border-zinc-800">
        ${info('Connections', curConns ?? 0)}
        ${info('Run ID', F.escapeHtml(client.runID || '—'))}
        ${info('Protocol', F.escapeHtml(client.wireProtocol || '—'))}
        ${info('First Connected', F.timeAgo(client.firstConnectedAt))}
        ${info('Connected', F.timeAgo(client.lastConnectedAt))}
      </div>
    </div>
    <div id="proxy-tbl"></div>
  </div>`;

  UI.paginatedTable(root.querySelector('#proxy-tbl'), {
    headers: ['Tên', 'Loại', 'Trạng thái', { label: 'Kết nối', align: 'right' }, { label: 'Vào', align: 'right' }, { label: 'Ra', align: 'right' }],
    rows, emptyText: 'Client chưa có proxy nào.',
  });

  root.querySelector('#back').addEventListener('click', () => renderList(root, Store.activeProviders(), provider));
}
