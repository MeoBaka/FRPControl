/**
 * Redis NHÚNG — một server nói giao thức RESP2, viết thuần Node (node:net), 0 dependency.
 *
 * Mục đích: "chạy Node là có Redis luôn" mà KHÔNG cần cài redis-server / Docker / binary ngoài.
 * Cache L2 (redis.client) nối vào đây y như nối Redis thật.
 *
 * Mô hình "ai bind cổng trước thì host":
 *   - Panel đầu tiên listen được cổng -> nó HOST kho dữ liệu (in-process).
 *   - Panel sau gặp EADDRINUSE -> KHÔNG host, chỉ nối vào cổng đó như client -> DÙNG CHUNG cache.
 * Nhờ vậy nhiều instance panel chia sẻ cache; một instance thì tự host (tương đương L1 + phí RESP).
 *
 * Hỗ trợ: PING, GET, SET (PX/EX), DEL, EXISTS, AUTH/SELECT (nhận & +OK), QUIT. Có TTL + sweep.
 */
import net from 'node:net';

/**
 * Parse 1 lệnh RESP (mảng bulk-string) từ buffer. Trả { args:Buffer[], rest:Buffer } hoặc null nếu chưa đủ.
 * Cũng chấp nhận lệnh inline ("PING\r\n") cho chắc.
 */
function parseCommand(buf) {
  if (buf.length < 1) return null;
  if (buf[0] !== 0x2a) { // không phải '*': coi là inline
    const nl = buf.indexOf('\r\n');
    if (nl === -1) return null;
    const line = buf.toString('utf8', 0, nl).trim();
    return { args: line ? line.split(/\s+/).map((s) => Buffer.from(s)) : [], rest: buf.subarray(nl + 2) };
  }
  let off = buf.indexOf('\r\n');
  if (off === -1) return null;
  const n = Number(buf.toString('utf8', 1, off));
  off += 2;
  const args = [];
  for (let k = 0; k < n; k++) {
    if (off >= buf.length || buf[off] !== 0x24) return null; // cần '$'
    const j = buf.indexOf('\r\n', off);
    if (j === -1) return null;
    const len = Number(buf.toString('utf8', off + 1, j));
    const start = j + 2;
    const end = start + len;
    if (buf.length < end + 2) return null; // chưa đủ payload + CRLF
    args.push(buf.subarray(start, end));
    off = end + 2;
  }
  return { args, rest: buf.subarray(off) };
}

/**
 * Thử khởi động Redis nhúng ở host:port.
 * Trả Promise< { hosted:boolean, port, close?:fn } >:
 *   hosted=true  -> tiến trình này đang HOST kho (có close()).
 *   hosted=false -> cổng đã có người host (hoặc lỗi khác) -> chỉ nên nối vào như client.
 */
export function startEmbeddedRedis({ host = '127.0.0.1', port = 6379, log = console.log } = {}) {
  const store = new Map(); // key -> { val:Buffer, exp:number(ms, 0=vĩnh viễn) }
  const now = () => Date.now();
  const alive = (e) => e && (e.exp === 0 || e.exp > now());

  const sweep = setInterval(() => {
    const t = now();
    for (const [k, e] of store) if (e.exp && e.exp <= t) store.delete(k);
  }, 30000);
  sweep.unref?.();

  const bulk = (v) => {
    const b = Buffer.isBuffer(v) ? v : Buffer.from(String(v));
    return Buffer.concat([Buffer.from(`$${b.length}\r\n`), b, Buffer.from('\r\n')]);
  };

  function doSet(args) {
    const key = args[1].toString();
    const val = args[2];
    let exp = 0;
    let nx = false;
    for (let i = 3; i < args.length; i++) {
      const o = args[i].toString().toUpperCase();
      if (o === 'PX') exp = now() + Number(args[++i]);
      else if (o === 'EX') exp = now() + Number(args[++i]) * 1000;
      else if (o === 'NX') nx = true;
    }
    if (nx && alive(store.get(key))) return Buffer.from('$-1\r\n'); // đã có key còn hạn -> không đặt
    store.set(key, { val, exp });
    return Buffer.from('+OK\r\n');
  }

  function execute(cmd, args) {
    switch (cmd) {
      case 'PING': return Buffer.from(args[1] ? bulk(args[1]) : '+PONG\r\n');
      case 'AUTH': case 'SELECT': case 'QUIT': return Buffer.from('+OK\r\n');
      case 'SET': return doSet(args);
      case 'GET': {
        const k = args[1].toString();
        const e = store.get(k);
        if (!alive(e)) { store.delete(k); return Buffer.from('$-1\r\n'); }
        return bulk(e.val);
      }
      case 'DEL': {
        let n = 0;
        for (let i = 1; i < args.length; i++) if (store.delete(args[i].toString())) n += 1;
        return Buffer.from(`:${n}\r\n`);
      }
      case 'EXISTS': return Buffer.from(`:${alive(store.get(args[1].toString())) ? 1 : 0}\r\n`);
      default: return Buffer.from(`-ERR unknown command '${cmd}'\r\n`);
    }
  }

  const server = net.createServer((sock) => {
    sock.setNoDelay(true);
    let buf = Buffer.alloc(0);
    sock.on('data', (chunk) => {
      buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
      for (;;) {
        const p = parseCommand(buf);
        if (!p) break;
        buf = p.rest;
        if (p.args.length) sock.write(execute(p.args[0].toString().toUpperCase(), p.args));
      }
    });
    sock.on('error', () => {}); // client ngắt giữa chừng -> bỏ qua
  });

  return new Promise((resolve) => {
    server.once('error', (err) => {
      clearInterval(sweep);
      // EADDRINUSE = đã có panel khác host cổng này -> ta làm client, KHÔNG coi là lỗi.
      resolve({ hosted: false, port, reason: err.code === 'EADDRINUSE' ? 'already-hosted' : err.message });
    });
    server.listen(port, host, () => {
      log(`[FRPControl] Redis nhúng (Node, RESP) đang HOST tại ${host}:${port}.`);
      resolve({ hosted: true, port, close: () => { clearInterval(sweep); server.close(); } });
    });
  });
}
