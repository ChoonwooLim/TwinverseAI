/**
 * Pure logic for the Unreal Engine MetaHuman pixel-streaming character showroom.
 * No React, DOM, or WebRTC runtime dependencies — fully unit-testable in Vitest.
 */

export const SHOWROOM_APP = "mhshowroom";
export const SPEED_OPTIONS = Object.freeze([0.5, 1, 1.5]);
export const HIDDEN_TAB_TIMEOUT_MS = 180_000; // 3분 이상 백그라운드 유지 시 안내
export const STREAM_MIN_SHORT_SIDE = 720;
export const STREAM_MAX_LONG_SIDE = 1920;
export const RESIZE_DEBOUNCE_MS = 300;
export const FRONT_ORBIT_COMMAND = Object.freeze({ type: "showroom_orbit", yaw: 0, pitch: 0 });

export const MSG_STREAM_FALLBACK_ERROR = "실시간 연결 중 문제가 발생했습니다. 잠시 후 다시 시도해 주세요.";
export const MSG_STREAM_FULL = "지금은 동시 접속 인원(최대 3명)이 모두 사용 중입니다. 잠시 후 다시 시도해 주세요.";
export const MSG_STREAM_ENDED = "실시간 보기가 종료되었습니다. 다시 보려면 아래 버튼을 눌러 주세요.";
export const MSG_STREAM_HIDDEN_ENDED = "다른 화면에 오래 머물러 실시간 연결이 종료되었습니다. 다시 보려면 아래 버튼을 눌러 주세요.";
export const MSG_STREAM_IDLE_ENDED = "일정 시간 조작이 없어 실시간 연결이 종료되었습니다. 다시 보려면 아래 버튼을 눌러 주세요.";
export const MSG_STREAM_UE_ERROR = "캐릭터 화면을 처리하는 중 일시적인 오류가 발생했습니다.";

export const ANIMATION_GROUP_LABELS = Object.freeze({
  Talk: "대화·대기",
  Locomotion: "걷기·달리기",
  Pistol: "권총 자세",
  Rifle: "소총 자세",
  Flight: "비행",
  Mocap: "모션 캡처",
  Saipan: "사이판 세트",
  Crowd: "군중",
  Sit: "앉기",
  Face: "얼굴",
  Etc: "기타",
});

export const PREPARE_STAGES = Object.freeze([
  { id: "spawning", label: "세션 만드는 중", basePercent: 12, targetPercent: 28 },
  { id: "starting", label: "언리얼 시작 중", basePercent: 30, targetPercent: 68 },
  { id: "connecting", label: "영상 연결 중", basePercent: 70, targetPercent: 86 },
  { id: "loading_character", label: "캐릭터 불러오는 중", basePercent: 88, targetPercent: 96 },
]);

const STAGE_INDEX_MAP = new Map(PREPARE_STAGES.map((stage, idx) => [stage.id, idx]));

/**
 * Resolves how `/product/character/:presetId` should render a preset.
 *
 * @param {{ showroom?: { app?: string, id?: string }, detail?: object } | null | undefined} preset
 * @returns {"viewer" | "detail" | "not-found"}
 */
export function resolveCharacterRoute(preset) {
  if (!preset || typeof preset !== "object") return "not-found";
  if (
    preset.showroom &&
    typeof preset.showroom.app === "string" &&
    preset.showroom.app.length > 0 &&
    typeof preset.showroom.id === "string" &&
    preset.showroom.id.length > 0
  ) {
    return "viewer";
  }
  if (preset.detail && typeof preset.detail === "object") {
    return "detail";
  }
  return "not-found";
}

const CHARACTER_SHOWROOM_PATH_RE = /^\/product\/character\/[^/]+\/?$/;

/**
 * Stable RouteErrorBoundary key so navigating between `/product/character/:presetId`
 * guides never unmounts the live pixel-streaming showroom.
 *
 * @param {string | null | undefined} pathname
 * @returns {string}
 */
