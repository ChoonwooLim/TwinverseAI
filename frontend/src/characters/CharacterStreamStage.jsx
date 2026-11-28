/**
 * Unreal Engine 5.8 MetaHuman pixel-streaming stage.
 * Uses `@epicgames-ps/lib-pixelstreamingfrontend-ue5.7` directly (not an iframe) so the page can
 * exchange `showroom_*` UI interactions and responses with Unreal Engine.
 */
import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Config, PixelStreaming } from "@epicgames-ps/lib-pixelstreamingfrontend-ue5.7";
import { useMediaQuery } from "../spaces/useMediaQuery";
import { loginUrl } from "../spaces/masbate-shipyard/streamClient";
import {
  MSG_STREAM_ENDED,
  MSG_STREAM_FALLBACK_ERROR,
  MSG_STREAM_IDLE_ENDED,
  PREPARE_STAGES,
  RESIZE_DEBOUNCE_MS,
  computeStreamResolution,
  describePrepareStage,
  findAnimationById,
} from "./characterShowroomLogic";
import styles from "./CharacterStreamStage.module.css";

const HINT_AUTO_HIDE_MS = 5000;

function fullscreenElement() {
  return document.fullscreenElement ?? document.webkitFullscreenElement ?? null;
}

function HealthBadge({ health }) {
  if (health === null) return <span className={styles.healthPill}>서버 상태 확인 중…</span>;
  if (health === "error") return <span className={styles.healthPill}>서버 상태를 확인하지 못했습니다</span>;
  if (!health.configured) return <span className={styles.healthPill}>스트리밍 서버 준비 중</span>;
  const { active_instances: active, max_instances: max, available } = health;
  return (
    <span className={styles.healthPill} data-available={available ? "true" : "false"}>
      <span className={styles.healthDot} aria-hidden="true" />
      <span>{available ? `지금 바로 보기 가능 · 사용 중 ${active} / ${max}` : `동시 접속 만석 · ${active} / ${max}`}</span>
    </span>
  );
}

