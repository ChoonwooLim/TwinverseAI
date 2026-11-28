/**
 * Masbate Shipyard 3D Digital Twin subsystem (lazily loaded inside shipyardWorld.js):
 *   1. 8 physical 3D field CCTV camera masts/PTZ domes with live rotating heads & blinking red tally LEDs
 *   2. 12 physical 3D industrial IoT sensor stations (Temp/Humid, Fire, Gas, Dock Pump, Wind, Power, Marine)
 *      with real-time status beacons + emergency fire/smoke particles & gas hazard pulse ring
 *   3. Elevated 3D Integrated Control Room (통합 관제 상황실) with panoramic dock windows, 6-panel curved
 *      live Video Wall (4 live CCTV WebGL feeds + 2 live SCADA telemetry displays), dual-row operator
 *      consoles, PTZ joystick, red E-STOP, VHF radios, ergonomic chairs & 3 blinking 42U server racks
 *   4. Real-time field CCTV renderer (single PiP / 4-CH Quad / Full-Monitor) with authentic IP-camera
 *      optical simulation (Color / IR Night Vision / Thermal FLIR, scanlines, CMOS grain, vignette,
 *      channel-switch static sync glitch, and live PHT OSD telemetry)
 */
import * as THREE from "three";
import { blenderToThree } from "./views";
import {
  CCTV_CAMERAS,
  CONTROL_ROOM_ORIGIN,
  IOT_SENSORS,
  computeLiveTelemetry,
  formatMasbateTime,
} from "./digitalTwinData";

const KIND_COLOR = {
  temp: 0x38bdf8,
  fire: 0xf97316,
  gas: 0xa855f7,
  water: 0x06b6d4,
  wind: 0x22c55e,
  power: 0xfacc15,
  marine: 0x14b8a6,
};

function makeVec3(blenderPos) {
  return new THREE.Vector3(...blenderToThree(blenderPos));
}

function createCanvasScreen(width, height) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  return { canvas, ctx, tex };
}

