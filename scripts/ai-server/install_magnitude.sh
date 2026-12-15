#!/usr/bin/env bash
# =============================================================================
# twinverse-ai (192.168.219.117) 전용 — Magnitude 로컬 LLM 엔진 설치/구성
# =============================================================================
#
# 사용법: twinverse-ai 에 SSH 로 접속한 뒤, root 가 아닌 평소 계정으로 실행한다.
#
#   bash scripts/ai-server/install_magnitude.sh
#   bash scripts/ai-server/install_magnitude.sh --model qwen4-35b-a3b --vram-reserve 6G
#
# 하는 일 (여러 번 실행해도 안전하다):
#   1. 서버 확인: twinverse-ai 인지, x86_64 / glibc 2.34+ / NVIDIA 드라이버 / 디스크 / 포트
#   2. Magnitude CLI 설치 (공식 설치 스크립트, sudo 불필요, ~/.magnitude)
#   3. 네트워크 접근 켜기 + API 키 생성 (~/.magnitude/config.json, 권한 600)
#   4. systemd 사용자 서비스 등록 + linger (부팅 시 자동 시작, 로그아웃 후에도 유지)
#   5. VRAM 예약 (Whisper / Wan 비디오 / Ollama 가 쓸 몫을 남긴다)
#   6. 기본 모델 다운로드 (기본 qwen4-35b-a3b) + 스모크 테스트
#   7. ufw 가 켜져 있으면 LAN 과 Docker 대역에만 10100 포트 허용
#   8. TwinverseAI 에 넣을 환경변수를 ~/.magnitude/twinverse.env (권한 600) 로 저장
#
# 이 스크립트는 Ollama 를 건드리지 않는다. 기존 Ollama 는 폴백으로 그대로 남는다.
# 자세한 설명: docs/local-llm-magnitude.md
# =============================================================================
set -euo pipefail

SERVER_IP="192.168.219.117"
PORT="${MAGNITUDE_PORT:-10100}"
MODEL="qwen4-35b-a3b"
VRAM_RESERVE="6G"
IDLE_MINUTES="60"
LAN_CIDR="192.168.219.0/24"
DOCKER_CIDR="172.16.0.0/12"
VERSION=""
BIND=""
PULL_TIMEOUT=7200
SKIP_FIREWALL=0
ROTATE_KEY=0
FORCE_HOST=0

MAG_HOME="$HOME/.magnitude"
MAG_BIN="$MAG_HOME/bin/magnitude"
CONFIG="$MAG_HOME/config.json"
ENV_OUT="$MAG_HOME/twinverse.env"
UNIT_DIR="$HOME/.config/systemd/user"
UNIT="$UNIT_DIR/magnitude.service"
LOCAL_URL="http://127.0.0.1:$PORT"

log()  { printf '\033[1;36m[magnitude]\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m[magnitude] 경고:\033[0m %s\n' "$*" >&2; }
die()  { printf '\033[1;31m[magnitude] 중단:\033[0m %s\n' "$*" >&2; exit 1; }

usage() {
  cat <<EOF
사용법: $0 [옵션]

  --model ID           내려받을 모델 (기본 $MODEL, 내려받지 않으려면 none)
  --vram-reserve SIZE  다른 GPU 작업용으로 남길 VRAM (기본 $VRAM_RESERVE, 끄려면 auto)
  --idle-minutes N     요청이 없을 때 모델을 내리기까지의 분 (기본 $IDLE_MINUTES, 안 내리려면 never)
  --bind IP            이 IP 한 곳에서만 받기 (기본: 모든 인터페이스, 키 필수)
  --lan-cidr CIDR      ufw 에서 허용할 LAN 대역 (기본 $LAN_CIDR)
  --version VER        Magnitude 버전 고정 (기본: 최신 안정판, 자동 업데이트)
  --pull-timeout SEC   모델 다운로드 대기 한도 (기본 $PULL_TIMEOUT)
  --rotate-key         API 키를 새로 만든다 (TwinverseAI 쪽 키도 같이 바꿔야 함)
  --skip-firewall      ufw 규칙을 건드리지 않는다
  --force-host         twinverse-ai 가 아닌 서버에서도 실행 (권장하지 않음)
  -h, --help           이 도움말
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --model) MODEL="${2:?}"; shift 2 ;;
    --vram-reserve) VRAM_RESERVE="${2:?}"; shift 2 ;;
    --idle-minutes) IDLE_MINUTES="${2:?}"; shift 2 ;;
    --bind) BIND="${2:?}"; shift 2 ;;
    --lan-cidr) LAN_CIDR="${2:?}"; shift 2 ;;
    --version) VERSION="${2:?}"; shift 2 ;;
    --pull-timeout) PULL_TIMEOUT="${2:?}"; shift 2 ;;
    --rotate-key) ROTATE_KEY=1; shift ;;
    --skip-firewall) SKIP_FIREWALL=1; shift ;;
    --force-host) FORCE_HOST=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) usage >&2; die "알 수 없는 옵션: $1" ;;
  esac
