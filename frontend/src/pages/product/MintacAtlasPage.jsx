import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { ensureSession, readToken } from "../../services/session";
import styles from "./Product.module.css";

const API = "/api/presets/mintac";
const VIEW = API + "/view/index.html";
const CHECK_INTERVAL = 75000;

export default function MintacAtlasPage() {
  const [viewer, setViewer] = useState({ status: "loading", canUpload: false });
  const [uploading, setUploading] = useState(false);
  const [notice, setNotice] = useState("");
  const [file, setFile] = useState(null);
  const [fullMode, setFullMode] = useState(null);
  const mapShell = useRef(null);
  const mapFrame = useRef(null);
  const fullButton = useRef(null);

  const closeExpanded = useCallback(() => {
    setFullMode(null);
    fullButton.current?.focus();
  }, []);

  useEffect(() => {
    const sync = () => {
      if (mapShell.current && document.fullscreenElement === mapShell.current) setFullMode("native");
      else setFullMode((mode) => mode === "native" ? null : mode);
    };
    document.addEventListener("fullscreenchange", sync);
    return () => document.removeEventListener("fullscreenchange", sync);
  }, []);

  useEffect(() => {
    if (fullMode !== "expanded") return;
    const priorOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onEscape = (event) => {
      if (event.key === "Escape" && !event.defaultPrevented) {
        event.preventDefault();
        closeExpanded();
      }
    };
    // The protected map is same-origin, so Escape remains available while it has focus.
    const frame = mapFrame.current;
    let childWindow;
    const listenInFrame = () => {
      try {
        childWindow?.removeEventListener("keydown", onEscape);
        childWindow = frame?.contentWindow;
        childWindow?.addEventListener("keydown", onEscape);
      } catch { /* The visible exit button remains available. */ }
    };
    listenInFrame();
    frame?.addEventListener("load", listenInFrame);
    window.addEventListener("keydown", onEscape);
    return () => {
      document.body.style.overflow = priorOverflow;
      window.removeEventListener("keydown", onEscape);
      frame?.removeEventListener("load", listenInFrame);
      try { childWindow?.removeEventListener("keydown", onEscape); } catch { /* Already detached. */ }
    };
  }, [fullMode, closeExpanded]);

  useEffect(() => {
    if (viewer.status !== "ready") setFullMode(null);
  }, [viewer.status]);

  const toggleFullscreen = async () => {
    const shell = mapShell.current;
    if (!shell) return;
    if (fullMode === "expanded") {
      closeExpanded();
      return;
    }
    if (document.fullscreenElement === shell) {
      try { await document.exitFullscreen(); } catch { /* Escape can exit native fullscreen. */ }
      fullButton.current?.focus();
      return;
    }
    if (shell.requestFullscreen && document.fullscreenEnabled) {
      try {
        await shell.requestFullscreen();
        return;
      } catch { /* Browsers that cannot enter fullscreen use an expanded view. */ }
    }
    if (mapShell.current === shell) setFullMode("expanded");
  };

  const check = useCallback(async (signal) => {
    try {
      if ((await ensureSession({ minValiditySec: 30 })) !== "valid") {
        if (!signal?.aborted) setViewer({ status: "sign-in", canUpload: false });
        return;
      }
      const token = readToken();
      const response = await fetch(API + "/session", {
        method: "POST", signal, cache: "no-store",
        headers: { Authorization: "Bearer " + token },
      });
      if (response.status === 401 || response.status === 403) {
        if (!signal?.aborted) setViewer({ status: "sign-in", canUpload: false });
        return;
      }
      if (!response.ok) throw new Error("Atlas check failed");
      const state = await response.json();
      if (signal?.aborted) return;
      if (readToken() !== token) {
        setViewer({ status: "sign-in", canUpload: false });
        return;
      }
      setViewer({ status: state.ready ? "ready" : "waiting", canUpload: state.can_upload === true });
    } catch (error) {
      if (!signal?.aborted) setViewer({ status: "unavailable", canUpload: false });
    }
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    const refresh = () => { void check(controller.signal); };
    const storageChanged = (event) => {
      if (event.key === "token" || event.key === null) {
        if (!readToken()) setViewer({ status: "sign-in", canUpload: false });
        else refresh();
      }
    };
    refresh();
    const id = window.setInterval(refresh, CHECK_INTERVAL);
    window.addEventListener("focus", refresh);
    window.addEventListener("storage", storageChanged);
    return () => {
      controller.abort();
      window.clearInterval(id);
      window.removeEventListener("focus", refresh);
      window.removeEventListener("storage", storageChanged);
    };
  }, [check]);
  const onUpload = async (e) => {
    e.preventDefault();
    if (!file || uploading) return;
    setUploading(true);
    setNotice("");
    try {
      const response = await fetch(API + "/bundle", {
        method: "POST", cache: "no-store", body: file,
        headers: { Authorization: "Bearer " + readToken(), "Content-Type": "application/zip" },
      });
      if (!response.ok) {
        setNotice(response.status === 400 ? "지정된 민탁 지도 ZIP 파일과 일치하지 않습니다." : "업로드하지 못했습니다. 관리자 권한과 파일을 확인해 주세요.");
        return;
      }
      setNotice("지도를 설치했습니다.");
      setFile(null);
      await check();
    } catch {
      setNotice("네트워크 오류로 지도를 설치하지 못했습니다.");
    } finally {
      setUploading(false);
    }
  };
  return (
    <div className={styles.page}>
      <header className={styles.pageHeader}>
        <span className={styles.overline}>Product · 웹사이트 프리셋</span>
        <h1 className={styles.title}>민탁 해상교통 3D 지도</h1>
        <p className={styles.headerDesc}>TwinverseAI에 로그인한 회원 전용입니다.</p>
      </header>
      <Link to="/product/website" className={styles.textLink}>웹사이트 프리셋 목록</Link>
      <section className={styles.section} aria-label="민탁 지도">
        {viewer.status === "loading" && <p role="status">열람 권한을 확인하는 중입니다.</p>}
        {viewer.status === "sign-in" && <p><Link to="/login" className={styles.textLink}>TwinverseAI 로그인</Link> 후 이 페이지를 다시 열어 주세요.</p>}
        {viewer.status === "unavailable" && <p role="status">지도를 불러오지 못했습니다. <button type="button" onClick={() => check()}>다시 확인</button></p>}
        {viewer.status === "waiting" && <p role="status">관리자가 승인된 지도 파일을 설치하면 열람할 수 있습니다.</p>}
        {viewer.status === "ready" && (
          <div ref={mapShell} style={{
            display: "flex", flexDirection: "column", boxSizing: "border-box",
            ...(fullMode ? { background: "#0b1523", width: "100%", height: "100%", minHeight: 0, overflow: "hidden" } : {}),
            ...(fullMode === "expanded" ? { position: "fixed", inset: 0, zIndex: 2147483000 } : {}),
          }}>
            <div style={{
              display: "flex", justifyContent: "flex-end", flexShrink: 0,
              padding: fullMode ? "max(8px, env(safe-area-inset-top)) max(12px, env(safe-area-inset-right)) 8px max(12px, env(safe-area-inset-left))" : "0 0 8px",
              background: fullMode ? "#0b1523" : "transparent",
            }}>
              <button ref={fullButton} type="button" onClick={toggleFullscreen}
                aria-controls="mintac-map-frame" aria-expanded={fullMode !== null}
                style={{ minHeight: 44, padding: "7px 14px", borderRadius: 8, border: "1px solid #7892b0", color: "#f2f7ff", background: "#253e58", fontWeight: 650, cursor: "pointer" }}>
                {fullMode ? "전체화면 닫기" : "전체화면 보기"}
              </button>
            </div>
            <iframe ref={mapFrame} id="mintac-map-frame" title="민탁 해상교통 3D 지도" src={VIEW} referrerPolicy="strict-origin-when-cross-origin"
              style={{ display: "block", width: "100%", border: 0,
                ...(fullMode ? { flex: "1 1 0", minHeight: 0 } : { height: "min(85vh, 1000px)", minHeight: 460, borderRadius: 12 }),
              }} />
          </div>
        )}
        {viewer.canUpload && viewer.status === "waiting" && (
          <form onSubmit={onUpload} style={{ display: "grid", gap: "0.75rem", justifyItems: "start", marginTop: "1rem" }}>
            <label htmlFor="mintac-bundle">관리자용: 승인된 민탁 지도 ZIP 선택</label>
            <input id="mintac-bundle" type="file" accept=".zip,application/zip" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
            <button type="submit" disabled={!file || uploading}>{uploading ? "설치 중…" : "민탁 지도 설치"}</button>
          </form>
        )}
        {notice && <p role="status">{notice}</p>}
      </section>
    </div>
  );
}
