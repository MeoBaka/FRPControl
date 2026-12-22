/* System · Configs (web settings). */
window.Pages = window.Pages || {};
Pages['system/settings'] = {
  title: 'Configs',
  subtitle: 'Cấu hình chung của FRPControl',
  async render(root) {
    const F = Fmt;
    const canUpdate = Store.can('settings.update');
    const { settings, listen, sslStatus, cache } = await API.getSettings();
    const sslStatusLine = (() => {
      if (!sslStatus || !sslStatus.expiresAt) return '';
      const exp = new Date(sslStatus.expiresAt);
      const days = Math.ceil((exp.getTime() - Date.now()) / 86400000);
      const color = days <= 0 ? 'text-red-400' : days <= 7 ? 'text-red-400' : days <= 30 ? 'text-amber-400' : 'text-emerald-400';
      const left = days <= 0 ? 'đã hết hạn' : `còn <b>${days}</b> ngày`;
      const acmePending = sslStatus.mode === 'acme' && !sslStatus.acmeReady ? ' · <span class="text-amber-400">ACME chưa cấp xong — đang dùng self-signed tạm</span>' : '';
      return `<p class="text-[11px] text-zinc-500 mt-1">Cert hiện tại: <b>${F.escapeHtml(sslStatus.mode)}</b> · hết hạn ${F.escapeHtml(exp.toLocaleDateString('vi-VN'))} · <span class="${color}">${left}</span>${acmePending}</p>`;
    })();

    const field = (label, name, value, opts = {}) => `
      <div class="${opts.full ? 'sm:col-span-2' : ''}">
        <label class="block text-xs text-zinc-400 mb-1">${label}</label>
        <input name="${name}" type="${opts.type || 'text'}" value="${F.escapeHtml(String(value ?? ''))}" placeholder="${F.escapeHtml(opts.ph || '')}" ${canUpdate ? '' : 'disabled'} class="w-full rounded-lg bg-zinc-800 border border-zinc-700 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none" />
        ${opts.hint ? `<p class="text-[11px] text-zinc-500 mt-1">${opts.hint}</p>` : ''}
      </div>`;
    const checkbox = (label, name, checked, hint = '') => `
      <label class="flex items-start gap-2 text-sm text-zinc-300 cursor-pointer">
        <input type="checkbox" name="${name}" ${checked ? 'checked' : ''} ${canUpdate ? '' : 'disabled'} class="mt-0.5 rounded bg-zinc-800 border-zinc-700" />
        <span>${label}${hint ? `<span class="block text-[11px] text-zinc-500">${hint}</span>` : ''}</span>
      </label>`;

    const listenNow = listen ? `${listen.ssl ? 'https' : 'http'}://${listen.host || 'localhost'}:${listen.port}` : '';

    root.innerHTML = `<div class="p-6 max-w-2xl mx-auto space-y-5">
      <form id="settings-form" class="space-y-5">

        ${UI.card('Giao diện & phiên', `<div class="p-5 grid grid-cols-1 sm:grid-cols-2 gap-4">
          ${field('Tên site', 'siteName', settings.siteName, { full: true, hint: 'Hiển thị ở sidebar & tiêu đề trang đăng nhập.' })}
          ${field('Mô tả trang đăng nhập', 'loginSubtitle', settings.loginSubtitle, { full: true, hint: 'Dòng phụ đề ở trang đăng nhập.' })}
          ${field('Hết phiên (phút)', 'sessionTimeoutMinutes', settings.sessionTimeoutMinutes, { type: 'number', hint: 'Khi KHÔNG "Ghi nhớ".' })}
          ${field('Ghi nhớ đăng nhập (ngày)', 'rememberDays', settings.rememberDays, { type: 'number' })}
          ${field('Giữ audit log (ngày)', 'auditRetentionDays', settings.auditRetentionDays, { type: 'number' })}
          <div class="sm:col-span-2">${checkbox('Ghi audit cho cả thao tác Xem (GET)', 'auditLogReads', settings.auditLogReads, 'Nhiều log hơn.')}</div>
        </div>`)}

        ${UI.card('Máy chủ Panel', `<div class="p-5 space-y-4">
          <div class="rounded-lg bg-amber-900/20 border border-amber-800/50 p-3 text-[11px] text-amber-200/90 leading-relaxed">
            <b>Đổi Port / SSL</b> sẽ chuyển địa chỉ truy cập panel. Hệ thống <b>kiểm tra port trống & chứng chỉ hợp lệ TRƯỚC</b> khi áp dụng — sai thì không lưu; xong trình duyệt tự chuyển sang địa chỉ mới.
            <span class="block mt-1 text-zinc-400">Đang chạy tại: <span class="font-mono text-zinc-300">${F.escapeHtml(listenNow)}</span> · Panel luôn nghe trên <b>mọi interface</b> nên <b>localhost</b> luôn vào được (chống tự khóa).</span>
          </div>
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
            ${field('Server IP', 'serverIP', settings.serverIP, { ph: 'vd 203.0.113.10', hint: 'IP quảng bá: dùng làm SAN của cert & kiểm tra cho ACME (không giới hạn interface lắng nghe).' })}
            ${field('Server Port', 'serverPort', settings.serverPort || '', { type: 'number', ph: `${(listen && listen.port) || 3000}`, hint: 'Để trống/0 = dùng PORT trong .env.' })}
          </div>
          <div>${checkbox('Panel SSL — bật HTTPS cho trang', 'panelSSL', settings.panelSSL, '<b>Bắt buộc có Server IP và Server Port.</b> Để trống Cert/Key file bên dưới thì hệ thống tự tạo chứng chỉ.')}</div>
          <div id="ssl-opts" class="${settings.panelSSL ? '' : 'hidden'} space-y-4 pl-1 border-l-2 border-zinc-800">
            <div class="pl-3 space-y-4">
              <div>
                <label class="block text-xs text-zinc-400 mb-1">Chế độ chứng chỉ (khi để trống Cert/Key file)</label>
                <select name="sslMode" ${canUpdate ? '' : 'disabled'} class="w-full rounded-lg bg-zinc-800 border border-zinc-700 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none">
                  <option value="selfsigned" ${settings.sslMode !== 'acme' ? 'selected' : ''}>Self-signed — tự tạo (mọi nơi, kể cả LAN; trình duyệt cảnh báo)</option>
                  <option value="acme" ${settings.sslMode === 'acme' ? 'selected' : ''}>Let's Encrypt (ACME) — cert thật (cần domain public + port 80)</option>
                </select>
                ${sslStatusLine}
              </div>
              <div id="acme-opts" class="${settings.sslMode === 'acme' ? '' : 'hidden'} space-y-4">
                <div class="rounded-lg bg-sky-900/20 border border-sky-800/50 p-3 text-[11px] text-sky-200/90 leading-relaxed">
                  Let's Encrypt xác minh qua <span class="font-mono">http://&lt;domain&gt;/.well-known/acme-challenge/…</span> — cần <b>Domain</b> (mục Bảo mật) trỏ về máy này và <b>port 80 mở ra internet</b>. IP LAN/nội bộ không dùng được.
                </div>
                ${field('Email đăng ký (ACME)', 'acmeEmail', settings.acmeEmail, { full: true, ph: 'you@example.com' })}
                ${checkbox('Tự gia hạn (AutoRenew) khi cert gần hết hạn', 'acmeAutoRenew', settings.acmeAutoRenew)}
                ${checkbox('Dùng Let’s Encrypt staging (thử nghiệm — cert KHÔNG tin cậy)', 'acmeStaging', settings.acmeStaging)}
              </div>
              <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
                ${field('SSL Cert file (tùy chọn)', 'sslCertFile', settings.sslCertFile, { ph: 'để trống = tự tạo' })}
                ${field('SSL Key file (tùy chọn)', 'sslKeyFile', settings.sslKeyFile, { ph: 'để trống = tự tạo' })}
              </div>
            </div>
          </div>
        </div>`)}

        ${UI.card('Bảo mật', `<div class="p-5 space-y-4">
          ${field('FRP API Timeout (ms)', 'frpApiTimeout', settings.frpApiTimeout, { type: 'number', hint: 'Thời gian chờ tối đa khi gọi Admin API của frps/frpc (1000–120000).' })}
          <div class="border-t border-zinc-800 pt-4 space-y-3">
            ${checkbox('Tin X-Forwarded-For (đứng sau reverse-proxy / frp tunnel)', 'trustProxy', settings.trustProxy, 'BẬT khi truy cập panel qua reverse-proxy hoặc frp tunnel → audit / API Error Logs / User Manager lấy đúng IP client thật (từ X-Forwarded-For). TẮT khi vào trực tiếp (chống giả mạo IP).')}
            ${checkbox('Google Authenticator — bắt buộc bật 2FA', 'require2fa', settings.require2fa, 'Mọi user chưa bật 2FA sẽ bị chặn cho tới khi bật (System → Profile). Có thể bắt riêng theo role bằng quyền “security.req2fa”.')}
            ${checkbox('Strong password — bắt buộc mật khẩu mạnh', 'strongPassword', settings.strongPassword, 'Tối thiểu 8 ký tự, gồm chữ hoa, chữ thường, số và ký tự đặc biệt. Áp dụng cho mật khẩu đặt mới.')}
          </div>
          <div class="border-t border-zinc-800 pt-4 grid grid-cols-1 sm:grid-cols-2 gap-4">
            ${field('Domain', 'panelDomain', settings.panelDomain, { full: true, ph: 'panel.example.com', hint: 'Chỉ cho truy cập panel qua đúng domain này. Để trống = mọi host.' })}
            ${field('Security Entrance', 'securityEntrance', settings.securityEntrance, { full: true, ph: '/f5bce1a2', hint: 'Đường dẫn bí mật để vào panel. Truy cập đúng path mới hiện panel, sai → 404. Để trống = tắt.' })}
          </div>
          <div class="rounded-lg bg-amber-900/20 border border-amber-800/50 p-3 text-[11px] text-amber-200/90">
            <b>Domain / Security Entrance</b> nhập sai có thể khóa bạn khỏi panel. Yên tâm: truy cập từ <b>localhost/127.0.0.1</b> luôn bỏ qua 2 lớp này để bạn vào sửa lại.
          </div>
        </div>`)}

        ${UI.card('Firewall (IP blacklist)', `<div class="p-5 space-y-4">
          <div class="space-y-3">
            ${checkbox('Bật Firewall — CHẶN IP xấu truy cập panel', 'firewallEnabled', settings.firewallEnabled, 'Request tới panel từ IP trong blacklist bị chặn/đếm. Localhost luôn bỏ qua (chống tự khóa).')}
            ${checkbox('Bật Firewall API — chia sẻ tra cứu IP (KHÔNG chặn panel)', 'firewallApiEnabled', settings.firewallApiEnabled, 'Cho dịch vụ ngoài gọi <span class="font-mono">/api/fw/check</span> bằng API key. Độc lập với việc chặn panel — bật riêng cái này nếu chỉ muốn dùng API.')}
          </div>
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-4 border-t border-zinc-800 pt-4">
            <div>
              <label class="block text-xs text-zinc-400 mb-1">Chế độ chặn panel</label>
              <select name="firewallMode" ${canUpdate ? '' : 'disabled'} class="w-full rounded-lg bg-zinc-800 border border-zinc-700 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none">
                <option value="block" ${settings.firewallMode !== 'monitor' ? 'selected' : ''}>Chặn (trả 403)</option>
                <option value="monitor" ${settings.firewallMode === 'monitor' ? 'selected' : ''}>Giám sát (không chặn, chỉ đếm)</option>
              </select>
              <p class="text-[11px] text-zinc-500 mt-1">Chỉ áp dụng khi bật <b>chặn panel</b>. Dùng <b>Giám sát</b> để thử trước.</p>
            </div>
            <div>
              <label class="block text-xs text-zinc-400 mb-1">Giờ tự cập nhật (hàng ngày)</label>
              <input name="firewallUpdateTime" type="time" value="${F.escapeHtml(settings.firewallUpdateTime || '00:00')}" ${canUpdate ? '' : 'disabled'} class="w-full rounded-lg bg-zinc-800 border border-zinc-700 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none" />
              <div class="mt-2">${checkbox('Bật tự cập nhật hàng ngày', 'firewallAutoUpdate', settings.firewallAutoUpdate, 'Tự tải lại nguồn + build lại nhị phân vào giờ trên (khi firewall hoặc API bật). Theo giờ máy chủ.')}</div>
              <div class="mt-2">${checkbox('Tự whitelist IP thật của FRPS/FRPC', 'firewallAutoWhitelist', settings.firewallAutoWhitelist !== false, 'Mỗi 5 phút gom IPv4 công khai thật của các Provider (frps) và Node (frpc) đang quản lý rồi đưa vào whitelist; IP đổi thì tự cập nhật, IP cũ không còn thấy sau 1 giờ thì tự gỡ. Tránh firewall chặn oan chính hệ thống của bạn. Không đụng mục thêm tay.')}</div>
              <div class="mt-2">${checkbox('Tự Sync Firewall sang FRPS', 'firewallAutoSyncFrps', settings.firewallAutoSyncFrps !== false, 'Tự đẩy toàn bộ whitelist (IP thêm tay + IP gốc) thành rule allow ở đầu firewall của mọi FRPS (FRPCustom): mỗi 5 phút và 5 giây sau khi whitelist đổi. Rule khác của frps giữ nguyên. Tắt = chỉ Sync khi bấm nút ở System → Firewall.')}</div>
            </div>
          </div>
          <div class="sm:col-span-2">
            <label class="block text-xs text-zinc-400 mb-1">Nguồn blacklist (mỗi dòng 1 URL)</label>
            <textarea name="firewallSources" rows="4" spellcheck="false" placeholder="https://raw.githubusercontent.com/bitwire-it/ipblocklist/main/inbound.txt&#10;https://…/vpn-list.txt&#10;https://…/abuse.txt" ${canUpdate ? '' : 'disabled'} class="w-full rounded-lg bg-zinc-800 border border-zinc-700 px-3 py-2 text-sm font-mono focus:border-brand-500 focus:outline-none">${F.escapeHtml((settings.firewallSources && settings.firewallSources.length ? settings.firewallSources : [settings.firewallSourceUrl]).filter(Boolean).join('\n'))}</textarea>
            <p class="text-[11px] text-zinc-500 mt-1">Thêm nhiều nguồn VPN/abuse — mỗi dòng 1 URL (file text, mỗi dòng 1 IP hoặc CIDR). Tất cả được <b>tải rồi gộp</b>, dải trùng tự khử. Nguồn nào tải lỗi sẽ bị bỏ qua, không làm hỏng cả blacklist. Tối đa 30 nguồn.</p>
          </div>
          <p class="text-[11px] text-zinc-500">Blacklist chỉ được tải/cập nhật khi bật <b>ít nhất một</b> trong hai công tắc trên. Quản lý & tra cứu ở <b>System → Firewall</b>.</p>
        </div>`)}

        ${(() => {
          const c = cache || {};
          const redisLine = (!c.l2Enabled || c.l2Mode === 'off')
            ? '<span class="text-zinc-400">Tắt</span> <span class="text-zinc-600">· chỉ dùng cache L1 (in-process)</span>'
            : `${c.l2Ready ? '<span class="text-emerald-400">● đã kết nối</span>' : '<span class="text-amber-400">○ chưa kết nối — đang tạm dùng L1</span>'} <span class="text-zinc-500">· ${c.l2Mode === 'embedded' ? `Nhúng, Node tự dựng${c.l2Hosting ? ' (tiến trình này đang HOST)' : ' (nối cổng chung)'}` : 'Redis ngoài'} · <span class="font-mono text-xs">${F.escapeHtml(c.l2Endpoint || '')}</span></span>`;
          return UI.card('Cache &amp; Redis', `<div class="p-5 text-sm space-y-3">
            <div class="space-y-1.5">
              <div><span class="text-zinc-500 inline-block w-36">Redis (L2)</span> ${redisLine} <span class="text-[10px] text-zinc-600">(chỉ đọc — .env)</span></div>
              <div><span class="text-zinc-500 inline-block w-36">Cache L1</span> <span class="text-emerald-400">● luôn bật</span> <span class="text-zinc-500">· ${F.escapeHtml(String(c.l1Size ?? 0))} key trong RAM</span></div>
            </div>
            <div class="border-t border-zinc-800 pt-3 space-y-3">
              ${checkbox('Giữ ấm nền (keep-warm)', 'cacheWarm', settings.cacheWarm, 'Poll nền các instance vừa xem để trang load tức thì. <b>Đánh đổi:</b> sinh request đều đặn tới frps/frpc kể cả khi không ai load lại. Bình thường cache + singleflight đã đủ — chỉ bật khi lưu lượng load cao liên tục.')}
              <div id="warm-opts" class="${settings.cacheWarm ? '' : 'hidden'} grid grid-cols-1 sm:grid-cols-3 gap-4 pl-6">
                ${field('Chu kỳ (giây)', 'cacheWarmIntervalSec', settings.cacheWarmIntervalSec, { type: 'number', hint: 'Nên < 10 (TTL cache) để không nguội.' })}
                ${field('Cửa sổ nóng (phút)', 'cacheWarmWindowMin', settings.cacheWarmWindowMin, { type: 'number', hint: 'Giữ ấm bao lâu sau lần xem cuối.' })}
                ${field('Đồng thời tối đa', 'cacheWarmConcurrency', settings.cacheWarmConcurrency, { type: 'number', hint: 'Số upstream song song mỗi vòng.' })}
              </div>
              ${c.warmEnabled ? `<p class="text-[11px] text-zinc-500 pl-6">Đang giữ ấm <b>${F.escapeHtml(String(c.warmCount ?? 0))}</b> instance.</p>` : ''}
            </div>
            <p class="text-[11px] text-zinc-500 pt-1 leading-relaxed border-t border-zinc-800 mt-1">Bật Redis qua <span class="font-mono">.env</span>: <span class="font-mono">REDIS_EMBEDDED=1</span> (Node tự dựng, không cần cài) hoặc <span class="font-mono">REDIS_URL=redis://…</span> (Redis ngoài); đổi xong phải <b>khởi động lại</b>. Giữ ấm đổi tại đây <b>có hiệu lực ngay</b>.</p>
          </div>`);
        })()}

        <div id="settings-error" class="hidden rounded-lg px-3 py-2 text-sm bg-red-900/40 border border-red-700 text-red-200"></div>
        ${canUpdate ? `<div>${UI.btn('Lưu cấu hình', { variant: 'primary', attrs: 'id="settings-save"' })}</div>` : '<p class="text-xs text-zinc-500">Bạn không có quyền sửa cấu hình.</p>'}
      </form>
    </div>`;

    // Hiện/ẩn tùy chọn SSL & ACME theo lựa chọn
    const formEl = root.querySelector('#settings-form');
    formEl.querySelector('[name=panelSSL]')?.addEventListener('change', (e) => {
      root.querySelector('#ssl-opts').classList.toggle('hidden', !e.target.checked);
    });
    formEl.querySelector('[name=sslMode]')?.addEventListener('change', (e) => {
      root.querySelector('#acme-opts').classList.toggle('hidden', e.target.value !== 'acme');
    });
    formEl.querySelector('[name=cacheWarm]')?.addEventListener('change', (e) => {
      root.querySelector('#warm-opts').classList.toggle('hidden', !e.target.checked);
    });

    if (!canUpdate) return;
    root.querySelector('#settings-save').addEventListener('click', async () => {
      const f = root.querySelector('#settings-form').elements;
      const errBox = root.querySelector('#settings-error');
      errBox.classList.add('hidden');
      const payload = {
        siteName: f.siteName.value.trim(),
        loginSubtitle: f.loginSubtitle.value.trim(),
        sessionTimeoutMinutes: Number(f.sessionTimeoutMinutes.value),
        rememberDays: Number(f.rememberDays.value),
        auditRetentionDays: Number(f.auditRetentionDays.value),
        auditLogReads: f.auditLogReads.checked,
        serverIP: f.serverIP.value.trim(),
        serverPort: Number(f.serverPort.value) || 0,
        panelSSL: f.panelSSL.checked,
        sslMode: f.sslMode.value,
        sslCertFile: f.sslCertFile.value.trim(),
        sslKeyFile: f.sslKeyFile.value.trim(),
        acmeEmail: f.acmeEmail.value.trim(),
        acmeAutoRenew: f.acmeAutoRenew.checked,
        acmeStaging: f.acmeStaging.checked,
        trustProxy: f.trustProxy.checked,
        frpApiTimeout: Number(f.frpApiTimeout.value),
        require2fa: f.require2fa.checked,
        strongPassword: f.strongPassword.checked,
        panelDomain: f.panelDomain.value.trim(),
        securityEntrance: f.securityEntrance.value.trim(),
        firewallEnabled: f.firewallEnabled.checked,
        firewallApiEnabled: f.firewallApiEnabled.checked,
        firewallMode: f.firewallMode.value,
        firewallAutoUpdate: f.firewallAutoUpdate.checked,
        firewallAutoWhitelist: f.firewallAutoWhitelist.checked,
        firewallAutoSyncFrps: f.firewallAutoSyncFrps.checked,
        firewallUpdateTime: f.firewallUpdateTime.value,
        firewallSources: f.firewallSources.value.split(/[\r\n]+/).map((u) => u.trim()).filter(Boolean),
        cacheWarm: f.cacheWarm.checked,
        cacheWarmIntervalSec: Number(f.cacheWarmIntervalSec.value),
        cacheWarmWindowMin: Number(f.cacheWarmWindowMin.value),
        cacheWarmConcurrency: Number(f.cacheWarmConcurrency.value),
      };
      try {
        const res = await API.updateSettings(payload);
        Store.state.settings.siteName = res.settings.siteName;
        Store.state.settings.loginSubtitle = res.settings.loginSubtitle;
        if (res.panel && res.panel.changed) {
          UI.toast(`Địa chỉ panel đổi sang ${res.panel.url} — đang chuyển...`, 'info');
          setTimeout(() => { window.location.href = res.panel.url; }, 2500);
        } else {
          UI.toast('Đã lưu cấu hình.', 'success');
          App.rerender();
        }
      } catch (err) { errBox.textContent = '✗ ' + err.message; errBox.classList.remove('hidden'); }
    });
  },
};
