import { cineRecastDragon } from "./presets/cineRecastDragon";

/**
 * Product preset library: single source of truth for the /product pages,
 * the Product sidebar and the page metadata.
 *
 * To add a preset, add an object to the category's `items` array and it appears as a card.
 * A preset with `detail` also gets a page at /product/{slug}/{id}; one with `scene` opens a 3D space there;
 * one with `showroom` opens the Unreal Engine MetaHuman pixel-streaming viewer at /product/character/{id}.
 * This module is part of the main bundle: it may import image URLs, never three.js or a scene.
 *
 * @typedef {Object} PresetShowroom
 * @property {string} app       Pixel-streaming app identifier on /api/stream/{app} (e.g. "mhshowroom").
 * @property {string} id        Character identifier inside the UE showroom app (e.g. "jia", "luna").
 * @property {string} accent    CSS color used for card/panel point accents.
 *
 * @typedef {Object} PresetSourceArchive
 * @property {string} file        Archive file name matching MEDIA_FILE_PATTERN (e.g. "source.zip").
 * @property {"admin"} access     Source downloads are administrator-only.
 * @property {string} label       Korean button/title label shown in the admin download section.
 * @property {string} [sizeLabel] Optional static size label shown before live size metadata loads.
 * @property {string} [contents]  One-line description of what is inside the archive.
 *
 * @typedef {Object} PresetCharacterProfile
 * @property {string} shortId         Short identifier matching `src/characters/<shortId>/thumbnail.jpg`.
 * @property {string} region          Continent / region represented by the guide.
 * @property {string} gate            Plaza gate role title.
 * @property {string} gateColorName   Gate gemstone color name (e.g. "Ruby").
 * @property {string} personality     One-line personality note.
 * @property {string} uniform         Uniform description.
 * @property {number} [heightCm]      Reference height in centimetres.
 *
 * @typedef {Object} PresetItem
 * @property {string} id        Unique within its category, lowercase-hyphen (e.g. "night-city-dolly-in").
 * @property {string} name      Display name.
 * @property {string} summary   One or two sentences on what the preset is for.
 * @property {string} [tool]    Tool or model the preset is made for.
 * @property {string[]} [tags]  Short keywords.
 * @property {string} [thumbnail] Image URL: an imported asset (content-hashed by Vite) or a path under /public.
 * @property {string | PresetSourceArchive} [source]
 *   Either a plain path/URL string (shown as text only) or an admin-only downloadable archive descriptor.
 * @property {string} [updatedAt] Last update date, YYYY-MM-DD.
 * @property {string} [externalUrl] Published website to open in a new tab, when applicable.
 * @property {string} [launchPath] Internal viewer route for an interactive preset.
 * @property {boolean} [memberOnly] Only include this card in the signed-in experience.
 * @property {string} [scene]   Key in src/spaces/registry.js when the preset has an openable 3D scene;
 *                              the card then links to /product/{category}/{id}. Only used in "3d-space".
 * @property {PresetShowroom} [showroom] Unreal Engine pixel-streaming character showroom config. Only used in "character".
 * @property {PresetCharacterProfile} [character] Structured profile metadata for a character preset.
 * @property {PresetDetail} [detail] Full record shown on the preset's own page.
 */

/**
 * @typedef {Object} PresetDetail
 * @property {string} lead               Opening paragraph.
 * @property {PresetFact[]} facts        Key figures, shown as a definition list.
 * @property {PresetMediaItem[]} media   Videos, in display order.
 * @property {PresetNotesRef} [privateNotes] Notes file shown to administrators only.
 * @property {PresetSection[]} sections  Body sections, in display order.
 */

/**
 * @typedef {Object} PresetFact
 * @property {string} label
 * @property {string} value
 */

/**
 * Media files are never stored in this repository. File names must match
 * MEDIA_FILE_PATTERN in presetMedia.js (no folders).
 *
 * @typedef {Object} PresetMediaItem
 * @property {string} id       Unique within the preset.
 * @property {string} title
 * @property {string} caption
 * @property {string} file     Video file name (e.g. "final.mp4").
 * @property {string} poster   Poster image file name (e.g. "final-poster.jpg").
 * @property {string} aspect   CSS aspect-ratio, "<number> / <number>" (e.g. "16 / 9"), reserved before loading.
 * @property {"admin" | "public"} access
 *   "admin": served by /api/presets/media/{presetId}/{file} to signed-in administrators only
 *   (server folder UPLOAD_DIR/_private/presets/{presetId}/).
 *   "public": served to everyone from /uploads/presets/{presetId}/{file}.
 */

