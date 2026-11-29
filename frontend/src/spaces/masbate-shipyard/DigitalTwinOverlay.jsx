/**
 * Interactive Masbate Shipyard Digital Twin HUD & Operations Console:
 *   - Live Field CCTV Monitor (PiP / 4-CH Quad / Full-Monitor) rendered from actual 3D WebGL CCTV cameras
 *   - Remote PTZ Pan/Tilt/Zoom, Auto-Patrol Sweep, Color / IR Night / Thermal FLIR optical filters
 *   - Real-time 12-Sensor SCADA Telemetry Console (Temp/Humid, Fire, O2/LEL Gas, Dock Pump, Wind, Power, Marine)
 *   - Emergency Scenario Simulator (Normal / Welding Fire / Cargo Hold Gas / High Wind) with auto-CCTV focus & SOP
 *   - 1-click "통합 상황실 입장" into the elevated 3D Control Room with live video wall & operator consoles
 */
import { useEffect, useRef } from "react";
import {
  CCTV_CAMERAS,
  DIGITAL_TWIN_SCENARIOS,
  SCENARIO_ORDER,
} from "./digitalTwinData";
import dt from "./DigitalTwinOverlay.module.css";

/** Live Field CCTV Monitor overlay rendered inside the 3D viewport frame. */
export function CctvMonitorOverlay({
  apiRef,
  open,
  mode,
  setMode,
  activeCamId,
  setActiveCamId,
  filter,
  setFilter,
  ptz,
  setPtz,
  patrol,
  setPatrol,
  scenarioId,
  telemetry,
  onClose,
}) {
  const canvasRef = useRef(null);

  useEffect(() => {
    const api = apiRef.current;
    if (!api) return undefined;
    api.attachMonitorCanvas?.(open ? canvasRef.current : null);
    api.setCctvConfig?.({
      enabled: open,
      mode,
      activeCamId,
      filter,
      ptz,
      patrol,
      scenario: scenarioId,
    });
    return () => {
      apiRef.current?.attachMonitorCanvas?.(null);
    };
  }, [apiRef, open, mode, activeCamId, filter, ptz, patrol, scenarioId]);

  const activeCam = CCTV_CAMERAS.find((c) => c.id === activeCamId) || CCTV_CAMERAS[0];
  const isAlarm = telemetry?.kpis?.alarms > 0;
  const sc = telemetry?.scenario;

  const nudgePtz = (dp, dtilt, dz = 0) => {
    setPatrol(false);
    setPtz((prev) => ({
      pan: Math.max(-70, Math.min(70, prev.pan + dp)),
      tilt: Math.max(-35, Math.min(35, prev.tilt + dtilt)),
      zoom: Math.max(1.0, Math.min(4.0, +(prev.zoom + dz).toFixed(1))),
    }));
  };

  return (
    <>
      {scenarioId !== "normal" && sc && (
        <div className={dt.alarmBanner} data-severity={sc.severity} data-ui role="alert">
          <span className={dt.alarmBadge}>{sc.badge}</span>
          <span>{sc.summary}</span>
        </div>
      )}

      {open && (
        <aside
          className={dt.cctvFrame}
          data-mode={mode}
          data-alarm={isAlarm ? "true" : undefined}
          data-ui
          aria-label="현장 CCTV 실시간 원격 관제 모니터"
        >
          <div className={dt.cctvHead}>
            <div className={dt.cctvTitleGroup}>
              <span className={dt.recDot} />
              <strong>
                {mode === "quad" ? "QUAD 4-CH LIVE" : `${activeCam.code} · ${activeCam.label}`}
              </strong>
            </div>
            <div className={dt.cctvModeBtns}>
              <button type="button" className={dt.miniBtn} data-active={mode === "pip"} onClick={() => setMode("pip")}>
                PiP
              </button>
              <button type="button" className={dt.miniBtn} data-active={mode === "quad"} onClick={() => setMode("quad")}>
                4분할
              </button>
              <button type="button" className={dt.miniBtn} data-active={mode === "full"} onClick={() => setMode("full")}>
                확대
              </button>
              <button type="button" className={dt.miniBtn} onClick={onClose} aria-label="CCTV 모니터 닫기">
                ✕
              </button>
            </div>
          </div>

          <div className={dt.monitorWrap}>
            <canvas
              ref={canvasRef}
              className={dt.monitorCanvas}
              width={mode === "full" ? 1280 : mode === "quad" ? 1280 : 640}
              height={mode === "full" ? 720 : mode === "quad" ? 720 : 360}
            />
          </div>

          <div className={dt.cctvControls}>
            <div className={dt.camStrip} role="group" aria-label="CCTV 카메라 선택">
              {CCTV_CAMERAS.map((cam) => (
                <button
                  key={cam.id}
                  type="button"
                  className={dt.camBtn}
                  data-active={activeCamId === cam.id}
                  onClick={() => {
                    setActiveCamId(cam.id);
                    setPtz({ pan: 0, tilt: 0, zoom: 1.0 });
                  }}
                >
                  <strong>{cam.code}</strong>
                  <span>{cam.label}</span>
                </button>
              ))}
            </div>

            <div className={dt.ptzBar}>
              <div className={dt.ptzGroup} aria-label="원격 PTZ 조작">
                <button type="button" className={dt.miniBtn} onClick={() => nudgePtz(-10, 0)} title="좌회전">◀</button>
                <button type="button" className={dt.miniBtn} onClick={() => nudgePtz(10, 0)} title="우회전">▶</button>
                <button type="button" className={dt.miniBtn} onClick={() => nudgePtz(0, 6)} title="상향">▲</button>
                <button type="button" className={dt.miniBtn} onClick={() => nudgePtz(0, -6)} title="하향">▼</button>
                <button type="button" className={dt.miniBtn} onClick={() => nudgePtz(0, 0, 0.4)} title="광학 줌 인">+</button>
                <button type="button" className={dt.miniBtn} onClick={() => nudgePtz(0, 0, -0.4)} title="광학 줌 아웃">−</button>
                <button type="button" className={dt.miniBtn} data-active={patrol} onClick={() => setPatrol((v) => !v)}>
                  순찰
                </button>
                <button
                  type="button"
                  className={dt.miniBtn}
                  onClick={() => {
                    setPatrol(false);
                    setPtz({ pan: 0, tilt: 0, zoom: 1.0 });
                  }}
                >
                  리셋
                </button>
              </div>

              <div className={dt.ptzGroup} aria-label="광학 필터 및 이동">
                <button type="button" className={dt.miniBtn} data-active={filter === "color"} onClick={() => setFilter("color")}>
                  주간
                </button>
                <button type="button" className={dt.miniBtn} data-active={filter === "ir"} onClick={() => setFilter("ir")}>
                  야간IR
                </button>
                <button type="button" className={dt.miniBtn} data-active={filter === "thermal"} onClick={() => setFilter("thermal")}>
                  열화상
                </button>
                <button
                  type="button"
                  className={dt.miniBtn}
                  onClick={() => apiRef.current?.focusCamera?.(activeCamId)}
                  title="3D 뷰어를 해당 CCTV 위치로 이동"
                >
                  위치이동
                </button>
              </div>
            </div>
          </div>
        </aside>
      )}
    </>
  );
}

