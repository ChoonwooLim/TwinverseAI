# 로컬 LLM: Magnitude + Unsloth (twinverse-ai)

> 대상 서버: **twinverse-ai (192.168.219.117)** — Threadripper 3970X + RTX 3090 24GB.
> 설치 스크립트는 이 서버에서만 돈다(다른 호스트에서는 IP 검사로 바로 중단).

## 1. 무엇이 바뀌었나

| 구분 | 이전 | 이후 |
|------|------|------|
| 로컬 추론 엔진 | Ollama 하나 (11434) | **Magnitude (10100) 1순위** → Ollama 폴백 |
| 기본 로컬 모델 | qwen2.5:7b / gemma3:12b | **qwen4-35b-a3b** (MoE 35B, 활성 3B, 비전, Apache-2.0) |
| NPC 말풍선 | Ollama gemma3:12b → Anthropic | Ollama gemma3:12b → Anthropic (Magnitude 끔, `NPC_LLM_BACKENDS`) |
| 뉴스 크롤러 1차 분석 | Ollama qwen2.5:7b → OpenClaw | Magnitude → Ollama qwen3.5:9b → OpenClaw |
| 실시간 통역 번역 | Ollama qwen2.5:7b | Magnitude(루프백) → Ollama qwen3.5:9b, 요청 단위 자동 전환 |
| Lucifer 영상 프레임 설명 | Ollama qwen2.5vl:7b | Magnitude 비전 모델 → Ollama qwen2.5vl:7b |
| OpenClaw 에이전트 모델 | Ollama + 클라우드 | + `magnitude/<모델>` (어드민에서 한 번에 등록) |
| 파인튜닝 | 없음 | **Unsloth** (`~/unsloth/.venv`) |

모든 호출처는 `backend/services/local_llm.py` 하나를 거친다. Magnitude가 아직 설치되지
않았거나 꺼져 있어도 연결 실패는 3초 안에 다음 엔진으로 넘어가므로 기존 기능은 그대로 동작한다.

## 2. 설치 (twinverse-ai 에서 직접 실행)

저장소가 있는 PC(예: Windows `C:\WORK\TwinverseAI`)에서 스크립트를 보내고, 서버에서 평소 계정(root 아님)으로 실행한다.

```bash
scp -r scripts/ai-server twinverse-ai:~/ai-server
ssh twinverse-ai
bash ~/ai-server/install_magnitude.sh
```

스크립트가 하는 일:

1. 사전 점검 — x86_64, glibc ≥ 2.34, `nvidia-smi`, RAM, 디스크(60GB 미만이면 경고), 10100 포트.
2. Magnitude CLI 설치(`~/.magnitude`, sudo 불필요). 이미 있으면 지정 버전으로 업데이트.
3. `~/.magnitude/config.json` 병합 — 네트워크 공개, **API 키 필수**, 원격 앱 끔, 유휴 60분 후 모델 내림.
   기존 키는 유지(`--rotate-key` 로만 교체). 파일 권한 600.
4. systemd **사용자** 유닛 `magnitude.service` + `loginctl enable-linger` → 재부팅 후 자동 기동.
5. `magnitude memory set --vram-reserve 6G` — Whisper·Wan·Ollama 몫으로 VRAM 6GB를 남긴다.
6. 기본 모델 `qwen4-35b-a3b` 받기(최대 2시간 대기, 30초마다 확인) → 스모크 호출.
7. ufw 가 켜져 있으면 LAN(192.168.219.0/24)과 Docker(172.16.0.0/12)에서 10100 허용.
8. `~/.magnitude/twinverse.env`(600)에 `MAGNITUDE_URL` / `MAGNITUDE_API_KEY` / `MAGNITUDE_MODEL` 기록.

주요 옵션: `--model none|<id>`, `--vram-reserve auto|<n>G`, `--idle-minutes never|<n>`,
`--version <ver>`, `--rotate-key`, `--skip-firewall`.

### Unsloth (선택, 학습용)

```bash
bash ~/ai-server/install_unsloth.sh            # 코어만 (Apache-2.0)
bash ~/ai-server/install_unsloth.sh --studio   # + Studio UI (AGPL, 127.0.0.1:8888)
```

학습 전에는 `magnitude models stop` 으로 VRAM을 비운다. 결과 GGUF는
`magnitude models folders add <폴더>` 로 Magnitude 에 바로 올린다. Studio 는 서버측 도구가
기본으로 켜져 있으므로 외부에 열지 말고 SSH 터널(`ssh -L 8888:127.0.0.1:8888 twinverse-ai`)로만 쓴다.

## 3. 설치 후 연결

1. **Orbitron 시크릿**: `~/.magnitude/twinverse.env` 의 `MAGNITUDE_API_KEY` 값을 Orbitron 대시보드
   `MAGNITUDE_API_KEY` 에 넣는다(값을 문서·채팅·레지스트리에 적지 말 것).
   Orbitron 컨테이너는 LAN 직접 접근이 안 되므로 거기서도 로컬 LLM 을 쓰려면 `MAGNITUDE_URL` 을
   Cloudflare 터널 공개 주소로 바꾼다. 키가 없으면 그 주소로는 아무것도 호출되지 않는다.
2. **GPU PC (= twinverse-ai)**: 이 서버의 PS2 서버(`twinverse-ps2` 컨테이너, :9000)는 LLM 을 쓰지 않으므로
   `MAGNITUDE_*` 를 넣을 필요가 없다. LLM 을 쓰는 백엔드는 Orbitron 컨테이너 하나뿐이다.
