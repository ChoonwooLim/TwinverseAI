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
    url: "/uploads/downloads/MasbateShipyard_Win64_v5.zip",
    fileSize: "4.61 GB (4,946,796,998 바이트)",
    sha256: "1a3e1a911e15281f498f9a83b50f6ad0c0fe0f07fb9c5d2003a76fc4813ba6bf",
    note: "Windows 10/11 64비트 · DirectX 12 · RTX 2070급 이상(VRAM 8 GB) 권장. v5(UE 5.9): 도크 내부 절단 단일 SingleLayerWater 바다(열대 에메랄드 얕은 여울·유기적 해안 포말)·야드 바닥 Nanite 해제 및 Z계층 분리(노면 페인팅 완벽 복구)·실제 PCG 열대 식생·예인선 갑판·3인칭 아바타(V)·한글 채팅(Enter)·Cesium 마스바테 모보만 지리정보 포함. 압축을 모두 푼 뒤 MasbateShipyard.exe를 실행하세요. 서명되지 않은 실행파일이라 SmartScreen 경고가 뜨면 '추가 정보 → 실행'을 누르세요.",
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
    status: "live",
    url: "/ue-web/shipyard-v2/",
    fileSize: "",
    sha256: "",
    note: "PC·최신 Chrome/Edge(WebGPU)와 전용 그래픽카드 권장 · 첫 로딩 약 1.0GB·40–90초. v2(UE 5.9): 실제 SingleLayerWater 바다(파도·반사·포말)·실제 PCG 열대 식생·3인칭 아바타(V) 포함.",
  },
};

export const SHIPYARD_OPTION_ORDER = ["desktop", "pixelStreaming", "ueWeb"];
