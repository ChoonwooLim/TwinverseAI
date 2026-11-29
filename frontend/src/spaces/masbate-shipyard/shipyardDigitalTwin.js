/**
 * Masbate Shipyard 3D Digital Twin subsystem (lazily loaded inside shipyardWorld.js):
 *   1. 8 physical 3D field CCTV camera masts/PTZ domes with live rotating heads & blinking red tally LEDs
 *   2. 12 physical 3D industrial IoT sensor stations (Temp/Humid, Fire, Gas, Dock Pump, Wind, Power, Marine)
 *      with real-time status beacons + emergency fire/smoke particles & gas hazard pulse ring
 *   3. Elevated 3D Executive Integrated Control Room (통합 관제 상황실 — FIG. 9-1 Concept Architecture):
 *      - Seamless curved panoramic 2048x896 live LED video wall (Ship wireframe + KPI gauges | Live HD 3D
 *        dry-dock CCTV feed with hull repair-zone HUD + glowing cyan telemetry waveform | CPM Critical Path
 *        Gantt + Cost Variance chart + Work Package Donut + Crane Occupancy timeline)
 *      - Iconic warm-gold circular ceiling halo light, recessed amber architectural cove lighting,
 *        floor-to-ceiling flanking panoramic mullioned shipyard windows looking out onto the real 3D dock
 *      - Sweeping curved brushed-titanium command console desk with dual angled live glass touch-tablets,
 *        desk props (potted tropical plant, stainless tumbler, leather binder, pen cup), ergonomic
 *        executive chairs, seated shipyard engineers, flanking auxiliary live CCTV screens & 42U server racks
 *   4. Crisp 4x MSAA HD field CCTV renderer (1280x720 Full / 1280x720 4-CH Quad / 640x360 PiP) with
 *      razor-sharp daylight optical feed, IR Night Vision, FLIR Thermal, smooth PTZ/patrol & live PHT OSD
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
  tex.anisotropy = 8;
  return { canvas, ctx, tex };
}

/** Build an inward-facing curved cylinder arc centered at (cx, cz), sweeping [-halfArc, +halfArc] around +X. */
function createCurvedArcGeometry(cx, cz, radius, yMin, yMax, halfArcRad, segs = 64) {
  const positions = [];
  const normals = [];
  const uvs = [];
  const indices = [];

  for (let i = 0; i <= segs; i += 1) {
    const u = i / segs;
    const a = -halfArcRad + u * halfArcRad * 2;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const x = cx + radius * ca;
    const z = cz + radius * sa;
    // Bottom vertex (v = 0)
    positions.push(x, yMin, z);
    normals.push(-ca, 0, -sa);
    uvs.push(u, 0);
    // Top vertex (v = 1)
    positions.push(x, yMax, z);
    normals.push(-ca, 0, -sa);
    uvs.push(u, 1);
  }

  for (let i = 0; i < segs; i += 1) {
    const b0 = i * 2;
    const t0 = b0 + 1;
    const b1 = b0 + 2;
    const t1 = b0 + 3;
    indices.push(b0, b1, t1, b0, t1, t0);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute("normal", new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return geo;
}

/** Build a smooth curved 3D architectural band (solid arc slab with top, bottom, inner, outer & end caps). */
function createCurvedBandGeometry(cx, cz, rInner, rOuter, yMin, yMax, halfArcRad, segs = 56) {
  const shape = new THREE.Shape();
  for (let i = 0; i <= segs; i += 1) {
    const a = -halfArcRad + (i / segs) * halfArcRad * 2;
    const x = cx + rOuter * Math.cos(a);
    const y = -(cz + rOuter * Math.sin(a));
    if (i === 0) shape.moveTo(x, y);
    else shape.lineTo(x, y);
  }
  for (let i = segs; i >= 0; i -= 1) {
    const a = -halfArcRad + (i / segs) * halfArcRad * 2;
    const x = cx + rInner * Math.cos(a);
    const y = -(cz + rInner * Math.sin(a));
    shape.lineTo(x, y);
  }
  shape.closePath();

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: yMax - yMin,
    bevelEnabled: true,
    bevelThickness: Math.min(0.012, (yMax - yMin) * 0.2),
    bevelSize: 0.012,
    bevelSegments: 2,
    curveSegments: 1,
  });
  // Rotate ExtrudeGeometry from XY+Z into XZ+Y cleanly
  geo.rotateX(-Math.PI / 2);
  geo.translate(0, yMin, 0);
  geo.computeVertexNormals();
  return geo;
}

