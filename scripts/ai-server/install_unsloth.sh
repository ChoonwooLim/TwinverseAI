#!/usr/bin/env bash
# =============================================================================
# twinverse-ai (192.168.219.117) 전용 — Unsloth 파인튜닝 환경 설치
# =============================================================================
#
# 사용법: twinverse-ai 에 SSH 로 접속한 뒤, root 가 아닌 평소 계정으로 실행한다.
#
#   bash scripts/ai-server/install_unsloth.sh            # Unsloth Core (학습 라이브러리)
#   bash scripts/ai-server/install_unsloth.sh --studio   # + Unsloth Studio 웹 UI
#
# 하는 일 (여러 번 실행해도 안전하다):
#   1. 서버 확인: twinverse-ai 인지, NVIDIA GPU, 디스크
#   2. uv 설치 (없을 때만, ~/.local/bin)
#   3. ~/unsloth/.venv 에 독립 가상환경을 만들고 "unsloth[base]" 설치
#      (PyTorch 는 uv --torch-backend=auto 가 드라이버에 맞는 CUDA 빌드를 고른다)
#   4. GPU 인식 + import 스모크 테스트
#   5. (--studio) Unsloth Studio 를 ~/unsloth/studio 에 설치. 서버 밖에서는 SSH 터널로만 연다.
#
# 시스템 Python, Ollama, Magnitude, 실시간 통역 서비스의 환경은 건드리지 않는다.
# 학습은 RTX 3090 24GB 를 통째로 쓰므로, 학습 전 Magnitude 모델을 내려 두는 것을 권장한다:
#   magnitude models stop
# 자세한 설명: docs/local-llm-magnitude.md
# =============================================================================
set -euo pipefail

SERVER_IP="192.168.219.117"
UNSLOTH_DIR="$HOME/unsloth"
PYTHON_VERSION="3.12"
WITH_STUDIO=0
FORCE_HOST=0

log()  { printf '\033[1;35m[unsloth]\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m[unsloth] 경고:\033[0m %s\n' "$*" >&2; }
die()  { printf '\033[1;31m[unsloth] 중단:\033[0m %s\n' "$*" >&2; exit 1; }

usage() {
  cat <<EOF
사용법: $0 [옵션]

  --studio           Unsloth Studio 웹 UI 도 설치 (127.0.0.1 전용으로 띄운다)
  --dir PATH         설치 위치 (기본 $UNSLOTH_DIR)
  --python VER       가상환경 Python 버전 (기본 $PYTHON_VERSION)
  --force-host       twinverse-ai 가 아닌 서버에서도 실행 (권장하지 않음)
  -h, --help         이 도움말
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --studio) WITH_STUDIO=1; shift ;;
    --dir) UNSLOTH_DIR="${2:?}"; shift 2 ;;
    --python) PYTHON_VERSION="${2:?}"; shift 2 ;;
    --force-host) FORCE_HOST=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) usage >&2; die "알 수 없는 옵션: $1" ;;
  esac
done

VENV="$UNSLOTH_DIR/.venv"
STUDIO_HOME="$UNSLOTH_DIR/studio"

# ── 1. 서버 확인 ──────────────────────────────────────────────────────────────

[ "$(id -u)" -ne 0 ] || die "root 로 실행하지 마세요."

if ! ip -4 -o addr show 2>/dev/null | grep -q " ${SERVER_IP}/"; then
  if [ "$FORCE_HOST" -eq 1 ]; then
    warn "이 서버에는 $SERVER_IP 가 없습니다 (--force-host 로 계속)."
  else
    die "이 스크립트는 twinverse-ai ($SERVER_IP) 전용입니다. 이 서버에는 그 주소가 없습니다."
  fi
fi

command -v curl >/dev/null 2>&1 || die "'curl' 명령이 필요합니다."
if ! { command -v nvidia-smi >/dev/null 2>&1 && nvidia-smi >/dev/null 2>&1; }; then
  die "nvidia-smi 가 GPU 를 보지 못합니다. 드라이버부터 복구하세요 (docs/bugfix-log.md 2026-11-12)."
fi
log "GPU: $(nvidia-smi --query-gpu=name,memory.used,memory.total,driver_version --format=csv,noheader | head -n1)"

