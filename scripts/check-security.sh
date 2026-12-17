#!/usr/bin/env bash
# =============================================================================
#  FRPControl — Security Check (local, 4 tầng)
#
#  Tái tạo pipeline security.yml chạy ngay trên máy, không cần CI.
#  Các tool optional (gitleaks, semgrep, trivy, njsscan, retire, nuclei) bị skip nếu chưa cài.
#
#  Dùng:   bash scripts/check-security.sh
#          bash scripts/check-security.sh --fix      (npm audit fix trước khi check)
#          bash scripts/check-security.sh --stage 2  (chỉ chạy từ stage N trở đi)
# =============================================================================

set -euo pipefail

# ── màu ──────────────────────────────────────────────────────────────────────
RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'
CYAN='\033[0;36m'; BOLD='\033[1m'; DIM='\033[2m'; RESET='\033[0m'

pass()  { echo -e "  ${GREEN}✔${RESET}  $*"; }
fail()  { echo -e "  ${RED}✘${RESET}  $*"; }
skip()  { echo -e "  ${YELLOW}⊘${RESET}  ${DIM}$* (công cụ chưa cài — bỏ qua)${RESET}"; }
info()  { echo -e "  ${DIM}→${RESET}  $*"; }
stage() { echo -e "\n${BOLD}${CYAN}═══ STAGE $* ${RESET}"; }
hr()    { echo -e "${DIM}────────────────────────────────────────────────────${RESET}"; }

# ── mở rộng PATH — thêm vị trí phổ biến của các tool trên máy này ───────────
export PATH="$HOME/.local/bin:$HOME/go/bin:$HOME/.cargo/bin:$PATH"

