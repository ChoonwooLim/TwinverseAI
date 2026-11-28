/**
 * Interactive 3D studio viewport for character presets.
 * Hosts `characterStage.js` (WebGPU / WebGL2), real byte-level loading curtain,
 * graceful failure recovery, camera preset switcher ("전신 / 얼굴") and accessibility controls.
 */
import { useCallback, useEffect, useImperativeHandle, useRef, useState } from "react";
import { useMediaQuery, useReducedMotion } from "../spaces/useMediaQuery";
import { formatLoadProgress, shouldForceWebGL } from "./characterViewerLogic";
import { mountCharacterStage } from "./characterStage";
import styles from "./CharacterViewport.module.css";

const FAILURE_COPY = {
  unsupported: {
    badge: "3D 미지원",
    title: "이 브라우저에서는 실시간 3D 뷰어를 표시할 수 없습니다.",
    text: "WebGPU 또는 WebGL 2를 지원하는 최신 Chrome, Edge, Safari, Firefox에서 열어 주세요. 브라우저 설정에서 하드웨어 가속이 꺼져 있다면 켜 주세요.",
  },
  missing: {
    badge: "모델 준비 중",
    title: "3D 캐릭터 모델 파일이 아직 서버에 등록되지 않았습니다.",
    text: "모델(GLB)이 서버에 올라오면 이 화면에서 바로 360도 돌려 보고 동작을 전환할 수 있습니다.",
  },
  webgl: {
    badge: "그래픽 초기화 실패",
    title: "3D 그래픽 장치를 초기화하지 못했습니다.",
    text: "브라우저 하드웨어 가속 상태를 확인하거나 잠시 후 다시 시도해 주세요.",
  },
  lost: {
    badge: "장치 연결 끊김",
    title: "그래픽 장치와의 연결이 일시적으로 끊어졌습니다.",
    text: "아래 버튼을 누르면 3D 스튜디오를 새로 불러옵니다.",
  },
  asset: {
    badge: "불러오기 실패",
    title: "3D 캐릭터 모델을 불러오지 못했습니다.",
    text: "네트워크 연결을 확인한 뒤 다시 시도해 주세요.",
  },
};

const BACKEND_LABELS = { webgpu: "WebGPU", webgl: "WebGL 2" };

function readForceWebGLFlag() {
  try {
    return shouldForceWebGL(typeof window !== "undefined" ? window.location.search : "");
  } catch {
    return false;
  }
}

function canRender3D(forceWebGL = false) {
  try {
    if (!forceWebGL && typeof navigator !== "undefined" && navigator.gpu) return true;
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl2");
    if (!gl) return false;
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return true;
  } catch {
    return false;
  }
}

