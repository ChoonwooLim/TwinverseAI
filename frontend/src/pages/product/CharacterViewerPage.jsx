/**
 * Character detail page (/product/character/:presetId):
 * Unreal Engine 5.8 MetaHuman pixel-streaming showroom + virtualized animation browser +
 * seamless 5-guide character switching (without tearing down the GPU session) +
 * administrator-only UE 5.8 source archive download.
 */
import { Suspense, lazy, useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import axios from "axios";
import { findPreset, findPresetCategory } from "../../data/productPresets";
import { canViewAdminMedia } from "../../data/presetMedia";
import { readToken, readUser, tokenSecondsLeft } from "../../services/session";
import { fetchCharacter } from "../../services/charactersApi";
import { VIEWER_TYPES, resolveCharacterViewer } from "../../characters/web3d/web3dLogic";
import { useReducedMotion } from "../../spaces/useMediaQuery";
import {
  HEARTBEAT_INTERVAL_MS,
  MSG_ENDED,
  MSG_TIMEOUT,
  POLL_INTERVAL_MS,
  START_TIMEOUT_S,
  fetchHealth,
  getStatus,
  sendHeartbeat,
  spawnSession,
  terminateSession,
} from "../../spaces/masbate-shipyard/streamClient";
import CharacterStreamStage from "../../characters/CharacterStreamStage";
import AnimationBrowser from "../../characters/AnimationBrowser";
import CharacterSourceCard from "../../characters/CharacterSourceCard";
import { KEEP_SCROLL_STATE_KEY } from "../../components/layout/ScrollToHash";
import {
  FRONT_ORBIT_COMMAND,
  HIDDEN_TAB_TIMEOUT_MS,
  MSG_STREAM_ENDED,
  MSG_STREAM_FALLBACK_ERROR,
  MSG_STREAM_HIDDEN_ENDED,
  SHOWROOM_APP,
  createInitialShowroomState,
  parsePlayerUrl,
  resolveCharacterRoute,
  showroomReducer,
} from "../../characters/characterShowroomLogic";
import PresetDetailPage from "./PresetDetailPage";
import productStyles from "./Product.module.css";
import styles from "./CharacterViewerPage.module.css";

const CATEGORY_SLUG = "character";
const Web3DCharacterView = lazy(() => import("../../characters/web3d/Web3DCharacterView"));

function CharacterShowroom({ preset, category }) {
  const navigate = useNavigate();
  const location = useLocation();
  const reducedMotion = useReducedMotion();

  const showroom = preset.showroom;
  const app = showroom.app || SHOWROOM_APP;
  const showroomId = showroom.id;
  const profile = preset.character ?? {};
  const accent = showroom.accent || "#00d4ff";

  const token = readToken();
  const isSignedIn = (tokenSecondsLeft(token) ?? 0) > 0;
  const isAdmin = isSignedIn && canViewAdminMedia(readUser(), token);

  const [state, dispatch] = useReducer(
    showroomReducer,
    { characterId: showroomId, reducedMotion },
    ({ characterId, reducedMotion: rm }) => createInitialShowroomState(characterId, { reducedMotion: rm }),
  );
  const [health, setHealth] = useState(null);
  const [session, setSession] = useState(null);
  const [streamTarget, setStreamTarget] = useState(null);

  const streamApiRef = useRef(null);
  const sessionRef = useRef(null); // { id: string, app: string }
  const mountedRef = useRef(false);
  const hiddenAtRef = useRef(null);
  const prepareStartedAtRef = useRef(0);
  const reducedMotionRef = useRef(reducedMotion);
  const prevShowroomIdRef = useRef(showroomId);
  const ueCharacterRef = useRef(null);

  // Unreal always starts on its default guide, and messages sent before the data channel's
  // input protocol is ready are dropped without an error. So keep comparing the guide Unreal
  // reports with the page's guide and re-send the selection until they match.
  useEffect(() => {
    if (!streamTarget) {
      ueCharacterRef.current = null;
      return undefined;
    }
    const timer = setInterval(() => {
      const wanted = prevShowroomIdRef.current;
      const shown = ueCharacterRef.current;
      if (wanted && shown && shown !== wanted) {
        streamApiRef.current?.send({ type: "showroom_select", id: wanted });
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [streamTarget]);

  useEffect(() => {
    reducedMotionRef.current = reducedMotion;
  }, [reducedMotion]);

  const peerGuides = useMemo(
    () => (category?.items ?? []).filter((item) => Boolean(item.showroom?.app && item.showroom?.id)),
    [category],
  );

  const refreshHealth = useCallback(() => {
    fetchHealth()
      .then((h) => {
        if (mountedRef.current) setHealth(h);
      })
      .catch(() => {
        if (mountedRef.current) setHealth("error");
      });
  }, []);

  const stopSessionResources = useCallback(() => {
    streamApiRef.current?.disconnect();
    const active = sessionRef.current;
    sessionRef.current = null;
    if (active) {
      terminateSession(active.id, active.app);
    }
    setStreamTarget(null);
    setSession(null);
  }, []);

  // Load initial health & ensure GPU session is always terminated on leave / tab close.
  useEffect(() => {
    mountedRef.current = true;
    refreshHealth();

    const onPageHide = () => {
      const active = sessionRef.current;
      sessionRef.current = null;
      if (active) terminateSession(active.id, active.app);
    };
    const onPageShow = (event) => {
      if (event.persisted) {
        stopSessionResources();
        dispatch({ type: "RESET", characterId: prevShowroomIdRef.current, reducedMotion: reducedMotionRef.current });
        refreshHealth();
      }
    };

    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("pageshow", onPageShow);
    return () => {
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("pageshow", onPageShow);
      mountedRef.current = false;
      const active = sessionRef.current;
      sessionRef.current = null;
      if (active) terminateSession(active.id, active.app);
    };
  }, [refreshHealth, stopSessionResources]);

  // Synchronize URL character changes with the active UE session without remounting.
  useEffect(() => {
    if (prevShowroomIdRef.current === showroomId) return;
    prevShowroomIdRef.current = showroomId;
    dispatch({ type: "SELECT_CHARACTER", id: showroomId });
    if (streamTarget) {
      streamApiRef.current?.send({ type: "showroom_select", id: showroomId });
    }
  }, [showroomId, streamTarget]);

  // Poll spawner status while waiting for the UE instance to reach "running".
  useEffect(() => {
    if (state.phase !== "preparing") return undefined;
    if (!prepareStartedAtRef.current) prepareStartedAtRef.current = Date.now();
    let alive = true;

    const tick = setInterval(() => {
      if (!alive) return;
      const sec = Math.floor((Date.now() - prepareStartedAtRef.current) / 1000);
      dispatch({ type: "TICK", elapsedSec: sec });
      if (sec >= START_TIMEOUT_S) {
        stopSessionResources();
        dispatch({ type: "FAIL_ERROR", message: MSG_TIMEOUT });
        refreshHealth();
      }
    }, 1000);

    if (!session || session.status === "running") {
      return () => {
        alive = false;
        clearInterval(tick);
      };
    }

    const sessionId = session.session_id;
    const sessionApp = session.app || app;
    const poll = setInterval(async () => {
      try {
        const record = await getStatus(sessionId, sessionApp);
        if (!alive) return;
        if (record.status === "running") {
          const parsed = parsePlayerUrl(record.player_url);
          if (!parsed) {
            stopSessionResources();
            dispatch({ type: "FAIL_ERROR", message: MSG_STREAM_FALLBACK_ERROR });
            refreshHealth();
            return;
          }
          setSession(record);
          setStreamTarget(parsed);
          dispatch({ type: "SESSION_RUNNING" });
        } else if (record.status === "stopped") {
          stopSessionResources();
          dispatch({ type: "END_SESSION", message: MSG_ENDED });
          refreshHealth();
        }
      } catch (err) {
        if (!alive) return;
        if (err?.status === 404) {
          stopSessionResources();
          dispatch({ type: "END_SESSION", message: MSG_ENDED });
          refreshHealth();
        } else if (err?.status === 401) {
          stopSessionResources();
          dispatch({ type: "LOGIN_REQUIRED" });
        }
      }
    }, POLL_INTERVAL_MS);

    return () => {
      alive = false;
      clearInterval(tick);
      clearInterval(poll);
    };
  }, [state.phase, session, app, stopSessionResources, refreshHealth]);

  // Heartbeat every 20 seconds while a session is alive.
  useEffect(() => {
    if ((state.phase !== "preparing" && state.phase !== "playing") || !session) return undefined;
    const sessionId = session.session_id;
    const sessionApp = session.app || app;
    let alive = true;

    const beat = setInterval(async () => {
      try {
        const record = await sendHeartbeat(sessionId, sessionApp);
        if (alive && record.status === "stopped") {
          stopSessionResources();
          dispatch({ type: "END_SESSION", message: MSG_ENDED });
          refreshHealth();
        }
      } catch (err) {
        if (alive && err?.status === 404) {
          stopSessionResources();
          dispatch({ type: "END_SESSION", message: MSG_ENDED });
          refreshHealth();
        }
      }
    }, HEARTBEAT_INTERVAL_MS);

    return () => {
      alive = false;
      clearInterval(beat);
    };
  }, [state.phase, session, app, stopSessionResources, refreshHealth]);

  // Detect long hidden-tab periods and surface a clear Korean end notice when returning.
  useEffect(() => {
    if ((state.phase !== "preparing" && state.phase !== "playing") || !session) {
      hiddenAtRef.current = null;
      return undefined;
    }
    const sessionId = session.session_id;
    const sessionApp = session.app || app;

    const onVisibilityChange = () => {
      if (document.hidden) {
        hiddenAtRef.current = Date.now();
        return;
      }
      const hiddenAt = hiddenAtRef.current;
      hiddenAtRef.current = null;
      if (hiddenAt && Date.now() - hiddenAt >= HIDDEN_TAB_TIMEOUT_MS) {
        stopSessionResources();
        dispatch({ type: "END_SESSION", message: MSG_STREAM_HIDDEN_ENDED });
        refreshHealth();
        return;
      }
      sendHeartbeat(sessionId, sessionApp)
        .then((record) => {
          if (mountedRef.current && record.status === "stopped") {
            stopSessionResources();
            dispatch({ type: "END_SESSION", message: MSG_STREAM_HIDDEN_ENDED });
            refreshHealth();
          }
        })
        .catch((err) => {
          if (mountedRef.current && err?.status === 404) {
            stopSessionResources();
            dispatch({ type: "END_SESSION", message: MSG_STREAM_HIDDEN_ENDED });
            refreshHealth();
          }
        });
    };

    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => document.removeEventListener("visibilitychange", onVisibilityChange);
  }, [state.phase, session, app, stopSessionResources, refreshHealth]);

  const handleStart = useCallback(async () => {
    const currentToken = readToken();
    if (!currentToken || (tokenSecondsLeft(currentToken) ?? 0) <= 0) {
      dispatch({ type: "LOGIN_REQUIRED" });
      return;
    }

    stopSessionResources();
    prepareStartedAtRef.current = Date.now();
    dispatch({ type: "START" });

    try {
      const record = await spawnSession(app);
      if (!mountedRef.current) {
        terminateSession(record.session_id, app);
        return;
      }
      sessionRef.current = { id: record.session_id, app };
      setSession(record);

      if (record.status === "running") {
        const parsed = parsePlayerUrl(record.player_url);
        if (!parsed) {
          stopSessionResources();
          dispatch({ type: "FAIL_ERROR", message: MSG_STREAM_FALLBACK_ERROR });
          refreshHealth();
          return;
        }
        setStreamTarget(parsed);
        dispatch({ type: "SESSION_SPAWNED", status: "running" });
      } else if (record.status === "stopped") {
        stopSessionResources();
        dispatch({ type: "END_SESSION", message: MSG_ENDED });
        refreshHealth();
      } else {
        dispatch({ type: "SESSION_SPAWNED", status: record.status });
      }
    } catch (err) {
      if (!mountedRef.current) return;
      if (err?.status === 401) {
        dispatch({ type: "LOGIN_REQUIRED" });
      } else if (err?.status === 503 && typeof err.message === "string" && err.message.includes("동시 접속")) {
        dispatch({ type: "FAIL_FULL", message: err.message });
        refreshHealth();
      } else {
        dispatch({ type: "FAIL_ERROR", message: err?.message });
        refreshHealth();
      }
    }
  }, [app, stopSessionResources, refreshHealth]);

  const handleCancelOrDismiss = useCallback(() => {
    stopSessionResources();
    dispatch({ type: "RESET", characterId: showroomId, reducedMotion });
    refreshHealth();
  }, [stopSessionResources, showroomId, reducedMotion, refreshHealth]);

  const handleEndStream = useCallback(() => {
    stopSessionResources();
    dispatch({ type: "END_SESSION", message: MSG_STREAM_ENDED });
    refreshHealth();
  }, [stopSessionResources, refreshHealth]);

  const handleStreamEnded = useCallback(
    (message) => {
      if (!sessionRef.current) return;
      stopSessionResources();
      dispatch({ type: "END_SESSION", message });
      refreshHealth();
    },
    [stopSessionResources, refreshHealth],
  );

  const handleStreamFailed = useCallback(
    (message) => {
      if (!sessionRef.current) return;
      stopSessionResources();
      dispatch({ type: "FAIL_ERROR", message });
      refreshHealth();
    },
    [stopSessionResources, refreshHealth],
  );

  const handleShowroomMessage = useCallback((msg) => {
    if (msg.type === "showroom_catalog") {
      dispatch({ type: "UE_CATALOG", chunk: msg });
    } else if (msg.type === "showroom_state") {
      dispatch({ type: "UE_STATE", payload: msg });
      if (typeof msg.character === "string") ueCharacterRef.current = msg.character;
    } else if (msg.type === "showroom_error") {
      dispatch({ type: "UE_ERROR", message: msg.message });
    }
  }, []);

  const handleSelectCharacter = useCallback(
    (targetItem) => {
      if (!targetItem || targetItem.id === preset.id) return;
      navigate(`/product/${CATEGORY_SLUG}/${targetItem.id}`, {
        state: { [KEEP_SCROLL_STATE_KEY]: true },
      });
    },
    [navigate, preset.id],
  );

  const handleToggleView = useCallback((view) => {
    dispatch({ type: "SET_VIEW", view });
    streamApiRef.current?.send({ type: "showroom_view", view });
  }, []);

  const handleResetFront = useCallback(() => {
    dispatch({ type: "SET_AUTOROTATE", on: false });
    streamApiRef.current?.send({ type: "showroom_autorotate", on: false });
    streamApiRef.current?.send(FRONT_ORBIT_COMMAND);
  }, []);

  const handleToggleAutoRotate = useCallback((on) => {
    dispatch({ type: "SET_AUTOROTATE", on });
    streamApiRef.current?.send({ type: "showroom_autorotate", on });
  }, []);

  const handleSelectAnimation = useCallback((id) => {
    dispatch({ type: "SET_ANIMATION", id });
    streamApiRef.current?.send({ type: "showroom_anim", id, loop: true });
  }, []);

  const handleTogglePause = useCallback((on) => {
    dispatch({ type: "SET_PAUSED", on });
    streamApiRef.current?.send({ type: "showroom_pause", on });
  }, []);

  const handleChangeRate = useCallback((rate) => {
    dispatch({ type: "SET_RATE", rate });
    streamApiRef.current?.send({ type: "showroom_speed", rate });
  }, []);

  const returnPath = `${location.pathname}${location.search}`;

  return (
    <div className={`${productStyles.page} ${styles.page}`} style={{ "--char-accent": accent }}>
      <div className={styles.topBar}>
        <Link to={`/product/${CATEGORY_SLUG}`} className={styles.backLink}>
          <span aria-hidden="true">←</span>
          <span>캐릭터 프리셋 목록으로</span>
        </Link>
        <span className={styles.overline}>Product · 메타휴먼 실시간 쇼룸</span>
      </div>

      <div className={styles.layout}>
        <div className={styles.viewportCol}>
          <CharacterStreamStage
            preset={preset}
            state={state}
            health={health}
            streamTarget={streamTarget}
            returnPath={returnPath}
            reducedMotion={reducedMotion}
            streamApiRef={streamApiRef}
            onStart={handleStart}
            onCancel={handleCancelOrDismiss}
            onEnd={handleEndStream}
            onDismissToIdle={handleCancelOrDismiss}
            onToggleView={handleToggleView}
            onResetFront={handleResetFront}
            onToggleAutoRotate={handleToggleAutoRotate}
            onClearBanner={() => dispatch({ type: "CLEAR_BANNER" })}
            onWebRtcConnected={() => dispatch({ type: "WEBRTC_CONNECTED" })}
            onVideoReady={() => dispatch({ type: "VIDEO_READY" })}
            onPlayRejected={() => dispatch({ type: "PLAY_REJECTED" })}
            onPlayResumed={() => dispatch({ type: "PLAY_RESUMED" })}
            onShowroomMessage={handleShowroomMessage}
            onStreamEnded={handleStreamEnded}
            onStreamFailed={handleStreamFailed}
          />
        </div>

        <aside className={styles.panel} aria-label={`${preset.name} 캐릭터 정보 및 제어`}>
          {/* 5-Guide Mini Portrait Switcher (keeps active stream alive on switch) */}
          {peerGuides.length > 1 && (
            <nav className={styles.switcherBlock} aria-label="캐릭터 빠른 전환">
              <div className={styles.blockHeader}>
                <span className={styles.blockTitle}>안내원 전환</span>
                {state.phase === "playing" && <span className={styles.blockHint}>세션 유지</span>}
              </div>
              <ul className={styles.chipRow}>
                {peerGuides.map((item) => {
                  const isCurrent = item.id === preset.id;
                  const itemAccent = item.showroom?.accent || "#00d4ff";
                  return (
                    <li key={item.id}>
                      <button
                        type="button"
                        className={styles.faceChip}
                        style={{ "--item-accent": itemAccent }}
                        aria-current={isCurrent ? "page" : undefined}
                        aria-label={`${item.name} (${item.character?.gateColorName || ""}) 선택`}
                        onClick={() => handleSelectCharacter(item)}
                      >
                        <span className={styles.faceAvatar}>
                          {item.thumbnail ? (
                            <img src={item.thumbnail} alt="" decoding="async" />
                          ) : (
                            <span className={styles.faceInitial}>{(item.name || "?").trim().charAt(0)}</span>
                          )}
                        </span>
                        <span className={styles.faceName}>{item.name}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </nav>
          )}

          {/* Character Identity */}
          <div className={styles.identity}>
            {profile.gateColorName && (
              <span className={styles.colorChip}>
                <span className={styles.colorDot} aria-hidden="true" />
                <span>{profile.gateColorName}</span>
              </span>
            )}
            <h1 className={styles.name}>{preset.name}</h1>
            {(profile.region || profile.gate) && (
              <p className={styles.roleLine}>
                {[profile.region, profile.gate].filter(Boolean).join(" · ")}
              </p>
            )}
          </div>

          <p className={styles.summary}>{preset.summary}</p>

          {/* Virtualized Animation Browser */}
          <AnimationBrowser
            isStreaming={state.phase === "playing"}
            catalog={state.catalog}
            activeAnimationId={state.activeAnimationId}
            paused={state.paused}
            rate={state.rate}
            onSelectAnimation={handleSelectAnimation}
            onTogglePause={handleTogglePause}
            onChangeRate={handleChangeRate}
          />

          {/* Administrator-only UE 5.8 Source Download */}
          {isAdmin && <CharacterSourceCard preset={preset} />}

          {/* Character Profile Metadata */}
          <dl className={styles.profileList}>
            {profile.region && profile.gate && (
              <div className={styles.profileRow}>
                <dt>대륙 · 담당 관문</dt>
                <dd>{profile.region} · {profile.gate}</dd>
              </div>
            )}
            {profile.personality && (
              <div className={styles.profileRow}>
                <dt>성격</dt>
                <dd>{profile.personality}</dd>
              </div>
            )}
            {profile.uniform && (
              <div className={styles.profileRow}>
                <dt>유니폼</dt>
                <dd>{profile.uniform}</dd>
              </div>
            )}
            {preset.tool && (
              <div className={styles.profileRow}>
                <dt>제작 도구</dt>
                <dd>{preset.tool}</dd>
              </div>
            )}
            {Number.isFinite(profile.heightCm) && (
              <div className={styles.profileRow}>
                <dt>기준 신장</dt>
                <dd>{profile.heightCm} cm</dd>
              </div>
            )}
          </dl>

          {Array.isArray(preset.tags) && preset.tags.length > 0 && (
            <ul className={styles.tags} aria-label="태그">
              {preset.tags.map((tag) => (
                <li key={tag} className={styles.tag}>{tag}</li>
              ))}
            </ul>
          )}
        </aside>
      </div>
    </div>
  );
}

export default function CharacterViewerPage() {
  const { presetId } = useParams();
  const location = useLocation();
  const category = findPresetCategory(CATEGORY_SLUG);
  const preset = findPreset(CATEGORY_SLUG, presetId);
  const routeKind = resolveCharacterRoute(preset);

  const [dynamicState, setDynamicState] = useState({ status: "idle", id: null, data: null });

  const token = readToken();
  const isSignedIn = (tokenSecondsLeft(token) ?? 0) > 0;
  const isAdmin = isSignedIn && canViewAdminMedia(readUser(), token);

  useEffect(() => {
    if (preset || !presetId) {
      return undefined;
    }
    let alive = true;
    const controller = new AbortController();

    fetchCharacter(presetId, { signal: controller.signal })
      .then((data) => {
        if (!alive) return;
        setDynamicState({ status: "ready", id: presetId, data });
      })
      .catch((err) => {
        if (!alive || axios.isCancel(err)) return;
        setDynamicState({ status: "not-found", id: presetId, data: null });
      });

    return () => {
      alive = false;
      controller.abort();
    };
  }, [preset, presetId]);

  if (routeKind === "detail") {
    return <PresetDetailPage categorySlug={CATEGORY_SLUG} />;
  }

  if (routeKind === "viewer") {
    // Intentionally omit `key={preset.id}` so switching guides preserves the live pixel-streaming session.
    return <CharacterShowroom preset={preset} category={category} />;
  }

  // Dynamic/registered character (Web3D viewer)
  if (!preset && presetId) {
    if (dynamicState.status === "idle" || dynamicState.status === "loading" || dynamicState.id !== presetId) {
      return (
        <div className={productStyles.page}>
          <header className={productStyles.pageHeader}>
            <span className={productStyles.overline}>Product · 캐릭터 프리셋</span>
            <h1 className={productStyles.title}>캐릭터 정보를 불러오는 중…</h1>
          </header>
        </div>
      );
    }

    if (dynamicState.status === "ready" && dynamicState.data) {
      const resolved = resolveCharacterViewer(dynamicState.data);
      if (resolved.viewer === VIEWER_TYPES.WEB3D) {
        return (
          <Suspense
            fallback={
              <div className={productStyles.page}>
                <header className={productStyles.pageHeader}>
                  <span className={productStyles.overline}>Product · 실시간 3D 캐릭터 뷰어</span>
                  <h1 className={productStyles.title}>3D 뷰어 모듈을 준비하는 중…</h1>
                </header>
              </div>
            }
          >
            <Web3DCharacterView
              key={dynamicState.data.id}
              character={dynamicState.data}
              isAdmin={isAdmin}
              autoStart={Boolean(location.state?.autoStart)}
            />
          </Suspense>
        );
      }
    }
  }

  return (
    <div className={productStyles.page}>
      <header className={productStyles.pageHeader}>
        <span className={productStyles.overline}>Product · 캐릭터 프리셋</span>
        <h1 className={productStyles.title}>찾을 수 없는 캐릭터입니다.</h1>
      </header>
      <Link to={`/product/${CATEGORY_SLUG}`} className={productStyles.textLink}>
        캐릭터 프리셋 목록으로 돌아가기
      </Link>
    </div>
  );
}
