/**
 * Real-time 3D studio stage for character presets on three.js r187 WebGPURenderer
 * (WebGPU with automatic WebGL 2 fallback, plus `?gl=1` query override).
 * Reuses loaders.js (GLTF + Meshopt + KTX2).
 *
 * Loaded only through the lazy CharacterViewerPage chunk; never imported by the main bundle.
 */
import {
  AdditiveBlending,
  AgXToneMapping,
  AnimationMixer,
  BackSide,
  Box3,
  BoxGeometry,
  CanvasTexture,
  CircleGeometry,
  Color,
  DirectionalLight,
  Group,
  HemisphereLight,
  LoopRepeat,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  PCFShadowMap,
  PerspectiveCamera,
  PMREMGenerator,
  Scene,
  ShadowMaterial,
  SRGBColorSpace,
  Vector3,
  WebGPURenderer,
} from "three/webgpu";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { createKTX2Loader, createTransferTracker, loadGLTF } from "../spaces/engine/loaders";
import {
  ANIMATION_CROSSFADE_SECONDS,
  DEFAULT_CHARACTER_HEIGHT_M,
  DEFAULT_STUDIO_FOV_DEG,
  cameraPositionFromSpherical,
  cameraTransitionDuration,
  classifyCharacterLoadError,
  computeCameraPresets,
  computeCameraPresetsFromBounds,
  interpolateCameraState,
  pickInitialAnimationId,
  resolveAvailableAnimations,
  selectHeadBone,
  shouldForceWebGL,
  toggleCameraPreset,
} from "./characterViewerLogic";

const MAX_PIXEL_RATIO = 2;
const MAX_FRAME_DELTA = 1 / 20;
const STUDIO_FOV = DEFAULT_STUDIO_FOV_DEG;
const AUTO_ROTATE_SPEED = 0.55;
const ROOT_BONE_PATTERN = /(?:^|[.:/_-])(root|hips|pelvis|armature)(?:$|[.:/_-])/i;
const SRGB_TEXTURE_SLOTS = ["map", "emissiveMap", "sheenColorMap", "specularColorMap"];

/**
 * Builds a bright, neutral-warm softbox studio environment scene purely with `three/webgpu`
 * classes and bakes it into a PMREM texture. Broad softboxes give natural wrap illumination
 * for skin tones and rich fabric chroma without harsh plastic specular hotspots.
 */
function createStudioEnvironment(renderer) {
  const envScene = new Scene();
  envScene.background = new Color(0x2e3546);

  const boxGeom = new BoxGeometry(1, 1, 1);
  const disposables = [boxGeom];

  // Bright neutral cyclorama studio shell so shadows never turn muddy brown.
  const shellMat = new MeshBasicMaterial({ color: 0x3e4659, side: BackSide });
  disposables.push(shellMat);
  const shell = new Mesh(boxGeom, shellMat);
  shell.scale.set(24, 16, 24);
  shell.position.set(0, 6, 0);
  envScene.add(shell);

  const addPanel = (colorHex, intensity, position, scale) => {
    const c = new Color(colorHex).multiplyScalar(intensity);
    const mat = new MeshBasicMaterial({ color: c });
    disposables.push(mat);
    const mesh = new Mesh(boxGeom, mat);
    mesh.position.set(position[0], position[1], position[2]);
    mesh.scale.set(scale[0], scale[1], scale[2]);
    envScene.add(mesh);
  };

  // Large overhead studio silk diffuser
  addPanel(0xffffff, 2.8, [0, 9.5, 1.5], [11, 0.2, 9]);
  // Front beauty softbox (gently illuminates face and preserves tunic chroma)
  addPanel(0xfff8f0, 2.6, [0.8, 3.6, 8.5], [7.5, 5.2, 0.25]);
  // Key warm softbox (front-right)
  addPanel(0xfff4e8, 3.6, [7.2, 5.0, 5.8], [0.25, 6.0, 6.8]);
  // Fill neutral-cool softbox (front-left)
  addPanel(0xebf2ff, 2.2, [-7.5, 4.0, 5.5], [0.25, 5.8, 6.4]);
  // Rim soft strip (back-left)
  addPanel(0xf4f7ff, 2.4, [-3.2, 5.6, -7.8], [6.4, 4.2, 0.25]);
  // Neutral studio floor bounce
  addPanel(0x40495e, 1.1, [0, -1.5, 0], [18, 0.2, 18]);

  const pmrem = new PMREMGenerator(renderer);
  const target = pmrem.fromScene(envScene, 0.04);
  pmrem.dispose();
  for (const item of disposables) item.dispose();
  return target;
}