/**
 * @typedef {Object} PresetNotesRef
 * @property {string} title    Heading of the notes block.
 * @property {string} file     JSON file name: an array of { title: string, body: string }.
 * @property {"admin"} access  Notes are always administrator-only.
 */

/**
 * @typedef {Object} PresetSectionItem
 * @property {string} title
 * @property {string} body
 */

/**
 * @typedef {Object} PresetSection
 * @property {string} id       Unique within the preset, lowercase-hyphen; used as the in-page anchor.
 * @property {string} title
 * @property {"steps" | "list" | "table"} kind
 *   "steps": numbered process (`items`); "list": unordered entries (`items`);
 *   "table": `columns` and `rows`, every row as long as `columns`.
 * @property {PresetSectionItem[]} [items]  For "steps" and "list".
 * @property {string[]} [columns]           For "table".
 * @property {string[][]} [rows]            For "table".
 */

/**
 * @typedef {Object} PresetCategory
 * @property {string} slug      URL segment: /product/{slug}.
 * @property {string} label     Display name.
 * @property {string} desc      One-line description of the category.
 * @property {string[]} holds   What a preset in this category contains.
 * @property {PresetItem[]} items
 */

// Preview images are imported through Vite (content-hashed, long-cached). The glob form keeps this
// main-bundle module and its tests working while a space's assets are still being produced.
const thumbnails = import.meta.glob("../spaces/*/assets/thumbnail.jpg", { eager: true, query: "?url", import: "default" });
const nationalAssemblyThumbnail = thumbnails["../spaces/national-assembly/assets/thumbnail.jpg"];
const sparkStreamingLodThumbnail = thumbnails["../spaces/spark-streaming-lod/assets/thumbnail.jpg"];
const sparkInteractivityThumbnail = thumbnails["../spaces/spark-interactivity/assets/thumbnail.jpg"];
const masbateShipyardThumbnail = thumbnails["../spaces/masbate-shipyard/assets/thumbnail.jpg"];

const characterThumbnails = import.meta.glob("../characters/*/thumbnail.jpg", { eager: true, query: "?url", import: "default" });

function makeCrypworldGuide({ id, shortId, name, region, gate, gateColorName, accent, personality, summary, heightCm }) {
  return {
    id,
    name,
    summary,
    viewer: "metahuman-stream",
    tool: "Unreal Engine 5.8 MetaHuman",
    tags: ["메타휴먼", "크립월드", region, gateColorName],
    thumbnail: characterThumbnails[`../characters/${shortId}/thumbnail.jpg`],
    updatedAt: "2026-11-29",
    character: {
      shortId,
      region,
      gate,
      gateColorName,
      personality,
      uniform: `${gateColorName} 사선 여밈 튜닉, 남색 일자 바지, 검정 로퍼의 승무원풍 안내원 유니폼`,
      heightCm,
    },
    showroom: {
      app: "mhshowroom",
      id: shortId,
      accent,
    },
    source: {
      file: "source.zip",
      access: "admin",
      label: "언리얼 5.8 메타휴먼 소스 (zip)",
      contents: "UE 5.8 MetaHuman 캐릭터·의상·헤어·블루프린트 에셋 일체",
    },
  };
}

