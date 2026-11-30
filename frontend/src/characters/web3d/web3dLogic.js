/**
 * Pure logic for the multi-format Web3D character viewer & upload format detector.
 * Zero Three.js, React, or DOM imports — safe for main bundle, upload modal, and Vitest.
 */

export const VIEWER_TYPES = Object.freeze({
  METAHUMAN_STREAM: "metahuman-stream",
  WEB3D: "web3d",
});

export const WEB3D_SPEED_OPTIONS = Object.freeze([0.5, 1, 1.5]);
export const MAX_UPLOAD_FILE_BYTES = 500 * 1024 * 1024;   // 500 MB
export const MAX_UPLOAD_TOTAL_BYTES = 1024 * 1024 * 1024; // 1 GB

export const SUPPORTED_MODEL_FORMATS = Object.freeze({
  glb: Object.freeze({
    id: "glb",
    ext: ".glb",
    label: "GLB (glTF 2.0 바이너리)",
    shortLabel: "GLB",
    badgeLabel: "실시간 3D · GLB",
    viewer: VIEWER_TYPES.WEB3D,
    accent: "#00d4ff",
    supportsAnimations: true,
    supportsExpressions: false,
    description: "Draco·Meshopt·KTX2 압축과 스키닝·동작을 지원하는 표준 웹 3D 형식",
  }),
  gltf: Object.freeze({
    id: "gltf",
    ext: ".gltf",
    label: "glTF 2.0 (JSON)",
    shortLabel: "glTF",
    badgeLabel: "실시간 3D · glTF",
    viewer: VIEWER_TYPES.WEB3D,
    accent: "#00d4ff",
    supportsAnimations: true,
    supportsExpressions: false,
    description: "외부 버퍼(.bin)와 텍스처를 함께 등록할 수 있는 glTF 2.0 형식",
  }),
  vrm: Object.freeze({
    id: "vrm",
    ext: ".vrm",
    label: "VRM (0.x / 1.0 아바타)",
    shortLabel: "VRM",
    badgeLabel: "실시간 3D · VRM",
    viewer: VIEWER_TYPES.WEB3D,
    accent: "#a855f7",
    supportsAnimations: true,
    supportsExpressions: true,
    description: "MToon 셰이더·표정(블렌드셰이프)·스프링본·시선 추적을 지원하는 휴머노이드 형식",
  }),
  fbx: Object.freeze({
    id: "fbx",
    ext: ".fbx",
    label: "FBX (Autodesk)",
    shortLabel: "FBX",
    badgeLabel: "실시간 3D · FBX",
    viewer: VIEWER_TYPES.WEB3D,
    accent: "#3b82f6",
    supportsAnimations: true,
    supportsExpressions: false,
    description: "스키닝·동작·임베드 및 외부 텍스처를 지원하는 범용 DCC 교환 형식",
  }),
  obj: Object.freeze({
    id: "obj",
    ext: ".obj",
    label: "OBJ (+ MTL)",
    shortLabel: "OBJ",
    badgeLabel: "실시간 3D · OBJ",
    viewer: VIEWER_TYPES.WEB3D,
    accent: "#10b981",
    supportsAnimations: false,
    supportsExpressions: false,
    description: "정적 메쉬 형식 (MTL·텍스처 파일을 함께 등록하면 재질이 자동 연결됩니다)",
  }),
  dae: Object.freeze({
    id: "dae",
    ext: ".dae",
    label: "DAE (Collada)",
    shortLabel: "DAE",
    badgeLabel: "실시간 3D · DAE",
    viewer: VIEWER_TYPES.WEB3D,
    accent: "#f59e0b",
    supportsAnimations: true,
    supportsExpressions: false,
    description: "스키닝과 동작을 지원하는 XML 기반 Collada 교환 형식",
  }),
  ply: Object.freeze({
    id: "ply",
    ext: ".ply",
    label: "PLY (메쉬·포인트 클라우드)",
    shortLabel: "PLY",
    badgeLabel: "실시간 3D · PLY",
    viewer: VIEWER_TYPES.WEB3D,
    accent: "#ec4899",
    supportsAnimations: false,
    supportsExpressions: false,
    description: "정점 색상 메쉬 및 3D 스캔 포인트 클라우드 형식",
  }),
  stl: Object.freeze({
    id: "stl",
    ext: ".stl",
    label: "STL (3D 조형·스캔)",
    shortLabel: "STL",
    badgeLabel: "실시간 3D · STL",
    viewer: VIEWER_TYPES.WEB3D,
    accent: "#6366f1",
    supportsAnimations: false,
    supportsExpressions: false,
    description: "바이너리·ASCII 3D 프린팅 및 조형 메쉬 형식",
  }),
});

