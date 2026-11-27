/**
 * Viewing options shown above the Masbate shipyard viewer.
 *
 * The three.js viewer is always available. The other three are switched on by editing one entry:
 *   status: "soon" | "live"
 *   url:      download link or launch page (used only when live)
 *   fileSize: human-readable size shown next to a live download, e.g. "2.4 GB"
 *   sha256:   checksum shown next to a live download (hex)
 *   note:     short requirement / explanation line (always shown)
 * Main-bundle module: plain data only.
 */

export const SHIPYARD_OPTIONS = {
  desktop: {
    title: "데스크톱 실행파일 (Windows, 고화질 Unreal Engine 5.8)",
    kind: "download",
    status: "soon",
    url: "",
    fileSize: "",
    sha256: "",
    note: "Windows 10/11 64비트 · DirectX 12 그래픽카드 권장. 압축을 풀고 실행하면 고화질로 둘러볼 수 있습니다.",
  },
  pixelStreaming: {
    title: "픽셀 스트리밍 (서버에서 고화질 실행)",
    kind: "launch",
    status: "soon",
    url: "",
    fileSize: "",
    sha256: "",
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