/** Radial alpha mask so the studio floor disc blends seamlessly into the dark backdrop. */
function createRadialFloorAlphaTexture(size = 256) {
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  const half = size / 2;
  const grad = ctx.createRadialGradient(half, half, size * 0.08, half, half, half);
  grad.addColorStop(0, "rgba(255,255,255,0.92)");
  grad.addColorStop(0.55, "rgba(255,255,255,0.48)");
  grad.addColorStop(0.82, "rgba(255,255,255,0.12)");
  grad.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  const texture = new CanvasTexture(canvas);
  texture.needsUpdate = true;
  return texture;
}

/** Subtle showroom floor perimeter ring tinted with the character's gate color (clean center under feet). */
function createAccentRingTexture(accentHex, size = 512) {
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  const half = size / 2;
  const color = new Color(accentHex || "#00d4ff");
  const r = Math.round(color.r * 255);
  const g = Math.round(color.g * 255);
  const b = Math.round(color.b * 255);

  ctx.clearRect(0, 0, size, size);

  // Subtle perimeter halo only (leaves center under feet completely clean).
  const halo = ctx.createRadialGradient(half, half, half * 0.56, half, half, half * 0.76);
  halo.addColorStop(0, `rgba(${r},${g},${b},0)`);
  halo.addColorStop(0.45, `rgba(${r},${g},${b},0.08)`);
  halo.addColorStop(0.52, `rgba(${r},${g},${b},0.18)`);
  halo.addColorStop(0.60, `rgba(${r},${g},${b},0.06)`);
  halo.addColorStop(1, `rgba(${r},${g},${b},0)`);
  ctx.fillStyle = halo;
  ctx.fillRect(0, 0, size, size);

  // Delicate primary specular ring
  ctx.beginPath();
  ctx.arc(half, half, half * 0.66, 0, Math.PI * 2);
  ctx.strokeStyle = `rgba(${Math.min(255, r + 40)},${Math.min(255, g + 40)},${Math.min(255, b + 40)},0.36)`;
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // Ultra-faint inner accent hairline
  ctx.beginPath();
  ctx.arc(half, half, half * 0.52, 0, Math.PI * 2);
  ctx.strokeStyle = `rgba(${r},${g},${b},0.12)`;
  ctx.lineWidth = 1;
  ctx.stroke();

  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}

/**
 * Keeps a walk clip in-place when its root/hips position track contains forward root motion.
 * Vertical bobbing (Y) is preserved; clips that are already in-place are untouched.
 */
function ensureInPlaceWalkClip(clip, scale = 1) {
  let cloned = null;
  for (let i = 0; i < clip.tracks.length; i++) {
    const track = clip.tracks[i];
    if (!track.name.endsWith(".position")) continue;
    const boneName = track.name.slice(0, -".position".length);
    if (!ROOT_BONE_PATTERN.test(boneName)) continue;
    const values = track.values;
    if (!values || values.length < 6) continue;

    let minX = values[0];
    let maxX = values[0];
    let minZ = values[2];
    let maxZ = values[2];
    for (let j = 3; j < values.length; j += 3) {
      if (values[j] < minX) minX = values[j];
      if (values[j] > maxX) maxX = values[j];
      if (values[j + 2] < minZ) minZ = values[j + 2];
      if (values[j + 2] > maxZ) maxZ = values[j + 2];
    }
    const horizontalSpan = Math.hypot(maxX - minX, maxZ - minZ) * scale;
    if (horizontalSpan > 0.25) {
      if (!cloned) cloned = clip.clone();
      const targetValues = cloned.tracks[i].values;
      const startX = targetValues[0];
      const startZ = targetValues[2];
      for (let j = 3; j < targetValues.length; j += 3) {
        targetValues[j] = startX;
        targetValues[j + 2] = startZ;
      }
    }
  }
  return cloned ?? clip;
}