done

case "$IDLE_MINUTES" in
  never) ;;
  ''|*[!0-9]*) die "--idle-minutes 는 숫자 또는 never 여야 합니다" ;;
esac
case "$PULL_TIMEOUT" in ''|*[!0-9]*) die "--pull-timeout 은 초 단위 숫자여야 합니다" ;; esac

# ── 1. 서버 확인 ──────────────────────────────────────────────────────────────

# 백그라운드 실행(터미널 없음)에서는 sudo 가 비밀번호를 물을 수 없다.
sudo_ok() { sudo -n true 2>/dev/null || [ -t 0 ]; }

[ "$(id -u)" -ne 0 ] || die "root 로 실행하지 마세요. 평소 계정으로 실행하면 필요한 곳에서만 sudo 를 묻습니다."

if ! ip -4 -o addr show 2>/dev/null | grep -q " ${SERVER_IP}/"; then
  if [ "$FORCE_HOST" -eq 1 ]; then
    warn "이 서버에는 $SERVER_IP 가 없습니다 (--force-host 로 계속)."
  else
    die "이 스크립트는 twinverse-ai ($SERVER_IP) 전용입니다. 이 서버에는 그 주소가 없습니다."
  fi
fi

for cmd in curl python3 systemctl ss; do
  command -v "$cmd" >/dev/null 2>&1 || die "'$cmd' 명령이 필요합니다."
done

[ "$(uname -m)" = "x86_64" ] || die "x86_64 서버가 아닙니다: $(uname -m)"

glibc="$(getconf GNU_LIBC_VERSION 2>/dev/null | awk '{print $2}')"
if [ -n "$glibc" ] && [ "$(printf '%s\n2.34\n' "$glibc" | sort -V | head -n1)" != "2.34" ]; then
  die "Magnitude 는 glibc 2.34 이상이 필요합니다 (현재 $glibc)."
fi

if command -v nvidia-smi >/dev/null 2>&1 && nvidia-smi >/dev/null 2>&1; then
  log "GPU: $(nvidia-smi --query-gpu=name,memory.used,memory.total,driver_version --format=csv,noheader | head -n1)"
else
  warn "nvidia-smi 가 GPU 를 보지 못합니다. Magnitude 가 CPU 로만 돌아 매우 느려집니다."
  warn "드라이버 복구 절차는 docs/bugfix-log.md (2026-11-12 항목) 를 참고하세요."
fi

mem_gb="$(awk '/MemTotal/ {printf "%d", $2/1024/1024}' /proc/meminfo)"
log "RAM: ${mem_gb}GB (MoE 모델은 GPU 에 다 안 들어가는 전문가 층을 RAM 에 둡니다)"

free_gb="$(df -BG --output=avail "$HOME" | tail -n1 | tr -dc '0-9')"
if [ "${free_gb:-0}" -lt 60 ]; then
  warn "홈 디스크 여유가 ${free_gb}GB 입니다. 35B 급 모델 하나에 15~25GB 가 필요합니다."
fi

if ss -ltnH "sport = :$PORT" | grep -q .; then
  if ! curl -fsS --max-time 3 "$LOCAL_URL/health" >/dev/null 2>&1; then
    die "포트 $PORT 를 다른 프로그램이 쓰고 있습니다: $(ss -ltnpH "sport = :$PORT" 2>/dev/null | head -n1)"
  fi
  log "포트 $PORT 에서 Magnitude 가 이미 돌고 있습니다. 설정만 다시 맞춥니다."
fi

# ── 2. 설치 ──────────────────────────────────────────────────────────────────

