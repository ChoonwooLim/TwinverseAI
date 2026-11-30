/**
 * Imperative Three.js WebGL studio controller for the Web3D multi-format character viewer.
 *
 * Features:
 * - Dark glass studio matching MetaHuman showroom (3-point lighting, procedural RoomEnvironment IBL, soft contact shadow)
 * - Automatic Z-up -> Y-up normalization, Y=0 floor placement, X/Z centering, camera-only framing (model scale untouched)
 * - Smooth OrbitControls, Full/Face(top 12%)/Front camera presets, prefers-reduced-motion support
 * - AnimationMixer with crossfade, speed, pause, loop, and VRM springBone + lookAt + expression updates
 * - Hidden-tab pause, WebGL context-loss handling, thumbnail capture, and complete GPU disposal
 */
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import {
  assembleClipCatalog,
  applyMaterialSafetyNet,
  collectModelStats,
  disposeObject3D,
  loadCharacterModel,
  loadExtraAnimationClips,
} from "./modelLoaders";
import { computeCameraFraming, shouldRotateZUp } from "./web3dLogic";

const STUDIO_BG_HEX = 0x090e1c;
const CAMERA_FOV = 38;
const CAMERA_LERP_DURATION_S = 0.45;
const CROSSFADE_DURATION_S = 0.28;

function isWebGLAvailable() {
  try {
    const canvas = document.createElement("canvas");
    return Boolean(
      window.WebGL2RenderingContext && (canvas.getContext("webgl2") || canvas.getContext("webgl")),
    );
  } catch {
    return false;
  }
}