export const SUPPORTED_MODEL_EXTENSIONS = Object.freeze(
  Object.values(SUPPORTED_MODEL_FORMATS).map((entry) => entry.ext),
);

const EXTRA_ROLES = Object.freeze({
  ".png": { role: "texture", label: "텍스처" },
  ".jpg": { role: "texture", label: "텍스처" },
  ".jpeg": { role: "texture", label: "텍스처" },
  ".webp": { role: "texture", label: "텍스처" },
  ".ktx2": { role: "texture", label: "KTX2 텍스처" },
  ".tga": { role: "texture", label: "TGA 텍스처" },
  ".bmp": { role: "texture", label: "텍스처" },
  ".gif": { role: "texture", label: "텍스처" },
  ".mtl": { role: "material", label: "MTL 재질" },
  ".bin": { role: "buffer", label: "glTF 버퍼" },
  ".bvh": { role: "animation", label: "BVH 동작" },
  ".glb": { role: "animation", label: "GLB 추가 동작" },
  ".fbx": { role: "animation", label: "FBX 추가 동작" },
});

export const ALLOWED_EXTRA_EXTENSIONS = Object.freeze(Object.keys(EXTRA_ROLES));

const UNSUPPORTED_GUIDANCE = Object.freeze({
  ".blend": "Blender 원본 파일(.blend)은 브라우저에서 바로 열 수 없습니다. Blender에서 GLB(.glb) 또는 FBX(.fbx)로 내보낸 뒤 등록해 주세요.",
  ".max": "3ds Max 프로젝트 파일(.max)은 브라우저에서 바로 열 수 없습니다. GLB(.glb) 또는 FBX(.fbx)로 내보낸 뒤 등록해 주세요.",
  ".ma": "Maya 프로젝트 파일(.ma)은 브라우저에서 바로 열 수 없습니다. GLB(.glb) 또는 FBX(.fbx)로 내보낸 뒤 등록해 주세요.",
  ".mb": "Maya 프로젝트 파일(.mb)은 브라우저에서 바로 열 수 없습니다. GLB(.glb) 또는 FBX(.fbx)로 내보낸 뒤 등록해 주세요.",
  ".c4d": "Cinema 4D 파일(.c4d)은 브라우저에서 바로 열 수 없습니다. GLB(.glb) 또는 FBX(.fbx)로 내보낸 뒤 등록해 주세요.",
  ".zpr": "ZBrush 프로젝트 파일(.zpr)은 브라우저에서 바로 열 수 없습니다. GLB(.glb) 또는 OBJ/FBX로 내보낸 뒤 등록해 주세요.",
  ".ztl": "ZBrush 툴 파일(.ztl)은 브라우저에서 바로 열 수 없습니다. GLB(.glb) 또는 OBJ/FBX로 내보낸 뒤 등록해 주세요.",
  ".uasset": "언리얼 엔진 전용 자산(.uasset)은 웹 뷰어로 열 수 없습니다. 메타휴먼은 언리얼 스트리밍 쇼룸에 따로 등록해야 합니다.",
  ".umap": "언리얼 엔진 맵 파일(.umap)은 웹 뷰어로 열 수 없습니다. 메타휴먼은 언리얼 스트리밍 쇼룸에 따로 등록해야 합니다.",
  ".uproject": "언리얼 엔진 프로젝트 파일(.uproject)은 웹 뷰어로 열 수 없습니다. 메타휴먼은 언리얼 스트리밍 쇼룸에 따로 등록해야 합니다.",
  ".usd": "USD 형식(.usd)은 현재 웹 뷰어에서 지원하지 않습니다. GLB(.glb) 또는 FBX(.fbx)로 변환해 등록해 주세요.",
  ".usda": "USD 형식(.usda)은 현재 웹 뷰어에서 지원하지 않습니다. GLB(.glb) 또는 FBX(.fbx)로 변환해 등록해 주세요.",
  ".usdc": "USD 형식(.usdc)은 현재 웹 뷰어에서 지원하지 않습니다. GLB(.glb) 또는 FBX(.fbx)로 변환해 등록해 주세요.",
  ".usdz": "USDZ 형식(.usdz)은 현재 웹 뷰어에서 지원하지 않습니다. GLB(.glb)로 변환해 등록해 주세요.",
  ".zip": "압축 파일(.zip)은 바로 등록할 수 없습니다. 압축을 푼 뒤 모델 파일과 텍스처/MTL 파일을 함께 선택해 올려 주세요.",
  ".rar": "압축 파일(.rar)은 바로 등록할 수 없습니다. 압축을 푼 뒤 모델 파일을 올려 주세요.",
  ".7z": "압축 파일(.7z)은 바로 등록할 수 없습니다. 압축을 푼 뒤 모델 파일을 올려 주세요.",
});

