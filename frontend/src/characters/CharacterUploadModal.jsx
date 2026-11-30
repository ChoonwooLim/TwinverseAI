/**
 * Administrator character registration dialog (drag-and-drop 3D model upload).
 * Zero Three.js imports — uses pure format detection from web3dLogic.js.
 */
import { useEffect, useRef, useState } from "react";
import axios from "axios";
import { createCharacter } from "../services/charactersApi";
import { formatFileSize } from "./characterShowroomLogic";
import {
  ALLOWED_EXTRA_EXTENSIONS,
  MAX_UPLOAD_FILE_BYTES,
  MAX_UPLOAD_TOTAL_BYTES,
  SUPPORTED_MODEL_EXTENSIONS,
  SUPPORTED_MODEL_FORMATS,
  classifyExtraFile,
  detectCharacterFormat,
  getExtension,
} from "./web3d/web3dLogic";
import styles from "./CharacterUploadModal.module.css";

async function readFileHeader(file, length = 128) {
  try {
    const slice = file.slice(0, length);
    const buffer = await slice.arrayBuffer();
    return new Uint8Array(buffer);
  } catch {
    return null;
  }
}

function defaultNameFromFile(filename) {
  return filename
    .replace(/\.[^.]+$/, "")
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export default function CharacterUploadModal({ onClose, onUploaded }) {
  const [dragging, setDragging] = useState(false);
  const [modelFile, setModelFile] = useState(null);
  const [detection, setDetection] = useState(null);
  const [extraFiles, setExtraFiles] = useState([]);
  const [thumbnailFile, setThumbnailFile] = useState(null);

  const [name, setName] = useState("");
  const [summary, setSummary] = useState("");
  const [upAxis, setUpAxis] = useState("auto");
  const [tags, setTags] = useState("");
  const [isPublic, setIsPublic] = useState(true);

  const [uploading, setUploading] = useState(false);
  const [uploadPercent, setUploadPercent] = useState(0);
  const [error, setError] = useState("");

  const modelInputRef = useRef(null);
  const extraInputRef = useRef(null);
  const thumbInputRef = useRef(null);
  const abortRef = useRef(null);

  useEffect(() => {
    const onKeyDown = (event) => {
      if (event.key === "Escape" && !uploading) {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      abortRef.current?.abort();
    };
  }, [onClose, uploading]);

  const inspectModelFile = async (file) => {
    setError("");
    if (!file) {
      setModelFile(null);
      setDetection(null);
      return;
    }
    if (file.size > MAX_UPLOAD_FILE_BYTES) {
      setModelFile(file);
      setDetection({
        supported: false,
        reason: `파일 크기(${formatFileSize(file.size)})가 단일 파일 제한(500 MB)을 초과했습니다.`,
      });
      return;
    }
    const header = await readFileHeader(file, 256);
    const result = detectCharacterFormat(file.name, header);
    setModelFile(file);
    setDetection(result);
    if (result.supported && !name.trim()) {
      setName(defaultNameFromFile(file.name));
    }
  };

  const addCompanionFiles = (fileList) => {
    const incoming = Array.from(fileList || []);
    if (incoming.length === 0) return;
    const rejected = [];
    setExtraFiles((prev) => {
      const existingNames = new Set(prev.map((f) => f.name.toLowerCase()));
      const next = [...prev];
      for (const f of incoming) {
        if (modelFile && f.name.toLowerCase() === modelFile.name.toLowerCase()) continue;
        const info = classifyExtraFile(f.name);
        if (!info.allowed) {
          rejected.push(f.name);
          continue;
        }
        if (f.size > MAX_UPLOAD_FILE_BYTES) {
          rejected.push(`${f.name} (500MB 초과)`);
          continue;
        }
        if (!existingNames.has(f.name.toLowerCase())) {
          existingNames.add(f.name.toLowerCase());
          next.push(f);
        }
      }
      return next;
    });
    if (rejected.length > 0) {
      setError(`지원하지 않거나 크기를 초과한 추가 파일을 제외했습니다: ${rejected.join(", ")}`);
    }
  };

  const handleDroppedFiles = async (fileList) => {
    const files = Array.from(fileList || []);
    if (files.length === 0) return;
    setError("");

    // If multiple files are dropped (e.g. OBJ + MTL + PNGs), auto-pick the main 3D model file.
    if (files.length === 1) {
      await inspectModelFile(files[0]);
      return;
    }

    const modelCandidate = files.find((f) => SUPPORTED_MODEL_EXTENSIONS.includes(getExtension(f.name)));
    if (modelCandidate) {
      await inspectModelFile(modelCandidate);
      const others = files.filter((f) => f !== modelCandidate);
      addCompanionFiles(others);
    } else {
      await inspectModelFile(files[0]);
    }
  };

  const totalBytes =
    (modelFile?.size || 0) +
    extraFiles.reduce((sum, f) => sum + (f.size || 0), 0) +
    (thumbnailFile?.size || 0);

  const canSubmit =
    !uploading &&
    Boolean(modelFile) &&
    Boolean(detection?.supported) &&
    Boolean(name.trim()) &&
    totalBytes <= MAX_UPLOAD_TOTAL_BYTES;

  const handleSubmit = async (event) => {
    event.preventDefault();
    if (!canSubmit) return;

    if (totalBytes > MAX_UPLOAD_TOTAL_BYTES) {
      setError("전체 파일 크기 합계가 1 GB 제한을 초과했습니다.");
      return;
    }

    setError("");
    setUploading(true);
    setUploadPercent(0);

    const controller = new AbortController();
    abortRef.current = controller;

    const form = new FormData();
    form.append("model", modelFile, modelFile.name);
    for (const extra of extraFiles) {
      form.append("extra_files", extra, extra.name);
    }
    if (thumbnailFile) {
      form.append("thumbnail", thumbnailFile, thumbnailFile.name);
    }
    form.append("name", name.trim());
    form.append("summary", summary.trim());
    form.append("up_axis", upAxis);
    form.append("is_public", isPublic ? "true" : "false");
    const parsedTags = tags
      .split(",")
      .map((t) => t.trim())
      .filter(Boolean);
    form.append("tags", JSON.stringify(parsedTags));

    try {
      const created = await createCharacter(form, {
        signal: controller.signal,
        onUploadProgress: (progressEvent) => {
          if (progressEvent.total && progressEvent.total > 0) {
            setUploadPercent(Math.min(99, Math.round((progressEvent.loaded / progressEvent.total) * 100)));
          }
        },
      });
      setUploadPercent(100);
      onUploaded(created);
    } catch (err) {
      if (axios.isCancel(err)) {
        setError("업로드가 취소되었습니다.");
      } else {
        const status = err?.response?.status;
        const serverDetail = err?.response?.data?.detail;
        if (typeof serverDetail === "string" && /[가-힣]/.test(serverDetail)) {
          setError(serverDetail);
        } else if (status === 413) {
          setError("파일 크기가 서버 허용 한도(단일 500MB / 전체 1GB)를 초과했습니다.");
        } else if (status === 403 || status === 401) {
          setError("관리자 권한이 필요합니다. 다시 로그인해 주세요.");
        } else if (status === 409) {
          setError("이미 같은 ID의 캐릭터가 등록되어 있습니다.");
        } else {
          setError("캐릭터 등록에 실패했습니다. 네트워크 상태와 파일 형식을 확인해 주세요.");
        }
      }
      setUploading(false);
    }
  };

  const handleCancelUpload = () => {
    if (uploading) {
      abortRef.current?.abort();
      setUploading(false);
    } else {
      onClose();
    }
  };

  const formatMeta = detection?.format ? SUPPORTED_MODEL_FORMATS[detection.format] : null;

  return (
    <div
      className={styles.backdrop}
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !uploading) onClose();
      }}
    >
      <div className={styles.dialog} role="dialog" aria-modal="true" aria-labelledby="char-upload-title">
        <div className={styles.header}>
          <div className={styles.titleGroup}>
            <span className={styles.overline}>Admin · 3D Character</span>
            <h2 id="char-upload-title" className={styles.title}>새 캐릭터 등록</h2>
          </div>
          <button
            type="button"
            className={styles.closeBtn}
            onClick={handleCancelUpload}
            aria-label="대화상자 닫기"
          >
            ×
          </button>
        </div>

        <form id="char-upload-form" className={styles.body} onSubmit={handleSubmit}>
          <p className={styles.metahumanNote}>
            <strong>메타휴먼 안내:</strong> 메타휴먼은 언리얼 스트리밍 쇼룸에 따로 넣어야 합니다. 이 창에서는 브라우저 실시간 3D 뷰어로 바로 열 수 있는 모델(GLB, glTF, VRM, FBX, OBJ, DAE, PLY, STL)을 등록합니다.
          </p>

          {/* Drag & Drop Zone */}
          <div
            className={styles.dropzone}
            data-dragging={dragging ? "true" : undefined}
            role="button"
            tabIndex={0}
            onClick={() => modelInputRef.current?.click()}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                modelInputRef.current?.click();
              }
            }}
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              handleDroppedFiles(e.dataTransfer.files);
            }}
          >
            <p className={styles.dropTitle}>
              {modelFile ? "다른 3D 모델 파일로 바꾸기" : "3D 모델 파일을 끌어다 놓거나 클릭해 선택하세요"}
            </p>
            <p className={styles.dropSub}>
              지원 형식: GLB · glTF · VRM · FBX · OBJ(+MTL) · DAE · PLY · STL (파일당 최대 500MB, 총 1GB)
            </p>
            <input
              ref={modelInputRef}
              type="file"
              className={styles.hiddenInput}
              multiple
              onChange={(e) => {
                handleDroppedFiles(e.target.files);
                e.target.value = "";
              }}
            />
          </div>

          {/* Automatic Format Detection Result */}
          {modelFile && detection && (
            <div className={styles.detectCard} data-tone={detection.supported ? "ok" : "error"}>
              <div className={styles.detectHead}>
                <span className={styles.detectBadge}>
                  {detection.supported ? `${detection.badgeLabel} · 브라우저 3D 뷰어` : "지원하지 않는 형식"}
                </span>
                <span className={styles.detectFile}>
                  {modelFile.name} ({formatFileSize(modelFile.size)})
                </span>
              </div>
              <p className={styles.detectText}>
                {detection.supported
                  ? formatMeta?.description || "실시간 3D 뷰어로 바로 렌더링할 수 있는 모델입니다."
                  : detection.reason}
              </p>
            </div>
          )}

          {/* Metadata Fields */}
          <div className={styles.gridTwo}>
            <label className={styles.field}>
              <span className={styles.label}>캐릭터 이름 *</span>
              <input
                className={styles.input}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="예: 사이버 나이트"
                maxLength={120}
                required
                disabled={uploading}
              />
            </label>

            <label className={styles.field}>
              <span className={styles.label}>축 방향 보정</span>
              <select
                className={styles.select}
                value={upAxis}
                onChange={(e) => setUpAxis(e.target.value)}
                disabled={uploading}
              >
                <option value="auto">자동 감지 (권장)</option>
                <option value="y">Y-up (GLB·VRM·표준)</option>
                <option value="z">Z-up (Blender·CAD 원본)</option>
              </select>
            </label>
          </div>

          <label className={styles.field}>
            <span className={styles.label}>설명</span>
            <textarea
              className={styles.textarea}
              value={summary}
              onChange={(e) => setSummary(e.target.value)}
              placeholder="캐릭터 용도, 외형, 포함된 동작 등에 대한 간단한 설명을 적어 주세요."
              maxLength={2000}
              disabled={uploading}
            />
          </label>

          <label className={styles.field}>
            <span className={styles.label}>태그 (쉼표로 구분)</span>
            <input
              className={styles.input}
              value={tags}
              onChange={(e) => setTags(e.target.value)}
              placeholder="예: 로봇, VRM, 아바타"
              disabled={uploading}
            />
          </label>

          {/* Optional Companion Files (Textures, MTL, Buffers, Extra Animations) */}
          <div className={styles.extraBox}>
            <div className={styles.extraHead}>
              <span className={styles.label}>
                추가 파일 (텍스처 · MTL · .bin · 추가 동작 BVH/FBX/GLB) — 선택
              </span>
              <button
                type="button"
                className={styles.smallActionBtn}
                disabled={uploading}
                onClick={() => extraInputRef.current?.click()}
              >
                파일 추가
              </button>
              <input
                ref={extraInputRef}
                type="file"
                multiple
                accept={ALLOWED_EXTRA_EXTENSIONS.join(",")}
                className={styles.hiddenInput}
                onChange={(e) => {
                  addCompanionFiles(e.target.files);
                  e.target.value = "";
                }}
              />
            </div>

            {extraFiles.length > 0 && (
              <ul className={styles.extraList}>
                {extraFiles.map((file, idx) => {
                  const info = classifyExtraFile(file.name);
                  return (
                    <li key={`${file.name}-${idx}`} className={styles.extraItem}>
                      <span className={styles.extraRole}>{info.label}</span>
                      <span className={styles.extraName}>{file.name}</span>
                      <span className={styles.extraSize}>{formatFileSize(file.size)}</span>
                      <button
                        type="button"
                        className={styles.removeBtn}
                        disabled={uploading}
                        aria-label={`${file.name} 제거`}
                        onClick={() => setExtraFiles((prev) => prev.filter((_, i) => i !== idx))}
                      >
                        ×
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          {/* Optional Thumbnail Upload */}
          <div className={styles.extraBox}>
            <div className={styles.extraHead}>
              <span className={styles.label}>
                썸네일 이미지 (선택 — 비워 두면 3D 뷰어 첫 화면에서 자동 저장)
              </span>
              <button
                type="button"
                className={styles.smallActionBtn}
                disabled={uploading}
                onClick={() => thumbInputRef.current?.click()}
              >
                {thumbnailFile ? "이미지 변경" : "이미지 선택"}
              </button>
              <input
                ref={thumbInputRef}
                type="file"
                accept=".png,.jpg,.jpeg,.webp"
                className={styles.hiddenInput}
                onChange={(e) => {
                  setThumbnailFile(e.target.files?.[0] || null);
                  e.target.value = "";
                }}
              />
            </div>
            {thumbnailFile && (
              <div className={styles.extraItem}>
                <span className={styles.extraRole}>썸네일</span>
                <span className={styles.extraName}>{thumbnailFile.name}</span>
                <span className={styles.extraSize}>{formatFileSize(thumbnailFile.size)}</span>
                <button
                  type="button"
                  className={styles.removeBtn}
                  disabled={uploading}
                  aria-label="썸네일 제거"
                  onClick={() => setThumbnailFile(null)}
                >
                  ×
                </button>
              </div>
            )}
          </div>

          <label className={styles.checkboxRow}>
            <input
              type="checkbox"
              checked={isPublic}
              onChange={(e) => setIsPublic(e.target.checked)}
              disabled={uploading}
            />
            <span>모든 방문자에게 공개 (해제 시 관리자만 볼 수 있는 비공개로 등록)</span>
          </label>

          {uploading && (
            <div className={styles.progressBox} role="status" aria-live="polite">
              <div className={styles.progressMeta}>
                <span>서버에 캐릭터 등록하는 중…</span>
                <span>{uploadPercent}%</span>
              </div>
              <div
                className={styles.progressTrack}
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={uploadPercent}
              >
                <div
                  className={styles.progressFill}
                  style={{ transform: `scaleX(${Math.max(0.03, uploadPercent / 100)})` }}
                />
              </div>
            </div>
          )}

          {error && (
            <p className={styles.errorBox} role="alert">
              {error}
            </p>
          )}
        </form>

        <div className={styles.footer}>
          <button type="button" className={styles.cancelBtn} onClick={handleCancelUpload}>
            {uploading ? "업로드 취소" : "닫기"}
          </button>
          <button
            type="submit"
            form="char-upload-form"
            className={styles.submitBtn}
            disabled={!canSubmit}
          >
            {uploading ? "등록 중…" : "캐릭터 등록"}
          </button>
        </div>
      </div>
    </div>
  );
}