/** Draw live industrial SCADA telemetry dashboard onto the 3D Control Room's main center screen. */
function drawScadaScreen(ctx, w, h, snap, tSec) {
  const isAlarm = snap.kpis.alarms > 0;
  const isWarn = snap.kpis.warns > 0;
  ctx.fillStyle = "#060d17";
  ctx.fillRect(0, 0, w, h);

  // Header bar
  ctx.fillStyle = isAlarm ? "#7f1d1d" : isWarn ? "#78350f" : "#0b2239";
  ctx.fillRect(0, 0, w, 46);
  ctx.fillStyle = isAlarm ? "#fca5a5" : "#38bdf8";
  ctx.font = "bold 20px monospace";
  ctx.fillText("MASBATE SHIPYARD · INTEGRATED DIGITAL TWIN SCADA", 16, 30);
  ctx.fillStyle = "#e2e8f0";
  ctx.font = "14px monospace";
  ctx.textAlign = "right";
  ctx.fillText(formatMasbateTime(), w - 16, 29);
  ctx.textAlign = "left";

  // KPI cards row
  const kpis = [
    ["TEMP", snap.kpis.avgTemp, "#38bdf8"],
    ["HUMID", snap.kpis.avgHumidity, "#22d3ee"],
    ["WIND", snap.kpis.windSpeed, snap.scenario.id === "wind" ? "#f87171" : "#4ade80"],
    ["O2 HOLD", snap.kpis.oxygen, snap.scenario.id === "gas" ? "#f87171" : "#a78bfa"],
    ["POWER", snap.kpis.powerKw, "#facc15"],
    ["FIRE", snap.kpis.fireState, snap.scenario.id === "fire" ? "#ef4444" : "#4ade80"],
  ];
  const cardW = (w - 32 - 5 * 8) / 6;
  kpis.forEach(([k, v, col], i) => {
    const x = 16 + i * (cardW + 8);
    ctx.fillStyle = "#0d1b2d";
    ctx.fillRect(x, 58, cardW, 64);
    ctx.strokeStyle = col;
    ctx.lineWidth = 1.5;
    ctx.strokeRect(x + 0.5, 58.5, cardW - 1, 63);
    ctx.fillStyle = "#94a3b8";
    ctx.font = "12px monospace";
    ctx.fillText(k, x + 8, 76);
    ctx.fillStyle = col;
    ctx.font = "bold 19px monospace";
    ctx.fillText(v, x + 8, 108);
  });

  // Live scrolling waveform panel
  ctx.fillStyle = "#0a1626";
  ctx.fillRect(16, 134, w - 32, 118);
  ctx.strokeStyle = "#1e3a5f";
  ctx.strokeRect(16.5, 134.5, w - 33, 117);
  // Grid lines
  ctx.strokeStyle = "rgba(56, 189, 248, 0.12)";
  for (let gy = 158; gy < 250; gy += 24) {
    ctx.beginPath();
    ctx.moveTo(16, gy);
    ctx.lineTo(w - 16, gy);
    ctx.stroke();
  }
  // 3 live telemetry traces (Wind, Power, Temp)
  const traces = [
    { col: "#38bdf8", freq: 0.9, amp: 16, y0: 174 },
    { col: "#4ade80", freq: 1.5, amp: snap.scenario.id === "wind" ? 30 : 12, y0: 204 },
    { col: isAlarm ? "#ef4444" : "#facc15", freq: 2.2, amp: isAlarm ? 28 : 9, y0: 230 },
  ];
  traces.forEach((tr, ti) => {
    ctx.strokeStyle = tr.col;
    ctx.lineWidth = 2;
    ctx.beginPath();
    for (let px = 0; px <= w - 48; px += 6) {
      const x = 24 + px;
      const y = tr.y0 + Math.sin(px * 0.025 * tr.freq - tSec * 2.4 + ti) * tr.amp * 0.6 + Math.cos(px * 0.07 + tSec * 1.3) * tr.amp * 0.25;
      if (px === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  });

  // Sensor status matrix (2 columns x 6 rows)
  const startY = 264;
  const colW = (w - 40) / 2;
  snap.sensors.forEach((s, idx) => {
    const col = idx % 2;
    const row = Math.floor(idx / 2);
    const x = 16 + col * (colW + 8);
    const y = startY + row * 28;
    const isHot = s.status === "alarm";
    const isCaution = s.status === "warn";
    ctx.fillStyle = isHot ? "rgba(239,68,68,0.24)" : isCaution ? "rgba(245,158,11,0.18)" : "#0d1b2d";
    ctx.fillRect(x, y, colW, 24);
    ctx.fillStyle = isHot ? "#ef4444" : isCaution ? "#f59e0b" : "#22c55e";
    ctx.beginPath();
    ctx.arc(x + 11, y + 12, 4, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#cbd5e1";
    ctx.font = "12px monospace";
    ctx.fillText(`${s.code} ${s.label}`, x + 22, y + 16);
    ctx.fillStyle = isHot ? "#fca5a5" : isCaution ? "#fde68a" : "#38bdf8";
    ctx.textAlign = "right";
    ctx.fillText(s.primaryText, x + colW - 8, y + 16);
    ctx.textAlign = "left";
  });

  // Footer alert ticker
  ctx.fillStyle = isAlarm ? (Math.floor(tSec * 3) % 2 === 0 ? "#dc2626" : "#7f1d1d") : "#0c2238";
  ctx.fillRect(0, h - 34, w, 34);
  ctx.fillStyle = "#ffffff";
  ctx.font = "bold 14px monospace";
  ctx.fillText(`[${snap.scenario.badge}] ${snap.scenario.summary}`, 16, h - 12);
}

/** Draw secondary safety/crane/protocol status screen on the right side of the 3D Control Room wall. */
function drawProtocolScreen(ctx, w, h, snap, tSec) {
  ctx.fillStyle = "#07101c";
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = "#102840";
  ctx.fillRect(0, 0, w, 38);
  ctx.fillStyle = "#22d3ee";
  ctx.font = "bold 16px monospace";
  ctx.fillText("DRY DOCK & SAFETY OPS · SOP", 12, 24);

  // Crane & dock gauge bars
  const gauges = [
    ["GANTRY CRANE LOAD", 0.68, "142 / 210 ton", "#38bdf8"],
    ["DOCK PUMP CAPACITY", 0.14, "STANDBY · 0.04m", "#22d3ee"],
    ["SUBSTATION LOAD", 0.74, snap.kpis.powerKw, "#facc15"],
    ["FIRE SUPPRESSION", snap.scenario.id === "fire" ? 0.96 : 0.85, snap.scenario.id === "fire" ? "8.5 bar ACTIVE" : "8.2 bar READY", snap.scenario.id === "fire" ? "#ef4444" : "#4ade80"],
  ];
  gauges.forEach(([title, ratio, val, col], idx) => {
    const y = 56 + idx * 52;
    ctx.fillStyle = "#94a3b8";
    ctx.font = "12px monospace";
    ctx.fillText(title, 14, y);
    ctx.textAlign = "right";
    ctx.fillStyle = col;
    ctx.fillText(val, w - 14, y);
    ctx.textAlign = "left";
    ctx.fillStyle = "#132337";
    ctx.fillRect(14, y + 8, w - 28, 16);
    ctx.fillStyle = col;
    ctx.fillRect(14, y + 8, Math.round((w - 28) * Math.min(1, ratio + Math.sin(tSec + idx) * 0.02)), 16);
  });

  // Active SOP items
  ctx.fillStyle = snap.kpis.alarms > 0 ? "#ef4444" : "#38bdf8";
  ctx.font = "bold 14px monospace";
  ctx.fillText("ACTIVE RESPONSE PROTOCOL:", 14, 278);
  ctx.fillStyle = "#e2e8f0";
  ctx.font = "12px monospace";
  snap.scenario.actions.forEach((line, i) => {
    ctx.fillText(`> ${line.slice(0, 44)}`, 14, 304 + i * 26);
  });
}

/** Build the elevated 3D Integrated Shipyard Control Room (통합 관제 상황실) with panoramic glass, live video wall, operator desks & server racks. */
function buildControlRoom3D() {
  const group = new THREE.Group();
  group.name = "digital_twin_control_room";
  const origin = makeVec3(CONTROL_ROOM_ORIGIN); // (-44, 13, +22) in Three.js Y-up
  group.position.copy(origin);

  const matSteelDark = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.45, metalness: 0.7 });
  const matWallDark = new THREE.MeshStandardMaterial({ color: 0x151e2c, roughness: 0.72, metalness: 0.15 });
  const matFloor = new THREE.MeshStandardMaterial({ color: 0x1b2432, roughness: 0.62, metalness: 0.2 });
  const matDesk = new THREE.MeshStandardMaterial({ color: 0x263345, roughness: 0.48, metalness: 0.35 });
  const matDeskTop = new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.35, metalness: 0.2 });
  const matChair = new THREE.MeshStandardMaterial({ color: 0x111827, roughness: 0.8, metalness: 0.1 });
  const matChrome = new THREE.MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.25, metalness: 0.85 });
  const matGlass = new THREE.MeshPhysicalMaterial({
    color: 0x8ecae6,
    roughness: 0.08,
    metalness: 0.0,
    transparent: true,
    opacity: 0.18,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const matLedStrip = new THREE.MeshStandardMaterial({ color: 0xe0f2fe, emissive: 0xbae6fd, emissiveIntensity: 1.6, roughness: 0.2 });
  const matRedBtn = new THREE.MeshStandardMaterial({ color: 0xef4444, emissive: 0xdc2626, emissiveIntensity: 1.2, roughness: 0.3 });
  const matBezel = new THREE.MeshStandardMaterial({ color: 0x090d14, roughness: 0.4, metalness: 0.5 });

  // Structural steel support tower down to apron (Y = -13 m local -> apron Z=0)
  const colGeo = new THREE.BoxGeometry(0.45, 13.0, 0.45);
  for (const sx of [-6.0, 0.0, 6.0]) {
    for (const sz of [-4.0, 4.0]) {
      const col = new THREE.Mesh(colGeo, matSteelDark);
      col.position.set(sx, -6.5, sz);
      col.castShadow = true;
      col.receiveShadow = true;
      group.add(col);
    }
  }
  // Cross braces under floor slab
  const slab = new THREE.Mesh(new THREE.BoxGeometry(13.6, 0.45, 9.6), matSteelDark);
  slab.position.set(0, -0.22, 0);
  slab.receiveShadow = true;
  slab.castShadow = true;
  group.add(slab);

  // Raised interior access floor
  const floor = new THREE.Mesh(new THREE.BoxGeometry(12.6, 0.08, 8.6), matFloor);
  floor.position.set(0, 0.04, 0);
  floor.receiveShadow = true;
  group.add(floor);

  // Roof & acoustic ceiling + recessed LED light bars
  const roof = new THREE.Mesh(new THREE.BoxGeometry(13.8, 0.36, 9.8), matSteelDark);
  roof.position.set(0, 4.18, 0);
  roof.castShadow = true;
  group.add(roof);
  for (const lz of [-2.4, 0.0, 2.4]) {
    const strip = new THREE.Mesh(new THREE.BoxGeometry(9.2, 0.06, 0.16), matLedStrip);
    strip.position.set(-0.6, 3.96, lz);
    group.add(strip);
  }
  // Interior soft illumination so control room consoles & racks read crisp & atmospheric
  const roomLight = new THREE.PointLight(0xdbeafe, 24, 22, 1.5);
  roomLight.position.set(-1.5, 3.4, 0);
  group.add(roomLight);
  const consoleLight = new THREE.PointLight(0x38bdf8, 12, 14, 1.6);
  consoleLight.position.set(2.5, 2.6, 0);
  group.add(consoleLight);

  // West back wall (-X), North & South partial side walls, East panoramic window wall (+X faces the dry dock & ship!)
  const backWall = new THREE.Mesh(new THREE.BoxGeometry(0.28, 4.0, 8.8), matWallDark);
  backWall.position.set(-6.35, 2.0, 0);
  group.add(backWall);

  // North & South structural mullions + panoramic glass
  for (const side of [-1, 1]) {
    const sideBack = new THREE.Mesh(new THREE.BoxGeometry(5.2, 4.0, 0.24), matWallDark);
    sideBack.position.set(-3.7, 2.0, side * 4.35);
    group.add(sideBack);
    const sideGlass = new THREE.Mesh(new THREE.PlaneGeometry(7.2, 3.6), matGlass);
    sideGlass.position.set(2.5, 2.1, side * 4.35);
    group.add(sideGlass);
  }
  // East panoramic observation window facing directly over the dry dock, ship & Goliath crane!
  const kneeWall = new THREE.Mesh(new THREE.BoxGeometry(0.24, 1.0, 8.8), matWallDark);
  kneeWall.position.set(6.35, 0.5, 0);
  group.add(kneeWall);
  const eastGlass = new THREE.Mesh(new THREE.PlaneGeometry(8.6, 2.95), matGlass);
  eastGlass.position.set(6.35, 2.48, 0);
  eastGlass.rotation.y = Math.PI / 2;
  group.add(eastGlass);
  for (const mz of [-4.3, -1.45, 1.45, 4.3]) {
    const mullion = new THREE.Mesh(new THREE.BoxGeometry(0.16, 4.0, 0.14), matSteelDark);
    mullion.position.set(6.35, 2.0, mz);
    group.add(mullion);
  }

  // ── 6-Panel Curved Overhead + Flanking Live Video Wall (facing West toward the operator desks!) ──
  // Positioned above the east panoramic window & flanking corners so from the operator seat you see
  // BOTH the live multi-monitor video wall AND the real shipyard dry dock directly through the glass!
  const wallCctvScreens = [];
  const scadaScreen = createCanvasScreen(640, 480);
  const protocolScreen = createCanvasScreen(420, 420);

  const mountScreen = (w, h, pos, rotY, rotX, screenObj) => {
    const holder = new THREE.Group();
    holder.position.set(...pos);
    holder.rotation.set(rotX, rotY, 0, "YXZ");
    const bezel = new THREE.Mesh(new THREE.BoxGeometry(w + 0.12, h + 0.12, 0.09), matBezel);
    holder.add(bezel);
    const disp = new THREE.Mesh(
      new THREE.PlaneGeometry(w, h),
      new THREE.MeshBasicMaterial({ map: screenObj.tex }),
    );
    disp.position.z = 0.052;
    holder.add(disp);
    group.add(holder);
  };

  // Top-center SCADA main telemetry wall screen (angled slightly down toward operator eyes)
  mountScreen(2.7, 1.35, [5.55, 3.22, 0.0], -Math.PI / 2, 0.14, scadaScreen);

  // 4 Live CCTV Feed Wall Monitors (2 flanking left/north + 2 flanking right/south of the panoramic view!)
  const cctvWallSpecs = [
    { camIdx: 0, pos: [5.05, 3.22, -2.75], rotY: -Math.PI / 2 + 0.24, rotX: 0.12 },
    { camIdx: 1, pos: [5.05, 3.22, 2.75], rotY: -Math.PI / 2 - 0.24, rotX: 0.12 },
    { camIdx: 2, pos: [3.2, 2.42, -3.92], rotY: 0.12, rotX: 0.04 },
    { camIdx: 3, pos: [0.85, 2.42, -4.08], rotY: 0.02, rotX: 0.04 },
  ];
  for (const spec of cctvWallSpecs) {
    const scr = createCanvasScreen(320, 180);
    scr.ctx.fillStyle = "#08121e";
    scr.ctx.fillRect(0, 0, 320, 180);
    scr.tex.needsUpdate = true;
    mountScreen(2.15, 1.22, spec.pos, spec.rotY, spec.rotX, scr);
    wallCctvScreens.push({ ...spec, ...scr });
  }
  // Right-side SOP / Crane / Safety wall monitor
  mountScreen(2.15, 1.35, [2.8, 2.42, 3.95], Math.PI - 0.14, 0.04, protocolScreen);

  // ── 2-Row Industrial Operator Command Consoles + Desk Monitors + PTZ Joystick + E-STOP ──
  const deskScreen = createCanvasScreen(256, 144);
  deskScreen.ctx.fillStyle = "#091524";
  deskScreen.ctx.fillRect(0, 0, 256, 144);
  deskScreen.ctx.fillStyle = "#38bdf8";
  deskScreen.ctx.font = "bold 13px monospace";
  deskScreen.ctx.fillText("PTZ LIVE CONTROL", 14, 28);
  deskScreen.ctx.fillStyle = "#4ade80";
  deskScreen.ctx.fillRect(14, 44, 180, 10);
  deskScreen.ctx.fillStyle = "#22d3ee";
  deskScreen.ctx.fillRect(14, 66, 140, 10);
  deskScreen.ctx.fillStyle = "#facc15";
  deskScreen.ctx.fillRect(14, 88, 210, 10);
  deskScreen.tex.needsUpdate = true;
  const matDeskDisp = new THREE.MeshBasicMaterial({ map: deskScreen.tex });

  const addWorkstation = (x, z) => {
    const ws = new THREE.Group();
    ws.position.set(x, 0, z);
    // Curved console pedestal & worktop
    const base = new THREE.Mesh(new THREE.BoxGeometry(1.05, 0.74, 2.35), matDesk);
    base.position.set(0, 0.41, 0);
    ws.add(base);
    const top = new THREE.Mesh(new THREE.BoxGeometry(1.22, 0.06, 2.52), matDeskTop);
    top.position.set(-0.04, 0.80, 0);
    ws.add(top);
    // Dual angled desk monitors
    for (const dz of [-0.54, 0.54]) {
      const stand = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.28, 0.1), matChrome);
      stand.position.set(0.32, 0.94, dz);
      ws.add(stand);
      const mon = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.44, 0.78), matBezel);
      mon.position.set(0.28, 1.12, dz);
      mon.rotation.y = dz < 0 ? 0.14 : -0.14;
      ws.add(mon);
      const scr = new THREE.Mesh(new THREE.PlaneGeometry(0.72, 0.39), matDeskDisp);
      scr.position.set(0.245, 1.12, dz);
      scr.rotation.y = -Math.PI / 2 + (dz < 0 ? 0.14 : -0.14);
      ws.add(scr);
    }
    // Keyboard + 3-axis PTZ CCTV Joystick + Red E-STOP button
    const kb = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.025, 0.58), matBezel);
    kb.position.set(-0.24, 0.84, -0.18);
    ws.add(kb);
    const joyBase = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.06, 0.24), matBezel);
    joyBase.position.set(-0.22, 0.86, 0.56);
    ws.add(joyBase);
    const joyStick = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.015, 0.16, 10), matChrome);
    joyStick.position.set(-0.22, 0.95, 0.56);
    ws.add(joyStick);
    const estop = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.045, 0.05, 12), matRedBtn);
    estop.position.set(-0.26, 0.855, -0.82);
    ws.add(estop);
    // Ergonomic operator chair behind desk
    const chairSeat = new THREE.Mesh(new THREE.BoxGeometry(0.54, 0.09, 0.54), matChair);
    chairSeat.position.set(-0.92, 0.52, 0);
    ws.add(chairSeat);
    const chairBack = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.72, 0.50), matChair);
    chairBack.position.set(-1.18, 0.88, 0);
    ws.add(chairBack);
    const chairStem = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 0.44, 8), matChrome);
    chairStem.position.set(-0.92, 0.26, 0);
    ws.add(chairStem);
    group.add(ws);
  };

  // Front row (chief CCTV & safety ops) + rear supervisor desk
  addWorkstation(2.8, -1.65);
  addWorkstation(2.8, 1.65);
  addWorkstation(-0.4, -1.4);
  addWorkstation(-0.4, 1.4);

  // ── Rear 42U Server / NVR / SCADA / UPS Rack Cabinets with Animated Blinking LEDs ──
  const rackLeds = [];
  const ledGeo = new THREE.BoxGeometry(0.03, 0.04, 0.08);
  const ledColors = [0x22c55e, 0x38bdf8, 0xf59e0b];
  for (let r = 0; r < 3; r += 1) {
    const rz = -2.2 + r * 2.2;
    const rack = new THREE.Mesh(new THREE.BoxGeometry(0.95, 2.35, 1.15), matBezel);
    rack.position.set(-5.65, 1.25, rz);
    group.add(rack);
    for (let u = 0; u < 8; u += 1) {
      const matLed = new THREE.MeshBasicMaterial({ color: ledColors[(r + u) % ledColors.length] });
      const led = new THREE.Mesh(ledGeo, matLed);
      led.position.set(-5.16, 0.45 + u * 0.23, rz - 0.34 + (u % 3) * 0.22);
      group.add(led);
      rackLeds.push({ mesh: led, phase: r * 2.1 + u * 0.9 });
    }
  }

  return { group, wallCctvScreens, scadaScreen, protocolScreen, rackLeds };
}