export default function CharacterViewport({
  name,
  gateColorName,
  modelUrl,
  accent = "#00d4ff",
  heightCm,
  declaredAnimations = [],
  thumbnail,
  apiRef,
  onAvailableAnimations,
  onActiveAnimationChange,
  onReadyStateChange,
}) {
  const hostRef = useRef(null);
  const stageRef = useRef(null);
  const callbacksRef = useRef({});
  const reducedMotion = useReducedMotion();
  const coarsePointer = useMediaQuery("(pointer: coarse)");

  const [forceWebGL] = useState(readForceWebGLFlag);
  const [supported] = useState(() => canRender3D(readForceWebGLFlag()));
  const [attempt, setAttempt] = useState(0);
  const [ready, setReady] = useState(false);
  const [failure, setFailure] = useState(null);
  const [progress, setProgress] = useState(null);
  const [backend, setBackend] = useState(null);
  const [viewPreset, setViewPreset] = useState("full");
  const [autoRotate, setAutoRotate] = useState(!reducedMotion);
  const [announcement, setAnnouncement] = useState("");

  useEffect(() => {
    callbacksRef.current = {
      onAvailableAnimations,
      onActiveAnimationChange,
      onReadyStateChange,
      reducedMotion,
    };
  });

  useEffect(() => {
    if (!supported) {
      callbacksRef.current.onReadyStateChange?.(false);
      return undefined;
    }
    const host = hostRef.current;
    if (!host || !modelUrl) return undefined;

    const stage = mountCharacterStage(host, {
      modelUrl,
      accent,
      heightCm,
      declaredAnimations,
      reducedMotion: Boolean(callbacksRef.current.reducedMotion),
      forceWebGL,
      ariaLabel: `${name} 실시간 3D 캐릭터. 드래그하여 360도 회전하고 스크롤 또는 두 손가락으로 확대·축소할 수 있습니다.`,
      onProgress: (info) => {
        setProgress(info);
      },
      onReady: (info) => {
        setBackend(info.backend);
        setAutoRotate(Boolean(info.autoRotate));
        setReady(true);
        setAnnouncement(`${name} 3D 캐릭터 준비가 완료되었습니다.`);
        callbacksRef.current.onAvailableAnimations?.(info.availableAnimations ?? []);
        callbacksRef.current.onActiveAnimationChange?.(info.initialAnimationId ?? null);
        callbacksRef.current.onReadyStateChange?.(true);
      },
      onError: (kind) => {
        setFailure(kind || "asset");
        setReady(false);
        setAnnouncement("3D 캐릭터를 불러오지 못했습니다.");
        callbacksRef.current.onReadyStateChange?.(false);
      },
      onViewPresetChange: (preset) => {
        setViewPreset(preset);
      },
      onAutoRotateChange: (active) => {
        setAutoRotate(Boolean(active));
      },
      onAnimationChange: (id) => {
        callbacksRef.current.onActiveAnimationChange?.(id);
      },
    });
    stageRef.current = stage;

    return () => {
      stage.dispose();
      if (stageRef.current === stage) stageRef.current = null;
    };
  }, [supported, forceWebGL, modelUrl, accent, heightCm, name, declaredAnimations, attempt]);

  useEffect(() => {
    stageRef.current?.setReducedMotion(reducedMotion);
  }, [reducedMotion]);

  useImperativeHandle(
    apiRef,
    () => ({
      playAnimation: (id) => stageRef.current?.playAnimation(id),
      setViewPreset: (preset) => stageRef.current?.setViewPreset(preset),
      resetView: () => stageRef.current?.resetView(),
    }),
    [],
  );

  const handleRetry = useCallback(() => {
    setFailure(null);
    setReady(false);
    setProgress(null);
    setBackend(null);
    setViewPreset("full");
    setAttempt((n) => n + 1);
  }, []);

  const chooseView = (preset) => {
    stageRef.current?.setViewPreset(preset);
    setAnnouncement(preset === "face" ? "얼굴 클로즈업 시점으로 전환했습니다." : "전신 시점으로 전환했습니다.");
  };

  const toggleRotate = () => {
    const next = !autoRotate;
    stageRef.current?.setAutoRotate(next);
    setAnnouncement(next ? "자동 회전을 시작했습니다." : "자동 회전을 멈췄습니다.");
  };

  const status = !supported ? "unsupported" : failure ? "failed" : ready ? "ready" : "loading";
  const failureCopy = !supported ? FAILURE_COPY.unsupported : failure ? (FAILURE_COPY[failure] ?? FAILURE_COPY.asset) : null;
  const formattedProgress = formatLoadProgress(progress);
  const initialChar = (name || "?").trim().charAt(0);

  return (
    <div
      className={styles.stage}
      style={{ "--stage-accent": accent }}
      role="region"
      aria-label={`${name} 3D 스튜디오 뷰어`}
    >
      <div ref={hostRef} className={styles.canvasHost} data-ready={status === "ready" ? "true" : undefined} />

      {/* Showroom loading curtain: stays opaque until the first rendered frame is ready. */}
      <div
        className={styles.loadingOverlay}
        data-hidden={status === "ready" || status === "failed" || status === "unsupported" ? "true" : undefined}
        aria-hidden={status !== "loading"}
      >
        {thumbnail && <img className={styles.loadingBackdrop} src={thumbnail} alt="" decoding="async" />}
        <div className={styles.loadingEmblem} aria-hidden="true">
          <span className={styles.loadingRing} />
          <span className={styles.loadingInitial}>{initialChar}</span>
        </div>
        <div className={styles.loadingCard}>
          <div className={styles.loadingHead}>
            <span className={styles.loadingName}>{name}</span>
            {gateColorName && <span className={styles.loadingGate}>{gateColorName}</span>}
          </div>
          <div className={styles.loadingStatusRow}>
            <span role="status">{formattedProgress.label}</span>
            <span className={styles.loadingPercent}>
              {formattedProgress.percent !== null ? `${formattedProgress.percent}%` : ""}
            </span>
          </div>
          <div
            className={styles.progressTrack}
            role="progressbar"
            aria-label={`${name} 3D 모델 불러오기 진행률`}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={formattedProgress.percent ?? undefined}
          >
            {formattedProgress.percent !== null ? (
              <div
                className={styles.progressFill}
                style={{ transform: `scaleX(${formattedProgress.percent / 100})` }}
              />
            ) : (
              <div className={styles.progressIndeterminate} />
            )}
          </div>
          {formattedProgress.detail && <span className={styles.loadingDetail}>{formattedProgress.detail}</span>}
        </div>
      </div>

      {/* Clean failure / missing-file recovery screen */}
      {failureCopy && (
        <div className={styles.failureOverlay} role="alert">
          <div className={styles.failurePanel}>
            <span className={styles.failureBadge}>{failureCopy.badge}</span>
            <p className={styles.failureTitle}>{failureCopy.title}</p>
            <p className={styles.failureText}>{failureCopy.text}</p>
            <button type="button" className={styles.retryButton} onClick={handleRetry}>
              다시 시도
            </button>
          </div>
        </div>
      )}

      {/* Floating Studio Controls */}
      {status === "ready" && (
        <>
          <div className={styles.topHud}>
            <span className={styles.backendBadge}>
              <span className={styles.accentDot} aria-hidden="true" />
              <span>{BACKEND_LABELS[backend] ?? "3D"} · Studio</span>
            </span>

            <div className={styles.hudGroup}>
              <div className={styles.segmented} role="group" aria-label="카메라 시점 선택">
                <button
                  type="button"
                  className={styles.viewButton}
                  aria-pressed={viewPreset === "full"}
                  onClick={() => chooseView("full")}
                >
                  전신
                </button>
                <button
                  type="button"
                  className={styles.viewButton}
                  aria-pressed={viewPreset === "face"}
                  onClick={() => chooseView("face")}
                >
                  얼굴
                </button>
              </div>
              {!reducedMotion && (
                <button
                  type="button"
                  className={styles.hudButton}
                  aria-pressed={autoRotate}
                  onClick={toggleRotate}
                >
                  {autoRotate ? "자동 회전 중" : "자동 회전"}
                </button>
              )}
            </div>
          </div>

          <p className={styles.hintBar}>
            {coarsePointer
              ? "한 손가락 회전 · 두 손가락 확대 · 더블탭 전신/얼굴 전환"
              : "드래그 회전 · 휠 확대 · 더블클릭 전신/얼굴 전환"}
          </p>
        </>
      )}

      <span className={styles.srOnly} aria-live="polite">
        {announcement}
      </span>
    </div>
  );
}
