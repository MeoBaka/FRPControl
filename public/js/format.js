/* Các hàm format & helper HTML dùng chung. Gắn vào window.Fmt. */
window.Fmt = (() => {
  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  function formatBytes(bytes) {
    const n = Number(bytes) || 0;
    if (n === 0) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    const i = Math.min(Math.floor(Math.log(n) / Math.log(1024)), units.length - 1);
    return `${(n / Math.pow(1024, i)).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
  }

  // Unix seconds -> "x phút trước"
  // Nhận: unix GIÂY, unix MS, chuỗi số, hoặc chuỗi ISO ("2026-..."). Không hợp lệ -> "—".
  function timeAgo(ts) {
    const ms = toMs(ts); // dùng CHUNG bộ parse với absTime để không bao giờ lệch nhau
    if (!Number.isFinite(ms)) return '—';
    const diff = Math.floor(Date.now() / 1000) - Math.floor(ms / 1000);
    if (diff < 0) return 'vừa xong';
    const units = [
      [31536000, 'năm'],
      [2592000, 'tháng'],
      [86400, 'ngày'],
      [3600, 'giờ'],
      [60, 'phút'],
    ];
    for (const [sec, label] of units) {
      const v = Math.floor(diff / sec);
      if (v >= 1) return `${v} ${label} trước`;
    }
    return `${diff} giây trước`;
  }

  // Chuẩn hóa mọi kiểu mốc thời gian -> mili giây. NaN nếu không hợp lệ.
  // Nhận: unix GIÂY, unix MS, chuỗi số, hoặc chuỗi ISO.
  function toMs(ts) {
    if (ts === null || ts === undefined || ts === '' || ts === 0) return NaN;
    const n = Number(ts);
    if (Number.isFinite(n)) return n > 1e12 ? n : n * 1000; // >1e12 = đã là mili giây
    const p = Date.parse(ts);
    return Number.isFinite(p) ? p : NaN;
  }

  // Thời gian tuyệt đối ĐẦY ĐỦ: "HH:MM:SS DD/MM/YYYY" (giờ máy người xem). '' nếu không hợp lệ.
  function absTime(ts) {
    const ms = toMs(ts);
    if (!Number.isFinite(ms)) return '';
    const d = new Date(ms);
    const p = (v) => String(v).padStart(2, '0');
    return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())} ${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()}`;
  }

  // Ô Timeline: 2 dòng "C: <giờ phút giây ngày tháng năm> (~ n trước)" / "U: ...".
  // Hiện giờ TUYỆT ĐỐI để biết chính xác, kèm khoảng cách tương đối trong ngoặc cho dễ ước lượng.
  // labels: đổi nhãn nếu muốn (vd { c:'Kết nối đầu', u:'Gần nhất' }).
  function timeline(created, updated, labels = {}) {
    const c = labels.c || 'C';
    const u = labels.u || 'U';
    const line = (lbl, ts) => {
      const abs = absTime(ts);
      const body = abs
        ? `<span class="text-zinc-300 tabular-nums">${abs}</span> <span class="text-zinc-600">(~${timeAgo(ts)})</span>`
        : '<span class="text-zinc-600">—</span>';
      return `<div class="whitespace-nowrap"><span class="text-zinc-600">${lbl}:</span> ${body}</div>`;
    };
    return `<div class="text-[11px] leading-tight space-y-0.5">${line(c, created)}${line(u, updated)}</div>`;
  }

  function roleBadge(role) {
    const map = {
      frps: 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30',
      frpc: 'bg-sky-500/15 text-sky-400 border-sky-500/30',
    };
    const label = role === 'frps' ? 'PROVIDER' : 'NODE';
    return `<span class="text-[10px] font-semibold uppercase px-1.5 py-0.5 rounded border ${map[role] || ''}">${label}</span>`;
  }

  function typeTag(type) {
    const t = String(type || '').toLowerCase();
    const colorMap = {
      tcp: 'bg-blue-500/15 text-blue-400 border-blue-500/30',
      'tcp+udp': 'bg-blue-500/15 text-blue-400 border-blue-500/30',
      udp: 'bg-indigo-500/15 text-indigo-400 border-indigo-500/30',
      http: 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30',
      https: 'bg-teal-500/15 text-teal-400 border-teal-500/30',
      tcpmux: 'bg-cyan-500/15 text-cyan-400 border-cyan-500/30',
      stcp: 'bg-violet-500/15 text-violet-400 border-violet-500/30',
      'stcp+sudp': 'bg-violet-500/15 text-violet-400 border-violet-500/30',
      sudp: 'bg-amber-500/15 text-amber-400 border-amber-500/30',
      xtcp: 'bg-purple-500/15 text-purple-400 border-purple-500/30',
      'xtcp+xudp': 'bg-purple-500/15 text-purple-400 border-purple-500/30',
      xudp: 'bg-amber-500/15 text-amber-400 border-amber-500/30',
      mc: 'bg-rose-500/15 text-rose-400 border-rose-500/30',
      pe: 'bg-orange-500/15 text-orange-400 border-orange-500/30',
    };
    const cls = colorMap[t] || 'bg-zinc-700/40 text-zinc-300 border-zinc-600/40';
    return `<span class="text-[10px] font-semibold uppercase px-1.5 py-0.5 rounded border ${cls}">${escapeHtml(type)}</span>`;
  }

  // Pill trạng thái: online/running = xanh, error/closed = đỏ, khác = vàng/xám
  function statusPill(status) {
    const s = String(status || '').toLowerCase();
    let cls = 'bg-zinc-600/20 text-zinc-400 border-zinc-600/40';
    let dot = 'bg-zinc-400';
    if (['online', 'running'].includes(s)) { cls = 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30'; dot = 'bg-emerald-400'; }
    else if (['error', 'closed', 'offline', 'start error'].includes(s)) { cls = 'bg-red-500/15 text-red-400 border-red-500/30'; dot = 'bg-red-400'; }
    else if (['wait start', 'new', 'check config', 'waiting'].includes(s)) { cls = 'bg-amber-500/15 text-amber-400 border-amber-500/30'; dot = 'bg-amber-400'; }
    return `<span class="inline-flex items-center gap-1.5 text-[11px] px-2 py-0.5 rounded-full border ${cls}"><span class="status-dot ${dot}"></span>${escapeHtml(status || '—')}</span>`;
  }

  function reachDot(reachable) {
    return `<span class="status-dot ${reachable ? 'bg-emerald-500' : 'bg-red-500'} inline-block"></span>`;
  }

  /**
   * Tóm tắt 1 dòng cấu hình Secure Access của proxy (fork Meobaka). '' nếu đang tắt.
   * frps KHÔNG bao giờ trả key — chỉ biết là proxy có khóa. type (tùy chọn) để bỏ "line" ở
   * các loại không mang được dòng đầu (http/https/mc).
   */
  function secureSummary(s, type) {
    if (!s || !s.enable) return '';
    // Danh sách trống = bộ mặc định của FRPCustom (link, http, line); "http" = header + form + json.
    let methods = Array.isArray(s.methods) && s.methods.length ? s.methods.slice() : ['link', 'http', 'line'];
    if (type && ['http', 'https', 'mc'].includes(String(type).toLowerCase())) methods = methods.filter((m) => m !== 'line');
    const NAMES = { link: 'link', basic: 'sign-in', header: 'header', form: 'form', json: 'json', bearer: 'bearer', http: 'header, form, json', line: 'dòng đầu' };
    methods = methods.map((m) => NAMES[m] || m);
    const hours = (Number(s.unlockSeconds) || 43200) / 3600;
    const credCount = Array.isArray(s.credentials) ? s.credentials.length : 0;
    const keyLabel = credCount > 0
      ? `"${s.title || ''}" +${credCount} key khác`
      : `title "${s.title || ''}"`;
    const parts = [keyLabel, methods.join(', '), `mở khóa ${Number.isInteger(hours) ? hours : hours.toFixed(1)}h`];
    if (Array.isArray(s.allowIPs) && s.allowIPs.length) parts.push(`${s.allowIPs.length} IP được phép`);
    if (Array.isArray(s.trustedIPs) && s.trustedIPs.length) parts.push(`${s.trustedIPs.length} IP tin cậy`);
    return parts.join(' · ');
  }

  return { escapeHtml, formatBytes, timeAgo, absTime, timeline, roleBadge, typeTag, statusPill, reachDot, secureSummary };
})();