function drawRoundedRect(ctx, x, y, w, h, r) {
  const rr = Math.min(r, w * 0.5, h * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

function drawGlowPanel(ctx, x, y, w, h, radius = 14, borderColor = "rgba(56, 189, 248, 0.55)") {
  drawRoundedRect(ctx, x, y, w, h, radius);
  ctx.fillStyle = "rgba(7, 19, 34, 0.86)";
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = borderColor;
  ctx.stroke();
}

function drawDonutChart(ctx, cx, cy, rOuter, rInner, segments) {
  let start = -Math.PI * 0.5;
  for (const seg of segments) {
    const end = start + seg.frac * Math.PI * 2;
    ctx.beginPath();
    ctx.arc(cx, cy, rOuter, start + 0.03, end - 0.03);
    ctx.arc(cx, cy, rInner, end - 0.03, start + 0.03, true);
    ctx.closePath();
    ctx.fillStyle = seg.color;
    ctx.fill();
    start = end;
  }
  // Subtle inner cyan ring
  ctx.beginPath();
  ctx.arc(cx, cy, rInner - 5, 0, Math.PI * 2);
  ctx.strokeStyle = "rgba(56, 189, 248, 0.25)";
  ctx.lineWidth = 1.5;
  ctx.stroke();
}

/** Draw sleek vector bulk-carrier silhouette (wireframe or repair-zone colored). */
function drawVesselDiagram(ctx, x, y, w, h, coloredZones = false) {
  ctx.save();
  ctx.translate(x, y);

  // Hull profile coordinates normalized to (w, h)
  const hull = [
    [0.05, 0.42],
    [0.14, 0.40],
    [0.74, 0.40],
    [0.78, 0.28],
    [0.90, 0.28],
    [0.95, 0.42],
    [0.92, 0.78],
    [0.84, 0.86],
    [0.14, 0.86],
    [0.05, 0.68],
    [0.03, 0.54],
  ];

  if (coloredZones) {
    // Clip to hull interior and paint color-coded repair zones (green / amber / crimson)
    ctx.save();
    ctx.beginPath();
    hull.forEach(([px, py], idx) => {
      if (idx === 0) ctx.moveTo(px * w, py * h);
      else ctx.lineTo(px * w, py * h);
    });
    ctx.closePath();
    ctx.clip();

    const blocks = [
      { bx: 0.02, by: 0.38, bw: 0.28, bh: 0.24, col: "rgba(34, 197, 94, 0.78)" },
      { bx: 0.30, by: 0.38, bw: 0.30, bh: 0.24, col: "rgba(52, 211, 153, 0.76)" },
      { bx: 0.60, by: 0.38, bw: 0.36, bh: 0.24, col: "rgba(250, 204, 21, 0.76)" },
      { bx: 0.02, by: 0.62, bw: 0.34, bh: 0.26, col: "rgba(239, 68, 68, 0.82)" },
      { bx: 0.36, by: 0.62, bw: 0.32, bh: 0.26, col: "rgba(245, 158, 11, 0.80)" },
      { bx: 0.68, by: 0.62, bw: 0.28, bh: 0.26, col: "rgba(34, 197, 94, 0.72)" },
    ];
    for (const b of blocks) {
      ctx.fillStyle = b.col;
      ctx.fillRect(b.bx * w, b.by * h, b.bw * w, b.bh * h);
      ctx.strokeStyle = "rgba(186, 230, 253, 0.45)";
      ctx.lineWidth = 1;
      ctx.strokeRect(b.bx * w, b.by * h, b.bw * w, b.bh * h);
    }
    ctx.restore();
  }

  // Crisp glowing cyan hull wireframe outline
  ctx.beginPath();
  hull.forEach(([px, py], idx) => {
    if (idx === 0) ctx.moveTo(px * w, py * h);
    else ctx.lineTo(px * w, py * h);
  });
  ctx.closePath();
  ctx.strokeStyle = "#38bdf8";
  ctx.lineWidth = 2.2;
  ctx.stroke();

  // Superstructure bridge decks & funnel
  ctx.strokeStyle = "#7dd3fc";
  ctx.lineWidth = 1.6;
  ctx.strokeRect(w * 0.75, h * 0.16, w * 0.13, h * 0.12);
  ctx.strokeRect(w * 0.78, h * 0.08, w * 0.07, h * 0.08);
  // Cargo hatches & frame ribs
  for (let i = 0; i < 4; i += 1) {
    ctx.strokeRect(w * (0.18 + i * 0.135), h * 0.34, w * 0.105, h * 0.06);
  }
  // Structural waterline & vertical frame ribs
  ctx.strokeStyle = "rgba(56, 189, 248, 0.38)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(w * 0.06, h * 0.62);
  ctx.lineTo(w * 0.92, h * 0.62);
  for (let r = 1; r <= 7; r += 1) {
    const rx = w * (0.12 + r * 0.1);
    ctx.moveTo(rx, h * 0.40);
    ctx.lineTo(rx, h * 0.85);
  }
  ctx.stroke();

  ctx.restore();
}

/**
 * Draw the massive 2048x896 FIG. 9-1 Curved Panoramic Operations Twin Wall:
 *   - Left: Vessel wireframe, overall completion donut, 5 icon-labeled progress gauges
 *   - Center: LIVE HD 3D shipyard CCTV feed with subtle hull repair-zone HUD + bottom animated waveform
 *   - Right: CPM Critical Path Gantt network, Cost Variance bars, Resource Donut, Crane Occupancy timeline
 */
function drawPanoramicTwinWall(ctx, w, h, snap, tSec, liveFeedCanvas, liveCam) {
  const isAlarm = snap.kpis.alarms > 0;

  // Deep luminous command-bridge backdrop gradient
  const bg = ctx.createLinearGradient(0, 0, w, h);
  bg.addColorStop(0, "#040d1a");
  bg.addColorStop(0.5, "#061528");
  bg.addColorStop(1, "#040c18");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  // Outer glowing perimeter frame (signature cyan rim of FIG. 9-1)
  drawRoundedRect(ctx, 10, 10, w - 20, h - 20, 18);
  ctx.strokeStyle = isAlarm ? "rgba(239, 68, 68, 0.85)" : "rgba(56, 189, 248, 0.72)";
  ctx.lineWidth = 3;
  ctx.stroke();

  // ═══════════════════════════════════════════════════════════
  // 1) LEFT COLUMN: Vessel Blueprint + Donut + 5 Icon KPI Bars
  // ═══════════════════════════════════════════════════════════
  const lx = 26;
  const lw = 398;
  drawGlowPanel(ctx, lx, 24, lw, 720, 14, "rgba(56, 189, 248, 0.45)");

  // Top vessel wireframe box
  drawRoundedRect(ctx, lx + 16, 40, lw - 32, 120, 10);
  ctx.fillStyle = "rgba(10, 32, 56, 0.72)";
  ctx.fill();
  ctx.strokeStyle = "rgba(56, 189, 248, 0.35)";
  ctx.lineWidth = 1.5;
  ctx.stroke();
  drawVesselDiagram(ctx, lx + 28, 46, lw - 56, 92, false);
  ctx.fillStyle = "#7dd3fc";
  ctx.font = 'bold 13px "JetBrains Mono", monospace';
  ctx.fillText("MV MASBATE TRADER · DRY DOCK #1", lx + 28, 150);

  // Donut KPI section
  drawDonutChart(ctx, lx + 114, 244, 62, 38, [
    { frac: 0.56, color: "#00e5ff" },
    { frac: 0.24, color: "#f59e0b" },
    { frac: 0.12, color: "#38bdf8" },
    { frac: 0.08, color: "#22c55e" },
  ]);
  ctx.fillStyle = "#f8fafc";
  ctx.font = 'bold 24px "JetBrains Mono", monospace';
  ctx.textAlign = "center";
  ctx.fillText("78%", lx + 114, 252);
  ctx.textAlign = "left";

  // Right-of-donut legend pills
  const legendItems = [
    ["선체 도장·수리", "78%", "#00e5ff"],
    ["강재 블록 교체", "64%", "#f59e0b"],
    ["안전·품질 준수", "98%", "#22c55e"],
    ["전력 부하", snap.kpis.powerKw, "#38bdf8"],
  ];
  legendItems.forEach(([label, val, col], idx) => {
    const ry = 198 + idx * 28;
    ctx.fillStyle = col;
    ctx.beginPath();
    ctx.arc(lx + 200, ry - 4, 5, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#cbd5e1";
    ctx.font = '13px "Noto Sans KR", sans-serif';
    ctx.fillText(label, lx + 214, ry);
    ctx.fillStyle = col;
    ctx.font = 'bold 13px "JetBrains Mono", monospace';
    ctx.textAlign = "right";
    ctx.fillText(val, lx + lw - 20, ry);
    ctx.textAlign = "left";
  });

  // Divider
  ctx.strokeStyle = "rgba(56, 189, 248, 0.25)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(lx + 18, 332);
  ctx.lineTo(lx + lw - 18, 332);
  ctx.stroke();

  // 5 Icon-Paired Horizontal Progress Gauges (matching FIG. 9-1 left column!)
  const kpiRows = [
    { icon: "⚙", label: "선체·기관 수리", val: 0.82, txt: "82%", col: "#00e5ff" },
    { icon: "⛨", label: "현장 안전·가스", val: snap.scenario.id === "gas" ? 0.38 : 0.96, txt: snap.kpis.oxygen, col: snap.scenario.id === "gas" ? "#ef4444" : "#22d3ee" },
    { icon: "⛨", label: "크레인 점유율", val: 0.74, txt: "74%", col: "#38bdf8" },
    { icon: "⚡", label: "용접·화기 관제", val: snap.scenario.id === "fire" ? 0.95 : 0.68, txt: snap.kpis.fireState, col: snap.scenario.id === "fire" ? "#ef4444" : "#f59e0b" },
    { icon: "◈", label: "투입 작업 인력", val: 0.89, txt: "148명", col: "#34d399" },
  ];
  kpiRows.forEach((row, idx) => {
    const ry = 368 + idx * 72;
    // Icon badge
    drawRoundedRect(ctx, lx + 20, ry - 18, 42, 42, 8);
    ctx.fillStyle = "rgba(14, 42, 72, 0.85)";
    ctx.fill();
    ctx.strokeStyle = "rgba(56, 189, 248, 0.45)";
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.fillStyle = row.col;
    ctx.font = 'bold 20px "Segoe UI Symbol", sans-serif';
    ctx.textAlign = "center";
    ctx.fillText(row.icon, lx + 41, ry + 10);
    ctx.textAlign = "left";

    // Label + metric
    ctx.fillStyle = "#e2e8f0";
    ctx.font = 'bold 14px "Noto Sans KR", sans-serif';
    ctx.fillText(row.label, lx + 74, ry - 2);
    ctx.fillStyle = row.col;
    ctx.font = 'bold 14px "JetBrains Mono", monospace';
    ctx.textAlign = "right";
    ctx.fillText(row.txt, lx + lw - 22, ry - 2);
    ctx.textAlign = "left";

    // Rounded capsule progress track
    const barX = lx + 74;
    const barW = lw - 96;
    drawRoundedRect(ctx, barX, ry + 10, barW, 14, 7);
    ctx.fillStyle = "#0d2238";
    ctx.fill();
    const animRatio = Math.max(0.08, Math.min(1, row.val + Math.sin(tSec * 1.1 + idx) * 0.015));
    drawRoundedRect(ctx, barX, ry + 10, barW * animRatio, 14, 7);
    const g = ctx.createLinearGradient(barX, 0, barX + barW, 0);
    g.addColorStop(0, row.col);
    g.addColorStop(1, "#bae6fd");
    ctx.fillStyle = g;
    ctx.fill();
  });

  // ═══════════════════════════════════════════════════════════
  // 2) CENTER HERO VIEWPORT: LIVE HD 3D DRY DOCK FEED + AR HUD
  // ═══════════════════════════════════════════════════════════
  const cx = 442;
  const cy = 24;
  const cw = 944;
  const ch = 720;

  ctx.save();
  drawRoundedRect(ctx, cx, cy, cw, ch, 12);
  ctx.clip();

  if (liveFeedCanvas && liveFeedCanvas.width > 0) {
    // Aspect-fill crisp live HD WebGL feed into center hero screen
    const srcAspect = liveFeedCanvas.width / liveFeedCanvas.height;
    const dstAspect = cw / ch;
    let dw = cw;
    let dh = ch;
    let dx = cx;
    let dy = cy;
    if (srcAspect > dstAspect) {
      dw = ch * srcAspect;
      dx = cx - (dw - cw) * 0.5;
    } else {
      dh = cw / srcAspect;
      dy = cy - (dh - ch) * 0.5;
    }
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(liveFeedCanvas, dx, dy, dw, dh);
  } else {
    ctx.fillStyle = "#081728";
    ctx.fillRect(cx, cy, cw, ch);
  }

  // Subtle top & bottom gradient scrims for crisp readable AR telemetry badges
  const topGrad = ctx.createLinearGradient(0, cy, 0, cy + 84);
  topGrad.addColorStop(0, "rgba(4, 12, 24, 0.82)");
  topGrad.addColorStop(1, "rgba(4, 12, 24, 0.0)");
  ctx.fillStyle = topGrad;
  ctx.fillRect(cx, cy, cw, 84);

  const botGrad = ctx.createLinearGradient(0, cy + ch - 94, 0, cy + ch);
  botGrad.addColorStop(0, "rgba(4, 12, 24, 0.0)");
  botGrad.addColorStop(1, "rgba(4, 12, 24, 0.88)");
  ctx.fillStyle = botGrad;
  ctx.fillRect(cx, cy + ch - 94, cw, 94);

  // Top live feed status bar
  const blink = Math.floor(tSec * 2.2) % 2 === 0;
  if (blink) {
    ctx.fillStyle = "#ef4444";
    ctx.beginPath();
    ctx.arc(cx + 26, cy + 28, 6, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.fillStyle = "#f8fafc";
  ctx.font = 'bold 18px "JetBrains Mono", "Noto Sans KR", sans-serif';
  const camTitle = liveCam ? `${liveCam.code} · ${liveCam.label} · LIVE 3D REPAIR TWIN` : "DRY DOCK #1 · LIVE 3D REPAIR TWIN";
  ctx.fillText(camTitle, cx + 42, cy + 34);

  ctx.textAlign = "right";
  ctx.fillStyle = isAlarm ? "#fca5a5" : "#38bdf8";
  ctx.font = 'bold 16px "JetBrains Mono", monospace';
  ctx.fillText(`${formatMasbateTime()} · 4x MSAA HD`, cx + cw - 20, cy + 34);
  ctx.textAlign = "left";

  // Bottom hull repair-zone telemetry pills (green / amber / red — echoing FIG. 9-1 hull zones!)
  const zonePills = [
    { label: "ZONE-A 상갑판 도장", pct: "94% 완료", col: "#22c55e" },
    { label: "ZONE-B 외판 강재교체", pct: "68% 진행", col: "#f59e0b" },
    { label: "ZONE-C 선저·밸러스트 용접", pct: "42% 집중관리", col: "#ef4444" },
    { label: "풍속 · 기온", pct: `${snap.kpis.windSpeed} · ${snap.kpis.avgTemp}`, col: "#38bdf8" },
  ];
  const pillW = (cw - 48 - 3 * 12) / 4;
  zonePills.forEach((zp, idx) => {
    const px = cx + 24 + idx * (pillW + 12);
    const py = cy + ch - 72;
    drawRoundedRect(ctx, px, py, pillW, 54, 8);
    ctx.fillStyle = "rgba(6, 18, 34, 0.84)";
    ctx.fill();
    ctx.strokeStyle = zp.col;
    ctx.lineWidth = 1.8;
    ctx.stroke();
    ctx.fillStyle = "#cbd5e1";
    ctx.font = '12px "Noto Sans KR", sans-serif';
    ctx.fillText(zp.label, px + 12, py + 21);
    ctx.fillStyle = zp.col;
    ctx.font = 'bold 16px "JetBrains Mono", "Noto Sans KR", sans-serif';
    ctx.fillText(zp.pct, px + 12, py + 43);
  });

  ctx.restore();

  // Crisp glowing border around center hero viewport
  drawRoundedRect(ctx, cx, cy, cw, ch, 12);
  ctx.strokeStyle = isAlarm ? "#ef4444" : "rgba(56, 189, 248, 0.75)";
  ctx.lineWidth = 2.5;
  ctx.stroke();

  // ═══════════════════════════════════════════════════════════
  // 3) RIGHT COLUMN: CPM Gantt + Cost Variance + Donut + Cranes
  // ═══════════════════════════════════════════════════════════
  const rx = 1404;
  const rw = w - rx - 26;

  // 3A. Top: CPM Critical Path Gantt Schedule
  drawGlowPanel(ctx, rx, 24, rw, 286, 14, "rgba(56, 189, 248, 0.45)");
  ctx.fillStyle = "#38bdf8";
  ctx.font = 'bold 15px "JetBrains Mono", "Noto Sans KR", sans-serif';
  ctx.fillText("CPM 공정 스케줄 · CRITICAL PATH NETWORK", rx + 18, 52);

  // Subtle vertical schedule grid + TODAY marker
  const gx = rx + 122;
  const gw = rw - 144;
  ctx.strokeStyle = "rgba(56, 189, 248, 0.14)";
  ctx.lineWidth = 1;
  for (let i = 0; i <= 6; i += 1) {
    const xLine = gx + (gw * i) / 6;
    ctx.beginPath();
    ctx.moveTo(xLine, 66);
    ctx.lineTo(xLine, 294);
    ctx.stroke();
  }
  const todayX = gx + gw * 0.56;
  ctx.save();
  ctx.setLineDash([5, 5]);
  ctx.strokeStyle = "rgba(250, 204, 21, 0.72)";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(todayX, 66);
  ctx.lineTo(todayX, 294);
  ctx.stroke();
  ctx.restore();

  const tasks = [
    { name: "입거·배수", s: 0.0, e: 0.24, col: "#22d3ee" },
    { name: "선저 고압세척", s: 0.14, e: 0.42, col: "#34d399" },
    { name: "강재 외판교체", s: 0.26, e: 0.62, col: "#f59e0b" },
    { name: "카고홀드 도장", s: 0.48, e: 0.80, col: "#fbbf24" },
    { name: "추진축·러더", s: 0.58, e: 0.88, col: "#38bdf8" },
    { name: "시운전·출거", s: 0.80, e: 0.98, col: "#fb923c" },
  ];
  tasks.forEach((tk, idx) => {
    const ty = 86 + idx * 35;
    ctx.fillStyle = "#cbd5e1";
    ctx.font = '13px "Noto Sans KR", sans-serif';
    ctx.fillText(tk.name, rx + 20, ty + 6);
    const bx = gx + tk.s * gw;
    const bw = (tk.e - tk.s) * gw;
    drawRoundedRect(ctx, bx, ty - 8, bw, 18, 6);
    ctx.fillStyle = tk.col;
    ctx.fill();
    // Critical path connector arrow to next bar
    if (idx < tasks.length - 1) {
      const nx = gx + tasks[idx + 1].s * gw;
      ctx.strokeStyle = idx >= 1 && idx <= 4 ? "#fbbf24" : "rgba(56, 189, 248, 0.6)";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(bx + bw, ty + 1);
      ctx.lineTo(bx + bw + 8, ty + 1);
      ctx.lineTo(bx + bw + 8, ty + 20);
      ctx.lineTo(nx, ty + 20);
      ctx.lineTo(nx, ty + 28);
      ctx.stroke();
    }
  });

  // 3B. Middle: Cost Variance Bars (left) + Work Package Donut (right)
  const midY = 326;
  const midH = 204;
  const leftSubW = Math.floor(rw * 0.56);
  const rightSubW = rw - leftSubW - 14;
  drawGlowPanel(ctx, rx, midY, leftSubW, midH, 14, "rgba(56, 189, 248, 0.42)");
  ctx.fillStyle = "#38bdf8";
  ctx.font = 'bold 14px "JetBrains Mono", "Noto Sans KR", sans-serif';
  ctx.fillText("원가 편차 · COST VARIANCE", rx + 16, midY + 26);

  const baseLineY = midY + 132;
  ctx.strokeStyle = "rgba(148, 163, 184, 0.45)";
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(rx + 18, baseLineY);
  ctx.lineTo(rx + leftSubW - 18, baseLineY);
  ctx.stroke();

  const variances = [0.22, 0.38, 0.48, 0.62, 0.78, 0.92, 0.70, -0.26, -0.44, -0.32, 0.25];
  const vStep = (leftSubW - 44) / variances.length;
  variances.forEach((v, i) => {
    const vx = rx + 22 + i * vStep;
    const vh = Math.abs(v) * 78;
    ctx.fillStyle = v >= 0 ? "#22d3ee" : "#f59e0b";
    if (v >= 0) {
      drawRoundedRect(ctx, vx, baseLineY - vh, vStep - 6, vh, 3);
    } else {
      drawRoundedRect(ctx, vx, baseLineY, vStep - 6, vh, 3);
    }
    ctx.fill();
  });

  // Middle-right Donut
  const drx = rx + leftSubW + 14;
  drawGlowPanel(ctx, drx, midY, rightSubW, midH, 14, "rgba(56, 189, 248, 0.42)");
  ctx.fillStyle = "#38bdf8";
  ctx.font = 'bold 14px "JetBrains Mono", "Noto Sans KR", sans-serif';
  ctx.fillText("예산 집행률", drx + 16, midY + 26);
  drawDonutChart(ctx, drx + 76, midY + 116, 52, 32, [
    { frac: 0.48, color: "#00e5ff" },
    { frac: 0.26, color: "#f59e0b" },
    { frac: 0.16, color: "#38bdf8" },
    { frac: 0.10, color: "#22c55e" },
  ]);
  ctx.fillStyle = "#f8fafc";
  ctx.font = 'bold 18px "JetBrains Mono", monospace';
  ctx.textAlign = "center";
  ctx.fillText("94%", drx + 76, midY + 122);
  ctx.textAlign = "left";
  const budgetLegs = [
    ["강재", "#00e5ff"],
    ["도장", "#f59e0b"],
    ["장비", "#38bdf8"],
    ["인건", "#22c55e"],
  ];
  budgetLegs.forEach(([lbl, col], idx) => {
    const by = midY + 82 + idx * 26;
    ctx.fillStyle = col;
    ctx.fillRect(drx + 146, by - 9, 10, 10);
    ctx.fillStyle = "#cbd5e1";
    ctx.font = '13px "Noto Sans KR", sans-serif';
    ctx.fillText(lbl, drx + 164, by);
  });

  // 3C. Bottom: Crane Occupancy Timeline
  const crY = 546;
  const crH = 198;
  drawGlowPanel(ctx, rx, crY, rw, crH, 14, "rgba(56, 189, 248, 0.45)");
  ctx.fillStyle = "#38bdf8";
  ctx.font = 'bold 14px "JetBrains Mono", "Noto Sans KR", sans-serif';
  ctx.fillText("크레인 점유 · CRANE UTILIZATION SCHEDULE", rx + 18, crY + 28);

  const cranes = [
    { name: "GC-01 210T", segs: [[0.0, 0.28, "#00e5ff"], [0.34, 0.56, "#f59e0b"], [0.62, 0.94, "#22d3ee"]] },
    { name: "JB-01 40T", segs: [[0.06, 0.36, "#38bdf8"], [0.42, 0.72, "#22c55e"], [0.78, 0.96, "#f59e0b"]] },
    { name: "JB-02 35T", segs: [[0.0, 0.18, "#f59e0b"], [0.24, 0.64, "#00e5ff"], [0.70, 0.92, "#38bdf8"]] },
  ];
  const cBarX = rx + 124;
  const cBarW = rw - 144;
  cranes.forEach((cr, idx) => {
    const cyRow = crY + 62 + idx * 44;
    ctx.fillStyle = "#e2e8f0";
    ctx.font = 'bold 13px "JetBrains Mono", monospace';
    ctx.fillText(cr.name, rx + 20, cyRow + 6);
    drawRoundedRect(ctx, cBarX, cyRow - 10, cBarW, 24, 6);
    ctx.fillStyle = "#0b1e33";
    ctx.fill();
    for (const [s, e, col] of cr.segs) {
      drawRoundedRect(ctx, cBarX + s * cBarW + 2, cyRow - 8, (e - s) * cBarW - 4, 20, 5);
      ctx.fillStyle = col;
      ctx.fill();
    }
  });

  // ═══════════════════════════════════════════════════════════
  // 4) BOTTOM FULL-SPAN GLOWING CYAN TELEMETRY WAVEFORM STRIP
  // ═══════════════════════════════════════════════════════════
  const wy = 762;
  const wh = 108;
  drawGlowPanel(ctx, 26, wy, w - 52, wh, 12, isAlarm ? "rgba(239, 68, 68, 0.75)" : "rgba(56, 189, 248, 0.5)");

  // Animated glowing spectrum bars across entire width (FIG. 9-1 signature bottom visualizer!)
  const barCount = 96;
  const innerW = w - 96;
  const stepX = innerW / barCount;
  for (let i = 0; i < barCount; i += 1) {
    const nx = i / barCount;
    const env = Math.sin(nx * Math.PI);
    const wave =
      0.32 +
      0.34 * Math.abs(Math.sin(nx * 14.0 - tSec * 2.2)) +
      0.24 * Math.abs(Math.cos(nx * 29.0 + tSec * 1.4));
    const bh = Math.max(8, wave * env * 62);
    const bx = 48 + i * stepX;
    const by = wy + wh - 16 - bh;
    ctx.fillStyle = isAlarm && i % 5 === 0 ? "#ef4444" : nx > 0.72 && nx < 0.86 ? "#f59e0b" : "#22d3ee";
    ctx.fillRect(bx, by, Math.max(3, stepX - 4), bh);
  }

  // Scenario status ticker overlaid cleanly top-left & top-right of waveform strip
  ctx.fillStyle = isAlarm ? "#fca5a5" : "#7dd3fc";
  ctx.font = 'bold 14px "JetBrains Mono", "Noto Sans KR", sans-serif';
  ctx.fillText(`[${snap.scenario.badge}] ${snap.scenario.summary}`, 48, wy + 25);
  ctx.textAlign = "right";
  ctx.fillStyle = "#94a3b8";
  ctx.font = '13px "JetBrains Mono", monospace';
  ctx.fillText(`SENSORS 12/12 ONLINE · TEMP ${snap.kpis.avgTemp} · WIND ${snap.kpis.windSpeed} · O2 ${snap.kpis.oxygen}`, w - 48, wy + 25);
  ctx.textAlign = "left";
}

/** Draw Left Operator Glass Touch-Tablet (Ship Repair Zone Map + Progress Donut — FIG. 9-1 left console). */
function drawLeftTabletScreen(ctx, w, h, snap, tSec) {
  ctx.fillStyle = "#061324";
  ctx.fillRect(0, 0, w, h);
  drawRoundedRect(ctx, 10, 10, w - 20, h - 20, 12);
  ctx.strokeStyle = "rgba(56, 189, 248, 0.55)";
  ctx.lineWidth = 2;
  ctx.stroke();

  ctx.fillStyle = "#38bdf8";
  ctx.font = 'bold 15px "JetBrains Mono", "Noto Sans KR", sans-serif';
  ctx.fillText("3D 선박 수리구역 현황 · HULL ZONES", 24, 38);
  ctx.textAlign = "right";
  ctx.fillStyle = "#94a3b8";
  ctx.font = '12px "JetBrains Mono", monospace';
  ctx.fillText(snap.kpis.avgTemp, w - 24, 38);
  ctx.textAlign = "left";

  drawVesselDiagram(ctx, 22, 54, 326, 182, true);

  drawDonutChart(ctx, 424, 152, 52, 32, [
    { frac: 0.54, color: "#22c55e" },
    { frac: 0.28, color: "#f59e0b" },
    { frac: 0.18, color: "#ef4444" },
  ]);
  ctx.fillStyle = "#f8fafc";
  ctx.font = 'bold 18px "JetBrains Mono", monospace';
  ctx.textAlign = "center";
  ctx.fillText("78%", 424, 158);
  ctx.textAlign = "left";

  // Bottom mini bars
  const bars = [
    ["도장", 0.94, "#22c55e"],
    ["강재", 0.68, "#f59e0b"],
    ["용접", 0.42 + Math.sin(tSec) * 0.02, "#ef4444"],
  ];
  bars.forEach(([lbl, r, col], i) => {
    const bx = 26 + i * 158;
    ctx.fillStyle = "#cbd5e1";
    ctx.font = '12px "Noto Sans KR", sans-serif';
    ctx.fillText(lbl, bx, 266);
    drawRoundedRect(ctx, bx, 274, 142, 12, 6);
    ctx.fillStyle = "#0e2238";
    ctx.fill();
    drawRoundedRect(ctx, bx, 274, 142 * r, 12, 6);
    ctx.fillStyle = col;
    ctx.fill();
  });
}

/** Draw Right Operator Glass Touch-Tablet (CPM Schedule & Crane Matrix — FIG. 9-1 right console). */
function drawRightTabletScreen(ctx, w, h, snap, tSec) {
  ctx.fillStyle = "#061324";
  ctx.fillRect(0, 0, w, h);
  drawRoundedRect(ctx, 10, 10, w - 20, h - 20, 12);
  ctx.strokeStyle = "rgba(56, 189, 248, 0.55)";
  ctx.lineWidth = 2;
  ctx.stroke();

  ctx.fillStyle = "#38bdf8";
  ctx.font = 'bold 15px "JetBrains Mono", "Noto Sans KR", sans-serif';
  ctx.fillText("CPM 공정 · 크레인 실시간 배차", 24, 38);
  ctx.textAlign = "right";
  ctx.fillStyle = snap.kpis.alarms > 0 ? "#ef4444" : "#22c55e";
  ctx.font = 'bold 12px "JetBrains Mono", monospace';
  ctx.fillText(snap.scenario.badge, w - 24, 38);
  ctx.textAlign = "left";

  const rows = [
    [0.02, 0.34, "#22d3ee"],
    [0.18, 0.54, "#34d399"],
    [0.32, 0.68, "#f59e0b"],
    [0.46, 0.84, "#fbbf24"],
    [0.62, 0.94, "#38bdf8"],
  ];
  rows.forEach(([s, e, col], i) => {
    const ry = 74 + i * 44;
    ctx.fillStyle = col;
    ctx.beginPath();
    ctx.arc(36, ry + 8, 6, 0, Math.PI * 2);
    ctx.fill();
    const gx = 58;
    const gw = w - 84;
    drawRoundedRect(ctx, gx, ry, gw, 16, 6);
    ctx.fillStyle = "#0e2238";
    ctx.fill();
    const shift = Math.sin(tSec * 0.6 + i) * 0.01;
    drawRoundedRect(ctx, gx + (s + shift) * gw, ry, (e - s) * gw, 16, 6);
    ctx.fillStyle = col;
    ctx.fill();
  });
}

/** Build a sculpted ergonomic executive chair + seated shipyard engineer (matching FIG. 9-1 foreground). */
function buildSeatedEngineer(side, mats) {
  const g = new THREE.Group();
  // Base 5-star casters & hydraulic stem
  const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.038, 0.44, 12), mats.titanium);
  stem.position.y = 0.22;
  g.add(stem);
  for (let i = 0; i < 5; i += 1) {
    const a = (i / 5) * Math.PI * 2;
    const leg = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.035, 0.045), mats.titanium);
    leg.position.set(Math.cos(a) * 0.16, 0.05, Math.sin(a) * 0.16);
    leg.rotation.y = -a;
    g.add(leg);
  }
  // Cushioned leather seat & armrests
  const seat = new THREE.Mesh(new THREE.BoxGeometry(0.52, 0.09, 0.54), mats.leather);
  seat.position.set(0.0, 0.48, 0);
  g.add(seat);
  for (const az of [-0.28, 0.28]) {
    const post = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.22, 0.04), mats.titanium);
    post.position.set(-0.04, 0.60, az);
    g.add(post);
    const pad = new THREE.Mesh(new THREE.BoxGeometry(0.30, 0.04, 0.075), mats.leather);
    pad.position.set(0.02, 0.71, az);
    g.add(pad);
  }
  // Sculpted curved executive backrest with chrome top arc trim (low enough so shoulders read cleanly!)
  const backFrame = new THREE.Mesh(new THREE.BoxGeometry(0.065, 0.58, 0.52), mats.leather);
  backFrame.position.set(-0.24, 0.78, 0);
  backFrame.rotation.z = 0.09;
  g.add(backFrame);
  const backTrim = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.035, 0.54), mats.chrome);
  backTrim.position.set(-0.26, 1.07, 0);
  g.add(backTrim);

  // Seated shipyard engineer in navy work jacket with tailored curved reflective stripes!
  const torso = new THREE.Mesh(new THREE.CylinderGeometry(0.185, 0.165, 0.44, 20), mats.navyUniform);
  torso.scale.set(0.74, 1.0, 1.22);
  torso.position.set(-0.02, 0.94, 0);
  torso.rotation.z = -0.07;
  g.add(torso);

  // Tailored rounded shoulders capsule
  const shoulders = new THREE.Mesh(new THREE.CapsuleGeometry(0.11, 0.28, 10, 18), mats.navyUniform);
  shoulders.rotation.x = Math.PI / 2;
  shoulders.position.set(0.01, 1.15, 0);
  g.add(shoulders);

  // Fitted twin silver-reflective stripes hugging the torso curve (no protruding planks!)
  for (const [sy, rTop, rBot] of [
    [1.06, 0.184, 0.180],
    [1.12, 0.189, 0.186],
  ]) {
    const band = new THREE.Mesh(new THREE.CylinderGeometry(rTop, rBot, 0.024, 20, 1, true), mats.reflectiveStripe);
    band.scale.set(0.755, 1.0, 1.235);
    band.position.set(-0.02, sy, 0);
    band.rotation.z = -0.07;
    g.add(band);
  }
  // Collar
  const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.082, 0.098, 0.065, 16), mats.navyUniform);
  collar.position.set(0.02, 1.24, 0);
  g.add(collar);

  // Upper arms resting naturally forward toward glass touch-tablet
  for (const sz of [-0.21, 0.21]) {
    const arm = new THREE.Mesh(new THREE.CapsuleGeometry(0.052, 0.26, 8, 14), mats.navyUniform);
    arm.position.set(0.14, 1.02, sz * 0.96);
    arm.rotation.z = -0.90;
    arm.rotation.y = sz < 0 ? 0.18 : -0.18;
    g.add(arm);
  }

  // Neck + sculpted head + natural hair
  const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.050, 0.058, 0.095, 14), mats.skin);
  neck.position.set(0.03, 1.30, 0);
  g.add(neck);

  const head = new THREE.Mesh(new THREE.SphereGeometry(0.114, 20, 18), mats.skin);
  head.scale.set(0.95, 1.08, 0.89);
  head.position.set(0.04, 1.42, 0);
  g.add(head);

  const hairCap = new THREE.Mesh(new THREE.SphereGeometry(0.120, 20, 16, 0, Math.PI * 2, 0, Math.PI * 0.68), mats.hair);
  hairCap.scale.set(0.98, 1.07, 0.93);
  hairCap.position.set(0.032, 1.435, 0);
  hairCap.rotation.z = 0.28;
  g.add(hairCap);

  if (side > 0) {
    const bun = new THREE.Mesh(new THREE.SphereGeometry(0.048, 14, 12), mats.hair);
    bun.position.set(-0.082, 1.385, 0);
    g.add(bun);
  }

  g.rotation.y = side < 0 ? -0.14 : 0.14;
  return g;
}

