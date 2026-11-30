import { describe, expect, it } from "vitest";
import {
  VIEWER_TYPES,
  classifyExtraFile,
  classifyMaterialAlpha,
  computeCameraFraming,
  createInitialWeb3DState,
  detectCharacterFormat,
  formatExpressionLabel,
  getUnsupportedFormatMessage,
  mapWeb3DError,
  normalizeBoneKey,
  normalizeClipEntries,
  resolveCharacterViewer,
  shouldRotateZUp,
  web3dReducer,
} from "./web3dLogic";

function bytesOf(str) {
  return Uint8Array.from(Array.from(str, (ch) => ch.charCodeAt(0) & 0xff));
}

describe("detectCharacterFormat (extension + magic bytes)", () => {
  it("detects all supported web3d formats with valid magic headers", () => {
    expect(detectCharacterFormat("hero.glb", bytesOf("glTF\x02\x00\x00\x00"))).toMatchObject({
      supported: true,
      format: "glb",
      viewer: VIEWER_TYPES.WEB3D,
      badgeLabel: "실시간 3D · GLB",
    });
    expect(detectCharacterFormat("avatar.vrm", bytesOf("glTF\x02\x00\x00\x00"))).toMatchObject({
      supported: true,
      format: "vrm",
      viewer: VIEWER_TYPES.WEB3D,
      badgeLabel: "실시간 3D · VRM",
    });
    expect(detectCharacterFormat("scene.gltf", bytesOf('{"asset":{"version":"2.0"}}'))).toMatchObject({
      supported: true,
      format: "gltf",
      viewer: VIEWER_TYPES.WEB3D,
    });
    expect(detectCharacterFormat("rig.fbx", bytesOf("Kaydara FBX Binary  \x00"))).toMatchObject({
      supported: true,
      format: "fbx",
      viewer: VIEWER_TYPES.WEB3D,
    });
    expect(detectCharacterFormat("rig_ascii.fbx", bytesOf("; FBX 7.4.0\nFBXHeaderExtension:"))).toMatchObject({
      supported: true,
      format: "fbx",
    });
    expect(detectCharacterFormat("bust.obj", bytesOf("# obj\nv 0 0 0\n"))).toMatchObject({
      supported: true,
      format: "obj",
    });
    expect(detectCharacterFormat("elf.dae", bytesOf('<?xml version="1.0"?><COLLADA/>'))).toMatchObject({
      supported: true,
      format: "dae",
    });
    expect(detectCharacterFormat("scan.ply", bytesOf("ply\nformat ascii 1.0\n"))).toMatchObject({
      supported: true,
      format: "ply",
    });
    expect(detectCharacterFormat("statue.stl", bytesOf("solid model\nfacet normal 0 0 1\n"))).toMatchObject({
      supported: true,
      format: "stl",
    });
  });

  it("rejects mismatched magic bytes with Korean error reasons", () => {
    const fakeGlb = detectCharacterFormat("broken.glb", bytesOf("<html>not glb</html>"));
    expect(fakeGlb.supported).toBe(false);
    expect(fakeGlb.reason).toMatch(/[가-힣]/);

    const fakeVrm = detectCharacterFormat("broken.vrm", bytesOf("PK\x03\x04zip"));
    expect(fakeVrm.supported).toBe(false);

    const fakeObj = detectCharacterFormat("evil.obj", bytesOf("<html><script>alert(1)</script></html>"));
    expect(fakeObj.supported).toBe(false);

    const fakePly = detectCharacterFormat("bad.ply", bytesOf("not-ply\n"));
    expect(fakePly.supported).toBe(false);
  });

  it("explains unsupported formats in Korean with actionable alternatives", () => {
    const blend = detectCharacterFormat("model.blend");
    expect(blend.supported).toBe(false);
    expect(blend.reason).toContain("GLB");
    expect(blend.reason).toContain("FBX");

    const uasset = detectCharacterFormat("SKM_Guide.uasset");
    expect(uasset.supported).toBe(false);
    expect(uasset.reason).toContain("메타휴먼");

    expect(getUnsupportedFormatMessage(".max")).toContain("GLB");
    expect(getUnsupportedFormatMessage(".ma")).toContain("GLB");
  });

  it("classifies companion extra files correctly", () => {
    expect(classifyExtraFile("diffuse.png")).toMatchObject({ allowed: true, role: "texture" });
    expect(classifyExtraFile("char.mtl")).toMatchObject({ allowed: true, role: "material" });
    expect(classifyExtraFile("walk.bvh")).toMatchObject({ allowed: true, role: "animation" });
    expect(classifyExtraFile("dance.fbx")).toMatchObject({ allowed: true, role: "animation" });
    expect(classifyExtraFile("mesh.bin")).toMatchObject({ allowed: true, role: "buffer" });
    expect(classifyExtraFile("script.exe")).toMatchObject({ allowed: false, role: "unsupported" });
  });
});

