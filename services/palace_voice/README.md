# palace_voice

경복궁 사람들과 음성으로 대화하기 위한 서비스. `twinverse-ai`(192.168.219.117)에서 포트 **8101**로 돈다.
듣기(faster-whisper large-v3-turbo), 대답(Ollama gemma3:12b), 말하기(Qwen3-TTS 1.7B, Apache-2.0)를 한곳에서 이어 준다.

- 부르는 쪽: korea.twinverse.org 서버만. 요청마다 Ed25519 서명을 확인한다. 비밀값은 없다.
- 말소리와 글은 디스크에도 로그에도 남기지 않는다.
- 목소리: `voices/<목소리>.wav` 와 그 말을 적은 `.txt`. 누가 어느 목소리인지는 `voices/cast.json` 한 줄이다. 글로 쓴 묘사로 만들었고(`scripts/design.py`) 실제 사람의 목소리를 본뜨지 않는다.
- 한 사람으로 들리게: 문장마다 따로 만들기 때문에 자유도(`VOICE_FREEDOM`, `VOICE_FINE_FREEDOM`)를 0.3으로 낮추고 씨앗(`VOICE_SEED`)을 고정했다. 같은 문장은 늘 같은 소리다.
- 그래픽카드: 말하기 모델은 `VOICE_VRAM_LIMIT_GB`(6) 안에서만 쓴다. 남은 메모리가 모자라면 모델을 올리지 않고 1분 뒤 다시 본다. 다른 서비스가 먼저다.
- 아무도 이야기하지 않은 채 10분(`VOICE_IDLE_MINUTES`)이 지나면 모델을 카드에서 내리고, 손님이 궁궐에 들어오면 다시 올린다.

```
scripts/install.sh [모델 폴더]                  # AI 서버에 올리기, 고친 뒤 다시 올리기
scripts/launch.sh -m scripts.design out/        # 목소리 후보
scripts/launch.sh -m scripts.compare in/ out/   # 같은 문장으로 비교, 기다리는 시간 재기
python -m pytest                                # 모델 없이 하는 시험
```