/** Integrated IoT Telemetry & Control Room SCADA Panel rendered directly beneath the 3D viewport. */
export function ScadaControlPanel({
  ready,
  telemetry,
  scenarioId,
  onSelectScenario,
  onSelectSensor,
  onEnterControlRoom,
  onOpenCctv,
}) {
  if (!telemetry) return null;
  const { kpis, sensors, scenario } = telemetry;

  return (
    <section className={dt.scadaPanel} aria-label="조선소 통합 디지털트윈 관제 센터">
      <div className={dt.scadaHeader}>
        <div>
          <h3 className={dt.scadaTitle}>
            <span>조선소 통합 디지털트윈 관제 · 현장 IoT 센서 &amp; 상황실</span>
            <span className={dt.scadaSub}>8 CCTV · 12 IoT SENSORS · LIVE SCADA</span>
          </h3>
        </div>

        <div className={dt.scenarioBar} role="group" aria-label="현장 시나리오 시뮬레이션">
          {SCENARIO_ORDER.map((id) => {
            const item = DIGITAL_TWIN_SCENARIOS[id];
            return (
              <button
                key={id}
                type="button"
                className={dt.miniBtn}
                data-active={scenarioId === id}
                data-danger={id !== "normal"}
                disabled={!ready}
                onClick={() => onSelectScenario(id)}
              >
                {id === "fire" ? "🔥 " : id === "gas" ? "☣️ " : id === "wind" ? "💨 " : "● "}
                {item.label}
              </button>
            );
          })}
          <button type="button" className={dt.miniBtn} disabled={!ready} onClick={onEnterControlRoom}>
            🏢 3D 상황실 입장
          </button>
          <button type="button" className={dt.miniBtn} disabled={!ready} onClick={onOpenCctv}>
            📹 CCTV 관제 열기
          </button>
        </div>
      </div>

      <div className={dt.kpiStrip}>
        <div className={dt.kpiCard}>
          <span className={dt.kpiLabel}>현장 평균 기온</span>
          <strong className={dt.kpiValue}>{kpis.avgTemp}</strong>
        </div>
        <div className={dt.kpiCard}>
          <span className={dt.kpiLabel}>현장 상대습도</span>
          <strong className={dt.kpiValue}>{kpis.avgHumidity}</strong>
        </div>
        <div className={dt.kpiCard} data-alert={scenarioId === "fire"}>
          <span className={dt.kpiLabel}>화재·불꽃 감지</span>
          <strong className={dt.kpiValue}>{kpis.fireState}</strong>
        </div>
        <div className={dt.kpiCard} data-alert={scenarioId === "gas"}>
          <span className={dt.kpiLabel}>화물창 산소(O₂)</span>
          <strong className={dt.kpiValue}>{kpis.oxygen}</strong>
        </div>
        <div className={dt.kpiCard} data-alert={scenarioId === "wind"}>
          <span className={dt.kpiLabel}>크레인 상부 풍속</span>
          <strong className={dt.kpiValue}>{kpis.windSpeed}</strong>
        </div>
        <div className={dt.kpiCard}>
          <span className={dt.kpiLabel}>변전소 전력 부하</span>
          <strong className={dt.kpiValue}>{kpis.powerKw}</strong>
        </div>
      </div>

      <div className={dt.sensorGrid}>
        {sensors.map((s) => (
          <button
            key={s.id}
            type="button"
            className={dt.sensorCard}
            data-status={s.status}
            disabled={!ready}
            onClick={() => onSelectSensor(s)}
            title="클릭 시 3D 현장 위치 이동 및 최인접 CCTV 라이브 연동"
          >
            <div className={dt.sensorTop}>
              <span>{s.code}</span>
              <span className={dt.statusDot} data-status={s.status} />
            </div>
            <div className={dt.sensorName}>{s.label}</div>
            <div className={dt.sensorZone}>{s.zone} · {s.detail}</div>
            <div className={dt.sensorValues}>
              <strong className={dt.sensorPrimary}>{s.primaryText}</strong>
              {s.secondaryText && <span className={dt.sensorSecondary}>{s.secondaryText}</span>}
            </div>
          </button>
        ))}
      </div>

      <div className={dt.sopBox} data-severity={scenario.severity}>
        <div className={dt.sopTitle}>[{scenario.badge}] {scenario.summary}</div>
        <ul className={dt.sopList}>
          {scenario.actions.map((act) => (
            <li key={act}>{act}</li>
          ))}
        </ul>
      </div>
    </section>
  );
}
