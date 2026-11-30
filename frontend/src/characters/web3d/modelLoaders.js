/**
 * Dynamic multi-format 3D character loaders (GLB/glTF, VRM, FBX, OBJ+MTL, DAE, PLY, STL)
 * plus external animation loaders (BVH/FBX/GLB), material safety net, and stats extraction.
 *
 * Only loaded inside the lazy `web3d` chunk — never imported by the main bundle or MetaHuman page.
 * All decoders (Draco, Basis/KTX2, Meshopt) are bundled locally from `three` with zero CDN fetches.
 */
import * as THREE from "three";
import dracoWasmWrapperUrl from "three/addons/libs/draco/gltf/draco_wasm_wrapper.js?url";
import dracoDecoderWasmUrl from "three/addons/libs/draco/gltf/draco_decoder.wasm?url";
import basisTranscoderJsUrl from "three/addons/libs/basis/basis_transcoder.js?url";
import basisTranscoderWasmUrl from "three/addons/libs/basis/basis_transcoder.wasm?url";
import {
  classifyMaterialAlpha,
  normalizeBoneKey,
  normalizeClipEntries,
} from "./web3dLogic";

function extractBaseName(url) {
  if (typeof url !== "string") return "";
  const clean = url.split(/[?#]/)[0];
  const parts = clean.split(/[\\/]/);
  return (parts[parts.length - 1] || "").trim();
}

function appendToken(url, token) {
  if (!token || typeof url !== "string") return url;
  if (!url.startsWith("/api/characters/")) return url;
  if (url.includes("token=")) return url;
  return `${url}${url.includes("?") ? "&" : "?"}token=${encodeURIComponent(token)}`;
}

/**
 * Builds a LoadingManager that resolves:
 * 1. Bundled Basis/Draco transcoder files (local assets, never CDN)
 * 2. Companion textures/buffers/MTL files uploaded alongside the character (case-insensitive basename match)
 * 3. Private character view tokens on `/api/characters/...` requests
 */
function createCharacterLoadingManager(extraFiles = [], fileToken = null) {
  const manager = new THREE.LoadingManager();
  const extraByLowerName = new Map();
  for (const entry of extraFiles || []) {
    if (entry?.filename && entry?.url) {
      extraByLowerName.set(entry.filename.toLowerCase(), entry.url);
    }
  }

  manager.setURLModifier((rawUrl) => {
    if (typeof rawUrl !== "string") return rawUrl;
    if (rawUrl.startsWith("blob:") || rawUrl.startsWith("data:")) return rawUrl;
    if (rawUrl.endsWith("basis_transcoder.js")) return basisTranscoderJsUrl;
    if (rawUrl.endsWith("basis_transcoder.wasm")) return basisTranscoderWasmUrl;
    if (rawUrl.endsWith("draco_wasm_wrapper.js")) return dracoWasmWrapperUrl;
    if (rawUrl.endsWith("draco_decoder.wasm")) return dracoDecoderWasmUrl;

    const base = extractBaseName(rawUrl);
    if (base) {
      const matched = extraByLowerName.get(base.toLowerCase());
      if (matched) return appendToken(matched, fileToken);
    }
    return appendToken(rawUrl, fileToken);
  });

  return manager;
}

function reportProgress(onProgress, xhr, stageLabel) {
  if (!onProgress) return;
  if (xhr && xhr.lengthComputable && xhr.total > 0) {
    const pct = Math.min(92, Math.round((xhr.loaded / xhr.total) * 90));
    onProgress({ progress: pct, stageLabel });
  }
}

async function createConfiguredGLTFLoader(manager, renderer) {
  const [{ GLTFLoader }, { DRACOLoader }, { KTX2Loader }, { MeshoptDecoder }] = await Promise.all([
    import("three/addons/loaders/GLTFLoader.js"),
    import("three/addons/loaders/DRACOLoader.js"),
    import("three/addons/loaders/KTX2Loader.js"),
    import("three/addons/libs/meshopt_decoder.module.js"),
  ]);

  const dracoLoader = new DRACOLoader(manager);
  dracoLoader.setDecoderPath({
    js: dracoWasmWrapperUrl,
    wasm: dracoDecoderWasmUrl,
  });

  const ktx2Loader = new KTX2Loader(manager)
    .setTranscoderPath("basis/")
    .setWorkerLimit(2)
    .detectSupport(renderer);

  const gltfLoader = new GLTFLoader(manager);
  gltfLoader.setDRACOLoader(dracoLoader);
  gltfLoader.setKTX2Loader(ktx2Loader);
  gltfLoader.setMeshoptDecoder(MeshoptDecoder);

  return {
    loader: gltfLoader,
    disposeDecoders: () => {
      try {
        dracoLoader.dispose();
      } catch {
        // Ignore decoder cleanup errors
      }
      try {
        ktx2Loader.dispose();
      } catch {
        // Ignore decoder cleanup errors
      }
    },
  };
}

/**
 * Loads a character model according to its format using dynamic imports.
 * Returns `{ root, animations, vrm, expressions, isPointCloud, disposeLoaders }`.
 */
export async function loadCharacterModel({ character, renderer, onProgress }) {
  const format = (character.format || "glb").toLowerCase();
  const modelUrl = character.model_url;
  const extraFiles = Array.isArray(character.extra_files) ? character.extra_files : [];
  const fileToken = character.file_token || null;

  if (!modelUrl) {
    throw new Error("모델 파일 주소가 비어 있습니다.");
  }

  const manager = createCharacterLoadingManager(extraFiles, fileToken);
  let disposeLoaders = () => {};

  onProgress?.({ progress: 6, stageLabel: `${format.toUpperCase()} 로더 불러오는 중…` });

  if (format === "glb" || format === "gltf") {
    const { loader, disposeDecoders } = await createConfiguredGLTFLoader(manager, renderer);
    disposeLoaders = disposeDecoders;
    const gltf = await loader.loadAsync(modelUrl, (xhr) =>
      reportProgress(onProgress, xhr, "모델 파일 내려받는 중…"),
    );
    return {
      root: gltf.scene || gltf.scenes?.[0],
      animations: Array.isArray(gltf.animations) ? gltf.animations : [],
      vrm: null,
      expressions: [],
      isPointCloud: false,
      disposeLoaders,
    };
  }

  if (format === "vrm") {
    const [{ loader, disposeDecoders }, vrmMod] = await Promise.all([
      createConfiguredGLTFLoader(manager, renderer),
      import("@pixiv/three-vrm"),
    ]);
    disposeLoaders = disposeDecoders;
    const { VRMLoaderPlugin, VRMUtils } = vrmMod;
    loader.register((parser) => new VRMLoaderPlugin(parser));

    const gltf = await loader.loadAsync(modelUrl, (xhr) =>
      reportProgress(onProgress, xhr, "VRM 아바타 내려받는 중…"),
    );
    const vrm = gltf.userData?.vrm || null;
    if (!vrm) {
      // Fallback gracefully if a .vrm file was a plain glTF without VRM extension
      return {
        root: gltf.scene || gltf.scenes?.[0],
        animations: Array.isArray(gltf.animations) ? gltf.animations : [],
        vrm: null,
        expressions: [],
        isPointCloud: false,
        disposeLoaders,
      };
    }

    // Rotate VRM 0.x 180 deg around Y so it faces the camera (+Z) like VRM 1.0 & glTF
    if (typeof VRMUtils?.rotateVRM0 === "function") {
      VRMUtils.rotateVRM0(vrm);
    }

    const expressionNames = vrm.expressionManager?.expressionMap
      ? Object.keys(vrm.expressionManager.expressionMap)
      : [];

    return {
      root: vrm.scene,
      animations: Array.isArray(gltf.animations) ? gltf.animations : [],
      vrm,
      vrmUtils: VRMUtils,
      expressions: expressionNames,
      isPointCloud: false,
      disposeLoaders,
    };
  }

  if (format === "fbx") {
    const [{ FBXLoader }, { TGALoader }] = await Promise.all([
      import("three/addons/loaders/FBXLoader.js"),
      import("three/addons/loaders/TGALoader.js"),
    ]);
    manager.addHandler(/\.tga$/i, new TGALoader(manager));
    const loader = new FBXLoader(manager);
    const group = await loader.loadAsync(modelUrl, (xhr) =>
      reportProgress(onProgress, xhr, "FBX 모델 내려받는 중…"),
    );
    return {
      root: group,
      animations: Array.isArray(group.animations) ? group.animations : [],
      vrm: null,
      expressions: [],
      isPointCloud: false,
      disposeLoaders,
    };
  }

  if (format === "obj") {
    const [{ OBJLoader }, { TGALoader }] = await Promise.all([
      import("three/addons/loaders/OBJLoader.js"),
      import("three/addons/loaders/TGALoader.js"),
    ]);
    manager.addHandler(/\.tga$/i, new TGALoader(manager));

    const mtlEntry = extraFiles.find((f) => f.role === "material" || f.filename?.toLowerCase().endsWith(".mtl"));
    const objLoader = new OBJLoader(manager);
    if (mtlEntry?.url) {
      onProgress?.({ progress: 18, stageLabel: "MTL 재질 불러오는 중…" });
      const { MTLLoader } = await import("three/addons/loaders/MTLLoader.js");
      const mtlLoader = new MTLLoader(manager);
      const materials = await mtlLoader.loadAsync(appendToken(mtlEntry.url, fileToken));
      materials.preload();
      objLoader.setMaterials(materials);
    }

    const group = await objLoader.loadAsync(modelUrl, (xhr) =>
      reportProgress(onProgress, xhr, "OBJ 모델 내려받는 중…"),
    );
    return {
      root: group,
      animations: [],
      vrm: null,
      expressions: [],
      isPointCloud: false,
      disposeLoaders,
    };
  }

  if (format === "dae") {
    const [{ ColladaLoader }, { TGALoader }] = await Promise.all([
      import("three/addons/loaders/ColladaLoader.js"),
      import("three/addons/loaders/TGALoader.js"),
    ]);
    manager.addHandler(/\.tga$/i, new TGALoader(manager));
    const loader = new ColladaLoader(manager);
    const collada = await loader.loadAsync(modelUrl, (xhr) =>
      reportProgress(onProgress, xhr, "Collada(DAE) 모델 내려받는 중…"),
    );
    return {
      root: collada.scene,
      animations: Array.isArray(collada.animations)
        ? collada.animations
        : Array.isArray(collada.scene?.animations)
          ? collada.scene.animations
          : [],
      vrm: null,
      expressions: [],
      isPointCloud: false,
      disposeLoaders,
    };
  }

  if (format === "ply") {
    const { PLYLoader } = await import("three/addons/loaders/PLYLoader.js");
    const loader = new PLYLoader(manager);
    const geometry = await loader.loadAsync(modelUrl, (xhr) =>
      reportProgress(onProgress, xhr, "PLY 모델 내려받는 중…"),
    );
    const hasFaces = Boolean(geometry.index && geometry.index.count > 0);
    const hasColor = Boolean(geometry.hasAttribute("color"));
    const group = new THREE.Group();

    if (hasFaces) {
      if (!geometry.hasAttribute("normal")) {
        geometry.computeVertexNormals();
      }
      const material = new THREE.MeshStandardMaterial({
        color: hasColor ? 0xffffff : 0xb8c0cc,
        roughness: 0.56,
        metalness: 0.08,
        vertexColors: hasColor,
        side: THREE.DoubleSide,
      });
      group.add(new THREE.Mesh(geometry, material));
      return {
        root: group,
        animations: [],
        vrm: null,
        expressions: [],
        isPointCloud: false,
        disposeLoaders,
      };
    }

    // Pure PLY point cloud: point size is refined after bounding box calculation.
    const pointsMat = new THREE.PointsMaterial({
      size: 0.01,
      sizeAttenuation: true,
      color: hasColor ? 0xffffff : 0xcbd5e1,
      vertexColors: hasColor,
    });
    const points = new THREE.Points(geometry, pointsMat);
    points.name = "ply_point_cloud";
    group.add(points);
    return {
      root: group,
      animations: [],
      vrm: null,
      expressions: [],
      isPointCloud: true,
      disposeLoaders,
    };
  }

  if (format === "stl") {
    const { STLLoader } = await import("three/addons/loaders/STLLoader.js");
    const loader = new STLLoader(manager);
    const geometry = await loader.loadAsync(modelUrl, (xhr) =>
      reportProgress(onProgress, xhr, "STL 모델 내려받는 중…"),
    );
    if (!geometry.hasAttribute("normal")) {
      geometry.computeVertexNormals();
    }
    const hasColor = Boolean(geometry.hasColors || geometry.hasAttribute("color"));
    const material = new THREE.MeshStandardMaterial({
      color: hasColor ? 0xffffff : 0xb8c0cc,
      roughness: 0.52,
      metalness: 0.12,
      vertexColors: hasColor,
      side: THREE.DoubleSide,
    });
    const group = new THREE.Group();
    group.add(new THREE.Mesh(geometry, material));
    return {
      root: group,
      animations: [],
      vrm: null,
      expressions: [],
      isPointCloud: false,
      disposeLoaders,
    };
  }

  throw new Error(`지원하지 않는 모델 형식입니다: ${format}`);
}

/**
 * Builds a lookup table from exact and normalized bone/node names on the target character.
 */
function buildTargetBoneLookup(root) {
  const exact = new Map();
  const normalized = new Map();
  root.traverse((obj) => {
    if (!obj.name) return;
    if (!exact.has(obj.name)) exact.set(obj.name, obj.name);
    const norm = normalizeBoneKey(obj.name);
    if (norm && !normalized.has(norm)) normalized.set(norm, obj.name);
  });
  return { exact, normalized };
}

/**
 * Remaps an external animation clip's tracks to matching bone names on the target character.
 * Returns null if zero tracks match the target skeleton.
 */
function retargetClipByBoneName(clip, lookup) {
  if (!clip || !Array.isArray(clip.tracks) || clip.tracks.length === 0) return null;
  const matchedTracks = [];

  for (const track of clip.tracks) {
    const dotIdx = track.name.lastIndexOf(".");
    if (dotIdx <= 0) continue;
    const rawTarget = track.name.slice(0, dotIdx);
    const prop = track.name.slice(dotIdx); // e.g. ".quaternion", ".position"

    let resolvedName = lookup.exact.get(rawTarget);
    if (!resolvedName) {
      // Handle THREE.PropertyBinding syntax like ".bones[Hips]"
      const bracketMatch = rawTarget.match(/\[([^\]]+)\]/);
      const inner = bracketMatch ? bracketMatch[1] : rawTarget;
      resolvedName = lookup.exact.get(inner) || lookup.normalized.get(normalizeBoneKey(inner));
    }
    if (!resolvedName) continue;

    const cloned = track.clone();
    cloned.name = `${resolvedName}${prop}`;
    matchedTracks.push(cloned);
  }

  if (matchedTracks.length === 0) return null;
  return new THREE.AnimationClip(clip.name, clip.duration, matchedTracks);
}

/**
 * Loads companion animation files (BVH / FBX / GLB) and applies clips whose bone names match.
 * Incompatible clips are quietly skipped and counted in `skippedCount`.
 */
export async function loadExtraAnimationClips({ extraFiles = [], root, renderer, fileToken = null }) {
  const animFiles = extraFiles.filter((f) => f && f.role === "animation" && f.url);
  if (animFiles.length === 0) return { clips: [], skippedCount: 0 };

  const lookup = buildTargetBoneLookup(root);
  const manager = createCharacterLoadingManager(extraFiles, fileToken);
  const clips = [];
  let skippedCount = 0;

  for (const file of animFiles) {
    const url = appendToken(file.url, fileToken);
    const lower = (file.filename || "").toLowerCase();
    const stem = (file.filename || "").replace(/\.[^.]+$/, "");
    try {
      let rawClips = [];
      if (lower.endsWith(".bvh")) {
        const { BVHLoader } = await import("three/addons/loaders/BVHLoader.js");
        const result = await new BVHLoader(manager).loadAsync(url);
        if (result?.clip) {
          if (!result.clip.name) result.clip.name = stem;
          rawClips = [result.clip];
        }
      } else if (lower.endsWith(".fbx")) {
        const { FBXLoader } = await import("three/addons/loaders/FBXLoader.js");
        const grp = await new FBXLoader(manager).loadAsync(url);
        rawClips = Array.isArray(grp.animations) ? grp.animations : [];
        disposeObject3D(grp, null);
      } else if (lower.endsWith(".glb")) {
        const { loader, disposeDecoders } = await createConfiguredGLTFLoader(manager, renderer);
        try {
          const gltf = await loader.loadAsync(url);
          rawClips = Array.isArray(gltf.animations) ? gltf.animations : [];
          if (gltf.scene) disposeObject3D(gltf.scene, null);
        } finally {
          disposeDecoders();
        }
      }

      let matchedAny = false;
      for (const raw of rawClips) {
        const adapted = retargetClipByBoneName(raw, lookup);
        if (adapted) {
          if (!adapted.name || adapted.name === "mixamo.com") {
            adapted.name = stem || adapted.name;
          }
          clips.push({ clip: adapted, source: file.filename });
          matchedAny = true;
        }
      }
      if (!matchedAny) skippedCount += 1;
    } catch {
      skippedCount += 1;
    }
  }

  return { clips, skippedCount };
}

const SRGB_TEXTURE_SLOTS = ["map", "emissiveMap"];
const LINEAR_TEXTURE_SLOTS = [
  "normalMap",
  "roughnessMap",
  "metalnessMap",
  "aoMap",
  "alphaMap",
  "bumpMap",
  "displacementMap",
  "specularMap",
];
const ALL_TEXTURE_SLOTS = [
  ...SRGB_TEXTURE_SLOTS,
  ...LINEAR_TEXTURE_SLOTS,
  "lightMap",
  "envMap",
  "clearcoatMap",
  "clearcoatNormalMap",
  "clearcoatRoughnessMap",
  "sheenColorMap",
  "sheenRoughnessMap",
  "transmissionMap",
  "thicknessMap",
  "shadeMultiplyTexture",
  "shadingShiftTexture",
  "matcapTexture",
  "rimMultiplyTexture",
  "outlineWidthMultiplyTexture",
  "uvAnimationMaskTexture",
];

/**
 * Applies material, skinning, shadow, and point-cloud safety nets across the loaded character.
 * - Keeps FBX Phong/Lambert and VRM MToon materials intact instead of destructively replacing them.
 * - Fixes sRGB color space, hair/eyelash alpha cutout + double-sided rendering, and SkinnedMesh culling.
 * - Gives untextured meshes without materials a clean neutral gray studio material.
 */
export function applyMaterialSafetyNet(root, { format = "glb", pointSize = 0.01 } = {}) {
  const lowerFmt = format.toLowerCase();

  root.traverse((obj) => {
    if (obj.isPoints) {
      if (obj.material) {
        obj.material.size = pointSize;
        obj.material.sizeAttenuation = true;
        obj.material.needsUpdate = true;
      }
      return;
    }

    if (!obj.isMesh) return;

    obj.castShadow = true;
    obj.receiveShadow = true;

    // Skinned meshes move away from their rest-pose bounding sphere during animations.
    if (obj.isSkinnedMesh) {
      obj.frustumCulled = false;
    }

    // Ensure normals exist for proper studio shading
    if (obj.geometry && !obj.geometry.hasAttribute("normal")) {
      try {
        obj.geometry.computeVertexNormals();
      } catch {
        // Ignore geometry without valid positions
      }
    }

    const hasVertexColor = Boolean(obj.geometry?.hasAttribute?.("color"));

    if (!obj.material) {
      obj.material = new THREE.MeshStandardMaterial({
        color: hasVertexColor ? 0xffffff : 0xb8c0cc,
        roughness: 0.56,
        metalness: 0.08,
        vertexColors: hasVertexColor,
        side: THREE.DoubleSide,
      });
      return;
    }

    const materials = Array.isArray(obj.material) ? obj.material : [obj.material];
    const updated = materials.map((mat) => {
      if (!mat) {
        return new THREE.MeshStandardMaterial({
          color: hasVertexColor ? 0xffffff : 0xb8c0cc,
          roughness: 0.56,
          metalness: 0.08,
          vertexColors: hasVertexColor,
        });
      }

      const isMToon = Boolean(mat.isMToonMaterial || mat.type === "MToonMaterial");

      // Color space sanity for albedo vs data textures
      for (const slot of SRGB_TEXTURE_SLOTS) {
        const tex = mat[slot];
        if (tex && tex.isTexture) {
          tex.colorSpace = THREE.SRGBColorSpace;
          tex.needsUpdate = true;
        }
      }
      for (const slot of LINEAR_TEXTURE_SLOTS) {
        const tex = mat[slot];
        if (tex && tex.isTexture && tex.colorSpace === THREE.SRGBColorSpace) {
          tex.colorSpace = THREE.NoColorSpace;
          tex.needsUpdate = true;
        }
      }

      if (hasVertexColor && !isMToon && "vertexColors" in mat) {
        mat.vertexColors = true;
      }

      // Untextured OBJ default white Phong looks flat; keep Phong but give a refined studio clay tint
      // only when there is no texture, no vertex color, and default pure white color on OBJ/STL/PLY.
      if (
        (lowerFmt === "obj" || lowerFmt === "stl" || lowerFmt === "ply") &&
        !mat.map &&
        !hasVertexColor &&
        mat.color &&
        mat.color.r > 0.99 &&
        mat.color.g > 0.99 &&
        mat.color.b > 0.99 &&
        !mat.name
      ) {
        mat.color.setHex(0xb8c0cc);
      }

      // FBX Phong/Lambert safety: keep original Phong/Lambert material, just avoid washed-out specular
      if (lowerFmt === "fbx" && (mat.isMeshPhongMaterial || mat.isMeshLambertMaterial)) {
        if (mat.isMeshPhongMaterial && mat.shininess > 80 && !mat.specularMap) {
          mat.shininess = 32;
        }
      }

      // Alpha & double-sided safety rules
      const alphaRule = classifyMaterialAlpha({
        materialName: mat.name,
        meshName: obj.name,
        hasAlphaMap: Boolean(mat.alphaMap),
        hasMap: Boolean(mat.map),
        transparent: Boolean(mat.transparent),
        opacity: typeof mat.opacity === "number" ? mat.opacity : 1,
        alphaTest: typeof mat.alphaTest === "number" ? mat.alphaTest : 0,
        isMToon,
      });

      if (alphaRule.mode !== "preserve-mtoon") {
        if (alphaRule.doubleSided) {
          mat.side = THREE.DoubleSide;
        } else if (lowerFmt === "obj" || lowerFmt === "stl" || lowerFmt === "ply") {
          // Open shells in OBJ/STL/PLY frequently have flipped winding from one side
          mat.side = THREE.DoubleSide;
        }
        if (alphaRule.mode === "hair-cutout") {
          mat.transparent = false;
          mat.depthWrite = true;
          mat.alphaTest = alphaRule.alphaTest;
          if ("alphaHash" in mat) mat.alphaHash = true;
        } else if (alphaRule.mode === "glass-blend") {
          mat.transparent = true;
          mat.depthWrite = false;
        } else if (alphaRule.mode === "cutout") {
          mat.transparent = false;
          mat.depthWrite = true;
          mat.alphaTest = alphaRule.alphaTest;
        } else if (alphaRule.mode === "blend") {
          mat.transparent = true;
          mat.depthWrite = alphaRule.depthWrite;
        }
      }

      mat.needsUpdate = true;
      return mat;
    });

    obj.material = Array.isArray(obj.material) ? updated : updated[0];
  });
}

/**
 * Inspects the loaded Three.js hierarchy to extract real geometry, skeleton, material, and texture counts.
 */
export function collectModelStats(root, { clipCount = 0, fileSize = 0, format = "" } = {}) {
  let triangles = 0;
  let vertices = 0;
  let meshes = 0;
  const boneSet = new Set();
  const materialSet = new Set();
  const textureSet = new Set();

  root.traverse((obj) => {
    if (obj.isBone) {
      boneSet.add(obj.uuid);
    }
    if (obj.isSkinnedMesh && obj.skeleton?.bones) {
      for (const bone of obj.skeleton.bones) {
        if (bone) boneSet.add(bone.uuid);
      }
    }
    if (obj.isMesh || obj.isPoints) {
      meshes += 1;
      const geo = obj.geometry;
      if (geo) {
        const pos = geo.getAttribute?.("position");
        if (pos) vertices += pos.count;
        if (obj.isMesh) {
          if (geo.index) {
            triangles += Math.floor(geo.index.count / 3);
          } else if (pos) {
            triangles += Math.floor(pos.count / 3);
          }
        }
      }
      const mats = Array.isArray(obj.material) ? obj.material : obj.material ? [obj.material] : [];
      for (const mat of mats) {
        if (!mat) continue;
        materialSet.add(mat.uuid);
        for (const slot of ALL_TEXTURE_SLOTS) {
          const tex = mat[slot];
          if (tex && tex.isTexture) {
            textureSet.add(tex.uuid);
          }
        }
      }
    }
  });

  return {
    triangles,
    vertices,
    bones: boneSet.size,
    materials: materialSet.size,
    textures: textureSet.size,
    meshes,
    clipCount,
    fileSize,
    format: format.toUpperCase(),
  };
}

/**
 * Combines embedded clips and compatible extra clips into normalized display metadata + Three.js AnimationClip array.
 */
export function assembleClipCatalog(embeddedClips = [], extraClipEntries = []) {
  const rawEntries = [
    ...embeddedClips.map((clip) => ({
      clip,
      name: clip?.name || "",
      duration: clip?.duration || 0,
      source: "embedded",
      compatible: true,
    })),
    ...extraClipEntries.map((entry) => ({
      clip: entry.clip,
      name: entry.clip?.name || "",
      duration: entry.clip?.duration || 0,
      source: entry.source || "extra",
      compatible: true,
    })),
  ];

  const normalized = normalizeClipEntries(rawEntries);
  const threeClips = rawEntries.map((entry) => entry.clip);
  return { entries: normalized, threeClips };
}

/**
 * Recursively disposes every geometry, material, and texture under an Object3D.
 */
export function disposeObject3D(root, vrmUtils = null) {
  if (!root) return;
  if (vrmUtils && typeof vrmUtils.deepDispose === "function") {
    try {
      vrmUtils.deepDispose(root);
      return;
    } catch {
      // Fall through to manual disposal
    }
  }

  const disposedGeometries = new Set();
  const disposedMaterials = new Set();
  const disposedTextures = new Set();

  root.traverse((obj) => {
    if (obj.geometry && !disposedGeometries.has(obj.geometry)) {
      disposedGeometries.add(obj.geometry);
      obj.geometry.dispose();
    }
    const mats = Array.isArray(obj.material) ? obj.material : obj.material ? [obj.material] : [];
    for (const mat of mats) {
      if (!mat || disposedMaterials.has(mat)) continue;
      disposedMaterials.add(mat);
      for (const slot of ALL_TEXTURE_SLOTS) {
        const tex = mat[slot];
        if (tex && tex.isTexture && !disposedTextures.has(tex)) {
          disposedTextures.add(tex);
          tex.dispose();
        }
      }
      mat.dispose();
    }
  });
}
