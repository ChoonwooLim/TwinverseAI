import { describe, expect, it } from "vitest";
import {
  CAMERA_TRANSITION_SECONDS,
  DEFAULT_STUDIO_FOV_DEG,
  FACE_VERTICAL_FILL,
  FULL_BODY_VERTICAL_MARGIN,
  cameraPositionFromSpherical,
  cameraTransitionDuration,
  classifyCharacterLoadError,
  computeCameraPresets,
  computeCameraPresetsFromBounds,
  formatLoadProgress,
  getCharacterCardPath,
  interpolateCameraState,
  pickInitialAnimationId,
  resolveAvailableAnimations,
  resolveCharacterRoute,
  selectHeadBone,
  shouldAutoRotate,
  shouldForceWebGL,
  toggleCameraPreset,
} from "./characterViewerLogic";

describe("character route resolution", () => {
  it("routes character presets with a 3D model to the viewer", () => {
    expect(resolveCharacterRoute({ id: "crypworld-guide-jia", model: { file: "guide.glb" } })).toBe("viewer");
  });

  it("routes character presets without a model but with detail to PresetDetailPage", () => {
    expect(resolveCharacterRoute({ id: "legacy-mascot", detail: { lead: "소개" } })).toBe("detail");
    expect(resolveCharacterRoute({ id: "empty-model", model: { file: "" }, detail: { lead: "소개" } })).toBe("detail");
  });

  it("returns not-found for missing or incomplete presets", () => {
    expect(resolveCharacterRoute(undefined)).toBe("not-found");
    expect(resolveCharacterRoute(null)).toBe("not-found");
    expect(resolveCharacterRoute({ id: "plain-card" })).toBe("not-found");
  });

  it("builds category card paths for model and detail presets", () => {
    expect(getCharacterCardPath("character", { id: "crypworld-guide-jia", model: { file: "guide.glb" } })).toBe(
      "/product/character/crypworld-guide-jia",
    );
    expect(getCharacterCardPath("character", { id: "mascot", detail: { lead: "x" } })).toBe(
      "/product/character/mascot",
    );
    expect(getCharacterCardPath("character", { id: "plain" })).toBeNull();
  });
});

describe("WebGL2 force query option (?gl=1)", () => {
  it("enables forceWebGL only when ?gl=1 or ?gl=true is present", () => {
    expect(shouldForceWebGL("?gl=1")).toBe(true);
    expect(shouldForceWebGL("?foo=bar&gl=1")).toBe(true);
    expect(shouldForceWebGL("?gl=true")).toBe(true);
    expect(shouldForceWebGL("?gl=0")).toBe(false);
    expect(shouldForceWebGL("?capture=1")).toBe(false);
    expect(shouldForceWebGL("")).toBe(false);
    expect(shouldForceWebGL(undefined)).toBe(false);
  });
});

describe("head bone selection", () => {
  const box = { min: [-0.3, 0, -0.2], max: [0.3, 1.66, 0.2] };

  it("prefers the main head bone over MetaHuman facial sub-bones", () => {
    const bones = [
      { name: "FACIAL_C_Forehead", position: [0, 1.59, 0.08] },
      { name: "FACIAL_L_ForeheadOut", position: [-0.04, 1.58, 0.07] },
      { name: "neck_01", position: [0, 1.38, 0] },
      { name: "head", position: [0.01, 1.47, 0.02] },
      { name: "head_end", position: [0, 1.66, 0] },
    ];
    expect(selectHeadBone(bones, box)).toEqual({ name: "head", position: [0.01, 1.47, 0.02] });
  });

  it("handles prefixed rig names like mixamorig:Head and ignores bones outside upper body", () => {
    const bones = [
      { name: "head_prop_floor", position: [0, 0.1, 0] },
      { name: "mixamorig:Head", position: [0, 1.46, 0] },
    ];
    expect(selectHeadBone(bones, box)).toEqual({ name: "mixamorig:Head", position: [0, 1.46, 0] });
  });

  it("returns null when no head bone exists so callers fall back to top 12%", () => {
    expect(selectHeadBone([{ name: "pelvis", position: [0, 0.9, 0] }], box)).toBeNull();
    expect(selectHeadBone([], box)).toBeNull();
  });
});