/** Ensures color textures use sRGB colorSpace and meshes cast/receive shadows cleanly. */
function prepareCharacterMaterials(root) {
  root.traverse((object) => {
    if (!object.isMesh) return;
    object.castShadow = true;
    object.receiveShadow = true;
    if (object.isSkinnedMesh) object.frustumCulled = false;

    const materials = Array.isArray(object.material) ? object.material : [object.material];
    for (const material of materials) {
      if (!material) continue;
      for (const slot of SRGB_TEXTURE_SLOTS) {
        const tex = material[slot];
        if (tex && tex.isTexture && tex.colorSpace !== SRGBColorSpace) {
          tex.colorSpace = SRGBColorSpace;
          tex.needsUpdate = true;
        }
      }
      // Hair, brow and lash cards: strand textures are dark, but the studio environment's
      // specular lifts them to a grey sheen. Keep them matte and lightly lit by the env.
      if (/hair|eyebrow|eyelash/i.test(material.name || "")) {
        if ("roughness" in material) material.roughness = Math.max(material.roughness ?? 0, 0.72);
        if ("metalness" in material) material.metalness = 0;
        if ("specularIntensity" in material) material.specularIntensity = 0.25;
        material.envMapIntensity = 0.35;
        material.needsUpdate = true;
      }
    }
  });
}

/**
 * Computes the accurate world-space bounding box of a (possibly posed) character hierarchy,
 * calling `SkinnedMesh.computeBoundingBox()` so animated bone transforms are reflected.
 */
function computePosedBoundingBox(root) {
  root.updateMatrixWorld(true);
  const box = new Box3();
  const meshBox = new Box3();

  root.traverse((object) => {
    if (!object.isMesh || !object.visible || !object.geometry) return;
    if (object.isSkinnedMesh) {
      object.skeleton?.update();
      object.computeBoundingBox();
      if (object.boundingBox && !object.boundingBox.isEmpty()) {
        meshBox.copy(object.boundingBox).applyMatrix4(object.matrixWorld);
        box.union(meshBox);
      }
      return;
    }
    if (!object.geometry.boundingBox) object.geometry.computeBoundingBox();
    if (object.geometry.boundingBox && !object.geometry.boundingBox.isEmpty()) {
      meshBox.copy(object.geometry.boundingBox).applyMatrix4(object.matrixWorld);
      box.union(meshBox);
    }
  });

  return box;
}

/** Collects world-space bone positions for head-bone detection. */
function collectBonePositions(root) {
  root.updateMatrixWorld(true);
  const bones = [];
  const tmp = new Vector3();
  root.traverse((object) => {
    if (!object.isBone) return;
    object.getWorldPosition(tmp);
    bones.push({ name: object.name, position: [tmp.x, tmp.y, tmp.z] });
  });
  return bones;
}

/** Normalizes the posed character to target metres tall, centered on X/Z with soles at y = 0. */
function normalizePosedCharacter(wrapper, gltfScene, targetHeightM) {
  const rawBox = computePosedBoundingBox(wrapper);
  const rawSize = new Vector3();
  rawBox.getSize(rawSize);

  let appliedScale = 1;
  if (Number.isFinite(rawSize.y) && rawSize.y > 0.001) {
    appliedScale = targetHeightM / rawSize.y;
    gltfScene.scale.multiplyScalar(appliedScale);

    const scaledBox = computePosedBoundingBox(wrapper);
    const scaledCenter = new Vector3();
    scaledBox.getCenter(scaledCenter);
    gltfScene.position.x -= scaledCenter.x;
    gltfScene.position.z -= scaledCenter.z;
    if (Number.isFinite(scaledBox.min.y)) {
      gltfScene.position.y -= scaledBox.min.y;
    }
  }

  const finalBox = computePosedBoundingBox(wrapper);
  return {
    scale: appliedScale,
    box: {
      min: [finalBox.min.x, finalBox.min.y, finalBox.min.z],
      max: [finalBox.max.x, finalBox.max.y, finalBox.max.z],
    },
  };
}

