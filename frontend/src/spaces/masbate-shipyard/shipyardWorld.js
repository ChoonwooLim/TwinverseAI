/**
 * Masbate graving-dock shipyard: plain three.js scene module.
 *
 *   const api = mount(container, { onProgress, onReady, onError, onView, onFocusChange });
 *   api.goToView(3); api.dispose();
 *
 * Loaded only through the lazy scene chunk (see ../registry.js), never by the main bundle.
 * The GLB is Y-up, 1 unit = 1 m, compressed with meshopt + quantization + WebP textures.
 */
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { Sky } from "three/addons/objects/Sky.js";
import { MeshoptDecoder } from "three/addons/libs/meshopt_decoder.module.js";
import modelUrl from "./assets/shipyard_web.glb?url";
import { SHIPYARD_VIEWS, blenderToThree, verticalFovFromLens } from "./views";
import { CONTROL_ROOM_VIEW } from "./digitalTwinData";
import { createShipyardDigitalTwin } from "./shipyardDigitalTwin";

const SUN_ELEVATION = 52;
const SUN_AZIMUTH = 140;
const EXPOSURE = 0.68;
const GLIDE_SECONDS = 1.2;
const FLY_SPEED = 18; // m/s, Shift x4
const MIN_EYE_HEIGHT = -12; // dock floor sits below sea level
const DEFAULT_MAX_POLAR = Math.PI * 0.495;
const YARD_GROUPS = /^web_(dock|ship|cranes|buildings|props|vessels)/;
const TERRAIN_NODES = /^web_terrain/;
const SEA_NODE = "Water_Sea";
const FLY_KEYS = new Set(["KeyW", "KeyA", "KeyS", "KeyD", "KeyQ", "KeyE", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"]);

function isPhone() {
  return typeof window !== "undefined" && (window.matchMedia?.("(pointer: coarse)").matches || window.innerWidth < 768);
}

function easeInOutCubic(t) {
  return t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
}

/** Tiling normal map from a sum of sine waves (seamless: every wave has an integer period count). */
function createWaterNormalTexture(size = 256) {
  // Deterministic pseudo-random wave set: integer wave vectors keep the tile seamless,
  // amplitude ~ 1/|k| gives a choppy, non-repeating-looking surface.
  const waves = [];
  let seed = 1337;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  while (waves.length < 18) {
    const kx = Math.round((rand() - 0.5) * 26);
    const ky = Math.round((rand() - 0.5) * 26);
    const k = Math.hypot(kx, ky);
    if (k < 2) continue;
    waves.push([kx, ky, 1.6 / k ** 1.5, rand() * Math.PI * 2]);
  }
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  const image = ctx.createImageData(size, size);
  const strength = 0.55;
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const u = x / size;
      const v = y / size;
      let dx = 0;
      let dy = 0;
      for (const [kx, ky, amp, phase] of waves) {
        const arg = 2 * Math.PI * (kx * u + ky * v) + phase;
        const d = amp * Math.cos(arg);
        dx += d * kx;
        dy += d * ky;
      }
      const nx = -dx * strength * 0.1;
      const ny = -dy * strength * 0.1;
      const len = Math.hypot(nx, ny, 1);
      const i = (y * size + x) * 4;
      image.data[i] = ((nx / len) * 0.5 + 0.5) * 255;
      image.data[i + 1] = ((ny / len) * 0.5 + 0.5) * 255;
      image.data[i + 2] = ((1 / len) * 0.5 + 0.5) * 255;
      image.data[i + 3] = 255;
    }
  }
  ctx.putImageData(image, 0, 0);
  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.colorSpace = THREE.NoColorSpace;
  texture.anisotropy = 4;
  return texture;
}

/** The sea mesh has no UVs; give it world-space ones (1 unit = `tile` metres). */
function addWorldUvs(mesh, tile) {
  const geometry = mesh.geometry;
  const position = geometry.attributes.position;
  const uv = new Float32Array(position.count * 2);
  const v = new THREE.Vector3();
  mesh.updateWorldMatrix(true, false);
  for (let i = 0; i < position.count; i += 1) {
    v.fromBufferAttribute(position, i).applyMatrix4(mesh.matrixWorld);
    uv[i * 2] = v.x / tile;
    uv[i * 2 + 1] = v.z / tile;
  }
  geometry.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
}