export const VRM_EXPRESSION_LABELS = Object.freeze({
  neutral: "기본",
  happy: "기쁨",
  joy: "기쁨",
  angry: "화남",
  sad: "슬픔",
  sorrow: "슬픔",
  relaxed: "편안함",
  fun: "즐거움",
  surprised: "놀람",
  blink: "깜박임",
  blinkLeft: "왼쪽 윙크",
  blinkRight: "오른쪽 윙크",
  aa: "입모양 아",
  ih: "입모양 이",
  ou: "입모양 우",
  ee: "입모양 에",
  oh: "입모양 오",
  lookUp: "위 보기",
  lookDown: "아래 보기",
  lookLeft: "왼쪽 보기",
  lookRight: "오른쪽 보기",
});

export function getExtension(filename) {
  if (typeof filename !== "string") return "";
  const clean = filename.trim().split(/[?#]/)[0];
  const base = clean.split(/[\\/]/).pop() || "";
  const dot = base.lastIndexOf(".");
  if (dot <= 0) return "";
  return base.slice(dot).toLowerCase();
}

export function getUnsupportedFormatMessage(ext) {
  const lower = (ext || "").toLowerCase();
  if (lower && UNSUPPORTED_GUIDANCE[lower]) return UNSUPPORTED_GUIDANCE[lower];
  const supported = Object.values(SUPPORTED_MODEL_FORMATS)
    .map((f) => f.shortLabel)
    .join(", ");
  if (lower) {
    return `'${lower}' 형식은 지원하지 않습니다. 지원 형식(${supported})으로 변환해 등록해 주세요.`;
  }
  return `파일 형식을 확인할 수 없습니다. 지원 형식(${supported}) 파일을 선택해 주세요.`;
}

function bytesToAscii(bytes, maxLen = 256) {
  if (!(bytes instanceof Uint8Array) || bytes.length === 0) return "";
  const len = Math.min(bytes.length, maxLen);
  let out = "";
  for (let i = 0; i < len; i += 1) {
    out += String.fromCharCode(bytes[i]);
  }
  return out;
}

function hasNullByte(bytes) {
  for (let i = 0; i < bytes.length; i += 1) {
    if (bytes[i] === 0) return true;
  }
  return false;
}

function stripUtf8BomAndWs(text) {
  const withoutBom = text.startsWith("\u00ef\u00bb\u00bf") ? text.slice(3) : text;
  return withoutBom.trimStart();
}

function verifyMagicBytes(format, headerBytes) {
  if (!(headerBytes instanceof Uint8Array) || headerBytes.length === 0) {
    return { ok: true, reason: "" };
  }
  const text = bytesToAscii(headerBytes, 512);
  const trimmed = stripUtf8BomAndWs(text);
  const lower = trimmed.toLowerCase();

  if (format === "glb" || format === "vrm") {
    if (headerBytes.length >= 4 && text.startsWith("glTF")) {
      return { ok: true, reason: "" };
    }
    return {
      ok: false,
      reason: `${format.toUpperCase()} 파일 헤더(glTF 바이너리 서명)가 올바르지 않습니다. 파일이 손상되었거나 확장자만 바뀐 파일입니다.`,
    };
  }

  if (format === "gltf") {
    if (!hasNullByte(headerBytes) && trimmed.startsWith("{")) {
      return { ok: true, reason: "" };
    }
    return { ok: false, reason: "glTF 파일은 유효한 JSON 텍스트 형식이어야 합니다." };
  }

  if (format === "fbx") {
    if (text.startsWith("Kaydara FBX Binary")) return { ok: true, reason: "" };
    if (!hasNullByte(headerBytes) && lower.includes("fbx")) return { ok: true, reason: "" };
    return { ok: false, reason: "FBX 파일 헤더가 올바르지 않습니다. 바이너리 또는 ASCII FBX 파일인지 확인해 주세요." };
  }

  if (format === "ply") {
    if (text.startsWith("ply\n") || text.startsWith("ply\r\n") || text.startsWith("ply ")) {
      return { ok: true, reason: "" };
    }
    return { ok: false, reason: "PLY 파일 헤더('ply')가 올바르지 않습니다." };
  }

  if (format === "dae") {
    if (!hasNullByte(headerBytes) && (lower.startsWith("<?xml") || lower.startsWith("<collada"))) {
      return { ok: true, reason: "" };
    }
    return { ok: false, reason: "DAE(Collada) XML 형식이 올바르지 않습니다." };
  }

  if (format === "obj") {
    const looksHtml = /^(?:<!doctype|<html|<script|<svg)/i.test(trimmed);
    const looksBinaryMagic =
      text.startsWith("MZ") ||
      text.startsWith("PK\x03\x04") ||
      text.startsWith("\x89PNG") ||
      text.startsWith("%PDF-");
    if (!hasNullByte(headerBytes) && !looksHtml && !looksBinaryMagic) {
      return { ok: true, reason: "" };
    }
    return { ok: false, reason: "OBJ 파일은 텍스트 3D 메쉬 형식이어야 합니다." };
  }

  if (format === "stl") {
    if (lower.startsWith("solid") && !hasNullByte(headerBytes)) {
      return { ok: true, reason: "" };
    }
    // Binary STL: 80-byte header + 4-byte uint32 count (at least 84 bytes when full file is provided).
    if (headerBytes.length >= 64) {
      const looksHtml = /^(?:<!doctype|<html|<script)/i.test(trimmed);
      if (!looksHtml && !text.startsWith("PK\x03\x04") && !text.startsWith("\x89PNG")) {
        return { ok: true, reason: "" };
      }
    }
    return { ok: false, reason: "STL 파일 헤더가 올바르지 않습니다." };
  }

  return { ok: false, reason: getUnsupportedFormatMessage(`.${format}`) };
}

/**
 * Detects character model format and target viewer from filename extension and optional magic bytes.
 *
 * @param {string} filename
 * @param {Uint8Array | null} [headerBytes]
 */
export function detectCharacterFormat(filename, headerBytes = null) {
  const ext = getExtension(filename);
  const formatId = ext ? ext.slice(1) : "";
  const meta = SUPPORTED_MODEL_FORMATS[formatId];
  if (!meta) {
    return {
      supported: false,
      format: null,
      viewer: null,
      label: "",
      badgeLabel: "",
      accent: "#64748b",
      reason: getUnsupportedFormatMessage(ext),
    };
  }

  if (headerBytes && headerBytes.length > 0) {
    const magic = verifyMagicBytes(meta.id, headerBytes);
    if (!magic.ok) {
      return {
        supported: false,
        format: meta.id,
        viewer: null,
        label: meta.label,
        badgeLabel: meta.badgeLabel,
        accent: meta.accent,
        reason: magic.reason,
      };
    }
  }

  return {
    supported: true,
    format: meta.id,
    viewer: meta.viewer,
    label: meta.label,
    badgeLabel: meta.badgeLabel,
    accent: meta.accent,
    reason: "",
  };
}

export function classifyExtraFile(filename) {
  const ext = getExtension(filename);
  const found = EXTRA_ROLES[ext];
  if (!found) {
    return { allowed: false, role: "unsupported", label: "미지원 파일" };
  }
  return { allowed: true, role: found.role, label: found.label };
}

/**
 * Resolves the viewer kind and Korean badge text for a character preset or registered asset.
 */
export function resolveCharacterViewer(item) {
  if (!item || typeof item !== "object") {
    return { viewer: null, format: null, badgeLabel: "", accent: "#00d4ff" };
  }
  if (item.viewer === VIEWER_TYPES.METAHUMAN_STREAM || (item.showroom?.app && item.showroom?.id)) {
    return {
      viewer: VIEWER_TYPES.METAHUMAN_STREAM,
      format: "metahuman",
      badgeLabel: "언리얼 스트리밍",
      accent: item.showroom?.accent || "#00d4ff",
    };
  }
  if (item.viewer === VIEWER_TYPES.WEB3D || item.model_url) {
    const fmt = typeof item.format === "string" ? item.format.toLowerCase() : "";
    const meta = SUPPORTED_MODEL_FORMATS[fmt];
    return {
      viewer: VIEWER_TYPES.WEB3D,
      format: meta?.id || fmt || "glb",
      badgeLabel: meta?.badgeLabel || "실시간 3D",
      accent: meta?.accent || "#00d4ff",
    };
  }
  return { viewer: null, format: null, badgeLabel: "", accent: "#00d4ff" };
}

/**
 * Estimates whether a model should be rotated -90 deg around X (Z-up -> Y-up).
 *
 * @param {{ x: number, y: number, z: number }} size
 * @param {"auto" | "y" | "z" | undefined} upAxisPreference
 * @param {string} [format]
 */
export function shouldRotateZUp(size, upAxisPreference = "auto", format = "") {
  const pref = typeof upAxisPreference === "string" ? upAxisPreference.toLowerCase() : "auto";
  if (pref === "z") return true;
  if (pref === "y") return false;
  // glTF/GLB/VRM are strictly Y-up by spec; ColladaLoader converts Z-up automatically.
  const lowerFmt = (format || "").toLowerCase();
  if (lowerFmt === "glb" || lowerFmt === "gltf" || lowerFmt === "vrm" || lowerFmt === "dae") {
    return false;
  }
  const x = Math.abs(Number(size?.x) || 0);
  const y = Math.abs(Number(size?.y) || 0);
  const z = Math.abs(Number(size?.z) || 0);
  if (z <= 0) return false;
  return z > y * 1.6 && z > x * 1.25;
}

/**
 * Computes camera framing without modifying the model's scale.
 * Assumes the model has been translated so its bottom rests at Y = 0 and X/Z are centered at 0.
 *
 * @param {{ x: number, y: number, z: number }} size
 * @param {number} [fovDeg=38]
 * @param {number} [aspect=1.4]
 */
export function computeCameraFraming(size, fovDeg = 38, aspect = 1.4) {
  const safeX = Number.isFinite(size?.x) && size.x > 1e-5 ? size.x : 1;
  const safeY = Number.isFinite(size?.y) && size.y > 1e-5 ? size.y : 1;
  const safeZ = Number.isFinite(size?.z) && size.z > 1e-5 ? size.z : 1;
  const safeAspect = Number.isFinite(aspect) && aspect > 0.2 ? aspect : 1.4;
  const safeFov = Number.isFinite(fovDeg) && fovDeg > 5 && fovDeg < 120 ? fovDeg : 38;

  const vFovRad = (safeFov * Math.PI) / 180;
  const halfTanV = Math.tan(vFovRad / 2);
  const halfTanH = halfTanV * safeAspect;

  const maxHoriz = Math.max(safeX, safeZ);
  const diagonal = Math.hypot(safeX, safeY, safeZ);

  // Full body framing with comfortable studio margin
  const distV = (safeY * 0.5) / halfTanV;
  const distH = (maxHoriz * 0.5) / halfTanH;
  const fullDistance = Math.max(distV, distH) * 1.32 + safeZ * 0.45;
  const fullTargetY = safeY * 0.48;

  // Face framing: centered around upper 12% of total height (Y = 88% from floor)
  const faceTargetY = safeY * 0.88;
  const headSpan = Math.max(safeY * 0.24, Math.min(safeX, safeZ) * 0.48);
  const faceDistV = (headSpan * 0.5) / halfTanV;
  const faceDistH = (headSpan * 0.5) / halfTanH;
  const faceDistance = Math.max(faceDistV, faceDistH) * 1.45 + Math.min(safeZ * 0.35, headSpan * 0.6);

  const extent = Math.max(safeX, safeY, safeZ);
  const near = Math.max(extent * 0.002, 1e-4);
  const far = Math.max(fullDistance * 30, extent * 50, 100);
  const minDistance = Math.max(extent * 0.1, faceDistance * 0.35);
  const maxDistance = Math.max(fullDistance * 4.5, extent * 8);

  return {
    full: {
      target: { x: 0, y: fullTargetY, z: 0 },
      position: { x: 0, y: safeY * 0.52, z: fullDistance },
      distance: fullDistance,
    },
    face: {
      target: { x: 0, y: faceTargetY, z: 0 },
      position: { x: 0, y: safeY * 0.89, z: faceDistance },
      distance: faceDistance,
    },
    near,
    far,
    minDistance,
    maxDistance,
    groundRadius: Math.max(maxHoriz, safeY * 0.65) * 1.65,
    shadowExtent: Math.max(extent * 1.15, 0.5),
    pointSize: Math.max(diagonal * 0.0045, 0.002),
    height: safeY,
    extent,
  };
}

const CLIP_PREFIX_RE = /^(?:mixamo\.com|armature|metarig|root|skeleton)[|:/_-]+/i;

/**
 * Cleans and deduplicates animation clip display names; unnamed clips become "동작 1", "동작 2", ...
 *
 * @param {Array<{ name?: string, duration?: number, source?: string, compatible?: boolean }>} clips
 */
export function normalizeClipEntries(clips) {
  if (!Array.isArray(clips) || clips.length === 0) return [];
  const usedCounts = new Map();

  return clips.map((clip, index) => {
    const rawName = typeof clip?.name === "string" ? clip.name.trim() : "";
    let base = rawName;
    if (base) {
      for (let i = 0; i < 3; i += 1) {
        const next = base.replace(CLIP_PREFIX_RE, "");
        if (next === base || !next.trim()) break;
        base = next;
      }
      base = base.replace(/[_|]+/g, " ").replace(/\s+/g, " ").trim();
    }
    if (!base) {
      base = `동작 ${index + 1}`;
    }

    const key = base.toLowerCase();
    const seen = (usedCounts.get(key) ?? 0) + 1;
    usedCounts.set(key, seen);
    const displayName = seen > 1 ? `${base} (${seen})` : base;
    const duration =
      typeof clip?.duration === "number" && Number.isFinite(clip.duration) && clip.duration > 0
        ? clip.duration
        : null;

    return {
      id: `clip-${index}`,
      index,
      rawName: rawName || displayName,
      displayName,
      duration,
      source: clip?.source || "embedded",
      compatible: clip?.compatible !== false,
    };
  });
}

const HAIR_CUTOUT_RE = /(?:hair|lash|eyelash|brow|eyebrow|fur|feather|beard|mustache|fringe|bangs|strand|lace|veil|foliage|leaf|leaves|grass|cape_edge)/i;
const GLASS_SHELL_RE = /(?:cornea|eyemoisture|eye_moisture|eye_wet|tear|glass|lens|visor|crystal|gem|water|window|transparent_shell)/i;

/**
 * Pure material alpha safety rule to prevent sorting artifacts (especially on hair/eyelashes)
 * while preserving VRM MToon materials and translucent glass/cornea shells.
 */
export function classifyMaterialAlpha({
  materialName = "",
  meshName = "",
  hasAlphaMap = false,
  hasMap = false,
  transparent = false,
  opacity = 1,
  alphaTest = 0,
  isMToon = false,
} = {}) {
  if (isMToon) {
    return {
      mode: "preserve-mtoon",
      doubleSided: null,
      transparent: null,
      alphaTest: null,
      alphaHash: false,
      depthWrite: null,
    };
  }

  const combined = `${materialName || ""} ${meshName || ""}`;
  const isHairLike = HAIR_CUTOUT_RE.test(combined);
  const isGlassLike = GLASS_SHELL_RE.test(combined);

  if (isGlassLike && (transparent || opacity < 0.98 || hasAlphaMap)) {
    return {
      mode: "glass-blend",
      doubleSided: false,
      transparent: true,
      alphaTest: 0,
      alphaHash: false,
      depthWrite: false,
    };
  }

  if (isHairLike) {
    const usesAlpha = Boolean(hasAlphaMap || transparent || alphaTest > 0 || (hasMap && opacity <= 1));
    if (usesAlpha && (hasAlphaMap || transparent || alphaTest > 0)) {
      return {
        mode: "hair-cutout",
        doubleSided: true,
        transparent: false,
        alphaTest: alphaTest > 0 ? Math.min(Math.max(alphaTest, 0.2), 0.7) : 0.38,
        alphaHash: true,
        depthWrite: true,
      };
    }
    return {
      mode: "hair-opaque-double",
      doubleSided: true,
      transparent: false,
      alphaTest: 0,
      alphaHash: false,
      depthWrite: true,
    };
  }

  if (alphaTest > 0) {
    return {
      mode: "cutout",
      doubleSided: true,
      transparent: false,
      alphaTest,
      alphaHash: false,
      depthWrite: true,
    };
  }

  if (transparent || opacity < 0.98 || hasAlphaMap) {
    return {
      mode: "blend",
      doubleSided: true,
      transparent: true,
      alphaTest: 0,
      alphaHash: false,
      depthWrite: opacity >= 0.95,
    };
  }

  return {
    mode: "opaque",
    doubleSided: false,
    transparent: false,
    alphaTest: 0,
    alphaHash: false,
    depthWrite: true,
  };
}

const BONE_PREFIX_RE = /^(?:mixamorig\d*:?|bip0*1[_ ]|valvebiped\.|cc_base_|j_bip_[clr]_|armature[/:]|root[/:]|character\d*:)/i;

/**
 * Normalizes a skeleton bone name for cross-file animation track matching (BVH/FBX/GLB).
 */
export function normalizeBoneKey(rawName) {
  if (typeof rawName !== "string") return "";
  let s = rawName.trim();
  // Take last segment if hierarchical path
  if (s.includes("/")) s = s.split("/").pop() || s;
  for (let i = 0; i < 3; i += 1) {
    const next = s.replace(BONE_PREFIX_RE, "");
    if (next === s || !next) break;
    s = next;
  }
  return s.toLowerCase().replace(/[^a-z0-9]/g, "");
}

export function formatExpressionLabel(name) {
  if (typeof name !== "string" || !name.trim()) return "표정";
  const trimmed = name.trim();
  return VRM_EXPRESSION_LABELS[trimmed] || trimmed;
}

export function formatInteger(value) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return "-";
  return Math.round(value).toLocaleString("ko-KR");
}

export function mapWeb3DError(err) {
  const raw = typeof err === "string" ? err : err?.message || "";
  if (raw && /[가-힣]/.test(raw) && !/(?:TypeError|ReferenceError|RangeError|SyntaxError|WebGL)/i.test(raw)) {
    return raw;
  }
  const lower = raw.toLowerCase();
  if (lower.includes("webgl")) {
    return "이 브라우저 또는 장치에서 WebGL 3D 가속을 사용할 수 없습니다. 브라우저의 하드웨어 가속 설정을 확인해 주세요.";
  }
  if (lower.includes("404") || lower.includes("not found")) {
    return "캐릭터 모델 파일을 서버에서 찾을 수 없습니다.";
  }
  if (lower.includes("403") || lower.includes("forbidden")) {
    return "이 모델 파일에 접근할 권한이 없거나 열람 토큰이 만료되었습니다. 새로고침 후 다시 시도해 주세요.";
  }
  if (lower.includes("unexpected token") || lower.includes("magic") || lower.includes("parse") || lower.includes("invalid")) {
    return "모델 파일이 손상되었거나 지원하지 않는 구조입니다. 내보내기 설정을 확인한 뒤 다시 등록해 주세요.";
  }
  if (lower.includes("network") || lower.includes("failed to fetch")) {
    return "네트워크 연결이 불안정해 모델 파일을 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.";
  }
  return "3D 캐릭터 모델을 불러오는 중 문제가 발생했습니다. 잠시 후 다시 시도해 주세요.";
}

export function createInitialWeb3DState({ reducedMotion = false, autoStart = false } = {}) {
  return {
    phase: autoStart ? "loading" : "idle", // "idle" | "loading" | "ready" | "error"
    progress: 0,
    stageLabel: autoStart ? "3D 뷰어 준비 중…" : "",
    errorMessage: "",
    view: "full", // "full" | "face"
    autorotate: !reducedMotion,
    paused: false,
    loop: true,
    rate: 1,
    activeClipIndex: -1,
    activeExpression: "neutral",
    clips: [],
    skippedExtraCount: 0,
    expressions: [],
    stats: null,
  };
}

export function web3dReducer(state, action) {
  switch (action.type) {
    case "START_LOAD":
      return {
        ...state,
        phase: "loading",
        progress: 0,
        stageLabel: action.stageLabel || "모델 파일 내려받는 중…",
        errorMessage: "",
      };

    case "LOAD_PROGRESS":
      if (state.phase !== "loading") return state;
      return {
        ...state,
        progress: Math.max(0, Math.min(100, Math.round(action.progress ?? state.progress))),
        stageLabel: action.stageLabel || state.stageLabel,
      };

    case "LOAD_READY":
      return {
        ...state,
        phase: "ready",
        progress: 100,
        stageLabel: "",
        errorMessage: "",
        clips: action.clips ?? [],
        skippedExtraCount: action.skippedExtraCount ?? 0,
        activeClipIndex: action.activeClipIndex ?? ((action.clips?.length ?? 0) > 0 ? 0 : -1),
        expressions: action.expressions ?? [],
        activeExpression: "neutral",
        stats: action.stats ?? null,
        paused: false,
      };

    case "LOAD_ERROR":
      return {
        ...state,
        phase: "error",
        errorMessage: mapWeb3DError(action.error),
      };

    case "RESET_IDLE":
      return {
        ...state,
        phase: "idle",
        progress: 0,
        stageLabel: "",
        errorMessage: "",
      };

    case "SET_VIEW":
      return { ...state, view: action.view === "face" ? "face" : "full" };

    case "SET_AUTOROTATE":
      return { ...state, autorotate: Boolean(action.on) };

    case "SET_PAUSED":
      return { ...state, paused: Boolean(action.on) };

    case "SET_LOOP":
      return { ...state, loop: Boolean(action.loop) };

    case "SET_RATE":
      return { ...state, rate: action.rate };

    case "SET_CLIP":
      return { ...state, activeClipIndex: action.index, paused: false };

    case "SET_EXPRESSION":
      return { ...state, activeExpression: action.name || "neutral" };

    default:
      return state;
  }
}
