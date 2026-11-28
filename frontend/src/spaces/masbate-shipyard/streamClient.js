/**
 * Browser side of the pixel-streaming launcher (/api/stream/*), for logged-in users only.
 * Same-origin relative URLs; every session call sends the site's JWT as `Authorization: Bearer`.
 * navigator.sendBeacon cannot set headers, so terminate puts the token in the request body.
 * Plain functions only (no React, no three.js).
 */
import { readToken } from "../../services/session";

export const STREAM_APP = "shipyard";
export const STREAM_BASE = "/api/stream";
export const POLL_INTERVAL_MS = 2000;
export const HEARTBEAT_INTERVAL_MS = 20000;
export const START_TIMEOUT_S = 120;

const SESSION_RE = /^session_[0-9a-f]{12}$/;
const APP_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;

export const STREAM_PAGE_PATH = "/product/3d-space/masbate-shipyard/stream";
export const MSG_LOGIN_REQUIRED = "로그인한 사용자만 이용할 수 있습니다.";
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
  if (!APP_RE.test(app ?? "")) throw new Error(`Invalid stream app: ${app}`);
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

/** Login page URL that returns the user to the stream page afterwards. */
export function loginUrl(next = STREAM_PAGE_PATH) {
  return `/login?next=${encodeURIComponent(next)}`;
}

async function request(method, url, { auth = true } = {}) {
  const headers = { Accept: "application/json" };
  if (auth) {
    const token = readToken();
    if (!token) throw new StreamRequestError(401, MSG_LOGIN_REQUIRED);
    headers.Authorization = `Bearer ${token}`;
  }
  let res;
  try {
    res = await fetch(url, { method, headers, cache: "no-store" });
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

export const fetchHealth = () => request("GET", `${STREAM_BASE}/health`, { auth: false });
export const spawnSession = (app = STREAM_APP) => request("POST", streamUrl("spawn", undefined, app));
export const getStatus = (sessionId, app = STREAM_APP) => request("GET", streamUrl("status", sessionId, app));
export const sendHeartbeat = (sessionId, app = STREAM_APP) => request("POST", streamUrl("heartbeat", sessionId, app));

/** Best-effort terminate that survives page unload (sendBeacon with the token in the body, else a keepalive fetch). */
export function terminateSession(sessionId, app = STREAM_APP) {
  let url;
  try {
    url = streamUrl("terminate", sessionId, app);
  } catch {
    return;
  }
  const token = readToken();
  if (!token) return;
  try {
    const body = new Blob([JSON.stringify({ token })], { type: "text/plain;charset=UTF-8" });
    if (typeof navigator !== "undefined" && navigator.sendBeacon?.(url, body)) return;
  } catch {
    // Fall through to fetch.
  }
  try {
    fetch(url, { method: "POST", headers: { Authorization: `Bearer ${token}` }, keepalive: true }).catch(() => {});
  } catch {
    // Nothing else to try; the server stops the session ~90 s after the last heartbeat.
  }
}

/** Internal site paths open in the same tab via the router; anything else is an external URL. */
export function isInternalPath(url) {
  return typeof url === "string" && url.startsWith("/") && !url.startsWith("//");
}