export function routeBoundaryKey(pathname) {
  if (typeof pathname !== "string") return "";
  if (CHARACTER_SHOWROOM_PATH_RE.test(pathname)) {
    return "/product/character/:presetId";
  }
  return pathname;
}

/**
 * Computes the target Unreal Engine stream resolution for a viewport box:
 * - starts from CSS size * devicePixelRatio,
 * - scales up proportionally when the short side is below 720px,
 * - scales down proportionally when the long side exceeds 1920px,
 * - rounds both dimensions to even integers (required by H.264/HEVC encoders).
 *
 * @param {number} cssWidth
 * @param {number} cssHeight
 * @param {number} [devicePixelRatio=1]
 * @returns {{ width: number, height: number } | null}
 */
export function computeStreamResolution(cssWidth, cssHeight, devicePixelRatio = 1) {
  if (
    typeof cssWidth !== "number" ||
    typeof cssHeight !== "number" ||
    !Number.isFinite(cssWidth) ||
    !Number.isFinite(cssHeight) ||
    cssWidth <= 0 ||
    cssHeight <= 0
  ) {
    return null;
  }
  const dpr = Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? devicePixelRatio : 1;
  let w = cssWidth * dpr;
  let h = cssHeight * dpr;

  const shortSide = Math.min(w, h);
  if (shortSide < STREAM_MIN_SHORT_SIDE) {
    const up = STREAM_MIN_SHORT_SIDE / shortSide;
    w *= up;
    h *= up;
  }

  const longSide = Math.max(w, h);
  if (longSide > STREAM_MAX_LONG_SIDE) {
    const down = STREAM_MAX_LONG_SIDE / longSide;
    w *= down;
    h *= down;
  }

  const toEven = (v) => Math.max(2, Math.min(STREAM_MAX_LONG_SIDE, Math.round(v / 2) * 2));
  return { width: toEven(w), height: toEven(h) };
}

/**
 * Looks up the currently playing animation in the assembled catalog by its UE id (or raw name).
 *
 * @param {{ animations?: Array<{ id: string, name: string, displayName: string, group: string, groupLabel: string, seconds: number | null }> } | null | undefined} catalog
 * @param {string | null | undefined} animationId
 */
export function findAnimationById(catalog, animationId) {
  if (!animationId || typeof animationId !== "string") return null;
  const list = catalog?.animations;
  if (!Array.isArray(list) || list.length === 0) return null;
  const target = animationId.trim();
  if (!target) return null;
  const exact = list.find((item) => item.id === target);
  if (exact) return exact;
  return list.find((item) => item.name === target) ?? null;
}

/**
 * Parses a spawner `player_url` (e.g. `https://ps2.twinverse.org/?StreamerId=session_xxx`)
 * into a WebSocket signalling server URL and StreamerId for Epic's PixelStreaming library.
 *
 * @param {string | null | undefined} playerUrl
 * @returns {{ signallingUrl: string, streamerId: string } | null}
 */
