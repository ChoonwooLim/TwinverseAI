/**
 * Administrator-only Unreal Engine 5.8 MetaHuman source archive download block.
 * Render this component only when the signed-in viewer is an administrator.
 */
import { useEffect, useState } from "react";
import axios from "axios";
import api from "../services/api";
import { formatFileSize } from "./characterShowroomLogic";
import styles from "../pages/product/CharacterViewerPage.module.css";

function sourceErrorMessage(status) {
  if (status === 404) return "소스 파일이 아직 서버에 등록되지 않았습니다.";
  if (status === 403 || status === 401) return "관리자 권한이 필요합니다.";
  return "다운로드 링크를 발급하지 못했습니다. 잠시 후 다시 시도해 주세요.";
}

export default function CharacterSourceCard({ preset }) {
  const source = preset?.source;
  const presetId = preset?.id;
  const [info, setInfo] = useState({ status: "loading", exists: false, sizeBytes: null, filename: "" });
  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!presetId || !source || typeof source !== "object") return undefined;
    let alive = true;
    const controller = new AbortController();
    setInfo({ status: "loading", exists: false, sizeBytes: null, filename: "" });
    setError("");

    api
      .get(`/api/presets/source/${encodeURIComponent(presetId)}/info`, { signal: controller.signal })
      .then(({ data }) => {
        if (!alive) return;
        setInfo({
          status: "ready",
          exists: Boolean(data?.exists),
          sizeBytes: typeof data?.size_bytes === "number" ? data.size_bytes : null,
          filename: typeof data?.filename === "string" ? data.filename : "",
        });
      })
      .catch((err) => {
        if (!alive || axios.isCancel(err)) return;
        setInfo({ status: "error", exists: false, sizeBytes: null, filename: "" });
      });

    return () => {
      alive = false;
      controller.abort();
    };
  }, [presetId, source]);

  if (!source || typeof source !== "object" || source.access !== "admin") return null;

  const isAvailable = info.status === "ready" && info.exists;
  const isMissing = info.status === "error" || (info.status === "ready" && !info.exists);
  const sizeText =
    info.status === "loading"
      ? "용량 확인 중…"
      : isAvailable
        ? formatFileSize(info.sizeBytes) || source.sizeLabel || "zip 아카이브"
        : "용량 확인 불가";

  const handleDownload = async () => {
    if (!isAvailable) return;
    setError("");
    setDownloading(true);
    try {
      const { data } = await api.post(`/api/presets/source/${encodeURIComponent(presetId)}/link`);
      if (!data?.url || typeof data.url !== "string" || !data.url.startsWith("/api/presets/source/")) {
        setError("다운로드 링크를 발급하지 못했습니다. 잠시 후 다시 시도해 주세요.");
        return;
      }
      // Native browser download so large 0.5~1.5GB zip files stream with Range resume support.
      const anchor = document.createElement("a");
      anchor.href = data.url;
      anchor.download = data.filename || info.filename || `${presetId}-ue58-source.zip`;
      anchor.rel = "noopener";
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
    } catch (err) {
      setError(sourceErrorMessage(err?.response?.status));
    } finally {
      setDownloading(false);
    }
  };

  const disabled = downloading || !isAvailable;
  const buttonLabel = downloading
    ? "다운로드 링크 준비 중…"
    : info.status === "loading"
      ? "확인 중…"
      : isMissing
        ? "준비 중"
        : source.label || "언리얼 5.8 메타휴먼 소스 (zip)";

  return (
    <section id="character-source" className={styles.sourceCard} aria-labelledby="character-source-heading">
      <div className={styles.sourceHead}>
        <h2 id="character-source-heading" className={styles.blockTitle}>
          원본 소스 다운로드
        </h2>
        <span className={styles.adminPill}>관리자 전용</span>
      </div>

      <p className={styles.sourceTitle}>{source.label || "언리얼 5.8 메타휴먼 소스 (zip)"}</p>

      <div className={styles.sourceMetaRow}>
        <span className={styles.sourceSize}>{sizeText}</span>
        {isAvailable && info.filename && <span className={styles.sourceFilename}>{info.filename}</span>}
      </div>

      {source.contents && <p className={styles.sourceNote}>{source.contents}</p>}
      <p className={styles.sourceInstall}>
        설치 방법: 압축을 푼 뒤 언리얼 프로젝트의 <code>Content</code> 폴더에 병합하세요.
      </p>

      {error && (
        <p className={styles.sourceError} role="alert">
          {error}
        </p>
      )}

      <button
        type="button"
        className={styles.sourceButton}
        onClick={handleDownload}
        disabled={disabled}
      >
        <svg className={styles.sourceIcon} viewBox="0 0 16 16" aria-hidden="true" focusable="false">
          <path
            d="M8 2.25v7.5m0 0L5.25 7m2.75 2.75L10.75 7M3 12.75h10"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
        <span>{buttonLabel}</span>
      </button>
    </section>
  );
}
