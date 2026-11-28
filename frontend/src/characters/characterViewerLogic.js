/**
 * Pure logic for the real-time 3D character viewer (no three.js or DOM required).
 * Handles route resolution, camera preset computation from loaded model bounds & head bone,
 * smooth interpolation, animation matching/hiding, auto-rotate policy, WebGL query override,
 * progress & error classification.
 */

export const CAMERA_TRANSITION_SECONDS = 0.65;
export const ANIMATION_CROSSFADE_SECONDS = 0.35;
export const DEFAULT_CHARACTER_HEIGHT_M = 1.68;
export const DEFAULT_STUDIO_FOV_DEG = 34;

/** Margin at top and bottom of viewport for the full-body preset (6% each -> 88% height fill). */
export const FULL_BODY_VERTICAL_MARGIN = 0.06;
/** Share of viewport vertical height filled by head-to-collarbone in the face preset (70%). */
export const FACE_VERTICAL_FILL = 0.70;

const HEAD_EXCLUDE_PATTERN = /facial|forehead|end|nub|top|tip|jaw|chin|eye|ear|nose|lip|brow|cheek|tongue|teeth|hair/i;
const HEAD_EXACT_PATTERN = /^head$/i;
const HEAD_PRIMARY_PATTERN = /(?:^|[:._-])head(?:_?0?1)?$/i;

/**
 * Resolves how `/product/character/:presetId` should render a preset.
 *
 * @param {{ model?: { file?: string }, detail?: object } | null | undefined} preset
 * @returns {"viewer" | "detail" | "not-found"}
 */
export function resolveCharacterRoute(preset) {
  if (!preset || typeof preset !== "object") return "not-found";
  if (preset.model && typeof preset.model.file === "string" && preset.model.file.length > 0) {
    return "viewer";
  }
  if (preset.detail && typeof preset.detail === "object") {
    return "detail";
  }
  return "not-found";
}

/**
 * Target route for a character card in the category list.
 *
 * @param {string} slug
 * @param {{ id?: string, model?: { file?: string }, detail?: object } | null | undefined} item
 * @returns {string | null}
 */
export function getCharacterCardPath(slug, item) {
  if (!slug || !item?.id) return null;
  if (item.model?.file || item.detail) return `/product/${slug}/${item.id}`;
  return null;
}

/**
 * Checks whether the URL search query requests forcing the WebGL 2 backend (`?gl=1`).
 * Useful for high-bone-count rigs (>256 bones) or WebGPU shader compile troubleshooting.
 *
 * @param {string | null | undefined} search
 * @returns {boolean}
 */
export function shouldForceWebGL(search) {
  if (typeof search !== "string" || !search) return false;
  try {
    const params = new URLSearchParams(search);
    const value = params.get("gl");
    return value === "1" || value === "true";
  } catch {
    return false;
  }
}

/**
 * Clamps a numeric value to [min, max].
 */
export function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

/**
 * Cubic ease-out curve for camera transitions.
 */
export function easeOutCubic(t) {
  const x = clamp(Number.isFinite(t) ? t : 0, 0, 1);
  return 1 - (1 - x) ** 3;
}

/**
 * Converts spherical orbit coordinates around `target` into a 3D camera position.
 *
 * @param {{ target: [number, number, number], distance: number, polar: number, azimuth: number }} state
 * @returns {[number, number, number]}
 */
export function cameraPositionFromSpherical({ target, distance, polar, azimuth }) {
  const sinPhi = Math.sin(polar);
  const cosPhi = Math.cos(polar);
  return [
    target[0] + distance * sinPhi * Math.sin(azimuth),
    target[1] + distance * cosPhi,
    target[2] + distance * sinPhi * Math.cos(azimuth),
  ];
}

function isValidVec3(v) {
  return Array.isArray(v) && v.length === 3 && v.every((n) => Number.isFinite(n));
}

/**
 * Selects the best head bone world position from a skeleton's bones, avoiding facial sub-bones
 * (e.g. `FACIAL_C_Forehead` on MetaHuman 1000+ bone rigs). Returns null when no usable head bone exists.
 *
 * @param {Array<{ name?: string, position?: [number, number, number] }>} bones
 * @param {{ min: [number, number, number], max: [number, number, number] }} [box]
 * @returns {{ name: string, position: [number, number, number] } | null}
 */