function disposeMaterial(material) {
  for (const value of Object.values(material)) {
    if (value && value.isTexture) value.dispose();
  }
  material.dispose();
}

export function mount(container, callbacks = {}) {
  const emit = (name, ...args) => callbacks[name]?.(...args);
  const phone = isPhone();
  let disposed = false;

  // ── Renderer ──
  const renderer = new THREE.WebGLRenderer({ antialias: true, logarithmicDepthBuffer: true, powerPreference: "high-performance" });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, phone ? 1.5 : 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = EXPOSURE;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap; // PCFSoftShadowMap was removed in r18x; PCF + radius is the soft path.
  const canvas = renderer.domElement;
  canvas.tabIndex = 0;
  canvas.setAttribute("aria-label", "조선소 3D 뷰어. 클릭한 뒤 W A S D로 이동, 숫자 1~8로 시점 전환");
  canvas.style.display = "block";
  canvas.style.width = "100%";
  canvas.style.height = "100%";
  canvas.style.touchAction = "none";
  canvas.style.outline = "none";
  container.appendChild(canvas);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(40, 1, 1, 20000);

  // ── Sky, environment, sun ──
  // three.js Sky-example convention (phi from zenith, theta = azimuth about +Y). With 140 deg the
  // sun stands north-east of the yard, so shadows fall toward the sea side and stay visible from
  // the south-east overview instead of hiding behind the buildings.
  const sunDir = new THREE.Vector3().setFromSphericalCoords(
    1,
    THREE.MathUtils.degToRad(90 - SUN_ELEVATION),
    THREE.MathUtils.degToRad(SUN_AZIMUTH),
  );
  const sky = new Sky();
  sky.scale.setScalar(18000);
  const skyUniforms = sky.material.uniforms;
  skyUniforms.turbidity.value = 2.2;
  skyUniforms.rayleigh.value = 1.1;
  skyUniforms.mieCoefficient.value = 0.004;
  skyUniforms.mieDirectionalG.value = 0.8;
  skyUniforms.sunPosition.value.copy(sunDir);
  // The Sky shader has no logarithmic-depth chunk: draw it first, behind everything.
  sky.material.depthTest = false;
  sky.renderOrder = -1000;
  sky.frustumCulled = false;

  const pmrem = new THREE.PMREMGenerator(renderer);
  const envScene = new THREE.Scene();
  const envSky = new Sky();
  envSky.scale.setScalar(1000);
  envSky.material.uniforms.turbidity.value = skyUniforms.turbidity.value;
  envSky.material.uniforms.rayleigh.value = skyUniforms.rayleigh.value;
  envSky.material.uniforms.mieCoefficient.value = skyUniforms.mieCoefficient.value;
  envSky.material.uniforms.mieDirectionalG.value = skyUniforms.mieDirectionalG.value;
  envSky.material.uniforms.sunPosition.value.copy(sunDir);
  envScene.add(envSky);
  const envTarget = pmrem.fromScene(envScene, 0, 1, 2000);
  envSky.geometry.dispose();
  envSky.material.dispose();
  pmrem.dispose();
  scene.environment = envTarget.texture;
  // The Sky shader radiance is very bright; a low intensity keeps specular and shadows readable.
  scene.environmentIntensity = 0.35;
  scene.add(sky);

  const fogColor = new THREE.Color(0xbcd3e3);
  scene.fog = new THREE.FogExp2(fogColor, 0.00011);

  // three's punctual-light units: ~8 is a clear tropical sun against this dimmed sky environment.
  const sun = new THREE.DirectionalLight(0xfff3e2, 8);
  sun.castShadow = true;
  sun.shadow.mapSize.setScalar(phone ? 2048 : 4096);
  sun.shadow.bias = -0.0006;
  sun.shadow.normalBias = 0.06;
  sun.shadow.radius = 2.5;
  const shadowCam = sun.shadow.camera;
  shadowCam.left = -200;
  shadowCam.right = 200;
  shadowCam.top = 200;
  shadowCam.bottom = -200;
  shadowCam.near = 10;
  shadowCam.far = 1400;
  scene.add(sun, sun.target);

  // ── Controls ──
  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.screenSpacePanning = false;
  controls.minDistance = 3;
  controls.maxDistance = 2600;
  controls.maxPolarAngle = DEFAULT_MAX_POLAR;
  controls.zoomToCursor = true;
  controls.touches = { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_PAN };

  // ── Sea (Masbate Tropical Multi-Octave Ocean + Depth-Based Shallows & Surf Foam) ──
  const waterNormal = createWaterNormalTexture(512);
  waterNormal.minFilter = THREE.LinearMipmapLinearFilter;
  waterNormal.magFilter = THREE.LinearFilter;
  waterNormal.generateMipmaps = true;
  const seaUniforms = {
    uTime: { value: 0 },
    uWaterNorm: { value: waterNormal },
    uSeaY: { value: -3.2 },
  };
  const seaMaterial = new THREE.MeshPhysicalMaterial({
    color: 0xffffff,
    roughness: 0.11,
    metalness: 0.0,
    clearcoat: 0.9,
    clearcoatRoughness: 0.07,
    envMap: envTarget.texture,
    envMapIntensity: 0.42,
    transparent: true,
    depthWrite: true,
    polygonOffset: false,
  });
  seaMaterial.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = seaUniforms.uTime;
    shader.uniforms.uWaterNorm = seaUniforms.uWaterNorm;
    shader.uniforms.uSeaY = seaUniforms.uSeaY;
    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        `#include <common>
        attribute vec3 aWaterData;
        varying vec3 vSeaWorldPos;
        varying vec3 vWaterInfo;`,
      )
      .replace(
        "#include <begin_vertex>",
        `#include <begin_vertex>
        vec4 swp = modelMatrix * vec4(transformed, 1.0);
        vSeaWorldPos = swp.xyz;
        #ifdef USE_COLOR
          vWaterInfo = color.rgb;
        #else
          vWaterInfo = vec3(0.65, 1.0, 0.0);
        #endif`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
        uniform float uTime;
        uniform sampler2D uWaterNorm;
        uniform float uSeaY;
        varying vec3 vSeaWorldPos;
        varying vec3 vWaterInfo;
        float seaHash(vec2 p) {
          p = fract(p * vec2(123.34, 456.21));
          p += dot(p, p + 45.32);
          return fract(p.x * p.y);
        }
        float seaNoise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          float a = seaHash(i);
          float b = seaHash(i + vec2(1.0, 0.0));
          float c = seaHash(i + vec2(0.0, 1.0));
          float d = seaHash(i + vec2(1.0, 1.0));
          return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
        }
        float seaFbm(vec2 p) {
          float v = 0.0;
          float a = 0.5;
          mat2 r = mat2(0.80, -0.60, 0.60, 0.80);
          for (int i = 0; i < 4; i++) {
            v += a * seaNoise(p);
            p = r * p * 2.04 + vec2(13.1, 7.7);
            a *= 0.5;
          }
          return v;
        }
        vec2 rot2(vec2 p, float a) {
          float c = cos(a), s = sin(a);
          return vec2(c * p.x - s * p.y, s * p.x + c * p.y);
        }`,
      )
      .replace(
        "#include <color_fragment>",
        `float rawDepthM = vWaterInfo.r * 14.0;
        float structDist = vWaterInfo.g * 8.0;
        float fbmLarge = seaFbm(vSeaWorldPos.xz * 0.032 + vec2(uTime * 0.015, -uTime * 0.010));
        float fbmDetail = seaFbm(vSeaWorldPos.xz * 0.24 + vec2(-uTime * 0.04, uTime * 0.03));
        // Separate natural sloping sandy beaches (|X| > 136m) from concrete harbor quay/caisson (|X| <= 136m)
        float isBeach = smoothstep(134.0, 146.0, abs(vSeaWorldPos.x));
        float warpM = (fbmLarge - 0.5) * 0.85 + (fbmDetail - 0.5) * 0.25;
        float depthM = max(0.0, rawDepthM + warpM);
        // Tropical Masbate depth palette: sandy aqua -> turquoise shallows -> mid marine -> deep sapphire
        vec3 colEdge = vec3(0.18, 0.56, 0.49);
        vec3 colShallow = vec3(0.045, 0.34, 0.42);
        vec3 colMid = vec3(0.015, 0.155, 0.265);
        vec3 colDeep = vec3(0.008, 0.068, 0.145);
        vec3 waterCol = mix(colEdge, colShallow, smoothstep(0.0, 1.4, depthM));
        waterCol = mix(waterCol, colMid, smoothstep(1.1, 4.8, depthM));
        waterCol = mix(waterCol, colDeep, smoothstep(4.4, 11.5, depthM));
        waterCol *= 0.90 + 0.20 * fbmLarge;
        // Organic irregular tropical surf on sandy beaches ONLY (zero zebra stripes on quay/tug!)
        float swashPhase = depthM * 2.4 - uTime * 1.25 + fbmLarge * 6.5;
        float waveBands = pow(max(0.0, sin(swashPhase)), 6.0) * smoothstep(2.4, 0.2, depthM) * isBeach;
        float foamLace = smoothstep(0.38, 0.78, fbmDetail * 0.72 + fbmLarge * 0.38);
        float edgeFoam = smoothstep(0.55, 0.03, depthM) * (0.35 + 0.65 * foamLace) * isBeach;
        float structFoam = smoothstep(0.85, 0.06, structDist) * smoothstep(0.2, 1.0, depthM) * foamLace * 0.28 * (1.0 - isBeach * 0.5);
        float seaFoam = clamp((waveBands * foamLace * 0.65 + edgeFoam * 0.78 + structFoam), 0.0, 0.88);
        vec3 foamColor = vec3(0.86, 0.91, 0.94);
        diffuseColor.rgb = mix(waterCol, foamColor, seaFoam);
        // Silky shoreline alpha feathering (eliminates hard razor-cut beach line)
        float shoreAlpha = mix(1.0, smoothstep(0.0, 0.45, depthM), isBeach);
        diffuseColor.a = clamp(max(shoreAlpha, seaFoam * 0.92), 0.0, 1.0);
        if (diffuseColor.a < 0.015) discard;`,
      )
      .replace(
        "#include <roughnessmap_fragment>",
        `#include <roughnessmap_fragment>
        roughnessFactor = mix(roughnessFactor, 0.78, seaFoam);`,
      )
      .replace(
        "#include <normal_fragment_maps>",
        `float camDist = length(cameraPosition - vSeaWorldPos);
        vec2 uv1 = vSeaWorldPos.xz / 7.5 + vec2(uTime * 0.022, uTime * 0.014);
        vec2 uv2 = rot2(vSeaWorldPos.xz, 0.73) / 29.0 + vec2(-uTime * 0.011, uTime * 0.016);
        vec2 uv3 = rot2(vSeaWorldPos.xz, 1.97) / 127.0 + vec2(uTime * 0.004, -uTime * 0.006);
        vec3 n1 = texture2D(uWaterNorm, uv1).xyz * 2.0 - 1.0;
        vec3 n2 = texture2D(uWaterNorm, uv2).xyz * 2.0 - 1.0;
        vec3 n3 = texture2D(uWaterNorm, uv3).xyz * 2.0 - 1.0;
        // Distance-fade fine ripples so aerial views NEVER show grid tiling
        float w1 = (1.0 - smoothstep(85.0, 480.0, camDist)) * 0.34;
        float w2 = (1.0 - smoothstep(450.0, 2200.0, camDist)) * 0.28;
        float w3 = 0.24;
        vec3 worldPerturb = normalize(vec3(
          n1.x * w1 + n2.x * w2 + n3.x * w3,
          1.0,
          n1.y * w1 + n2.y * w2 + n3.y * w3
        ));
        normal = normalize((viewMatrix * vec4(worldPerturb, 0.0)).xyz);`,
      );
  };
  let seaMesh = null;
  const digitalTwin = createShipyardDigitalTwin(scene, renderer);

  // ── State ──
  const yardBox = new THREE.Box3();
  let currentLens = SHIPYARD_VIEWS[0].lens;
  let glide = null;
  let activeView = 1;
  const keys = new Set();
  let shift = false;
  let running = false;
  let visible = true;
  let onScreen = true;
  let ready = false;
  const timer = new THREE.Timer();
  const tmpForward = new THREE.Vector3();
  const tmpRight = new THREE.Vector3();
  const tmpMove = new THREE.Vector3();
  const cleanups = [];

  function updateFov() {
    camera.fov = verticalFovFromLens(currentLens, camera.aspect || 1);
    camera.updateProjectionMatrix();
  }

  function polarOf(pos, target) {
    const offset = new THREE.Vector3().subVectors(pos, target);
    return Math.acos(THREE.MathUtils.clamp(offset.y / offset.length(), -1, 1));
  }

  function viewTargets(view) {
    const pos = new THREE.Vector3(...blenderToThree(view.pos));
    const target = new THREE.Vector3(...blenderToThree(view.target));
    return { pos, target };
  }

  function goToView(id, instant = false) {
    const view = SHIPYARD_VIEWS.find((v) => v.id === id);
    if (!view) return;
    const { pos, target } = viewTargets(view);
    // Allow looking up from inside the dock for views authored that way.
    controls.maxPolarAngle = Math.max(DEFAULT_MAX_POLAR, polarOf(pos, target) + 0.02);
    activeView = id;
    emit("onView", id);
    if (instant) {
      glide = null;
      camera.position.copy(pos);
      controls.target.copy(target);
      currentLens = view.lens;
      updateFov();
      controls.update();
      return;
    }
    glide = {
      t: 0,
      fromPos: camera.position.clone(),
      fromTarget: controls.target.clone(),
      fromLens: currentLens,
      toPos: pos,
      toTarget: target,
      toLens: view.lens,
    };
  }

  function stepGlide(dt) {
    if (!glide) return;
    glide.t = Math.min(1, glide.t + dt / GLIDE_SECONDS);
    const k = easeInOutCubic(glide.t);
    camera.position.lerpVectors(glide.fromPos, glide.toPos, k);
    controls.target.lerpVectors(glide.fromTarget, glide.toTarget, k);
    currentLens = THREE.MathUtils.lerp(glide.fromLens, glide.toLens, k);
    updateFov();
    if (glide.t >= 1) glide = null;
  }

  function stepFly(dt) {
    if (keys.size === 0) return;
    const speed = FLY_SPEED * (shift ? 4 : 1) * dt;
    camera.getWorldDirection(tmpForward);
    tmpForward.y = 0;
    if (tmpForward.lengthSq() < 1e-6) tmpForward.set(0, 0, -1);
    tmpForward.normalize();
    tmpRight.crossVectors(tmpForward, camera.up).normalize();
    tmpMove.set(0, 0, 0);
    if (keys.has("KeyW") || keys.has("ArrowUp")) tmpMove.add(tmpForward);
    if (keys.has("KeyS") || keys.has("ArrowDown")) tmpMove.sub(tmpForward);
    if (keys.has("KeyD") || keys.has("ArrowRight")) tmpMove.add(tmpRight);
    if (keys.has("KeyA") || keys.has("ArrowLeft")) tmpMove.sub(tmpRight);
    if (keys.has("KeyE")) tmpMove.y += 1;
    if (keys.has("KeyQ")) tmpMove.y -= 1;
    if (tmpMove.lengthSq() === 0) return;
    tmpMove.normalize().multiplyScalar(speed);
    if (camera.position.y + tmpMove.y < MIN_EYE_HEIGHT) tmpMove.y = MIN_EYE_HEIGHT - camera.position.y;
    camera.position.add(tmpMove);
    controls.target.add(tmpMove);
    glide = null;
  }

  function resize() {
    const w = Math.max(1, container.clientWidth);
    const h = Math.max(1, container.clientHeight);
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    updateFov();
  }

  function frame(timestamp) {
    timer.update(timestamp);
    const dt = Math.min(timer.getDelta(), 0.1);
    const t = timer.getElapsed();
    stepGlide(dt);
    stepFly(dt);
    controls.update(dt);
    if (camera.position.y < MIN_EYE_HEIGHT) camera.position.y = MIN_EYE_HEIGHT;
    // Sea ripples: advance shader time for 3-octave non-repeating waves + shoreline surf.
    seaUniforms.uTime.value = t;
    sky.position.copy(camera.position);
    renderer.render(scene, camera);
    digitalTwin.tick(t, camera);
  }

  function updateLoop() {
    const shouldRun = ready && visible && onScreen && !disposed;
    if (shouldRun === running) return;
    running = shouldRun;
    if (running) {
      timer.update();
      renderer.setAnimationLoop(frame);
    } else {
      renderer.setAnimationLoop(null);
    }
  }

  // ── Input ──
  const onPointerDown = () => {
    if (document.activeElement !== canvas) canvas.focus({ preventScroll: true });
    glide = null;
  };
  const onWheel = () => {
    glide = null;
  };
  const onKeyDown = (event) => {
    if (event.key === "Escape") {
      canvas.blur();
      return;
    }
    shift = event.shiftKey;
    if (/^Digit[1-8]$/.test(event.code) || /^Numpad[1-8]$/.test(event.code)) {
      goToView(Number(event.code.slice(-1)));
      event.preventDefault();
      return;
    }
    if (FLY_KEYS.has(event.code)) {
      keys.add(event.code);
      event.preventDefault();
    }
  };
  const onKeyUp = (event) => {
    shift = event.shiftKey;
    keys.delete(event.code);
  };
  const onFocus = () => emit("onFocusChange", true);
  const onBlur = () => {
    keys.clear();
    shift = false;
    emit("onFocusChange", false);
  };
  canvas.addEventListener("pointerdown", onPointerDown);
  canvas.addEventListener("wheel", onWheel, { passive: true });
  canvas.addEventListener("keydown", onKeyDown);
  canvas.addEventListener("keyup", onKeyUp);
  canvas.addEventListener("focus", onFocus);
  canvas.addEventListener("blur", onBlur);
  cleanups.push(() => {
    canvas.removeEventListener("pointerdown", onPointerDown);
    canvas.removeEventListener("wheel", onWheel);
    canvas.removeEventListener("keydown", onKeyDown);
    canvas.removeEventListener("keyup", onKeyUp);
    canvas.removeEventListener("focus", onFocus);
    canvas.removeEventListener("blur", onBlur);
  });

  const resizeObserver = new ResizeObserver(resize);
  resizeObserver.observe(container);
  cleanups.push(() => resizeObserver.disconnect());

  const intersection = new IntersectionObserver((entries) => {
    onScreen = entries.some((entry) => entry.isIntersecting);
    updateLoop();
  });
  intersection.observe(container);
  cleanups.push(() => intersection.disconnect());

  const onVisibility = () => {
    visible = document.visibilityState !== "hidden";
    updateLoop();
  };
  document.addEventListener("visibilitychange", onVisibility);
  cleanups.push(() => document.removeEventListener("visibilitychange", onVisibility));

  const onContextLost = (event) => {
    event.preventDefault();
    emit("onError", "lost");
  };
  canvas.addEventListener("webglcontextlost", onContextLost);
  cleanups.push(() => canvas.removeEventListener("webglcontextlost", onContextLost));

  resize();

  // ── Load ──
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  loader.load(
    modelUrl,
    (gltf) => {
      if (disposed) {
        gltf.scene.traverse((o) => {
          o.geometry?.dispose();
          if (o.material) (Array.isArray(o.material) ? o.material : [o.material]).forEach(disposeMaterial);
        });
        return;
      }
      const root = gltf.scene;
      root.updateMatrixWorld(true);
      const maxAnisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());

      for (const node of root.children) {
        const name = node.name || "";
        const isYard = YARD_GROUPS.test(name);
        if (isYard) yardBox.expandByObject(node);
        node.traverse((o) => {
          if (!o.isMesh) return;
          const materials = Array.isArray(o.material) ? o.material : [o.material];
          for (const m of materials) {
            for (const key of ["map", "normalMap", "roughnessMap", "metalnessMap", "aoMap", "emissiveMap"]) {
              if (m[key]) m[key].anisotropy = maxAnisotropy;
            }
          }
          if (name === SEA_NODE) return;
          if (TERRAIN_NODES.test(name)) {
            // Terrain is pushed back in depth so beaches and ground tiles never fight it,
            // and receives a wet-sand shoreline darkening band right above SEA_Y (-3.2 m).
            for (const m of materials) {
              m.polygonOffset = true;
              m.polygonOffsetFactor = 5;
              m.polygonOffsetUnits = 5;
              if (!m.userData._wetSandPatched) {
                m.userData._wetSandPatched = true;
                m.onBeforeCompile = (shader) => {
                  shader.vertexShader = shader.vertexShader
                    .replace("#include <common>", "#include <common>\nvarying vec3 vTerWorldPos;")
                    .replace("#include <begin_vertex>", "#include <begin_vertex>\nvTerWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;");
                  shader.fragmentShader = shader.fragmentShader
                    .replace("#include <common>", "#include <common>\nvarying vec3 vTerWorldPos;")
                    .replace(
                      "#include <map_fragment>",
                      `#include <map_fragment>
                      float hAboveSea = vTerWorldPos.y - (-3.2);
                      float wetNoise = sin(vTerWorldPos.x * 0.11) * cos(vTerWorldPos.z * 0.13) * 0.18 + sin(vTerWorldPos.x * 0.37 + vTerWorldPos.z * 0.29) * 0.08;
                      float wetBand = 1.0 - smoothstep(0.05, 0.95, hAboveSea + wetNoise);
                      diffuseColor.rgb *= mix(1.0, 0.60, wetBand * smoothstep(-3.0, -0.2, hAboveSea));`,
                    );
                };
              }
            }
            o.receiveShadow = false;
            o.castShadow = false;
            return;
          }
          if (/^web_ground_tiles/.test(name)) {
            // Push ground slabs slightly back in depth so yard markings & drain gratings never z-fight.
            for (const m of materials) {
              m.polygonOffset = true;
              m.polygonOffsetFactor = 1.5;
              m.polygonOffsetUnits = 1.5;
            }
          } else if (/^web_yard_markings/.test(name)) {
            for (const m of materials) {
              m.polygonOffset = true;
              m.polygonOffsetFactor = -2;
              m.polygonOffsetUnits = -2;
            }
          } else if (/^web_(cranes|dock|buildings|props|ship|vessels|environment_details)/.test(name)) {
            // Double-sided rendering prevents stairs, walkways, gratings, and thin steel plates from turning transparent at grazing/underside angles.
            for (const m of materials) {
              m.side = THREE.DoubleSide;
            }
          }
          o.receiveShadow = true;
          // Ground tiles, flat yard markings, and environment details only receive shadows.
          o.castShadow = !/^web_(ground_tiles|yard_markings|environment_details)/.test(name);
        });
      }

      seaMesh = root.getObjectByName(SEA_NODE);
      if (seaMesh?.isMesh) {
        disposeMaterial(seaMesh.material);
        addWorldUvs(seaMesh, 20);
        if (seaMesh.geometry.attributes.color) {
          seaMaterial.vertexColors = true;
        }
        seaMesh.material = seaMaterial;
        seaMesh.renderOrder = 2;
        seaMesh.receiveShadow = false;
        seaMesh.castShadow = false;
      }

      scene.add(root);

      if (yardBox.isEmpty()) yardBox.setFromCenterAndSize(new THREE.Vector3(), new THREE.Vector3(300, 60, 400));
      const center = yardBox.getCenter(new THREE.Vector3());
      const size = yardBox.getSize(new THREE.Vector3());
      const radius = Math.max(size.x, size.z) * 0.5;
      // Shadow frustum hugs the yard only (+ a margin), not the huge terrain.
      const half = Math.min(220, radius + 20);
      Object.assign(shadowCam, { left: -half, right: half, top: half, bottom: -half });
      sun.target.position.copy(center);
      sun.position.copy(center).addScaledVector(sunDir, 600);
      shadowCam.far = 1300;
      shadowCam.updateProjectionMatrix();
      sun.target.updateMatrixWorld();
      controls.maxDistance = Math.max(1200, radius * 10);
      // Far plane: far enough for the seaward wide view and the horizon terrain.
      camera.far = Math.max(20000, radius * 60);
      camera.updateProjectionMatrix();

      goToView(1, true);
      ready = true;
      emit("onReady", {
        yard: { center: center.toArray(), size: size.toArray() },
        groups: root.children.map((c) => c.name).filter(Boolean),
      });
      updateLoop();
    },
    (event) => {
      if (disposed) return;
      const total = event.total || 37_257_368;
      emit("onProgress", { loaded: event.loaded, total, percent: Math.min(99, Math.round((event.loaded / total) * 100)) });
    },
    (error) => {
      if (disposed) return;
      console.error("[spaces/masbate-shipyard] Model failed to load:", error);
      emit("onError", "asset");
    },
  );

  function glideToPose(pos, target, lens = 28) {
    controls.maxPolarAngle = Math.max(DEFAULT_MAX_POLAR, polarOf(pos, target) + 0.02);
    glide = {
      t: 0,
      fromPos: camera.position.clone(),
      fromTarget: controls.target.clone(),
      fromLens: currentLens,
      toPos: pos.clone(),
      toTarget: target.clone(),
      toLens: lens,
    };
  }

  return {
    goToView: (id) => goToView(id),
    enterControlRoom: () => {
      const pos = new THREE.Vector3(...blenderToThree(CONTROL_ROOM_VIEW.pos));
      const target = new THREE.Vector3(...blenderToThree(CONTROL_ROOM_VIEW.target));
      glideToPose(pos, target, CONTROL_ROOM_VIEW.lens);
    },
    focusCamera: (camId) => {
      const pose = digitalTwin.getCameraWorldPose(camId);
      if (pose) glideToPose(pose.pos, pose.target, pose.lens);
    },
    focusSensor: (sensorId) => {
      const pose = digitalTwin.getSensorWorldPose(sensorId);
      if (pose) glideToPose(pose.pos, pose.target, pose.lens);
    },
    setCctvConfig: (cfg) => digitalTwin.setConfig(cfg),
    attachMonitorCanvas: (el) => digitalTwin.attachMonitorCanvas(el),
    setOverlaysVisible: (v) => digitalTwin.setOverlaysVisible(v),
    focus: () => canvas.focus({ preventScroll: true }),
    get activeView() {
      return activeView;
    },
    /** Debug/test hook: current camera and target in three.js coordinates. */
    getCameraState: () => ({
      position: camera.position.toArray(),
      target: controls.target.toArray(),
      fov: camera.fov,
      seaOffset: [seaUniforms.uTime.value * 0.022, seaUniforms.uTime.value * 0.014],
    }),
    debug: import.meta.env?.DEV ? { scene, sun, renderer, camera } : undefined,
    /** Debug hook for look development (dev console only). */
    tune({ exposure, env, sun: sunIntensity, seaEnv, normal } = {}) {
      if (exposure != null) renderer.toneMappingExposure = exposure;
      if (env != null) scene.environmentIntensity = env;
      if (sunIntensity != null) sun.intensity = sunIntensity;
      if (seaEnv != null) seaMaterial.envMapIntensity = seaEnv;
      if (normal != null) seaMaterial.normalScale.setScalar(normal);
    },
    dispose() {
      disposed = true;
      renderer.setAnimationLoop(null);
      cleanups.forEach((fn) => fn());
      controls.dispose();
      scene.traverse((o) => {
        if (o.geometry) o.geometry.dispose();
        if (o.material) (Array.isArray(o.material) ? o.material : [o.material]).forEach(disposeMaterial);
      });
      digitalTwin.dispose();
      disposeMaterial(seaMaterial);
      waterNormal.dispose();
      envTarget.dispose();
      renderer.dispose();
      renderer.forceContextLoss?.();
      canvas.remove();
    },
  };
}
