/**
 * Viewer frame for the Masbate graving-dock shipyard: viewing-option cards, the lazily loaded
 * three.js canvas with loading/error UI, eight preset views and credits.
 * Main-bundle module: imports no three.js (the scene arrives through SPACE_SCENES).
 */
import { Component, Suspense, useCallback, useEffect, useId, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { SPACE_SCENES, isSceneChunkError } from "../registry";
import styles from "../SpaceViewport.module.css";
import local from "./ShipyardViewport.module.css";
import { SHIPYARD_OPTIONS, SHIPYARD_OPTION_ORDER } from "./options";
import { SHIPYARD_VIEWS } from "./views";
import { DIGITAL_TWIN_SCENARIOS, computeLiveTelemetry } from "./digitalTwinData";
import { CctvMonitorOverlay, ScadaControlPanel } from "./DigitalTwinOverlay";
import { isInternalPath } from "./streamClient";
import { useMediaQuery } from "../useMediaQuery";

const FAILURE_COPY = {
  webgl: {
    title: "이 브라우저에서는 3D 화면을 표시할 수 없습니다.",
    text: "WebGL 2를 지원하는 최신 Chrome, Edge, Safari, Firefox에서 열어 주세요.",
    retry: false,
  },
  asset: {
    title: "조선소 모델을 불러오지 못했습니다.",
    text: "네트워크 연결을 확인한 뒤 다시 시도해 주세요.",
    retry: "remount",
  },
  chunk: {
    title: "3D 렌더러 모듈을 불러오지 못했습니다.",
    text: "새 버전이 배포되었거나 연결이 잠시 끊겼을 수 있습니다. 새로고침해 주세요.",
    retry: "reload",
  },
  lost: {
    title: "그래픽 장치와의 연결이 끊어졌습니다.",
    text: "다시 시도하면 3D 공간을 새로 불러옵니다.",
    retry: "remount",
  },
};

function canRenderWebGL2() {
  try {
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl2");
    if (!gl) return false;
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return true;
  } catch {
    return false;
  }
}

function fullscreenElement() {
  return document.fullscreenElement ?? document.webkitFullscreenElement ?? null;
}

function fullscreenSupported() {
  return typeof document !== "undefined" && Boolean(document.fullscreenEnabled || document.webkitFullscreenEnabled);
}

function formatMegabytes(bytes) {
  return `${(bytes / 1_000_000).toFixed(1)} MB`;
}

class SceneBoundary extends Component {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error) {
    console.error("[spaces/masbate-shipyard] Scene failed:", error);
    this.props.onFailure(isSceneChunkError(error) ? "chunk" : /webgl/i.test(String(error?.message)) ? "webgl" : "asset");
  }

  render() {
    return this.state.failed ? null : this.props.children;
  }
}

function OptionCard({ option }) {
  const live = option.status === "live" && option.url;
  return (
    <li className={local.option} data-status={live ? "live" : "soon"}>
      <div className={local.optionHead}>
        <strong className={local.optionTitle}>{option.title}</strong>
        <span className={local.status} data-status={live ? "live" : "soon"}>
          {live ? "이용 가능" : "준비 중"}
        </span>
        {option.badge && <span className={local.optionBadge}>{option.badge}</span>}
      </div>
      <p className={local.optionNote}>{option.note}</p>
      {live && (
        <div className={local.optionAction}>
          {option.kind === "download" ? (
            <a className={local.optionLink} href={option.url} download="">
              내려받기
            </a>
          ) : isInternalPath(option.url) && !option.url.startsWith("/ue-web/") ? (
            // Internal SPA pages (e.g. pixel streaming) open in the same tab through the router.
            <Link className={local.optionLink} to={option.url}>
              열기
            </Link>
          ) : option.url.startsWith("/ue-web/") ? (
            // Standalone UE 5.9 Wasm app needs a real document navigation (not SPA router) so COOP/COEP & auto-download start immediately.
            <a className={local.optionLink} href={option.url}>
              열기
            </a>
          ) : (
            <a className={local.optionLink} href={option.url} target="_blank" rel="noopener noreferrer">
              열기
            </a>
          )}
          {option.kind === "download" && (option.fileSize || option.sha256) && (
            <dl className={local.fileMeta}>
              {option.fileSize && (
                <div>
                  <dt>크기</dt>
                  <dd>{option.fileSize}</dd>
                </div>
              )}
              {option.sha256 && (
                <div>
                  <dt>SHA-256</dt>
                  <dd className={local.hash}>{option.sha256}</dd>
                </div>
              )}
            </dl>
          )}
        </div>
      )}
    </li>
  );
}

