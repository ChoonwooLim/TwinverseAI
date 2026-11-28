#!/usr/bin/env node
// 안내원 캐릭터 GLB 웹 최적화 파이프라인: Blender 조립 원본 GLB(수정 안 함) -> 브라우저용 압축 GLB.
//
// 사용법:
//   node scripts/characters/optimize-characters.mjs --source <원본폴더> --out <출력폴더>
//                                                   [--only jia,luna] [--workers N]
//                                                   [--max-mb 8] [--dry-run]
//
// 입력: <source>/<id>/guide_<id>.glb
// 출력: <out>/crypworld-guide-<id>/guide.glb (텍스처 전부 GLB 내장, 1 캐릭터 = 1 파일)
//
// 기존 검증된 scripts/spaces/lib/{ktx2,meshopt-glb,textures,glb,texture-pool}.mjs 와
// scripts/spaces/node_modules (@gltf-transform 4.5.1, ktx2-encoder, meshoptimizer 1.3.0, sharp)를
// 그대로 재사용한다. 결정적 출력(같은 입력 -> 같은 바이트)을 보장하며, 캐시는 scripts/spaces/.cache 를 쓴다.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// scripts/spaces/node_modules 의 ESM 진입점을 직접 참조해 scripts/spaces/lib/* 와 동일한 모듈 인스턴스를 공유한다.
import { Material, NodeIO, PropertyType, VertexLayout } from "../spaces/node_modules/@gltf-transform/core/dist/index.js";
import { ALL_EXTENSIONS } from "../spaces/node_modules/@gltf-transform/extensions/dist/index.js";
import { dedup, prune, reorder, resample, weld } from "../spaces/node_modules/@gltf-transform/functions/dist/index.js";
import { MeshoptDecoder, MeshoptEncoder } from "../spaces/node_modules/meshoptimizer/index.js";

import { glbNames, glbStats, imageSize, parseGlb } from "../spaces/lib/glb.mjs";
import { compressGlb } from "../spaces/lib/meshopt-glb.mjs";
import {
  MIP_FILTER,
  THRESHOLDS,
  alignToBlocks,
  decodeImage,
  decodeKtx2,
  encodeKtx2,
  ktx2GpuBytes,
  measureQuality,
  resizeImage,
} from "../spaces/lib/ktx2.mjs";
import { TexturePool, defaultWorkers } from "../spaces/lib/texture-pool.mjs";
import { applyKtx2, finishTextureExtensions, textureJobs } from "../spaces/lib/textures.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const spacesDir = resolve(here, "../spaces");
const cacheRoot = join(spacesDir, ".cache");
const reportsDir = join(here, "reports");

const REQUIRED_ANIMATIONS = ["idle", "greet", "listen", "walk"];
const RESOLUTION_CAPS = {
  face: 2048,
  body: 2048,
  other: 1024,
};

// 얼굴 BaseColor·Normal 전용: 약한 RDO(uastc-rdo2 -> uastc-rdo1 -> 무손실 uastc)와 엄격한 품질 기준.
const FACE_UASTC_CANDIDATES = ["uastc-rdo2", "uastc-rdo1", "uastc"];
const FACE_THRESHOLDS = {
  faceHero: { psnr: 42, p99: 10 },
  faceHeroNormal: { meanDeg: 1.2 },
  faceHeroMask: THRESHOLDS.heroMask,
  faceHeroBlend: THRESHOLDS.heroBlend,
};

// 비-얼굴 텍스처가 ETC1S 품질 기준을 통과하지 못할 때 자동 승격할 UASTC 역할 매핑.
const FALLBACK_UASTC_ROLE = {
  colour: "hero",
  normal: "heroNormal",
  mask: "heroMask",
  blend: "heroBlend",
};

// 근접 포트레이트·스킨 캐릭터 지오메트리 정밀도 프로파일 (lib/meshopt-glb.mjs 규격).
// - 위치: 0.1 mm (미터 좌표 그대로 유지, 노드/IBM 변형 없음)
// - UV: 1/32768 (~16비트 정밀도 -> 2048px 얼굴 텍스처에서 1/16 텍셀 이내 오차)
// - 노멀/탄젠트: 12비트 옥타헤드럴 (Int16, 10비트 대비 4배 매끄러운 피부 음영)
const CHARACTER_GEOMETRY_PROFILE = {
  positionStep: 0.0001,
  texcoordStep: 1 / 32768,
  colorStep: 1 / 4096,
  normalBits: 12,
  normalTolerance: 0.006,
};

const ENCODER_VERSION = ["ktx2-encoder", "ktx2-encoder-legacy"]
  .map((name) => JSON.parse(readFileSync(join(spacesDir, "node_modules", name, "package.json"), "utf8")).version)
  .join("+");

const FACE_SETTINGS_HASH = createHash("sha256")
  .update(JSON.stringify({ ENCODER_VERSION, FACE_UASTC_CANDIDATES, FACE_THRESHOLDS, MIP_FILTER, v: 1 }))
  .digest("hex")
  .slice(0, 16);

// ── CLI 인자 파싱 ──
const args = process.argv.slice(2);
if (args.includes("--help") || args.includes("-h")) {
  console.log(
    [
      "사용법:",
      "  node scripts/characters/optimize-characters.mjs --source <dir> --out <dir> [--only jia,luna] [--workers N] [--max-mb 8] [--dry-run]",
      "",
      "입력: <source>/<id>/guide_<id>.glb",
      "출력: <out>/crypworld-guide-<id>/guide.glb (KTX2 텍스처 내장 + EXT_meshopt_compression)",
    ].join("\n"),
  );
  process.exit(0);
}

const option = (flag) => {
  const i = args.indexOf(flag);
  if (i < 0) return null;
  const value = args[i + 1];
  return value && !value.startsWith("--") ? value : null;
};

const sourceArg = option("--source");
const outArg = option("--out");
const onlyArg = option("--only");
const workersArg = option("--workers");
const maxMbArg = option("--max-mb");
const dryRun = args.includes("--dry-run");

if (!sourceArg || !outArg) {
  console.error("사용법: node scripts/characters/optimize-characters.mjs --source <dir> --out <dir> [--only jia,luna] [--workers N] [--max-mb 8] [--dry-run]");
  process.exit(2);
}

const sourceDir = resolve(sourceArg);
const outDir = resolve(outArg);
if (!existsSync(sourceDir)) {
  console.error(`오류: --source 경로가 존재하지 않습니다: ${sourceDir}`);
  process.exit(2);
}

