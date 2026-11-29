/**
 * Pure data & real-time telemetry simulation for the Masbate Shipyard Digital Twin:
 *   - 8 field CCTV cameras around the vessel, dry dock, caisson gate, gantry crane, quay & slipway
 *   - 12 industrial IoT sensors (temperature, humidity, fire/flame, O2/LEL/CO gas, dock pump, wind/crane load, power, sea state)
 *   - 4 interactive operations / emergency scenarios (normal, fire, gas, wind)
 *   - Elevated 3D Integrated Control Room viewpoint
 *
 * Pure JS (no three.js import) so ShipyardViewport stays lightweight in the main bundle.
 * All positions are authored in Blender Z-up metres matching scripts/siteplan.py & views.js.
 */

export const CONTROL_ROOM_ORIGIN = [-124.0, -24.0, 7.10];

/** Chief operator eye-level viewpoint inside the 3D Executive Integrated Control Room (3F west-perimeter Operations & Control Building). */
export const CONTROL_ROOM_VIEW = {
  pos: [-127.38, -24.0, 9.06],
  target: [-119.5, -24.0, 8.90],
  lens: 24,
};

/** @type {Array<{ id: string, code: string, label: string, zone: string, pos: number[], target: number[], fov: number, poleHeight: number, bitrate: string }>} */
export const CCTV_CAMERAS = [
  {
    id: "cam1",
    code: "CAM-01",
    label: "선수 도크 (남동)",
    zone: "건식 도크",
    pos: [24.2, -101.0, 5.8],
    target: [-1.0, -76.0, -4.5],
    fov: 56,
    poleHeight: 5.8,
    bitrate: "4.6 Mbps",
  },
  {
    id: "cam2",
    code: "CAM-02",
    label: "케이슨 게이트",
    zone: "도크 입구",
    pos: [27.5, -116.5, 6.4],
    target: [-5.0, -109.0, -1.2],
    fov: 58,
    poleHeight: 6.4,
    bitrate: "4.2 Mbps",
  },
  {
    id: "cam3",
    code: "CAM-03",
    label: "선체 우현 중앙",
    zone: "선체 용접장",
    pos: [25.5, -20.0, 9.2],
    target: [0.0, -8.0, 2.5],
    fov: 56,
    poleHeight: 9.2,
    bitrate: "5.1 Mbps",
  },
  {
    id: "cam4",
    code: "CAM-04",
    label: "선체 좌현·갑판",
    zone: "카고홀드/갑판",
    pos: [-25.0, -48.0, 11.2],
    target: [2.0, -18.0, 4.5],
    fov: 54,
    poleHeight: 11.2,
    bitrate: "4.8 Mbps",
  },
  {
    id: "cam5",
    code: "CAM-05",
    label: "골리앗 크레인 상부",
    zone: "고소 크레인",
    pos: [18.0, -28.0, 52.0],
    target: [0.0, -6.0, -3.0],
    fov: 62,
    poleHeight: 0,
    bitrate: "5.4 Mbps",
  },
  {
    id: "cam6",
    code: "CAM-06",
    label: "선미·도크 헤드",
    zone: "도크 북측",
    pos: [-25.5, 96.0, 7.8],
    target: [2.0, 60.0, -1.5],
    fov: 58,
    poleHeight: 7.8,
    bitrate: "4.1 Mbps",
  },
  {
    id: "cam7",
    code: "CAM-07",
    label: "남측 안벽·예인선",
    zone: "남측 안벽",
    pos: [94.0, -114.0, 11.5],
    target: [60.0, -124.0, -1.2],
    fov: 52,
    poleHeight: 11.5,
    bitrate: "4.4 Mbps",
  },
  {
    id: "cam8",
    code: "CAM-08",
    label: "슬립웨이·작업선",
    zone: "서측 슬립웨이",
    pos: [-60.0, -96.0, 9.2],
    target: [-82.0, -82.0, -1.0],
    fov: 56,
    poleHeight: 9.2,
    bitrate: "3.9 Mbps",
  },
];

