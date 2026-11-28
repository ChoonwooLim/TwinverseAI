import { describe, expect, it } from "vitest";
import {
  ANIMATION_GROUP_LABELS,
  FRONT_ORBIT_COMMAND,
  MSG_STREAM_ENDED,
  MSG_STREAM_FALLBACK_ERROR,
  MSG_STREAM_FULL,
  MSG_STREAM_UE_ERROR,
  buildAnimationGroups,
  computeStreamResolution,
  createCatalogState,
  createInitialShowroomState,
  describePrepareStage,
  filterAnimations,
  findAnimationById,
  formatAnimationName,
  formatDuration,
  formatFileSize,
  formatGroupLabel,
  mergeCatalogChunk,
  parsePlayerUrl,
  resolveCharacterRoute,
  routeBoundaryKey,
  sanitizeErrorMessage,
  showroomReducer,
  stepAnimation,
} from "./characterShowroomLogic";

describe("resolveCharacterRoute", () => {
  it("routes character presets with showroom config to viewer", () => {
    expect(resolveCharacterRoute({ id: "crypworld-guide-jia", showroom: { app: "mhshowroom", id: "jia" } })).toBe(
      "viewer",
    );
  });

  it("falls back to detail when detail exists without showroom", () => {
    expect(resolveCharacterRoute({ id: "legacy", detail: { lead: "소개" } })).toBe("detail");
    expect(resolveCharacterRoute({ id: "bad", showroom: { app: "", id: "jia" }, detail: { lead: "x" } })).toBe(
      "detail",
    );
  });

  it("returns not-found for missing or incomplete presets", () => {
    expect(resolveCharacterRoute(null)).toBe("not-found");
    expect(resolveCharacterRoute(undefined)).toBe("not-found");
    expect(resolveCharacterRoute({ id: "plain" })).toBe("not-found");
  });
});

describe("parsePlayerUrl", () => {
  it("extracts wss signalling URL and StreamerId from https player_url", () => {
    expect(parsePlayerUrl("https://ps2.twinverse.org/?StreamerId=session_0123456789ab")).toEqual({
      signallingUrl: "wss://ps2.twinverse.org",
      streamerId: "session_0123456789ab",
    });
    expect(parsePlayerUrl("https://ps2.twinverse.org?StreamerId=session_abcdef012345")).toEqual({
      signallingUrl: "wss://ps2.twinverse.org",
      streamerId: "session_abcdef012345",
    });
  });

  it("supports http -> ws, custom ports, subpaths, and lowercase streamerId", () => {
    expect(parsePlayerUrl("http://localhost:8080/signal/?streamerId=dev_1")).toEqual({
      signallingUrl: "ws://localhost:8080/signal",
      streamerId: "dev_1",
    });
  });

  it("returns null for invalid, non-http, or missing StreamerId URLs", () => {
    expect(parsePlayerUrl("")).toBeNull();
    expect(parsePlayerUrl(null)).toBeNull();
    expect(parsePlayerUrl("javascript:alert(1)")).toBeNull();
    expect(parsePlayerUrl("https://ps2.twinverse.org/")).toBeNull();
    expect(parsePlayerUrl("https://ps2.twinverse.org/?StreamerId=   ")).toBeNull();
  });
});