export function parsePlayerUrl(playerUrl) {
  if (typeof playerUrl !== "string" || !playerUrl.trim()) return null;
  let parsed;
  try {
    parsed = new URL(playerUrl.trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
  const streamerId = (
    parsed.searchParams.get("StreamerId") ??
    parsed.searchParams.get("streamerId") ??
    ""
  ).trim();
  if (!streamerId) return null;
  const wsProtocol = parsed.protocol === "https:" ? "wss:" : "ws:";
  const cleanPath = parsed.pathname === "/" ? "" : parsed.pathname.replace(/\/+$/, "");
  const signallingUrl = `${wsProtocol}//${parsed.host}${cleanPath}`;
  return { signallingUrl, streamerId };
}

/**
 * Translates an animation group key from UE into Korean; unknown groups keep their name.
 *
 * @param {string | null | undefined} groupName
 * @returns {string}
 */
export function formatGroupLabel(groupName) {
  if (typeof groupName !== "string" || !groupName.trim()) return ANIMATION_GROUP_LABELS.Etc;
  const trimmed = groupName.trim();
  return ANIMATION_GROUP_LABELS[trimmed] ?? trimmed;
}

const ASSET_PREFIX_RE = /^(?:RTG|A|MF|MM)_+/i;

/**
 * Cleans an Unreal animation asset name for display:
 * strips leading `RTG_`, `A_`, `MF_`, `MM_` prefixes and replaces underscores with spaces.
 *
 * @param {string | null | undefined} rawName
 * @param {string | null | undefined} [fallbackId]
 * @returns {string}
 */
export function formatAnimationName(rawName, fallbackId = "") {
  let base = typeof rawName === "string" ? rawName.trim() : "";
  if (!base && typeof fallbackId === "string" && fallbackId.trim()) {
    const tail = fallbackId.trim().split("/").pop() || "";
    base = tail.split(".")[0] || tail;
  }
  if (!base) return "이름 없는 동작";

  let cleaned = base;
  for (let i = 0; i < 4; i += 1) {
    const next = cleaned.replace(ASSET_PREFIX_RE, "");
    if (next === cleaned || !next.trim()) break;
    cleaned = next;
  }
  const readable = cleaned.replace(/_+/g, " ").replace(/\s+/g, " ").trim();
  return readable || base;
}

/**
 * Formats an animation clip duration in seconds for compact display.
 *
 * @param {number | null | undefined} seconds
 * @returns {string}
 */
export function formatDuration(seconds) {
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds <= 0) return "";
  if (seconds >= 60) {
    const mins = Math.floor(seconds / 60);
    const rem = Math.round(seconds % 60);
    return `${mins}분 ${String(rem).padStart(2, "0")}초`;
  }
  return `${seconds.toFixed(1)}초`;
}

/**
 * Formats byte sizes for administrator source archive display (e.g. 842 MB, 1.15 GB).
 *
 * @param {number | null | undefined} bytes
 * @returns {string}
 */
export function formatFileSize(bytes) {
  if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes < 0) return "";
  const GB = 1024 ** 3;
  const MB = 1024 ** 2;
  const KB = 1024;
  if (bytes >= GB) return `${(bytes / GB).toFixed(2)} GB`;
  if (bytes >= MB) return `${(bytes / MB).toFixed(bytes >= 100 * MB ? 0 : 1)} MB`;
  if (bytes >= KB) return `${Math.round(bytes / KB)} KB`;
  return `${bytes} B`;
}

/**
 * Ensures only Korean user-facing messages are shown; raw English errors are replaced.
 *
 * @param {unknown} raw
 * @param {string} [fallback]
 * @returns {string}
 */
export function sanitizeErrorMessage(raw, fallback = MSG_STREAM_FALLBACK_ERROR) {
  if (typeof raw !== "string") return fallback;
  const trimmed = raw.trim();
  if (!trimmed) return fallback;
  // Require Korean text and reject stack-like or code-like messages.
  if (!/[가-힣]/.test(trimmed)) return fallback;
  if (/(?:Error:|Exception|Traceback|TypeError|SyntaxError|WebRTC|ICE)/i.test(trimmed)) return fallback;
  return trimmed;
}

/**
 * Creates an empty catalog assembly state.
 */
export function createCatalogState() {
  return {
    characters: [],
    declaredGroups: [],
    chunksByPart: {},
    totalParts: 0,
    receivedParts: [],
    missingParts: [],
    complete: false,
    animations: [],
  };
}

function normalizeAnimationEntry(raw) {
  if (!raw || typeof raw !== "object") return null;
  const id = typeof raw.id === "string" ? raw.id.trim() : "";
  if (!id) return null;
  const rawName = typeof raw.name === "string" && raw.name.trim() ? raw.name.trim() : "";
  const group = typeof raw.group === "string" && raw.group.trim() ? raw.group.trim() : "Etc";
  const seconds = typeof raw.seconds === "number" && Number.isFinite(raw.seconds) && raw.seconds > 0 ? raw.seconds : null;
  const displayName = formatAnimationName(rawName, id);
  const groupLabel = formatGroupLabel(group);
  return {
    id,
    name: rawName || displayName,
    displayName,
    group,
    groupLabel,
    seconds,
    searchText: `${displayName} ${rawName} ${groupLabel} ${group}`.toLowerCase(),
  };
}

