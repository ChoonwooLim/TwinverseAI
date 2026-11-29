/**
 * Viewing options shown above the Masbate shipyard viewer.
 *
 * The three.js viewer is always available. The other three are switched on by editing one entry:
 *   status: "soon" | "live"
 *   url:      download link or launch page (used only when live)
 *   fileSize: human-readable size shown next to a live download, e.g. "2.4 GB"
 *   sha256:   checksum shown next to a live download (hex)
 *   badge:    optional small label next to the status (e.g. "로그인 필요")
 *   note:     short requirement / explanation line (always shown)
 * Main-bundle module: plain data only.
 */

export const SHIPYARD_OPTIONS = {
  desktop: {
    title: "데스크톱 실행파일 (Windows, 고화질 Unreal Engine 5.9)",
    kind: "download",
    status: "live",
    url: "/uploads/downloads/MasbateShipyard_Win64_v6.zip",
    fileSize: "4.64 GB (4,978,123,620 바이트)",
    sha256: "5cfce2e142b764ccde850e819bd150c9d66aa6e7e209dd2941a6522dcb373eab",
    note: "Windows 10/11 64비트 · DirectX 12 · RTX 2070급 이상(VRAM 8 GB) 권장. v6(UE 5.9): 3D 통합 관제 상황실(9키·커브드 파노라마 LED 월·실시간 3D 도크 피드·32인치 1800R 커브드 모니터 2대·실사 인체공학 의자·86키 백라이트 키보드/마우스/PTZ 조이스틱)·8채널 HD 현장 CCTV(F6/F7/F8)·PTZ 순찰(P)·비상 시뮬레이션(F9 화재/가스/강풍 3D VFX)·IoT SCADA(F10)·아바타 비행(V→F/Space×2)·도크 절단 단일 SingleLayerWater 바다·100% 녹색 PCG 열대 식생·Cesium 마스바테 모보만(도크 정밀 컷아웃) 포함. 압축을 모두 푼 뒤 MasbateShipyard.exe를 실행하세요. 서명되지 않은 실행파일이라 SmartScreen 경고가 뜨면 '추가 정보 → 실행'을 누르세요.",
  },
  pixelStreaming: {
    title: "픽셀 스트리밍 (서버에서 고화질 실행)",
    kind: "launch",
    status: "live",
    url: "/product/3d-space/masbate-shipyard/stream",
    fileSize: "",
    sha256: "",
    badge: "로그인 필요",
    note: "서버 GPU에서 렌더링한 영상을 브라우저로 받아 보는 방식입니다. 3D 통합 관제 상황실(9)·8채널 HD CCTV(F6~F8/P)·비상 시뮬레이션(F9)·IoT SCADA(F10)·멀티플레이어 아바타 비행(V→F/Space×2, Space/Ctrl 고도조절) 포함.",
  },
  ueWeb: {
    title: "Unreal Engine 5.9 웹 (고화질, PC·최신 브라우저 권장)",
    kind: "launch",
    status: "live",
    url: "/ue-web/shipyard-v2/",
    fileSize: "",
    sha256: "",
    note: "PC·최신 Chrome/Edge(WebGPU)와 전용 그래픽카드 권장 · 첫 로딩 약 1.0GB·40–90초. v2(UE 5.9): 3D 통합 관제 상황실(9)·8채널 HD CCTV(F6~F8/P)·비상 시뮬레이션(F9)·IoT SCADA(F10)·실제 SingleLayerWater 바다·실제 PCG 열대 식생·3인칭 아바타 비행(V→F/Space×2) 포함.",
  },
};

export const SHIPYARD_OPTION_ORDER = ["desktop", "pixelStreaming", "ueWeb"];