if [ -x "$MAG_BIN" ]; then
  log "이미 설치됨: $("$MAG_BIN" --version 2>/dev/null || echo '버전 확인 실패')"
  if [ -n "$VERSION" ]; then
    log "버전 $VERSION 으로 맞추고 고정합니다."
    "$MAG_BIN" update install "$VERSION" || warn "버전 변경 실패. 현재 버전으로 계속합니다."
  fi
else
  tmpdir="$(mktemp -d)"
  trap 'rm -rf "$tmpdir"' EXIT
  log "공식 설치 스크립트를 내려받습니다 (https://magnitude.dev/install.sh)."
  curl -fsSL --proto '=https' --tlsv1.2 https://magnitude.dev/install.sh -o "$tmpdir/install.sh"
  if [ -n "$VERSION" ]; then
    sh "$tmpdir/install.sh" --version "$VERSION"
  else
    sh "$tmpdir/install.sh"
  fi
  [ -x "$MAG_BIN" ] || die "설치 후에도 $MAG_BIN 이 없습니다. 위 출력을 확인하세요."
  log "설치 완료: $("$MAG_BIN" --version 2>/dev/null || true)"
fi

# ── 3. 네트워크 접근 + API 키 ────────────────────────────────────────────────

mkdir -p "$MAG_HOME"
python3 -I - "$CONFIG" "$ROTATE_KEY" "$BIND" "$IDLE_MINUTES" <<'PY'
import json, os, secrets, sys

path, rotate, bind, idle = sys.argv[1], sys.argv[2] == "1", sys.argv[3], sys.argv[4]
try:
    with open(path, encoding="utf-8") as f:
        cfg = json.load(f)
except FileNotFoundError:
    cfg = {}
if not isinstance(cfg, dict):
    raise SystemExit(f"{path} is not a JSON object")

net = cfg.get("network")
if not isinstance(net, dict):
    net = {}
key = net.get("apiKey")
if rotate or not isinstance(key, str) or len(key) < 32:
    key = "mag-" + secrets.token_hex(32)
net.update({"enabled": True, "apiKey": key, "requireApiKey": True, "remoteApp": False})
if bind:
    net["bind"] = bind
else:
    net.pop("bind", None)
cfg["network"] = net
cfg["modelIdleTimeoutMinutes"] = None if idle == "never" else int(idle)

tmp = path + ".tmp"
fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
with os.fdopen(fd, "w", encoding="utf-8") as f:
    json.dump(cfg, f, indent=2, ensure_ascii=False)
    f.write("\n")
os.replace(tmp, path)
os.chmod(path, 0o600)
PY
log "네트워크 접근을 켰습니다 (키 필수, 웹 관리 화면은 서버 안에서만)."

# ── 4. systemd 사용자 서비스 ─────────────────────────────────────────────────

export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
mkdir -p "$UNIT_DIR" "$MAG_HOME/logs"
cat > "$UNIT" <<'EOF'
[Unit]
Description=Magnitude local LLM engine (TwinverseAI)
After=network-online.target

[Service]
ExecStart=%h/.magnitude/bin/magnitude serve
Restart=always
RestartSec=10

[Install]
WantedBy=default.target
EOF

if [ "$(loginctl show-user "$USER" --property=Linger --value 2>/dev/null)" != "yes" ]; then
  if sudo_ok; then
    log "부팅 시 자동 시작을 위해 linger 를 켭니다 (sudo 비밀번호를 물을 수 있습니다)."
    sudo loginctl enable-linger "$USER"
  else
    warn "sudo 비밀번호가 필요한데 터미널이 없어 linger 를 켜지 못했습니다."
    warn "재부팅 후 자동 시작하려면 터미널에서 직접 실행: sudo loginctl enable-linger $USER"
  fi
fi
systemctl --user daemon-reload
systemctl --user enable magnitude.service >/dev/null
systemctl --user restart magnitude.service
log "서비스를 (다시) 시작했습니다. 로그: journalctl --user -u magnitude -f"

log "Magnitude 가 준비되기를 기다립니다..."
ready=0
for _ in $(seq 1 90); do
  if curl -fsS --max-time 3 "$LOCAL_URL/health" >/dev/null 2>&1; then ready=1; break; fi
  sleep 2
done
[ "$ready" -eq 1 ] || die "3분 안에 준비되지 않았습니다. journalctl --user -u magnitude -n 100 을 확인하세요."
log "준비 완료."
"$MAG_BIN" hardware || true

# ── 5. VRAM 예약 ────────────────────────────────────────────────────────────