function computeMissingParts(receivedKeys, totalParts) {
  if (totalParts <= 0) return [];
  const keySet = new Set(receivedKeys);
  const zeroIndexed = receivedKeys.some((k) => k === 0) || !receivedKeys.some((k) => k === totalParts);
  const start = zeroIndexed ? 0 : 1;
  const end = start + totalParts;
  const missing = [];
  for (let i = start; i < end; i += 1) {
    if (!keySet.has(i)) missing.push(i);
  }
  return missing;
}

/**
 * Merges a `showroom_catalog` chunk into the catalog state.
 * Safely handles out-of-order parts, duplicate parts/animation IDs, and partial/missing chunks.
 *
 * @param {ReturnType<typeof createCatalogState>} prev
 * @param {object} chunk
 */
export function mergeCatalogChunk(prev, chunk) {
  if (!chunk || typeof chunk !== "object") return prev;

  const rawParts = Number(chunk.parts);
  const totalParts = Number.isInteger(rawParts) && rawParts > 0 ? rawParts : Math.max(prev.totalParts, 1);
  const rawPart = Number(chunk.part);
  const part = Number.isInteger(rawPart) ? rawPart : 0;

  // Reject impossible negative or far-out-of-range part numbers.
  if (part < 0 || part > totalParts) return prev;

  // If UE starts sending a brand new catalog with a different part count, reset previous chunks.
  const baseChunks = prev.totalParts > 0 && prev.totalParts !== totalParts ? {} : prev.chunksByPart;

  const normalizedChunk = Array.isArray(chunk.animations)
    ? chunk.animations.map(normalizeAnimationEntry).filter(Boolean)
    : [];

  const chunksByPart = {
    ...baseChunks,
    [part]: normalizedChunk,
  };

  const receivedParts = Object.keys(chunksByPart)
    .map(Number)
    .sort((a, b) => a - b);

  // Deduplicate animation IDs while preserving part order.
  const seenIds = new Set();
  const animations = [];
  for (const partKey of receivedParts) {
    for (const anim of chunksByPart[partKey]) {
      if (seenIds.has(anim.id)) continue;
      seenIds.add(anim.id);
      animations.push(anim);
    }
  }

  const characters =
    Array.isArray(chunk.characters) && chunk.characters.length > 0 ? chunk.characters : prev.characters;
  const declaredGroups =
    Array.isArray(chunk.groups) && chunk.groups.length > 0 ? chunk.groups : prev.declaredGroups;

  const missingParts = computeMissingParts(receivedParts, totalParts);
  const complete = receivedParts.length >= totalParts && missingParts.length === 0;

  return {
    characters,
    declaredGroups,
    chunksByPart,
    totalParts,
    receivedParts,
    missingParts,
    complete,
    animations,
  };
}

/**
 * Builds ordered group filter tabs (`전체` + Korean-labeled groups with counts).
 *
 * @param {Array<{ group: string }>} animations
 * @param {Array<{ name: string, count?: number }>} [declaredGroups]
 */
export function buildAnimationGroups(animations, declaredGroups = []) {
  const counts = new Map();
  for (const anim of animations) {
    const key = anim.group || "Etc";
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }

  const orderedKeys = [];
  const added = new Set();

  if (Array.isArray(declaredGroups)) {
    for (const entry of declaredGroups) {
      const key = typeof entry?.name === "string" ? entry.name.trim() : "";
      if (!key || added.has(key)) continue;
      const count = counts.get(key) ?? 0;
      if (count > 0) {
        orderedKeys.push(key);
        added.add(key);
      }
    }
  }

  for (const key of counts.keys()) {
    if (!added.has(key)) {
      orderedKeys.push(key);
      added.add(key);
    }
  }

  return [
    { key: "ALL", label: "전체", count: animations.length },
    ...orderedKeys.map((key) => ({
      key,
      label: formatGroupLabel(key),
      count: counts.get(key) ?? 0,
    })),
  ];
}