describe("resolveCharacterViewer", () => {
  it("distinguishes metahuman-stream presets from web3d registered characters", () => {
    expect(
      resolveCharacterViewer({
        id: "crypworld-guide-jia",
        showroom: { app: "mhshowroom", id: "jia", accent: "#e11d48" },
      }),
    ).toMatchObject({
      viewer: VIEWER_TYPES.METAHUMAN_STREAM,
      badgeLabel: "언리얼 스트리밍",
      accent: "#e11d48",
    });

    expect(
      resolveCharacterViewer({
        id: "cyber-knight",
        viewer: "web3d",
        format: "vrm",
        model_url: "/uploads/characters/cyber-knight/avatar.vrm",
      }),
    ).toMatchObject({
      viewer: VIEWER_TYPES.WEB3D,
      format: "vrm",
      badgeLabel: "실시간 3D · VRM",
    });
  });
});

describe("computeCameraFraming & shouldRotateZUp", () => {
  it("frames both meter-scale (1.7m) and centimeter-scale (170cm) characters proportionally without rescaling", () => {
    const meter = computeCameraFraming({ x: 0.6, y: 1.7, z: 0.4 }, 38, 1.4);
    const cm = computeCameraFraming({ x: 60, y: 170, z: 40 }, 38, 1.4);

    // Face target sits at top 12% (Y = 88% of total height)
    expect(meter.face.target.y).toBeCloseTo(1.7 * 0.88, 4);
    expect(cm.face.target.y).toBeCloseTo(170 * 0.88, 2);

    // Distances scale linearly by 100x with the character's intrinsic units
    expect(cm.full.distance / meter.full.distance).toBeCloseTo(100, 2);
    expect(cm.face.distance / meter.face.distance).toBeCloseTo(100, 2);
    expect(meter.face.distance).toBeLessThan(meter.full.distance);
    expect(meter.near).toBeGreaterThan(0);
    expect(meter.far).toBeGreaterThan(meter.full.distance);
  });

  it("handles degenerate zero-sized bounds safely", () => {
    const fallback = computeCameraFraming({ x: 0, y: 0, z: 0 });
    expect(fallback.full.distance).toBeGreaterThan(0);
    expect(fallback.face.target.y).toBeCloseTo(0.88, 2);
  });

  it("respects explicit upAxis preference and auto-detects Z-up only on non-glTF formats", () => {
    expect(shouldRotateZUp({ x: 0.5, y: 1.7, z: 0.3 }, "z", "glb")).toBe(true);
    expect(shouldRotateZUp({ x: 0.5, y: 0.3, z: 1.7 }, "y", "stl")).toBe(false);
    expect(shouldRotateZUp({ x: 0.5, y: 0.3, z: 1.7 }, "auto", "stl")).toBe(true);
    expect(shouldRotateZUp({ x: 0.5, y: 0.3, z: 1.7 }, "auto", "glb")).toBe(false);
    expect(shouldRotateZUp({ x: 0.5, y: 1.7, z: 0.3 }, "auto", "obj")).toBe(false);
  });
});

