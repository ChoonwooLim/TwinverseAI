#!/usr/bin/env bash
# Finds the CUDA wheels inside the private venv before CTranslate2 starts, then runs what it is given (default: the service).
set -Eeuo pipefail
cd "$(dirname "$(dirname "$(readlink -f "$0")")")"
PYTHON="${VOICE_PYTHON:-$PWD/venv/bin/python}"
NVIDIA_LIBRARY_PATH="$("$PYTHON" -m app.cuda_paths)"
export LD_LIBRARY_PATH="$NVIDIA_LIBRARY_PATH${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
if (($#)); then exec "$PYTHON" "$@"; fi
exec "$PYTHON" -m uvicorn app.main:create_app --factory --host 0.0.0.0 --port 8101 --workers 1 --no-access-log --log-level info
