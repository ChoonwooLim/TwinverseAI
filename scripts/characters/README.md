# 안내원 GLB 웹 최적화 스크립트 (`scripts/characters`)

Blender 로 조립한 안내원 캐릭터 GLB(`guide_<id>.glb`, 각 38~40MB)를 브라우저 뷰어(`frontend/src/spaces/engine/loaders.js`, WebGPU/WebGL2 + `GLTFLoader` + `MeshoptDecoder` + `KTX2Loader`)용 단일 GLB(`guide.glb`, 목표 8MB 이하)로 압축·검증한다.

## 실행 전제
- `scripts/spaces/node_modules` 가 설치돼 있어야 한다(`@gltf-transform/*` 4.5.1, `ktx2-encoder`, `meshoptimizer` 1.3.0, `sharp`). 새 npm 의존성은 필요 없다.
- 캐시는 `scripts/spaces/.cache` (`textures/`, `characters/`)를 재사용한다.

## 사용법

전체 안내원 일괄 실행:
```bash
node scripts/characters/optimize-characters.mjs \
  --source C:/WORK/CrypWorld/design/guides/web \
  --out <출력폴더>
```

일부 캐릭터만 실행:
```bash
node scripts/characters/optimize-characters.mjs \
  --source C:/WORK/CrypWorld/design/guides/web \
  --out <출력폴더> \
  --only jia,luna
```

옵션:
- `--source <dir>`: `<source>/<id>/guide_<id>.glb` 가 들어 있는 폴더 (필수)
- `--out <dir>`: `<out>/crypworld-guide-<id>/guide.glb` 를 저장할 폴더 (필수)
- `--only <id1,id2>`: 지정한 안내원 ID 만 처리 (선택)
- `--workers <N>`: `TexturePool` 병렬 워커 수 (선택, 기본 `defaultWorkers()`)
- `--max-mb <N>`: 파일 크기 경고 기준 MB (선택, 기본 `8`, 초과 시 경고만 출력하고 실패하지 않음)
- `--dry-run`: 압축·검증·리포트 저장만 수행하고 `--out` 에 파일을 쓰지 않음

## 파이프라인 요약
1. **지오메트리·애니메이션 정리**: `weld` → `resample`(키프레임 중복 제거) → 애니메이션 회전 쿼터니언 `Int16` 정규화 양자화(반구 정렬) → 스킨 `JOINTS` `Uint8` 축소 및 `WEIGHTS` `Uint16` 최대 나머지 반올림 정규화(합=65535) → `dedup({ keepUniqueNames: true })` → `prune`(노드·본·메쉬·재질·스킨·애니메이션 이름 보존) → `reorder`(meshopt 압축 최적화).
2. **텍스처 KTX2 변환 (내장)**:
   - 해상도 상한: 얼굴(`M_Web_FaceSkin`) 2048, 몸(`M_Web_BodySkin`) 2048, 나머지(눈·치아·머리카드·눈썹·속눈썹·엠블럼 등) 1024.
   - 얼굴 BaseColor·Normal: 약한 RDO UASTC (`uastc-rdo2` → `uastc-rdo1` → `uastc`, BaseColor PSNR ≥ 42 / p99 ≤ 10, Normal 평균 각도 오차 ≤ 1.2°).
   - 그 외 텍스처: `TexturePool` 로 ETC1S 우선 인코딩(노멀맵은 `etc1s-normal`, 머리카드·속눈썹 등 알파 맵은 `mask`/`blend` 로 알파 보존). 품질 기준 미달 시 UASTC(`hero` 계열)로 자동 승격.
3. **메쉬옵트 압축**: `scripts/spaces/lib/meshopt-glb.mjs` 의 `compressGlb` 사용(`externalImage` 없이 GLB 내장). 위치 0.1 mm, UV 1/32768(~16비트), 노멀·탄젠트 12비트 옥타헤드럴 정밀도로 압축 후 모든 뷰를 디코드·오차 검증한다.
4. **재독입 검증 & 리포트**: 출력 GLB 를 `gltf-transform` 으로 다시 읽어 메쉬·스킨·본 수·노드·재질·애니메이션 4종(`idle`, `greet`, `listen`, `walk`)·KTX2 트랜스코드를 검증하고, 콘솔 표 출력 및 `scripts/characters/reports/<YYYY-MM-DD>.json` 저장.