function disposeSceneResources(scene) {
  if (!scene) return;
  const textures = new Set();
  const geometries = new Set();
  const materials = new Set();

  scene.traverse((object) => {
    if (object.geometry) geometries.add(object.geometry);
    const list = Array.isArray(object.material) ? object.material : object.material ? [object.material] : [];
    for (const mat of list) {
      if (!mat) continue;
      materials.add(mat);
      for (const value of Object.values(mat)) {
        if (value && value.isTexture) textures.add(value);
      }
    }
  });

  for (const texture of textures) texture.dispose();
  for (const material of materials) material.dispose();
  for (const geometry of geometries) geometry.dispose();
}

/**
 * Mounts the 3D character studio stage into `container`.
 *
 * @param {HTMLElement} container
 * @param {{
 *   modelUrl: string,
 *   accent?: string,
 *   heightCm?: number,
 *   declaredAnimations?: Array<{ id: string, label: string }>,
 *   reducedMotion?: boolean,
 *   forceWebGL?: boolean,
 *   ariaLabel?: string,
 *   onProgress?: (progress: object) => void,
 *   onReady?: (info: object) => void,
 *   onError?: (kind: string, error?: unknown) => void,
 *   onViewPresetChange?: (preset: "full" | "face") => void,
 *   onAutoRotateChange?: (active: boolean) => void,
 *   onAnimationChange?: (id: string | null) => void,
 * }} options
 */