const workerCount = workersArg ? Math.max(1, Number.parseInt(workersArg, 10) || 1) : defaultWorkers();
const warnLimitMb = maxMbArg ? Number.parseFloat(maxMbArg) : 8;
if (!Number.isFinite(warnLimitMb) || warnLimitMb <= 0) {
  console.error(`오류: --max-mb 값이 올바르지 않습니다: ${maxMbArg}`);
  process.exit(2);
}
const warnLimitBytes = Math.round(warnLimitMb * 1024 * 1024);

// ── 유틸리티 ──
const MB = (bytes) => (bytes / 1048576).toFixed(2);
const KB = (bytes) => (bytes / 1024).toFixed(1);
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const quiet = { warn: () => {}, info: () => {}, debug: () => {}, error: (...a) => console.error(...a) };

function localDateStamp(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function countMap(list) {
  const map = new Map();
  for (const item of list) map.set(item, (map.get(item) ?? 0) + 1);
  return map;
}

function compareNameMultisets(kind, beforeList, afterList, problems) {
  const before = countMap(beforeList);
  const after = countMap(afterList);
  for (const [name, count] of before) {
    const got = after.get(name) ?? 0;
    if (got !== count) problems.push(`${kind} "${name}" 개수 불일치 (${count} -> ${got})`);
  }
  for (const [name, count] of after) {
    if (!before.has(name)) problems.push(`${kind} "${name}" 예기치 않게 추가됨 (0 -> ${count})`);
  }
}

function discoverCharacters(dir, onlyCsv) {
  if (onlyCsv) {
    const ids = [...new Set(onlyCsv.split(",").map((s) => s.trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b, "en"));
    if (!ids.length) {
      console.error("오류: --only 목록이 비어 있습니다.");
      process.exit(2);
    }
    const entries = [];
    for (const id of ids) {
      const glbPath = join(dir, id, `guide_${id}.glb`);
      if (!existsSync(glbPath)) {
        console.error(`오류: 입력 GLB 를 찾을 수 없습니다: ${glbPath}`);
        process.exit(2);
      }
      entries.push({ id, sourcePath: glbPath });
    }
    return entries;
  }

  const entries = [];
  for (const dirent of readdirSync(dir, { withFileTypes: true })) {
    if (!dirent.isDirectory()) continue;
    const id = dirent.name;
    const glbPath = join(dir, id, `guide_${id}.glb`);
    if (existsSync(glbPath)) entries.push({ id, sourcePath: glbPath });
  }
  entries.sort((a, b) => a.id.localeCompare(b.id, "en"));
  if (!entries.length) {
    console.error(`오류: ${dir} 아래에서 <id>/guide_<id>.glb 파일을 찾지 못했습니다.`);
    process.exit(2);
  }
  return entries;
}

// ── 문서 스냅샷 (입력·출력 구조 동일성 검증용) ──
function inspectDocumentStructure(document, glbBytes, statsOptions = {}) {
  const root = document.getRoot();
  const { json } = parseGlb(glbBytes);
  const stats = glbStats(glbBytes, statsOptions);
  const names = glbNames(json);

  const skins = root.listSkins();
  const uniqueJoints = new Set();
  const perSkin = skins.map((skin) => {
    const joints = skin.listJoints();
    for (const joint of joints) uniqueJoints.add(joint);
    return {
      name: skin.getName() || "",
      jointCount: joints.length,
      jointNames: joints.map((j) => j.getName() || ""),
    };
  });

  const animations = root.listAnimations().map((anim) => {
    let minTime = Infinity;
    let maxTime = -Infinity;
    let keyframes = 0;
    for (const sampler of anim.listSamplers()) {
      const input = sampler.getInput();
      if (!input) continue;
      keyframes += input.getCount();
      const minArr = input.getMin([]);
      const maxArr = input.getMax([]);
      if (Number.isFinite(minArr[0])) minTime = Math.min(minTime, minArr[0]);
      if (Number.isFinite(maxArr[0])) maxTime = Math.max(maxTime, maxArr[0]);
    }
    const duration = Number.isFinite(minTime) && Number.isFinite(maxTime) ? Math.round((maxTime - minTime) * 1000) / 1000 : 0;
    return {
      name: anim.getName() || "",
      channels: anim.listChannels().length,
      samplers: anim.listSamplers().length,
      keyframes,
      duration,
    };
  });

  return {
    stats,
    names,
    skins: {
      count: skins.length,
      boneCount: uniqueJoints.size,
      perSkin,
    },
    animations,
  };
}

// ── 텍스처 분류 및 해상도 상한 계산 ──
function materialOfProperty(property) {
  if (property instanceof Material) return property;
  for (const parent of property.listParents()) {
    if (parent instanceof Material) return parent;
  }
  return null;
}

function textureMaterialNames(document, texture) {
  const names = new Set();
  for (const edge of document.getGraph().listParentEdges(texture)) {
    const parent = edge.getParent();
    if (parent.propertyType === PropertyType.ROOT) continue;
    const mat = materialOfProperty(parent);
    if (mat && mat.getName()) names.add(mat.getName());
  }
  return [...names].sort((a, b) => a.localeCompare(b, "en"));
}

function classifyTextureCategory(textureName, materialNames) {
  const isFaceMat = materialNames.some((m) => /(?:^|_)faceskin$|(?:^|_)face_?skin|head_?skin/i.test(m));
  const isFaceTex = /^face_(?:bc|n_gl|roughness|basecolor|normal)/i.test(textureName) && !/eyelash|eyebrow/i.test(textureName);
  if (isFaceMat || isFaceTex) return "face";

  const isBodyMat = materialNames.some((m) => /body/i.test(m));
  const isBodyTex = /^body_/i.test(textureName);
  if (isBodyMat || isBodyTex) return "body";

  return "other";
}

function capResolution(size, maxDim) {
  if (!size || !(size[0] > 0) || !(size[1] > 0)) return null;
  const [w, h] = size;
  if (w <= maxDim && h <= maxDim) return null;
  const scale = maxDim / Math.max(w, h);
  const fit4 = (v) => Math.max(4, Math.min(maxDim, Math.round((v * scale) / 4) * 4));
  return [fit4(w), fit4(h)];
}

// ── 얼굴 BaseColor·Normal 전용 약한 RDO UASTC 인코더 (lib/ktx2.mjs 직접 재사용 + 결정적 캐시) ──
function faceRoleFor(baseRole) {
  if (baseRole === "normal") return "faceHeroNormal";
  if (baseRole === "mask") return "faceHeroMask";
  if (baseRole === "blend") return "faceHeroBlend";
  return "faceHero";
}

function measureFaceQuality(faceRole, image, decoded, alphaCutoff) {
  const baseRole =
    faceRole === "faceHeroNormal" ? "heroNormal" : faceRole === "faceHeroMask" ? "heroMask" : faceRole === "faceHeroBlend" ? "heroBlend" : "hero";
  const metrics = measureQuality(baseRole, image, decoded, { alphaCutoff });
  const t = FACE_THRESHOLDS[faceRole];
  if (faceRole === "faceHeroNormal") {
    metrics.pass = metrics.meanDeg <= t.meanDeg;
  } else if (faceRole === "faceHero") {
    metrics.pass = metrics.psnr >= t.psnr && metrics.p99 <= t.p99;
  } else if (faceRole === "faceHeroMask") {
    metrics.pass = metrics.psnr >= t.psnr && metrics.p99 <= t.p99 && metrics.flips <= t.flips;
  } else if (faceRole === "faceHeroBlend") {
    metrics.pass = metrics.psnr >= t.psnr && metrics.p99 <= t.p99 && metrics.alphaPsnr >= t.alphaPsnr;
  }
  return metrics;
}

const faceInflight = new Map();

function encodeFaceUastc(sourceBytes, options, faceCacheDir) {
  const key = createHash("sha256").update(sourceBytes).update(JSON.stringify(options)).update(FACE_SETTINGS_HASH).digest("hex");
  if (!faceInflight.has(key)) {
    faceInflight.set(key, encodeFaceUastcOnce(key, sourceBytes, options, faceCacheDir));
  }
  return faceInflight.get(key);
}

async function encodeFaceUastcOnce(key, sourceBytes, options, faceCacheDir) {
  const trialDir = join(faceCacheDir, "trials");
  mkdirSync(trialDir, { recursive: true });
  const cachedKtx2 = join(faceCacheDir, `${key}.ktx2`);
  const cachedMeta = join(faceCacheDir, `${key}.json`);
  if (existsSync(cachedKtx2) && existsSync(cachedMeta)) {
    return { ...JSON.parse(readFileSync(cachedMeta, "utf8")), bytes: new Uint8Array(readFileSync(cachedKtx2)), cached: true };
  }

  const decodedSrc = await decodeImage(sourceBytes);
  const sourceSize = [decodedSrc.width, decodedSrc.height];
  const image = await alignToBlocks(options.resize ? await resizeImage(decodedSrc, options.resize) : decodedSrc);
  const normal = options.faceRole === "faceHeroNormal";

  const alignedFlag = decodedSrc.width % 4 || decodedSrc.height % 4 ? "|align4" : "";
  const trialBase = createHash("sha256")
    .update(sourceBytes)
    .update(`${options.srgb ? "srgb" : "linear"}|${ENCODER_VERSION}${alignedFlag}|${options.resize ? options.resize.join("x") : "full"}|mip${MIP_FILTER}${normal ? "|renormalize" : ""}|facev1`)
    .digest("hex");

  const trials = [];
  for (const candidate of FACE_UASTC_CANDIDATES) {
    const t0 = Date.now();
    const trialPath = join(trialDir, `${trialBase}-${candidate}.ktx2`);
    let bytes = existsSync(trialPath) ? new Uint8Array(readFileSync(trialPath)) : null;
    if (!bytes) {
      bytes = await encodeKtx2(image, candidate, { srgb: options.srgb, normal });
      writeFileSync(`${trialPath}.part`, bytes);
      renameSync(`${trialPath}.part`, trialPath);
    }
    const transcoded = await decodeKtx2(bytes);
    const metrics = measureFaceQuality(options.faceRole, image, transcoded, options.alphaCutoff);
    trials.push({ candidate, bytes: bytes.byteLength, metrics, seconds: (Date.now() - t0) / 1000, data: bytes });
    if (metrics.pass) break;
  }

  const chosen = trials.find((t) => t.metrics.pass) ?? trials[trials.length - 1];
  const meta = {
    candidate: chosen.candidate,
    passed: chosen.metrics.pass,
    width: image.width,
    height: image.height,
    sourceSize,
    resizedFrom: image.resizedFrom ?? null,
    trials: trials.map(({ data: _data, ...rest }) => rest),
  };

  writeFileSync(`${cachedKtx2}.part`, chosen.data);
  renameSync(`${cachedKtx2}.part`, cachedKtx2);
  writeFileSync(`${cachedMeta}.part`, JSON.stringify(meta));
  renameSync(`${cachedMeta}.part`, cachedMeta);

  return { ...meta, bytes: chosen.data, cached: false };
}

// ── 지오메트리 스킨(조인트·가중치) & 애니메이션 회전 양자화 ──
function isolateAccessor(document, accessor, owner) {
  const nonRootParents = accessor.listParents().filter((p) => p.propertyType !== PropertyType.ROOT);
  if (nonRootParents.length <= 1) return accessor;
  const copy = document
    .createAccessor(accessor.getName())
    .setType(accessor.getType())
    .setNormalized(accessor.getNormalized())
    .setBuffer(accessor.getBuffer())
    .setArray(accessor.getArray().slice());
  owner.swap(accessor, copy);
  return copy;
}

/**
 * 스킨 조인트·가중치를 glTF 2.0 코어 규격의 고밀도 정수 타입으로 정리한다.
 * - JOINTS_*: 최대 인덱스가 255 이하이면 Uint8Array (4B/정점)
 * - WEIGHTS_*: Float32 -> 정규화 Uint16Array (8B/정점, 최대 나머지 반올림으로 합=65535 정확 보장, 언더플로 없음)
 */
function compactSkinAttributes(document) {
  let jointsNarrowed = 0;
  let weightsQuantized = 0;

  for (const mesh of document.getRoot().listMeshes()) {
    for (const prim of mesh.listPrimitives()) {
      const semantics = prim.listSemantics();

      // 1. JOINTS_* -> Uint8Array (본 수 <= 256)
      for (const semantic of semantics) {
        if (!semantic.startsWith("JOINTS_")) continue;
        const acc = prim.getAttribute(semantic);
        const arr = acc?.getArray();
        if (!arr || acc.getComponentType() === 5121) continue;
        let maxJoint = 0;
        for (let i = 0; i < arr.length; i++) if (arr[i] > maxJoint) maxJoint = arr[i];
        if (maxJoint <= 255) {
          const target = isolateAccessor(document, acc, prim);
          target.setArray(Uint8Array.from(arr)).setNormalized(false);
          jointsNarrowed++;
        }
      }

      // 2. WEIGHTS_* -> 정규화 Uint16Array (최대 나머지 반올림으로 정점당 가중치 합 = 1.0 정확 보존)
      const weightSemantics = semantics.filter((s) => s.startsWith("WEIGHTS_")).sort();
      if (!weightSemantics.length) continue;
      const weightAccessors = weightSemantics.map((s) => prim.getAttribute(s));
      if (!weightAccessors.every((a) => a && a.getComponentType() === 5126 && a.getType() === "VEC4")) continue;

      const vertexCount = weightAccessors[0].getCount();
      const setCount = weightAccessors.length;
      const stride = setCount * 4;

      const jointAccessors = weightSemantics.map((s) => {
        const jAcc = prim.getAttribute(s.replace(/^WEIGHTS_/, "JOINTS_"));
        return jAcc ? isolateAccessor(document, jAcc, prim) : null;
      });
      const isolatedWeights = weightAccessors.map((a) => isolateAccessor(document, a, prim));
      const srcFloats = isolatedWeights.map((a) => a.getArray());
      const dstU16s = isolatedWeights.map(() => new Uint16Array(vertexCount * 4));
      const jointArrays = jointAccessors.map((a) => a?.getArray() ?? null);

      const raw = new Float64Array(stride);
      const floored = new Int32Array(stride);
      const frac = new Float64Array(stride);
      const order = new Int32Array(stride);

      for (let v = 0; v < vertexCount; v++) {
        let sum = 0;
        for (let s = 0; s < setCount; s++) {
          const base = v * 4;
          for (let c = 0; c < 4; c++) {
            const val = srcFloats[s][base + c];
            const clamped = Number.isFinite(val) && val > 0 ? val : 0;
            raw[s * 4 + c] = clamped;
            sum += clamped;
          }
        }
        if (sum <= 0) {
          for (let s = 0; s < setCount; s++) {
            const base = v * 4;
            dstU16s[s].fill(0, base, base + 4);
            if (jointArrays[s]) jointArrays[s].fill(0, base, base + 4);
          }
          continue;
        }

        let qSum = 0;
        for (let k = 0; k < stride; k++) {
          const scaled = (raw[k] / sum) * 65535;
          const f = Math.min(65535, Math.floor(scaled));
          floored[k] = f;
          frac[k] = scaled - f;
          order[k] = k;
          qSum += f;
        }

        const remainder = 65535 - qSum;
        if (remainder > 0) {
          // 결정적 정렬: 소수부 큰 순서, 동률이면 인덱스 작은 순서.
          order.sort((a, b) => frac[b] - frac[a] || a - b);
          for (let r = 0; r < remainder; r++) {
            const idx = order[r];
            if (floored[idx] < 65535) floored[idx]++;
          }
        }

        for (let s = 0; s < setCount; s++) {
          const base = v * 4;
          for (let c = 0; c < 4; c++) {
            const q = floored[s * 4 + c];
            dstU16s[s][base + c] = q;
            if (q === 0 && jointArrays[s]) jointArrays[s][base + c] = 0;
          }
        }
      }

      for (let s = 0; s < setCount; s++) {
        isolatedWeights[s].setArray(dstU16s[s]).setNormalized(true);
        weightsQuantized++;
      }
    }
  }

  return { jointsNarrowed, weightsQuantized };
}

/**
 * 애니메이션 회전(quaternion VEC4) 출력 접근자를 정규화 Int16Array([-32767..32767])로 양자화한다.
 * - glTF 2.0 코어 규격 및 Three.js GLTFLoader 에서 네이티브 지원 (각도 오차 ~0.003도 미만)
 * - 연속 키프레임의 반구 부호(q vs -q)를 정렬해 슬러프 최단 경로와 meshopt 델타 압축률을 극대화한다.
 */
function quantizeAnimationRotations(document) {
  // 각 output 접근자가 어떤 targetPath 에서 쓰이는지 먼저 전역 수집한다.
  const outputPaths = new Map();
  const outputInterpolations = new Map();
  for (const anim of document.getRoot().listAnimations()) {
    const samplerPaths = new Map();
    for (const channel of anim.listChannels()) {
      const sampler = channel.getSampler();
      if (!sampler) continue;
      const set = samplerPaths.get(sampler) ?? new Set();
      set.add(channel.getTargetPath());
      samplerPaths.set(sampler, set);
    }
    for (const sampler of anim.listSamplers()) {
      const out = sampler.getOutput();
      if (!out) continue;
      const paths = outputPaths.get(out) ?? new Set();
      for (const p of samplerPaths.get(sampler) ?? []) paths.add(p);
      outputPaths.set(out, paths);
      const interps = outputInterpolations.get(out) ?? new Set();
      interps.add(sampler.getInterpolation());
      outputInterpolations.set(out, interps);
    }
  }

  let quantizedAccessors = 0;
  for (const [accessor, paths] of outputPaths) {
    if (paths.size !== 1 || !paths.has("rotation")) continue;
    if (outputInterpolations.get(accessor)?.has("CUBICSPLINE")) continue;
    if (accessor.getType() !== "VEC4" || accessor.getComponentType() !== 5126) continue;
    // 메쉬/스킨 등 애니메이션 외 다른 부모가 있으면 건드리지 않는다.
    const nonSamplerParent = accessor
      .listParents()
      .some((p) => p.propertyType !== PropertyType.ROOT && p.propertyType !== PropertyType.ANIMATION_SAMPLER);
    if (nonSamplerParent) continue;

    const src = accessor.getArray();
    const count = accessor.getCount();
    const dst = new Int16Array(count * 4);
    let px = 0;
    let py = 0;
    let pz = 0;
    let pw = 1;

    for (let i = 0; i < count; i++) {
      const o = i * 4;
      let x = src[o];
      let y = src[o + 1];
      let z = src[o + 2];
      let w = src[o + 3];
      const len = Math.hypot(x, y, z, w);
      if (len > 1e-6) {
        x /= len;
        y /= len;
        z /= len;
        w /= len;
      } else {
        x = 0;
        y = 0;
        z = 0;
        w = 1;
      }
      if (i > 0 && x * px + y * py + z * pz + w * pw < 0) {
        x = -x;
        y = -y;
        z = -z;
        w = -w;
      }
      px = x;
      py = y;
      pz = z;
      pw = w;

      dst[o] = Math.max(-32767, Math.min(32767, Math.round(x * 32767)));
      dst[o + 1] = Math.max(-32767, Math.min(32767, Math.round(y * 32767)));
      dst[o + 2] = Math.max(-32767, Math.min(32767, Math.round(z * 32767)));
      dst[o + 3] = Math.max(-32767, Math.min(32767, Math.round(w * 32767)));
    }

    accessor.setArray(dst).setNormalized(true);
    quantizedAccessors++;
  }

  return { quantizedAccessors };
}

/** compressGlb 접근자 리포트를 속성 종류별로 요약한다. */
function precisionSummary(accessors) {
  const summary = {};
  for (const a of accessors) {
    const key = a.use.startsWith("TEXCOORD")
      ? "texcoord"
      : a.use.startsWith("COLOR")
        ? "color"
        : a.use.startsWith("WEIGHTS")
          ? "weights"
          : a.use.startsWith("JOINTS")
            ? "joints"
            : a.use.split("/")[0].toLowerCase();
    const entry = (summary[key] ??= { filter: new Set(), bits: new Set(), maxError: 0, decoded: 0, compressed: 0 });
    entry.filter.add(a.filter);
    if (a.bits) entry.bits.add(a.bits);
    entry.maxError = Math.max(entry.maxError, a.maxError);
    entry.decoded += a.decoded;
    entry.compressed += a.compressed;
  }
  return Object.fromEntries(
    Object.entries(summary).map(([k, v]) => [
      k,
      {
        filter: [...v.filter].sort().join("+"),
        bits: [...v.bits].sort((a, b) => a - b),
        maxError: v.maxError,
        decoded: v.decoded,
        compressed: v.compressed,
      },
    ]),
  );
}

function formatQualityMetrics(trial) {
  const m = trial?.metrics;
  if (!m) return "-";
  if (m.meanDeg !== undefined) return `mean ${m.meanDeg}° (p99 ${m.p99Deg}°)`;
  const parts = [];
  if (m.psnr !== undefined) parts.push(`PSNR ${m.psnr}dB`);
  if (m.p99 !== undefined) parts.push(`p99 ${m.p99}`);
  if (m.flips !== undefined) parts.push(`flips ${(m.flips * 100).toFixed(2)}%`);
  if (m.alphaPsnr !== undefined) parts.push(`aPSNR ${m.alphaPsnr}dB`);
  return parts.join(", ");
}

// ── 출력 GLB 재독입 검증 (gltf-transform + KTX2 트랜스코드) ──
async function verifyOutputGlb(io, outGlb, sourceSnapshot, encodedTexturesMeta) {
  const problems = [];
  const warnings = [];

  let verifyDoc;
  try {
    verifyDoc = await io.readBinary(outGlb);
    verifyDoc.setLogger(quiet);
  } catch (error) {
    problems.push(`gltf-transform 재독입 실패: ${error.message}`);
    return { passed: false, after: null, verifiedTextures: [], problems, warnings, overSizeWarning: outGlb.byteLength > warnLimitBytes };
  }

  const after = inspectDocumentStructure(verifyDoc, outGlb, { ktx2GpuBytes });
  const { json: outJson } = parseGlb(outGlb);

  // 1. 메쉬·삼각형 존재 및 이름 동일성
  if (after.names.meshes.length === 0) problems.push("출력 GLB 에 메쉬가 없습니다");
  compareNameMultisets("메쉬", sourceSnapshot.names.meshes, after.names.meshes, problems);
  if (after.stats.triangles !== sourceSnapshot.stats.triangles) {
    problems.push(`삼각형 수 불일치 (${sourceSnapshot.stats.triangles} -> ${after.stats.triangles})`);
  }

  // 2. 스킨·본 수 동일성
  if (after.skins.count === 0) problems.push("출력 GLB 에 스킨이 없습니다");
  if (after.skins.count !== sourceSnapshot.skins.count) {
    problems.push(`스킨 수 불일치 (${sourceSnapshot.skins.count} -> ${after.skins.count})`);
  }
  if (after.skins.boneCount !== sourceSnapshot.skins.boneCount) {
    problems.push(`본 수 불일치 (${sourceSnapshot.skins.boneCount} -> ${after.skins.boneCount})`);
  }
  const skinPairs = Math.min(sourceSnapshot.skins.perSkin.length, after.skins.perSkin.length);
  for (let i = 0; i < skinPairs; i++) {
    const bSkin = sourceSnapshot.skins.perSkin[i];
    const aSkin = after.skins.perSkin[i];
    if (bSkin.jointCount !== aSkin.jointCount) {
      problems.push(`스킨[${i}] 조인트 수 불일치 (${bSkin.jointCount} -> ${aSkin.jointCount})`);
    }
    compareNameMultisets(`스킨[${i}] 본`, bSkin.jointNames, aSkin.jointNames, problems);
  }

  // 3. 애니메이션 이름 동일성 + 필수 4종(idle, greet, listen, walk) 존재 확인
  const beforeAnimNames = sourceSnapshot.animations.map((a) => a.name);
  const afterAnimNames = after.animations.map((a) => a.name);
  compareNameMultisets("애니메이션", beforeAnimNames, afterAnimNames, problems);
  const animMap = new Map(after.animations.map((a) => [a.name, a]));
  for (const req of REQUIRED_ANIMATIONS) {
    const found = animMap.get(req);
    if (!found) {
      problems.push(`필수 애니메이션 "${req}" 누락`);
    } else if (found.channels <= 0) {
      problems.push(`애니메이션 "${req}" 채널이 비어 있습니다`);
    }
  }

  // 4. 재질·노드 이름 동일성
  compareNameMultisets("재질", sourceSnapshot.names.materials, after.names.materials, problems);
  compareNameMultisets("노드", sourceSnapshot.names.nodes, after.names.nodes, problems);

  // 5. 모든 이미지가 GLB 내부에 내장돼 있는지 확인
  const externalImages = (outJson.images ?? []).filter((img) => img.uri !== undefined || img.bufferView === undefined);
  if (externalImages.length > 0) {
    problems.push(`외부 URI 이미지 ${externalImages.length}개 발견 (내장 전용 규약 위반)`);
  }

  // 6. 재독입한 텍스처별 형식·해상도·KTX2 디코딩 검증
  const verifiedTextures = [];
  const docTextures = verifyDoc.getRoot().listTextures();
  for (let i = 0; i < docTextures.length; i++) {
    const tex = docTextures[i];
    const texBytes = tex.getImage();
    const mimeType = tex.getMimeType();
    const meta = encodedTexturesMeta[i] ?? null;
    const name = tex.getName() || meta?.name || `texture_${i}`;

    if (!texBytes || texBytes.byteLength === 0) {
      problems.push(`텍스처 "${name}" 이미지 데이터가 비어 있습니다`);
      continue;
    }

    let format = mimeType.replace(/^image\//, "").toUpperCase();
    let width = 0;
    let height = 0;
    let levels = 1;
    let srgb = meta?.srgb ?? null;
    let gpuBytes = 0;

    if (mimeType === "image/ktx2") {
      try {
        const decoded = await decodeKtx2(texBytes);
        width = decoded.width;
        height = decoded.height;
        levels = decoded.levels;
        srgb = decoded.srgb;
        format = decoded.uastc ? "KTX2/UASTC" : "KTX2/ETC1S";
        gpuBytes = ktx2GpuBytes(texBytes);
        if (width % 4 !== 0 || height % 4 !== 0) {
          problems.push(`텍스처 "${name}" 해상도 ${width}x${height} 가 4의 배수가 아닙니다`);
        }
        if (levels < 1) {
          problems.push(`텍스처 "${name}" 밉 레벨이 없습니다`);
        }
      } catch (error) {
        problems.push(`텍스처 "${name}" KTX2 트랜스코드 검증 실패: ${error.message}`);
      }
    } else {
      const [w, h] = tex.getSize() ?? imageSize(texBytes, mimeType);
      width = w;
      height = h;
      gpuBytes = Math.round(w * h * 4 * (4 / 3));
    }

    if (meta?.maxDim && (width > meta.maxDim || height > meta.maxDim)) {
      problems.push(`텍스처 "${name}" 해상도 ${width}x${height} 가 상한 ${meta.maxDim}px 를 초과했습니다`);
    }

    verifiedTextures.push({
      index: i,
      name,
      category: meta?.category ?? "other",
      role: meta?.role ?? "unknown",
      upgradedFrom: meta?.upgradedFrom ?? null,
      slots: meta?.slots ?? [],
      materials: meta?.materials ?? [],
      mimeType,
      format,
      sourceSize: meta?.sourceSize ?? [width, height],
      width,
      height,
      levels,
      srgb,
      sourceBytes: meta?.sourceBytes ?? texBytes.byteLength,
      bytes: texBytes.byteLength,
      gpuBytes,
      candidate: meta?.candidate ?? null,
      passed: meta?.passed ?? true,
      cached: meta?.cached ?? false,
      trials: meta?.trials ?? [],
    });
  }

  // 7. 8MB 초과 경고 (실패 아님)
  const overSizeWarning = outGlb.byteLength > warnLimitBytes;
  if (overSizeWarning) {
    warnings.push(`파일 크기 ${MB(outGlb.byteLength)} MB 가 목표 상한 ${warnLimitMb.toFixed(2)} MB 를 초과했습니다 (경고)`);
  }

  return {
    passed: problems.length === 0,
    after,
    verifiedTextures,
    problems,
    warnings,
    overSizeWarning,
  };
}

// ── 메인 실행 ──
async function main() {
  const startedAt = Date.now();
  const dateStamp = localDateStamp(new Date(startedAt));

  await MeshoptDecoder.ready;
  await MeshoptEncoder.ready;

  const io = new NodeIO()
    .registerExtensions(ALL_EXTENSIONS)
    .registerDependencies({ "meshopt.decoder": MeshoptDecoder, "meshopt.encoder": MeshoptEncoder })
    .setVertexLayout(VertexLayout.SEPARATE);

  const targets = discoverCharacters(sourceDir, onlyArg);
  console.log(`안내원 GLB 최적화 시작: ${targets.length}명 (${targets.map((t) => t.id).join(", ")})`);
  console.log(`입력: ${sourceDir}`);
  console.log(`출력: ${outDir}${dryRun ? " (dry-run)" : ""}`);

  // 1단계: 모든 입력 GLB 로드 + 지오메트리/애니메이션 최적화 + 텍스처 작업 계획 수집
  const loaded = [];
  for (const { id, sourcePath } of targets) {
    const t0 = Date.now();
    const sourceBytes = new Uint8Array(readFileSync(sourcePath));
    const document = await io.readBinary(sourceBytes);
    document.setLogger(quiet);

    const sourceSnapshot = inspectDocumentStructure(document, sourceBytes);

    // 입력이 이미 meshopt 압축돼 있었다면 해제 후 재압축한다.
    for (const ext of document.getRoot().listExtensionsUsed()) {
      if (ext.extensionName === "EXT_meshopt_compression") ext.dispose();
    }

    // weld -> 애니메이션 리샘플/회전 양자화 -> 스킨 조인트/가중치 컴팩트 -> dedup -> prune -> reorder
    await document.transform(
      weld(),
      resample({ tolerance: 1e-4, cleanup: false }),
    );
    const animQuant = quantizeAnimationRotations(document);
    const skinCompact = compactSkinAttributes(document);
    await document.transform(
      dedup({ keepUniqueNames: true }),
      prune({
        propertyTypes: [
          PropertyType.ACCESSOR,
          PropertyType.BUFFER,
          PropertyType.TEXTURE,
          PropertyType.PRIMITIVE,
          PropertyType.PRIMITIVE_TARGET,
        ],
        keepLeaves: true,
        keepAttributes: false,
        keepSolidTextures: true,
        keepExtras: true,
      }),
      reorder({ encoder: MeshoptEncoder, target: "size", cleanup: false }),
      prune({
        propertyTypes: [PropertyType.ACCESSOR],
        keepLeaves: true,
        keepAttributes: true,
        keepIndices: true,
        keepSolidTextures: true,
        keepExtras: true,
      }),
    );

    const jobs = textureJobs(document, { isHero: () => false, isOverride: () => false });
    for (let idx = 0; idx < jobs.length; idx++) {
      const job = jobs[idx];
      const materials = textureMaterialNames(document, job.texture);
      const category = classifyTextureCategory(job.name, materials);
      const maxDim = RESOLUTION_CAPS[category];
      const rawBytes = job.texture.getImage();
      const rawSize = job.texture.getSize() ?? (rawBytes ? imageSize(rawBytes, job.texture.getMimeType()) : [0, 0]);
      const resize = capResolution(rawSize, maxDim);
      const isFacePriority =
        category === "face" && (job.role === "colour" || job.role === "normal" || job.role === "mask" || job.role === "blend");

      job.index = idx;
      job.materials = materials;
      job.category = category;
      job.maxDim = maxDim;
      job.sourceSize = rawSize;
      job.resize = resize;
      job.isFacePriority = isFacePriority;
    }

    loaded.push({ id, sourcePath, sourceSnapshot, document, jobs, animQuant, skinCompact, started: t0, encodedTexturesMeta: [] });
  }

  // 2단계: 텍스처 KTX2 인코딩 (비-얼굴은 TexturePool 병렬 + ETC1S->UASTC 자동 승격, 얼굴 BC/Normal은 약한 RDO UASTC)
  const texCacheDir = join(cacheRoot, "textures");
  const faceCacheDir = join(cacheRoot, "characters");
  const pool = new TexturePool({ cacheDir: texCacheDir, workers: workerCount });

  const nonFaceTasks = [];
  const faceTasks = [];
  for (const entry of loaded) {
    for (const job of entry.jobs) {
      if (job.skip) continue;
      if (job.isFacePriority) faceTasks.push({ entry, job });
      else nonFaceTasks.push({ entry, job });
    }
  }

  const totalTex = nonFaceTasks.length + faceTasks.length;
  console.log(`\n텍스처 ${totalTex}장 KTX2 인코딩 중 (워커 ${pool.size}개, 얼굴 UASTC ${faceTasks.length}장 / 일반 ${nonFaceTasks.length}장, 캐시 재사용)...`);
  let doneTex = 0;
  const texStart = Date.now();
  const markDone = () => {
    doneTex++;
    if (doneTex % 15 === 0 || doneTex === totalTex) {
      console.log(`  텍스처 진행: ${doneTex}/${totalTex} (${((Date.now() - texStart) / 1000).toFixed(1)}s)`);
    }
  };

  try {
    // 일반 텍스처 병렬 인코딩 + 품질 미달 시 UASTC 승격
    const nonFacePromise = Promise.all(
      nonFaceTasks.map(async ({ entry, job }) => {
        const source = job.texture.getImage();
        const etcResult = await pool.encode(source, {
          role: job.role,
          srgb: job.srgb,
          alphaCutoff: job.alphaCutoff,
          channels: job.channels,
          resize: job.resize ?? null,
        });

        let finalResult = etcResult;
        let finalRole = job.role;
        let upgradedFrom = null;
        let allTrials = etcResult.trials;

        const fallbackRole = FALLBACK_UASTC_ROLE[job.role];
        if (!etcResult.passed && fallbackRole) {
          const uastcResult = await pool.encode(source, {
            role: fallbackRole,
            srgb: job.srgb,
            alphaCutoff: job.alphaCutoff,
            channels: job.channels,
            resize: job.resize ?? null,
          });
          finalResult = uastcResult;
          finalRole = fallbackRole;
          upgradedFrom = job.role;
          allTrials = [...etcResult.trials, ...uastcResult.trials];
        }

        applyKtx2(entry.document, job, finalResult.bytes);
        job.texture.setURI("");
        entry.encodedTexturesMeta[job.index] = {
          name: job.name,
          category: job.category,
          maxDim: job.maxDim,
          role: finalRole,
          upgradedFrom,
          slots: job.slots,
          materials: job.materials,
          srgb: job.srgb,
          sourceSize: finalResult.sourceSize ?? job.sourceSize,
          sourceBytes: source.byteLength,
          candidate: finalResult.candidate,
          passed: finalResult.passed,
          cached: finalResult.cached,
          trials: allTrials,
        };
        markDone();
      }),
    );

    // 얼굴 BaseColor·Normal 전용 약한 RDO UASTC 인코딩 (메인 스레드 순차 + 캐시)
    const facePromise = (async () => {
      for (const { entry, job } of faceTasks) {
        const source = job.texture.getImage();
        const faceRole = faceRoleFor(job.role);
        const result = await encodeFaceUastc(
          source,
          {
            faceRole,
            srgb: job.srgb,
            alphaCutoff: job.alphaCutoff,
            resize: job.resize ?? null,
          },
          faceCacheDir,
        );
        applyKtx2(entry.document, job, result.bytes);
        job.texture.setURI("");
        entry.encodedTexturesMeta[job.index] = {
          name: job.name,
          category: job.category,
          maxDim: job.maxDim,
          role: faceRole,
          upgradedFrom: null,
          slots: job.slots,
          materials: job.materials,
          srgb: job.srgb,
          sourceSize: result.sourceSize ?? job.sourceSize,
          sourceBytes: source.byteLength,
          candidate: result.candidate,
          passed: result.passed,
          cached: result.cached,
          trials: result.trials,
        };
        markDone();
      }
    })();

    await Promise.all([nonFacePromise, facePromise]);
  } finally {
    await pool.close();
  }

  for (const entry of loaded) {
    finishTextureExtensions(entry.document);
    for (const job of entry.jobs) {
      if (job.skip) {
        entry.encodedTexturesMeta[job.index] ??= {
          name: job.name,
          category: job.category,
          maxDim: job.maxDim,
          role: job.role ?? "skipped",
          upgradedFrom: null,
          slots: job.slots,
          materials: job.materials,
          srgb: job.srgb,
          sourceSize: job.sourceSize,
          sourceBytes: job.texture.getImage()?.byteLength ?? 0,
          candidate: job.skip,
          passed: true,
          cached: false,
          trials: [],
        };
        if (job.skip !== "already KTX2") {
          console.log(`  [${entry.id}] 텍스처 "${job.name}" 건너뜀: ${job.skip}`);
        }
      }
    }
  }

  // 3단계: EXT_meshopt_compression 압축 + gltf-transform 재독입 검증
  const results = [];
  let failed = false;

  for (const entry of loaded) {
    const tCompress = Date.now();
    const plain = await io.writeBinary(entry.document);
    const { glb, accessors } = compressGlb(plain, {
      ...CHARACTER_GEOMETRY_PROFILE,
      encoder: MeshoptEncoder,
      decoder: MeshoptDecoder,
    });

    const hash = sha256(glb);
    const outPath = join(outDir, `crypworld-guide-${entry.id}`, "guide.glb");
    const verification = await verifyOutputGlb(io, glb, entry.sourceSnapshot, entry.encodedTexturesMeta);
    if (!verification.passed) failed = true;

    const seconds = Math.round(((Date.now() - tCompress) / 1000) * 10) / 10;
    results.push({
      id: entry.id,
      sourcePath: entry.sourcePath,
      outPath,
      sha256: hash,
      glb,
      before: entry.sourceSnapshot,
      after: verification.after,
      overSizeWarning: verification.overSizeWarning,
      verification: {
        passed: verification.passed,
        meshesCount: verification.after?.names.meshes.length ?? 0,
        skinsCount: verification.after?.skins.count ?? 0,
        boneCount: verification.after?.skins.boneCount ?? 0,
        animationNames: verification.after?.animations.map((a) => a.name) ?? [],
        hasRequiredAnimations: REQUIRED_ANIMATIONS.every((name) => verification.after?.animations.some((a) => a.name === name)),
        embeddedTexturesOnly: !verification.problems.some((p) => p.includes("외부 URI")),
        allKtx2Valid: !verification.problems.some((p) => p.includes("KTX2")),
        problems: verification.problems,
        warnings: verification.warnings,
      },
      skinCompact: entry.skinCompact,
      animQuant: entry.animQuant,
      precision: precisionSummary(accessors),
      textures: verification.verifiedTextures,
      seconds,
    });
  }

  // 4단계: 표 출력 및 리포트 JSON 저장
  const summaryHeader = "| 캐릭터 | 원본 MB | 압축 MB | 절감률 | 이미지 MB | 지오메트리 MB | GPU 텍스처 MB | 삼각형 | 메쉬 | 스킨(본) | 애니메이션 | 판정 |";
  const summaryRows = [summaryHeader, "|---|---:|---:|---:|---:|---:|---:|---:|---:|---|---:|---|"];
  let totalBefore = 0;
  let totalAfter = 0;
  let totalImgBefore = 0;
  let totalImgAfter = 0;
  let totalGeomBefore = 0;
  let totalGeomAfter = 0;
  let totalGpuBefore = 0;
  let totalGpuAfter = 0;

  for (const r of results) {
    const b = r.before.stats;
    const a = r.after?.stats;
    totalBefore += b.fileBytes;
    totalAfter += a?.fileBytes ?? 0;
    totalImgBefore += b.imageBytes;
    totalImgAfter += a?.imageBytes ?? 0;
    totalGeomBefore += b.geometryBytes;
    totalGeomAfter += a?.geometryBytes ?? 0;
    totalGpuBefore += b.gpuTextureBytes;
    totalGpuAfter += a?.gpuTextureBytes ?? 0;

    const ratio = a ? `${((1 - a.fileBytes / b.fileBytes) * 100).toFixed(1)}%` : "-";
    const status = !r.verification.passed ? "FAIL" : r.overSizeWarning ? `WARN(>${warnLimitMb}MB)` : "OK";
    summaryRows.push(
      `| ${r.id} | ${MB(b.fileBytes)} | ${a ? MB(a.fileBytes) : "-"} | ${ratio} | ${MB(b.imageBytes)} -> ${a ? MB(a.imageBytes) : "-"} | ${MB(b.geometryBytes)} -> ${a ? MB(a.geometryBytes) : "-"} | ${MB(b.gpuTextureBytes)} -> ${a ? MB(a.gpuTextureBytes) : "-"} | ${b.triangles.toLocaleString("en-US")} | ${r.verification.meshesCount} | ${r.verification.skinsCount} (${r.verification.boneCount}) | ${r.verification.animationNames.length} | ${status} |`,
    );
  }
  const totalRatio = totalBefore > 0 ? `${((1 - totalAfter / totalBefore) * 100).toFixed(1)}%` : "-";
  summaryRows.push(
    `| **합계** | ${MB(totalBefore)} | ${MB(totalAfter)} | ${totalRatio} | ${MB(totalImgBefore)} -> ${MB(totalImgAfter)} | ${MB(totalGeomBefore)} -> ${MB(totalGeomAfter)} | ${MB(totalGpuBefore)} -> ${MB(totalGpuAfter)} | - | - | - | - | ${failed ? "FAIL" : "OK"} |`,
  );

  console.log(`\n${summaryRows.join("\n")}\n`);

  // 캐릭터별 텍스처 상세 표
  const texHeader = "| 캐릭터 | 텍스처 | 분류 | 역할 | 해상도 | 형식 | 후보 | 크기 KB (원본->압축) | GPU KB | 품질 지표 | 통과 |";
  const texTable = [texHeader, "|---|---|---|---|---|---|---|---:|---:|---|---|"];
  for (const r of results) {
    for (const t of r.textures) {
      const chosenTrial = t.trials.find((tr) => tr.candidate === t.candidate) ?? t.trials[t.trials.length - 1];
      const srcRes = t.sourceSize ? t.sourceSize.join("x") : "-";
      const outRes = `${t.width}x${t.height}`;
      const resText = srcRes === outRes ? outRes : `${srcRes}->${outRes}`;
      const roleText = t.upgradedFrom ? `${t.upgradedFrom}->${t.role}` : t.role;
      texTable.push(
        `| ${r.id} | ${t.name} | ${t.category} | ${roleText} | ${resText} | ${t.format} | ${t.candidate ?? "-"} | ${KB(t.sourceBytes)} -> ${KB(t.bytes)} | ${KB(t.gpuBytes)} | ${formatQualityMetrics(chosenTrial)} | ${t.passed ? "OK" : "LOW"} |`,
      );
    }
  }
  console.log(`${texTable.join("\n")}\n`);

  // 애니메이션·정밀도·경고·오류·SHA-256 요약
  for (const r of results) {
    const animSummary = (r.after?.animations ?? [])
      .map((a) => {
        const beforeAnim = r.before.animations.find((x) => x.name === a.name);
        return `${a.name}(${a.duration}s, kf ${beforeAnim?.keyframes ?? "?"}->${a.keyframes})`;
      })
      .join(", ");
    console.log(`[${r.id}] 애니메이션: ${animSummary}`);
    console.log(`[${r.id}] SHA-256: ${r.sha256}`);
    for (const w of r.verification.warnings) console.warn(`  [경고] ${r.id}: ${w}`);
    for (const p of r.verification.problems) console.error(`  [실패] ${r.id}: ${p}`);
  }

  // 리포트 JSON 저장 (검증 실패 시에도 진단용으로 저장)
  mkdirSync(reportsDir, { recursive: true });
  const reportPath = join(reportsDir, `${dateStamp}.json`);
  const reportPayload = {
    date: dateStamp,
    generatedAt: new Date().toISOString(),
    source: sourceDir,
    out: outDir,
    dryRun,
    warnLimitBytes,
    ok: !failed,
    durationSeconds: Math.round(((Date.now() - startedAt) / 1000) * 10) / 10,
    characters: results.map(({ glb: _glb, ...rest }) => rest),
  };
  writeFileSync(reportPath, `${JSON.stringify(reportPayload, null, 2)}\n`, "utf8");
  console.log(`\n리포트 저장: ${reportPath}`);

  if (failed) {
    console.error("\noptimize-characters: 검증 실패로 출력 폴더를 변경하지 않았습니다.");
    process.exit(1);
  }

  if (dryRun) {
    console.log("\noptimize-characters: --dry-run 모드이므로 출력 파일을 쓰지 않았습니다.");
    return;
  }

  // 5단계: 출력 파일 원자적 쓰기 (이미 동일 SHA-256 이면 재기록 생략)
  let written = 0;
  let skipped = 0;
  for (const r of results) {
    mkdirSync(dirname(r.outPath), { recursive: true });
    if (existsSync(r.outPath) && sha256(readFileSync(r.outPath)) === r.sha256) {
      skipped++;
      continue;
    }
    const partPath = `${r.outPath}.part`;
    writeFileSync(partPath, r.glb);
    renameSync(partPath, r.outPath);
    written++;
  }
  console.log(`\n완료: ${written}개 파일 기록, ${skipped}개 동일 바이트 유지 -> ${outDir}`);
}

main().catch((error) => {
  console.error("optimize-characters: 예기치 않은 오류:", error?.stack ?? error);
  process.exit(1);
});
