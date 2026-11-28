/**
 * Pure logic for the real-time 3D character viewer (no three.js or DOM required).
 * Handles route resolution, camera preset computation & smooth interpolation,
 * animation matching/hiding, auto-rotate policy, progress & error classification.
 */

export const CAMERA_TRANSITION_SECONDS = 0.65;
export const ANIMATION_CROSSFADE_SECONDS = 0.35;
export const DEFAULT_CHARACTER_HEIGHT_M = 1.68;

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

/**
 * Computes studio camera presets ("full" & "face") and orbit zoom bounds scaled to character height.
 * Designed for a 34-degree portrait lens so proportions stay flattering.
 *
 * @param {number} [heightM=1.68] Character height in metres.
 */
export function computeCameraPresets(heightM = DEFAULT_CHARACTER_HEIGHT_M) {
  const h = Number.isFinite(heightM) && heightM > 0.2 ? heightM : DEFAULT_CHARACTER_HEIGHT_M;
  const full = {
    id: "full",
    label: "전신",
    target: [0, Number((h * 0.50).toFixed(4)), 0],
    distance: Number((h * 1.98).toFixed(4)),
    polar: Number((Math.PI * 0.47).toFixed(4)),
    azimuth: 0.22,
  };
  const face = {
    id: "face",
    label: "얼굴",
    target: [0, Number((h * 0.86).toFixed(4)), 0],
    distance: Number((h * 0.56).toFixed(4)),
    polar: Number((Math.PI * 0.48).toFixed(4)),
    azimuth: 0.08,
  };
  return {
    full,
    face,
    bounds: {
      minDistance: Number((h * 0.40).toFixed(4)),
      maxDistance: Number((h * 2.65).toFixed(4)),
      minPolarAngle: Number((Math.PI * 0.20).toFixed(4)),
      maxPolarAngle: Number((Math.PI * 0.56).toFixed(4)),
    },
  };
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
 * Formats download progress for the character loading overlay.
 *
 * @param {{ percent?: number, loaded?: number, total?: number, label?: string } | null | undefined} progress
 * @returns {{ percent: number | null, label: string, detail: string }}
 */
export function formatLoadProgress(progress) {
  const label = progress?.label || "캐릭터 모델 불러오는 중";
  const loaded = Number.isFinite(progress?.loaded) ? Math.max(0, progress.loaded) : 0;
  const total = Number.isFinite(progress?.total) ? Math.max(0, progress.total) : 0;
  const toMb = (bytes) => `${(bytes / (1024 * 1024)).toFixed(1)} MB`;

  if (total > 0) {
    const percent = clamp(Math.round((loaded / total) * 100), 0, 100);
    return { percent, label, detail: `${toMb(loaded)} / ${toMb(total)}` };
  }
  if (Number.isFinite(progress?.percent) && progress.percent > 0) {
    const percent = clamp(Math.round(progress.percent), 0, 100);
    return { percent, label, detail: loaded > 0 ? `${toMb(loaded)} 받음` : "" };
  }
  return { percent: null, label, detail: loaded > 0 ? `${toMb(loaded)} 받음` : "스튜디오 준비 중" };
}