/**
 * Build the elevated 3D Executive Integrated Control Room (FIG. 9-1 Architecture):
 *   - Seamless curved 2048x896 live panoramic LED wall + warm-gold ceiling halo ring + amber cove strips
 *   - Floor-to-ceiling flanking mullioned panoramic shipyard windows (left & right)
 *   - Sweeping curved brushed-titanium console desk + dual angled live touch-tablets + realistic props
 *   - Ergonomic executive chairs + 2 seated shipyard engineers + flanking auxiliary live CCTV screens
 */
function buildControlRoom3D() {
  const group = new THREE.Group();
  group.name = "digital_twin_control_room";
  const origin = makeVec3(CONTROL_ROOM_ORIGIN); // (-44, 13, +22) in Three.js Y-up
  group.position.copy(origin);

  const mats = {
    steelDark: new THREE.MeshStandardMaterial({ color: 0x151b24, roughness: 0.42, metalness: 0.72 }),
    architectWall: new THREE.MeshStandardMaterial({ color: 0x111722, roughness: 0.62, metalness: 0.28 }),
    ceilingDark: new THREE.MeshStandardMaterial({ color: 0x0d121b, roughness: 0.78, metalness: 0.15 }),
    floorSlate: new THREE.MeshStandardMaterial({ color: 0x161d28, roughness: 0.34, metalness: 0.30 }),
    titanium: new THREE.MeshStandardMaterial({ color: 0x263040, roughness: 0.28, metalness: 0.72 }),
    deskTop: new THREE.MeshStandardMaterial({ color: 0x171e29, roughness: 0.26, metalness: 0.45 }),
    brassTrim: new THREE.MeshStandardMaterial({ color: 0xd4a04a, roughness: 0.28, metalness: 0.82 }),
    chrome: new THREE.MeshStandardMaterial({ color: 0x8a95a6, roughness: 0.22, metalness: 0.85 }),
    bezel: new THREE.MeshStandardMaterial({ color: 0x070b10, roughness: 0.32, metalness: 0.58 }),
    leather: new THREE.MeshStandardMaterial({ color: 0x161b23, roughness: 0.62, metalness: 0.08 }),
    navyUniform: new THREE.MeshStandardMaterial({ color: 0x1a263a, roughness: 0.80, metalness: 0.04 }),
    reflectiveStripe: new THREE.MeshStandardMaterial({ color: 0xb8c4d4, roughness: 0.35, metalness: 0.35 }),
    skin: new THREE.MeshStandardMaterial({ color: 0xc99474, roughness: 0.68, metalness: 0.02 }),
    hair: new THREE.MeshStandardMaterial({ color: 0x1c1512, roughness: 0.82, metalness: 0.04 }),
    goldHalo: new THREE.MeshStandardMaterial({
      color: 0xffb338,
      emissive: 0xff9818,
      emissiveIntensity: 1.25,
      roughness: 0.2,
    }),
    amberCove: new THREE.MeshStandardMaterial({
      color: 0xf59e24,
      emissive: 0xe88310,
      emissiveIntensity: 1.05,
      roughness: 0.24,
    }),
    cyanAccent: new THREE.MeshStandardMaterial({
      color: 0x7dd3fc,
      emissive: 0x0ea5e9,
      emissiveIntensity: 1.5,
      roughness: 0.25,
    }),
    glass: new THREE.MeshPhysicalMaterial({
      color: 0x9ecae8,
      roughness: 0.06,
      metalness: 0.0,
      transparent: true,
      opacity: 0.14,
      depthWrite: false,
      side: THREE.DoubleSide,
    }),
    potCeramic: new THREE.MeshStandardMaterial({ color: 0x222831, roughness: 0.55, metalness: 0.15 }),
    leafGreen: new THREE.MeshStandardMaterial({ color: 0x2c5e3b, roughness: 0.65, metalness: 0.05, side: THREE.DoubleSide }),
  };

  // ── 1) Exterior Architectural Support Tower down to Apron (Y = -13..0) ──
  const colGeo = new THREE.BoxGeometry(0.55, 13.0, 0.55);
  for (const sx of [-4.8, 0.5, 4.6]) {
    for (const sz of [-4.6, 4.6]) {
      const col = new THREE.Mesh(colGeo, mats.steelDark);
      col.position.set(sx, -6.5, sz);
      col.castShadow = true;
      col.receiveShadow = true;
      group.add(col);
    }
  }
  const slab = new THREE.Mesh(new THREE.BoxGeometry(12.2, 0.45, 11.4), mats.steelDark);
  slab.position.set(-0.2, -0.22, 0);
  slab.receiveShadow = true;
  slab.castShadow = true;
  group.add(slab);

  // Polished dark basalt-slate floor
  const floor = new THREE.Mesh(new THREE.BoxGeometry(11.6, 0.08, 10.8), mats.floorSlate);
  floor.position.set(-0.2, 0.04, 0);
  floor.receiveShadow = true;
  group.add(floor);

  // ── 2) Dark Coffered Ceiling + Iconic Warm-Gold Circular Ceiling Halo Light! ──
  const roof = new THREE.Mesh(new THREE.BoxGeometry(12.4, 0.36, 11.6), mats.ceilingDark);
  roof.position.set(-0.2, 4.24, 0);
  roof.castShadow = true;
  group.add(roof);

  // Coffered soffit panels around perimeter
  for (const sz of [-4.6, 4.6]) {
    const beam = new THREE.Mesh(new THREE.BoxGeometry(11.6, 0.22, 1.4), mats.architectWall);
    beam.position.set(-0.2, 3.96, sz);
    group.add(beam);
  }

  // Iconic Circular Halo Ceiling Fixture (centered right above curved screen & console — FIG. 9-1!)
  const haloGroup = new THREE.Group();
  haloGroup.position.set(1.35, 3.92, 0.0);
  const haloOuter = new THREE.Mesh(
    new THREE.TorusGeometry(1.42, 0.095, 16, 64),
    mats.titanium,
  );
  haloOuter.rotation.x = Math.PI / 2;
  haloGroup.add(haloOuter);
  const haloGlow = new THREE.Mesh(
    new THREE.TorusGeometry(1.34, 0.052, 16, 64),
    mats.goldHalo,
  );
  haloGlow.rotation.x = Math.PI / 2;
  haloGlow.position.y = -0.03;
  haloGroup.add(haloGlow);
  const haloInner = new THREE.Mesh(
    new THREE.TorusGeometry(1.24, 0.055, 14, 64),
    mats.steelDark,
  );
  haloInner.rotation.x = Math.PI / 2;
  haloGroup.add(haloInner);
  group.add(haloGroup);

  // Architectural warm-gold & cool-cyan interior lighting (rich cinema contrast)
  const haloLight = new THREE.PointLight(0xffcb82, 18, 16, 1.4);
  haloLight.position.set(1.2, 3.55, 0);
  group.add(haloLight);

  const screenBounce = new THREE.PointLight(0x38bdf8, 11, 14, 1.5);
  screenBounce.position.set(2.4, 2.3, 0);
  group.add(screenBounce);

  const deskWarmFill = new THREE.PointLight(0xffb454, 8, 10, 1.5);
  deskWarmFill.position.set(-0.9, 1.75, 0);
  group.add(deskWarmFill);

  // ── 3) Rear Wall + Flanking Floor-to-Ceiling Panoramic Mullioned Shipyard Windows ──
  const backWall = new THREE.Mesh(new THREE.BoxGeometry(0.28, 4.1, 11.2), mats.architectWall);
  backWall.position.set(-5.9, 2.05, 0);
  group.add(backWall);

  // Vertical architectural piers flanking the curved screen (framing left & right shipyard windows!)
  for (const side of [-1, 1]) {
    // Inner pier right next to curved video wall edge
    const innerPier = new THREE.Mesh(new THREE.BoxGeometry(0.38, 4.05, 0.34), mats.steelDark);
    innerPier.position.set(3.08, 2.04, side * 3.56);
    group.add(innerPier);

    // Outer corner pier
    const outerPier = new THREE.Mesh(new THREE.BoxGeometry(0.36, 4.05, 0.36), mats.steelDark);
    outerPier.position.set(2.45, 2.04, side * 5.38);
    group.add(outerPier);

    // Sleek intermediate window mullions & horizontal transoms framing the real 3D shipyard view!
    const winSpanZ = side * 4.48;
    const midMullion = new THREE.Mesh(new THREE.BoxGeometry(0.12, 4.0, 0.08), mats.steelDark);
    midMullion.position.set(2.76, 2.04, winSpanZ);
    group.add(midMullion);

    for (const ty of [1.12, 2.38, 3.62]) {
      const transom = new THREE.Mesh(new THREE.BoxGeometry(0.75, 0.07, 1.85), mats.steelDark);
      transom.position.set(2.76, ty, winSpanZ);
      transom.rotation.y = side * -0.34;
      group.add(transom);
    }

    // Panoramic flanking glass looking out to the shipyard, Goliath crane & harbor!
    const flankGlass = new THREE.Mesh(new THREE.PlaneGeometry(1.92, 3.8), mats.glass);
    flankGlass.position.set(2.76, 2.02, winSpanZ);
    flankGlass.rotation.y = Math.PI / 2 - side * 0.34;
    group.add(flankGlass);

    // Side walls (partial solid rear + panoramic side glass forward)
    const sideRearWall = new THREE.Mesh(new THREE.BoxGeometry(5.6, 4.05, 0.24), mats.architectWall);
    sideRearWall.position.set(-3.1, 2.04, side * 5.45);
    group.add(sideRearWall);
    const sideGlass = new THREE.Mesh(new THREE.PlaneGeometry(2.9, 3.8), mats.glass);
    sideGlass.position.set(1.05, 2.02, side * 5.45);
    group.add(sideGlass);
    // Warm amber vertical accent strip inside inner pier
    const pierGlow = new THREE.Mesh(new THREE.BoxGeometry(0.04, 2.66, 0.03), mats.amberCove);
    pierGlow.position.set(2.90, 2.36, side * 3.44);
    group.add(pierGlow);
  }

  // ── 4) GIANT SEAMLESS CURVED PANORAMIC LED VIDEO WALL (2048x896 Live Canvas!) ──
  const wallCenterX = -1.20;
  const wallCenterZ = 0.0;
  const wallRadius = 5.45;
  const wallHalfArc = THREE.MathUtils.degToRad(39);

  // Curved brushed-steel backing & outer crown/sill architectural cabinet
  const wallBackGeo = createCurvedBandGeometry(wallCenterX, wallCenterZ, wallRadius + 0.02, wallRadius + 0.24, 0.96, 3.80, wallHalfArc + 0.025, 64);
  const wallBack = new THREE.Mesh(wallBackGeo, mats.bezel);
  group.add(wallBack);

  // Curved lower architectural credenza / warm cove wall directly beneath the LED screen (y = 0..0.98)
  const credenzaGeo = createCurvedBandGeometry(wallCenterX, wallCenterZ, wallRadius - 0.16, wallRadius + 0.26, 0.04, 0.96, wallHalfArc + 0.04, 64);
  const credenza = new THREE.Mesh(credenzaGeo, mats.architectWall);
  group.add(credenza);

  // Top & bottom glowing warm-amber architectural cove LED strips hugging the curved video wall!
  const coveTopGeo = createCurvedBandGeometry(wallCenterX, wallCenterZ, wallRadius - 0.06, wallRadius + 0.04, 3.74, 3.80, wallHalfArc + 0.015, 56);
  group.add(new THREE.Mesh(coveTopGeo, mats.amberCove));
  const coveBotGeo = createCurvedBandGeometry(wallCenterX, wallCenterZ, wallRadius - 0.14, wallRadius - 0.05, 0.96, 1.01, wallHalfArc + 0.015, 56);
  group.add(new THREE.Mesh(coveBotGeo, mats.amberCove));

  // Seamless curved 2048x896 live panoramic screen surface!
  const panoramicScreen = createCanvasScreen(2048, 896);
  const screenGeo = createCurvedArcGeometry(wallCenterX, wallCenterZ, wallRadius - 0.008, 1.06, 3.68, wallHalfArc, 64);
  const screenMesh = new THREE.Mesh(
    screenGeo,
    new THREE.MeshBasicMaterial({ map: panoramicScreen.tex }),
  );
  group.add(screenMesh);

  // ── 5) SWEEPING CURVED BRUSHED-TITANIUM EXECUTIVE CONSOLE DESK + DUAL LIVE TABLETS ──
  const deskCx = -2.85;
  const deskCz = 0.0;
  const deskHalfArc = THREE.MathUtils.degToRad(54);

  // Sweeping curved desk worktop (y = 0.77..0.83)
  const deskTopGeo = createCurvedBandGeometry(deskCx, deskCz, 2.38, 3.24, 0.77, 0.83, deskHalfArc, 56);
  const deskTop = new THREE.Mesh(deskTopGeo, mats.deskTop);
  deskTop.receiveShadow = true;
  group.add(deskTop);

  // Curved brushed-titanium pedestal base & recessed toe-kick
  const deskBaseGeo = createCurvedBandGeometry(deskCx, deskCz, 2.52, 3.10, 0.08, 0.77, deskHalfArc - 0.03, 56);
  group.add(new THREE.Mesh(deskBaseGeo, mats.titanium));

  // Continuous glowing warm-amber under-lip LED strip + gold reveal accent along curved desk!
  const deskLedGeo = createCurvedBandGeometry(deskCx, deskCz, 3.12, 3.19, 0.735, 0.768, deskHalfArc - 0.01, 56);
  group.add(new THREE.Mesh(deskLedGeo, mats.amberCove));
  const deskInnerLedGeo = createCurvedBandGeometry(deskCx, deskCz, 2.39, 2.43, 0.745, 0.77, deskHalfArc - 0.01, 56);
  group.add(new THREE.Mesh(deskInnerLedGeo, mats.amberCove));
  const deskGoldLip = createCurvedBandGeometry(deskCx, deskCz, 3.21, 3.255, 0.785, 0.815, deskHalfArc, 56);
  group.add(new THREE.Mesh(deskGoldLip, mats.brassTrim));

  // Dual Angled Widescreen Glass Touch-Tablets on brushed aluminum stands (FIG. 9-1 foreground!)
  const leftTabletScreen = createCanvasScreen(512, 320);
  const rightTabletScreen = createCanvasScreen(512, 320);

  const addAngledTablet = (arcDeg, screenObj) => {
    const a = THREE.MathUtils.degToRad(arcDeg);
    const r = 2.86;
    const holder = new THREE.Group();
    holder.position.set(deskCx + r * Math.cos(a), 0.83, deskCz + r * Math.sin(a));
    // Face back toward the operator seat along the radial normal
    holder.rotation.y = -Math.PI / 2 - a;

    // Sleek brushed-aluminum tablet easel stand
    const foot = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.018, 0.16), mats.chrome);
    foot.position.set(0, 0.009, 0);
    holder.add(foot);
    const arm = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.17, 0.03), mats.chrome);
    arm.position.set(0, 0.09, -0.02);
    arm.rotation.x = 0.25;
    holder.add(arm);

    // Tilted ultra-thin glass tablet housing (0.72m x 0.44m)
    const tabletTilt = new THREE.Group();
    tabletTilt.position.set(0, 0.23, 0.02);
    tabletTilt.rotation.x = -0.34;
    const body = new THREE.Mesh(new THREE.BoxGeometry(0.74, 0.46, 0.024), mats.bezel);
    tabletTilt.add(body);
    const rim = new THREE.Mesh(new THREE.BoxGeometry(0.752, 0.472, 0.014), mats.titanium);
    rim.position.z = -0.004;
    tabletTilt.add(rim);
    const disp = new THREE.Mesh(
      new THREE.PlaneGeometry(0.70, 0.42),
      new THREE.MeshBasicMaterial({ map: screenObj.tex }),
    );
    disp.position.z = 0.014;
    tabletTilt.add(disp);
    holder.add(tabletTilt);
    group.add(holder);
  };
  addAngledTablet(-14.5, leftTabletScreen);
  addAngledTablet(14.5, rightTabletScreen);

  // Realistic Executive Desk Accessories (for scale & authenticity matching FIG. 9-1!)
  // 1) Center dark leather operations binder / notebook
  const binder = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.028, 0.34), mats.leather);
  binder.position.set(deskCx + 2.84, 0.844, 0.0);
  binder.rotation.y = 0.06;
  group.add(binder);

  // 2) Left wing ceramic planter pot + multi-leaf tropical desk plant (visible inside left frame!)
  const plantGroup = new THREE.Group();
  const plantAng = THREE.MathUtils.degToRad(-35);
  plantGroup.position.set(deskCx + 2.84 * Math.cos(plantAng), 0.83, deskCz + 2.84 * Math.sin(plantAng));
  const pot = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.085, 0.20, 16), mats.potCeramic);
  pot.position.y = 0.10;
  plantGroup.add(pot);
  for (let i = 0; i < 11; i += 1) {
    const la = (i / 11) * Math.PI * 2 + 0.3;
    const leaf = new THREE.Mesh(new THREE.SphereGeometry(0.095, 8, 6), mats.leafGreen);
    leaf.scale.set(0.48, 1.45, 0.14);
    leaf.position.set(Math.cos(la) * 0.085, 0.28 + (i % 3) * 0.045, Math.sin(la) * 0.085);
    leaf.rotation.set(0.45 * Math.sin(la), -la, -0.55 * Math.cos(la));
    plantGroup.add(leaf);
  }
  group.add(plantGroup);

  // 3) Brushed-steel insulated coffee tumbler on left wing
  const mugAng = THREE.MathUtils.degToRad(-28.5);
  const mug = new THREE.Mesh(new THREE.CylinderGeometry(0.042, 0.036, 0.19, 14), mats.chrome);
  mug.position.set(deskCx + 2.74 * Math.cos(mugAng), 0.925, deskCz + 2.74 * Math.sin(mugAng));
  group.add(mug);

  // 4) Anodized pen cup + angled styluses on right wing
  const cupAng = THREE.MathUtils.degToRad(33);
  const cupGroup = new THREE.Group();
  cupGroup.position.set(deskCx + 2.82 * Math.cos(cupAng), 0.83, deskCz + 2.82 * Math.sin(cupAng));
  const cup = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.042, 0.11, 14), mats.titanium);
  cup.position.y = 0.055;
  cupGroup.add(cup);
  for (let p = 0; p < 3; p += 1) {
    const pen = new THREE.Mesh(new THREE.CylinderGeometry(0.005, 0.005, 0.17, 6), p === 0 ? mats.brassTrim : mats.chrome);
    pen.position.set((p - 1) * 0.014, 0.10, (p % 2) * 0.01);
    pen.rotation.z = (p - 1) * 0.18;
    cupGroup.add(pen);
  }
  group.add(cupGroup);

  // ── 6) TWO EXECUTIVE CHAIRS + SEATED SHIPYARD ENGINEERS (Cleanly flanking both tablets!) ──
  const engLeft = buildSeatedEngineer(-1, mats);
  engLeft.position.set(-1.26, 0.08, -0.96);
  group.add(engLeft);

  const engRight = buildSeatedEngineer(1, mats);
  engRight.position.set(-1.26, 0.08, 0.96);
  group.add(engRight);

  // ── 7) FLANKING AUXILIARY LIVE HD CCTV SCREENS ON SIDE WALLS + REAR 42U SERVER RACKS ──
  const wallCctvScreens = [];
  const auxSpecs = [
    { camIdx: 1, pos: [-1.45, 2.35, -5.26], rotY: 0 },
    { camIdx: 3, pos: [-3.55, 2.35, -5.26], rotY: 0 },
    { camIdx: 4, pos: [-1.45, 2.35, 5.26], rotY: Math.PI },
    { camIdx: 6, pos: [-3.55, 2.35, 5.26], rotY: Math.PI },
  ];
  for (const spec of auxSpecs) {
    const scr = createCanvasScreen(480, 270);
    scr.ctx.fillStyle = "#061120";
    scr.ctx.fillRect(0, 0, 480, 270);
    scr.tex.needsUpdate = true;

    const holder = new THREE.Group();
    holder.position.set(...spec.pos);
    holder.rotation.y = spec.rotY;
    holder.add(new THREE.Mesh(new THREE.BoxGeometry(1.78, 1.04, 0.08), mats.bezel));
    const disp = new THREE.Mesh(new THREE.PlaneGeometry(1.68, 0.945), new THREE.MeshBasicMaterial({ map: scr.tex }));
    disp.position.z = 0.045;
    holder.add(disp);
    group.add(holder);
    wallCctvScreens.push({ ...spec, ...scr });
  }

  // Rear 42U Server / SCADA / NVR Racks along west back wall
  const rackLeds = [];
  const ledGeo = new THREE.BoxGeometry(0.03, 0.04, 0.08);
  const ledColors = [0x22c55e, 0x38bdf8, 0xf59e0b];
  for (let r = 0; r < 3; r += 1) {
    const rz = -2.4 + r * 2.4;
    const rack = new THREE.Mesh(new THREE.BoxGeometry(0.9, 2.45, 1.15), mats.bezel);
    rack.position.set(-5.25, 1.3, rz);
    group.add(rack);
    for (let u = 0; u < 8; u += 1) {
      const led = new THREE.Mesh(ledGeo, new THREE.MeshBasicMaterial({ color: ledColors[(r + u) % ledColors.length] }));
      led.position.set(-4.78, 0.48 + u * 0.24, rz - 0.34 + (u % 3) * 0.22);
      group.add(led);
      rackLeds.push({ mesh: led, phase: r * 2.1 + u * 0.9 });
    }
  }

  return {
    group,
    panoramicScreen,
    leftTabletScreen,
    rightTabletScreen,
    wallCctvScreens,
    rackLeds,
  };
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

    if (cam.poleHeight > 0) {
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.11, cam.poleHeight, 8), matPole);
      pole.position.y = -cam.poleHeight * 0.5;
      root.add(pole);
      const foot = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.14, 0.45), matHood);
      foot.position.y = -cam.poleHeight + 0.07;
      root.add(foot);
    }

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

    head.lookAt(target);
    const baseQuat = head.quaternion.clone();
    root.add(head);

    const ringMat = new THREE.MeshBasicMaterial({ color: 0x00d4ff, transparent: true, opacity: 0.0, side: THREE.DoubleSide });
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.55, 0.85, 24), ringMat);
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.45;
    root.add(ring);

    group.add(root);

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

  // 3D Fire & Rising Smoke Particle Plume (activated during 'fire' scenario at SNS-FR-01)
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

  // 3D Gas Hazard Dome (activated during 'gas' scenario over Cargo Hold #2)
  const gasDome = new THREE.Mesh(
    new THREE.SphereGeometry(6.5, 24, 16, 0, Math.PI * 2, 0, Math.PI * 0.6),
    new THREE.MeshBasicMaterial({ color: 0xa855f7, transparent: true, opacity: 0.24, side: THREE.DoubleSide, depthWrite: false }),
  );
  gasDome.position.copy(makeVec3(IOT_SENSORS.find((s) => s.id === "gs1").pos));
  gasDome.visible = false;
  group.add(gasDome);

  return { group, units, fireGroup, fireLight, flames, gasDome };
}

