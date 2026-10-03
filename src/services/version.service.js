/**
 * Phiên bản FRPControl.
 *
 * - version   : từ package.json (nguồn sự thật duy nhất, đổi ở đó khi phát hành).
 * - commit    : đọc thẳng .git (HEAD -> ref -> refs/heads hoặc packed-refs), KHÔNG cần git cài trên
 *               máy chạy; hỗ trợ cả worktree (.git là file "gitdir:"). Không có .git -> rỗng.
 * - branch    : tên nhánh đang checkout ('' khi detached HEAD).
 * - startedAt : lúc tiến trình khởi động — mã đang chạy chính là mã ở thời điểm này.
 *
 * Tính một lần khi nạp module (đúng với "bản đang chạy"), dùng cho /api/health + banner console.
 */
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

/** Thư mục .git thật. Worktree/submodule: .git là FILE "gitdir: <đường dẫn>". */
function resolveGitDir(root) {
  const p = path.join(root, '.git');
  try {
    if (fs.statSync(p).isDirectory()) return p;
    const m = fs.readFileSync(p, 'utf8').match(/^gitdir:\s*(.+?)\s*$/m);
    return m ? path.resolve(root, m[1]) : null;
  } catch { return null; }
}

function readGit(root) {
  const out = { commit: '', branch: '' };
  const gitDir = resolveGitDir(root);
  if (!gitDir) return out;
  try {
    // Worktree: HEAD nằm trong gitDir riêng, còn refs/packed-refs nằm ở "commondir".
    let common = gitDir;
    const commonFile = path.join(gitDir, 'commondir');
    if (fs.existsSync(commonFile)) common = path.resolve(gitDir, fs.readFileSync(commonFile, 'utf8').trim());

    const head = fs.readFileSync(path.join(gitDir, 'HEAD'), 'utf8').trim();
    const m = head.match(/^ref:\s*(.+)$/);
    if (!m) { out.commit = head.slice(0, 7); return out; } // detached HEAD: HEAD chứa thẳng SHA
    const ref = m[1].trim();
    out.branch = ref.replace(/^refs\/heads\//, '');
    const refFile = path.join(common, ref);
    if (fs.existsSync(refFile)) { out.commit = fs.readFileSync(refFile, 'utf8').trim().slice(0, 7); return out; }
    // Ref đã được gói vào packed-refs (sau git gc / fetch).
    const packed = fs.readFileSync(path.join(common, 'packed-refs'), 'utf8');
    const line = packed.split('\n').find((l) => l.endsWith(' ' + ref));
    if (line) out.commit = line.slice(0, 7);
  } catch { /* repo thiếu file -> bỏ trống, không làm sập panel */ }
  return out;
}

const pkg = readJson(path.join(config.root, 'package.json')) || {};
const git = readGit(config.root);
const startedAt = new Date().toISOString();

export const VERSION = String(pkg.version || '0.0.0');

/** { version, commit, branch, startedAt } — commit/branch rỗng khi không có .git. */
export function getVersionInfo() {
  return { version: VERSION, commit: git.commit, branch: git.branch, startedAt };
}

/** Chuỗi ngắn để log: "v1.1.0 (9f87b12, meobaka)" hoặc "v1.1.0". */
export function versionLabel() {
  const extra = [git.commit, git.branch].filter(Boolean).join(', ');
  return `v${VERSION}${extra ? ` (${extra})` : ''}`;
}
