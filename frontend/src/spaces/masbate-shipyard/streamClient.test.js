import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  MSG_ENDED,
  MSG_NETWORK,
  StreamRequestError,
  errorMessage,
  fetchHealth,
  isInternalPath,
  loginUrl,
  MSG_LOGIN_REQUIRED,
  spawnSession,
  streamUrl,
  terminateSession,
} from "./streamClient";
import { SHIPYARD_OPTIONS } from "./options";

const SID = "session_0123456789ab";

beforeEach(() => {
  vi.stubGlobal("localStorage", { getItem: (k) => (k === "token" ? "jwt-abc" : null) });
});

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

  it("supports custom stream app names such as mhshowroom", () => {
    expect(streamUrl("spawn", undefined, "mhshowroom")).toBe("/api/stream/mhshowroom/spawn");
    expect(streamUrl("status", SID, "mhshowroom")).toBe(`/api/stream/mhshowroom/status/${SID}`);
    expect(streamUrl("heartbeat", SID, "mhshowroom")).toBe(`/api/stream/mhshowroom/heartbeat/${SID}`);
    expect(streamUrl("terminate", SID, "mhshowroom")).toBe(`/api/stream/mhshowroom/terminate/${SID}`);
    expect(() => streamUrl("spawn", undefined, "../bad")).toThrow();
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
  it("sends the Bearer token and surfaces the server's Korean error", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: false,
      status: 503,
      json: async () => ({ detail: "픽셀 스트리밍이 아직 설정되지 않았습니다." }),
    });
    vi.stubGlobal("fetch", fetchMock);
    await expect(spawnSession()).rejects.toMatchObject({ status: 503, message: "픽셀 스트리밍이 아직 설정되지 않았습니다." });
    expect(fetchMock).toHaveBeenCalledWith("/api/stream/shipyard/spawn", expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({ Authorization: "Bearer jwt-abc" }),
      }),
    );
    expect(fetchMock.mock.calls[0][1]).not.toHaveProperty("credentials");
  });

  it("turns a failed fetch into a network error", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
    const error = await spawnSession().catch((e) => e);
    expect(error).toBeInstanceOf(StreamRequestError);
    expect(error.status).toBe(0);
    expect(error.message).toBe(MSG_NETWORK);
  });

  it("rejects with 401 and never calls fetch when not logged in", async () => {
    vi.stubGlobal("localStorage", { getItem: () => null });
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await expect(spawnSession()).rejects.toMatchObject({ status: 401, message: MSG_LOGIN_REQUIRED });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("keeps health public (no Authorization header)", async () => {
    vi.stubGlobal("localStorage", { getItem: () => null });
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ configured: true }) });
    vi.stubGlobal("fetch", fetchMock);
    await fetchHealth();
    expect(fetchMock.mock.calls[0][1].headers).not.toHaveProperty("Authorization");
  });

  it("terminates with sendBeacon carrying the token in the body", async () => {
    const sendBeacon = vi.fn().mockReturnValue(true);
    const fetchMock = vi.fn();
    vi.stubGlobal("navigator", { sendBeacon });
    vi.stubGlobal("fetch", fetchMock);
    terminateSession(SID);
    const [url, body] = sendBeacon.mock.calls[0];
    expect(url).toBe(`/api/stream/shipyard/terminate/${SID}`);
    expect(JSON.parse(await body.text())).toEqual({ token: "jwt-abc" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("falls back to a keepalive fetch with the Bearer header when sendBeacon is refused", () => {
    vi.stubGlobal("navigator", { sendBeacon: vi.fn().mockReturnValue(false) });
    const fetchMock = vi.fn().mockResolvedValue({});
    vi.stubGlobal("fetch", fetchMock);
    terminateSession(SID);
    expect(fetchMock).toHaveBeenCalledWith(
      `/api/stream/shipyard/terminate/${SID}`,
      expect.objectContaining({ keepalive: true, headers: { Authorization: "Bearer jwt-abc" } }),
    );
  });

  it("does nothing on terminate without a token", () => {
    vi.stubGlobal("localStorage", { getItem: () => null });
    const sendBeacon = vi.fn();
    vi.stubGlobal("navigator", { sendBeacon });
    terminateSession(SID);
    expect(sendBeacon).not.toHaveBeenCalled();
  });
});

describe("loginUrl", () => {
  it("returns to the stream page after login", () => {
    expect(loginUrl()).toBe("/login?next=%2Fproduct%2F3d-space%2Fmasbate-shipyard%2Fstream");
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