/** @type {PresetCategory[]} */
export const PRESET_CATEGORIES = [
  {
    slug: "video",
    label: "동영상 프리셋",
    desc: "영상 제작에 반복해서 쓰는 장면·카메라 워크·스타일 프롬프트와 생성 설정을 모읍니다.",
    holds: ["장면·카메라 워크 프롬프트", "모델·해상도·길이 등 생성 설정", "참고 영상과 결과물"],
    items: [cineRecastDragon],
  },
  {
    slug: "image",
    label: "이미지 프리셋",
    desc: "키 비주얼·썸네일·배경 이미지 생성에 쓰는 스타일·구도·조명 설정을 모읍니다.",
    holds: ["스타일·구도·조명 프롬프트", "모델·비율·해상도 설정", "참고 이미지와 결과물"],
    items: [],
  },
  {
    slug: "character",
    label: "캐릭터 프리셋",
    desc: "언리얼 엔진 메타휴먼 실시간 쇼룸과 GLB·VRM·FBX·OBJ 등 웹 3D 캐릭터 모델을 형식별 뷰어로 모아 봅니다.",
    holds: [
      "언리얼 엔진 5.8 메타휴먼 실시간 스트리밍 쇼룸과 보유 동작 전체",
      "GLB·glTF·VRM·FBX·OBJ·DAE·PLY·STL 실시간 브라우저 3D 뷰어",
      "외형·동작·표정·메쉬 정보 및 관리자용 캐릭터 등록·원본 다운로드",
    ],
    items: [
      makeCrypworldGuide({
        id: "crypworld-guide-jia",
        shortId: "jia",
        name: "지아",
        region: "아시아",
        gate: "스타 스페이스·숍 관문 안내원",
        gateColorName: "Ruby",
        accent: "#e11d48",
        personality: "세련되고 상냥하다",
        summary: "크립월드 하늘광장의 스타 스페이스·숍 관문 안내원입니다. 세련되고 상냥한 분위기로 방문객을 맞이하며, Ruby 사선 여밈 튜닉과 남색 일자 바지·검정 로퍼 유니폼을 착용했습니다.",
        heightCm: 166,
      }),
      makeCrypworldGuide({
        id: "crypworld-guide-luna",
        shortId: "luna",
        name: "루나",
        region: "유럽",
        gate: "코스모스 관문 안내원",
        gateColorName: "Amethyst",
        accent: "#a855f7",
        personality: "별과 여행 이야기를 좋아한다",
        summary: "크립월드 하늘광장의 코스모스 관문 안내원입니다. 별과 여행 이야기를 즐겨 나누며, Amethyst 사선 여밈 튜닉과 남색 일자 바지·검정 로퍼 유니폼을 착용했습니다.",
        heightCm: 170,
      }),
      makeCrypworldGuide({
        id: "crypworld-guide-arin",
        shortId: "arin",
        name: "아린",
        region: "아프리카",
        gate: "뮤지엄·갤러리 관문 안내원",
        gateColorName: "Rose",
        accent: "#f472b6",
        personality: "차분하고 예술을 사랑한다",
        summary: "크립월드 하늘광장의 뮤지엄·갤러리 관문 안내원입니다. 차분하고 예술을 사랑하는 감성으로 공간을 안내하며, Rose 사선 여밈 튜닉과 남색 일자 바지·검정 로퍼 유니폼을 착용했습니다.",
        heightCm: 168,
      }),
      makeCrypworldGuide({
        id: "crypworld-guide-doyeon",
        shortId: "doyeon",
        name: "도연",
        region: "아메리카(라틴)",
        gate: "종목안내광장 관문 안내원",
        gateColorName: "Sapphire",
        accent: "#3b82f6",
        personality: "설명을 쉽고 또박또박 한다",
        summary: "크립월드 하늘광장의 종목안내광장 관문 안내원입니다. 설명을 쉽고 또박또박 전해 주며, Sapphire 사선 여밈 튜닉과 남색 일자 바지·검정 로퍼 유니폼을 착용했습니다.",
        heightCm: 167,
      }),
      makeCrypworldGuide({
        id: "crypworld-guide-sera",
        shortId: "sera",
        name: "세라",
        region: "오세아니아(태평양)",
        gate: "거래소광장 관문 안내원",
        gateColorName: "Emerald",
        accent: "#10b981",
        personality: "믿음직하고 간결하다",
        summary: "크립월드 하늘광장의 거래소광장 관문 안내원입니다. 믿음직하고 간결하게 안내하며, Emerald 사선 여밈 튜닉과 남색 일자 바지·검정 로퍼 유니폼을 착용했습니다.",
        heightCm: 169,
      }),
    ],
  },
  {
    slug: "3d-space",
    label: "3D 공간 프리셋",
    desc: "three.js로 만든 3D 공간과 장면을 보관해 두고, 이후 영상 제작과 웹사이트 구축에서 골라 쓸 수 있게 모읍니다.",
    holds: ["three.js 장면 구성 (카메라·조명·환경)", "GLB 모델·텍스처 등 에셋 경로", "미리보기 이미지와 적용 대상"],
    items: [
      {
        id: "national-assembly",
        name: "여의도 국회의사당",
        summary:
          "아바타로 국회의사당과 앞마당을 걸어서 둘러보는 3D 공간입니다. Blender로 모델링하고 three.js로 렌더링했으며, 측량 자료가 아닌 비례 모형이라 세부 치수는 실제와 다릅니다.",
        tool: "Blender 5.2 · three.js r187",
        tags: ["건축", "야외", "WASD 이동"],
        thumbnail: nationalAssemblyThumbnail,
        source: "frontend/src/spaces/national-assembly",
        updatedAt: "2026-11-18",
        scene: "national-assembly",
      },
      {
        id: "spark-streaming-lod",
        name: "SparkJS 스트리밍 LOD (3DGS)",
        summary:
          "수천만~1억 개 규모의 3D 가우시안 스플랫팅(3DGS) 월드를 시점 기반 LOD로 실시간 스트리밍 탐색하는 3D 공간입니다. Coit Tower(40M), 폴란드 해안 마을(100M), Hobbiton(24M), Cozy Spaceship(6M) 4개 월드를 바로 전환해 둘러볼 수 있습니다.",
        tool: "SparkJS 2.0 · three.js r187",
        tags: ["3DGS", "스트리밍 LOD", "WASD 이동"],
        thumbnail: sparkStreamingLodThumbnail,
        source: "frontend/src/spaces/spark-streaming-lod",
        updatedAt: "2026-11-19",
        scene: "spark-streaming-lod",
      },
      {
        id: "spark-interactivity",
        name: "스플랫 레스토랑 인터랙티브 메뉴 (3DGS)",
        summary:
          "짙은 다크 자카드 테이블보를 두른 3D 테이블 위에 실제 음식 3DGS 스캔 11종을 융합한 인터랙티브 쇼케이스입니다. 메뉴에서 요리를 선택하면 부드러운 페이드 전환과 함께 360도 오빗 시점으로 살펴볼 수 있습니다.",
        tool: "SparkJS 2.0 · three.js r187",
        tags: ["3DGS", "메쉬 융합", "인터랙션"],
        thumbnail: sparkInteractivityThumbnail,
        source: "frontend/src/spaces/spark-interactivity",
        updatedAt: "2026-11-19",
        scene: "spark-interactivity",
      },
      {
        id: "masbate-shipyard",
        name: "그레이빙 도크 조선소 실사 개념 모델",
        summary:
          "필리핀 마스바테의 열대 해안에 자리한 그레이빙(건식) 도크 조선소를 그려 본 개념 모델입니다. Blender로 새로 모델링하고 실사 PBR 재질로 렌더링했으며, 실측이나 설계 자료가 아니라 세부 치수와 배치는 실제와 다릅니다.",
        tool: "Blender 4.5 · three.js r187",
        tags: ["조선소", "실사 PBR", "WASD 이동"],
        thumbnail: masbateShipyardThumbnail,
        source: "frontend/src/spaces/masbate-shipyard",
        updatedAt: "2026-11-28",
        scene: "masbate-shipyard",
      },
    ],
  },
  {
    slug: "audio",
    label: "오디오 프리셋",
    desc: "배경 음악·효과음·내레이션 음성 제작에 쓰는 설정을 모읍니다.",
    holds: ["음악 장르·분위기 프롬프트", "효과음 구성", "내레이션 음성·톤 설정"],
    items: [],
  },
  {
    slug: "website",
    label: "웹사이트 프리셋",
    desc: "웹사이트 구축에 반복해서 쓰는 섹션 구성·디자인 토큰·컴포넌트 조합을 모읍니다.",
    holds: ["페이지·섹션 구성", "컬러·타이포 등 디자인 토큰", "컴포넌트 조합과 적용 예"],
    items: [
      {
        id: "mintac-maritime-atlas",
        name: "민탁 해상교통 3D 지도",
        summary: "3D 지형에서 가상 선박 항로를 재생하고 도크 접근을 살펴보는 웹 지도입니다. 열람 권한이 있는 계정으로만 이용할 수 있습니다.",
        tool: "CesiumJS",
        tags: ["해상교통", "디지털 트윈", "접근 제한"],
        launchPath: "/product/website/mintac-atlas",
        memberOnly: true,
      },
    ],
  },
];

/**
 * @param {string | undefined} slug
 * @returns {PresetCategory | undefined}
 */
export function findPresetCategory(slug) {
  return PRESET_CATEGORIES.find((category) => category.slug === slug);
}

/**
 * @param {string | undefined} categorySlug
 * @param {string | undefined} presetId
 * @returns {PresetItem | undefined}
 */
export function findPreset(categorySlug, presetId) {
  return findPresetCategory(categorySlug)?.items.find((item) => item.id === presetId);
}