if [ "$VRAM_RESERVE" = "auto" ]; then
  "$MAG_BIN" memory reset || warn "메모리 설정 초기화 실패"
else
  if "$MAG_BIN" memory set --vram-reserve "$VRAM_RESERVE"; then
    log "VRAM ${VRAM_RESERVE} 를 Whisper / Wan 비디오 / Ollama 몫으로 남겨 둡니다."
  else
    warn "VRAM 예약 설정 실패. 'magnitude memory show' 로 확인하세요."
  fi
fi

# ── 6. 모델 ─────────────────────────────────────────────────────────────────

# 로컬(127.0.0.1) 호출은 키가 필요 없다.
# 카탈로그 ID(qwen4-35b-a3b)로 내려받아도 Magnitude 는 실제 파일 경로
# (hf:<repo>/<file>.gguf) 를 모델 ID 로 등록한다. 그래서 서빙 중인 ID 만 보지 않고
# `magnitude models list --json` 의 legacyAliases / explore.groupId 로도 맞춰 본다.
resolve_model() {
  local catalog
  catalog="$("$MAG_BIN" models list --json 2>/dev/null || true)"
  MAG_CATALOG="$catalog" python3 -I - "$LOCAL_URL" "$1" <<'PY'
import json, os, sys, urllib.request

base, wanted = sys.argv[1], sys.argv[2]
with urllib.request.urlopen(base + "/inference/v1/models", timeout=10) as resp:
    data = json.load(resp).get("data", [])
ids = [m.get("id") for m in data if isinstance(m, dict) and isinstance(m.get("id"), str)]

names = {model_id: [model_id] for model_id in ids}
try:
    catalog = json.loads(os.environ.get("MAG_CATALOG") or "{}")
except ValueError:
    catalog = {}
for entry in catalog.get("models", []) if isinstance(catalog, dict) else []:
    if not isinstance(entry, dict) or entry.get("modelId") not in names:
        continue
    aliases = entry.get("legacyAliases") or []
    names[entry["modelId"]] += [a for a in aliases if isinstance(a, str)]
    group = (entry.get("explore") or {}).get("groupId")
    if isinstance(group, str):
        names[entry["modelId"]].append(group)

for exact in (True, False):
    for model_id in ids:
        for name in names[model_id]:
            if name == wanted if exact else name.startswith(wanted + ":"):
                print(model_id)
                raise SystemExit(0)
raise SystemExit(1)
PY
}

MODEL_ID=""
if [ "$MODEL" != "none" ]; then
  if MODEL_ID="$(resolve_model "$MODEL" 2>/dev/null)"; then
    log "모델이 이미 있습니다: $MODEL_ID"
  else
    log "이 서버에 맞는 추천 모델 (참고):"
    "$MAG_BIN" models recommend --limit 5 || true
    log "모델을 내려받습니다: $MODEL (Magnitude 가 이 서버에 맞는 양자화를 고릅니다)"
    "$MAG_BIN" models pull "$MODEL" || die "모델 다운로드 요청 실패. 'magnitude models search $MODEL' 로 ID 를 확인하세요."
    waited=0
    until MODEL_ID="$(resolve_model "$MODEL" 2>/dev/null)"; do
      [ "$waited" -lt "$PULL_TIMEOUT" ] || die "$PULL_TIMEOUT 초 안에 다운로드가 끝나지 않았습니다. 'magnitude models list' 로 진행 상황을 보고 다시 실행하세요."
      if [ $((waited % 300)) -eq 0 ]; then "$MAG_BIN" models list || true; fi
      sleep 30
      waited=$((waited + 30))
    done
    log "다운로드 완료: $MODEL_ID"
  fi

  log "스모크 테스트 (첫 요청은 모델을 GPU 에 올리느라 오래 걸릴 수 있습니다)..."
  python3 -I - "$LOCAL_URL" "$MODEL_ID" <<'PY' || warn "스모크 테스트 실패. journalctl --user -u magnitude -n 100 을 확인하세요."
import json, sys, time, urllib.request

base, model_id = sys.argv[1], sys.argv[2]
with urllib.request.urlopen(base + "/inference/v1/models", timeout=10) as resp:
    meta = next(m for m in json.load(resp)["data"] if m["id"] == model_id)