function createFloorGradientTexture() {
  const size = 256;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const grad = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  grad.addColorStop(0, "rgba(32, 44, 78, 0.55)");
  grad.addColorStop(0.55, "rgba(18, 25, 48, 0.28)");
  grad.addColorStop(1, "rgba(9, 14, 28, 0)");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Computes a robust world bounding box including skinned meshes.
 */
function computeAccurateBounds(root) {
  root.updateMatrixWorld(true);
  const box = new THREE.Box3();
  const tempBox = new THREE.Box3();
  let found = false;

  root.traverse((obj) => {
    if (obj.isSkinnedMesh) {
      try {
        obj.computeBoundingBox();
        if (obj.boundingBox && !obj.boundingBox.isEmpty()) {
          tempBox.copy(obj.boundingBox).applyMatrix4(obj.matrixWorld);
          box.union(tempBox);
          found = true;
          return;
        }
      } catch {
        // Fall through to standard Box3 expansion
      }
    }
    if (obj.isMesh || obj.isPoints) {
      const geo = obj.geometry;
      if (geo) {
        if (!geo.boundingBox) geo.computeBoundingBox();
        if (geo.boundingBox && !geo.boundingBox.isEmpty()) {
          tempBox.copy(geo.boundingBox).applyMatrix4(obj.matrixWorld);
          box.union(tempBox);
          found = true;
        }
      }
    }
  });

  if (!found || box.isEmpty()) {
    box.setFromObject(root);
  }
  return box;
}

export function createWeb3DController({
  container,
  character,
  reducedMotion = false,
  onProgress,
  onReady,
  onError,
  onFirstRender,
}) {
  let disposed = false;
  let rafId = null;
  let hidden = typeof document !== "undefined" ? document.hidden : false;
  let firstFrameNotified = false;
  let frameCounter = 0;

  let renderer = null;
  let scene = null;
  let camera = null;
  let controls = null;
  let pmremGenerator = null;
  let envRenderTarget = null;
  let floorTexture = null;
  let floorMesh = null;
  let shadowMesh = null;
  let keyLight = null;
  let fillLight = null;
  let rimLight = null;
  let resizeObserver = null;

  let modelWrapper = null;
  let loadedRoot = null;
  let loadedVrm = null;
  let loadedVrmUtils = null;
  let disposeActiveLoaders = () => {};

  let mixer = null;
  let threeClips = [];
  let activeAction = null;
  let playbackPaused = false;
  let playbackRate = 1;
  let playbackLoop = true;
  let currentFraming = null;
  let animBoundTick = 0;

  // Smooth camera transition state
  let cameraTransition = null;
  const clock = new THREE.Clock();

  const onContextLost = (event) => {
    event.preventDefault();
    stopLoop();
    onError?.(new Error("WebGL 컨텍스트가 손실되었습니다. 다시 시도 버튼을 눌러 주세요."));
  };

  function stopLoop() {
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
  }

  function applyCameraPreset(viewName, { instant = false } = {}) {
    if (!currentFraming || !camera || !controls) return;
    const preset = viewName === "face" ? currentFraming.face : currentFraming.full;
    const targetPos = new THREE.Vector3(preset.position.x, preset.position.y, preset.position.z);
    const targetLook = new THREE.Vector3(preset.target.x, preset.target.y, preset.target.z);

    if (instant || reducedMotion) {
      cameraTransition = null;
      camera.position.copy(targetPos);
      controls.target.copy(targetLook);
      controls.update();
      return;
    }

    cameraTransition = {
      elapsed: 0,
      duration: CAMERA_LERP_DURATION_S,
      fromPos: camera.position.clone(),
      toPos: targetPos,
      fromTarget: controls.target.clone(),
      toTarget: targetLook,
    };
  }

  function resize() {
    if (!renderer || !camera || !container) return;
    const width = Math.max(1, container.clientWidth);
    const height = Math.max(1, container.clientHeight);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    renderer.setSize(width, height, false);
  }

  function updateLightsAndStage(framing) {
    const ext = framing.shadowExtent;
    if (keyLight) {
      keyLight.position.set(ext * 1.4, ext * 2.2, ext * 1.6);
      keyLight.target.position.set(0, framing.height * 0.45, 0);
      keyLight.target.updateMatrixWorld();
      keyLight.shadow.camera.left = -ext;
      keyLight.shadow.camera.right = ext;
      keyLight.shadow.camera.top = ext * 1.25;
      keyLight.shadow.camera.bottom = -ext * 0.4;
      keyLight.shadow.camera.near = Math.max(ext * 0.1, 0.05);
      keyLight.shadow.camera.far = ext * 7.5;
      keyLight.shadow.camera.updateProjectionMatrix();
    }
    if (fillLight) {
      fillLight.position.set(-ext * 1.8, ext * 1.1, ext * 1.0);
    }
    if (rimLight) {
      rimLight.position.set(-ext * 1.0, ext * 1.8, -ext * 2.0);
    }
    if (floorMesh) {
      floorMesh.scale.setScalar(framing.groundRadius);
    }
    if (shadowMesh) {
      shadowMesh.scale.setScalar(framing.groundRadius * 1.15);
    }
  }

  function renderFrame() {
    if (disposed || hidden || !renderer || !scene || !camera) return;
    rafId = requestAnimationFrame(renderFrame);

    const delta = Math.min(clock.getDelta(), 0.05);

    if (cameraTransition) {
      cameraTransition.elapsed += delta;
      const t = Math.min(1, cameraTransition.elapsed / cameraTransition.duration);
      const eased = 1 - Math.pow(1 - t, 3);
      camera.position.lerpVectors(cameraTransition.fromPos, cameraTransition.toPos, eased);
      controls.target.lerpVectors(cameraTransition.fromTarget, cameraTransition.toTarget, eased);
      if (t >= 1) cameraTransition = null;
    }

    if (mixer && !playbackPaused) {
      mixer.update(delta * playbackRate);
      // Periodically refresh bounding box during active animations so shadow/bounds stay current.
      animBoundTick += delta;
      if (animBoundTick >= 1.0 && loadedRoot) {
        animBoundTick = 0;
        computeAccurateBounds(loadedRoot);
      }
    }

    if (loadedVrm) {
      try {
        loadedVrm.update(delta);
      } catch {
        // Ignore non-fatal VRM spring bone edge cases
      }
    }

    controls?.update();
    renderer.render(scene, camera);

    if (!firstFrameNotified && loadedRoot) {
      frameCounter += 1;
      // Wait 3 rendered frames so textures, shadows, and VRM spring bones settle before thumbnail capture.
      if (frameCounter >= 3) {
        firstFrameNotified = true;
        onFirstRender?.();
      }
    }
  }

  function startLoop() {
    if (disposed || hidden || rafId !== null) return;
    clock.getDelta();
    rafId = requestAnimationFrame(renderFrame);
  }

  const onVisibilityChange = () => {
    hidden = document.hidden;
    if (hidden) {
      stopLoop();
    } else if (!disposed && renderer) {
      startLoop();
    }
  };

  async function initAndLoad() {
    if (!isWebGLAvailable()) {
      throw new Error("WebGL 가속을 사용할 수 없는 환경입니다.");
    }

    renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: false,
      powerPreference: "high-performance",
    });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.06;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.domElement.style.display = "block";
    renderer.domElement.style.width = "100%";
    renderer.domElement.style.height = "100%";
    renderer.domElement.addEventListener("webglcontextlost", onContextLost, false);

    while (container.firstChild) container.removeChild(container.firstChild);
    container.appendChild(renderer.domElement);

    scene = new THREE.Scene();
    scene.background = new THREE.Color(STUDIO_BG_HEX);

    // Procedural dark studio IBL (no external HDRI network request)
    pmremGenerator = new THREE.PMREMGenerator(renderer);
    const roomEnv = new RoomEnvironment();
    envRenderTarget = pmremGenerator.fromScene(roomEnv, 0.04);
    scene.environment = envRenderTarget.texture;
    scene.environmentIntensity = 0.55;
    roomEnv.dispose();

    const width = Math.max(1, container.clientWidth);
    const height = Math.max(1, container.clientHeight);
    camera = new THREE.PerspectiveCamera(CAMERA_FOV, width / height, 0.01, 500);
    renderer.setSize(width, height, false);

    controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.075;
    controls.enablePan = false;
    controls.maxPolarAngle = Math.PI * 0.495;
    controls.minPolarAngle = 0.12;
    controls.autoRotate = !reducedMotion;
    controls.autoRotateSpeed = 1.4;
    controls.addEventListener("start", () => {
      cameraTransition = null;
    });

    // Studio 3-point lighting + soft ambient hemisphere
    const hemi = new THREE.HemisphereLight(0xc8d8f0, 0x161d33, 0.5);
    scene.add(hemi);

    keyLight = new THREE.DirectionalLight(0xfff6eb, 2.15);
    keyLight.castShadow = true;
    keyLight.shadow.mapSize.set(2048, 2048);
    keyLight.shadow.bias = -0.0004;
    keyLight.shadow.normalBias = 0.02;
    scene.add(keyLight);
    scene.add(keyLight.target);

    fillLight = new THREE.DirectionalLight(0xc2d8ff, 0.9);
    scene.add(fillLight);

    rimLight = new THREE.DirectionalLight(0x7dd3fc, 1.3);
    scene.add(rimLight);

    // Subtle dark studio floor disc + soft contact shadow receiver at Y = 0
    floorTexture = createFloorGradientTexture();
    const floorGeo = new THREE.CircleGeometry(1, 64);
    floorGeo.rotateX(-Math.PI / 2);
    const floorMat = new THREE.MeshBasicMaterial({
      map: floorTexture,
      transparent: true,
      depthWrite: false,
    });
    floorMesh = new THREE.Mesh(floorGeo, floorMat);
    floorMesh.position.y = -0.0005;
    scene.add(floorMesh);

    const shadowGeo = new THREE.CircleGeometry(1, 64);
    shadowGeo.rotateX(-Math.PI / 2);
    const shadowMat = new THREE.ShadowMaterial({ opacity: 0.38, depthWrite: false });
    shadowMesh = new THREE.Mesh(shadowGeo, shadowMat);
    shadowMesh.receiveShadow = true;
    shadowMesh.position.y = 0;
    scene.add(shadowMesh);

    if (typeof ResizeObserver !== "undefined") {
      resizeObserver = new ResizeObserver(resize);
      resizeObserver.observe(container);
    }
    window.addEventListener("resize", resize);
    document.addEventListener("visibilitychange", onVisibilityChange);

    // Load the 3D character asset
    const loaded = await loadCharacterModel({ character, renderer, onProgress });
    if (disposed) {
      disposeObject3D(loaded.root, loaded.vrmUtils);
      loaded.disposeLoaders?.();
      return;
    }

    loadedRoot = loaded.root;
    loadedVrm = loaded.vrm;
    loadedVrmUtils = loaded.vrmUtils || null;
    disposeActiveLoaders = loaded.disposeLoaders || (() => {});

    if (!loadedRoot) {
      throw new Error("모델 안에 표시할 3D 장면이 비어 있습니다.");
    }

    onProgress?.({ progress: 94, stageLabel: "재질·좌표계·카메라 맞추는 중…" });

    // Wrap root in outer position wrapper + inner axis group so neither VRM0 rotation nor
    // root-level animation tracks are clobbered by floor/axis normalization, and scale is untouched.
    modelWrapper = new THREE.Group();
    const axisGroup = new THREE.Group();
    axisGroup.add(loadedRoot);
    modelWrapper.add(axisGroup);
    scene.add(modelWrapper);

    // Initial bounds for Z-up detection
    const rawBox = computeAccurateBounds(modelWrapper);
    const rawSize = new THREE.Vector3();
    rawBox.getSize(rawSize);

    if (shouldRotateZUp(rawSize, character.up_axis, character.format)) {
      axisGroup.rotation.x = -Math.PI / 2;
      modelWrapper.updateMatrixWorld(true);
    }

    // Recompute bounds after optional axis rotation, center X/Z and place feet on Y = 0
    const alignedBox = computeAccurateBounds(modelWrapper);
    const alignedCenter = new THREE.Vector3();
    const alignedSize = new THREE.Vector3();
    alignedBox.getCenter(alignedCenter);
    alignedBox.getSize(alignedSize);

    modelWrapper.position.x -= alignedCenter.x;
    modelWrapper.position.z -= alignedCenter.z;
    modelWrapper.position.y -= alignedBox.min.y;
    modelWrapper.updateMatrixWorld(true);

    // Compute camera framing in the model's native scale (never altering root.scale)
    const aspect = Math.max(1, container.clientWidth) / Math.max(1, container.clientHeight);
    currentFraming = computeCameraFraming(alignedSize, CAMERA_FOV, aspect);

    // Material, skinning, and point-cloud safety net
    applyMaterialSafetyNet(loadedRoot, {
      format: character.format,
      pointSize: currentFraming.pointSize,
    });

    // Camera & controls bounds
    camera.near = currentFraming.near;
    camera.far = currentFraming.far;
    camera.updateProjectionMatrix();
    controls.minDistance = currentFraming.minDistance;
    controls.maxDistance = currentFraming.maxDistance;
    updateLightsAndStage(currentFraming);
    applyCameraPreset("full", { instant: true });

    // VRM lookAt targets the active studio camera
    if (loadedVrm?.lookAt) {
      loadedVrm.lookAt.target = camera;
    }

    // Load optional companion animation files (BVH / FBX / GLB)
    let extraClipsResult = { clips: [], skippedCount: 0 };
    if (Array.isArray(character.extra_files) && character.extra_files.some((f) => f.role === "animation")) {
      onProgress?.({ progress: 97, stageLabel: "추가 동작 파일 연결 중…" });
      extraClipsResult = await loadExtraAnimationClips({
        extraFiles: character.extra_files,
        root: loadedRoot,
        renderer,
        fileToken: character.file_token || null,
      });
      if (disposed) return;
    }

    const catalog = assembleClipCatalog(loaded.animations, extraClipsResult.clips);
    threeClips = catalog.threeClips;

    if (threeClips.length > 0) {
      mixer = new THREE.AnimationMixer(loadedRoot);
      playClip(0, { crossfade: false });
    }

    const stats = collectModelStats(loadedRoot, {
      clipCount: catalog.entries.length,
      fileSize: character.size_bytes || 0,
      format: character.format || "",
    });

    onProgress?.({ progress: 100, stageLabel: "완료" });
    onReady?.({
      clips: catalog.entries,
      skippedExtraCount: extraClipsResult.skippedCount,
      expressions: loaded.expressions || [],
      stats,
    });

    startLoop();
  }

  function playClip(index, { crossfade = true } = {}) {
    if (!mixer || index < 0 || index >= threeClips.length) return;
    const clip = threeClips[index];
    if (!clip) return;
    const nextAction = mixer.clipAction(clip);
    nextAction.enabled = true;
    nextAction.setLoop(playbackLoop ? THREE.LoopRepeat : THREE.LoopOnce, playbackLoop ? Infinity : 1);
    nextAction.clampWhenFinished = !playbackLoop;
    nextAction.reset();

    if (activeAction && activeAction !== nextAction && crossfade) {
      nextAction.play();
      activeAction.crossFadeTo(nextAction, CROSSFADE_DURATION_S, false);
    } else {
      if (activeAction && activeAction !== nextAction) {
        activeAction.stop();
      }
      nextAction.play();
    }
    activeAction = nextAction;
    playbackPaused = false;
  }

  function setPaused(paused) {
    playbackPaused = Boolean(paused);
  }

  function setRate(rate) {
    if (typeof rate === "number" && Number.isFinite(rate) && rate > 0) {
      playbackRate = rate;
    }
  }

  function setLoop(loop) {
    playbackLoop = Boolean(loop);
    if (activeAction) {
      activeAction.setLoop(playbackLoop ? THREE.LoopRepeat : THREE.LoopOnce, playbackLoop ? Infinity : 1);
      activeAction.clampWhenFinished = !playbackLoop;
      if (playbackLoop && !activeAction.isRunning()) {
        activeAction.reset().play();
      }
    }
  }

  function setAutoRotate(on) {
    if (controls) controls.autoRotate = Boolean(on);
  }

  function resetFront() {
    if (controls) controls.autoRotate = false;
    applyCameraPreset("full", { instant: false });
  }

  function setView(viewName) {
    applyCameraPreset(viewName, { instant: false });
  }

  function setExpression(name) {
    const manager = loadedVrm?.expressionManager;
    if (!manager) return;
    manager.resetValues();
    if (name && name !== "neutral") {
      manager.setValue(name, 1.0);
    }
    manager.update();
  }

  /**
   * Renders a fresh frame synchronously and returns a 4:3 JPEG Blob suitable for character cards.
   */
  function captureThumbnailBlob() {
    return new Promise((resolve) => {
      if (disposed || !renderer || !scene || !camera) {
        resolve(null);
        return;
      }
      try {
        renderer.render(scene, camera);
        const src = renderer.domElement;
        const targetW = 640;
        const targetH = 480;
        const out = document.createElement("canvas");
        out.width = targetW;
        out.height = targetH;
        const ctx = out.getContext("2d");
        if (!ctx) {
          resolve(null);
          return;
        }
        // Center-top crop to 4:3 so the character's head stays well framed
        const srcAspect = src.width / Math.max(1, src.height);
        const dstAspect = targetW / targetH;
        let sx = 0;
        let sy = 0;
        let sw = src.width;
        let sh = src.height;
        if (srcAspect > dstAspect) {
          sw = Math.round(src.height * dstAspect);
          sx = Math.round((src.width - sw) / 2);
        } else {
          sh = Math.round(src.width / dstAspect);
          sy = Math.round((src.height - sh) * 0.18);
        }
        ctx.drawImage(src, sx, sy, sw, sh, 0, 0, targetW, targetH);
        out.toBlob((blob) => resolve(blob || null), "image/jpeg", 0.88);
      } catch {
        resolve(null);
      }
    });
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    stopLoop();
    resizeObserver?.disconnect();
    window.removeEventListener("resize", resize);
    document.removeEventListener("visibilitychange", onVisibilityChange);

    if (mixer) {
      mixer.stopAllAction();
      if (loadedRoot) mixer.uncacheRoot(loadedRoot);
      mixer = null;
    }
    activeAction = null;
    threeClips = [];

    if (loadedRoot) {
      disposeObject3D(loadedRoot, loadedVrmUtils);
      loadedRoot = null;
    }
    loadedVrm = null;
    loadedVrmUtils = null;

    try {
      disposeActiveLoaders();
    } catch {
      // Ignore loader teardown errors
    }

    if (floorMesh) {
      floorMesh.geometry?.dispose();
      floorMesh.material?.dispose();
      floorMesh = null;
    }
    if (shadowMesh) {
      shadowMesh.geometry?.dispose();
      shadowMesh.material?.dispose();
      shadowMesh = null;
    }
    floorTexture?.dispose();
    floorTexture = null;

    envRenderTarget?.dispose();
    envRenderTarget = null;
    pmremGenerator?.dispose();
    pmremGenerator = null;

    controls?.dispose();
    controls = null;

    if (renderer) {
      renderer.domElement.removeEventListener("webglcontextlost", onContextLost);
      renderer.dispose();
      renderer.domElement.remove();
      renderer = null;
    }

    scene = null;
    camera = null;
    modelWrapper = null;
  }

  initAndLoad().catch((err) => {
    if (!disposed) {
      onError?.(err);
    }
  });

  return {
    playClip,
    setPaused,
    setRate,
    setLoop,
    setAutoRotate,
    setView,
    resetFront,
    setExpression,
    captureThumbnailBlob,
    dispose,
  };
}