describe("animation formatting and group translation", () => {
  it("maps known UE groups to Korean and preserves unknown group names", () => {
    expect(ANIMATION_GROUP_LABELS.Talk).toBe("대화·대기");
    expect(formatGroupLabel("Talk")).toBe("대화·대기");
    expect(formatGroupLabel("Locomotion")).toBe("걷기·달리기");
    expect(formatGroupLabel("Pistol")).toBe("권총 자세");
    expect(formatGroupLabel("Rifle")).toBe("소총 자세");
    expect(formatGroupLabel("Flight")).toBe("비행");
    expect(formatGroupLabel("Mocap")).toBe("모션 캡처");
    expect(formatGroupLabel("Saipan")).toBe("사이판 세트");
    expect(formatGroupLabel("Crowd")).toBe("군중");
    expect(formatGroupLabel("Sit")).toBe("앉기");
    expect(formatGroupLabel("Face")).toBe("얼굴");
    expect(formatGroupLabel("Etc")).toBe("기타");
    expect(formatGroupLabel("DanceSpecial")).toBe("DanceSpecial");
    expect(formatGroupLabel("")).toBe("기타");
  });

  it("strips RTG_, A_, MF_, MM_ prefixes and replaces underscores with spaces", () => {
    expect(formatAnimationName("RTG_Talk_Greeting_01")).toBe("Talk Greeting 01");
    expect(formatAnimationName("A_Walk_Fwd_Loop")).toBe("Walk Fwd Loop");
    expect(formatAnimationName("MF_Idle_Relaxed")).toBe("Idle Relaxed");
    expect(formatAnimationName("MM_Run_Start")).toBe("Run Start");
    expect(formatAnimationName("RTG_MM_Jog_Fwd")).toBe("Jog Fwd");
    expect(formatAnimationName("", "/Game/Anims/RTG_Wave_Hello.RTG_Wave_Hello")).toBe("Wave Hello");
  });

  it("formats durations and file sizes cleanly", () => {
    expect(formatDuration(3.45)).toBe("3.5초");
    expect(formatDuration(75)).toBe("1분 15초");
    expect(formatDuration(0)).toBe("");
    expect(formatFileSize(1024 ** 3 * 1.25)).toBe("1.25 GB");
    expect(formatFileSize(1024 ** 2 * 640)).toBe("640 MB");
    expect(formatFileSize(1024 ** 2 * 12.5)).toBe("12.5 MB");
  });
});

describe("catalog chunk assembly (out-of-order, duplicate, missing)", () => {
  it("assembles out-of-order chunks and deduplicates repeated parts and animation IDs", () => {
    let state = createCatalogState();
    // Chunk 2 arrives first (0-indexed: 0, 1, 2).
    state = mergeCatalogChunk(state, {
      type: "showroom_catalog",
      part: 2,
      parts: 3,
      animations: [
        { id: "/Game/A/RTG_Sit_01", name: "RTG_Sit_01", group: "Sit", seconds: 4.0 },
        { id: "/Game/A/RTG_Walk_01", name: "RTG_Walk_01", group: "Locomotion", seconds: 2.2 }, // dup of part 0
      ],
    });
    expect(state.complete).toBe(false);
    expect(state.missingParts).toEqual([0, 1]);

    // Chunk 0 arrives next with characters and groups metadata.
    state = mergeCatalogChunk(state, {
      type: "showroom_catalog",
      characters: [{ id: "jia", name: "지아", color: "#e11d48" }],
      groups: [
        { name: "Talk", count: 1 },
        { name: "Locomotion", count: 1 },
        { name: "Sit", count: 1 },
      ],
      part: 0,
      parts: 3,
      animations: [{ id: "/Game/A/RTG_Walk_01", name: "RTG_Walk_01", group: "Locomotion", seconds: 2.2 }],
    });
    expect(state.complete).toBe(false);
    expect(state.missingParts).toEqual([1]);

    // Duplicate delivery of chunk 0 should not duplicate animations or falsely complete.
    state = mergeCatalogChunk(state, {
      type: "showroom_catalog",
      part: 0,
      parts: 3,
      animations: [{ id: "/Game/A/RTG_Walk_01", name: "RTG_Walk_01", group: "Locomotion", seconds: 2.2 }],
    });
    expect(state.complete).toBe(false);
    expect(state.missingParts).toEqual([1]);

    // Final missing chunk 1 arrives -> complete, ordered by part 0 -> 1 -> 2, no duplicate IDs.
    state = mergeCatalogChunk(state, {
      type: "showroom_catalog",
      part: 1,
      parts: 3,
      animations: [{ id: "/Game/A/A_Talk_Hi", name: "A_Talk_Hi", group: "Talk", seconds: 3.1 }],
    });
    expect(state.complete).toBe(true);
    expect(state.missingParts).toEqual([]);
    expect(state.animations.map((a) => a.id)).toEqual([
      "/Game/A/RTG_Walk_01",
      "/Game/A/A_Talk_Hi",
      "/Game/A/RTG_Sit_01",
    ]);
    expect(state.animations.map((a) => a.displayName)).toEqual(["Walk 01", "Talk Hi", "Sit 01"]);
    expect(state.characters).toHaveLength(1);
  });

  it("supports 1-indexed part numbering and tracks missing parts accurately", () => {
    let state = createCatalogState();
    state = mergeCatalogChunk(state, {
      part: 2,
      parts: 2,
      animations: [{ id: "/Game/2", name: "MF_Second", group: "Face", seconds: 1.5 }],
    });
    expect(state.complete).toBe(false);
    expect(state.missingParts).toEqual([1]);

    state = mergeCatalogChunk(state, {
      part: 1,
      parts: 2,
      animations: [{ id: "/Game/1", name: "MF_First", group: "Face", seconds: 1.2 }],
    });
    expect(state.complete).toBe(true);
    expect(state.missingParts).toEqual([]);
    expect(state.animations.map((a) => a.id)).toEqual(["/Game/1", "/Game/2"]);
  });
});

