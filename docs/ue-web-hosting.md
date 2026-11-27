# UE 5.9 웹(Wasm/WebGPU) 빌드 호스팅

백엔드가 `GET|HEAD /ue-web/{build}/{path}` 로 UE 웹 빌드를 정적 서빙한다 (`backend/ue_web.py`).

- 루트: 환경변수 `UE_WEB_DIR` (기본 `/app/data/ue-web`, `/app/data` 는 영속 볼륨). 빌드는 `<UE_WEB_DIR>/<build>/`.
- `build` 이름: `^[a-z0-9][a-z0-9-]{0,40}$`. `/ue-web/<build>` 는 `/ue-web/<build>/` 로 308 리다이렉트, 슬래시 경로는 `index.html`.
- 모든 응답: `Cross-Origin-Resource-Policy: cross-origin`, `Cache-Control: no-cache`, `nosniff`.
  `.html` / `sw.js` 에는 추가로 COOP `same-origin` + COEP `require-corp` (교차 출처 격리).
- Range 요청은 압축 없는 원본 바이트로 206 응답. Range 없이 `Accept-Encoding: br` 이고 `<file>.br` 이 있으면 `.br` 을 `Content-Encoding: br` 로 전달.
- 디버그 심볼(`*-Debug*`, `.pdb`, `.sym`), 숨김 파일, `..`/심볼릭 링크 탈출은 404. 대용량 파일은 1 MiB 청크로 스트리밍.

## 빌드 업로드 절차

1. 스테이징된 `Wasm` 폴더의 **내용물**을 복사한다. `Wasm-Debug` 는 절대 올리지 않는다.
2. 데이터 볼륨의 **새 폴더**에 올린다: `<데이터 볼륨>/ue-web/<build>/` (예: `/app/data/ue-web/shipyard-20261128/`).
   기존 서빙 중인 폴더에 덮어쓰지 말 것 (업로드 중 파일 불일치 방지).
3. 업로드가 끝나면 페이지/링크가 가리키는 build 이름을 한 번에 새 폴더로 전환한다. 이전 build 폴더는 확인 후 삭제.
4. 확인: `curl -I https://<host>/ue-web/<build>/` 에서 COOP/COEP 헤더, `curl -I -H "Range: bytes=0-9" .../<file>.wasm` 가 206 인지 본다.

`.br` 사전 압축 파일은 원본과 같은 폴더에 그대로 둔다 (`Game.wasm` + `Game.wasm.br`).
