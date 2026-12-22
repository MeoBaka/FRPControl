/* Provider · Firewall — cấu hình firewall NATIVE của frps (fork): rules + blacklist provider. */
window.Pages = window.Pages || {};

const FW_DEFAULT_PROVIDER = () => ({
  mode: 'off', frpControlURL: '', frpControlAPIKey: '',
  url: '', method: 'GET', body: '', headers: {}, blockedPath: 'results.0.blacklisted',
  reasonPath: 'results.0.reason',
  cacheTTLSec: 300, timeoutMs: 800, failOpen: false, insecureTLS: false, blocking: false,
});

// ---- Anti-Attack (fork): giới hạn tần suất theo NGUỒN, chạy SAU luật + provider ----
// Mặc định lấy đúng theo normalize() của fork để bật lên là dùng được ngay, không phải tự đoán số.
const AA_TIERS = [
  { key: 'tcp', label: 'TCP', desc: 'Đếm KẾT NỐI. Áp cho proxy tcp/stcp/xtcp và nửa tcp của tcp+udp.' },
  { key: 'http', label: 'HTTP', desc: 'Đếm REQUEST (không phải kết nối) — vhost dùng chung connection theo route.' },
  { key: 'udp', label: 'UDP', desc: 'Đếm GÓI TIN + BYTE. Áp cho udp, pe (Minecraft Bedrock) và nửa udp của tcp+udp.' },
  { key: 'control', label: 'Control port', desc: 'Cổng bindPort. Cẩn thận: work connection của frpc cũng vào đây (poolCount) — đặt thấp sẽ bóp nghẹt client lành.' },
  { key: 'web', label: 'Dashboard', desc: 'Cổng webServer của frps — chống dò mật khẩu.' },
  { key: 'ssh', label: 'SSH gateway', desc: 'Cổng ssh tunnel gateway.' },
];
const AA_DEFAULTS = () => ({
  enabled: false,
  graceSeconds: 0,
  tcp: { enabled: false, windowMs: 5000, maxPerWindow: 4, banViolations: 3, banSeconds: 60, idleForgetMs: 40000, maxTracked: 65536, subnetMaxPerWindow: 0, globalMaxPerWindow: 0, maxConcurrent: 0 },
  http: { enabled: false, windowMs: 10000, maxPerWindow: 120, banViolations: 5, banSeconds: 120, idleForgetMs: 60000, maxTracked: 65536, subnetMaxPerWindow: 0, globalMaxPerWindow: 0, maxConcurrent: 0, retryAfterSec: 0 },
  udp: { enabled: false, windowMs: 1000, maxPacketsPerWindow: 500, maxBytesPerWindow: 50000, globalMaxPacketsPerWindow: 0, globalMaxBytesPerWindow: 0, idleForgetMs: 30000, maxTracked: 65536 },
  control: { protect: false, enabled: false, windowMs: 5000, maxPerWindow: 200, banViolations: 3, banSeconds: 60, idleForgetMs: 40000, maxTracked: 65536, subnetMaxPerWindow: 0, globalMaxPerWindow: 0, maxConcurrent: 0 },
  web: { protect: false, enabled: false, windowMs: 5000, maxPerWindow: 60, banViolations: 3, banSeconds: 300, idleForgetMs: 60000, maxTracked: 65536, subnetMaxPerWindow: 0, globalMaxPerWindow: 0, maxConcurrent: 0 },
  ssh: { protect: false, enabled: false, windowMs: 5000, maxPerWindow: 10, banViolations: 3, banSeconds: 300, idleForgetMs: 60000, maxTracked: 65536, subnetMaxPerWindow: 0, globalMaxPerWindow: 0, maxConcurrent: 0 },
  attack: { enabled: false, connectionsPerSec: 40, cooldownSec: 60, initialTimeoutMs: 2000, initialBufferLimitBytes: 65536 },
  trust: { enabled: false, afterMs: 300000, minBytes: 4096, forSeconds: 86400, maxTracked: 65536 },
  strikes: { enabled: false, protocolFailures: 3, emptyConnections: 6, emptyBytes: 64, banSeconds: 600, forgetMs: 3600000, maxTracked: 65536 },
});
/** Trộn cấu hình frps trả về lên default (giữ số fork đã normalize, bù field còn thiếu). */
function aaMerge(src) {
  const d = AA_DEFAULTS();
  const s = src || {};
  const out = { enabled: Boolean(s.enabled), graceSeconds: Number(s.graceSeconds) || 0 };
  for (const k of ['tcp', 'http', 'udp', 'control', 'web', 'ssh', 'attack', 'trust', 'strikes']) out[k] = { ...d[k], ...(s[k] || {}) };
  return out;
}

