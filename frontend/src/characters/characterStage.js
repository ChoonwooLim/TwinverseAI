/**
 * Real-time 3D studio stage for character presets on three.js r187 WebGPURenderer
 * (WebGPU with automatic WebGL 2 fallback). Reuses loaders.js (GLTF + Meshopt + KTX2).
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
  cameraPositionFromSpherical,
  cameraTransitionDuration,
  classifyCharacterLoadError,
  computeCameraPresets,
  interpolateCameraState,
  pickInitialAnimationId,
  resolveAvailableAnimations,
  toggleCameraPreset,
} from "./characterViewerLogic";

const MAX_PIXEL_RATIO = 2;
const MAX_FRAME_DELTA = 1 / 20;
const STUDIO_FOV = 34;
const AUTO_ROTATE_SPEED = 0.55;
const ROOT_BONE_PATTERN = /(?:^|[.:/_-])(root|hips|pelvis|armature)(?:$|[.:/_-])/i;

/**
 * Builds a soft studio softbox environment scene purely with `three/webgpu` classes
 * and bakes it into a PMREM texture. Avoids cross-entry `three` vs `three/webgpu` mixing
 * and keeps reflections soft so human skin never looks plasticky.
 */
function createStudioEnvironment(renderer) {
  const envScene = new Scene();
  envScene.background = new Color(0x0c1018);

  const boxGeom = new BoxGeometry(1, 1, 1);
  const disposables = [boxGeom];

  const shellMat = new MeshBasicMaterial({ color: 0x111726, side: BackSide });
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

  // Overhead neutral diffuser
  addPanel(0xf5f7ff, 1.35, [0, 9.5, 1.5], [7, 0.2, 6]);
  // Key warm softbox (front-right)
  addPanel(0xfff1e0, 2.2, [7.5, 4.8, 6.2], [0.25, 4.4, 5.2]);
  // Fill cool softbox (front-left)
  addPanel(0xd7e6ff, 1.15, [-8.0, 3.6, 5.0], [0.25, 4.0, 5.0]);
  // Rim soft strip (back-left)
  addPanel(0xeef4ff, 1.65, [-4.5, 5.4, -7.8], [4.5, 3.2, 0.25]);
  // Subtle bounce floor
  addPanel(0x1a2235, 0.55, [0, -1.5, 0], [16, 0.2, 16]);

  const pmrem = new PMREMGenerator(renderer);
  const target = pmrem.fromScene(envScene, 0.045);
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

/** Procedural showroom floor light ring tinted with the character's gate color. */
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

  // Soft ambient pool around feet
  const pool = ctx.createRadialGradient(half, half, 0, half, half, half * 0.85);
  pool.addColorStop(0, `rgba(${r},${g},${b},0.16)`);
  pool.addColorStop(0.45, `rgba(${r},${g},${b},0.06)`);
  pool.addColorStop(0.75, `rgba(${r},${g},${b},0.02)`);
  pool.addColorStop(1, `rgba(${r},${g},${b},0)`);
  ctx.fillStyle = pool;
  ctx.fillRect(0, 0, size, size);

  // Outer diffused ring halo
  const halo = ctx.createRadialGradient(half, half, half * 0.52, half, half, half * 0.78);
  halo.addColorStop(0, `rgba(${r},${g},${b},0)`);
  halo.addColorStop(0.42, `rgba(${r},${g},${b},0.22)`);
  halo.addColorStop(0.5, `rgba(${r},${g},${b},0.48)`);
  halo.addColorStop(0.58, `rgba(${r},${g},${b},0.18)`);
  halo.addColorStop(1, `rgba(${r},${g},${b},0)`);
  ctx.fillStyle = halo;
  ctx.fillRect(0, 0, size, size);

  // Crisp primary specular ring
  ctx.beginPath();
  ctx.arc(half, half, half * 0.65, 0, Math.PI * 2);
  ctx.strokeStyle = `rgba(${Math.min(255, r + 60)},${Math.min(255, g + 60)},${Math.min(255, b + 60)},0.78)`;
  ctx.lineWidth = 2.2;
  ctx.stroke();

  // Subtle inner hairline ring
  ctx.beginPath();
  ctx.arc(half, half, half * 0.50, 0, Math.PI * 2);
  ctx.strokeStyle = `rgba(${r},${g},${b},0.26)`;
  ctx.lineWidth = 1.2;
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

/** Normalizes the loaded character to target metres tall, centered on X/Z with soles at y = 0. */
function normalizeCharacterRoot(gltfScene, targetHeightM) {
  const wrapper = new Group();
  wrapper.name = "CharacterRoot";
  wrapper.add(gltfScene);

  gltfScene.traverse((object) => {
    if (!object.isMesh) return;
    object.castShadow = true;
    object.receiveShadow = true;
    if (object.isSkinnedMesh) object.frustumCulled = false;

    const materials = Array.isArray(object.material) ? object.material : [object.material];
    for (const material of materials) {
      if (!material) continue;
      // Conservative environment reflections keep skin natural rather than plastic-looking.
      if (typeof material.envMapIntensity === "number") {
        material.envMapIntensity = Math.min(material.envMapIntensity, 0.72);
      }
    }
  });

  wrapper.updateMatrixWorld(true);
  const rawBox = new Box3().setFromObject(gltfScene);
  const rawSize = new Vector3();
  const rawCenter = new Vector3();
  rawBox.getSize(rawSize);
  rawBox.getCenter(rawCenter);

  let measuredHeight = targetHeightM;
  let appliedScale = 1;
  if (Number.isFinite(rawSize.y) && rawSize.y > 0.001) {
    appliedScale = targetHeightM / rawSize.y;
    gltfScene.scale.multiplyScalar(appliedScale);
    wrapper.updateMatrixWorld(true);

    const scaledBox = new Box3().setFromObject(gltfScene);
    const scaledCenter = new Vector3();
    scaledBox.getCenter(scaledCenter);
    gltfScene.position.x -= scaledCenter.x;
    gltfScene.position.z -= scaledCenter.z;
    if (Number.isFinite(scaledBox.min.y)) {
      gltfScene.position.y -= scaledBox.min.y;
    }
    wrapper.updateMatrixWorld(true);

    const finalSize = new Vector3();
    new Box3().setFromObject(gltfScene).getSize(finalSize);
    if (Number.isFinite(finalSize.y) && finalSize.y > 0.2) {
      measuredHeight = finalSize.y;
    }
  }

  return { wrapper, heightM: measuredHeight, scale: appliedScale };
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
      if (state.done) transition = null;
    }

    controls?.update();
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

      renderer = new WebGPURenderer({ antialias: true, alpha: true, powerPreference: "high-performance" });
      renderer.setClearColor(0x000000, 0);
      renderer.toneMapping = AgXToneMapping;
      // Conservative exposure keeps MetaHuman skin tones natural without plastic sheen.
      renderer.toneMappingExposure = 0.92;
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
      scene.environmentIntensity = 0.42;

      // ── 3-point studio lighting + subtle floor bounce ──
      const coarse = typeof window !== "undefined" && window.matchMedia?.("(pointer: coarse)").matches;
      const keyLight = new DirectionalLight(0xfff5ea, 1.55);
      keyLight.position.set(2.2, 3.2, 2.6);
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

      const fillLight = new DirectionalLight(0xd8e6ff, 0.55);
      fillLight.position.set(-2.6, 2.0, 2.0);
      scene.add(fillLight);

      const rimColor = new Color(0xffffff).lerp(new Color(options.accent || "#00d4ff"), 0.22);
      const rimLight = new DirectionalLight(rimColor, 0.85);
      rimLight.position.set(-1.5, 2.5, -2.6);
      scene.add(rimLight);

      const hemiLight = new HemisphereLight(0xe8eef8, 0x141824, 0.25);
      scene.add(hemiLight);

      // ── Showroom floor: soft matte plinth, contact shadow catcher & gate-color reflection ring ──
      floorAlphaTex = createRadialFloorAlphaTexture(256);
      const floorDisc = new Mesh(
        new CircleGeometry(2.5, 64),
        new MeshStandardMaterial({
          color: 0x0c111f,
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
        new ShadowMaterial({ opacity: 0.42, transparent: true, depthWrite: false }),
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
          opacity: 0.62,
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

      emit("onProgress", { percent: 100, loaded: 0, total: 0, label: "스튜디오 조명 구성 중" });

      const targetHeightM = Number.isFinite(options.heightCm)
        ? options.heightCm / 100
        : DEFAULT_CHARACTER_HEIGHT_M;
      const { wrapper, heightM, scale: modelScale } = normalizeCharacterRoot(gltf.scene, targetHeightM);
      scene.add(wrapper);

      // ── Animations ──
      const clips = Array.isArray(gltf.animations) ? gltf.animations : [];
      const clipByName = new Map(clips.map((clip) => [clip.name, clip]));
      const available = resolveAvailableAnimations(options.declaredAnimations ?? [], clips.map((c) => c.name));
      if (available.length > 0) {
        mixer = new AnimationMixer(gltf.scene);
        for (const entry of available) {
          const rawClip = clipByName.get(entry.clipName);
          if (!rawClip) continue;
          const clip = entry.id === "walk" ? ensureInPlaceWalkClip(rawClip, modelScale) : rawClip;
          const action = mixer.clipAction(clip);
          action.setLoop(LoopRepeat, Infinity);
          actionsById.set(entry.id, action);
        }
        const initialId = pickInitialAnimationId(available, "idle");
        if (initialId && actionsById.has(initialId)) {
          activeAnimId = initialId;
          const initialAction = actionsById.get(initialId);
          initialAction.reset().play();
          mixer.update(0);
        }
      }

      // ── Camera & OrbitControls ──
      cameraPresets = computeCameraPresets(heightM);
      camera = new PerspectiveCamera(STUDIO_FOV, 1, 0.08, 40);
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

      // Render one full frame immediately before fading out the loading overlay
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
