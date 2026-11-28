/**
 * Pixel-streaming page for the Masbate graving-dock shipyard (logged-in users only).
 * Each user gets their own Unreal Engine session on the GPU server (spawned through the
 * backend's /api/stream proxy), shown in an iframe. The session is kept alive with heartbeats and
 * terminated when the visitor leaves. Main-bundle module: imports no three.js.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { Link, Navigate, useNavigate } from "react-router-dom";
import { readToken } from "../../services/session";
import product from "../../pages/product/Product.module.css";
import viewer from "../../pages/product/SpaceViewer.module.css";
import styles from "./ShipyardStreamPage.module.css";
import {
  HEARTBEAT_INTERVAL_MS,
  MSG_ENDED,
  MSG_LOGIN_REQUIRED,
  MSG_NOT_CONFIGURED,
  MSG_TIMEOUT,
  POLL_INTERVAL_MS,
  START_TIMEOUT_S,
  fetchHealth,
  loginUrl,
  getStatus,
  sendHeartbeat,
  spawnSession,
  terminateSession,
} from "./streamClient";

const SPACE_PATH = "/product/3d-space/masbate-shipyard";

function fullscreenElement() {
  return document.fullscreenElement ?? document.webkitFullscreenElement ?? null;
}

function HealthLine({ health }) {
  if (health === null) return <span>이용 가능 여부 확인 중…</span>;
  if (health === "error") return <span>이용 가능 여부를 확인하지 못했습니다.</span>;
  if (!health.configured) return <span>{MSG_NOT_CONFIGURED}</span>;
  const { active_instances: active, max_instances: max, available } = health;
  return (
    <span>
      {available ? "지금 시작할 수 있습니다." : "지금은 자리가 없습니다."} 사용 중 {active} / {max}
    </span>
  );
}

/** Not-logged-in gate: short message, then redirect to /login with a return path. */
function LoginGate() {
  const [go, setGo] = useState(false);
  useEffect(() => {
    const id = setTimeout(() => setGo(true), 2500);
    return () => clearTimeout(id);
  }, []);
  if (go) return <Navigate to={loginUrl()} replace />;
  return (
    <div className={`${product.page} ${viewer.page} ${styles.page}`}>
      <header className={`${product.pageHeader} ${viewer.header}`}>
        <span className={product.overline}>Product · 3D 공간 · 픽셀 스트리밍</span>
        <h1 className={product.title}>그레이빙 도크 조선소 — 픽셀 스트리밍</h1>
      </header>
      <section className={styles.stage} aria-label="로그인 필요">
        <div className={styles.frame}>
          <div className={styles.panel}>
            <div className={styles.statusBlock} role="status">
              <p className={styles.panelTitle}>{MSG_LOGIN_REQUIRED}</p>
              <p className={styles.panelText}>잠시 후 로그인 화면으로 이동합니다. 로그인하면 이 화면으로 돌아옵니다.</p>
              <Link to={loginUrl()} className={styles.startButton}>
                로그인하러 가기
              </Link>
            </div>
          </div>
        </div>
      </section>
      <Link to={SPACE_PATH} className={product.textLink}>조선소 3D 뷰어로 돌아가기</Link>
    </div>
  );
}

export default function ShipyardStreamPage() {
  if (!readToken()) return <LoginGate />;
  return <StreamSession />;
}