Pages['providers/firewall'] = {
  title: 'Provider Firewall',
  subtitle: 'Firewall native của frps: luật theo IP/CIDR/tên miền + port đích → reputation provider → default policy',
  async render(root) {
    const F = Fmt;
    const providers = Store.activeProviders();
    const canUpdate = Store.can('providers.update');

    if (!providers.length) { root.innerHTML = `<div class="p-6">${UI.errorBox('Chưa có provider nào đang bật.')}</div>`; return; }
    const provider = Store.selectedProvider();

    root.innerHTML = `<div class="p-6">
      <div class="flex flex-wrap items-center gap-3 mb-4">${UI.selectorBar('provider')}</div>
      <div id="fw-body">${UI.spinner()}</div>
    </div>`;
    UI.wireSelector(root);
    if (!provider) return;

    const body = root.querySelector('#fw-body');
    let snap;
    // Ba thế hệ frps, nhận diện ĐỘC LẬP từng field có trong GET /api/firewall:
    //   cũ            -> rule khớp proxy+user, không có controlPort
    //   +controlPort  -> rule khớp PORT đích, bảo vệ được bindPort
    //   +webPort      -> bảo vệ thêm cổng dashboard của frps
    // Tách riêng để bản trung gian (có controlPort, chưa có webPort) vẫn hiện đúng.
    let isNew = false;
    let hasWebPort = false;
    let hasAA = false;      // bản có Anti-Attack (giới hạn tần suất + ban tự động)
    let hasKernelBan = false;
    // Bản firewall MỚI (đã bỏ Anti-Attack): vẫn có rule theo tên miền + domainRefreshSec + provider.blocking,
    // thêm GET /api/firewall/provider. Config KHÔNG có field nào phân biệt nó với bản 1.8.45 (frps lược
    // domainRefreshSec/blocking khi = 0/false), nên nhận diện bằng chính endpoint provider — backend trả
    // { supported:false } khi frps cũ không có endpoint đó.
    let hasDomains = false;     // rule theo tên miền + chu kỳ phân giải DNS
    let hasProviderApi = false; // có GET /api/firewall/provider (ngữ nghĩa provider mới)
    let provStatus = null;
    try {
      const s = await API.providerFirewall(provider.id);
      isNew = Object.prototype.hasOwnProperty.call(s, 'controlPort');
      hasWebPort = Object.prototype.hasOwnProperty.call(s, 'webPort');
      hasAA = Object.prototype.hasOwnProperty.call(s, 'antiAttacker');
      hasKernelBan = Object.prototype.hasOwnProperty.call(s, 'kernelBan');
      if (isNew && !hasAA) {
        try { provStatus = await API.providerFirewallProviderStatus(provider.id); hasProviderApi = provStatus?.supported === true; }
        catch { provStatus = null; }
      }
      hasDomains = hasAA || hasProviderApi || Object.prototype.hasOwnProperty.call(s, 'domainRefreshSec');
      snap = {
        enabled: Boolean(s.enabled),
        default: s.default === 'deny' ? 'deny' : 'allow',
        rules: Array.isArray(s.rules) ? s.rules : [],
        provider: { ...FW_DEFAULT_PROVIDER(), ...(s.provider || {}) },
      };
      if (isNew) snap.controlPort = Boolean(s.controlPort);
      if (hasWebPort) snap.webPort = Boolean(s.webPort);
      if (hasAA) snap.antiAttacker = aaMerge(s.antiAttacker);
      // Bản mới: frps coi <=0 là 60 giây và không trả field khi chưa đặt -> hiện đúng giá trị hiệu lực.
      if (hasDomains) snap.domainRefreshSec = Number(s.domainRefreshSec) || (hasProviderApi ? 60 : 0);
      if (hasKernelBan) snap.kernelBan = { enabled: Boolean(s.kernelBan?.enabled), backend: s.kernelBan?.backend || 'auto' };
      if (!snap.provider.headers) snap.provider.headers = {};
    } catch (err) {
      const hint = /404/.test(err.message) ? 'frps này có thể là bản chuẩn/cũ (không có firewall API). Cần fork Meobaka.' : err.message;
      body.innerHTML = UI.errorBox('Không lấy được cấu hình firewall.', hint);
      return;
    }

    const esc = F.escapeHtml;
    const inp = (val, attrs = '', ph = '') => `<input value="${esc(String(val ?? ''))}" placeholder="${esc(ph)}" ${attrs} class="w-full rounded-lg bg-zinc-800 border border-zinc-700 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none" />`;

    // ---- Khối provider (nguồn reputation) ----
    const providerFieldsHtml = () => {
      const p = snap.provider;
      if (p.mode === 'off') return '<p class="text-xs text-zinc-500">Tắt — chỉ dùng luật thủ công + default policy.</p>';
      let inner = '';
      if (p.mode === 'frpcontrol') {
        inner = `<div class="grid grid-cols-1 gap-3">
          <label class="block"><span class="text-xs text-zinc-400">FRPControl URL (base)</span>${inp(p.frpControlURL, 'data-p="frpControlURL"', 'https://163.61.182.135:7002')}</label>
          <label class="block"><span class="text-xs text-zinc-400">API key</span>${inp(p.frpControlAPIKey, 'data-p="frpControlAPIKey" type="password"', 'fwk_xxx')}</label>
          <p class="text-[11px] text-zinc-500">frps gọi <span class="font-mono">POST {url}/api/fw/check</span> kèm header <span class="font-mono">X-API-Key</span> và đọc <span class="font-mono">results.0.blacklisted</span>. Tạo API key ở <b>System → Firewall</b> (cần bật Firewall API).</p>
        </div>`;
      } else if (p.mode === 'custom') {
        inner = `<div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <label class="block sm:col-span-2"><span class="text-xs text-zinc-400">URL (dùng {ip})</span>${inp(p.url, 'data-p="url"', 'https://host/api/check?ip={ip}')}</label>
          <label class="block"><span class="text-xs text-zinc-400">Method</span>
            <select data-p="method" class="w-full rounded-lg bg-zinc-800 border border-zinc-700 px-3 py-2 text-sm">
              <option value="GET" ${p.method !== 'POST' ? 'selected' : ''}>GET</option>
              <option value="POST" ${p.method === 'POST' ? 'selected' : ''}>POST</option>
            </select></label>
          <label class="block sm:col-span-2 ${p.method === 'POST' ? '' : 'hidden'}" data-post-only><span class="text-xs text-zinc-400">POST body (dùng {ip})</span>${inp(p.body, 'data-p="body"', '{"ips":["{ip}"]}')}</label>
          <label class="block sm:col-span-2"><span class="text-xs text-zinc-400">Headers (mỗi dòng "Key: value")</span>
            <textarea data-p="headers" rows="2" class="w-full rounded-lg bg-zinc-800 border border-zinc-700 px-3 py-2 text-sm font-mono focus:border-brand-500 focus:outline-none" placeholder="X-API-Key: fwk_xxx">${esc(Object.entries(p.headers || {}).map(([k, v]) => `${k}: ${v}`).join('\n'))}</textarea></label>
          <label class="block sm:col-span-2"><span class="text-xs text-zinc-400">Blocked JSON path (dot, hỗ trợ {ip} + index)</span>${inp(p.blockedPath, 'data-p="blockedPath"', 'results.0.blacklisted')}</label>
          <label class="block sm:col-span-2"><span class="text-xs text-zinc-400">Reason JSON path (tùy chọn)</span>${inp(p.reasonPath, 'data-p="reasonPath"', 'results.0.reason')}
            <span class="block text-[11px] text-zinc-500 mt-1">Chuỗi lý do để frps ghi vào log khi chặn. Bỏ trống thì log chỉ ghi <span class="font-mono">reputation</span>.</span></label>
        </div>`;
      }
      const common = `<div class="grid grid-cols-2 sm:grid-cols-4 gap-3 mt-3 pt-3 border-t border-zinc-800">
        <label class="block"><span class="text-xs text-zinc-400">Cache TTL (s)</span>${inp(p.cacheTTLSec, 'data-p="cacheTTLSec" type="number"', '300')}</label>
        <label class="block"><span class="text-xs text-zinc-400">Timeout (ms)</span>${inp(p.timeoutMs, 'data-p="timeoutMs" type="number"', '800')}</label>
        <label class="flex items-center gap-2 text-sm text-zinc-300 pt-5"><input type="checkbox" data-p="failOpen" ${p.failOpen ? 'checked' : ''} class="rounded bg-zinc-800 border-zinc-700"/> Fail-open <span class="text-[11px] text-zinc-500">${hasProviderApi ? '(IP chưa từng được trả lời + provider lỗi = cho qua)' : '(lỗi = cho qua)'}</span></label>
        <label class="flex items-center gap-2 text-sm text-zinc-300 pt-5"><input type="checkbox" data-p="insecureTLS" ${p.insecureTLS ? 'checked' : ''} class="rounded bg-zinc-800 border-zinc-700"/> Insecure TLS <span class="text-[11px] text-zinc-500">(self-signed)</span></label>
        ${hasDomains ? `<label class="flex items-start gap-2 text-sm text-zinc-300 col-span-2 sm:col-span-4"><input type="checkbox" data-p="blocking" ${p.blocking ? 'checked' : ''} class="mt-0.5 rounded bg-zinc-800 border-zinc-700"/>
          <span>Blocking — IP mới phải <b>chờ câu trả lời đầu tiên</b>
            <span class="block text-[11px] text-zinc-500 mt-0.5">Chỉ áp cho proxy, chờ tối đa bằng Timeout. Tắt (mặc định): IP mới được cho qua ngay, frps hỏi provider ở nền và chặn từ kết nối sau nếu IP bẩn.</span></span></label>` : ''}
      </div>
      ${hasProviderApi ? `<div class="mt-3 rounded-lg bg-zinc-800/40 border border-zinc-700/60 p-2.5 text-[11px] text-zinc-400 leading-relaxed">
        <b class="text-zinc-300">Cách bản frps này dùng provider:</b> cổng <b>control</b> và <b>dashboard</b> không bao giờ bị chặn hay phải chờ vì provider lỗi. <b>Proxy</b> giữ câu trả lời gần nhất của từng IP: hết Cache TTL thì hỏi lại ở nền, provider chết thì câu cũ còn hiệu lực tối đa 24 giờ. Fail-open chỉ quyết định với IP <b>chưa từng</b> có câu trả lời. Đổi bất kỳ field nào ở đây rồi Lưu sẽ xóa cache; <b>default = deny</b> thì không hỏi provider.
      </div>` : ''}`;
      return inner + common;
    };

    // ---- Bảng rules ----
    const expiryText = (exp) => {
      if (!exp) return '<span class="text-zinc-300">vĩnh viễn</span>';
      const d = Math.round((exp - Date.now() / 1000) / 86400);
      return d <= 0 ? '<span class="text-zinc-600">hết hạn</span>' : `<span class="text-amber-400">${d}d</span>`;
    };
    // Cột giữa: bản mới = Port (IP nguồn + port đích); bản cũ = Proxy + User.
    const matchCols = (isNew ? 1 : 2) + (hasAA ? 1 : 0); // +1 cho cột Tin cậy (bản có Anti-Attack)
    const rulesHeadHtml = () => (isNew
      ? '<th class="px-3 py-1.5 text-left">Port</th>' + (hasAA ? '<th class="px-3 py-1.5 text-left">Tin cậy</th>' : '')
      : '<th class="px-3 py-1.5 text-left">Proxy</th><th class="px-3 py-1.5 text-left">User</th>');
    const fcwl = (r) => typeof r.id === 'string' && r.id.startsWith('fcwl-'); // rule allow do Sync Firewall tạo
    const rulesBodyHtml = () => {
      if (!snap.rules.length) return `<tr><td colspan="${5 + matchCols}" class="px-3 py-6 text-center text-zinc-500 text-sm">Chưa có luật — chỉ áp provider + default policy.</td></tr>`;
      return snap.rules.map((r, i) => `<tr class="border-b border-zinc-800/60">
        <td class="px-3 py-2"><span class="text-[10px] font-semibold uppercase px-1.5 py-0.5 rounded ${r.action === 'allow' ? 'bg-emerald-500/15 text-emerald-400' : 'bg-red-500/15 text-red-400'}">${esc(r.action)}</span></td>
        <td class="px-3 py-2 font-mono text-xs">${esc(r.cidr || 'any')}${fcwl(r) ? ' <span class="ml-1 rounded bg-sky-500/15 px-1.5 py-0.5 font-sans text-[10px] text-sky-300" title="Rule do FRPControl quản lý (System → Firewall → Sync Firewall). Sửa whitelist ở đó; sửa tay ở đây sẽ bị ghi đè.">FRPControl</span>' : ''}</td>
        ${isNew
          ? `<td class="px-3 py-2 font-mono text-xs">${esc(r.port || 'all')}</td>`
          : `<td class="px-3 py-2 text-xs">${esc(r.proxy || 'any')}</td><td class="px-3 py-2 text-xs">${esc(r.user || 'any')}</td>`}
        ${hasAA ? `<td class="px-3 py-2 text-xs">${r.trusted ? '<span class="text-amber-400" title="Miễn TOÀN BỘ: rate limit, ban và reputation provider">có</span>' : '<span class="text-zinc-600">—</span>'}</td>` : ''}
        <td class="px-3 py-2 text-xs">${expiryText(r.expiresAt)}</td>
        <td class="px-3 py-2 text-xs text-zinc-400">${esc(r.note || '')}</td>
        <td class="px-3 py-2 text-right whitespace-nowrap">
          ${canUpdate ? `${UI.btn('Lên', { size: 'sm', attrs: `data-up="${i}" ${i === 0 ? 'disabled' : ''}` })} ${UI.btn('Sửa', { size: 'sm', attrs: `data-edit="${i}" ${fcwl(r) ? 'disabled title="Rule do FRPControl quản lý — sửa whitelist ở System → Firewall"' : ''}` })} ${UI.btn('Xóa', { size: 'sm', variant: 'danger', attrs: `data-del="${i}"` })}` : ''}
        </td></tr>`).join('');
    };
    const drawRules = () => { body.querySelector('#fw-rules-body').innerHTML = rulesBodyHtml(); };

    // ================= Anti-Attack =================
    const num = (n) => Number(n || 0).toLocaleString('vi-VN');
    const ms = (v) => (v >= 1000 ? `${v / 1000}s` : `${v}ms`);
    // Tóm tắt 1 dòng cho mỗi tier — đủ để liếc qua biết đang siết cỡ nào, chi tiết nằm trong modal.
    const tierSummary = (key) => {
      const p = snap.antiAttacker[key];
      if (key === 'udp') return `${num(p.maxPacketsPerWindow)} gói + ${num(p.maxBytesPerWindow)} byte / ${ms(p.windowMs)}`;
      const extra = [];
      if (p.subnetMaxPerWindow) extra.push(`subnet ${num(p.subnetMaxPerWindow)}`);
      if (p.globalMaxPerWindow) extra.push(`toàn cục ${num(p.globalMaxPerWindow)}`);
      if (p.maxConcurrent) extra.push(`đồng thời ${num(p.maxConcurrent)}`);
      return `${num(p.maxPerWindow)} lần / ${ms(p.windowMs)} · ban ${p.banSeconds}s sau ${p.banViolations} cửa sổ${extra.length ? ` · ${extra.join(' · ')}` : ''}`;
    };
    const tierOn = (key) => {
      const p = snap.antiAttacker[key];
      return ['control', 'web', 'ssh'].includes(key) ? Boolean(p.protect) : Boolean(p.enabled);
    };
    const aaTierRows = () => AA_TIERS.map((t) => `<tr class="border-b border-zinc-800/60">
      <td class="px-3 py-2">
        <button type="button" data-aa-toggle="${t.key}" role="switch" aria-checked="${tierOn(t.key)}" ${canUpdate ? '' : 'disabled'} class="align-middle relative inline-flex h-5 w-9 items-center rounded-full transition-colors ${tierOn(t.key) ? 'bg-brand-600' : 'bg-zinc-600'}"><span class="inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${tierOn(t.key) ? 'translate-x-4' : 'translate-x-1'}"></span></button>
      </td>
      <td class="px-3 py-2 font-medium whitespace-nowrap">${t.label}</td>
      <td class="px-3 py-2 text-[11px] text-zinc-500 max-w-md">${t.desc}</td>
      <td class="px-3 py-2 text-xs ${tierOn(t.key) ? 'text-zinc-300' : 'text-zinc-600'} font-mono whitespace-nowrap">${esc(tierSummary(t.key))}</td>
      <td class="px-3 py-2 text-right">${canUpdate ? UI.btn('Chỉnh', { size: 'sm', attrs: `data-aa-edit="${t.key}"` }) : ''}</td>
    </tr>`).join('');

    const aaCard = () => {
      const a = snap.antiAttacker;
      const chk = (id, on, label, hint) => `<label class="flex items-start gap-2 text-sm text-zinc-300">
        <input type="checkbox" id="${id}" ${on ? 'checked' : ''} ${canUpdate ? '' : 'disabled'} class="mt-0.5 rounded bg-zinc-800 border-zinc-700"/>
        <span>${label}${hint ? `<span class="block text-[11px] text-zinc-500 mt-0.5">${hint}</span>` : ''}</span></label>`;
      const n = (id, val, w = 'w-28') => `<input type="number" id="${id}" value="${esc(String(val ?? 0))}" ${canUpdate ? '' : 'disabled'} class="${w} rounded-lg bg-zinc-800 border border-zinc-700 px-2 py-1.5 text-sm focus:border-brand-500 focus:outline-none" />`;
      return UI.card('Anti-Attack <span class="text-[11px] font-normal text-zinc-500">(giới hạn tần suất theo nguồn — chạy SAU luật &amp; provider)</span>', `<div class="p-4 space-y-4">
        <div class="flex flex-wrap items-center gap-4">
          <label class="flex items-center gap-2 text-sm text-zinc-300"><span>Bật Anti-Attack</span>
            <input type="checkbox" id="aa-enabled" ${a.enabled ? 'checked' : ''} ${canUpdate ? '' : 'disabled'} class="rounded bg-zinc-800 border-zinc-700"/></label>
          <label class="flex items-center gap-2 text-xs text-zinc-400">Ân hạn sau khi frps khởi động (giây) ${n('aa-grace', a.graceSeconds, 'w-24')}</label>
          <span class="text-[11px] text-zinc-500">Lúc frps vừa chạy, mọi frpc kết nối lại cùng lúc — ân hạn tránh tự ban chính client của mình.</span>
        </div>
        <p class="text-[11px] text-zinc-400 leading-relaxed">Luật trả lời <b>"ai được vào"</b>; phần này trả lời <b>"có hỏi quá thường xuyên không"</b> — thứ mà không danh sách địa chỉ nào diễn tả được. Không chặn được gói tin (bắt tay TCP đã xong), nhưng từ chối với chi phí gần bằng 0 và đóng bằng RST.</p>

        <div class="overflow-x-auto border-t border-zinc-800 pt-3"><table class="w-full text-sm">
          <thead class="text-xs text-zinc-500"><tr><th class="px-3 py-1.5 text-left">Bật</th><th class="px-3 py-1.5 text-left">Tầng</th><th class="px-3 py-1.5 text-left">Áp cho</th><th class="px-3 py-1.5 text-left">Ngưỡng hiện tại</th><th></th></tr></thead>
          <tbody id="aa-tiers">${aaTierRows()}</tbody>
        </table></div>

        <div class="grid grid-cols-1 lg:grid-cols-3 gap-3 border-t border-zinc-800 pt-3">
          <div class="rounded-lg border border-zinc-800 p-3 space-y-2">
            ${chk('aa-attack-en', a.attack.enabled, 'Chế độ bị tấn công', 'Bật các biện pháp MẠNH nhưng tốn kém, chỉ khi lưu lượng vượt ngưỡng.')}
            <div class="grid grid-cols-2 gap-2 text-[11px] text-zinc-400">
              <label>Ngưỡng (kết nối/giây)${n('aa-attack-cps', a.attack.connectionsPerSec, 'w-full')}</label>
              <label>Hạ nhiệt (giây)${n('aa-attack-cd', a.attack.cooldownSec, 'w-full')}</label>
              <label>Timeout bắt tay (ms)${n('aa-attack-to', a.attack.initialTimeoutMs, 'w-full')}</label>
              <label>Buffer tối đa (byte)${n('aa-attack-buf', a.attack.initialBufferLimitBytes, 'w-full')}</label>
            </div>
            <p class="text-[10px] text-zinc-600 leading-relaxed">Timeout ngắn = chống slowloris rẻ nhất, nhưng cắt cả client chậm mà thật — nên chỉ bật khi đang bị tấn công. Buffer thì luôn có hiệu lực.</p>
          </div>
          <div class="rounded-lg border border-zinc-800 p-3 space-y-2">
            ${chk('aa-trust-en', a.trust.enabled, 'Tin nguồn đã cư xử tốt', 'Nguồn đã dùng thật sẽ được MIỄN mọi giới hạn — nhờ vậy mới dám siết chặt.')}
            <div class="grid grid-cols-2 gap-2 text-[11px] text-zinc-400">
              <label>Sau khi kết nối (ms)${n('aa-trust-after', a.trust.afterMs, 'w-full')}</label>
              <label>Tối thiểu (byte)${n('aa-trust-bytes', a.trust.minBytes, 'w-full')}</label>
              <label>Miễn trong (giây)${n('aa-trust-for', a.trust.forSeconds, 'w-full')}</label>
              <label>Nhớ tối đa${n('aa-trust-max', a.trust.maxTracked, 'w-full')}</label>
            </div>
          </div>
          <div class="rounded-lg border border-zinc-800 p-3 space-y-2">
            ${chk('aa-strike-en', a.strikes.enabled, 'Điểm phạt (không theo lưu lượng)', 'Bắt kẻ quét cổng: kết nối rồi đi ngay, hoặc nói sai giao thức frp.')}
            <div class="grid grid-cols-2 gap-2 text-[11px] text-zinc-400">
              <label>Lỗi giao thức${n('aa-strike-proto', a.strikes.protocolFailures, 'w-full')}</label>
              <label>Kết nối rỗng${n('aa-strike-empty', a.strikes.emptyConnections, 'w-full')}</label>
              <label>Ngưỡng "rỗng" (byte)${n('aa-strike-bytes', a.strikes.emptyBytes, 'w-full')}</label>
              <label>Ban (giây)${n('aa-strike-ban', a.strikes.banSeconds, 'w-full')}</label>
            </div>
          </div>
        </div>

        ${hasKernelBan ? `<div class="border-t border-zinc-800 pt-3 flex flex-wrap items-center gap-4">
          ${chk('aa-kb-en', snap.kernelBan.enabled, 'Chặn ở tầng nhân (kernel ban)', 'Nhờ firewall của HĐH drop gói của nguồn bị ban — chặn trước cả bắt tay TCP. Cần ipset/iptables trên máy chủ.')}
          <label class="flex items-center gap-2 text-xs text-zinc-400">Backend
            <select id="aa-kb-backend" ${canUpdate ? '' : 'disabled'} class="rounded-lg bg-zinc-800 border border-zinc-700 px-2 py-1.5 text-sm">
              ${['auto', 'ipset', 'off'].map((b) => `<option value="${b}" ${snap.kernelBan.backend === b ? 'selected' : ''}>${b}</option>`).join('')}
            </select></label>
        </div>` : ''}

        <div class="border-t border-zinc-800 pt-3">
          <div class="flex items-center justify-between gap-3 mb-2">
            <span class="text-sm text-zinc-300">Trạng thái đang chạy</span>
            <span class="flex items-center gap-2">
              ${UI.btn('Làm mới', { size: 'sm', attrs: 'id="aa-status-refresh"' })}
              ${canUpdate ? UI.btn('Gỡ toàn bộ ban', { size: 'sm', variant: 'danger', attrs: 'id="aa-clear-bans"' }) : ''}
            </span>
          </div>
          <div id="aa-status" class="text-xs text-zinc-500">Đang tải…</div>
        </div>
      </div>`);
    };
    const drawProvider = () => { body.querySelector('#fw-provider-fields').innerHTML = providerFieldsHtml(); wireProviderInputs(); };

    body.innerHTML = `
      <div class="flex items-center justify-between gap-3 mb-4">
        <div class="text-sm text-zinc-400">Thứ tự áp dụng: <b>luật thủ công</b> → <b>provider</b> (nếu bật) → <b>default policy</b>.</div>
        <label class="flex items-center gap-2 text-sm text-zinc-300"><span>Bật firewall</span>
          <input type="checkbox" id="fw-enabled" ${snap.enabled ? 'checked' : ''} ${canUpdate ? '' : 'disabled'} class="rounded bg-zinc-800 border-zinc-700"/></label>
      </div>

      ${isNew ? UI.card('Phạm vi áp dụng (Scope)', `<div class="p-4 space-y-3">
        <p class="text-[11px] text-zinc-400 leading-relaxed">Luật khớp theo <b>IP nguồn</b> + <b>port đích trên frps</b> (tcp, udp, http, https, mc, pe, tcpmux, tcp+udp). Mỗi port tại một thời điểm thuộc về một proxy → luật vẫn đúng khi proxy đăng ký lại với tên khác. Lưu ý: http/https dùng chung port vhost, mc có thể dùng chung port → luật ở đó áp cho tất cả. <b>stcp/xtcp</b> (và biến thể udp) xác thực bằng visitor nên <b>không</b> thuộc phạm vi này.</p>
        <label class="flex items-start gap-2 text-sm text-zinc-300">
          <input type="checkbox" id="fw-controlport" ${snap.controlPort ? 'checked' : ''} ${canUpdate ? '' : 'disabled'} class="mt-0.5 rounded bg-zinc-800 border-zinc-700"/>
          <span>Bảo vệ cả <b>control port</b> của frps
            <span class="block text-[11px] text-zinc-500 mt-0.5">Áp luật cho frpc kết nối tới <b>bindPort</b> (trước khi login) — ghi port đó vào một luật để chặn client đăng nhập.</span>
          </span>
        </label>
        <div class="rounded-lg bg-amber-900/20 border border-amber-700/50 p-2.5 text-[11px] text-amber-200">Cẩn thận: nếu <b>default policy = deny</b>, bật cái này sẽ <b>khóa mọi client</b> không có luật allow tường minh.</div>
        ${hasWebPort ? `<label class="flex items-start gap-2 text-sm text-zinc-300 pt-1 border-t border-zinc-800 mt-1">
          <input type="checkbox" id="fw-webport" ${snap.webPort ? 'checked' : ''} ${canUpdate ? '' : 'disabled'} class="mt-0.5 rounded bg-zinc-800 border-zinc-700"/>
          <span>Bảo vệ cả <b>cổng dashboard</b> của frps
            <span class="block text-[11px] text-zinc-500 mt-0.5">Áp luật cho <b>webServer.port</b>, chặn ngay lúc accept (trước bắt tay TLS).</span>
          </span>
        </label>
        <div class="rounded-lg bg-red-900/20 border border-red-700/50 p-2.5 text-[11px] text-red-200"><b>Rất cẩn thận:</b> dashboard của frps chính là nơi sửa các luật này. Nếu luật/default policy chặn cổng đó, chỉ có thể gỡ bằng cách sửa file <span class="font-mono">frps_firewall.json</span> trên máy chủ rồi khởi động lại frps.</div>` : ''}
      </div>`) : ''}

      ${UI.card('Blacklist provider (hỏi IP lạ)', `<div class="p-4 space-y-3">
        <label class="block max-w-xs"><span class="text-xs text-zinc-400">Chế độ</span>
          <select id="fw-pmode" ${canUpdate ? '' : 'disabled'} class="w-full rounded-lg bg-zinc-800 border border-zinc-700 px-3 py-2 text-sm">
            <option value="off" ${snap.provider.mode === 'off' ? 'selected' : ''}>Tắt (chỉ luật + default)</option>
            <option value="frpcontrol" ${snap.provider.mode === 'frpcontrol' ? 'selected' : ''}>FRPControl</option>
            <option value="custom" ${snap.provider.mode === 'custom' ? 'selected' : ''}>Custom API</option>
          </select></label>
        <div id="fw-provider-fields">${providerFieldsHtml()}</div>
        ${hasProviderApi ? `<div class="pt-3 border-t border-zinc-800">
          <div class="flex items-center justify-between gap-3 mb-1.5">
            <span class="text-sm text-zinc-300">Trạng thái provider</span>
            ${UI.btn('Làm mới', { size: 'sm', attrs: 'id="fw-prov-refresh"' })}
          </div>
          <div id="fw-prov-status" class="text-xs text-zinc-500"></div>
        </div>` : ''}
      </div>`)}

      ${hasAA ? aaCard() : ''}

      ${UI.card('Luật thủ công (manual rules)', `<div class="p-4">
        <div class="flex items-center gap-3 mb-3">
          <label class="text-sm text-zinc-300 flex items-center gap-2">Default policy
            <select id="fw-default" ${canUpdate ? '' : 'disabled'} class="rounded-lg bg-zinc-800 border border-zinc-700 px-2 py-1.5 text-sm">
              <option value="allow" ${snap.default === 'allow' ? 'selected' : ''}>allow</option>
              <option value="deny" ${snap.default === 'deny' ? 'selected' : ''}>deny</option>
            </select></label>
          ${hasDomains ? `<label class="text-xs text-zinc-400 flex items-center gap-1.5">Làm mới DNS (giây)
            <input type="number" id="fw-domain-refresh" min="0" value="${esc(String(snap.domainRefreshSec || 0))}" ${canUpdate ? '' : 'disabled'} class="w-20 rounded-lg bg-zinc-800 border border-zinc-700 px-2 py-1.5 text-sm focus:border-brand-500 focus:outline-none" />
          </label>
          ${UI.btn('Xem DNS', { size: 'sm', attrs: 'id="fw-domains"' })}` : ''}
          <div class="flex-1"></div>
          ${canUpdate ? UI.btn('Thêm luật', { size: 'sm', attrs: 'id="fw-add-rule"' }) : ''}
        </div>
        ${hasDomains ? '<div id="fw-domain-status" class="mb-2 text-[11px]"></div>' : ''}
        <div class="overflow-x-auto"><table class="w-full text-sm">
          <thead class="text-xs text-zinc-500"><tr>
            <th class="px-3 py-1.5 text-left">Action</th><th class="px-3 py-1.5 text-left">CIDR/IP</th>${rulesHeadHtml()}<th class="px-3 py-1.5 text-left">Hết hạn</th><th class="px-3 py-1.5 text-left">Ghi chú</th><th></th>
          </tr></thead>
          <tbody id="fw-rules-body">${rulesBodyHtml()}</tbody>
        </table></div>
      </div>`)}

      ${canUpdate ? `<div class="mt-4">${UI.btn('Lưu cấu hình firewall', { variant: 'primary', attrs: 'id="fw-save"' })}</div>` : '<p class="text-xs text-zinc-500 mt-3">Bạn không có quyền sửa (cần providers.update).</p>'}
    `;

    // ---- Wiring ----
    function wireProviderInputs() {
      body.querySelectorAll('#fw-provider-fields [data-p]').forEach((el) => {
        const key = el.dataset.p;
        const ev = el.type === 'checkbox' ? 'change' : 'input';
        el.addEventListener(ev, () => {
          if (el.type === 'checkbox') snap.provider[key] = el.checked;
          else if (key === 'headers') {
            const h = {}; el.value.split('\n').forEach((line) => { const i = line.indexOf(':'); if (i > 0) h[line.slice(0, i).trim()] = line.slice(i + 1).trim(); }); snap.provider.headers = h;
          } else if (key === 'cacheTTLSec' || key === 'timeoutMs') snap.provider[key] = Number(el.value) || 0;
          else snap.provider[key] = el.value;
          if (key === 'method') drawProvider(); // hiện/ẩn body POST
        });
      });
    }
    wireProviderInputs();

    // ---- Trạng thái reputation provider (bản firewall mới) ----
    const drawProvStatus = (st) => {
      const el = body.querySelector('#fw-prov-status');
      if (!el) return;
      if (!st) { el.innerHTML = '<span class="text-red-400">Không lấy được trạng thái provider.</span>'; return; }
      const pill = {
        ok: '<span class="text-[11px] px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-400 border border-emerald-500/30">Đang trả lời</span>',
        unavailable: '<span class="text-[11px] px-2 py-0.5 rounded-full bg-red-500/15 text-red-400 border border-red-500/30">KHÔNG LIÊN LẠC ĐƯỢC</span>',
        unknown: '<span class="text-[11px] px-2 py-0.5 rounded-full bg-zinc-500/15 text-zinc-300 border border-zinc-500/30">Chưa hỏi lần nào</span>',
        off: '<span class="text-[11px] px-2 py-0.5 rounded-full bg-zinc-500/15 text-zinc-400 border border-zinc-500/30">Tắt</span>',
      }[st.state] || `<span class="text-zinc-300">${esc(String(st.state || '?'))}</span>`;
      const since = st.since ? `<span class="text-zinc-500">từ ${esc(new Date(st.since * 1000).toLocaleString('vi-VN'))} (${esc(F.timeAgo(new Date(st.since * 1000).toISOString()))})</span>` : '';
      const hint = {
        unknown: 'frps chưa hỏi provider lần nào kể từ khi khởi động hoặc đổi cấu hình provider — sẽ có số liệu khi có kết nối mới.',
        unavailable: 'IP đã có câu trả lời vẫn dùng câu cũ (tối đa 24 giờ). IP mới: theo Fail-open. Thường gặp: IP của frps bị chính blacklist chặn ở phía panel, sai API key (401), hoặc chứng chỉ tự ký mà chưa bật Insecure TLS.',
        off: 'Firewall đang tắt hoặc chế độ provider = Tắt.',
      }[st.state] || '';
      el.innerHTML = `<div class="flex flex-wrap items-center gap-3">
          ${pill} ${since}
          <span class="text-zinc-500">Đã có câu trả lời: <b class="text-zinc-300">${Number(st.answered || 0).toLocaleString('vi-VN')}</b> IP</span>
          <span class="text-zinc-500">Trong đó bị blacklist: <b class="${st.listed ? 'text-red-400' : 'text-zinc-300'}">${Number(st.listed || 0).toLocaleString('vi-VN')}</b></span>
        </div>
        ${st.lastError ? `<div class="mt-1.5 text-red-400">Lỗi gần nhất: <span class="font-mono">${esc(st.lastError)}</span></div>` : ''}
        ${hint ? `<div class="mt-1.5 text-[11px] text-zinc-500">${hint}</div>` : ''}`;
    };
    const refreshProvStatus = async () => {
      const el = body.querySelector('#fw-prov-status');
      if (!el) return;
      el.innerHTML = UI.spinner();
      try { drawProvStatus(await API.providerFirewallProviderStatus(provider.id)); }
      catch (err) { el.innerHTML = `<span class="text-red-400">Không lấy được trạng thái: ${esc(err.message)}</span>`; }
    };
    if (hasProviderApi) {
      drawProvStatus(provStatus);
      body.querySelector('#fw-prov-refresh')?.addEventListener('click', refreshProvStatus);
    }

    body.querySelector('#fw-enabled')?.addEventListener('change', (e) => { snap.enabled = e.target.checked; });
    body.querySelector('#fw-controlport')?.addEventListener('change', (e) => { snap.controlPort = e.target.checked; });
    body.querySelector('#fw-webport')?.addEventListener('change', (e) => { snap.webPort = e.target.checked; });
    body.querySelector('#fw-default')?.addEventListener('change', (e) => { snap.default = e.target.value; });
    body.querySelector('#fw-pmode')?.addEventListener('change', (e) => { snap.provider.mode = e.target.value; drawProvider(); });
    body.querySelector('#fw-add-rule')?.addEventListener('click', () => openRuleModal(-1));
    body.querySelector('#fw-domain-refresh')?.addEventListener('input', (e) => { snap.domainRefreshSec = Number(e.target.value) || 0; });
    body.querySelector('#fw-domains')?.addEventListener('click', async () => {
      const el = body.querySelector('#fw-domain-status');
      el.innerHTML = UI.spinner();
      try {
        const { domains } = await API.providerFirewallDomains(provider.id);
        if (!domains || !domains.length) { el.innerHTML = '<span class="text-zinc-500">Chưa có luật nào đặt theo tên miền.</span>'; return; }
        el.innerHTML = `<div class="rounded border border-zinc-800 divide-y divide-zinc-800">${domains.map((d) => `<div class="px-3 py-1.5 flex flex-wrap items-center gap-2">
          <span class="font-mono text-zinc-300">${esc(d.domain)}</span>
          ${d.error ? `<span class="text-red-400">lỗi: ${esc(d.error)}</span>`
            : `<span class="font-mono text-zinc-500">${esc((d.addresses || []).join(', ') || 'chưa có địa chỉ')}</span>`}
          ${d.resolvedSecondsAgo ? `<span class="text-zinc-600">· phân giải ${d.resolvedSecondsAgo}s trước</span>` : ''}
        </div>`).join('')}</div>`;
      } catch (err) { el.innerHTML = `<span class="text-red-400">Không lấy được: ${esc(err.message)}</span>`; }
    });

    body.querySelector('#fw-rules-body').addEventListener('click', (e) => {
      const up = e.target.closest('[data-up]'); const ed = e.target.closest('[data-edit]'); const del = e.target.closest('[data-del]');
      if (up) { const i = +up.dataset.up; if (i > 0) { const r = snap.rules.splice(i, 1)[0]; snap.rules.splice(i - 1, 0, r); drawRules(); } }
      else if (ed) openRuleModal(+ed.dataset.edit);
      else if (del) { snap.rules.splice(+del.dataset.del, 1); drawRules(); }
    });

    // ---- Wiring Anti-Attack ----
    if (hasAA) {
      const a = () => snap.antiAttacker;
      const numOf = (id, fallback = 0) => { const el = body.querySelector('#' + id); const v = Number(el?.value); return Number.isFinite(v) && v >= 0 ? v : fallback; };
      // Gom số từ 3 khối Attack/Trust/Strikes ngay trước khi lưu (chúng là input tự do).
      const collectAA = () => {
        const x = a();
        x.graceSeconds = numOf('aa-grace', x.graceSeconds);
        Object.assign(x.attack, { connectionsPerSec: numOf('aa-attack-cps', x.attack.connectionsPerSec), cooldownSec: numOf('aa-attack-cd', x.attack.cooldownSec), initialTimeoutMs: numOf('aa-attack-to', x.attack.initialTimeoutMs), initialBufferLimitBytes: numOf('aa-attack-buf', x.attack.initialBufferLimitBytes) });
        Object.assign(x.trust, { afterMs: numOf('aa-trust-after', x.trust.afterMs), minBytes: numOf('aa-trust-bytes', x.trust.minBytes), forSeconds: numOf('aa-trust-for', x.trust.forSeconds), maxTracked: numOf('aa-trust-max', x.trust.maxTracked) });
        Object.assign(x.strikes, { protocolFailures: numOf('aa-strike-proto', x.strikes.protocolFailures), emptyConnections: numOf('aa-strike-empty', x.strikes.emptyConnections), emptyBytes: numOf('aa-strike-bytes', x.strikes.emptyBytes), banSeconds: numOf('aa-strike-ban', x.strikes.banSeconds) });
      };
      snap._collectAA = collectAA;

      body.querySelector('#aa-enabled')?.addEventListener('change', (e) => { a().enabled = e.target.checked; });
      body.querySelector('#aa-attack-en')?.addEventListener('change', (e) => { a().attack.enabled = e.target.checked; });
      body.querySelector('#aa-trust-en')?.addEventListener('change', (e) => { a().trust.enabled = e.target.checked; });
      body.querySelector('#aa-strike-en')?.addEventListener('change', (e) => { a().strikes.enabled = e.target.checked; });
      body.querySelector('#aa-kb-en')?.addEventListener('change', (e) => { snap.kernelBan.enabled = e.target.checked; });
      body.querySelector('#aa-kb-backend')?.addEventListener('change', (e) => { snap.kernelBan.backend = e.target.value; });

      const drawTiers = () => { body.querySelector('#aa-tiers').innerHTML = aaTierRows(); };
      body.querySelector('#aa-tiers').addEventListener('click', (e) => {
        const tg = e.target.closest('[data-aa-toggle]');
        if (tg) {
          const k = tg.dataset.aaToggle; const p = a()[k];
          // control/web/ssh dùng `protect`; fork giữ enabled === protect, ta set cả hai cho khớp.
          if (['control', 'web', 'ssh'].includes(k)) { p.protect = !p.protect; p.enabled = p.protect; }
          else p.enabled = !p.enabled;
          drawTiers(); return;
        }
        const ed = e.target.closest('[data-aa-edit]');
        if (ed) openTierModal(ed.dataset.aaEdit, drawTiers);
      });

      // ---- Trạng thái sống + gỡ ban ----
      const statusEl = body.querySelector('#aa-status');
      const drawStatus = async () => {
        statusEl.innerHTML = UI.spinner();
        try {
          const st = await API.providerFirewallStatus(provider.id);
          const tracked = Object.entries(st.tracked || {}).filter(([, v]) => v > 0).map(([k, v]) => `${k} ${num(v)}`).join(' · ') || 'chưa theo dõi nguồn nào';
          const bans = st.bans || [];
          const banRows = bans.slice(0, 50).map((b) => `<tr class="border-b border-zinc-800/60">
            <td class="px-3 py-1.5 font-mono text-xs">${esc(b.source)}</td>
            <td class="px-3 py-1.5 text-xs text-zinc-400">${esc(b.tier)}</td>
            <td class="px-3 py-1.5 text-xs text-zinc-400">${esc(b.reason || '')}</td>
            <td class="px-3 py-1.5 text-xs text-amber-400 text-right">còn ${b.secondsLeft}s</td></tr>`).join('');
          statusEl.innerHTML = `
            <div class="flex flex-wrap items-center gap-3 mb-2">
              ${st.underAttack ? '<span class="text-[11px] px-2 py-0.5 rounded-full bg-red-500/15 text-red-400 border border-red-500/30">ĐANG BỊ TẤN CÔNG</span>' : '<span class="text-[11px] px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-400 border border-emerald-500/30">Bình thường</span>'}
              ${st.inGrace ? '<span class="text-[11px] px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-400 border border-amber-500/30">Đang ân hạn</span>' : ''}
              <span class="text-zinc-500">Nguồn tin cậy: <b class="text-zinc-300">${num(st.trusted)}</b></span>
              <span class="text-zinc-500">Kết nối mở: <b class="text-zinc-300">${num(st.openConns)}</b></span>
              <span class="text-zinc-500">Đang ban: <b class="${bans.length ? 'text-red-400' : 'text-zinc-300'}">${num(bans.length)}</b></span>
            </div>
            <div class="text-zinc-600 mb-2">Theo dõi: ${esc(tracked)}</div>
            ${bans.length ? `<div class="overflow-x-auto max-h-64 overflow-y-auto rounded border border-zinc-800"><table class="w-full">
              <thead class="text-[11px] text-zinc-500 bg-zinc-900/60 sticky top-0"><tr><th class="px-3 py-1.5 text-left">Nguồn</th><th class="px-3 py-1.5 text-left">Tầng</th><th class="px-3 py-1.5 text-left">Lý do</th><th class="px-3 py-1.5 text-right">Hết ban</th></tr></thead>
              <tbody>${banRows}</tbody></table>${bans.length > 50 ? `<div class="px-3 py-1.5 text-[11px] text-zinc-500">… và ${num(bans.length - 50)} nguồn nữa</div>` : ''}</div>` : ''}`;
        } catch (err) {
          statusEl.innerHTML = `<span class="text-red-400">Không lấy được trạng thái: ${esc(err.message)}</span>`;
        }
      };
      body.querySelector('#aa-status-refresh')?.addEventListener('click', drawStatus);
      body.querySelector('#aa-clear-bans')?.addEventListener('click', async (e) => {
        if (!confirm('Gỡ TOÀN BỘ ban tự động của Anti-Attack? (Luật thủ công không bị ảnh hưởng)')) return;
        const btn = e.target.closest('button'); btn.disabled = true;
        try { await API.clearProviderFirewallBans(provider.id); UI.toast('Đã gỡ toàn bộ ban tự động.', 'success'); await drawStatus(); }
        catch (err) { UI.toast('Lỗi: ' + err.message, 'error'); }
        btn.disabled = false;
      });
      drawStatus();
    }

    body.querySelector('#fw-save')?.addEventListener('click', async (e) => {
      const btn = e.target.closest('button'); btn.disabled = true;
      try {
        const payload = { enabled: snap.enabled, default: snap.default, rules: snap.rules, provider: snap.provider };
        if (isNew) payload.controlPort = Boolean(snap.controlPort);   // chỉ gửi khi frps hỗ trợ
        if (hasWebPort) payload.webPort = Boolean(snap.webPort);      // nt
        if (hasAA) {
          snap._collectAA?.();                                        // gom số từ các ô nhập tự do
          payload.antiAttacker = snap.antiAttacker;
        }
        if (hasDomains) payload.domainRefreshSec = Number(snap.domainRefreshSec) || 0;
        if (hasKernelBan) payload.kernelBan = snap.kernelBan;
        await API.putProviderFirewall(provider.id, payload);
        UI.toast('Đã lưu cấu hình firewall frps.', 'success');
        if (hasProviderApi) refreshProvStatus();                      // đổi provider -> frps xóa cache, state về unknown
      } catch (err) { UI.toast('Lưu lỗi: ' + err.message, 'error'); }
      btn.disabled = false;
    });

    // ---- Modal chỉnh chi tiết 1 tầng Anti-Attack ----
    function openTierModal(key, onDone) {
      const t = AA_TIERS.find((x) => x.key === key);
      const p = { ...snap.antiAttacker[key] };
      const fld = (label, name, val, hint = '') => `<label class="block">
        <span class="text-xs text-zinc-400">${label}</span>
        <input name="${name}" type="number" min="0" value="${esc(String(val ?? 0))}" class="w-full rounded-lg bg-zinc-800 border border-zinc-700 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none" />
        ${hint ? `<span class="block text-[11px] text-zinc-500 mt-1">${hint}</span>` : ''}</label>`;

      const fields = key === 'udp'
        ? `<div class="grid grid-cols-2 gap-3">
            ${fld('Cửa sổ đếm (ms)', 'windowMs', p.windowMs, 'Mặc định 1000 → các số dưới đọc là "mỗi giây".')}
            ${fld('Nhớ nguồn im lặng (ms)', 'idleForgetMs', p.idleForgetMs)}
            ${fld('Gói tối đa / cửa sổ', 'maxPacketsPerWindow', p.maxPacketsPerWindow, '0 = không giới hạn.')}
            ${fld('Byte tối đa / cửa sổ', 'maxBytesPerWindow', p.maxBytesPerWindow, '0 = không giới hạn.')}
            ${fld('Gói tối đa TOÀN CỤC', 'globalMaxPacketsPerWindow', p.globalMaxPacketsPerWindow, 'Cộng mọi nguồn. Chạm ngưỡng là drop TẤT CẢ, kể cả traffic thật.')}
            ${fld('Byte tối đa TOÀN CỤC', 'globalMaxBytesPerWindow', p.globalMaxBytesPerWindow, 'Chỉ dùng khi bị flood giả mạo IP nguồn.')}
            ${fld('Nhớ tối đa (số nguồn)', 'maxTracked', p.maxTracked)}
          </div>`
        : `<div class="grid grid-cols-2 gap-3">
            ${fld('Cửa sổ đếm (ms)', 'windowMs', p.windowMs)}
            ${fld('Tối đa / cửa sổ', 'maxPerWindow', p.maxPerWindow, 'Vượt là bị từ chối.')}
            ${fld('Số cửa sổ vi phạm → ban', 'banViolations', p.banViolations, 'Đếm theo CỬA SỔ chứ không theo lần: một cú bung là tải trang bình thường.')}
            ${fld('Ban (giây)', 'banSeconds', p.banSeconds)}
            ${fld('Nhớ nguồn im lặng (ms)', 'idleForgetMs', p.idleForgetMs, 'Cũng là tốc độ quên vi phạm cũ.')}
            ${fld('Nhớ tối đa (số nguồn)', 'maxTracked', p.maxTracked)}
          </div>
          <div class="rounded-lg border border-zinc-800 p-3 mt-3 space-y-3">
            <div class="text-xs text-zinc-300">Tầng phụ (0 = tắt)</div>
            <div class="grid grid-cols-2 gap-3">
              ${fld('Tối đa / cửa sổ theo SUBNET', 'subnetMaxPerWindow', p.subnetMaxPerWindow, 'Gộp /24 (IPv4) hoặc /48 (IPv6). Bắt botnet xoay IP. Chỉ bóp, KHÔNG ban (tránh vạ lây cả dải CGNAT).')}
              ${fld('Tối đa / cửa sổ TOÀN CỤC', 'globalMaxPerWindow', p.globalMaxPerWindow, 'Cộng mọi nguồn. Chặn cuối khi tấn công rải quá rộng — cũng chặn cả người thật.')}
              ${fld('Kết nối đồng thời tối đa', 'maxConcurrent', p.maxConcurrent, 'Chống slowloris: mở nhiều rồi im lặng thì không phá ngưỡng tần suất nào cả.')}
              ${key === 'http' ? fld('Retry-After (giây)', 'retryAfterSec', p.retryAfterSec, '0 = dùng thời gian ban/cửa sổ còn lại.') : ''}
            </div>
          </div>`;

      UI.openModal({
        title: `Anti-Attack — ${t.label}`,
        size: 'lg',
        body: `<form id="tier-form" class="space-y-3">
          <p class="text-[11px] text-zinc-400 leading-relaxed rounded-lg bg-zinc-800/50 p-2.5">${t.desc}</p>
          ${fields}
        </form>`,
        footer: UI.btn('Hủy', { attrs: 'data-modal-close' }) + UI.btn('OK', { variant: 'primary', attrs: 'id="tier-ok"' }),
        onMount(el) {
          el.querySelector('#tier-ok').addEventListener('click', () => {
            const f = el.querySelector('#tier-form').elements;
            const target = snap.antiAttacker[key];
            for (const name of Object.keys(target)) {
              if (!f[name]) continue;
              const v = Number(f[name].value);
              if (Number.isFinite(v) && v >= 0) target[name] = v;
            }
            UI.closeModal();
            onDone?.();
          });
        },
      });
    }

    // ---- Modal thêm/sửa luật ----
    function openRuleModal(index) {
      const blank = isNew
        ? { action: 'deny', cidr: '', port: '', note: '', expiresAt: 0, ...(hasAA ? { trusted: false } : {}) }
        : { action: 'deny', cidr: '', proxy: '', user: '', note: '', expiresAt: 0 };
      const r = index === -1 ? blank : { ...snap.rules[index] };
      const curDays = r.expiresAt ? Math.max(1, Math.round((r.expiresAt - Date.now() / 1000) / 86400)) : 14;
      const dur = !r.expiresAt ? 'perm' : '14';
      // Bản mới khớp theo PORT đích; bản cũ khớp theo proxy/user.
      const matchFields = isNew
        ? `<label class="block"><span class="text-xs text-zinc-400">Port (trống = all)</span>${inp(r.port, 'name="port"', 'all')}
             <span class="block text-[11px] text-zinc-500 mt-1">Port trên frps mà client kết nối tới: một port (<code>6000</code>), dải (<code>6000-6010</code>), danh sách (<code>80,443,7000-7010</code>) hoặc <code>all</code>.</span></label>`
        : `<label class="block"><span class="text-xs text-zinc-400">Proxy (glob, trống = mọi)</span>${inp(r.proxy, 'name="proxy"', 'rdp-*')}</label>
           <label class="block"><span class="text-xs text-zinc-400">User (glob, trống = mọi)</span>${inp(r.user, 'name="user"', '')}</label>`;
      UI.openModal({
        title: index === -1 ? 'Thêm luật' : 'Sửa luật',
        body: `<form id="rule-form" class="space-y-3">
          <label class="block"><span class="text-xs text-zinc-400">Action</span>
            <select name="action" class="w-full rounded-lg bg-zinc-800 border border-zinc-700 px-3 py-2 text-sm">
              <option value="deny" ${r.action !== 'allow' ? 'selected' : ''}>deny</option>
              <option value="allow" ${r.action === 'allow' ? 'selected' : ''}>allow</option>
            </select></label>
          <label class="block"><span class="text-xs text-zinc-400">CIDR / IP${hasDomains ? ' / tên miền' : ''} (trống = mọi IP)</span>${inp(r.cidr, 'name="cidr"', hasDomains ? '1.2.3.0/24, ::1, 1.2.3.4, nha.duckdns.org' : '1.2.3.0/24, ::1, 1.2.3.4')}
            ${hasDomains ? '<span class="block text-[11px] text-zinc-500 mt-1">Nhập được <b>tên miền</b>: frps tự phân giải lại theo chu kỳ nên luật vẫn đúng khi IP đổi (nhà mạng động / DDNS).</span>' : ''}</label>
          ${matchFields}
          <div class="grid grid-cols-2 gap-3">
            <label class="block"><span class="text-xs text-zinc-400">Thời hạn</span>
              <select name="dur" class="w-full rounded-lg bg-zinc-800 border border-zinc-700 px-3 py-2 text-sm">
                <option value="perm" ${dur === 'perm' ? 'selected' : ''}>Vĩnh viễn</option>
                <option value="days" ${dur !== 'perm' ? 'selected' : ''}>Số ngày</option>
              </select></label>
            <label class="block"><span class="text-xs text-zinc-400">Số ngày</span>${inp(curDays, 'name="days" type="number" min="1"', '14')}</label>
          </div>
          ${hasAA ? `<label class="flex items-start gap-2 text-sm text-zinc-300 rounded-lg border border-amber-700/40 bg-amber-900/10 p-2.5">
            <input type="checkbox" name="trusted" ${r.trusted ? 'checked' : ''} class="mt-0.5 rounded bg-zinc-800 border-zinc-700"/>
            <span>Tin cậy — <b>miễn mọi lớp bảo vệ</b>
              <span class="block text-[11px] text-amber-200/80 mt-0.5">Không chỉ cho qua luật: nguồn này còn được bỏ qua <b>rate limit, ban tự động và reputation provider</b>. Chỉ dùng cho địa chỉ không được phép bị khóa (văn phòng, máy giám sát, client hay reconnect hàng loạt). Giữ danh sách ngắn — vô nghĩa với luật deny.</span>
            </span></label>` : ''}
          <label class="block"><span class="text-xs text-zinc-400">Ghi chú</span>${inp(r.note, 'name="note"')}</label>
        </form>`,
        footer: UI.btn('Hủy', { attrs: 'data-modal-close' }) + UI.btn('OK', { variant: 'primary', attrs: 'id="rule-ok"' }),
        onMount(el) {
          el.querySelector('#rule-ok').addEventListener('click', () => {
            const f = el.querySelector('#rule-form').elements;
            const rule = { ...r, action: f.action.value, cidr: f.cidr.value.trim(), note: f.note.value.trim() };
            if (isNew) {
              rule.port = f.port.value.trim();
              if (hasAA && f.trusted) rule.trusted = f.trusted.checked;
            } else { rule.proxy = f.proxy.value.trim(); rule.user = f.user.value.trim(); }
            rule.expiresAt = f.dur.value === 'perm' ? 0 : Math.floor(Date.now() / 1000) + (Number(f.days.value) || 1) * 86400;
            if (index === -1) snap.rules.push(rule); else snap.rules[index] = rule;
            UI.closeModal(); drawRules();
          });
        },
      });
    }
  },
};
