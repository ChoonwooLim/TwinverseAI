/**
 * Interactive Web3D character viewport with poster/loading/error overlays and
 * a dedicated control bar positioned BELOW the viewport so it never covers the character.
 */
import { useEffect, useRef, useState } from "react";
import { useMediaQuery } from "../../spaces/useMediaQuery";
import { formatFileSize } from "../characterShowroomLogic";
import { resolveCharacterViewer } from "./web3dLogic";
import styles from "./Web3DStage.module.css";

const HINT_AUTO_HIDE_MS = 5000;

function fullscreenElement() {
  return document.fullscreenElement ?? document.webkitFullscreenElement ?? null;
}

export default function Web3DStage({
  character,
  state,
  reducedMotion,
  canvasHostRef,
  onStart,
  onCancel,
  onRetry,
  onResetIdle,
  onToggleView,
  onResetFront,
  onToggleAutoRotate,
}) {
  const shellRef = useRef(null);
  const coarsePointer = useMediaQuery("(pointer: coarse)");
  const [fullscreen, setFullscreen] = useState(false);
  const [hintVisible, setHintVisible] = useState(false);

  const viewerMeta = resolveCharacterViewer(character);
  const accent = viewerMeta.accent || "#00d4ff";
  const formatCode = (character.format || "3D").toUpperCase();
  const isReady = state.phase === "ready";
  const isLoading = state.phase === "loading";
  const isError = state.phase === "error";
  const activeClip =
    state.activeClipIndex >= 0 && state.activeClipIndex < state.clips.length
      ? state.clips[state.activeClipIndex]
      : null;

  useEffect(() => {
    if (!isReady) {
      setHintVisible(false);
      return undefined;
    }
    setHintVisible(true);
    const timer = setTimeout(() => setHintVisible(false), HINT_AUTO_HIDE_MS);
    return () => clearTimeout(timer);
  }, [isReady]);

  useEffect(() => {
    const onChange = () => setFullscreen(shellRef.current !== null && fullscreenElement() === shellRef.current);
    document.addEventListener("fullscreenchange", onChange);
    document.addEventListener("webkitfullscreenchange", onChange);
    return () => {
      document.removeEventListener("fullscreenchange", onChange);
      document.removeEventListener("webkitfullscreenchange", onChange);
    };
  }, []);

  const toggleFullscreen = async () => {
    const el = shellRef.current;
    if (!el) return;
    try {
      if (fullscreenElement() === el) {
        if (document.exitFullscreen) await document.exitFullscreen();
        else document.webkitExitFullscreen?.();
      } else if (el.requestFullscreen) {
        await el.requestFullscreen();
      } else {
        el.webkitRequestFullscreen?.();
      }
    } catch {
      // Fullscreen unavailable in this browser context
    }
  };

  return (
    <div
      ref={shellRef}
      className={styles.shell}
      style={{ "--stage-accent": accent }}
      role="region"
      aria-label={`${character.name} 실시간 3D 캐릭터 뷰어`}
    >
      <div className={styles.stage} data-phase={state.phase}>
        {/* Live WebGL Canvas Mount */}
        <div
          ref={canvasHostRef}
          className={styles.canvasHost}
          data-active={isReady ? "true" : undefined}
          onPointerDown={() => {
            if (hintVisible) setHintVisible(false);
          }}
        />

        {/* Poster Backdrop (visible in idle / loading / error) */}
        {!isReady && (
          <div className={styles.posterLayer} data-dimmed={state.phase !== "idle" ? "true" : undefined}>
            {character.thumbnail_url ? (
              <img
                className={styles.posterImg}
                src={character.thumbnail_url}
                alt={`${character.name} 미리보기`}
                decoding="async"
              />
            ) : (
              <div className={styles.posterFallback} aria-hidden="true">
                <span className={styles.posterHalo} />
                <svg className={styles.formatIconSvg} viewBox="0 0 48 48" fill="none">
                  <path
                    d="M24 5L41 14.5V33.5L24 43L7 33.5V14.5L24 5Z"
                    stroke="currentColor"
                    strokeWidth="2.2"
                    strokeLinejoin="round"
                  />
                  <path
                    d="M24 24L41 14.5M24 24L7 14.5M24 24V43"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinejoin="round"
                    opacity="0.7"
                  />
                </svg>
                <span className={styles.formatIconCode}>{formatCode}</span>
              </div>
            )}
            <div className={styles.posterScrim} aria-hidden="true" />
          </div>
        )}

        {/* 1. Idle (Before Start Poster) */}
        {state.phase === "idle" && (
          <div className={styles.idleOverlay}>
            <div className={styles.idleTop}>
              <span className={styles.engineBadge}>
                <span className={styles.accentDot} aria-hidden="true" />
                <span>{viewerMeta.badgeLabel}</span>
              </span>
              {character.size_bytes > 0 && (
                <span className={styles.sizePill}>{formatFileSize(character.size_bytes)}</span>
              )}
            </div>

            <div className={styles.idleBottom}>
              <div className={styles.idleIdentity}>
                <p className={styles.idleTitle}>{character.name}</p>
                <p className={styles.idleDesc}>
                  브라우저에서 바로 360도 회전·확대하며 재질과 동작을 확인할 수 있습니다.
                </p>
              </div>
              <button type="button" className={styles.primaryCta} onClick={onStart}>
                <svg className={styles.playSvg} viewBox="0 0 20 20" aria-hidden="true" focusable="false">
                  <path
                    d="M6.5 4.4v11.2a.85.85 0 0 0 1.3.72l8.9-5.6a.85.85 0 0 0 0-1.44l-8.9-5.6a.85.85 0 0 0-1.3.72Z"
                    fill="currentColor"
                  />
                </svg>
                <span>3D 뷰어 열기</span>
              </button>
            </div>
          </div>
        )}

        {/* 2. Loading (Byte Progress + Stage Text) */}
        {isLoading && (
          <div className={styles.centerOverlay} role="status" aria-live="polite">
            <div className={styles.loadingCard}>
              <div className={styles.loadingHead}>
                <span className={styles.loadingTitle}>{state.stageLabel || "모델 불러오는 중…"}</span>
                <span className={styles.loadingPercent}>{state.progress}%</span>
              </div>
              <div
                className={styles.progressTrack}
                role="progressbar"
                aria-label="3D 캐릭터 불러오기 진행률"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={state.progress}
              >
                <div
                  className={styles.progressFill}
                  style={{ transform: `scaleX(${Math.max(0.04, state.progress / 100)})` }}
                />
              </div>
              <p className={styles.loadingNote}>
                {formatCode} 형식 모델을 브라우저에서 실시간 렌더링할 수 있도록 준비하고 있습니다.
              </p>
              <div>
                <button type="button" className={styles.secondaryBtn} onClick={onCancel}>
                  취소
                </button>
              </div>
            </div>
          </div>
        )}

        {/* 3. Ready Badges */}
        {isReady && (
          <>
            <span className={styles.topBadge}>
              <span className={styles.accentDot} aria-hidden="true" />
              <span>{viewerMeta.badgeLabel}</span>
            </span>
            {hintVisible && (
              <p className={styles.hintBar} aria-live="polite">
                {coarsePointer ? "한 손가락으로 회전 · 두 손가락으로 확대" : "드래그로 회전 · 휠로 확대"}
              </p>
            )}
          </>
        )}

        {/* 4. Error State */}
        {isError && (
          <div className={styles.centerOverlay} role="alert">
            <div className={styles.statusCard}>
              <span className={styles.statusBadge}>불러오기 실패</span>
              <p className={styles.statusTitle}>3D 모델을 표시하지 못했습니다.</p>
              <p className={styles.statusText}>{state.errorMessage}</p>
              <div className={styles.statusActions}>
                <button type="button" className={styles.primaryCta} onClick={onRetry}>
                  다시 시도
                </button>
                <button type="button" className={styles.secondaryBtn} onClick={onResetIdle}>
                  처음 화면
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Dedicated Control Bar Below Viewport (never overlaps character head) */}
      {isReady && (
        <div className={styles.controlBar} role="toolbar" aria-label="3D 뷰어 카메라 제어">
          <div className={styles.controlLeft}>
            {activeClip ? (
              <div className={styles.nowPlaying} title={activeClip.rawName}>
                <span
                  className={styles.nowPlayingDot}
                  data-paused={state.paused ? "true" : undefined}
                  aria-hidden="true"
                />
                <span className={styles.nowPlayingName}>{activeClip.displayName}</span>
              </div>
            ) : (
              <span className={styles.idleBarHint}>드래그 회전 · 휠 확대</span>
            )}
          </div>

          <div className={styles.controlGroup}>
            <div className={styles.segmented} role="group" aria-label="카메라 시점 전환">
              <button
                type="button"
                className={styles.segButton}
                aria-pressed={state.view === "full"}
                onClick={() => onToggleView("full")}
              >
                전신
              </button>
              <button
                type="button"
                className={styles.segButton}
                aria-pressed={state.view === "face"}
                onClick={() => onToggleView("face")}
              >
                얼굴
              </button>
            </div>

            <button
              type="button"
              className={styles.ctrlButton}
              onClick={onResetFront}
              title="카메라를 정면으로 맞추고 자동 회전을 멈춥니다"
            >
              정면
            </button>

            <button
              type="button"
              className={styles.ctrlButton}
              aria-pressed={state.autorotate}
              onClick={() => onToggleAutoRotate(!state.autorotate)}
              title={reducedMotion ? "동작 줄이기 설정이 켜져 있어 기본 꺼짐 상태입니다" : undefined}
            >
              {state.autorotate ? "자동 회전 중" : "자동 회전"}
            </button>

            <button
              type="button"
              className={styles.ctrlButton}
              aria-pressed={fullscreen}
              onClick={toggleFullscreen}
            >
              {fullscreen ? "전체 종료" : "전체 화면"}
            </button>

            <button type="button" className={styles.closeButton} onClick={onResetIdle}>
              닫기
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