export function selectHeadBone(bones, box = null) {
  if (!Array.isArray(bones) || bones.length === 0) return null;

  const hasBox = Boolean(box && isValidVec3(box.min) && isValidVec3(box.max) && box.max[1] > box.min[1]);
  const minY = hasBox ? box.min[1] : -Infinity;
  const maxY = hasBox ? box.max[1] : Infinity;
  const height = hasBox ? maxY - minY : 0;

  const isPlausible = (entry) => {
    if (!entry || typeof entry.name !== "string" || !isValidVec3(entry.position)) return false;
    if (!hasBox) return true;
    // A head bone must sit in the upper half of the character bounds.
    return entry.position[1] >= minY + height * 0.55 && entry.position[1] <= maxY + height * 0.05;
  };

  let exact = null;
  let primary = null;
  let generic = null;
  let fallback = null;

  for (const entry of bones) {
    if (!isPlausible(entry)) continue;
    const name = entry.name.trim();
    if (!/head/i.test(name)) continue;

    if (HEAD_EXACT_PATTERN.test(name)) {
      exact = entry;
      break;
    }
    const excluded = HEAD_EXCLUDE_PATTERN.test(name);
    if (!excluded && HEAD_PRIMARY_PATTERN.test(name)) {
      if (!primary) primary = entry;
    } else if (!excluded) {
      if (!generic) generic = entry;
    } else if (!fallback) {
      fallback = entry;
    }
  }

  const chosen = exact ?? primary ?? generic ?? fallback;
  return chosen ? { name: chosen.name, position: [...chosen.position] } : null;
}

/**
 * Computes studio camera presets ("full" & "face") and orbit zoom bounds directly from
 * the loaded model's world bounding box and head bone position.
 *
 * - Full-body preset: keeps 6% top margin above the head and 6% bottom margin below the feet.
 * - Face preset: frames head-to-collarbone to fill 70% of viewport height around the head bone
 *   (falling back to the top 12% of the bounding box when no head bone is present).
 *
 * @param {{
 *   box?: { min: [number, number, number], max: [number, number, number] } | null,
 *   headPos?: [number, number, number] | null,
 *   fovDeg?: number,
 * }} input
 */
export function computeCameraPresetsFromBounds({ box = null, headPos = null, fovDeg = DEFAULT_STUDIO_FOV_DEG } = {}) {
  const validBox = Boolean(
    box &&
      isValidVec3(box.min) &&
      isValidVec3(box.max) &&
      box.max[1] - box.min[1] > 0.1,
  );
  const min = validBox ? box.min : [-0.25, 0, -0.15];
  const max = validBox ? box.max : [0.25, DEFAULT_CHARACTER_HEIGHT_M, 0.15];

  const height = max[1] - min[1];
  const depth = Math.max(0, max[2] - min[2]);
  const centerX = (min[0] + max[0]) * 0.5;
  const centerY = (min[1] + max[1]) * 0.5;
  const centerZ = (min[2] + max[2]) * 0.5;

  const fov = Number.isFinite(fovDeg) && fovDeg > 10 && fovDeg < 120 ? fovDeg : DEFAULT_STUDIO_FOV_DEG;
  const halfTan = Math.tan((fov * Math.PI) / 360);

  // Full-body framing: 6% top + 6% bottom margin -> 88% vertical coverage.
  const fullFill = 1 - FULL_BODY_VERTICAL_MARGIN * 2;
  const frontDepthAllowance = Math.min(depth * 0.35, height * 0.08);
  const fullDistance = height / (2 * fullFill * halfTan) + frontDepthAllowance;

  const full = {
    id: "full",
    label: "전신",
    target: [Number(centerX.toFixed(4)), Number(centerY.toFixed(4)), Number(centerZ.toFixed(4))],
    distance: Number(fullDistance.toFixed(4)),
    polar: Number((Math.PI * 0.49).toFixed(4)),
    azimuth: 0.18,
  };

  // Face framing: head bone world position (or top 12% fallback) -> crown to collarbone fills 70%.
  const crownY = max[1];
  const hasValidHead =
    isValidVec3(headPos) &&
    headPos[1] >= min[1] + height * 0.55 &&
    headPos[1] <= max[1] + height * 0.05;

  const headX = hasValidHead ? headPos[0] : centerX;
  const headY = hasValidHead ? clamp(headPos[1], min[1] + height * 0.72, crownY - height * 0.04) : crownY - height * 0.12;
  const headZ = hasValidHead ? headPos[2] : centerZ;

  // Head bone sits near skull base / upper neck (~11-13% below crown).
  // Collarbone sits ~0.65 * crown-to-head-pivot below the head pivot (~18-21% below crown total).
  const crownToHead = clamp(crownY - headY, height * 0.08, height * 0.16);
  const collarboneY = Math.max(min[1], headY - crownToHead * 0.65);
  const faceSpan = Math.max(height * 0.14, crownY - collarboneY);
  const faceTargetY = (crownY + collarboneY) * 0.5;
  // Account for face surface protruding slightly in front of head bone center (~20% of face span).
  const faceSurfaceOffset = faceSpan * 0.20;
  const faceDistance = faceSpan / (2 * FACE_VERTICAL_FILL * halfTan) + faceSurfaceOffset;

  const face = {
    id: "face",
    label: "얼굴",
    target: [Number(headX.toFixed(4)), Number(faceTargetY.toFixed(4)), Number(headZ.toFixed(4))],
    distance: Number(faceDistance.toFixed(4)),
    polar: Number((Math.PI * 0.495).toFixed(4)),
    azimuth: 0.06,
  };

  return {
    full,
    face,
    bounds: {
      minDistance: Number(Math.max(0.22, faceDistance * 0.45).toFixed(4)),
      maxDistance: Number(Math.max(fullDistance * 1.5, fullDistance + 1.0).toFixed(4)),
      minPolarAngle: Number((Math.PI * 0.20).toFixed(4)),
      maxPolarAngle: Number((Math.PI * 0.56).toFixed(4)),
    },
  };
}