/** Build 8 physical 3D CCTV field cameras around the vessel & shipyard. */
function buildFieldCctvUnits() {
  const group = new THREE.Group();
  group.name = "digital_twin_cctv_units";
  const matPole = new THREE.MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.45, metalness: 0.72 });
  const matHousing = new THREE.MeshStandardMaterial({ color: 0xf1f5f9, roughness: 0.35, metalness: 0.2 });
  const matHood = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.5, metalness: 0.6 });
  const matLens = new THREE.MeshStandardMaterial({ color: 0x0ea5e9, emissive: 0x0369a1, emissiveIntensity: 0.9, roughness: 0.1, metalness: 0.8 });

  const units = CCTV_CAMERAS.map((cam) => {
    const pos = makeVec3(cam.pos);
    const target = makeVec3(cam.target);
    const root = new THREE.Group();
    root.position.copy(pos);
    root.userData = { cctvId: cam.id };

    // Ground mast if poleHeight > 0
    if (cam.poleHeight > 0) {
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.11, cam.poleHeight, 8), matPole);
      pole.position.y = -cam.poleHeight * 0.5;
      root.add(pole);
      const foot = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.14, 0.45), matHood);
      foot.position.y = -cam.poleHeight + 0.07;
      root.add(foot);
    }

    // Mounting arm + PTZ rotating head
    const head = new THREE.Group();
    const body = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.26, 0.58), matHousing);
    head.add(body);
    const visor = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.06, 0.66), matHood);
    visor.position.set(0, 0.14, 0.04);
    head.add(visor);
    const lens = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 0.14, 12), matLens);
    lens.rotation.x = Math.PI / 2;
    lens.position.set(0, -0.01, 0.31);
    head.add(lens);
    const ledMat = new THREE.MeshBasicMaterial({ color: 0xff2233 });
    const tally = new THREE.Mesh(new THREE.SphereGeometry(0.055, 8, 8), ledMat);
    tally.position.set(0.14, 0.1, 0.30);
    head.add(tally);

    // Orient head toward base target (+Z forward)
    head.lookAt(target);
    const baseQuat = head.quaternion.clone();
    root.add(head);

    // Active selection beacon ring around camera head
    const ringMat = new THREE.MeshBasicMaterial({ color: 0x00d4ff, transparent: true, opacity: 0.0, side: THREE.DoubleSide });
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.55, 0.85, 24), ringMat);
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.45;
    root.add(ring);

    group.add(root);

    // Dedicated Three.js PerspectiveCamera for live rendering
    const camera = new THREE.PerspectiveCamera(cam.fov, 16 / 9, 0.6, 5000);
    camera.position.copy(pos);
    camera.lookAt(target);

    return { cam, root, head, baseQuat, tally, ledMat, ring, ringMat, camera, basePos: pos, baseTarget: target };
  });

  return { group, units };
}

