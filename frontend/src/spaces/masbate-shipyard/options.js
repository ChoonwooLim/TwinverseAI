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
    title: "데스크톱 실행파일 (Windows, 고화질 Unreal Engine 5.8)",
    kind: "download",
    status: "live",
    url: "/uploads/downloads/MasbateShipyardViewer_Win64_v1.zip",
    fileSize: "1.65 GB (1,650,966,548 바이트)",
    sha256: "168f7dd6b9442a5dee53329a03ffe3a0b4ad1d8af1af5727099c04502e9a7130",
    note: "Windows 10/11 64비트 · DirectX 12 · RTX 2070급 이상(VRAM 8 GB) 권장. 압축을 모두 푼 뒤 MasbateShipyardViewer.exe를 실행하세요. 서명되지 않은 실행파일이라 SmartScreen 경고가 뜨면 '추가 정보 → 실행'을 누르세요.",
  },
  pixelStreaming: {
    title: "픽셀 스트리밍 (서버에서 고화질 실행)",
    kind: "launch",
    status: "live",
    url: "/product/3d-space/masbate-shipyard/stream",
    fileSize: "",
    sha256: "",
    badge: "로그인 필요",
    note: "서버 GPU에서 렌더링한 영상을 브라우저로 받아 보는 방식입니다. 설치 없이 고화질로 볼 수 있습니다.",
  },
  ueWeb: {
    title: "Unreal Engine 5.9 웹 (고화질, PC·최신 브라우저 권장)",
    kind: "launch",
    status: "soon",
    url: "",
    fileSize: "",
    sha256: "",
    note: "WebGPU를 지원하는 최신 Chrome·Edge(PC)와 전용 그래픽카드 권장. 처음 열 때 수백 MB를 내려받습니다.",
  },
};

export const SHIPYARD_OPTION_ORDER = ["desktop", "pixelStreaming", "ueWeb"];