/** @type {Array<{ id: string, code: string, kind: string, label: string, zone: string, pos: number[], camId: string, unit: string, base: number, amp: number, freq: number, secBase?: number, secUnit?: string }>} */
export const IOT_SENSORS = [
  { id: "th1", code: "SNS-TH-01", kind: "temp", label: "용접장 온·습도", zone: "동측 선체블록", pos: [48.0, -56.0, 2.8], camId: "cam3", unit: "°C", base: 31.6, amp: 0.7, freq: 0.21, secBase: 73, secUnit: "%" },
  { id: "th2", code: "SNS-TH-02", kind: "temp", label: "도장공장 온·습도", zone: "도장공장(Paint)", pos: [-64.0, 86.0, 3.6], camId: "cam6", unit: "°C", base: 28.9, amp: 0.5, freq: 0.17, secBase: 66, secUnit: "%" },
  { id: "th3", code: "SNS-TH-03", kind: "temp", label: "가공공장 온·습도", zone: "가공공장(Shed)", pos: [56.0, 56.0, 4.0], camId: "cam5", unit: "°C", base: 32.4, amp: 0.8, freq: 0.19, secBase: 70, secUnit: "%" },
  { id: "fr1", code: "SNS-FR-01", kind: "fire", label: "용접비계 화재감지", zone: "선체 우현 비계", pos: [17.5, -52.0, 3.6], camId: "cam1", unit: "°C", base: 36.2, amp: 1.4, freq: 0.35, secBase: 0.01, secUnit: "IR" },
  { id: "fr2", code: "SNS-FR-02", kind: "fire", label: "기관실 연기·불꽃", zone: "선미 기관실", pos: [0.0, 48.0, 8.2], camId: "cam6", unit: "%/m", base: 0.02, amp: 0.01, freq: 0.25, secBase: 34.0, secUnit: "°C" },
  { id: "fr3", code: "SNS-FR-03", kind: "fire", label: "용제창고 화재감지", zone: "도장 용제구역", pos: [-68.0, 62.0, 3.2], camId: "cam4", unit: "%/m", base: 0.01, amp: 0.005, freq: 0.22, secBase: 29.5, secUnit: "°C" },
  { id: "gs1", code: "SNS-GS-01", kind: "gas", label: "카고홀드 O₂/LEL", zone: "선박 화물창 #2", pos: [0.0, -14.0, 5.0], camId: "cam4", unit: "% O₂", base: 20.9, amp: 0.08, freq: 0.16, secBase: 0.4, secUnit: "% LEL" },
  { id: "gs2", code: "SNS-GS-02", kind: "gas", label: "도크바닥 CO/H₂S", zone: "도크 배수트렌치", pos: [-14.0, -68.0, -11.0], camId: "cam1", unit: "ppm", base: 1.2, amp: 0.4, freq: 0.28, secBase: 20.8, secUnit: "% O₂" },
  { id: "wt1", code: "SNS-WT-01", kind: "water", label: "도크 수위·배수펌프", zone: "펌프실·게이트", pos: [-25.0, -108.0, 2.2], camId: "cam2", unit: "m", base: 0.04, amp: 0.01, freq: 0.15, secBase: 0, secUnit: "m³/h" },
  { id: "wn1", code: "SNS-WN-01", kind: "wind", label: "크레인 풍속·하중", zone: "골리앗 거더 상단", pos: [0.0, -28.0, 66.2], camId: "cam5", unit: "m/s", base: 6.4, amp: 1.1, freq: 0.31, secBase: 142, secUnit: "ton" },
  { id: "pw1", code: "SNS-PW-01", kind: "power", label: "변전소 부하·변압기", zone: "서측 변전소", pos: [-118.0, 10.0, 3.0], camId: "cam8", unit: "kW", base: 1840, amp: 65, freq: 0.24, secBase: 54.2, secUnit: "°C" },
  { id: "sea1", code: "SNS-MR-01", kind: "marine", label: "해상 수온·파고", zone: "남측 예인선 안벽", pos: [64.0, -117.0, 3.2], camId: "cam7", unit: "°C", base: 28.4, amp: 0.2, freq: 0.12, secBase: 0.42, secUnit: "m" },
];