body = {
    "model": model_id,
    "messages": [{"role": "user", "content": "한국어로 '준비 완료' 라고만 답하세요."}],
    "max_tokens": 64,
    "temperature": 0,
}
reasoning = meta.get("reasoning") or {}
if reasoning and "none" in (reasoning.get("supported_efforts") or []):
    body["reasoning_effort"] = "none"
req = urllib.request.Request(
    base + "/inference/v1/chat/completions",
    data=json.dumps(body).encode("utf-8"),
    headers={"Content-Type": "application/json"},
)
started = time.monotonic()
with urllib.request.urlopen(req, timeout=900) as resp:
    out = json.load(resp)
text = (out["choices"][0]["message"].get("content") or "").strip()
print(f"  context={meta.get('context_length')} vision={'image' in meta['architecture']['input_modalities']}")
print(f"  응답 ({time.monotonic() - started:.1f}s): {text[:200]}")
PY
fi

# ── 7. 방화벽 ───────────────────────────────────────────────────────────────

if [ "$SKIP_FIREWALL" -eq 0 ] && command -v ufw >/dev/null 2>&1; then
  if ! sudo_ok; then
    # 여기서 sudo 가 실패하면 "ufw 꺼짐" 으로 잘못 보이므로 따로 알린다.
    warn "sudo 비밀번호가 필요한데 터미널이 없어 방화벽 단계를 건너뜁니다. ufw 를 쓰고 있다면 직접 실행:"
    warn "  sudo ufw allow from $LAN_CIDR to any port $PORT proto tcp"
    warn "  sudo ufw allow from $DOCKER_CIDR to any port $PORT proto tcp"
  elif sudo ufw status 2>/dev/null | grep -q "Status: active"; then
    sudo ufw allow from "$LAN_CIDR" to any port "$PORT" proto tcp comment "Magnitude LAN" >/dev/null
    sudo ufw allow from "$DOCKER_CIDR" to any port "$PORT" proto tcp comment "Magnitude Docker (OpenClaw)" >/dev/null
    log "ufw: $LAN_CIDR, $DOCKER_CIDR 에서만 $PORT 포트를 허용했습니다."
  else
    log "ufw 가 꺼져 있어 방화벽 규칙은 건드리지 않았습니다. (API 키가 없으면 어떤 요청도 거부됩니다)"
  fi
fi

# ── 8. 결과 ─────────────────────────────────────────────────────────────────

API_KEY="$(python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1]))["network"]["apiKey"])' "$CONFIG")"

if curl -fsS --max-time 5 -H "Authorization: Bearer $API_KEY" \
    "http://$SERVER_IP:$PORT/inference/v1/models" >/dev/null 2>&1; then
  log "LAN 주소 http://$SERVER_IP:$PORT 에서 키 인증 확인 완료."
else
  warn "http://$SERVER_IP:$PORT 로 키 인증 요청이 실패했습니다. --bind 설정과 방화벽을 확인하세요."
fi

umask 077
cat > "$ENV_OUT" <<EOF
MAGNITUDE_URL=http://$SERVER_IP:$PORT
MAGNITUDE_API_KEY=$API_KEY
MAGNITUDE_MODEL=${MODEL_ID:-$MODEL}
EOF
chmod 600 "$ENV_OUT"

cat <<EOF

=====================================================================
 Magnitude 설치/구성 완료 (twinverse-ai)
=====================================================================
 OpenAI 호환 API : http://$SERVER_IP:$PORT/inference/v1
 Anthropic 호환  : http://$SERVER_IP:$PORT/inference/anthropic
 이 서버 안에서는 http://127.0.0.1:$PORT 로 키 없이 호출할 수 있습니다.
 모델            : ${MODEL_ID:-"(내려받지 않음)"}

 TwinverseAI 백엔드(Orbitron 시크릿 / GPU PC .env)에 넣을 값은
 $ENV_OUT 에 저장했습니다 (권한 600). 보기:
   cat $ENV_OUT

 다음 단계:
   1) 위 세 값을 Orbitron 대시보드 시크릿과 GPU PC backend/.env 에 넣고 재배포
   2) 실시간 통역 서비스가 Magnitude 를 쓰도록 재시작
        sudo systemctl restart live-interpretation
   3) 어드민 > OpenClaw > 에이전트 탭에서 "Magnitude 모델 동기화"
   4) C:\\WORK\\infra-docs\\ai-shared-registry.md 에 10100 포트와 변수 기록
 상태 보기: magnitude status   /   journalctl --user -u magnitude -f
=====================================================================
EOF