/** Build 12 physical 3D IoT sensor stations + emergency fire/smoke & gas visual effects. */
function buildFieldSensorUnits() {
  const group = new THREE.Group();
  group.name = "digital_twin_iot_sensors";
  const matMast = new THREE.MeshStandardMaterial({ color: 0xfacc15, roughness: 0.45, metalness: 0.35 });
  const matBox = new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.4, metalness: 0.25 });

  const units = IOT_SENSORS.map((sensor) => {
    const pos = makeVec3(sensor.pos);
    const root = new THREE.Group();
    root.position.copy(pos);
    root.userData = { sensorId: sensor.id };

    const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.06, 2.1, 8), matMast);
    mast.position.y = -1.05;
    root.add(mast);
    const box = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.46, 0.28), matBox);
    box.position.y = -0.35;
    root.add(box);
    const beaconMat = new THREE.MeshBasicMaterial({ color: KIND_COLOR[sensor.kind] || 0x22c55e });
    const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.22, 12, 12), beaconMat);
    beacon.position.y = 0.16;
    root.add(beacon);

    const pulseMat = new THREE.MeshBasicMaterial({
      color: KIND_COLOR[sensor.kind] || 0x22c55e,
      transparent: true,
      opacity: 0.45,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const pulseRing = new THREE.Mesh(new THREE.RingGeometry(0.6, 1.15, 24), pulseMat);
    pulseRing.rotation.x = -Math.PI / 2;
    pulseRing.position.y = 0.08;
    root.add(pulseRing);

    group.add(root);
    return { sensor, root, beacon, beaconMat, pulseRing, pulseMat, pos };
  });

  // 3D Fire & Rising Smoke Particle Plume (activated during 'fire' scenario at SNS-FR-01!)
  const fireGroup = new THREE.Group();
  fireGroup.visible = false;
  const fireAnchor = makeVec3(IOT_SENSORS.find((s) => s.id === "fr1").pos);
  fireGroup.position.copy(fireAnchor);
  const fireLight = new THREE.PointLight(0xff5511, 80, 40, 1.5);
  fireLight.position.set(0, 1.5, 0);
  fireGroup.add(fireLight);
  const flames = [];
  const smokeGeo = new THREE.SphereGeometry(0.7, 10, 8);
  for (let i = 0; i < 16; i += 1) {
    const isFlame = i < 6;
    const m = new THREE.MeshBasicMaterial({
      color: isFlame ? (i % 2 === 0 ? 0xff6b00 : 0xffcc00) : 0x2a2f36,
      transparent: true,
      opacity: isFlame ? 0.85 : 0.55,
      depthWrite: false,
    });
    const p = new THREE.Mesh(smokeGeo, m);
    fireGroup.add(p);
    flames.push({ mesh: p, isFlame, phase: i * 0.55, seedX: ((i * 73) % 10 - 5) * 0.22, seedZ: ((i * 37) % 10 - 5) * 0.22 });
  }
  group.add(fireGroup);

  // 3D Gas Hazard Dome (activated during 'gas' scenario over Cargo Hold #2!)
  const gasDome = new THREE.Mesh(
    new THREE.SphereGeometry(6.5, 24, 16, 0, Math.PI * 2, 0, Math.PI * 0.6),
    new THREE.MeshBasicMaterial({ color: 0xa855f7, transparent: true, opacity: 0.24, wireframe: false, side: THREE.DoubleSide, depthWrite: false }),
  );
  gasDome.position.copy(makeVec3(IOT_SENSORS.find((s) => s.id === "gs1").pos));
  gasDome.visible = false;
  group.add(gasDome);

  return { group, units, fireGroup, fireLight, flames, gasDome };
}

