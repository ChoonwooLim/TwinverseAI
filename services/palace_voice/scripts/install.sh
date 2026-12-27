#!/usr/bin/env bash
# Installs or updates the service. Run it on twinverse-ai, from a checkout, as a user with sudo:  scripts/install.sh [folder with models]
# Taking it away again: sudo systemctl disable --now palace-voice && sudo ufw delete allow from $SITE to any port 8101 proto tcp
set -Eeuo pipefail
cd "$(dirname "$(dirname "$(readlink -f "$0")")")"
TO=/srv/palace-voice SITE=192.168.219.101 MODELS="${1:-}"
UV="$(command -v uv || echo "$HOME/.local/bin/uv")"

if ! systemctl is-active -q palace-voice && ss -ltnH 'sport = :8101' | grep -q .; then echo "port 8101 is taken" >&2; exit 1; fi

sudo install -d -m 0755 "$TO" "$TO/models"
sudo rsync -rlt --chmod=D755,F644 --delete --exclude=/venv --exclude=/models --exclude=/try --exclude=__pycache__ --exclude=.pytest_cache ./ "$TO/"
sudo chmod 0755 "$TO"/scripts/*.sh
# The service cannot see /home, so its Python must be the system's own.
[[ -x "$TO/venv/bin/python" ]] || sudo "$UV" venv -q --python /usr/bin/python3.12 "$TO/venv"
sudo "$UV" pip install -q --python "$TO/venv/bin/python" --link-mode=copy -r requirements.txt
if [[ -n "$MODELS" ]]; then
  for m in models--Qwen--Qwen3-TTS-12Hz-1.7B-Base models--mobiuslabsgmbh--faster-whisper-large-v3-turbo; do
    # Newer Hugging Face tools keep big files outside the model's folder and link to them; those are copied as real files.
    sudo install -d -m 0755 "$TO/models/hub/$m"
    sudo rsync -rlt --copy-unsafe-links --chmod=D755,F644 "$MODELS/hub/$m/" "$TO/models/hub/$m/"
  done
fi
sudo install -m 0644 systemd/palace-voice.service /etc/systemd/system/palace-voice.service
sudo systemctl daemon-reload
sudo systemctl enable -q palace-voice
sudo systemctl restart palace-voice
sudo ufw allow from "$SITE" to any port 8101 proto tcp comment 'palace voice, only for the site' >/dev/null

curl -s --retry 20 --retry-delay 1 --retry-connrefused 'http://127.0.0.1:8101/ready?wake=1' >/dev/null
for _ in $(seq 90); do
  if curl -s http://127.0.0.1:8101/ready | grep -q '"awake":true'; then curl -s http://127.0.0.1:8101/ready; echo; exit 0; fi
  sleep 1
done
echo "it runs, but the models did not load:" >&2; sudo journalctl -u palace-voice -n 30 --no-pager >&2; exit 1