/**
 * Copy WebGL Y-up pixels into a crisp HD 2D canvas with zero blocky artifacts:
 *   - Daylight color mode uses an ultra-fast row-flip Uint8ClampedArray copy (100% razor-sharp HD!)
 *     plus GPU-accelerated subtle optical lens vignette & crisp anti-aliased vector OSD.
 *   - IR Night Vision & FLIR Thermal modes apply crisp optical false-color shading at full HD resolution.
 */
function blitPixelsToScratch(pixels, srcW, srcH, filter, staticFactor) {
  if (!blitPixelsToScratch._cache) {
    blitPixelsToScratch._cache = new Map();
  }
  const key = `${srcW}x${srcH}`;
  let entry = blitPixelsToScratch._cache.get(key);
  if (!entry) {
    const canvas = document.createElement("canvas");
    canvas.width = srcW;
    canvas.height = srcH;
    const ctx = canvas.getContext("2d");
    const img = ctx.createImageData(srcW, srcH);
    entry = { canvas, ctx, img };
    blitPixelsToScratch._cache.set(key, entry);
  }

  const out = entry.img.data;
  const rowBytes = srcW * 4;
  const isIr = filter === "ir";
  const isThermal = filter === "thermal";
  const fastDaylight = !isIr && !isThermal && staticFactor <= 0.01;

  if (fastDaylight) {
    // Pure lossless 1:1 HD row-flip copy — razor-sharp railings, cranes, and hull markings!
    for (let y = 0; y < srcH; y += 1) {
      const srcOffset = (srcH - 1 - y) * rowBytes;
      out.set(pixels.subarray(srcOffset, srcOffset + rowBytes), y * rowBytes);
    }
  } else {
    let seed = Math.floor(performance.now() * 0.17) & 0xffff;
    const nextRand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return ((seed >>> 16) & 0xff) / 255 - 0.5;
    };
    const noiseAmp = isIr ? 11 : 4;
    for (let y = 0; y < srcH; y += 1) {
      const srcRow = (srcH - 1 - y) * rowBytes;
      const dstRow = y * rowBytes;
      for (let x = 0; x < srcW; x += 1) {
        const si = srcRow + x * 4;
        const di = dstRow + x * 4;
        let r = pixels[si];
        let g = pixels[si + 1];
        let b = pixels[si + 2];

        if (staticFactor > 0.01) {
          const snow = 128 + nextRand() * 220;
          r = r * (1 - staticFactor) + snow * staticFactor;
          g = g * (1 - staticFactor) + snow * staticFactor;
          b = b * (1 - staticFactor) + snow * staticFactor;
        } else if (isIr) {
          const lum = Math.min(255, (0.299 * r + 0.587 * g + 0.114 * b) * 1.16 + 10);
          const n = nextRand() * noiseAmp;
          r = Math.max(0, Math.min(255, lum * 0.22 + n));
          g = Math.max(0, Math.min(255, lum * 1.06 + n));
          b = Math.max(0, Math.min(255, lum * 0.32 + n));
        } else if (isThermal) {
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
        out[di] = r;
        out[di + 1] = g;
        out[di + 2] = b;
        out[di + 3] = 255;
      }
    }
  }

  entry.ctx.putImageData(entry.img, 0, 0);
  return entry.canvas;
}

