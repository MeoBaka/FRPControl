import { createApp } from './src/app.js';
import { config } from './src/config.js';
import { bootstrap } from './src/services/bootstrap.js';
import { startServer, getListenInfo, startRenewScheduler } from './src/runtime.js';
import { startScheduler as startFirewallScheduler } from './src/services/blacklist.service.js';
import { startAutoWhitelist } from './src/services/autoWhitelist.service.js';
import { initCache, closeCache } from './src/services/cache.service.js';
import { versionLabel } from './src/services/version.service.js';

const seeded = await bootstrap();
await initCache(); // cache 2 tầng: L1 + L2 Redis (ngoài qua REDIS_URL, hoặc nhúng qua REDIS_EMBEDDED)
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { closeCache(); process.exit(0); });
const app = createApp();

await startServer(app);
startRenewScheduler();
startFirewallScheduler();
startAutoWhitelist(); // whitelist IPv4 thật của FRPS/FRPC, tự cập nhật khi IP đổi
const info = getListenInfo();
const scheme = info.ssl ? 'https' : 'http';
const hostShown = info.host || 'localhost';

console.log('');
console.log('  ╔══════════════════════════════════════════════╗');
console.log('  ║             FRPControl Dashboard             ║');
console.log('  ╚══════════════════════════════════════════════╝');
console.log('');
console.log(`  ▸ Phiên bản:  ${versionLabel()}`);
console.log(`  ▸ Dashboard:  ${scheme}://${hostShown}:${info.port}`);
console.log(`  ▸ Data dir:   ${config.dataDir}`);
console.log(
  `  ▸ Mã hóa MK:  AES-256-GCM${config.encKeySource === 'secret' ? ' (khóa từ SECRET_KEY)' : ' (khóa tự sinh data/.enc-secret — đặt SECRET_KEY để tự quản lý/di chuyển)'}`
);
if (seeded) {
  console.log('');
  console.log('  ┌────────────────── TÀI KHOẢN ADMIN ──────────────────┐');
  console.log(`  │  Username: ${seeded.username}`);
  console.log(`  │  Password: ${seeded.password}`);
  console.log('  │  ⚠ Đăng nhập rồi ĐỔI MẬT KHẨU ngay trong System → Users');
  console.log('  └─────────────────────────────────────────────────────┘');
}
console.log('');