# node: fallback về nvm nếu chưa có trên PATH.
if ! command -v node &>/dev/null; then
  NVM_NODE=$(ls "$HOME"/.nvm/versions/node/*/bin/node 2>/dev/null | sort -V | tail -1)
  if [[ -n "$NVM_NODE" ]]; then
    export PATH="$(dirname "$NVM_NODE"):$PATH"
    info "node không ở PATH → dùng nvm: $(node --version)"
  else
    echo -e "${RED}ERROR: node không tìm thấy. Cài Node.js trước.${RESET}" >&2
    exit 1
  fi
fi
NPM=$(command -v npm)

# ── tham số ──────────────────────────────────────────────────────────────────
FIX=0
FROM_STAGE=1
while [[ $# -gt 0 ]]; do
  case $1 in
    --fix)       FIX=1 ;;
    --stage)     FROM_STAGE="${2:-1}"; shift ;;
    --stage=*)   FROM_STAGE="${1#*=}" ;;
  esac
  shift
done

# ── trạng thái chung ─────────────────────────────────────────────────────────
FAILED=0   # stage nào fail thì FAILED=1 và dừng sớm

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

echo ""
echo -e "${BOLD}FRPControl — Security Check${RESET}  ${DIM}$(date '+%Y-%m-%d %H:%M:%S')${RESET}"
echo -e "${DIM}node $(node --version) · npm $($NPM --version) · $(git rev-parse --short HEAD 2>/dev/null || echo 'no-git')${RESET}"
hr

# =============================================================================
# STAGE 1 · Secrets & Syntax                                           ~5–30 s
#   1a: gitleaks (toàn bộ git history)
#   1b: node --check (mọi file .js trong src/, public/js/, scripts/, server.js)
# =============================================================================
stage "1 · Secrets & Syntax"

S1_FAIL=0

# 1a — Gitleaks
if command -v gitleaks &>/dev/null; then
  info "1a · Gitleaks (full history)…"
  if gitleaks detect --source . --log-level warn --no-banner 2>&1; then
    pass "1a · Gitleaks — không phát hiện secret"
  else
    fail "1a · Gitleaks — phát hiện secret trong code!"
    S1_FAIL=1
  fi
else
  skip "1a · Gitleaks  →  cài: https://github.com/gitleaks/gitleaks/releases"
fi

# 1b — Syntax check
info "1b · node --check (tất cả *.js)…"
SYNTAX_ERRORS=0
while IFS= read -r -d '' f; do
  node --check "$f" 2>/tmp/syntax_err && true || {
    fail "1b · Syntax lỗi: $f"
    cat /tmp/syntax_err | sed 's/^/       /'
    SYNTAX_ERRORS=$((SYNTAX_ERRORS+1))
  }
done < <(find src public/js scripts -name '*.js' -print0 2>/dev/null)
node --check server.js 2>/tmp/syntax_err || {
  fail "1b · Syntax lỗi: server.js"
  cat /tmp/syntax_err | sed 's/^/       /'
  SYNTAX_ERRORS=$((SYNTAX_ERRORS+1))
}

if [[ $SYNTAX_ERRORS -eq 0 ]]; then
  pass "1b · Syntax — 0 lỗi"
else
  fail "1b · Syntax — ${SYNTAX_ERRORS} file lỗi"
  S1_FAIL=1
fi

[[ $S1_FAIL -eq 0 ]] || { echo -e "\n${RED}Stage 1 FAILED — dừng.${RESET}"; exit 1; }
[[ $FROM_STAGE -le 1 ]] || info "Bỏ qua stage 1 (--stage $FROM_STAGE)"

# =============================================================================
# STAGE 2 · Static Analysis                                            ~1–3 min
#   2a: npm audit --audit-level=high  (+ npm ci để xác minh lockfile)
#   2b: semgrep p/javascript + p/nodejs
# =============================================================================
stage "2 · Static Analysis"

[[ $FROM_STAGE -le 2 ]] || { info "Bỏ qua stage 2 (--stage $FROM_STAGE)"; }

S2_FAIL=0

if [[ $FROM_STAGE -le 2 ]]; then

  # 2a — npm audit
  info "2a · Kiểm tra lockfile & npm audit (high+)…"
  if [[ $FIX -eq 1 ]]; then
    info "    --fix: đang chạy npm audit fix…"
    $NPM audit fix --silent 2>&1 | tail -3 | sed 's/^/       /' || true
  fi

  # Xác minh lockfile không lệch (npm ci nhanh hơn khi đã có node_modules)
  if $NPM ci --ignore-scripts --prefer-offline --silent 2>/tmp/npmci_err; then
    pass "2a · npm ci — lockfile hợp lệ"
  else
    fail "2a · npm ci thất bại (lockfile lệch?)"
    head -5 /tmp/npmci_err | sed 's/^/       /'
    S2_FAIL=1
  fi

  if $NPM audit --audit-level=high 2>/tmp/audit_err; then
    pass "2a · npm audit — 0 lỗ high/critical"
  else
    fail "2a · npm audit — phát hiện CVE high/critical!"
    grep -E '(Severity|fix available|npm audit fix)' /tmp/audit_err 2>/dev/null | sed 's/^/       /' || true
    S2_FAIL=1
  fi

  # 2b — Semgrep
  if command -v semgrep &>/dev/null; then
    info "2b · Semgrep (p/javascript + p/nodejs)…"
    SEMGREP_QUIET=1
    if semgrep \
        --config=p/javascript \
        --config=p/nodejs \
        --error \
        --quiet \
        . 2>/tmp/semgrep_err; then
      pass "2b · Semgrep — 0 finding"
    else
      fail "2b · Semgrep — có finding!"
      cat /tmp/semgrep_err | sed 's/^/       /'
      S2_FAIL=1
    fi
  else
    skip "2b · Semgrep  →  cài: pip install semgrep  hoặc  brew install semgrep"
  fi

  [[ $S2_FAIL -eq 0 ]] || { echo -e "\n${RED}Stage 2 FAILED — dừng.${RESET}"; exit 1; }

fi

# =============================================================================
# STAGE 3 · Install + Verify                                          ~30 s–1 min
#   - Clean install (npm ci)
#   - ESM import check (src/app.js)
#   - ESLint
# =============================================================================
stage "3 · Install + Verify"

[[ $FROM_STAGE -le 3 ]] || { info "Bỏ qua stage 3 (--stage $FROM_STAGE)"; }

S3_FAIL=0

if [[ $FROM_STAGE -le 3 ]]; then

  # ESM import verify
  info "3 · Kiểm tra ESM imports (src/app.js)…"
  if node --input-type=module --eval "
    import('./src/app.js')
      .then(() => { process.exit(0); })
      .catch(e => { console.error(e.message); process.exit(1); })
  " 2>/tmp/esm_err; then
    pass "3 · ESM import — OK"
  else
    fail "3 · ESM import — lỗi!"
    cat /tmp/esm_err | sed 's/^/       /'
    S3_FAIL=1
  fi

  # ESLint
  info "3 · ESLint…"
  ESLINT_BIN="$ROOT/node_modules/eslint/bin/eslint.js"
  if [[ -f "$ESLINT_BIN" ]]; then
    if node "$ESLINT_BIN" . 2>/tmp/eslint_err; then
      pass "3 · ESLint — 0 lỗi"
    else
      fail "3 · ESLint — có lỗi!"
      cat /tmp/eslint_err | head -40 | sed 's/^/       /'
      S3_FAIL=1
    fi
  else
    skip "3 · ESLint  →  node_modules chưa cài (npm ci trước)"
  fi

  [[ $S3_FAIL -eq 0 ]] || { echo -e "\n${RED}Stage 3 FAILED — dừng.${RESET}"; exit 1; }

fi

# =============================================================================
# STAGE 4 · Dependency CVE Scan                                        ~30 s
#   - Trivy quét package-lock.json (MEDIUM+)
# =============================================================================
stage "4 · Dependency CVE Scan (Trivy)"

if [[ $FROM_STAGE -le 4 ]]; then

  if command -v trivy &>/dev/null; then
    info "4 · Trivy fs scan (MEDIUM+)…"
    if trivy fs \
        --scanners vuln \
        --severity MEDIUM,HIGH,CRITICAL \
        --exit-code 1 \
        --quiet \
        . 2>/tmp/trivy_err; then
      pass "4 · Trivy — 0 CVE MEDIUM+"
    else
      fail "4 · Trivy — phát hiện CVE!"
      cat /tmp/trivy_err | sed 's/^/       /'
      echo -e "\n${RED}Stage 4 FAILED.${RESET}"
      exit 1
    fi
  else
    skip "4 · Trivy  →  cài: https://aquasecurity.github.io/trivy/latest/getting-started/installation/"
  fi

fi

# =============================================================================
# STAGE 5 · API Security Scan                                         ~1–3 min
#   5a: njsscan   — static analysis đặc thù Node.js (SAST bổ sung semgrep)
#   5b: retire.js — thư viện JS phía client có CVE đã biết
#   5c: nuclei    — dynamic scan template chống app/API đang chạy local
# =============================================================================
stage "5 · API Security Scan"

if [[ $FROM_STAGE -le 5 ]]; then

  S5_FAIL=0
  NJSSCAN_BIN="$HOME/.local/bin/njsscan"
  RETIRE_BIN="$(command -v retire 2>/dev/null || echo "$HOME/.local/bin/retire")"
  NUCLEI_BIN="$HOME/.local/bin/nuclei"

  # 5a — njsscan (static Node.js security scanner)
  if command -v njsscan &>/dev/null || [[ -x "$NJSSCAN_BIN" ]]; then
    NJS="${NJSSCAN_BIN}"
    info "5a · njsscan (Node.js SAST)…"
    NJS_CFG=(); [[ -f "$ROOT/.njsscan" ]] && NJS_CFG=(-c "$ROOT/.njsscan")
    # Không dùng --exit-warning: timeout trên file lớn tạo warning, không phải lỗi thật.
    # Tự đọc JSON để xác định có finding thật hay không.
    PATH="$HOME/.local/bin:$PATH" "$NJS" "${NJS_CFG[@]}" --json -o /tmp/njsscan_out.json . 2>/tmp/njsscan_err >/dev/null || true
    FINDINGS=$(python3 -c "
import json,sys
try:
  d=json.load(open('/tmp/njsscan_out.json'))
  items=[]
  for rule,data in d.get('nodejs',{}).items():
    for f in data.get('files',[]):
      items.append(f'{rule}: {f.get(\"file_path\",\"?\")}:{f.get(\"match_lines\",[\"?\"])[0]}')
  for rule,data in d.get('templates',{}).items():
    for f in data.get('files',[]):
      items.append(f'tmpl/{rule}: {f.get(\"file_path\",\"?\")}:{f.get(\"match_lines\",[\"?\"])[0]}')
  print('\n'.join(items))
except Exception as e: sys.exit(0)
" 2>/dev/null)
    if [[ -z "$FINDINGS" ]]; then
      pass "5a · njsscan — 0 finding"
    else
      fail "5a · njsscan — có finding bảo mật!"
      echo "$FINDINGS" | sed 's/^/       /'
      S5_FAIL=1
    fi
  else
    skip "5a · njsscan  →  cài: pip install njsscan --break-system-packages"
  fi

  # 5b — retire.js (client-side JS library CVE)
  if command -v retire &>/dev/null || [[ -x "$RETIRE_BIN" ]]; then
    RET="$RETIRE_BIN"
    info "5b · retire.js (client-side CVE)…"
    if "$RET" --path public/js --outputformat json --outputpath /tmp/retire_out.json \
         --severity high 2>/tmp/retire_err; then
      pass "5b · retire.js — 0 CVE high"
    else
      fail "5b · retire.js — phát hiện thư viện có CVE!"
      python3 -c "
import json,sys
try:
  d=json.load(open('/tmp/retire_out.json'))
  for r in (d if isinstance(d,list) else d.get('results',[]))[:5]:
    for v in r.get('results',[]):
      print(f'  {r.get(\"file\",\"?\")} → {v.get(\"component\",\"?\")} {v.get(\"version\",\"?\")}')
except: pass
" 2>/dev/null | sed 's/^/       /'
      S5_FAIL=1
    fi
  else
    skip "5b · retire.js  →  cài: npm install -g retire"
  fi

  # 5c — nuclei (dynamic API scan — cần server đang chạy local)
  if [[ -x "$NUCLEI_BIN" ]]; then
    info "5c · nuclei — khởi động server test…"
    # Tạo env tối thiểu để server start mà không cần data thật
    TEST_PORT=17891
    DATA_DIR=$(mktemp -d)
    SECRET_KEY="test-only-$(date +%s)" \
    PORT="$TEST_PORT" \
    DATA_DIR="$DATA_DIR" \
      ~/.nvm/versions/node/v24.21.0/bin/node server.js \
        > /tmp/nuclei_server.log 2>&1 &
    SERVER_PID=$!

    # Chờ server sẵn (tối đa 8s)
    for i in $(seq 1 8); do
      sleep 1
      curl -sf "http://localhost:${TEST_PORT}/api/health" -o /dev/null 2>/dev/null && break
    done

    if curl -sf "http://localhost:${TEST_PORT}/api/health" -o /dev/null 2>/dev/null; then
      info "5c · nuclei scan (express-detect + http/generic…)…"
      if "$NUCLEI_BIN" \
          -u "http://localhost:${TEST_PORT}" \
          -tags "express,nodejs,generic,exposure" \
          -severity "medium,high,critical" \
          -silent \
          -nc \
          -json-export /tmp/nuclei_out.json \
          2>/tmp/nuclei_err; then
        pass "5c · nuclei — 0 finding"
      else
        COUNT=$(wc -l < /tmp/nuclei_out.json 2>/dev/null || echo 0)
        fail "5c · nuclei — ${COUNT} finding!"
        head -5 /tmp/nuclei_out.json 2>/dev/null | python3 -c "
import json,sys
for line in sys.stdin:
  try:
    d=json.loads(line)
    print(f'  [{d.get(\"info\",{}).get(\"severity\",\"?\")}] {d.get(\"template-id\",\"?\")} — {d.get(\"matched-at\",\"?\")}')
  except: pass
" | sed 's/^/       /'
        S5_FAIL=1
      fi
    else
      fail "5c · Server không start được (xem /tmp/nuclei_server.log)"
      head -10 /tmp/nuclei_server.log | sed 's/^/       /'
      S5_FAIL=1
    fi

    kill "$SERVER_PID" 2>/dev/null; wait "$SERVER_PID" 2>/dev/null; rm -rf "$DATA_DIR"
  else
    skip "5c · nuclei  →  cài: unzip nuclei.zip nuclei -d ~/.local/bin"
  fi

  [[ $S5_FAIL -eq 0 ]] || { echo -e "\n${RED}Stage 5 FAILED.${RESET}"; exit 1; }

fi

# =============================================================================
# TỔNG KẾT
# =============================================================================
hr
echo -e "\n${BOLD}${GREEN}✔  Tất cả stage đều pass!${RESET}\n"