export default function ShipyardViewport({ sceneKey, title, poster }) {
  const Scene = SPACE_SCENES[sceneKey];
  const frameRef = useRef(null);
  const apiRef = useRef(null);
  const hintId = useId();
  const optionsId = useId();

  const [supported] = useState(canRenderWebGL2);
  const [canFullscreen] = useState(fullscreenSupported);
  const [attempt, setAttempt] = useState(0);
  const [failure, setFailure] = useState(null);
  const [ready, setReady] = useState(false);
  const [progress, setProgress] = useState(null);
  const [activeView, setActiveView] = useState(1);
  const [focused, setFocused] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const coarsePointer = useMediaQuery("(pointer: coarse)");

  // Digital Twin CCTV & IoT SCADA state
  const [cctvOpen, setCctvOpen] = useState(true);
  const [cctvMode, setCctvMode] = useState("pip");
  const [activeCamId, setActiveCamId] = useState("cam1");
  const [cctvFilter, setCctvFilter] = useState("color");
  const [ptz, setPtz] = useState({ pan: 0, tilt: 0, zoom: 1.0 });
  const [patrol, setPatrol] = useState(false);
  const [scenarioId, setScenarioId] = useState("normal");
  const [telemetry, setTelemetry] = useState(() => computeLiveTelemetry(0, "normal"));

  useEffect(() => {
    const startMs = Date.now();
    const refresh = () => setTelemetry(computeLiveTelemetry((Date.now() - startMs) / 1000, scenarioId));
    refresh();
    const timer = window.setInterval(refresh, 1000);
    return () => window.clearInterval(timer);
  }, [scenarioId]);

  const handleSelectScenario = useCallback((nextId) => {
    setScenarioId(nextId);
    const sc = DIGITAL_TWIN_SCENARIOS[nextId];
    if (sc?.camId) {
      setActiveCamId(sc.camId);
      setCctvOpen(true);
      setPtz({ pan: 0, tilt: 0, zoom: 1.4 });
      setPatrol(false);
      if (nextId === "fire") setCctvFilter("thermal");
      else setCctvFilter("color");
    } else {
      setCctvFilter("color");
      setPtz({ pan: 0, tilt: 0, zoom: 1.0 });
    }
    if (sc?.sensorId) {
      apiRef.current?.focusSensor?.(sc.sensorId);
    }
  }, []);

  const handleSelectSensor = useCallback((sensor) => {
    apiRef.current?.focusSensor?.(sensor.id);
    if (sensor.camId) {
      setActiveCamId(sensor.camId);
      setCctvOpen(true);
      setPtz({ pan: 0, tilt: 0, zoom: 1.2 });
    }
  }, []);

  const handleEnterControlRoom = useCallback(() => {
    apiRef.current?.enterControlRoom?.();
  }, []);

  const status = !supported ? "unsupported" : failure ? "failed" : ready ? "ready" : "loading";
  const failureCopy = !supported ? FAILURE_COPY.webgl : failure ? FAILURE_COPY[failure] : null;

  useEffect(() => {
    const frame = frameRef.current;
    const onChange = () => setFullscreen(frame !== null && fullscreenElement() === frame);
    document.addEventListener("fullscreenchange", onChange);
    document.addEventListener("webkitfullscreenchange", onChange);
    return () => {
      document.removeEventListener("fullscreenchange", onChange);
      document.removeEventListener("webkitfullscreenchange", onChange);
    };
  }, []);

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
      // Rejected without a user gesture; nothing to do.
    }
  };

  const retry = () => {
    if (failureCopy?.retry === "reload") {
      window.location.reload();
      return;
    }
    setFailure(null);
    setReady(false);
    setProgress(null);
    setAttempt((n) => n + 1);
  };

  const handleProgress = useCallback((p) => setProgress(p), []);
  const handleReady = useCallback(() => setReady(true), []);
  const handleError = useCallback((kind) => setFailure(kind || "asset"), []);
  const handleView = useCallback((id) => setActiveView(id), []);
  const handleFocus = useCallback((value) => setFocused(Boolean(value)), []);

  const goToView = (id) => {
    apiRef.current?.goToView(id);
  };

  const percent = progress?.percent ?? 0;

  return (
    <div className={`${styles.viewport} ${local.root}`}>
      <section className={local.options} aria-labelledby={optionsId}>
        <h2 id={optionsId} className={local.optionsTitle}>보기 방식</h2>
        <ol className={local.optionList}>
          <li className={local.option} data-status="active" aria-current="true">
            <div className={local.optionHead}>
              <strong className={local.optionTitle}>Three.js 웹 뷰어 (가벼움, 모바일 가능)</strong>
              <span className={local.status} data-status="active">지금 보는 중</span>
            </div>
            <p className={local.optionNote}>설치 없이 브라우저에서 바로 둘러봅니다. 8채널 실시간 현장 CCTV · 12개 IoT 센서 · 3D 통합 상황실 포함.</p>
          </li>
          {SHIPYARD_OPTION_ORDER.map((key) => (
            <OptionCard key={key} option={SHIPYARD_OPTIONS[key]} />
          ))}
        </ol>
      </section>

      <div
        ref={frameRef}
        className={styles.frame}
        data-focused={focused ? "true" : undefined}
        aria-label={`${title} 3D 뷰어`}
        aria-describedby={hintId}
        role="region"
      >
        {supported && !failure && Scene && (
          <SceneBoundary key={attempt} onFailure={handleError}>
            <Suspense fallback={null}>
              <Scene
                className={styles.canvas}
                apiRef={apiRef}
                onProgress={handleProgress}
                onReady={handleReady}
                onError={handleError}
                onView={handleView}
                onFocusChange={handleFocus}
              />
            </Suspense>
          </SceneBoundary>
        )}

        <div className={styles.poster} data-hidden={status === "ready" ? "true" : undefined}>
          {poster && <img className={styles.posterImage} src={poster} alt="" decoding="async" />}
          {status === "loading" && (
            <div className={styles.loadingPanel} role="status">
              <div className={styles.loadingRow}>
                <span>조선소 모델 불러오는 중…</span>
                <span className={styles.loadingPercent}>{percent}%</span>
              </div>
              <div className={styles.progressTrack}>
                <div className={styles.progressFill} style={{ transform: `scaleX(${percent / 100})` }} />
              </div>
              <span className={styles.loadingBytes}>
                {progress ? `${formatMegabytes(progress.loaded)} / ${formatMegabytes(progress.total)}` : "3D 렌더러 준비 중"}
              </span>
            </div>
          )}
        </div>

        {failureCopy && (
          <div className={styles.failure} role="alert" data-ui>
            {poster && <img className={styles.posterImage} src={poster} alt="" decoding="async" />}
            <div className={styles.failurePanel}>
              <p className={styles.failureTitle}>{failureCopy.title}</p>
              <p className={styles.failureText}>{failureCopy.text}</p>
              {failureCopy.retry && (
                <button type="button" className={styles.primaryButton} onClick={retry}>
                  {failureCopy.retry === "reload" ? "페이지 새로고침" : "다시 시도"}
                </button>
              )}
            </div>
          </div>
        )}

        {status === "ready" && (
          <div className={styles.topBar} data-ui>
            <span className={styles.badge}>디지털 트윈 · 8 CCTV · 12 IoT 센서</span>
            <div className={styles.toolbar}>
              <button
                type="button"
                className={styles.toolButton}
                aria-pressed={cctvOpen}
                onClick={() => setCctvOpen((v) => !v)}
              >
                {cctvOpen ? "📹 CCTV 모니터 끄기" : "📹 CCTV 모니터"}
              </button>
              <button
                type="button"
                className={styles.toolButton}
                onClick={handleEnterControlRoom}
              >
                🏢 3D 상황실
              </button>
              {canFullscreen && (
                <button type="button" className={styles.toolButton} aria-pressed={fullscreen} onClick={toggleFullscreen}>
                  {fullscreen ? "전체 화면 종료" : "전체 화면"}
                </button>
              )}
            </div>
          </div>
        )}

        {status === "ready" && (
          <CctvMonitorOverlay
            apiRef={apiRef}
            open={cctvOpen}
            mode={cctvMode}
            setMode={setCctvMode}
            activeCamId={activeCamId}
            setActiveCamId={setActiveCamId}
            filter={cctvFilter}
            setFilter={setCctvFilter}
            ptz={ptz}
            setPtz={setPtz}
            patrol={patrol}
            setPatrol={setPatrol}
            scenarioId={scenarioId}
            telemetry={telemetry}
            onClose={() => setCctvOpen(false)}
          />
        )}

        {status === "ready" && fullscreen && (
          <div className={local.overlayViews} data-ui>
            {SHIPYARD_VIEWS.map((view) => (
              <button
                key={view.id}
                type="button"
                className={styles.toolButton}
                aria-pressed={activeView === view.id}
                onClick={() => goToView(view.id)}
              >
                {view.id}
              </button>
            ))}
          </div>
        )}

        {status === "ready" && !fullscreen && (
          <p id={hintId} className={styles.controlsHint}>
            {coarsePointer
              ? "한 손가락 회전 · 두 손가락 확대·이동 · 아래 버튼으로 시점 전환"
              : focused
                ? "W A S D 이동 · Q/E 하강·상승 · Shift 빠르게 · 1~8 시점 · Esc 해제"
                : "드래그 회전 · 휠 확대 · 오른쪽 드래그 이동 · 화면을 클릭하면 키보드(WASD, 1~8)로 조작"}
          </p>
        )}
      </div>

      <div className={local.views} role="group" aria-label="시점 바로가기">
        {SHIPYARD_VIEWS.map((view) => (
          <button
            key={view.id}
            type="button"
            className={local.viewButton}
            aria-pressed={activeView === view.id}
            disabled={status !== "ready"}
            onClick={() => goToView(view.id)}
          >
            <span className={local.viewKey}>{view.id}</span>
            <span>{view.label}</span>
          </button>
        ))}
      </div>

      <ScadaControlPanel
        ready={status === "ready"}
        telemetry={telemetry}
        scenarioId={scenarioId}
        onSelectScenario={handleSelectScenario}
        onSelectSensor={handleSelectSensor}
        onEnterControlRoom={handleEnterControlRoom}
        onOpenCctv={() => setCctvOpen(true)}
      />

      <p className={local.credits}>
        텍스처 CC0 (Poly Haven) · 기본 배치는 3dassets.dev 데모 에셋 참고, 지오메트리는 자체 Blender 모델
      </p>
    </div>
  );
}
