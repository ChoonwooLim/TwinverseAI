import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MSG_ENDED,
  MSG_NETWORK,
  StreamRequestError,
  errorMessage,
  isInternalPath,
  spawnSession,
  streamUrl,
  terminateSession,
} from "./streamClient";
import { SHIPYARD_OPTIONS } from "./options";

const SID = "session_0123456789ab";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("streamUrl", () => {
  it("builds same-origin relative URLs", () => {
    expect(streamUrl("spawn")).toBe("/api/stream/shipyard/spawn");
    expect(streamUrl("status", SID)).toBe(`/api/stream/shipyard/status/${SID}`);
    expect(streamUrl("terminate", SID)).toBe(`/api/stream/shipyard/terminate/${SID}`);
  });

  it("refuses malformed session ids", () => {
    expect(() => streamUrl("status", "../admin")).toThrow();
    expect(() => streamUrl("heartbeat", undefined)).toThrow();
  });
});

describe("errorMessage", () => {
  it("passes Korean backend details through", () => {
    const detail = "지금은 동시 접속이 모두 사용 중입니다(최대 3). 잠시 후 다시 시도해 주세요.";
    expect(errorMessage(503, { detail })).toBe(detail);
  });

  it("falls back to a network message for non-Korean or missing details", () => {
    expect(errorMessage(500, null)).toBe(MSG_NETWORK);
    expect(errorMessage(502, { detail: "Bad Gateway" })).toBe(MSG_NETWORK);
  });

  it("reports an ended session on 404", () => {
    expect(errorMessage(404, { detail: "스트리밍 세션을 찾을 수 없습니다." })).toBe(MSG_ENDED);
  });
});

describe("requests", () => {
  it("sends credentials and surfaces the server's Korean error", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: false,
      status: 503,
      json: async () => ({ detail: "픽셀 스트리밍이 아직 설정되지 않았습니다." }),
    });
    vi.stubGlobal("fetch", fetchMock);
    await expect(spawnSession()).rejects.toMatchObject({ status: 503, message: "픽셀 스트리밍이 아직 설정되지 않았습니다." });
    expect(fetchMock).toHaveBeenCalledWith("/api/stream/shipyard/spawn", expect.objectContaining({ method: "POST", credentials: "include" }));
  });

  it("turns a failed fetch into a network error", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
    const error = await spawnSession().catch((e) => e);
    expect(error).toBeInstanceOf(StreamRequestError);
    expect(error.status).toBe(0);
    expect(error.message).toBe(MSG_NETWORK);
  });

  it("terminates with sendBeacon when available", () => {
    const sendBeacon = vi.fn().mockReturnValue(true);
    const fetchMock = vi.fn();
    vi.stubGlobal("navigator", { sendBeacon });
    vi.stubGlobal("fetch", fetchMock);
    terminateSession(SID);
    expect(sendBeacon).toHaveBeenCalledWith(`/api/stream/shipyard/terminate/${SID}`);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("falls back to a keepalive fetch when sendBeacon is refused", () => {
    vi.stubGlobal("navigator", { sendBeacon: vi.fn().mockReturnValue(false) });
    const fetchMock = vi.fn().mockResolvedValue({});
    vi.stubGlobal("fetch", fetchMock);
    terminateSession(SID);
    expect(fetchMock).toHaveBeenCalledWith(`/api/stream/shipyard/terminate/${SID}`, expect.objectContaining({ keepalive: true }));
  });
});

describe("isInternalPath", () => {
  it("separates router paths from external URLs", () => {
    expect(isInternalPath("/product/3d-space/masbate-shipyard/stream")).toBe(true);
    expect(isInternalPath("https://ps2.twinverse.org")).toBe(false);
    expect(isInternalPath("//evil.example")).toBe(false);
    expect(isInternalPath("")).toBe(false);
  });

  it("keeps the pixel-streaming option a launch kind", () => {
    expect(SHIPYARD_OPTIONS.pixelStreaming.kind).toBe("launch");
  });
});