3. **실시간 통역**: `sudo systemctl restart live-interpretation` — 기본값(`auto`)이 루프백
   `127.0.0.1:10100` 을 키 없이 쓴다. Magnitude 가 늦게 떠도 1분 안에 자동으로 넘어간다.
4. **OpenClaw**: 어드민 → OpenClaw 콘솔 → 에이전트 탭 → **"Magnitude 모델 동기화"**.
   `models.providers.magnitude` 가 등록되고, 이후 에이전트 모델에서 `magnitude/<id>` 를 고를 수 있다.
   모델을 새로 받거나 지운 뒤에도 한 번 더 누른다. 동기화 전 모델은 목록에 "(동기화 필요)"로 보인다.
5. **Lucifer**: 별도 설정 없음. 서버 위에서 돌므로 루프백 Magnitude 를 먼저 쓴다.

상태 확인: `GET /api/admin/openclaw/console/local-llm` (admin) — `direct` 는 백엔드가 HTTP 로
보는 상태, `viaSsh` 는 서버 자신이 루프백으로 보는 상태. 서버는 살아 있는데 `direct` 만 실패하면
네트워크 경로(LAN·방화벽·`MAGNITUDE_URL`) 문제다.

## 4. 환경 변수

| 변수 | 기본값 | 쓰는 곳 |
|------|--------|---------|
| `LOCAL_LLM_BACKENDS` | `magnitude,ollama` | 백엔드 공통 (시도 순서) |
| `MAGNITUDE_URL` | `http://192.168.219.117:10100` | 백엔드 (경로 없이; `/inference/v1` 를 붙여도 자동 제거) |
| `MAGNITUDE_API_KEY` | (없음) | 백엔드·OpenClaw 동기화. 루프백 호출은 불필요 |
| `MAGNITUDE_MODEL` | `qwen4-35b-a3b` | 카탈로그 ID 또는 전체 변형 ID |
| `MAGNITUDE_TIMEOUT` | `60` | 초 |
| `MAGNITUDE_OPENCLAW_BASE_URL` | `http://192.168.219.117:10100/inference/v1` | OpenClaw 컨테이너가 보는 주소 |
| `NPC_MAGNITUDE_MODEL` / `NEWS_MAGNITUDE_MODEL` | `MAGNITUDE_MODEL` | 기능별 덮어쓰기 |
| `NPC_LLM_TIMEOUT` / `NEWS_LLM_TIMEOUT` | 30 / 60 | 예전 `*_OLLAMA_TIMEOUT` 도 그대로 읽음 |
| `NPC_LLM_BACKENDS` | `ollama` | NPC 전용 엔진 순서. IQ2 모델이 긴 한국어 대사에 다른 언어를 섞어 기본은 Ollama 만 |
| `INTERPRETATION_TRANSLATION_BACKEND` | `auto` | 통역 서비스: `auto` / `magnitude` / `ollama` |
| `LUCIFER_VISION_BACKENDS` / `LUCIFER_MAGNITUDE_MODEL` | `magnitude,ollama` / `qwen4-35b-a3b` | Lucifer |

## 5. 되돌리기 / 제거

- **즉시 Ollama 로만**: 백엔드 `LOCAL_LLM_BACKENDS=ollama`, 통역 `INTERPRETATION_TRANSLATION_BACKEND=ollama`,
  Lucifer `LUCIFER_VISION_BACKENDS=ollama`. 코드 되돌림 없이 재기동만 하면 된다.
- **서비스 중지**: `systemctl --user disable --now magnitude`
- **완전 제거**:
  ```bash
  systemctl --user disable --now magnitude
  rm -f ~/.config/systemd/user/magnitude.service && systemctl --user daemon-reload
  rm -rf ~/.magnitude          # 받은 모델 포함 전부 삭제
  ```
  OpenClaw 쪽은 콘솔 → 전역 config 에서 `models.providers.magnitude` 를 지우고, `magnitude/` 모델을
  쓰는 에이전트를 다른 모델로 바꾼다.
- **Unsloth 제거**: `rm -rf ~/unsloth`

## 6. 공유 레지스트리 반영 (코드보다 먼저)

`C:\WORK\infra-docs\ai-shared-registry.md` 에 다음을 반영하고 SodamFN 쪽도 같은 변수명으로 맞춘다.
키 값은 절대 적지 않는다.

- 섹션 2 포트 예약표: `10100 — Magnitude (OpenAI/Anthropic 호환 추론, 키 필수) — twinverse-ai`
- 섹션 5 네이밍: `MAGNITUDE_URL`, `MAGNITUDE_API_KEY`(Orbitron secrets 전용), `MAGNITUDE_MODEL`, `LOCAL_LLM_BACKENDS`
- 모델 목록: `qwen4-35b-a3b` (Magnitude 기본), Ollama 모델은 폴백으로 유지
- 학습: Unsloth `~/unsloth/.venv` (Studio 는 127.0.0.1:8888, 외부 비공개)

## 7. 보안 메모

- Magnitude 는 LAN 에 열리지만 `requireApiKey=true`. 루프백(서버 자신)만 키 없이 호출된다.
- 키는 `~/.magnitude/config.json`·`twinverse.env`(둘 다 600), Orbitron 시크릿, OpenClaw config 에만 있다.
- OpenClaw config 배치 파일은 `umask 077` 로 만들고 적용 후 호스트·컨테이너 양쪽에서 지운다.
- 백엔드 오류 메시지·로그에는 프롬프트·응답 본문·키가 들어가지 않는다. 통역 서비스는 기존과 같이
  응답 형식 분류 코드만 남긴다.