/** Apply authentic field IP-CCTV optical & OSD effects onto a 2D canvas from raw WebGL pixels. */
function compositeCctvCanvas(ctx, dstW, dstH, pixels, srcW, srcH, opts) {
  const { cam, filter, ptz, isAlarm, staticFactor, labelPrefix = "" } = opts;
  const img = ctx.createImageData(srcW, srcH);
  const out = img.data;
  const isIr = filter === "ir";
  const isThermal = filter === "thermal";
  const noiseAmp = isIr ? 18 : 8;
  let seed = Math.floor(performance.now() * 0.13) & 0xffff;
  const nextRand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return ((seed >>> 16) & 0xff) / 255 - 0.5;
  };

  for (let y = 0; y < srcH; y += 1) {
    // Flip WebGL Y-up to Canvas Y-down
    const srcRow = (srcH - 1 - y) * srcW * 4;
    const dstRow = y * srcW * 4;
    const scanDim = (y & 1) === 0 ? 0.94 : 1.0;
    const vy = (y / srcH - 0.5) * 2;
    for (let x = 0; x < srcW; x += 1) {
      const si = srcRow + x * 4;
      const di = dstRow + x * 4;
      const vx = (x / srcW - 0.5) * 2;
      const vig = Math.max(0.45, 1.0 - (vx * vx + vy * vy) * 0.26);
      const n = nextRand() * noiseAmp;
      let r = pixels[si];
      let g = pixels[si + 1];
      let b = pixels[si + 2];

      if (staticFactor > 0.01) {
        const snow = 128 + nextRand() * 240;
        r = r * (1 - staticFactor) + snow * staticFactor;
        g = g * (1 - staticFactor) + snow * staticFactor;
        b = b * (1 - staticFactor) + snow * staticFactor;
      } else if (isIr) {
        const lum = Math.min(255, (0.299 * r + 0.587 * g + 0.114 * b) * 1.18 + 14);
        r = lum * 0.24;
        g = Math.min(255, lum * 1.08);
        b = lum * 0.34;
      } else if (isThermal) {
        // Ironbow FLIR thermal false-color palette
        const l = Math.min(1, Math.max(0, (0.299 * r + 0.587 * g + 0.114 * b) / 255));
        if (l < 0.35) {
          const k = l / 0.35;
          r = 18 + k * 110;
          g = 12 + k * 24;
          b = 70 + k * 110;
        } else if (l < 0.72) {
          const k = (l - 0.35) / 0.37;
          r = 128 + k * 125;
          g = 36 + k * 118;
          b = 180 - k * 155;
        } else {
          const k = (l - 0.72) / 0.28;
          r = 255;
          g = 154 + k * 98;
          b = 25 + k * 210;
        }
      }

      const mul = vig * scanDim;
      out[di] = Math.max(0, Math.min(255, r * mul + n));
      out[di + 1] = Math.max(0, Math.min(255, g * mul + n));
      out[di + 2] = Math.max(0, Math.min(255, b * mul + n));
      out[di + 3] = 255;
    }
  }

  // Draw offscreen ImageData scaled cleanly onto destination canvas
  if (!compositeCctvCanvas._tmp) {
    compositeCctvCanvas._tmp = document.createElement("canvas");
  }
  const tmp = compositeCctvCanvas._tmp;
  if (tmp.width !== srcW || tmp.height !== srcH) {
    tmp.width = srcW;
    tmp.height = srcH;
  }
  tmp.getContext("2d").putImageData(img, 0, 0);
  ctx.drawImage(tmp, 0, 0, dstW, dstH);

  // Authentic Industrial Field CCTV OSD overlay
  const compact = dstW < 340;
  const fs = compact ? 10 : 12;
  ctx.font = `bold ${fs}px "JetBrains Mono", monospace`;

  // Top translucent OSD bar
  ctx.fillStyle = "rgba(4, 10, 18, 0.62)";
  ctx.fillRect(0, 0, dstW, compact ? 20 : 26);

  // Blinking REC dot
  const blink = Math.floor(performance.now() / 550) % 2 === 0;
  if (blink) {
    ctx.fillStyle = "#ef4444";
    ctx.beginPath();
    ctx.arc(compact ? 10 : 14, compact ? 10 : 13, compact ? 3.5 : 4.5, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.fillStyle = "#f8fafc";
  ctx.fillText(`${labelPrefix}${cam.code} · ${cam.label}`, compact ? 19 : 26, compact ? 14 : 17);

  ctx.textAlign = "right";
  ctx.fillStyle = isIr ? "#4ade80" : isThermal ? "#fb923c" : "#38bdf8";
  const tag = isIr ? "IR-NIGHT" : isThermal ? "THERMAL" : "LIVE 1080P";
  ctx.fillText(compact ? tag : `${tag} · 25FPS · ${cam.bitrate}`, dstW - 8, compact ? 14 : 17);
  ctx.textAlign = "left";

  // Corner reticle framing brackets
  ctx.strokeStyle = isAlarm ? "rgba(239, 68, 68, 0.85)" : "rgba(56, 189, 248, 0.45)";
  ctx.lineWidth = compact ? 1.5 : 2;
  const pad = compact ? 8 : 14;
  const len = compact ? 10 : 18;
  const topY = compact ? 24 : 32;
  const botY = dstH - (compact ? 22 : 28);
  const corners = [
    [pad, topY, 1, 1],
    [dstW - pad, topY, -1, 1],
    [pad, botY, 1, -1],
    [dstW - pad, botY, -1, -1],
  ];
  for (const [cx, cy, dx, dy] of corners) {
    ctx.beginPath();
    ctx.moveTo(cx, cy + dy * len);
    ctx.lineTo(cx, cy);
    ctx.lineTo(cx + dx * len, cy);
    ctx.stroke();
  }
  // Center crosshair
  const mx = dstW * 0.5;
  const my = dstH * 0.5;
  ctx.strokeStyle = "rgba(255, 255, 255, 0.28)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(mx - 10, my);
  ctx.lineTo(mx + 10, my);
  ctx.moveTo(mx, my - 10);
  ctx.lineTo(mx, my + 10);
  ctx.stroke();

  // Bottom timestamp & PTZ telemetry bar
  ctx.fillStyle = "rgba(4, 10, 18, 0.65)";
  ctx.fillRect(0, dstH - (compact ? 18 : 24), dstW, compact ? 18 : 24);
  ctx.fillStyle = "#e2e8f0";
  ctx.font = `${compact ? 9 : 11}px "JetBrains Mono", monospace`;
  ctx.fillText(formatMasbateTime(), 8, dstH - (compact ? 5 : 8));
  if (!compact && ptz) {
    ctx.textAlign = "right";
    ctx.fillStyle = "#94a3b8";
    ctx.fillText(
      `PAN ${ptz.pan >= 0 ? "+" : ""}${ptz.pan.toFixed(1)}°  TILT ${ptz.tilt >= 0 ? "+" : ""}${ptz.tilt.toFixed(1)}°  ZOOM ${ptz.zoom.toFixed(1)}x`,
      dstW - 8,
      dstH - 8,
    );
    ctx.textAlign = "left";
  }

  if (staticFactor > 0.15) {
    ctx.fillStyle = "rgba(0, 0, 0, 0.55)";
    ctx.fillRect(dstW * 0.25, dstH * 0.42, dstW * 0.5, 28);
    ctx.fillStyle = "#38bdf8";
    ctx.font = "bold 12px monospace";
    ctx.textAlign = "center";
    ctx.fillText("SIGNAL SYNC · RTSP CONNECTING...", dstW * 0.5, dstH * 0.42 + 18);
    ctx.textAlign = "left";
  }

  if (isAlarm && blink) {
    ctx.strokeStyle = "#ef4444";
    ctx.lineWidth = 4;
    ctx.strokeRect(2, 2, dstW - 4, dstH - 4);
  }
}

export function createShipyardDigitalTwin(scene, renderer) {
  const root = new THREE.Group();
  root.name = "masbate_digital_twin_root";

  const controlRoom = buildControlRoom3D();
  const cctv = buildFieldCctvUnits();
  const sensors = buildFieldSensorUnits();
  root.add(controlRoom.group, cctv.group, sensors.group);
  scene.add(root);

  // Offscreen render targets for real-time CCTV rendering (zero layout flicker)
  const rtW = 320;
  const rtH = 180;
  const rt = new THREE.WebGLRenderTarget(rtW, rtH, {
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    format: THREE.RGBAFormat,
  });
  const pixelBuf = new Uint8Array(rtW * rtH * 4);

  let monitorCanvas = null;
  let config = {
    enabled: true,
    mode: "pip", // 'pip' | 'quad' | 'full'
    activeCamId: "cam1",
    filter: "color", // 'color' | 'ir' | 'thermal'
    ptz: { pan: 0, tilt: 0, zoom: 1.0 },
    patrol: false,
    scenario: "normal",
  };
  let staticUntil = 0;
  let lastMonitorMs = 0;
  let lastScadaMs = 0;
  let wallRotateIdx = 0;
  let latestTelemetry = computeLiveTelemetry(0, "normal");

  const tmpDir = new THREE.Vector3();
  const tmpEuler = new THREE.Euler(0, 0, 0, "YXZ");
  const tmpQuat = new THREE.Quaternion();

  function updateCameraTransform(unit, ptzState, patrolPhase) {
    const panDeg = (ptzState?.pan || 0) + patrolPhase;
    const tiltDeg = ptzState?.tilt || 0;
    const zoom = Math.max(1.0, Math.min(4.0, ptzState?.zoom || 1.0));
    unit.camera.fov = unit.cam.fov / zoom;
    unit.camera.updateProjectionMatrix();

    // Base orientation looking at target, then apply remote PTZ yaw & pitch!
    unit.camera.position.copy(unit.basePos);
    unit.camera.lookAt(unit.baseTarget);
    tmpEuler.set(THREE.MathUtils.degToRad(tiltDeg), THREE.MathUtils.degToRad(-panDeg), 0, "YXZ");
    tmpQuat.setFromEuler(tmpEuler);
    unit.camera.quaternion.multiply(tmpQuat);

    // Rotate physical 3D CCTV housing head to match!
    unit.head.quaternion.copy(unit.baseQuat).multiply(tmpQuat);
  }

  function renderCamToPixels(unit) {
    // Hide the camera's own housing mesh during its own render so it never blocks its lens!
    const prevVis = unit.root.visible;
    unit.root.visible = false;
    const prevTarget = renderer.getRenderTarget();
    const prevShadow = renderer.shadowMap.enabled;
    // Slightly lighter shadow pass for fast 20 FPS multi-camera CCTV feeds
    renderer.setRenderTarget(rt);
    renderer.render(scene, unit.camera);
    renderer.readRenderTargetPixels(rt, 0, 0, rtW, rtH, pixelBuf);
    renderer.setRenderTarget(prevTarget);
    renderer.shadowMap.enabled = prevShadow;
    unit.root.visible = prevVis;
  }

  function tick(elapsedSec, mainCamera) {
    const nowMs = performance.now();
    const patrolPhase = config.patrol ? Math.sin(elapsedSec * 0.55) * 24.0 : 0.0;

    // 1) Update blinking CCTV tally LEDs, selection rings & remote PTZ heads
    const blinkOn = Math.floor(elapsedSec * 2.2) % 2 === 0;
    for (const unit of cctv.units) {
      const isActive = unit.cam.id === config.activeCamId;
      unit.ledMat.color.setHex(isActive ? 0x00d4ff : blinkOn ? 0xff2233 : 0x551118);
      unit.ringMat.opacity = isActive ? 0.55 + 0.3 * Math.sin(elapsedSec * 4.5) : 0.0;
      const s = 1.0 + 0.12 * Math.sin(elapsedSec * 4.5);
      unit.ring.scale.set(s, s, 1);
      if (isActive) {
        updateCameraTransform(unit, config.ptz, patrolPhase);
      } else {
        updateCameraTransform(unit, { pan: 0, tilt: 0, zoom: 1 }, 0);
      }
    }

    // 2) Update server rack LEDs inside Control Room
    for (const rl of controlRoom.rackLeds) {
      rl.mesh.visible = Math.sin(elapsedSec * 6.0 + rl.phase) > -0.3;
    }

    // 3) Update live telemetry & 3D sensor beacons / emergency effects at ~4 Hz
    if (nowMs - lastScadaMs > 250) {
      lastScadaMs = nowMs;
      latestTelemetry = computeLiveTelemetry(elapsedSec, config.scenario);
      drawScadaScreen(controlRoom.scadaScreen.ctx, 640, 480, latestTelemetry, elapsedSec);
      controlRoom.scadaScreen.tex.needsUpdate = true;
      drawProtocolScreen(controlRoom.protocolScreen.ctx, 420, 420, latestTelemetry, elapsedSec);
      controlRoom.protocolScreen.tex.needsUpdate = true;
    }

    // Animate sensor beacons & emergency particles smoothly every frame
    const byId = Object.fromEntries(latestTelemetry.sensors.map((s) => [s.id, s]));
    for (const su of sensors.units) {
      const st = byId[su.sensor.id]?.status || "normal";
      const isAlarm = st === "alarm";
      const isWarn = st === "warn";
      const col = isAlarm ? (blinkOn ? 0xff1e27 : 0x7f1d1d) : isWarn ? 0xf59e0b : KIND_COLOR[su.sensor.kind] || 0x22c55e;
      su.beaconMat.color.setHex(col);
      su.pulseMat.color.setHex(isAlarm ? 0xff2233 : isWarn ? 0xf59e0b : KIND_COLOR[su.sensor.kind] || 0x22c55e);
      const wave = (elapsedSec * (isAlarm ? 2.4 : 0.9) + su.pos.x * 0.05) % 1.0;
      const sc = 0.7 + wave * (isAlarm ? 4.2 : 1.5);
      su.pulseRing.scale.set(sc, sc, 1);
      su.pulseMat.opacity = (1.0 - wave) * (isAlarm ? 0.9 : 0.4);
    }

    // Emergency 3D Fire & Smoke Plume
    const isFire = config.scenario === "fire";
    sensors.fireGroup.visible = isFire;
    if (isFire) {
      sensors.fireLight.intensity = 65 + Math.sin(elapsedSec * 19.0) * 25;
      for (const p of sensors.flames) {
        const life = (elapsedSec * (p.isFlame ? 1.8 : 0.65) + p.phase) % 1.0;
        if (p.isFlame) {
          p.mesh.position.set(p.seedX * 0.7, 0.3 + life * 3.2, p.seedZ * 0.7);
          const sc = 1.15 * (1.0 - life * 0.65);
          p.mesh.scale.set(sc, sc * 1.6, sc);
        } else {
          p.mesh.position.set(p.seedX * (1 + life * 4.2) + life * 2.8, 2.2 + life * 16.0, p.seedZ * (1 + life * 3.5));
          const sc = 1.1 + life * 3.6;
          p.mesh.scale.setScalar(sc);
          p.mesh.material.opacity = (1.0 - life) * 0.55;
        }
      }
    }

    // Emergency 3D Gas Hazard Dome
    const isGas = config.scenario === "gas";
    sensors.gasDome.visible = isGas;
    if (isGas) {
      const gs = 0.9 + 0.14 * Math.sin(elapsedSec * 3.5);
      sensors.gasDome.scale.setScalar(gs);
    }

    // 4) Render real-time live CCTV monitor feed(s) & 3D Control Room Video Wall screens (~15 FPS)
    const camInControlRoom = mainCamera && mainCamera.position.distanceTo(controlRoom.group.position) < 28;
    const needMonitor = Boolean(config.enabled && monitorCanvas);
    const intervalMs = config.mode === "quad" ? 110 : 65;
    if ((needMonitor || camInControlRoom) && nowMs - lastMonitorMs >= intervalMs) {
      lastMonitorMs = nowMs;
      const staticFactor = nowMs < staticUntil ? Math.min(1, (staticUntil - nowMs) / 180) : 0;
      const isAlarm = latestTelemetry.kpis.alarms > 0;

      // Render onto external HUD CCTV Monitor canvas (PiP, 4-CH Quad, or Full-Monitor)
      if (needMonitor) {
        const ctx = monitorCanvas.getContext("2d");
        const cw = monitorCanvas.width;
        const ch = monitorCanvas.height;
        if (config.mode === "quad") {
          const activeIdx = Math.max(0, cctv.units.findIndex((u) => u.cam.id === config.activeCamId));
          const quadIndices = [activeIdx, (activeIdx + 1) % 8, (activeIdx + 2) % 8, (activeIdx + 3) % 8];
          const hw = Math.floor(cw / 2);
          const hh = Math.floor(ch / 2);
          quadIndices.forEach((uIdx, qi) => {
            const unit = cctv.units[uIdx];
            renderCamToPixels(unit);
            ctx.save();
            ctx.translate((qi % 2) * hw, Math.floor(qi / 2) * hh);
            compositeCctvCanvas(ctx, hw, hh, pixelBuf, rtW, rtH, {
              cam: unit.cam,
              filter: config.filter,
              ptz: uIdx === activeIdx ? config.ptz : null,
              isAlarm: isAlarm && unit.cam.id === latestTelemetry.scenario.camId,
              staticFactor: qi === 0 ? staticFactor : 0,
              labelPrefix: `CH${qi + 1} `,
            });
            ctx.restore();
          });
          ctx.strokeStyle = "#1e293b";
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(hw, 0);
          ctx.lineTo(hw, ch);
          ctx.moveTo(0, hh);
          ctx.lineTo(cw, hh);
          ctx.stroke();
        } else {
          const unit = cctv.units.find((u) => u.cam.id === config.activeCamId) || cctv.units[0];
          renderCamToPixels(unit);
          compositeCctvCanvas(ctx, cw, ch, pixelBuf, rtW, rtH, {
            cam: unit.cam,
            filter: config.filter,
            ptz: {
              pan: config.ptz.pan + patrolPhase,
              tilt: config.ptz.tilt,
              zoom: config.ptz.zoom,
            },
            isAlarm: isAlarm && unit.cam.id === latestTelemetry.scenario.camId,
            staticFactor,
          });
        }
      }

      // Update 1 of the 4 live CCTV Video Wall screens inside the 3D Control Room per tick (round-robin -> zero stutter!)
      if (camInControlRoom && controlRoom.wallCctvScreens.length > 0) {
        const ws = controlRoom.wallCctvScreens[wallRotateIdx % controlRoom.wallCctvScreens.length];
        wallRotateIdx += 1;
        const unit = cctv.units[ws.camIdx];
        renderCamToPixels(unit);
        compositeCctvCanvas(ws.ctx, 320, 180, pixelBuf, rtW, rtH, {
          cam: unit.cam,
          filter: config.filter,
          ptz: null,
          isAlarm: isAlarm && unit.cam.id === latestTelemetry.scenario.camId,
          staticFactor: 0,
        });
        ws.tex.needsUpdate = true;
      }
    }
  }

  return {
    root,
    setConfig(partial) {
      const camChanged = partial.activeCamId && partial.activeCamId !== config.activeCamId;
      config = {
        ...config,
        ...partial,
        ptz: partial.ptz ? { ...config.ptz, ...partial.ptz } : config.ptz,
      };
      if (camChanged) {
        staticUntil = performance.now() + 185;
      }
    },
    attachMonitorCanvas(el) {
      monitorCanvas = el;
    },
    setOverlaysVisible({ cctv: showCctv = true, sensors: showSensors = true } = {}) {
      cctv.group.visible = showCctv;
      sensors.group.visible = showSensors;
    },
    getCameraWorldPose(camId) {
      const unit = cctv.units.find((u) => u.cam.id === camId);
      if (!unit) return null;
      tmpDir.subVectors(unit.baseTarget, unit.basePos).normalize();
      const pos = unit.basePos.clone().addScaledVector(tmpDir, -4.5).add(new THREE.Vector3(0, 2.2, 0));
      return { pos, target: unit.baseTarget.clone(), lens: 28 };
    },
    getSensorWorldPose(sensorId) {
      const su = sensors.units.find((u) => u.sensor.id === sensorId);
      if (!su) return null;
      const pos = su.pos.clone().add(new THREE.Vector3(14, 9, 16));
      return { pos, target: su.pos.clone(), lens: 32 };
    },
    tick,
    dispose() {
      rt.dispose();
      controlRoom.scadaScreen.tex.dispose();
      controlRoom.protocolScreen.tex.dispose();
      controlRoom.wallCctvScreens.forEach((s) => s.tex.dispose());
    },
  };
}