export default function CharacterStreamStage({
  preset,
  state,
  health,
  streamTarget,
  returnPath,
  reducedMotion,
  streamApiRef,
  onStart,
  onCancel,
  onEnd,
  onDismissToIdle,
  onToggleView,
  onResetFront,
  onToggleAutoRotate,
  onClearBanner,
  onWebRtcConnected,
  onVideoReady,
  onPlayRejected,
  onPlayResumed,
  onShowroomMessage,
  onStreamEnded,
  onStreamFailed,
}) {
  const stageRef = useRef(null);
  const videoHostRef = useRef(null);
  const psRef = useRef(null);
  const helloSentRef = useRef(false);
  const receivedUeDataRef = useRef(false);
  const callbacksRef = useRef({});
  const coarsePointer = useMediaQuery("(pointer: coarse)");

  const [fullscreen, setFullscreen] = useState(false);
  const [hintVisible, setHintVisible] = useState(false);

  const profile = preset.character ?? {};
  const accent = preset.showroom?.accent || "#00d4ff";
  const initialChar = (preset.name || "?").trim().charAt(0);
  const activeAnimation = useMemo(
    () => findAnimationById(state.catalog, state.activeAnimationId),
    [state.catalog, state.activeAnimationId],
  );

  useEffect(() => {
    callbacksRef.current = {
      activeCharacterId: state.activeCharacterId,
      autorotate: state.autorotate,
      onWebRtcConnected,
      onVideoReady,
      onPlayRejected,
      onPlayResumed,
      onShowroomMessage,
      onStreamEnded,
      onStreamFailed,
    };
  });

  const sendMessage = useCallback((payload) => {
    const stream = psRef.current;
    if (!stream) return false;
    try {
      return Boolean(stream.emitUIInteraction(payload));
    } catch {
      return false;
    }
  }, []);

  useImperativeHandle(
    streamApiRef,
    () => ({
      send: sendMessage,
      disconnect: () => {
        try {
          psRef.current?.disconnect();
        } catch {
          // Ignore disconnect errors during teardown.
        }
      },
    }),
    [sendMessage],
  );

  // Mount / unmount the Epic PixelStreaming WebRTC client when a running session target is ready.
  useEffect(() => {
    const host = videoHostRef.current;
    if (!streamTarget || !host) return undefined;

    helloSentRef.current = false;
    receivedUeDataRef.current = false;
    while (host.firstChild) host.removeChild(host.firstChild);

    const config = new Config({
      useUrlParams: false,
      initialSettings: {
        ss: streamTarget.signallingUrl,
        StreamerId: streamTarget.streamerId,
        AutoConnect: true,
        AutoPlayVideo: true,
        StartVideoMuted: true,
        HoveringMouse: true,
        MouseInput: true,
        TouchInput: true,
        // Keep browser keyboard free for animation search, page scroll, and arrow-key navigation.
        KeyboardInput: false,
        SuppressBrowserKeys: false,
        WaitForStreamer: true,
        // Managed explicitly via computeStreamResolution (DPR + min 720 short side + max 1920 long side).
        MatchViewportRes: false,
        TimeoutIfIdle: true,
      },
    });

    const stream = new PixelStreaming(config, { videoElementParent: host });
    psRef.current = stream;

    let disposed = false;
    let helloFallbackTimer = null;
    let resRetryTimer = null;
    let resizeTimer = null;
    let lastSentRes = null;

    const sendResolution = (force = false) => {
      if (disposed || !psRef.current || !host) return;
      const rect = host.getBoundingClientRect();
      const target = computeStreamResolution(
        rect.width || host.clientWidth,
        rect.height || host.clientHeight,
        typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1,
      );
      if (!target) return;
      if (!force && lastSentRes && lastSentRes.width === target.width && lastSentRes.height === target.height) {
        return;
      }
      try {
        const sent = stream.emitCommand({
          "Resolution.Width": target.width,
          "Resolution.Height": target.height,
        });
        if (sent) {
          lastSentRes = target;
        }
      } catch {
        // Video / data channel not ready yet; retried on video ready or next resize.
      }
    };

    const scheduleResolutionSync = () => {
      if (resizeTimer) clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        if (!disposed) sendResolution(false);
      }, RESIZE_DEBOUNCE_MS);
    };

    const sendHandshake = () => {
      if (disposed || !psRef.current) return;
      helloSentRef.current = true;
      try {
        stream.emitUIInteraction({ type: "showroom_hello" });
        const targetChar = callbacksRef.current.activeCharacterId;
        if (targetChar) {
          stream.emitUIInteraction({ type: "showroom_select", id: targetChar });
        }
        if (callbacksRef.current.autorotate === false) {
          stream.emitUIInteraction({ type: "showroom_autorotate", on: false });
        }
      } catch {
        // Data channel not ready yet; fallback retry handles it.
      }
    };

    const handleWebRtcConnected = () => {
      if (disposed) return;
      callbacksRef.current.onWebRtcConnected?.();
    };

    const handleDataChannelOpen = () => {
      if (disposed) return;
      sendHandshake();
      sendResolution(true);
    };

    const handleVideoReady = () => {
      if (disposed) return;
      callbacksRef.current.onVideoReady?.();
      if (!helloSentRef.current) sendHandshake();
      sendResolution(true);
      if (resRetryTimer) clearTimeout(resRetryTimer);
      resRetryTimer = setTimeout(() => {
        if (!disposed) sendResolution(false);
      }, 600);
      if (helloFallbackTimer) clearTimeout(helloFallbackTimer);
      helloFallbackTimer = setTimeout(() => {
        if (!disposed && !receivedUeDataRef.current) {
          sendHandshake();
        }
      }, 1500);
    };

    const handlePlayRejected = () => {
      if (disposed) return;
      callbacksRef.current.onPlayRejected?.();
    };

    const handleAfkTimedOut = () => {
      if (disposed) return;
      callbacksRef.current.onStreamEnded?.(MSG_STREAM_IDLE_ENDED);
    };

    const handleDisconnected = () => {
      if (disposed) return;
      callbacksRef.current.onStreamEnded?.(MSG_STREAM_ENDED);
    };

    const handleFailed = () => {
      if (disposed) return;
      callbacksRef.current.onStreamFailed?.(MSG_STREAM_FALLBACK_ERROR);
    };

    stream.addResponseEventListener("showroom", (raw) => {
      if (disposed) return;
      let msg;
      try {
        msg = typeof raw === "string" ? JSON.parse(raw) : raw;
      } catch {
        return;
      }
      if (!msg || typeof msg !== "object") return;
      receivedUeDataRef.current = true;
      callbacksRef.current.onShowroomMessage?.(msg);
    });

    stream.addEventListener("webRtcConnected", handleWebRtcConnected);
    stream.addEventListener("dataChannelOpen", handleDataChannelOpen);
    stream.addEventListener("videoInitialized", handleVideoReady);
    stream.addEventListener("playStream", handleVideoReady);
    stream.addEventListener("playStreamRejected", handlePlayRejected);
    stream.addEventListener("afkTimedOut", handleAfkTimedOut);
    stream.addEventListener("webRtcDisconnected", handleDisconnected);
    stream.addEventListener("webRtcFailed", handleFailed);

    let observer = null;
    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(scheduleResolutionSync);
      observer.observe(host);
    }
    window.addEventListener("resize", scheduleResolutionSync);

    return () => {
      disposed = true;
      if (helloFallbackTimer) clearTimeout(helloFallbackTimer);
      if (resRetryTimer) clearTimeout(resRetryTimer);
      if (resizeTimer) clearTimeout(resizeTimer);
      observer?.disconnect();
      window.removeEventListener("resize", scheduleResolutionSync);
      try {
        stream.removeResponseEventListener("showroom");
      } catch {
        // Ignore listener teardown errors.
      }
      stream.removeEventListener("webRtcConnected", handleWebRtcConnected);
      stream.removeEventListener("dataChannelOpen", handleDataChannelOpen);
      stream.removeEventListener("videoInitialized", handleVideoReady);
      stream.removeEventListener("playStream", handleVideoReady);
      stream.removeEventListener("playStreamRejected", handlePlayRejected);
      stream.removeEventListener("afkTimedOut", handleAfkTimedOut);
      stream.removeEventListener("webRtcDisconnected", handleDisconnected);
      stream.removeEventListener("webRtcFailed", handleFailed);
      try {
        stream.disconnect();
      } catch {
        // Already disconnected.
      }
      if (psRef.current === stream) psRef.current = null;
      while (host.firstChild) host.removeChild(host.firstChild);
    };
  }, [streamTarget]);

  // Auto-hide interaction hint a few seconds after entering playing state.
  useEffect(() => {
    if (state.phase !== "playing") {
      setHintVisible(false);
      return undefined;
    }
    setHintVisible(true);
    const id = setTimeout(() => setHintVisible(false), HINT_AUTO_HIDE_MS);
    return () => clearTimeout(id);
  }, [state.phase]);

  // Fullscreen listener.
  useEffect(() => {
    const onChange = () => setFullscreen(stageRef.current !== null && fullscreenElement() === stageRef.current);
    document.addEventListener("fullscreenchange", onChange);
    document.addEventListener("webkitfullscreenchange", onChange);
    return () => {
      document.removeEventListener("fullscreenchange", onChange);
      document.removeEventListener("webkitfullscreenchange", onChange);
    };
  }, []);

  const toggleFullscreen = async () => {
    const el = stageRef.current;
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
      // Fullscreen unavailable on this browser/context.
    }
  };

  const handleManualPlay = () => {
    try {
      psRef.current?.play();
      onPlayResumed?.();
    } catch {
      onStreamFailed?.(MSG_STREAM_FALLBACK_ERROR);
    }
  };

  const notConfigured = health !== null && health !== "error" && !health.configured;
  const isPlaying = state.phase === "playing";
  const isPreparing = state.phase === "preparing";
  const prepareInfo = describePrepareStage(state.prepareStage, state.elapsedSec);

  const statusMeta =
    state.phase === "full"
      ? { badge: "동시 접속 만석", title: "지금은 실시간 보기 자리가 모두 찼습니다." }
      : state.phase === "ended"
        ? { badge: "연결 종료", title: "실시간 보기가 종료되었습니다." }
        : { badge: "연결 오류", title: "실시간 보기를 연결하지 못했습니다." };

  return (
    <div
      ref={stageRef}
      className={styles.stage}
      style={{ "--stage-accent": accent }}
      data-phase={state.phase}
      role="region"
      aria-label={`${preset.name} 메타휴먼 실시간 스트리밍 뷰어`}
    >
      {/* Live WebRTC video host (receives mouse/touch orbit & zoom directly when playing). */}
      <div
        ref={videoHostRef}
        className={styles.videoHost}
        data-active={isPlaying ? "true" : undefined}
        onPointerDown={() => {
          if (hintVisible) setHintVisible(false);
        }}
      />

      {/* Poster backdrop: visible before start and softly blurred behind status overlays. */}
      {!isPlaying && (
        <div className={styles.posterLayer} data-dimmed={state.phase !== "idle" ? "true" : undefined}>
          {preset.thumbnail ? (
            <img
              className={styles.posterImg}
              src={preset.thumbnail}
              alt={`${preset.name} 대표 이미지`}
              decoding="async"
            />
          ) : (
            <div className={styles.posterFallback} aria-hidden="true">
              <span className={styles.posterHalo} />
              <span className={styles.posterInitial}>{initialChar}</span>
            </div>
          )}
          <div className={styles.posterScrim} aria-hidden="true" />
        </div>
      )}

      {/* 1. Idle (Before Start) */}
      {state.phase === "idle" && (
        <div className={styles.idleOverlay}>
          <div className={styles.idleTop}>
            <span className={styles.engineBadge}>
              <span className={styles.accentDot} aria-hidden="true" />
              <span>Unreal Engine 5.8 · MetaHuman</span>
            </span>
            <HealthBadge health={health} />
          </div>

          <div className={styles.idleBottom}>
            <div className={styles.idleIdentity}>
              {profile.gateColorName && (
                <span className={styles.idleGate}>{profile.gateColorName}</span>
              )}
              <p className={styles.idleTitle}>{preset.name} 실시간 메타휴먼 쇼룸</p>
              <p className={styles.idleDesc}>
                언리얼 엔진이 직접 그리는 화면을 실시간으로 보여 줍니다. 로그인이 필요하며 동시에 3명까지 볼 수 있습니다.
              </p>
            </div>
            <button
              type="button"
              className={styles.primaryCta}
              onClick={onStart}
              disabled={notConfigured}
            >
              <svg className={styles.playSvg} viewBox="0 0 20 20" aria-hidden="true" focusable="false">
                <path d="M6.5 4.4v11.2a.85.85 0 0 0 1.3.72l8.9-5.6a.85.85 0 0 0 0-1.44l-8.9-5.6a.85.85 0 0 0-1.3.72Z" fill="currentColor" />
              </svg>
              <span>실시간 보기</span>
            </button>
          </div>
        </div>
      )}

      {/* 2. Login Required */}
      {state.phase === "login_required" && (
        <div className={styles.centerOverlay} role="status">
          <div className={styles.statusCard}>
            <span className={styles.statusBadge}>로그인 필요</span>
            <p className={styles.statusTitle}>로그인한 사용자만 이용할 수 있습니다.</p>
            <p className={styles.statusText}>
              실시간 메타휴먼 뷰어는 전용 GPU 세션을 사용합니다. 로그인하면 이 캐릭터 화면으로 바로 돌아옵니다.
            </p>
            <div className={styles.statusActions}>
              <Link to={loginUrl(returnPath)} className={styles.primaryCta}>
                로그인하러 가기
              </Link>
              <button type="button" className={styles.secondaryBtn} onClick={onDismissToIdle}>
                닫기
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 3. Preparing (4-stage smooth progress over poster) */}
      {isPreparing && (
        <div className={styles.centerOverlay} role="status" aria-live="polite">
          <div className={styles.prepareCard}>
            <div className={styles.prepareHead}>
              <span className={styles.prepareTitle}>{prepareInfo.label}</span>
              <span className={styles.prepareElapsed}>{state.elapsedSec}초</span>
            </div>

            <div
              className={styles.progressTrack}
              role="progressbar"
              aria-label="실시간 메타휴먼 뷰어 준비 진행률"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={prepareInfo.percent}
            >
              <div
                className={styles.progressFill}
                style={{ transform: `scaleX(${prepareInfo.percent / 100})` }}
              />
            </div>

            <ol className={styles.stageSteps}>
              {PREPARE_STAGES.map((step, index) => {
                const done = index < prepareInfo.stageIndex;
                const current = index === prepareInfo.stageIndex;
                return (
                  <li
                    key={step.id}
                    className={styles.stageStep}
                    data-state={done ? "done" : current ? "current" : "pending"}
                  >
                    <span className={styles.stageDot} aria-hidden="true" />
                    <span>{step.label}</span>
                  </li>
                );
              })}
            </ol>

            <p className={styles.prepareNote}>
              서버 GPU에서 언리얼 엔진을 준비하고 있습니다. 최대 약 2분까지 걸릴 수 있습니다.
            </p>

            <button type="button" className={styles.secondaryBtn} onClick={onCancel}>
              취소
            </button>
          </div>
        </div>
      )}

      {/* 4. Playing: Minimal top-left live indicator + compact translucent bottom control bar */}
      {isPlaying && (
        <>
          <span className={styles.topLivePill}>
            <span className={styles.livePulse} aria-hidden="true" />
            <span>실시간</span>
          </span>

          {/* 5. Character switching subtle loading bar */}
          {state.characterSwitching && (
            <div className={styles.switchBar} role="status" aria-live="polite">
              <div className={styles.switchTrack} aria-hidden="true">
                <span className={styles.switchRunner} />
              </div>
              <span className={styles.switchLabel}>{preset.name} 캐릭터로 전환하는 중…</span>
            </div>
          )}

          {state.bannerNotice && (
            <div className={styles.noticeBanner} role="alert">
              <span>{state.bannerNotice}</span>
              <button
                type="button"
                className={styles.noticeClose}
                onClick={onClearBanner}
                aria-label="알림 닫기"
              >
                ×
              </button>
            </div>
          )}

          {state.playbackRejected && (
            <div className={styles.centerOverlay} role="status">
              <div className={styles.statusCard}>
                <span className={styles.statusBadge}>재생 대기</span>
                <p className={styles.statusTitle}>브라우저 자동 재생이 차단되었습니다.</p>
                <p className={styles.statusText}>아래 버튼을 눌러 실시간 화면 재생을 시작해 주세요.</p>
                <button type="button" className={styles.primaryCta} onClick={handleManualPlay}>
                  화면 재생하기
                </button>
              </div>
            </div>
          )}

          {hintVisible && !state.playbackRejected && !state.characterSwitching && (
            <p className={styles.hintBar} aria-live="polite">
              {coarsePointer ? "한 손가락으로 회전 · 두 손가락으로 확대" : "드래그로 회전 · 휠로 확대"}
            </p>
          )}

          <div className={styles.bottomHud}>
            <div className={styles.bottomLeft}>
              {activeAnimation && (
                <div className={styles.nowPlaying} title={activeAnimation.name}>
                  <span
                    className={styles.nowPlayingDot}
                    data-paused={state.paused ? "true" : undefined}
                    aria-hidden="true"
                  />
                  <span className={styles.nowPlayingGroup}>{activeAnimation.groupLabel}</span>
                  <span className={styles.nowPlayingName}>{activeAnimation.displayName}</span>
                </div>
              )}
            </div>

            <div className={styles.hudGroup}>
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
                className={styles.hudButton}
                onClick={onResetFront}
                title="카메라를 정면으로 맞추고 자동 회전을 멈춥니다"
              >
                정면
              </button>

              <button
                type="button"
                className={styles.hudButton}
                aria-pressed={state.autorotate}
                onClick={() => onToggleAutoRotate(!state.autorotate)}
                title={reducedMotion ? "동작 줄이기 설정이 켜져 있어 기본 꺼짐 상태입니다" : undefined}
              >
                {state.autorotate ? "자동 회전 중" : "자동 회전"}
              </button>

              <button
                type="button"
                className={styles.hudButton}
                aria-pressed={fullscreen}
                onClick={toggleFullscreen}
              >
                {fullscreen ? "전체 종료" : "전체 화면"}
              </button>

              <button type="button" className={styles.endButton} onClick={onEnd}>
                종료
              </button>
            </div>
          </div>
        </>
      )}

      {/* 6. Full / Error / Ended */}
      {(state.phase === "full" || state.phase === "error" || state.phase === "ended") && (
        <div className={styles.centerOverlay} role="alert">
          <div className={styles.statusCard}>
            <span className={styles.statusBadge} data-tone={state.phase === "error" ? "danger" : "neutral"}>
              {statusMeta.badge}
            </span>
            <p className={styles.statusTitle}>{statusMeta.title}</p>
            <p className={styles.statusText}>{state.errorMessage}</p>
            <div className={styles.statusActions}>
              <button type="button" className={styles.primaryCta} onClick={onStart} disabled={notConfigured}>
                {state.phase === "ended" ? "다시 보기" : "다시 시도"}
              </button>
              <button type="button" className={styles.secondaryBtn} onClick={onDismissToIdle}>
                처음 화면
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