describe("normalizeClipEntries", () => {
  it("cleans rig prefixes, labels unnamed clips sequentially in Korean, and deduplicates names", () => {
    const list = normalizeClipEntries([
      { name: "mixamo.com|Walk_Fwd", duration: 1.2 },
      { name: "", duration: 2.5 },
      { name: "   ", duration: 0 },
      { name: "Armature|Walk_Fwd", duration: 1.4 },
    ]);
    expect(list.map((c) => c.displayName)).toEqual(["Walk Fwd", "동작 2", "동작 3", "Walk Fwd (2)"]);
    expect(list[0].duration).toBe(1.2);
    expect(list[2].duration).toBeNull();
  });
});

describe("classifyMaterialAlpha", () => {
  it("applies double-sided alpha-hash cutout to hair and eyelashes", () => {
    const hair = classifyMaterialAlpha({
      materialName: "Mat_Hair_Strands",
      hasAlphaMap: true,
      transparent: true,
    });
    expect(hair).toMatchObject({
      mode: "hair-cutout",
      doubleSided: true,
      alphaHash: true,
      depthWrite: true,
      transparent: false,
    });
    expect(hair.alphaTest).toBeGreaterThan(0);
  });

  it("preserves MToon and translucent eye cornea shells", () => {
    expect(classifyMaterialAlpha({ isMToon: true, materialName: "Hair" }).mode).toBe("preserve-mtoon");
    expect(
      classifyMaterialAlpha({ materialName: "Eye_Cornea", transparent: true, opacity: 0.2 }),
    ).toMatchObject({
      mode: "glass-blend",
      transparent: true,
      depthWrite: false,
    });
  });
});

describe("normalizeBoneKey, expression labels, error sanitization, and reducer", () => {
  it("normalizes rig prefixes for cross-file animation matching", () => {
    expect(normalizeBoneKey("mixamorig:LeftArm")).toBe("leftarm");
    expect(normalizeBoneKey("Armature/CC_Base_Left_Arm")).toBe("leftarm");
    expect(normalizeBoneKey("Bip01_Hips")).toBe("hips");
  });

  it("translates VRM preset expression names to Korean", () => {
    expect(formatExpressionLabel("happy")).toBe("기쁨");
    expect(formatExpressionLabel("blink")).toBe("깜박임");
    expect(formatExpressionLabel("CustomSmile")).toBe("CustomSmile");
  });

  it("never leaks raw English error messages", () => {
    expect(mapWeb3DError(new Error("WebGL context creation failed"))).toContain("WebGL");
    expect(mapWeb3DError(new Error("TypeError: Failed to fetch"))).toMatch(/[가-힣]/);
    expect(mapWeb3DError(new Error("TypeError: Failed to fetch"))).not.toContain("TypeError");
  });

  it("transitions cleanly through idle -> loading -> ready -> error", () => {
    let s = createInitialWeb3DState({ reducedMotion: true });
    expect(s.phase).toBe("idle");
    expect(s.autorotate).toBe(false);

    s = web3dReducer(s, { type: "START_LOAD" });
    expect(s.phase).toBe("loading");

    s = web3dReducer(s, { type: "LOAD_PROGRESS", progress: 64, stageLabel: "지오메트리 구성 중…" });
    expect(s.progress).toBe(64);
    expect(s.stageLabel).toBe("지오메트리 구성 중…");

    s = web3dReducer(s, {
      type: "LOAD_READY",
      clips: [{ id: "clip-0", index: 0, displayName: "Idle" }],
      expressions: ["happy", "blink"],
      stats: { triangles: 12000 },
    });
    expect(s.phase).toBe("ready");
    expect(s.activeClipIndex).toBe(0);
    expect(s.expressions).toEqual(["happy", "blink"]);

    s = web3dReducer(s, { type: "LOAD_ERROR", error: new Error("Unexpected token < in JSON") });
    expect(s.phase).toBe("error");
    expect(s.errorMessage).toMatch(/[가-힣]/);
  });
});