/**
 * Filters animations by group key and multi-token case-insensitive search query.
 *
 * @param {Array<{ group: string, searchText?: string, displayName?: string, name?: string, groupLabel?: string }>} animations
 * @param {{ group?: string, query?: string }} [options]
 */
export function filterAnimations(animations, { group = "ALL", query = "" } = {}) {
  if (!Array.isArray(animations) || animations.length === 0) return [];
  const tokens = typeof query === "string" ? query.trim().toLowerCase().split(/\s+/).filter(Boolean) : [];
  return animations.filter((anim) => {
    if (group && group !== "ALL" && anim.group !== group) return false;
    if (tokens.length === 0) return true;
    const haystack =
      anim.searchText ??
      `${anim.displayName ?? ""} ${anim.name ?? ""} ${anim.groupLabel ?? ""} ${anim.group ?? ""}`.toLowerCase();
    return tokens.every((token) => haystack.includes(token));
  });
}

/**
 * Selects the previous or next animation from the currently filtered list.
 *
 * @param {Array<{ id: string }>} list
 * @param {string | null | undefined} currentId
 * @param {number} delta  -1 for previous, +1 for next
 */
export function stepAnimation(list, currentId, delta) {
  if (!Array.isArray(list) || list.length === 0) return null;
  const idx = list.findIndex((item) => item.id === currentId);
  if (idx === -1) return delta < 0 ? list[list.length - 1] : list[0];
  const nextIdx = (idx + delta + list.length) % list.length;
  return list[nextIdx];
}

/**
 * Smooth progress estimate (0..96) and stage info for the preparing overlay.
 *
 * @param {string} stageId
 * @param {number} elapsedSec
 */
export function describePrepareStage(stageId, elapsedSec = 0) {
  const index = STAGE_INDEX_MAP.get(stageId) ?? 0;
  const stage = PREPARE_STAGES[index];
  const sec = Number.isFinite(elapsedSec) ? Math.max(0, elapsedSec) : 0;
  // Asymptotic curve inside the stage band so progress moves smoothly without hitting 100% prematurely.
  const span = stage.targetPercent - stage.basePercent;
  const fraction = 1 - Math.exp(-sec / 22);
  const percent = Math.min(stage.targetPercent, Math.round(stage.basePercent + span * fraction));
  return {
    stageIndex: index,
    totalStages: PREPARE_STAGES.length,
    label: stage.label,
    percent,
  };
}

/**
 * Creates the initial showroom viewer state.
 *
 * @param {string} characterId
 * @param {{ reducedMotion?: boolean }} [options]
 */
export function createInitialShowroomState(characterId, { reducedMotion = false } = {}) {
  return {
    phase: "idle", // "idle" | "login_required" | "preparing" | "playing" | "full" | "error" | "ended"
    prepareStage: "spawning", // "spawning" | "starting" | "connecting" | "loading_character"
    elapsedSec: 0,
    errorMessage: "",
    bannerNotice: "",
    activeCharacterId: characterId,
    characterSwitching: false,
    activeAnimationId: null,
    view: "full",
    autorotate: !reducedMotion,
    paused: false,
    rate: 1,
    playbackRejected: false,
    catalog: createCatalogState(),
  };
}

/**
 * Pure finite-state reducer for the MetaHuman showroom viewer lifecycle.
 */