export const DIGITAL_TWIN_SCENARIOS = {
  normal: {
    id: "normal",
    label: "정상 운전",
    badge: "NORMAL",
    severity: "normal",
    camId: null,
    sensorId: null,
    summary: "전 구역 온·습도, 화재, 밀폐가스, 풍속, 배수펌프 정상 가동 중",
    actions: [
      "전 8개 CCTV 채널 녹화 정상 (H.265 · NVR-01 이중화)",
      "도장공장 결로 마진 +5.8°C 확보 — 도장 작업 적합",
      "건식 도크 내부 수위 0.04 m 유지 (배수펌프 대기)",
    ],
  },
  fire: {
    id: "fire",
    label: "용접부 화재 경보",
    badge: "FIRE ALARM",
    severity: "alarm",
    camId: "cam1",
    sensorId: "fr1",
    summary: "SNS-FR-01 선체 우현 용접 비계 고온·불꽃 감지 (418°C / IR 0.94)",
    actions: [
      "CAM-01 선수 도크 실시간 화상 자동 고정 및 열화상 전환 권장",
      "도크 우현 소화전 펌프 자동 가압 (8.5 bar) · 용접 작업 즉시 중단",
      "현장 안전요원 비상 호출 및 인접 블록 산소·LPG 용기 격리",
    ],
  },
  gas: {
    id: "gas",
    label: "카고홀드 가스 누출",
    badge: "GAS ALERT",
    severity: "alarm",
    camId: "cam4",
    sensorId: "gs1",
    summary: "SNS-GS-01 화물창 #2 산소 결핍(17.6%) 및 가연성 가스(LEL 24%) 경보",
    actions: [
      "CAM-04 선체 좌현 갑판 모니터링 고정 · 밀폐구역 작업자 즉시 대피",
      "이동식 강제 급배기 송풍기(4,500 m³/h) 최대 가동 명령 송신",
      "화기 작업 전면 금지 · O₂ 19.5% 이상 회복 확인 전 재진입 차단",
    ],
  },
  wind: {
    id: "wind",
    label: "돌풍·크레인 경보",
    badge: "HIGH WIND",
    severity: "warn",
    camId: "cam5",
    sensorId: "wn1",
    summary: "SNS-WN-01 골리앗 크레인 상부 순간 풍속 21.6 m/s 초과 (운전 한계 16 m/s)",
    actions: [
      "CAM-05 골리앗 크레인 상부 감시 고정 · 블록 인양 즉시 중지 및 하강",
      "크레인 레일 클램프 및 스톰핀(Storm Pin) 체결 절차 개시",
      "남측 안벽 예인선 계류삭 장력 점검(CAM-07 연동)",
    ],
  },
};

export const SCENARIO_ORDER = ["normal", "fire", "gas", "wind"];