/**
 * Convenience wrapper computing presets from a nominal character height when bounds are not yet loaded.
 *
 * @param {number} [heightM=1.68] Character height in metres.
 * @param {number} [fovDeg=34] Vertical FOV in degrees.
 */
export function computeCameraPresets(heightM = DEFAULT_CHARACTER_HEIGHT_M, fovDeg = DEFAULT_STUDIO_FOV_DEG) {
  const h = Number.isFinite(heightM) && heightM > 0.2 ? heightM : DEFAULT_CHARACTER_HEIGHT_M;
  return computeCameraPresetsFromBounds({
    box: { min: [-0.25, 0, -0.15], max: [0.25, h, 0.15] },
    headPos: null,
    fovDeg,
  });
}

/**
 * Toggles between full-body and face presets (used on canvas double-click).
 *
 * @param {"full" | "face"} currentPreset
 * @returns {"full" | "face"}
 */
export function toggleCameraPreset(currentPreset) {
  return currentPreset === "face" ? "full" : "face";
}

/**
 * Smoothly interpolates camera position and look-at target between two states.
 *
 * @param {{ position: [number, number, number], target: [number, number, number] }} from
 * @param {{ position: [number, number, number], target: [number, number, number] }} to
 * @param {number} progress Raw progress in [0, 1].
 * @param {{ reducedMotion?: boolean }} [options]
 * @returns {{ position: [number, number, number], target: [number, number, number], done: boolean }}
 */
export function interpolateCameraState(from, to, progress, { reducedMotion = false } = {}) {
  const clamped = clamp(Number.isFinite(progress) ? progress : 0, 0, 1);
  const k = reducedMotion || clamped >= 1 ? 1 : easeOutCubic(clamped);
  // At k = 1 return the target exactly (a + (b - a) * 1 can differ from b in the last bit).
  const lerp = (a, b) => (k >= 1 ? b : a + (b - a) * k);
  return {
    position: [
      lerp(from.position[0], to.position[0]),
      lerp(from.position[1], to.position[1]),
      lerp(from.position[2], to.position[2]),
    ],
    target: [
      lerp(from.target[0], to.target[0]),
      lerp(from.target[1], to.target[1]),
      lerp(from.target[2], to.target[2]),
    ],
    done: k >= 1,
  };
}

/**
 * Computes transition duration in seconds (0 when reduced motion is preferred).
 *
 * @param {boolean} reducedMotion
 * @returns {number}
 */
export function cameraTransitionDuration(reducedMotion) {
  return reducedMotion ? 0 : CAMERA_TRANSITION_SECONDS;
}