describe("camera presets and interpolation", () => {
  it("computes full-body (6% margins) and face (70% head-to-collarbone fill) presets from bounds and head bone", () => {
    const box = { min: [-0.28, 0, -0.18], max: [0.28, 1.66, 0.18] };
    const headPos = [0.01, 1.46, 0.02];
    const presets = computeCameraPresetsFromBounds({ box, headPos, fovDeg: DEFAULT_STUDIO_FOV_DEG });

    const halfTan = Math.tan((DEFAULT_STUDIO_FOV_DEG * Math.PI) / 360);
    // Full-body targets exact vertical midpoint and leaves >= 6% margin top & bottom.
    expect(presets.full.target[1]).toBeCloseTo(0.83, 3);
    const fullVisibleH = 2 * presets.full.distance * halfTan;
    expect(1.66 / fullVisibleH).toBeLessThanOrEqual(1 - FULL_BODY_VERTICAL_MARGIN * 2 + 0.001);

    // Face preset centers on the head bone X/Z, aims between crown and collarbone, and zooms in tightly.
    expect(presets.face.target[0]).toBeCloseTo(0.01, 3);
    expect(presets.face.target[2]).toBeCloseTo(0.02, 3);
    expect(presets.face.target[1]).toBeGreaterThan(1.4);
    expect(presets.face.target[1]).toBeLessThan(1.66);
    expect(presets.face.distance).toBeLessThan(presets.full.distance * 0.35);

    const crownToHead = 1.66 - 1.46;
    const faceSpan = 1.66 - (1.46 - crownToHead * 0.65);
    const faceVisibleAtSurface = 2 * (presets.face.distance - faceSpan * 0.20) * halfTan;
    expect(faceSpan / faceVisibleAtSurface).toBeCloseTo(FACE_VERTICAL_FILL, 2);

    // Zoom bounds encompass both presets.
    expect(presets.bounds.minDistance).toBeLessThan(presets.face.distance);
    expect(presets.full.distance).toBeLessThan(presets.bounds.maxDistance);
  });

  it("falls back to top 12% of bounding box when no head bone is given", () => {
    const box = { min: [-0.25, 0, -0.15], max: [0.25, 1.70, 0.15] };
    const withoutBone = computeCameraPresetsFromBounds({ box, headPos: null });
    const withTop12 = computeCameraPresetsFromBounds({ box, headPos: [0, 1.70 * 0.88, 0] });
    expect(withoutBone.face).toEqual(withTop12.face);
  });

  it("computes valid presets via height-only convenience wrapper", () => {
    const presets = computeCameraPresets(1.68);
    expect(presets.full.target[1]).toBeLessThan(presets.face.target[1]);
    expect(presets.face.distance).toBeLessThan(presets.full.distance);
    expect(presets.bounds.minDistance).toBeLessThan(presets.face.distance);
    expect(presets.full.distance).toBeLessThan(presets.bounds.maxDistance);
    expect(computeCameraPresets(Number.NaN)).toEqual(presets);
  });

  it("toggles cleanly between full and face presets", () => {
    expect(toggleCameraPreset("full")).toBe("face");
    expect(toggleCameraPreset("face")).toBe("full");
  });

  it("interpolates camera position and target smoothly with ease-out", () => {
    const presets = computeCameraPresets(1.68);
    const from = { position: cameraPositionFromSpherical(presets.full), target: presets.full.target };
    const to = { position: cameraPositionFromSpherical(presets.face), target: presets.face.target };

    const start = interpolateCameraState(from, to, 0);
    expect(start.position).toEqual(from.position);
    expect(start.target).toEqual(from.target);
    expect(start.done).toBe(false);

    const mid = interpolateCameraState(from, to, 0.5);
    expect(mid.done).toBe(false);
    // Ease-out cubic at t=0.5 is 0.875, so target Y is closer to face than midpoint.
    expect(mid.target[1]).toBeGreaterThan((from.target[1] + to.target[1]) / 2);
    expect(mid.target[1]).toBeLessThan(to.target[1]);

    const end = interpolateCameraState(from, to, 1);
    expect(end.position).toEqual(to.position);
    expect(end.target).toEqual(to.target);
    expect(end.done).toBe(true);
  });

  it("snaps immediately when prefers-reduced-motion is enabled", () => {
    const from = { position: [0, 1, 3], target: [0, 0.8, 0] };
    const to = { position: [0, 1.5, 1], target: [0, 1.45, 0] };
    const snapped = interpolateCameraState(from, to, 0.1, { reducedMotion: true });
    expect(snapped.position).toEqual(to.position);
    expect(snapped.target).toEqual(to.target);
    expect(snapped.done).toBe(true);
    expect(cameraTransitionDuration(true)).toBe(0);
    expect(cameraTransitionDuration(false)).toBe(CAMERA_TRANSITION_SECONDS);
  });
});