/** Compute realistic live telemetry snapshot for all 12 sensors at elapsed time `tSec`. */
export function computeLiveTelemetry(tSec, scenarioId = "normal") {
  const sensors = IOT_SENSORS.map((s, idx) => {
    const wave = Math.sin(tSec * s.freq + idx * 1.7) * s.amp + Math.cos(tSec * s.freq * 0.47 + idx) * (s.amp * 0.35);
    let value = s.base + wave;
    let secValue =
      s.secBase != null
        ? Math.max(
            s.secBase >= 0 ? 0 : -Infinity,
            s.secBase + Math.sin(tSec * s.freq * 0.8 + idx * 2.1) * (s.secBase === 0 ? 0 : Math.max(0.01, Math.abs(s.secBase) * 0.015)),
          )
        : null;
    let status = "normal";
    let detail = "정상";

    if (scenarioId === "fire") {
      if (s.id === "fr1") {
        value = 412 + Math.sin(tSec * 3.1) * 18;
        secValue = 0.94;
        status = "alarm";
        detail = "화염 감지!";
      } else if (s.id === "th1") {
        value = 44.8 + Math.sin(tSec * 1.4) * 1.6;
        secValue = 52;
        status = "warn";
        detail = "주변 온도 급상승";
      }
    } else if (scenarioId === "gas") {
      if (s.id === "gs1") {
        value = 17.6 + Math.sin(tSec * 1.8) * 0.25;
        secValue = 24.5 + Math.cos(tSec * 2.1) * 1.8;
        status = "alarm";
        detail = "산소결핍·LEL 초과!";
      } else if (s.id === "gs2") {
        value = 28.5 + Math.sin(tSec * 1.2) * 2.4;
        secValue = 19.3;
        status = "warn";
        detail = "CO 농도 상승";
      }
    } else if (scenarioId === "wind") {
      if (s.id === "wn1") {
        value = 21.4 + Math.sin(tSec * 2.6) * 2.1;
        secValue = 148;
        status = "alarm";
        detail = "강풍 운전한계 초과!";
      } else if (s.id === "sea1") {
        value = 28.2;
        secValue = 1.78 + Math.sin(tSec * 1.3) * 0.18;
        status = "warn";
        detail = "너울·파고 상승";
      }
    }

    const fmt = (v, unit) => {
      const clean = Math.abs(v) < 1e-4 ? 0 : v;
      if (unit === "kW" || unit === "ton" || unit === "m³/h") {
        const rounded = Math.round(clean);
        return `${(Object.is(rounded, -0) ? 0 : rounded).toLocaleString("ko-KR")} ${unit}`;
      }
      if (unit === "%/m" || unit === "IR" || unit === "m") return `${clean.toFixed(2)} ${unit}`;
      return `${clean.toFixed(1)} ${unit}`;
    };

    const primaryText = fmt(value, s.unit);
    const secondaryText = secValue != null && s.secUnit ? fmt(secValue, s.secUnit) : "";

    return {
      ...s,
      value,
      secValue,
      primaryText,
      secondaryText,
      status,
      detail,
    };
  });

  const byId = Object.fromEntries(sensors.map((s) => [s.id, s]));
  const alarms = sensors.filter((s) => s.status === "alarm").length;
  const warns = sensors.filter((s) => s.status === "warn").length;

  return {
    scenario: DIGITAL_TWIN_SCENARIOS[scenarioId] || DIGITAL_TWIN_SCENARIOS.normal,
    sensors,
    kpis: {
      avgTemp: `${((byId.th1.value + byId.th2.value + byId.th3.value) / 3).toFixed(1)}°C`,
      avgHumidity: `${Math.round(((byId.th1.secValue + byId.th2.secValue + byId.th3.secValue) / 3))}%`,
      windSpeed: `${byId.wn1.value.toFixed(1)} m/s`,
      powerKw: `${Math.round(byId.pw1.value).toLocaleString("ko-KR")} kW`,
      oxygen: `${byId.gs1.value.toFixed(1)}%`,
      fireState: alarms > 0 && scenarioId === "fire" ? "화재 경보" : "정상",
      alarms,
      warns,
    },
  };
}

/** Format Masbate (Philippines, UTC+8) industrial CCTV OSD timestamp. */
export function formatMasbateTime(date = new Date()) {
  const utcMs = date.getTime() + date.getTimezoneOffset() * 60_000;
  const pht = new Date(utcMs + 8 * 3600_000);
  const pad = (n, d = 2) => String(n).padStart(d, "0");
  return `${pht.getFullYear()}-${pad(pht.getMonth() + 1)}-${pad(pht.getDate())} ${pad(pht.getHours())}:${pad(pht.getMinutes())}:${pad(pht.getSeconds())}.${Math.floor(pht.getMilliseconds() / 100)} PHT`;
}