mkdir -p "$UNSLOTH_DIR"
free_gb="$(df -BG --output=avail "$UNSLOTH_DIR" | tail -n1 | tr -dc '0-9')"
if [ "${free_gb:-0}" -lt 40 ]; then
  warn "디스크 여유가 ${free_gb}GB 입니다. PyTorch + CUDA 휠과 체크포인트에 40GB 이상을 권장합니다."
fi

# ── 2. uv ───────────────────────────────────────────────────────────────────

export PATH="$HOME/.local/bin:$PATH"
if ! command -v uv >/dev/null 2>&1; then
  tmpdir="$(mktemp -d)"
  trap 'rm -rf "$tmpdir"' EXIT
  log "uv 를 설치합니다 (https://astral.sh/uv/install.sh)."
  curl -LsSf --proto '=https' --tlsv1.2 https://astral.sh/uv/install.sh -o "$tmpdir/uv-install.sh"
  sh "$tmpdir/uv-install.sh"
  command -v uv >/dev/null 2>&1 || die "uv 설치 후에도 명령을 찾지 못했습니다."
fi
log "uv: $(uv --version)"

# ── 3. Unsloth Core ─────────────────────────────────────────────────────────

if [ ! -x "$VENV/bin/python" ]; then
  log "가상환경을 만듭니다: $VENV (Python $PYTHON_VERSION)"
  uv venv "$VENV" --python "$PYTHON_VERSION"
fi

log "unsloth[base] 를 설치/업데이트합니다 (몇 GB 를 내려받습니다)."
uv pip install --python "$VENV/bin/python" --upgrade "unsloth[base]" --torch-backend=auto

# ── 4. 스모크 테스트 ────────────────────────────────────────────────────────

log "GPU 와 import 를 확인합니다."
"$VENV/bin/python" - <<'PY'
import torch

assert torch.cuda.is_available(), "PyTorch 가 CUDA GPU 를 보지 못합니다"
name = torch.cuda.get_device_name(0)
free, total = torch.cuda.mem_get_info(0)
print(f"  torch {torch.__version__} / CUDA {torch.version.cuda} / {name}")
print(f"  VRAM 여유 {free / 2**30:.1f}GB / 전체 {total / 2**30:.1f}GB")

import unsloth  # noqa: E402  (torch 확인 뒤에 불러야 오류 원인이 분명하다)

print(f"  unsloth {getattr(unsloth, '__version__', '?')}")
PY

# ── 5. Unsloth Studio (선택) ────────────────────────────────────────────────

if [ "$WITH_STUDIO" -eq 1 ]; then
  tmpdir="${tmpdir:-$(mktemp -d)}"
  trap 'rm -rf "$tmpdir"' EXIT
  log "Unsloth Studio 를 $STUDIO_HOME 에 설치합니다 (https://unsloth.ai/install.sh)."
  curl -fsSL --proto '=https' --tlsv1.2 https://unsloth.ai/install.sh -o "$tmpdir/unsloth-install.sh"
  UNSLOTH_STUDIO_HOME="$STUDIO_HOME" UNSLOTH_SKIP_AUTOSTART=1 sh "$tmpdir/unsloth-install.sh"
  studio_bin="$(command -v unsloth || true)"
  log "Studio 실행 파일: ${studio_bin:-'(PATH 에 없음, 새 셸에서 다시 확인)'}"
fi

cat <<EOF

=====================================================================
 Unsloth 설치 완료 (twinverse-ai)
=====================================================================
 가상환경 : $VENV
 사용     : source $VENV/bin/activate && python your_finetune.py

 학습 전 권장:
   magnitude models stop           # Magnitude 가 잡은 VRAM 을 비운다
   nvidia-smi                      # Whisper / Wan / Ollama 사용량 확인

 학습 결과(LoRA)를 GGUF 로 내보낸 뒤 Magnitude 에 올리기:
   magnitude models folders add <GGUF 폴더>
   magnitude models list
EOF
if [ "$WITH_STUDIO" -eq 1 ]; then
  cat <<EOF

 Unsloth Studio (웹 UI) 는 서버 안에서만 띄운다:
   UNSLOTH_STUDIO_HOME=$STUDIO_HOME unsloth studio -H 127.0.0.1 -p 8888
 내 PC 에서 열기 (SSH 터널):
   ssh -N -L 8888:127.0.0.1:8888 <계정>@$SERVER_IP   →  http://127.0.0.1:8888
EOF
fi
echo "====================================================================="