/** Draw crisp HD CCTV image + subtle optical lens vignette + industrial OSD overlay onto a 2D canvas. */
function compositeCctvCanvas(ctx, dstW, dstH, pixels, srcW, srcH, opts) {
  const { cam, filter, ptz, isAlarm, staticFactor, labelPrefix = "" } = opts;
  const isIr = filter === "ir";
  const isThermal = filter === "thermal";
  const srcCanvas = blitPixelsToScratch(pixels, srcW, srcH, filter, staticFactor);

  ctx.save();
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(srcCanvas, 0, 0, dstW, dstH);

  // Very subtle optical lens edge vignette (keeps center 100% crisp and bright!)
  const vig = ctx.createRadialGradient(
    dstW * 0.5,
    dstH * 0.5,
    Math.min(dstW, dstH) * 0.36,
    dstW * 0.5,
    dstH * 0.5,
    Math.max(dstW, dstH) * 0.74,
  );
  vig.addColorStop(0, "rgba(0, 0, 0, 0)");
  vig.addColorStop(1, "rgba(2, 8, 16, 0.28)");
  ctx.fillStyle = vig;
  ctx.fillRect(0, 0, dstW, dstH);

  // Scale OSD cleanly to match HD canvas resolution (1280x720 vs 640x360 vs 480x270)
  const scale = Math.max(0.75, Math.min(1.35, dstW / 760));
  const compact = dstW < 420;
  const topBarH = Math.round((compact ? 22 : 30) * scale);
  const botBarH = Math.round((compact ? 20 : 28) * scale);
  const fs = Math.round((compact ? 11 : 13) * scale);

  // Top translucent OSD bar
  ctx.fillStyle = "rgba(4, 10, 18, 0.62)";
  ctx.fillRect(0, 0, dstW, topBarH);

  const blink = Math.floor(performance.now() / 550) % 2 === 0;
  if (blink) {
    ctx.fillStyle = "#ef4444";
    ctx.beginPath();
    ctx.arc(Math.round(14 * scale), topBarH * 0.5, Math.round(4.5 * scale), 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.font = `bold ${fs}px "JetBrains Mono", "Noto Sans KR", monospace`;
  ctx.fillStyle = "#f8fafc";
  ctx.fillText(`${labelPrefix}${cam.code} · ${cam.label}`, Math.round(26 * scale), Math.round(topBarH * 0.68));

  ctx.textAlign = "right";
  ctx.fillStyle = isIr ? "#4ade80" : isThermal ? "#fb923c" : "#38bdf8";
  const tag = isIr ? "IR-NIGHT HD" : isThermal ? "THERMAL HD" : "LIVE 1080P HD";
  ctx.fillText(compact ? tag : `${tag} · 4x MSAA · ${cam.bitrate}`, dstW - Math.round(12 * scale), Math.round(topBarH * 0.68));
  ctx.textAlign = "left";

  // Crisp corner reticle framing brackets
  ctx.strokeStyle = isAlarm ? "rgba(239, 68, 68, 0.9)" : "rgba(56, 189, 248, 0.5)";
  ctx.lineWidth = Math.max(1.5, 2 * scale);
  const pad = Math.round(14 * scale);
  const len = Math.round(20 * scale);
  const topY = topBarH + Math.round(8 * scale);
  const botY = dstH - botBarH - Math.round(8 * scale);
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

  // Subtle center optical crosshair
  const mx = dstW * 0.5;
  const my = dstH * 0.5;
  ctx.strokeStyle = "rgba(255, 255, 255, 0.26)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(mx - 12 * scale, my);
  ctx.lineTo(mx + 12 * scale, my);
  ctx.moveTo(mx, my - 12 * scale);
  ctx.lineTo(mx, my + 12 * scale);
  ctx.stroke();

  // Bottom timestamp & PTZ telemetry bar
  ctx.fillStyle = "rgba(4, 10, 18, 0.66)";
  ctx.fillRect(0, dstH - botBarH, dstW, botBarH);
  ctx.fillStyle = "#e2e8f0";
  ctx.font = `${Math.round((compact ? 10 : 12) * scale)}px "JetBrains Mono", monospace`;
  ctx.fillText(formatMasbateTime(), Math.round(12 * scale), dstH - Math.round(botBarH * 0.32));
  if (!compact && ptz) {
    ctx.textAlign = "right";
    ctx.fillStyle = "#94a3b8";
    ctx.fillText(
      `PAN ${ptz.pan >= 0 ? "+" : ""}${ptz.pan.toFixed(1)}°  TILT ${ptz.tilt >= 0 ? "+" : ""}${ptz.tilt.toFixed(1)}°  ZOOM ${ptz.zoom.toFixed(1)}x`,
      dstW - Math.round(12 * scale),
      dstH - Math.round(botBarH * 0.32),
    );
    ctx.textAlign = "left";
  }

  if (staticFactor > 0.15) {
    ctx.fillStyle = "rgba(0, 0, 0, 0.62)";
    ctx.fillRect(dstW * 0.25, dstH * 0.43, dstW * 0.5, Math.round(34 * scale));
    ctx.fillStyle = "#38bdf8";
    ctx.font = `bold ${Math.round(14 * scale)}px monospace`;
    ctx.textAlign = "center";
    ctx.fillText("SIGNAL SYNC · HD RTSP STREAM", dstW * 0.5, dstH * 0.43 + Math.round(22 * scale));
    ctx.textAlign = "left";
  }

  if (isAlarm && blink) {
    ctx.strokeStyle = "#ef4444";
    ctx.lineWidth = Math.round(4 * scale);
    ctx.strokeRect(2, 2, dstW - 4, dstH - 4);
  }
  ctx.restore();
}

export function createShipyardDigitalTwin(scene, renderer) {
  const root = new THREE.Group();
  root.name = "masbate_digital_twin_root";

  const controlRoom = buildControlRoom3D();
  const cctv = buildFieldCctvUnits();
  const sensors = buildFieldSensorUnits();
  root.add(controlRoom.group, cctv.group, sensors.group);
  scene.add(root);

  // Dual hardware 4x MSAA RenderTargets (WebGL2) — crisp HD for Full/Patrol & Control Room Hero, 640x360 for PiP/Quad/Wall
  const isWebGL2 = Boolean(renderer.capabilities?.isWebGL2);
  const msaaSamples = isWebGL2 ? 4 : 0;

  function makeRenderSlot(w, h) {
    const rt = new THREE.WebGLRenderTarget(w, h, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      format: THREE.RGBAFormat,
      samples: msaaSamples,
    });
    return { w, h, rt, buf: new Uint8Array(w * h * 4) };
  }

  const slotFull = makeRenderSlot(1280, 720);
  const slotMed = makeRenderSlot(640, 360);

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
  let lastHeroFeedCanvas = null;

  const tmpDir = new THREE.Vector3();
  const tmpEuler = new THREE.Euler(0, 0, 0, "YXZ");
  const tmpQuat = new THREE.Quaternion();

  function updateCameraTransform(unit, ptzState, patrolPhase) {
    const panDeg = (ptzState?.pan || 0) + patrolPhase;
    const tiltDeg = ptzState?.tilt || 0;
    const zoom = Math.max(1.0, Math.min(4.0, ptzState?.zoom || 1.0));
    unit.camera.fov = unit.cam.fov / zoom;
    unit.camera.updateProjectionMatrix();

    unit.camera.position.copy(unit.basePos);
    unit.camera.lookAt(unit.baseTarget);
    tmpEuler.set(THREE.MathUtils.degToRad(tiltDeg), THREE.MathUtils.degToRad(-panDeg), 0, "YXZ");
    tmpQuat.setFromEuler(tmpEuler);
    unit.camera.quaternion.multiply(tmpQuat);

    unit.head.quaternion.copy(unit.baseQuat).multiply(tmpQuat);
  }

  function renderCamToSlot(unit, slot) {
    const prevVis = unit.root.visible;
    unit.root.visible = false;
    const prevTarget = renderer.getRenderTarget();
    renderer.setRenderTarget(slot.rt);
    renderer.render(scene, unit.camera);
    // IMPORTANT: Restore render target FIRST so Three.js resolves 4x MSAA multisample FBO
    // into the single-sample __webglFramebuffer before readRenderTargetPixels!
    renderer.setRenderTarget(prevTarget);
    renderer.readRenderTargetPixels(slot.rt, 0, 0, slot.w, slot.h, slot.buf);
    unit.root.visible = prevVis;
    return slot;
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

    const camInControlRoom = Boolean(mainCamera && mainCamera.position.distanceTo(controlRoom.group.position) < 28);
    const activeUnit = cctv.units.find((u) => u.cam.id === config.activeCamId) || cctv.units[0];

    // 3) Update live telemetry & Control Room curved 2048x896 LED wall + dual operator tablets (~5 Hz)
    if (nowMs - lastScadaMs > 200) {
      lastScadaMs = nowMs;
      latestTelemetry = computeLiveTelemetry(elapsedSec, config.scenario);

      if (camInControlRoom || !lastHeroFeedCanvas) {
        // Capture crisp HD 3D live view for the Control Room's center hero display!
        const heroSlot = camInControlRoom ? renderCamToSlot(activeUnit, slotFull) : renderCamToSlot(activeUnit, slotMed);
        lastHeroFeedCanvas = blitPixelsToScratch(heroSlot.buf, heroSlot.w, heroSlot.h, config.filter, 0);

        drawPanoramicTwinWall(
          controlRoom.panoramicScreen.ctx,
          2048,
          896,
          latestTelemetry,
          elapsedSec,
          lastHeroFeedCanvas,
          activeUnit.cam,
        );
        controlRoom.panoramicScreen.tex.needsUpdate = true;

        drawLeftTabletScreen(controlRoom.leftTabletScreen.ctx, 512, 320, latestTelemetry, elapsedSec);
        controlRoom.leftTabletScreen.tex.needsUpdate = true;
        drawRightTabletScreen(controlRoom.rightTabletScreen.ctx, 512, 320, latestTelemetry, elapsedSec);
        controlRoom.rightTabletScreen.tex.needsUpdate = true;
      }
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

    // 4) Render real-time HD MSAA CCTV monitor feed(s) & auxiliary Control Room CCTV wall screens
    const needMonitor = Boolean(config.enabled && monitorCanvas);
    const intervalMs = config.mode === "quad" ? 130 : config.mode === "full" ? 75 : 70;
    if ((needMonitor || camInControlRoom) && nowMs - lastMonitorMs >= intervalMs) {
      lastMonitorMs = nowMs;
      const staticFactor = nowMs < staticUntil ? Math.min(1, (staticUntil - nowMs) / 180) : 0;
      const isAlarm = latestTelemetry.kpis.alarms > 0;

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
            const slot = renderCamToSlot(unit, slotMed);
            ctx.save();
            ctx.translate((qi % 2) * hw, Math.floor(qi / 2) * hh);
            compositeCctvCanvas(ctx, hw, hh, slot.buf, slot.w, slot.h, {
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
          // Full-monitor & patrol render at full 1280x720 4x MSAA! PiP renders at crisp 640x360 4x MSAA!
          const targetSlot = config.mode === "full" ? slotFull : slotMed;
          const slot = renderCamToSlot(activeUnit, targetSlot);
          compositeCctvCanvas(ctx, cw, ch, slot.buf, slot.w, slot.h, {
            cam: activeUnit.cam,
            filter: config.filter,
            ptz: {
              pan: config.ptz.pan + patrolPhase,
              tilt: config.ptz.tilt,
              zoom: config.ptz.zoom,
            },
            isAlarm: isAlarm && activeUnit.cam.id === latestTelemetry.scenario.camId,
            staticFactor,
          });
        }
      }

      // Update 1 auxiliary live CCTV screen inside the Control Room per tick (round-robin, crisp 480x270)
      if (camInControlRoom && controlRoom.wallCctvScreens.length > 0) {
        const ws = controlRoom.wallCctvScreens[wallRotateIdx % controlRoom.wallCctvScreens.length];
        wallRotateIdx += 1;
        const unit = cctv.units[ws.camIdx];
        const slot = renderCamToSlot(unit, slotMed);
        compositeCctvCanvas(ws.ctx, 480, 270, slot.buf, slot.w, slot.h, {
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
      slotFull.rt.dispose();
      slotMed.rt.dispose();
      controlRoom.panoramicScreen.tex.dispose();
      controlRoom.leftTabletScreen.tex.dispose();
      controlRoom.rightTabletScreen.tex.dispose();
      controlRoom.wallCctvScreens.forEach((s) => s.tex.dispose());
    },
  };
}
