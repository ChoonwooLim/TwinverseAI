# 목소리

`cast.json` 이 어느 인물이 어느 목소리로 말하는지 정한다. 한 줄을 바꾸고 `scripts/install.sh` 를 다시 돌리면 바뀐다.

| 이름 | 느낌 | 쓰는 인물 |
|---|---|---|
| gungwan | 젊고 힘찬 군관 | 수문장의 첫 목소리 (2026-12-27 오전 감독님이 고르심, 지금은 쓰지 않음) |
| dabujin1 | 젊고 다부진 군관, 가장 낮음 (가운데 117Hz) | 후보 |
| dabujin2 | 젊고 다부진 군관, 조금 덜 낮고 가장 고름 (134Hz) | 수문장 (2026-12-27 오후 감독님이 새 모습을 보고 고르심) |
| dajeong | 부드럽고 따뜻한 목소리 | 다른 인물의 후보 |
| mugwan | 굵고 당당한 사극 무관 | 후보 |
| nojang | 묵직하고 넉넉한 노장 | 후보 |

`gungwan` 은 파일이 둘이다. `gungwan.whole.wav` 는 감독님이 고르신 원래 녹음(9.8초, "멈추시오! 허허, 겁먹지 마시오."로 시작)이고 음색을 여기서 얻는다.
`gungwan.wav` 는 그 녹음에서 외침과 웃음을 뺀 뒷부분(3.2초부터)이고 말투를 여기서 얻는다. 외침이 섞인 녹음을 그대로 쓰면 문장마다 높이가 크게 달라졌다.

`dabujin1` 과 `dabujin2` 는 같은 묘사로 뽑은 한 녹음(`.whole.wav`, 14.5초, 씨앗 3)에서 나왔다. `dabujin1.wav` 는 그 앞부분이고, `dabujin2.wav` 는 그 목소리로 다시 말한 차분한 문장이다. 묘사:
"A Korean man in his early thirties. Deep, calm, velvety low voice from the chest, relaxed but upright like a trained soldier, gentle and reassuring to guests. Young and clear, never breathy or raspy. Standard Seoul pronunciation, level intonation, moderate pace."

모두 `scripts/design.py` 의 글 묘사로 Qwen3-TTS VoiceDesign 이 만들었다. 실제 사람의 녹음은 쓰지 않았다.