describe("animation group filtering, search, and prev/next stepping", () => {
  const catalog = mergeCatalogChunk(createCatalogState(), {
    part: 0,
    parts: 1,
    groups: [
      { name: "Talk", count: 2 },
      { name: "Locomotion", count: 1 },
    ],
    animations: [
      { id: "1", name: "RTG_Talk_Smile", group: "Talk", seconds: 3 },
      { id: "2", name: "A_Talk_Bow", group: "Talk", seconds: 2.5 },
      { id: "3", name: "MM_Walk_Fwd", group: "Locomotion", seconds: 1.8 },
    ],
  });

  it("builds group tabs with Korean labels and counts", () => {
    expect(buildAnimationGroups(catalog.animations, catalog.declaredGroups)).toEqual([
      { key: "ALL", label: "전체", count: 3 },
      { key: "Talk", label: "대화·대기", count: 2 },
      { key: "Locomotion", label: "걷기·달리기", count: 1 },
    ]);
  });

  it("filters by group and multi-token search across English and Korean labels", () => {
    expect(filterAnimations(catalog.animations, { group: "Talk" }).map((a) => a.id)).toEqual(["1", "2"]);
    expect(filterAnimations(catalog.animations, { group: "ALL", query: "walk fwd" }).map((a) => a.id)).toEqual(["3"]);
    expect(filterAnimations(catalog.animations, { group: "ALL", query: "대화 bow" }).map((a) => a.id)).toEqual(["2"]);
    expect(filterAnimations(catalog.animations, { group: "Locomotion", query: "smile" })).toEqual([]);
  });

  it("steps cleanly to previous and next animations with wrap-around", () => {
    expect(stepAnimation(catalog.animations, null, 1)?.id).toBe("1");
    expect(stepAnimation(catalog.animations, null, -1)?.id).toBe("3");
    expect(stepAnimation(catalog.animations, "1", 1)?.id).toBe("2");
    expect(stepAnimation(catalog.animations, "3", 1)?.id).toBe("1");
    expect(stepAnimation(catalog.animations, "1", -1)?.id).toBe("3");
  });
});