/**
 * Matches declared animation definitions against clip names actually present in a loaded GLB.
 * Clips missing from the GLB are omitted so the UI never displays dead buttons.
 *
 * @param {Array<{ id: string, label: string }>} declared
 * @param {string[]} clipNames
 * @returns {Array<{ id: string, label: string, clipName: string }>}
 */
export function resolveAvailableAnimations(declared, clipNames) {
  if (!Array.isArray(declared) || !Array.isArray(clipNames) || clipNames.length === 0) {
    return [];
  }
  const exactSet = new Set(clipNames.filter((name) => typeof name === "string"));
  const lowerMap = new Map();
  for (const name of exactSet) {
    const key = name.toLowerCase();
    if (!lowerMap.has(key)) lowerMap.set(key, name);
  }

  const resolved = [];
  for (const entry of declared) {
    if (!entry || typeof entry.id !== "string" || !entry.id) continue;
    let matched = null;
    if (exactSet.has(entry.id)) {
      matched = entry.id;
    } else {
      matched = lowerMap.get(entry.id.toLowerCase()) ?? null;
    }
    if (matched) {
      resolved.push({
        id: entry.id,
        label: entry.label || entry.id,
        clipName: matched,
      });
    }
  }
  return resolved;
}

/**
 * Picks the starting animation id ("idle" when available, otherwise the first available clip, or null).
 *
 * @param {Array<{ id: string }>} available
 * @param {string} [preferredId="idle"]
 * @returns {string | null}
 */
export function pickInitialAnimationId(available, preferredId = "idle") {
  if (!Array.isArray(available) || available.length === 0) return null;
  const preferred = available.find((entry) => entry.id === preferredId);
  return preferred ? preferred.id : available[0].id;
}

/**
 * Determines whether showroom turntable auto-rotation should run.
 *
 * @param {{ reducedMotion?: boolean, userInteracted?: boolean, manualOverride?: boolean | null }} state
 * @returns {boolean}
 */
export function shouldAutoRotate({ reducedMotion = false, userInteracted = false, manualOverride = null } = {}) {
  if (reducedMotion) return false;
  if (typeof manualOverride === "boolean") return manualOverride;
  return !userInteracted;
}

/**
 * Classifies a character viewer startup/load error into a user-facing error kind.
 *
 * @param {unknown} error
 * @returns {"missing" | "webgl" | "asset"}
 */
export function classifyCharacterLoadError(error) {
  const status = error?.status ?? error?.response?.status;
  if (status === 404) return "missing";
  const text = String(error?.message ?? error ?? "");
  if (/\b404\b|not\s*found/i.test(text)) return "missing";
  if (/webgl|webgpu|adapter|context|backend/i.test(text) && !/fetch|load|http/i.test(text)) return "webgl";
  return "asset";
}

/**
 * Formats download or shader-compilation progress for the character loading overlay.
 *
 * @param {{ percent?: number | null, loaded?: number, total?: number, label?: string, detail?: string } | null | undefined} progress
 * @returns {{ percent: number | null, label: string, detail: string }}
 */
export function formatLoadProgress(progress) {
  const label = progress?.label || "캐릭터 모델 불러오는 중";
  const loaded = Number.isFinite(progress?.loaded) ? Math.max(0, progress.loaded) : 0;
  const total = Number.isFinite(progress?.total) ? Math.max(0, progress.total) : 0;
  const explicitDetail = typeof progress?.detail === "string" ? progress.detail : null;
  const toMb = (bytes) => `${(bytes / (1024 * 1024)).toFixed(1)} MB`;

  if (total > 0) {
    const percent = clamp(Math.round((loaded / total) * 100), 0, 100);
    return { percent, label, detail: explicitDetail ?? `${toMb(loaded)} / ${toMb(total)}` };
  }
  if (Number.isFinite(progress?.percent) && progress.percent > 0) {
    const percent = clamp(Math.round(progress.percent), 0, 100);
    return { percent, label, detail: explicitDetail ?? (loaded > 0 ? `${toMb(loaded)} 받음` : "") };
  }
  return {
    percent: null,
    label,
    detail: explicitDetail ?? (loaded > 0 ? `${toMb(loaded)} 받음` : "스튜디오 준비 중"),
  };
}