export function showroomReducer(state, action) {
  switch (action.type) {
    case "START":
      return {
        ...state,
        phase: "preparing",
        prepareStage: "spawning",
        elapsedSec: 0,
        errorMessage: "",
        bannerNotice: "",
        characterSwitching: false,
        playbackRejected: false,
        catalog: createCatalogState(),
      };

    case "LOGIN_REQUIRED":
      return {
        ...state,
        phase: "login_required",
        errorMessage: "",
        bannerNotice: "",
        characterSwitching: false,
      };

    case "SESSION_SPAWNED":
      if (state.phase !== "preparing") return state;
      return {
        ...state,
        prepareStage: action.status === "running" ? "connecting" : "starting",
      };

    case "SESSION_RUNNING":
      if (state.phase !== "preparing") return state;
      return {
        ...state,
        prepareStage: "connecting",
      };

    case "WEBRTC_CONNECTED":
      if (state.phase !== "preparing") return state;
      return {
        ...state,
        prepareStage: "loading_character",
      };

    case "VIDEO_READY":
      if (state.phase !== "preparing" && state.phase !== "playing") return state;
      return {
        ...state,
        phase: "playing",
        playbackRejected: false,
        errorMessage: "",
      };

    case "TICK":
      if (state.phase !== "preparing") return state;
      return {
        ...state,
        elapsedSec: typeof action.elapsedSec === "number" ? action.elapsedSec : state.elapsedSec + 1,
      };

    case "PLAY_REJECTED":
      if (state.phase !== "preparing" && state.phase !== "playing") return state;
      return {
        ...state,
        phase: "playing",
        playbackRejected: true,
      };

    case "PLAY_RESUMED":
      return {
        ...state,
        playbackRejected: false,
      };

    case "SELECT_CHARACTER":
      return {
        ...state,
        activeCharacterId: action.id,
        characterSwitching: state.phase === "playing" && action.id !== state.activeCharacterId,
        bannerNotice: "",
      };

    case "UE_CATALOG":
      return {
        ...state,
        catalog: mergeCatalogChunk(state.catalog, action.chunk),
      };

    case "UE_STATE": {
      const msg = action.payload;
      if (!msg || typeof msg !== "object") return state;
      const next = { ...state };
      if (typeof msg.character === "string" && msg.character) {
        next.activeCharacterId = msg.character;
      }
      if (msg.status === "loading") {
        next.characterSwitching = true;
      } else if (msg.status === "ready") {
        next.characterSwitching = false;
        if (next.phase === "preparing" && next.prepareStage === "loading_character") {
          next.phase = "playing";
        }
      }
      if (typeof msg.animation === "string") {
        next.activeAnimationId = msg.animation || null;
      }
      if (msg.view === "full" || msg.view === "face") {
        next.view = msg.view;
      }
      if (typeof msg.autorotate === "boolean") {
        next.autorotate = msg.autorotate;
      }
      if (typeof msg.paused === "boolean") {
        next.paused = msg.paused;
      }
      if (typeof msg.rate === "number" && Number.isFinite(msg.rate) && msg.rate >= 0.25 && msg.rate <= 2) {
        next.rate = msg.rate;
      }
      return next;
    }

    case "UE_ERROR":
      return {
        ...state,
        characterSwitching: false,
        bannerNotice: sanitizeErrorMessage(action.message, MSG_STREAM_UE_ERROR),
      };

    case "CLEAR_BANNER":
      return { ...state, bannerNotice: "" };

    case "SET_VIEW":
      return { ...state, view: action.view === "face" ? "face" : "full" };

    case "SET_AUTOROTATE":
      return { ...state, autorotate: Boolean(action.on) };

    case "SET_PAUSED":
      return { ...state, paused: Boolean(action.on) };

    case "SET_RATE":
      return { ...state, rate: action.rate };

    case "SET_ANIMATION":
      return { ...state, activeAnimationId: action.id, paused: false };

    case "FAIL_FULL":
      return {
        ...state,
        phase: "full",
        characterSwitching: false,
        playbackRejected: false,
        errorMessage: sanitizeErrorMessage(action.message, MSG_STREAM_FULL),
      };

    case "FAIL_ERROR":
      return {
        ...state,
        phase: "error",
        characterSwitching: false,
        playbackRejected: false,
        errorMessage: sanitizeErrorMessage(action.message, MSG_STREAM_FALLBACK_ERROR),
      };

    case "END_SESSION":
      return {
        ...state,
        phase: "ended",
        characterSwitching: false,
        playbackRejected: false,
        errorMessage: sanitizeErrorMessage(action.message, MSG_STREAM_ENDED),
      };

    case "RESET":
      return createInitialShowroomState(action.characterId ?? state.activeCharacterId, {
        reducedMotion: action.reducedMotion,
      });

    default:
      return state;
  }
}