export function mountCharacterStage(container, options) {
  let disposed = false;
  let renderer = null;
  let scene = null;
  let camera = null;
  let controls = null;
  let mixer = null;
  let envTarget = null;
  let ktx2Loader = null;
  let floorAlphaTex = null;
  let ringTex = null;
  const cleanups = [];

  let visible = typeof document !== "undefined" ? document.visibilityState !== "hidden" : true;
  let onScreen = true;
  let running = false;
  let ready = false;
  let firstFrameNotified = false;
  let lastTime = null;

  let reducedMotion = Boolean(options.reducedMotion);
  let activeViewPreset = "full";
  let cameraPresets = computeCameraPresets(
    Number.isFinite(options.heightCm) ? options.heightCm / 100 : DEFAULT_CHARACTER_HEIGHT_M,
    STUDIO_FOV,
  );
  let transition = null;

  const actionsById = new Map();
  let activeAnimId = null;

  const emit = (name, ...args) => {
    if (disposed) return;
    try {
      options[name]?.(...args);
    } catch (err) {
      console.error("[characters] callback error:", err);
    }
  };

  const applyCameraPreset = (presetId, { immediate = false } = {}) => {
    if (!camera || !controls) return;
    const preset = presetId === "face" ? cameraPresets.face : cameraPresets.full;
    const targetPosition = cameraPositionFromSpherical(preset);
    const duration = immediate ? 0 : cameraTransitionDuration(reducedMotion);

    activeViewPreset = preset.id;
    emit("onViewPresetChange", preset.id);

    if (duration <= 0) {
      transition = null;
      camera.position.set(targetPosition[0], targetPosition[1], targetPosition[2]);
      controls.target.set(preset.target[0], preset.target[1], preset.target[2]);
      camera.lookAt(controls.target);
      controls.update();
      return;
    }

    transition = {
      from: {
        position: [camera.position.x, camera.position.y, camera.position.z],
        target: [controls.target.x, controls.target.y, controls.target.z],
      },
      to: {
        position: targetPosition,
        target: [...preset.target],
      },
      elapsed: 0,
      duration,
    };
  };

  const playAnimation = (id) => {
    if (!id || id === activeAnimId) return;
    const nextAction = actionsById.get(id);
    if (!nextAction) return;

    const previousAction = activeAnimId ? actionsById.get(activeAnimId) : null;
    nextAction.reset();
    nextAction.enabled = true;
    nextAction.setEffectiveTimeScale(1);
    nextAction.setEffectiveWeight(1);
    nextAction.play();

    if (previousAction && previousAction !== nextAction) {
      previousAction.crossFadeTo(nextAction, ANIMATION_CROSSFADE_SECONDS, false);
    }

    activeAnimId = id;
    emit("onAnimationChange", id);
  };

  const setAutoRotate = (enabled) => {
    if (!controls) return;
    const next = !reducedMotion && Boolean(enabled);
    controls.autoRotate = next;
    emit("onAutoRotateChange", next);
  };

  const resize = () => {
    if (!renderer || !camera || disposed) return;
    const width = Math.max(1, container.clientWidth);
    const height = Math.max(1, container.clientHeight);
    const ratio = Math.min(window.devicePixelRatio || 1, MAX_PIXEL_RATIO);
    renderer.setPixelRatio(ratio);
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
  };

  const frame = (time) => {
    if (disposed || !renderer || !scene || !camera) return;
    const now = Number.isFinite(time) ? time : performance.now();
    const rawDelta = lastTime === null ? 0 : Math.max(0, (now - lastTime) / 1000);
    lastTime = now;
    const dt = Math.min(rawDelta, MAX_FRAME_DELTA);

    if (transition) {
      transition.elapsed += dt;
      const progress = transition.duration > 0 ? transition.elapsed / transition.duration : 1;
      const state = interpolateCameraState(transition.from, transition.to, progress, { reducedMotion });
      camera.position.set(state.position[0], state.position[1], state.position[2]);
      controls.target.set(state.target[0], state.target[1], state.target[2]);
      camera.lookAt(controls.target);
      if (state.done) {
        transition = null;
        // Sync OrbitControls internal spherical state to the exact landed pose without damping drift.
        const prevDamping = controls.enableDamping;
        controls.enableDamping = false;
        controls.update();
        controls.enableDamping = prevDamping;
      }
    } else {
      controls?.update();
    }

    if (mixer) {
      mixer.update(dt);
    }

    renderer.render(scene, camera);

    if (ready && !firstFrameNotified) {
      firstFrameNotified = true;
      const backend = renderer.backend?.isWebGPUBackend ? "webgpu" : "webgl";
      emit("onReady", {
        backend,
        availableAnimations: [...actionsById.keys()],
        initialAnimationId: activeAnimId,
        autoRotate: Boolean(controls?.autoRotate),
      });
    }
  };

  const updateLoop = () => {
    const shouldRun = visible && onScreen && !disposed && ready && Boolean(renderer);
    if (shouldRun === running) return;
    running = shouldRun;
    if (shouldRun) {
      lastTime = null;
      renderer.setAnimationLoop(frame);
    } else {
      renderer?.setAnimationLoop(null);
    }
  };

  const start = async () => {
    try {
      emit("onProgress", { percent: 0, loaded: 0, total: 0, label: "3D 스튜디오 초기화 중" });

      const forceWebGL =
        typeof options.forceWebGL === "boolean"
          ? options.forceWebGL
          : shouldForceWebGL(typeof window !== "undefined" ? window.location.search : "");

      renderer = new WebGPURenderer({
        antialias: true,
        alpha: true,
        powerPreference: "high-performance",
        forceWebGL,
      });
      renderer.setClearColor(0x000000, 0);
      renderer.toneMapping = AgXToneMapping;
      // Bright luxury showroom exposure under AgX: luminous natural skin tones & rich Ruby chroma.
      renderer.toneMappingExposure = 1.28;
      renderer.shadowMap.enabled = true;
      renderer.shadowMap.type = PCFShadowMap;

      const canvas = renderer.domElement;
      canvas.style.display = "block";
      canvas.style.width = "100%";
      canvas.style.height = "100%";
      canvas.style.touchAction = "none";
      canvas.style.outline = "none";
      if (options.ariaLabel) {
        canvas.setAttribute("role", "img");
        canvas.setAttribute("aria-label", options.ariaLabel);
      }

      await renderer.init();
      if (disposed) {
        renderer.dispose();
        return;
      }

      container.appendChild(canvas);
      renderer.onDeviceLost = (info) => {
        if (disposed) return;
        running = false;
        renderer?.setAnimationLoop(null);
        emit("onError", "lost", info);
      };

      ktx2Loader = createKTX2Loader(renderer);
      cleanups.push(() => ktx2Loader?.dispose());

      scene = new Scene();
      envTarget = createStudioEnvironment(renderer);
      scene.environment = envTarget.texture;
      scene.environmentIntensity = 0.85;

      // ── Bright showroom lighting: key + soft frontal face key + side fill + rim + bounce ──
      const coarse = typeof window !== "undefined" && window.matchMedia?.("(pointer: coarse)").matches;
      const keyLight = new DirectionalLight(0xfff7ef, 2.45);
      keyLight.position.set(2.0, 2.9, 3.2);
      keyLight.castShadow = true;
      keyLight.shadow.mapSize.setScalar(coarse ? 1024 : 2048);
      keyLight.shadow.camera.left = -1.6;
      keyLight.shadow.camera.right = 1.6;
      keyLight.shadow.camera.top = 2.6;
      keyLight.shadow.camera.bottom = -0.3;
      keyLight.shadow.camera.near = 0.5;
      keyLight.shadow.camera.far = 10;
      keyLight.shadow.bias = -0.0003;
      keyLight.shadow.normalBias = 0.02;
      keyLight.shadow.radius = 3.5;
      scene.add(keyLight);

      // Soft front beauty key aimed at upper torso/face lifts facial shadows and keeps uniform color true.
      const faceKeyLight = new DirectionalLight(0xfff9f4, 1.05);
      faceKeyLight.position.set(0.25, 1.75, 3.8);
      faceKeyLight.target.position.set(0, 1.35, 0);
      scene.add(faceKeyLight, faceKeyLight.target);

      const fillLight = new DirectionalLight(0xe4eeff, 0.95);
      fillLight.position.set(-2.8, 2.1, 2.4);
      scene.add(fillLight);

      const rimColor = new Color(0xffffff).lerp(new Color(options.accent || "#00d4ff"), 0.1);
      const rimLight = new DirectionalLight(rimColor, 1.15);
      rimLight.position.set(-1.4, 2.5, -2.6);
      scene.add(rimLight);

      const hemiLight = new HemisphereLight(0xf2f5fc, 0x3c4356, 0.65);
      scene.add(hemiLight);

      // ── Showroom floor: soft matte plinth, contact shadow catcher & subtle gate-color perimeter ring ──
      floorAlphaTex = createRadialFloorAlphaTexture(256);
      const floorDisc = new Mesh(
        new CircleGeometry(2.5, 64),
        new MeshStandardMaterial({
          color: 0x0d1220,
          roughness: 0.88,
          metalness: 0.08,
          transparent: true,
          alphaMap: floorAlphaTex,
          depthWrite: false,
        }),
      );
      floorDisc.rotation.x = -Math.PI / 2;
      floorDisc.position.y = -0.003;
      floorDisc.receiveShadow = true;
      floorDisc.renderOrder = 0;
      scene.add(floorDisc);

      const shadowCatcher = new Mesh(
        new CircleGeometry(2.4, 64),
        new ShadowMaterial({ opacity: 0.36, transparent: true, depthWrite: false }),
      );
      shadowCatcher.rotation.x = -Math.PI / 2;
      shadowCatcher.position.y = 0;
      shadowCatcher.receiveShadow = true;
      shadowCatcher.renderOrder = 1;
      scene.add(shadowCatcher);

      ringTex = createAccentRingTexture(options.accent, 512);
      const ringMesh = new Mesh(
        new CircleGeometry(1.18, 64),
        new MeshBasicMaterial({
          map: ringTex,
          transparent: true,
          opacity: 0.24,
          blending: AdditiveBlending,
          depthWrite: false,
        }),
      );
      ringMesh.rotation.x = -Math.PI / 2;
      ringMesh.position.y = 0.002;
      ringMesh.renderOrder = 2;
      scene.add(ringMesh);

      // ── Load character GLB with byte-level progress ──
      const tracker = createTransferTracker((summary) => {
        emit("onProgress", { ...summary, label: "캐릭터 모델 불러오는 중" });
      });
      const gltf = await loadGLTF(options.modelUrl, tracker, ktx2Loader);
      if (disposed) return;

      emit("onProgress", { percent: null, loaded: 0, total: 0, label: "스튜디오 조명 구성 중", detail: "캐릭터 배치 및 프레이밍 계산 중" });

      const wrapper = new Group();
      wrapper.name = "CharacterRoot";
      wrapper.add(gltf.scene);
      prepareCharacterMaterials(gltf.scene);
      scene.add(wrapper);

      // ── Initialize default pose BEFORE measuring posed bounding box & head bone ──
      const clips = Array.isArray(gltf.animations) ? gltf.animations : [];
      const clipByName = new Map(clips.map((clip) => [clip.name, clip]));
      const available = resolveAvailableAnimations(options.declaredAnimations ?? [], clips.map((c) => c.name));
      const initialAnimId = pickInitialAnimationId(available, "idle");

      if (available.length > 0) {
        mixer = new AnimationMixer(gltf.scene);
        if (initialAnimId) {
          const initialEntry = available.find((entry) => entry.id === initialAnimId);
          const initialRawClip = initialEntry ? clipByName.get(initialEntry.clipName) : null;
          if (initialRawClip) {
            const previewAction = mixer.clipAction(initialRawClip);
            previewAction.reset().play();
            mixer.update(0);
          }
        }
      }

      const targetHeightM = Number.isFinite(options.heightCm)
        ? options.heightCm / 100
        : DEFAULT_CHARACTER_HEIGHT_M;
      const { scale: modelScale, box: posedBox } = normalizePosedCharacter(wrapper, gltf.scene, targetHeightM);

      // Bind final actions (with scale-aware in-place walk clip) after normalization.
      if (mixer && available.length > 0) {
        mixer.stopAllAction();
        for (const entry of available) {
          const rawClip = clipByName.get(entry.clipName);
          if (!rawClip) continue;
          const clip = entry.id === "walk" ? ensureInPlaceWalkClip(rawClip, modelScale) : rawClip;
          const action = mixer.clipAction(clip);
          action.setLoop(LoopRepeat, Infinity);
          actionsById.set(entry.id, action);
        }
        if (initialAnimId && actionsById.has(initialAnimId)) {
          activeAnimId = initialAnimId;
          const initialAction = actionsById.get(initialAnimId);
          initialAction.reset().play();
          mixer.update(0);
        }
      }

      // Compute head bone world position from the normalized, posed skeleton.
      const headBone = selectHeadBone(collectBonePositions(wrapper), posedBox);
      cameraPresets = computeCameraPresetsFromBounds({
        box: posedBox,
        headPos: headBone?.position ?? null,
        fovDeg: STUDIO_FOV,
      });

      // ── Camera & OrbitControls ──
      camera = new PerspectiveCamera(STUDIO_FOV, 1, 0.05, 40);
      controls = new OrbitControls(camera, canvas);
      controls.enablePan = false;
      controls.enableDamping = !reducedMotion;
      controls.dampingFactor = 0.08;
      controls.rotateSpeed = 0.75;
      controls.zoomSpeed = 0.85;
      controls.minDistance = cameraPresets.bounds.minDistance;
      controls.maxDistance = cameraPresets.bounds.maxDistance;
      controls.minPolarAngle = cameraPresets.bounds.minPolarAngle;
      controls.maxPolarAngle = cameraPresets.bounds.maxPolarAngle;
      controls.autoRotate = !reducedMotion;
      controls.autoRotateSpeed = AUTO_ROTATE_SPEED;

      const onUserInteract = () => {
        transition = null;
        if (controls.autoRotate) {
          controls.autoRotate = false;
          emit("onAutoRotateChange", false);
        }
      };
      controls.addEventListener("start", onUserInteract);
      cleanups.push(() => controls?.removeEventListener("start", onUserInteract));

      const onDoubleClick = () => {
        const nextPreset = toggleCameraPreset(activeViewPreset);
        applyCameraPreset(nextPreset);
      };
      canvas.addEventListener("dblclick", onDoubleClick);
      cleanups.push(() => canvas.removeEventListener("dblclick", onDoubleClick));

      applyCameraPreset("full", { immediate: true });
      resize();

      // ── Async shader precompilation during loading curtain ──
      emit("onProgress", {
        percent: null,
        loaded: 0,
        total: 0,
        label: "셰이더 준비 중",
        detail: "그래픽 파이프라인 구성 중",
      });
      if (typeof renderer.compileAsync === "function") {
        try {
          await renderer.compileAsync(scene, camera, null, (event) => {
            if (disposed) return;
            const pct = event?.total > 0 ? Math.round((event.loaded / event.total) * 100) : null;
            emit("onProgress", {
              percent: pct,
              loaded: 0,
              total: 0,
              label: "셰이더 준비 중",
              detail: event?.total > 0 ? `${event.loaded} / ${event.total}` : "그래픽 파이프라인 구성 중",
            });
          });
        } catch (compileError) {
          console.warn("[characters] compileAsync failed; continuing with first-frame compile:", compileError);
        }
      }
      if (disposed) return;

      // ── Resize, Intersection, Visibility observers ──
      const resizeObserver = new ResizeObserver(resize);
      resizeObserver.observe(container);
      cleanups.push(() => resizeObserver.disconnect());

      if (typeof IntersectionObserver !== "undefined") {
        const intersection = new IntersectionObserver((entries) => {
          onScreen = entries.some((entry) => entry.isIntersecting);
          updateLoop();
        });
        intersection.observe(container);
        cleanups.push(() => intersection.disconnect());
      }

      const onVisibility = () => {
        visible = document.visibilityState !== "hidden";
        updateLoop();
      };
      document.addEventListener("visibilitychange", onVisibility);
      cleanups.push(() => document.removeEventListener("visibilitychange", onVisibility));

      // Render one full frame immediately before fading out the loading overlay.
      ready = true;
      renderer.render(scene, camera);
      updateLoop();

      // If the viewport started off-screen (loop paused), still announce readiness after first render.
      if (!running && !firstFrameNotified) {
        firstFrameNotified = true;
        const backend = renderer.backend?.isWebGPUBackend ? "webgpu" : "webgl";
        emit("onReady", {
          backend,
          availableAnimations: [...actionsById.keys()],
          initialAnimationId: activeAnimId,
          autoRotate: Boolean(controls?.autoRotate),
        });
      }
    } catch (error) {
      if (disposed) return;
      console.error("[characters] Failed to start 3D viewer:", error);
      emit("onError", classifyCharacterLoadError(error), error);
    }
  };

  start();

  return {
    setViewPreset(presetId) {
      applyCameraPreset(presetId === "face" ? "face" : "full");
    },
    resetView() {
      applyCameraPreset("full");
    },
    playAnimation,
    setAutoRotate,
    setReducedMotion(value) {
      reducedMotion = Boolean(value);
      if (controls) {
        controls.enableDamping = !reducedMotion;
        if (reducedMotion && controls.autoRotate) {
          controls.autoRotate = false;
          emit("onAutoRotateChange", false);
        }
      }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      running = false;
      renderer?.setAnimationLoop(null);

      for (const fn of cleanups.splice(0)) {
        try {
          fn();
        } catch (err) {
          console.error("[characters] cleanup error:", err);
        }
      }

      if (mixer) {
        mixer.stopAllAction();
        mixer.uncacheRoot(mixer.getRoot());
        mixer = null;
      }
      actionsById.clear();

      controls?.dispose();
      controls = null;

      disposeSceneResources(scene);
      floorAlphaTex?.dispose();
      floorAlphaTex = null;
      ringTex?.dispose();
      ringTex = null;
      envTarget?.dispose();
      envTarget = null;
      if (scene) {
        scene.environment = null;
        scene.background = null;
      }
      scene = null;

      renderer?.dispose();
      renderer?.domElement?.remove();
      renderer = null;
    },
  };
}