describe("showroom state machine and error sanitization", () => {
  it("transitions cleanly through idle -> preparing -> playing -> character switch -> ended", () => {
    let s = createInitialShowroomState("jia");
    expect(s.phase).toBe("idle");

    s = showroomReducer(s, { type: "START" });
    expect(s.phase).toBe("preparing");
    expect(s.prepareStage).toBe("spawning");
    expect(describePrepareStage(s.prepareStage, 0).label).toBe("세션 만드는 중");

    s = showroomReducer(s, { type: "SESSION_SPAWNED", status: "starting" });
    expect(s.prepareStage).toBe("starting");
    expect(describePrepareStage(s.prepareStage, 10).label).toBe("언리얼 시작 중");

    s = showroomReducer(s, { type: "SESSION_RUNNING" });
    expect(s.prepareStage).toBe("connecting");
    expect(describePrepareStage(s.prepareStage, 15).label).toBe("영상 연결 중");

    s = showroomReducer(s, { type: "WEBRTC_CONNECTED" });
    expect(s.prepareStage).toBe("loading_character");
    expect(describePrepareStage(s.prepareStage, 20).label).toBe("캐릭터 불러오는 중");

    s = showroomReducer(s, { type: "VIDEO_READY" });
    expect(s.phase).toBe("playing");

    // Character switch keeps session in playing phase with switching indicator.
    s = showroomReducer(s, { type: "SELECT_CHARACTER", id: "luna" });
    expect(s.phase).toBe("playing");
    expect(s.activeCharacterId).toBe("luna");
    expect(s.characterSwitching).toBe(true);

    s = showroomReducer(s, {
      type: "UE_STATE",
      payload: {
        character: "luna",
        status: "ready",
        animation: "/Game/A/Idle",
        view: "face",
        autorotate: false,
        paused: false,
        rate: 1.5,
      },
    });
    expect(s.characterSwitching).toBe(false);
    expect(s.view).toBe("face");
    expect(s.autorotate).toBe(false);
    expect(s.rate).toBe(1.5);
    expect(s.activeAnimationId).toBe("/Game/A/Idle");

    // Session end transitions to ended with Korean guidance.
    s = showroomReducer(s, { type: "END_SESSION", message: "WebRTC disconnected" });
    expect(s.phase).toBe("ended");
    expect(s.errorMessage).toBe(MSG_STREAM_ENDED);
  });

  it("never exposes raw English error messages in error/full/UE error states", () => {
    expect(sanitizeErrorMessage("ICE connection failed")).toBe(MSG_STREAM_FALLBACK_ERROR);
    expect(sanitizeErrorMessage("TypeError: Failed to fetch")).toBe(MSG_STREAM_FALLBACK_ERROR);
    expect(sanitizeErrorMessage("네트워크 연결이 불안정합니다.")).toBe("네트워크 연결이 불안정합니다.");

    let s = createInitialShowroomState("jia");
    s = showroomReducer(s, { type: "FAIL_FULL", message: "Maximum instances reached (3)" });
    expect(s.phase).toBe("full");
    expect(s.errorMessage).toBe(MSG_STREAM_FULL);

    s = showroomReducer(s, { type: "UE_ERROR", message: "Asset failed to load" });
    expect(s.bannerNotice).toBe(MSG_STREAM_UE_ERROR);
  });

  it("preserves playing session, catalog, and controls when switching characters", () => {
    let s = createInitialShowroomState("jia");
    s = showroomReducer(s, { type: "START" });
    s = showroomReducer(s, { type: "VIDEO_READY" });
    s = showroomReducer(s, {
      type: "UE_CATALOG",
      chunk: {
        part: 0,
        parts: 1,
        animations: [{ id: "/Game/A/RTG_Talk_Hi", name: "RTG_Talk_Hi", group: "Talk", seconds: 2.5 }],
      },
    });
    s = showroomReducer(s, { type: "SET_VIEW", view: "face" });
    s = showroomReducer(s, { type: "SET_ANIMATION", id: "/Game/A/RTG_Talk_Hi" });

    // Switching to Luna keeps phase="playing" and catalog intact without resetting to idle.
    s = showroomReducer(s, { type: "SELECT_CHARACTER", id: "luna" });
    expect(s.phase).toBe("playing");
    expect(s.activeCharacterId).toBe("luna");
    expect(s.characterSwitching).toBe(true);
    expect(s.catalog.animations).toHaveLength(1);
    expect(s.view).toBe("face");

    s = showroomReducer(s, {
      type: "UE_STATE",
      payload: { character: "luna", status: "ready", animation: "/Game/A/RTG_Talk_Hi" },
    });
    expect(s.phase).toBe("playing");
    expect(s.characterSwitching).toBe(false);
    expect(findAnimationById(s.catalog, s.activeAnimationId)?.displayName).toBe("Talk Hi");
    expect(FRONT_ORBIT_COMMAND).toEqual({ type: "showroom_orbit", yaw: 0, pitch: 0 });
  });
});

