/**
 * Browser side of the public pixel-streaming launcher (/api/stream/*).
 * Same-origin relative URLs; the visitor is identified by an httpOnly cookie the backend sets,
 * so every call sends credentials. Plain functions only (no React, no three.js).
 */

export const STREAM_APP = "shipyard";
export const STREAM_BASE = "/api/stream";
export const POLL_INTERVAL_MS = 2000;
export const HEARTBEAT_INTERVAL_MS = 20000;
export const START_TIMEOUT_S = 120;

const SESSION_RE = /^session_[0-9a-f]{12}$/;

export const MSG_NETWORK = "서버에 연결하지 못했습니다. 네트워크 연결을 확인한 뒤 다시 시도해 주세요.";
export const MSG_NOT_CONFIGURED = "픽셀 스트리밍이 아직 설정되지 않았습니다.";
export const MSG_ENDED = "스트리밍 세션이 종료되었습니다. 다시 시작해 주세요.";
export const MSG_TIMEOUT = "준비 시간이 너무 오래 걸려 중단했습니다. 잠시 후 다시 시도해 주세요.";

export class StreamRequestError extends Error {
  constructor(status, message) {
    super(message);
    this.name = "StreamRequestError";
    this.status = status;
  }
}

export function streamUrl(action, sessionId, app = STREAM_APP) {
  if (action === "spawn") return `${STREAM_BASE}/${app}/spawn`;
  if (!SESSION_RE.test(sessionId ?? "")) throw new Error(`Invalid session id: ${sessionId}`);
  return `${STREAM_BASE}/${app}/${action}/${sessionId}`;
}

/** Korean message for a failed response: the backend's own detail when it is a sentence, else a generic one. */
export function errorMessage(status, body) {
  const detail = body && typeof body.detail === "string" ? body.detail : "";
  if (status === 404 && detail) return MSG_ENDED;
  if (detail && /[가-힣]/.test(detail)) return detail;
  if (status === 429) return "요청이 너무 잦습니다. 잠시 후 다시 시도해 주세요.";
  return MSG_NETWORK;
}

async function request(method, url) {
  let res;
  try {
    res = await fetch(url, { method, credentials: "include", headers: { Accept: "application/json" }, cache: "no-store" });
  } catch {
    throw new StreamRequestError(0, MSG_NETWORK);
  }
  let body = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  if (!res.ok || !body) throw new StreamRequestError(res.status, errorMessage(res.status, body));
  return body;
}

export const fetchHealth = () => request("GET", `${STREAM_BASE}/health`);
export const spawnSession = () => request("POST", streamUrl("spawn"));
export const getStatus = (sessionId) => request("GET", streamUrl("status", sessionId));
export const sendHeartbeat = (sessionId) => request("POST", streamUrl("heartbeat", sessionId));

/** Best-effort terminate that survives page unload (sendBeacon, falling back to a keepalive fetch). */
export function terminateSession(sessionId) {
  let url;
  try {
    url = streamUrl("terminate", sessionId);
  } catch {
    return;
  }
  try {
    if (typeof navigator !== "undefined" && navigator.sendBeacon?.(url)) return;
  } catch {
    // Fall through to fetch.
  }
  try {
    fetch(url, { method: "POST", credentials: "include", keepalive: true }).catch(() => {});
  } catch {
    // Nothing else to try; the server stops the session ~90 s after the last heartbeat.
  }
}

/** Internal site paths open in the same tab via the router; anything else is an external URL. */
export function isInternalPath(url) {
  return typeof url === "string" && url.startsWith("/") && !url.startsWith("//");
}