function StreamSession() {
  const navigate = useNavigate();
  const frameRef = useRef(null);
  const sessionRef = useRef(null);
  const mountedRef = useRef(false);

  // phase: idle → starting → running; error / timeout return to a retryable state.
  const [phase, setPhase] = useState("idle");
  const [session, setSession] = useState(null);
  const [error, setError] = useState("");
  const [elapsed, setElapsed] = useState(0);
  const [health, setHealth] = useState(null);
  const [fullscreen, setFullscreen] = useState(false);

  const refreshHealth = useCallback(() => {
    fetchHealth()
      .then((h) => setHealth(h))
      .catch(() => setHealth("error"));
  }, []);

  const endSession = useCallback(() => {
    const id = sessionRef.current;
    sessionRef.current = null;
    if (id) terminateSession(id);
  }, []);

  const fail = useCallback(
    (message, nextPhase = "error") => {
      endSession();
      setSession(null);
      setError(message);
      setPhase(nextPhase);
      refreshHealth();
    },
    [endSession, refreshHealth],
  );

  useEffect(() => {
    refreshHealth();
  }, [refreshHealth]);

  // Leaving the page (tab close, reload, navigation) stops the server-side instance.
  useEffect(() => {
    mountedRef.current = true;
    const onPageHide = () => endSession();
    const onPageShow = (event) => {
      if (event.persisted) {
        setSession(null);
        setPhase("idle");
        refreshHealth();
      }
    };
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("pageshow", onPageShow);
    return () => {
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("pageshow", onPageShow);
      mountedRef.current = false;
      endSession();
    };
  }, [endSession, refreshHealth]);

  // Poll until the instance reports running; give up after START_TIMEOUT_S.
  useEffect(() => {
    if (phase !== "starting" || !session) return undefined;
    const started = Date.now();
    let alive = true;
    const tick = setInterval(() => {
      const seconds = Math.floor((Date.now() - started) / 1000);
      setElapsed(seconds);
      if (seconds >= START_TIMEOUT_S) fail(MSG_TIMEOUT, "timeout");
    }, 1000);
    const poll = setInterval(async () => {
      try {
        const record = await getStatus(session.session_id);
        if (!alive) return;
        if (record.status === "running") {
          setSession(record);
          setPhase("running");
        } else if (record.status === "stopped") {
          fail(MSG_ENDED);
        }
      } catch (e) {
        if (alive && e.status === 404) fail(MSG_ENDED);
        else if (alive && e.status === 401) fail(MSG_LOGIN_REQUIRED);
        // Transient errors: keep polling until the timeout.
      }
    }, POLL_INTERVAL_MS);
    return () => {
      alive = false;
      clearInterval(tick);
      clearInterval(poll);
    };
  }, [phase, session, fail]);

  // Heartbeat from spawn onward so a slow start is not reaped; setInterval keeps running in hidden tabs.
  useEffect(() => {
    if ((phase !== "starting" && phase !== "running") || !session) return undefined;
    const id = session.session_id;
    let alive = true;
    const beat = setInterval(async () => {
      try {
        const record = await sendHeartbeat(id);
        if (alive && record.status === "stopped") fail(MSG_ENDED);
      } catch (e) {
        if (alive && e.status === 404) fail(MSG_ENDED);
      }
    }, HEARTBEAT_INTERVAL_MS);
    return () => {
      alive = false;
      clearInterval(beat);
    };
  }, [phase, session, fail]);

  useEffect(() => {
    const onChange = () => setFullscreen(frameRef.current !== null && fullscreenElement() === frameRef.current);
    document.addEventListener("fullscreenchange", onChange);
    document.addEventListener("webkitfullscreenchange", onChange);
    return () => {
      document.removeEventListener("fullscreenchange", onChange);
      document.removeEventListener("webkitfullscreenchange", onChange);
    };
  }, []);

  const start = async () => {
    setError("");
    setElapsed(0);
    setPhase("starting");
    try {
      const record = await spawnSession();
      if (!mountedRef.current) {
        // The visitor left while the instance was being requested.
        terminateSession(record.session_id);
        return;
      }
      sessionRef.current = record.session_id;
      setSession(record);
      if (record.status === "running") setPhase("running");
      else if (record.status === "stopped") fail(MSG_ENDED);
    } catch (e) {
      if (!mountedRef.current) return;
      if (e.status === 401) navigate(loginUrl(), { replace: true });
      else fail(e.message);
    }
  };

  const exit = () => {
    endSession();
    navigate(SPACE_PATH);
  };

  const toggleFullscreen = async () => {
    const frame = frameRef.current;
    if (!frame) return;
    try {
      if (fullscreenElement() === frame) {
        if (document.exitFullscreen) await document.exitFullscreen();
        else document.webkitExitFullscreen?.();
      } else if (frame.requestFullscreen) await frame.requestFullscreen();
      else frame.webkitRequestFullscreen?.();
    } catch {
      // Not allowed (e.g. iOS Safari on non-video elements); the iframe's own fullscreen still works.
    }
  };

  const notConfigured = health !== null && health !== "error" && !health.configured;
  const running = phase === "running" && session;
  const busy = phase === "starting";

  return (
    <div className={`${product.page} ${viewer.page} ${styles.page}`}>
      <header className={`${product.pageHeader} ${viewer.header}`}>
        <span className={product.overline}>Product · 3D 공간 · 픽셀 스트리밍</span>
        <h1 className={product.title}>그레이빙 도크 조선소 — 픽셀 스트리밍</h1>
        <ul className={styles.notes}>
          <li>서버 GPU에서 Unreal Engine 5.8 고화질로 실행해 영상으로 보냅니다. 로그인한 사용자만 이용할 수 있습니다.</li>
          <li>접속자마다 별도로 실행되며, 동시에 최대 3명까지 이용할 수 있습니다. 나가면 자동으로 종료됩니다.</li>
          <li>개념 모델 · 실측·설계 아님</li>
        </ul>
      </header>

      <section className={styles.stage} aria-label="픽셀 스트리밍 화면">
        <div ref={frameRef} className={styles.frame} data-running={running ? "true" : undefined}>
          {running ? (
            <iframe
              className={styles.player}
              src={session.player_url}
              title="그레이빙 도크 조선소 픽셀 스트리밍"
              allow="autoplay; fullscreen; microphone; clipboard-read; clipboard-write"
              allowFullScreen
            />
          ) : (
            <div className={styles.panel}>
              {busy ? (
                <div role="status" className={styles.statusBlock}>
                  <span className={styles.spinner} aria-hidden="true" />
                  <p className={styles.panelTitle}>준비 중… {elapsed}초</p>
                  <p className={styles.panelText}>서버에서 조선소를 실행하고 있습니다. 보통 수십 초 걸립니다.</p>
                </div>
              ) : (
                <div className={styles.statusBlock}>
                  {error && (
                    <p className={styles.error} role="alert">
                      {error}
                    </p>
                  )}
                  <p className={styles.health} aria-live="polite">
                    <HealthLine health={health} />
                  </p>
                  <button type="button" className={styles.startButton} onClick={start} disabled={notConfigured}>
                    {phase === "idle" ? "시작" : "다시 시도"}
                  </button>
                </div>
              )}
            </div>
          )}
        </div>

        <div className={styles.toolbar}>
          {running && (
            <button type="button" className={styles.toolButton} aria-pressed={fullscreen} onClick={toggleFullscreen}>
              {fullscreen ? "전체 화면 종료" : "전체 화면"}
            </button>
          )}
          {(running || busy) && (
            <button type="button" className={styles.exitButton} onClick={exit}>
              나가기
            </button>
          )}
        </div>

        <p className={styles.hint}>
          클릭 후 W A S D 이동 · Q/E 내려가기/올라가기 · Shift 빠르게 · 1~8 시점 · V 3인칭 아바타(비행: 공중 Space) · Enter 채팅(한/영: Shift+Space) · H 도움말
        </p>
      </section>

      <Link to={SPACE_PATH} className={product.textLink}>조선소 3D 뷰어로 돌아가기</Link>
    </div>
  );
}