describe("animation matching and hiding missing clips", () => {
  const declared = [
    { id: "idle", label: "대기" },
    { id: "greet", label: "인사" },
    { id: "listen", label: "듣기" },
    { id: "walk", label: "걷기" },
  ];

  it("keeps only animations present in the GLB and hides missing ones", () => {
    const available = resolveAvailableAnimations(declared, ["idle", "Walk"]);
    expect(available).toEqual([
      { id: "idle", label: "대기", clipName: "idle" },
      { id: "walk", label: "걷기", clipName: "Walk" },
    ]);
  });

  it("prefers exact clip name matches over case-insensitive ones", () => {
    const available = resolveAvailableAnimations(declared, ["Idle", "idle", "GREET"]);
    expect(available).toEqual([
      { id: "idle", label: "대기", clipName: "idle" },
      { id: "greet", label: "인사", clipName: "GREET" },
    ]);
  });

  it("returns an empty list when the GLB carries no matching clips", () => {
    expect(resolveAvailableAnimations(declared, ["T-Pose", "dance"])).toEqual([]);
    expect(resolveAvailableAnimations(declared, [])).toEqual([]);
  });

  it("picks idle as default animation, or falls back to the first available clip", () => {
    expect(pickInitialAnimationId([{ id: "greet" }, { id: "idle" }])).toBe("idle");
    expect(pickInitialAnimationId([{ id: "greet" }, { id: "walk" }])).toBe("greet");
    expect(pickInitialAnimationId([])).toBeNull();
  });
});

describe("auto-rotate policy", () => {
  it("runs slow auto-rotate initially and stops on user interaction or reduced motion", () => {
    expect(shouldAutoRotate({ reducedMotion: false, userInteracted: false })).toBe(true);
    expect(shouldAutoRotate({ reducedMotion: false, userInteracted: true })).toBe(false);
    expect(shouldAutoRotate({ reducedMotion: true, userInteracted: false })).toBe(false);
    expect(shouldAutoRotate({ reducedMotion: true, manualOverride: true })).toBe(false);
    expect(shouldAutoRotate({ reducedMotion: false, userInteracted: true, manualOverride: true })).toBe(true);
  });
});

describe("load error classification and progress formatting", () => {
  it("classifies 404, WebGL, and generic asset errors cleanly", () => {
    expect(classifyCharacterLoadError(new Error('fetch for "/uploads/presets/x/guide.glb" responded with 404: Not Found'))).toBe("missing");
    expect(classifyCharacterLoadError({ status: 404 })).toBe("missing");
    expect(classifyCharacterLoadError(new Error("WebGL2 context creation failed"))).toBe("webgl");
    expect(classifyCharacterLoadError(new Error("NetworkError when attempting to fetch resource"))).toBe("asset");
  });

  it("formats byte progress and shader compilation detail messages cleanly", () => {
    expect(formatLoadProgress({ loaded: 5 * 1024 * 1024, total: 10 * 1024 * 1024, label: "모델 로드" })).toEqual({
      percent: 50,
      label: "모델 로드",
      detail: "5.0 MB / 10.0 MB",
    });
    expect(formatLoadProgress({ percent: null, label: "셰이더 준비 중", detail: "그래픽 파이프라인 구성 중" })).toEqual({
      percent: null,
      label: "셰이더 준비 중",
      detail: "그래픽 파이프라인 구성 중",
    });
    expect(formatLoadProgress({ percent: 60, label: "셰이더 준비 중", detail: "6 / 10" })).toEqual({
      percent: 60,
      label: "셰이더 준비 중",
      detail: "6 / 10",
    });
    expect(formatLoadProgress({ loaded: 2 * 1024 * 1024, total: 0 })).toEqual({
      percent: null,
      label: "캐릭터 모델 불러오는 중",
      detail: "2.0 MB 받음",
    });
    expect(formatLoadProgress(null)).toEqual({
      percent: null,
      label: "캐릭터 모델 불러오는 중",
      detail: "스튜디오 준비 중",
    });
  });
});