describe("routeBoundaryKey", () => {
  it("keeps character showroom routes on one stable key so switching guides never unmounts the stream", () => {
    const jiaKey = routeBoundaryKey("/product/character/crypworld-guide-jia");
    const lunaKey = routeBoundaryKey("/product/character/crypworld-guide-luna");
    expect(jiaKey).toBe(lunaKey);
    expect(jiaKey).toBe("/product/character/:presetId");
  });

  it("preserves per-path keys for all other routes", () => {
    expect(routeBoundaryKey("/product/character")).toBe("/product/character");
    expect(routeBoundaryKey("/product/3d-space/masbate-shipyard")).toBe("/product/3d-space/masbate-shipyard");
    expect(routeBoundaryKey("/")).toBe("/");
  });
});

describe("computeStreamResolution", () => {
  it("upscales small viewports proportionally so the short side is at least 720px and even", () => {
    const res = computeStreamResolution(320, 566, 1);
    expect(res).toEqual({ width: 720, height: 1274 });
    expect(res.width % 2).toBe(0);
    expect(res.height % 2).toBe(0);
    expect(res.width / res.height).toBeCloseTo(320 / 566, 2);
  });

  it("multiplies by devicePixelRatio and caps the long side at 1920px while preserving aspect ratio", () => {
    expect(computeStreamResolution(1200, 800, 2)).toEqual({ width: 1920, height: 1280 });
    expect(computeStreamResolution(800, 600, 1.5)).toEqual({ width: 1200, height: 900 });
    expect(computeStreamResolution(500, 900, 2)).toEqual({ width: 1000, height: 1800 });
  });

  it("respects the 1920px long-side cap even for very wide aspect ratios and produces even dimensions", () => {
    const wide = computeStreamResolution(1000, 300, 1);
    expect(wide).toEqual({ width: 1920, height: 576 });
    expect(wide.width % 2).toBe(0);
    expect(wide.height % 2).toBe(0);
  });

  it("returns null for non-positive or invalid dimensions", () => {
    expect(computeStreamResolution(0, 500, 1)).toBeNull();
    expect(computeStreamResolution(500, -10, 2)).toBeNull();
    expect(computeStreamResolution(Number.NaN, 500, 1)).toBeNull();
  });
});

describe("findAnimationById", () => {
  const catalog = mergeCatalogChunk(createCatalogState(), {
    part: 0,
    parts: 1,
    animations: [
      { id: "/Game/A/RTG_Talk_Wave", name: "RTG_Talk_Wave", group: "Talk", seconds: 3.0 },
      { id: "/Game/A/MM_Walk_Fwd", name: "MM_Walk_Fwd", group: "Locomotion", seconds: 1.8 },
    ],
  });

  it("resolves animation display metadata by package id or asset name", () => {
    expect(findAnimationById(catalog, "/Game/A/RTG_Talk_Wave")).toMatchObject({
      displayName: "Talk Wave",
      groupLabel: "대화·대기",
    });
    expect(findAnimationById(catalog, "MM_Walk_Fwd")).toMatchObject({
      displayName: "Walk Fwd",
      groupLabel: "걷기·달리기",
    });
    expect(findAnimationById(catalog, "/Game/A/Missing")).toBeNull();
    expect(findAnimationById(catalog, null)).toBeNull();
  });
});
