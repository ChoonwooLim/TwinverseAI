/**
 * Full Web3D character viewer page body (lazy-loaded chunk).
 * Reuses the split layout from CharacterViewerPage.module.css so MetaHuman and Web3D
 * characters share one cohesive studio experience.
 */
import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  createCharacterDownloadLink,
  deleteCharacter,
  updateCharacter,
  uploadCharacterThumbnail,
} from "../../services/charactersApi";
import { useReducedMotion } from "../../spaces/useMediaQuery";
import { formatDuration, formatFileSize } from "../characterShowroomLogic";
import Web3DStage from "./Web3DStage";
import { createWeb3DController } from "./web3dScene";
import {
  WEB3D_SPEED_OPTIONS,
  createInitialWeb3DState,
  formatExpressionLabel,
  formatInteger,
  resolveCharacterViewer,
  web3dReducer,
} from "./web3dLogic";
import productStyles from "../../pages/product/Product.module.css";
import pageStyles from "../../pages/product/CharacterViewerPage.module.css";
import styles from "./Web3DCharacterView.module.css";

const AXIS_LABELS = {
  auto: "자동 감지",
  y: "Y-up (표준)",
  z: "Z-up (Blender·CAD)",
};

export default function Web3DCharacterView({
  character: initialCharacter,
  isAdmin = false,
  autoStart = false,
}) {
  const navigate = useNavigate();
  const reducedMotion = useReducedMotion();

  const [character, setCharacter] = useState(initialCharacter);
  const [loadNonce, setLoadNonce] = useState(autoStart ? 1 : 0);
  const [state, dispatch] = useReducer(
    web3dReducer,
    { reducedMotion, autoStart },
    (opts) => createInitialWeb3DState(opts),
  );

  // Admin management state
  const [editing, setEditing] = useState(false);
  const [editName, setEditName] = useState(initialCharacter.name || "");
  const [editSummary, setEditSummary] = useState(initialCharacter.summary || "");
  const [editUpAxis, setEditUpAxis] = useState(initialCharacter.up_axis || "auto");
  const [editTags, setEditTags] = useState((initialCharacter.tags || []).join(", "));
  const [editPublic, setEditPublic] = useState(Boolean(initialCharacter.is_public));
  const [savingEdit, setSavingEdit] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [capturingThumb, setCapturingThumb] = useState(false);
  const [adminNotice, setAdminNotice] = useState({ type: "", text: "" });
  const [downloadingFile, setDownloadingFile] = useState("");
  const [downloadError, setDownloadError] = useState("");

  const canvasHostRef = useRef(null);
  const controllerRef = useRef(null);
  const autoThumbDoneRef = useRef(Boolean(initialCharacter.thumbnail_file));
  const characterRef = useRef(character);

  useEffect(() => {
    characterRef.current = character;
  }, [character]);

  const disposeController = useCallback(() => {
    if (controllerRef.current) {
      controllerRef.current.dispose();
      controllerRef.current = null;
    }
  }, []);

  const uploadCapturedThumbnail = useCallback(
    async (silent = true) => {
      const ctrl = controllerRef.current;
      const current = characterRef.current;
      if (!ctrl || !current?.id) return;
      if (!silent) {
        setCapturingThumb(true);
        setAdminNotice({ type: "", text: "" });
      }
      try {
        const blob = await ctrl.captureThumbnailBlob();
        if (!blob) {
          if (!silent) setAdminNotice({ type: "error", text: "화면 캡처에 실패했습니다." });
          return;
        }
        const updated = await uploadCharacterThumbnail(current.id, blob, "thumbnail.jpg");
        setCharacter((prev) => ({
          ...prev,
          thumbnail_file: updated.thumbnail_file,
          thumbnail_url: updated.thumbnail_url ? `${updated.thumbnail_url}${updated.thumbnail_url.includes("?") ? "&" : "?"}v=${Date.now()}` : null,
          updated_at: updated.updated_at,
        }));
        if (!silent) setAdminNotice({ type: "ok", text: "현재 화면을 썸네일로 저장했습니다." });
      } catch {
        if (!silent) setAdminNotice({ type: "error", text: "썸네일을 저장하지 못했습니다." });
      } finally {
        if (!silent) setCapturingThumb(false);
      }
    },
    [],
  );

  // Mount & dispose the Three.js WebGL studio whenever loadNonce > 0
  useEffect(() => {
    if (loadNonce <= 0) {
      disposeController();
      return undefined;
    }
    const host = canvasHostRef.current;
    if (!host) return undefined;

    let alive = true;
    disposeController();

    const ctrl = createWeb3DController({
      container: host,
      character: characterRef.current,
      reducedMotion,
      onProgress: ({ progress, stageLabel }) => {
        if (alive) dispatch({ type: "LOAD_PROGRESS", progress, stageLabel });
      },
      onReady: ({ clips, skippedExtraCount, expressions, stats }) => {
        if (!alive) return;
        dispatch({
          type: "LOAD_READY",
          clips,
          skippedExtraCount,
          expressions,
          stats,
        });
      },
      onError: (err) => {
        if (alive) dispatch({ type: "LOAD_ERROR", error: err });
      },
      onFirstRender: () => {
        if (!alive) return;
        // Auto-capture first frame thumbnail for admin-registered characters without a thumbnail
        if (isAdmin && !autoThumbDoneRef.current && !characterRef.current?.thumbnail_file) {
          autoThumbDoneRef.current = true;
          uploadCapturedThumbnail(true);
        }
      },
    });
    controllerRef.current = ctrl;

    return () => {
      alive = false;
      ctrl.dispose();
      if (controllerRef.current === ctrl) controllerRef.current = null;
    };
  }, [loadNonce, character.id, character.up_axis, character.model_url, reducedMotion, isAdmin, disposeController, uploadCapturedThumbnail]);

  const handleStart = useCallback(() => {
    dispatch({ type: "START_LOAD", stageLabel: "3D 뷰어 초기화 중…" });
    setLoadNonce((n) => n + 1);
  }, []);

  const handleResetIdle = useCallback(() => {
    disposeController();
    setLoadNonce(0);
    dispatch({ type: "RESET_IDLE" });
  }, [disposeController]);

  const handleToggleView = useCallback((view) => {
    dispatch({ type: "SET_VIEW", view });
    controllerRef.current?.setView(view);
  }, []);

  const handleResetFront = useCallback(() => {
    dispatch({ type: "SET_AUTOROTATE", on: false });
    dispatch({ type: "SET_VIEW", view: "full" });
    controllerRef.current?.resetFront();
  }, []);

  const handleToggleAutoRotate = useCallback((on) => {
    dispatch({ type: "SET_AUTOROTATE", on });
    controllerRef.current?.setAutoRotate(on);
  }, []);

  const handleSelectClip = useCallback((index) => {
    dispatch({ type: "SET_CLIP", index });
    controllerRef.current?.playClip(index, { crossfade: true });
  }, []);

  const handleStepClip = useCallback(
    (delta) => {
      if (state.clips.length === 0) return;
      const current = state.activeClipIndex < 0 ? 0 : state.activeClipIndex;
      const next = (current + delta + state.clips.length) % state.clips.length;
      handleSelectClip(next);
    },
    [state.clips.length, state.activeClipIndex, handleSelectClip],
  );

  const handleTogglePause = useCallback((paused) => {
    dispatch({ type: "SET_PAUSED", on: paused });
    controllerRef.current?.setPaused(paused);
  }, []);

  const handleToggleLoop = useCallback((loop) => {
    dispatch({ type: "SET_LOOP", loop });
    controllerRef.current?.setLoop(loop);
  }, []);

  const handleChangeRate = useCallback((rate) => {
    dispatch({ type: "SET_RATE", rate });
    controllerRef.current?.setRate(rate);
  }, []);

  const handleSelectExpression = useCallback((name) => {
    dispatch({ type: "SET_EXPRESSION", name });
    controllerRef.current?.setExpression(name);
  }, []);

  const handleDownloadFile = async (filename) => {
    setDownloadError("");
    setDownloadingFile(filename);
    try {
      const data = await createCharacterDownloadLink(character.id, filename);
      if (!data?.url || !data.url.startsWith("/api/characters/")) {
        setDownloadError("다운로드 링크를 발급하지 못했습니다.");
        return;
      }
      const anchor = document.createElement("a");
      anchor.href = data.url;
      anchor.download = data.filename || filename;
      anchor.rel = "noopener";
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
    } catch (err) {
      const code = err?.response?.status;
      setDownloadError(
        code === 403 || code === 401
          ? "관리자 권한이 필요합니다."
          : "파일을 내려받지 못했습니다. 잠시 후 다시 시도해 주세요.",
      );
    } finally {
      setDownloadingFile("");
    }
  };

  const handleSaveEdit = async (event) => {
    event.preventDefault();
    if (!editName.trim()) {
      setAdminNotice({ type: "error", text: "캐릭터 이름을 입력해 주세요." });
      return;
    }
    setSavingEdit(true);
    setAdminNotice({ type: "", text: "" });
    try {
      const parsedTags = editTags
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean);
      const updated = await updateCharacter(character.id, {
        name: editName.trim(),
        summary: editSummary.trim(),
        up_axis: editUpAxis,
        is_public: editPublic,
        tags: parsedTags,
      });
      const needsReload =
        loadNonce > 0 &&
        (updated.up_axis !== character.up_axis || updated.model_url !== character.model_url);
      if (needsReload) {
        dispatch({ type: "START_LOAD", stageLabel: "변경된 설정으로 다시 불러오는 중…" });
      }
      setCharacter(updated);
      setEditing(false);
      setAdminNotice({ type: "ok", text: "캐릭터 정보를 저장했습니다." });
    } catch (err) {
      setAdminNotice({
        type: "error",
        text: err?.response?.data?.detail || "정보를 수정하지 못했습니다.",
      });
    } finally {
      setSavingEdit(false);
    }
  };

  const handleDelete = async () => {
    setDeleting(true);
    setAdminNotice({ type: "", text: "" });
    try {
      disposeController();
      await deleteCharacter(character.id);
      navigate("/product/character", { replace: true });
    } catch (err) {
      setAdminNotice({
        type: "error",
        text: err?.response?.data?.detail || "캐릭터를 삭제하지 못했습니다.",
      });
      setDeleting(false);
    }
  };

  const viewerMeta = resolveCharacterViewer(character);
  const accent = viewerMeta.accent || "#00d4ff";
  const isReady = state.phase === "ready";
  const createdDate = character.created_at ? character.created_at.slice(0, 10) : "";

  return (
    <div className={`${productStyles.page} ${pageStyles.page}`} style={{ "--char-accent": accent }}>
      <div className={pageStyles.topBar}>
        <Link to="/product/character" className={pageStyles.backLink}>
          <span aria-hidden="true">←</span>
          <span>캐릭터 프리셋 목록으로</span>
        </Link>
        <span className={pageStyles.overline}>Product · {viewerMeta.badgeLabel}</span>
      </div>

      <div className={pageStyles.layout}>
        <div className={pageStyles.viewportCol}>
          <Web3DStage
            character={character}
            state={state}
            reducedMotion={reducedMotion}
            canvasHostRef={canvasHostRef}
            onStart={handleStart}
            onCancel={handleResetIdle}
            onRetry={handleStart}
            onResetIdle={handleResetIdle}
            onToggleView={handleToggleView}
            onResetFront={handleResetFront}
            onToggleAutoRotate={handleToggleAutoRotate}
          />
        </div>

        <aside className={pageStyles.panel} aria-label={`${character.name} 캐릭터 정보 및 제어`}>
          {/* Identity */}
          <div className={pageStyles.identity}>
            <div className={styles.badgeRow}>
              <span className={pageStyles.colorChip}>
                <span className={pageStyles.colorDot} aria-hidden="true" />
                <span>{viewerMeta.badgeLabel}</span>
              </span>
              {!character.is_public && <span className={styles.privatePill}>비공개 · 관리자 전용</span>}
            </div>
            <h1 className={pageStyles.name}>{character.name}</h1>
          </div>

          {character.summary && <p className={pageStyles.summary}>{character.summary}</p>}

          {/* Animations Panel */}
          <section className={styles.panelSection} aria-labelledby="web3d-anims-heading">
            <div className={styles.sectionHead}>
              <h2 id="web3d-anims-heading" className={pageStyles.blockTitle}>보유 동작</h2>
              {isReady && (
                <span className={styles.sectionMeta}>총 {state.clips.length}개</span>
              )}
            </div>

            {!isReady ? (
              <p className={styles.emptyNotice}>
                3D 뷰어를 열면 모델에 포함된 동작과 추가 동작 파일을 재생할 수 있습니다.
              </p>
            ) : state.clips.length === 0 ? (
              <p className={styles.emptyNotice}>이 모델에는 동작이 들어 있지 않습니다</p>
            ) : (
              <>
                <div className={styles.transportRow}>
                  <div className={styles.btnRow} role="group" aria-label="동작 재생 제어">
                    <button
                      type="button"
                      className={styles.smallBtn}
                      onClick={() => handleStepClip(-1)}
                      disabled={state.clips.length <= 1}
                    >
                      이전
                    </button>
                    <button
                      type="button"
                      className={styles.smallBtn}
                      aria-pressed={state.paused}
                      onClick={() => handleTogglePause(!state.paused)}
                    >
                      {state.paused ? "재생" : "일시 정지"}
                    </button>
                    <button
                      type="button"
                      className={styles.smallBtn}
                      onClick={() => handleStepClip(1)}
                      disabled={state.clips.length <= 1}
                    >
                      다음
                    </button>
                    <button
                      type="button"
                      className={styles.smallBtn}
                      aria-pressed={state.loop}
                      onClick={() => handleToggleLoop(!state.loop)}
                    >
                      {state.loop ? "반복" : "1회"}
                    </button>
                  </div>

                  <div className={styles.btnRow} role="group" aria-label="재생 속도">
                    {WEB3D_SPEED_OPTIONS.map((opt) => (
                      <button
                        key={opt}
                        type="button"
                        className={styles.smallBtn}
                        aria-pressed={Math.abs(state.rate - opt) < 0.01}
                        onClick={() => handleChangeRate(opt)}
                      >
                        {opt}×
                      </button>
                    ))}
                  </div>
                </div>

                <div className={styles.clipList} role="listbox" aria-label="동작 목록">
                  {state.clips.map((clip) => {
                    const isActive = clip.index === state.activeClipIndex;
                    const dur = formatDuration(clip.duration);
                    return (
                      <button
                        key={clip.id}
                        type="button"
                        role="option"
                        aria-selected={isActive}
                        className={styles.clipRow}
                        title={clip.rawName}
                        onClick={() => handleSelectClip(clip.index)}
                      >
                        <span className={styles.clipDot} aria-hidden="true" />
                        <span className={styles.clipName}>{clip.displayName}</span>
                        {clip.source !== "embedded" && <span className={styles.clipTag}>추가</span>}
                        {dur && <span className={styles.clipDur}>{dur}</span>}
                      </button>
                    );
                  })}
                </div>
              </>
            )}

            {isReady && state.skippedExtraCount > 0 && (
              <p className={styles.subtleNote}>
                추가 동작 파일 {state.skippedExtraCount}개는 본 구조가 일치하지 않아 건너뛰었습니다.
              </p>
            )}
          </section>

          {/* VRM Facial Expressions */}
          {isReady && state.expressions.length > 0 && (
            <section className={styles.panelSection} aria-labelledby="web3d-expr-heading">
              <div className={styles.sectionHead}>
                <h2 id="web3d-expr-heading" className={pageStyles.blockTitle}>표정 (VRM)</h2>
                <span className={styles.sectionMeta}>{state.expressions.length}개</span>
              </div>
              <div className={styles.exprGrid} role="group" aria-label="VRM 표정 선택">
                <button
                  type="button"
                  className={styles.exprChip}
                  aria-pressed={state.activeExpression === "neutral"}
                  onClick={() => handleSelectExpression("neutral")}
                >
                  기본 표정
                </button>
                {state.expressions
                  .filter((name) => name !== "neutral")
                  .map((name) => (
                    <button
                      key={name}
                      type="button"
                      className={styles.exprChip}
                      aria-pressed={state.activeExpression === name}
                      onClick={() => handleSelectExpression(name)}
                    >
                      {formatExpressionLabel(name)}
                    </button>
                  ))}
              </div>
            </section>
          )}

          {/* Model Technical Info Panel */}
          <section className={styles.panelSection} aria-labelledby="web3d-info-heading">
            <h2 id="web3d-info-heading" className={pageStyles.blockTitle}>모델 정보</h2>
            <dl className={styles.statsGrid}>
              <div className={styles.statItem}>
                <dt>형식</dt>
                <dd>{(character.format || "").toUpperCase()}</dd>
              </div>
              <div className={styles.statItem}>
                <dt>파일 크기</dt>
                <dd>{formatFileSize(character.size_bytes) || "-"}</dd>
              </div>
              <div className={styles.statItem}>
                <dt>삼각형 수</dt>
                <dd>{state.stats ? formatInteger(state.stats.triangles) : "-"}</dd>
              </div>
              <div className={styles.statItem}>
                <dt>정점 수</dt>
                <dd>{state.stats ? formatInteger(state.stats.vertices) : "-"}</dd>
              </div>
              <div className={styles.statItem}>
                <dt>본 수</dt>
                <dd>{state.stats ? formatInteger(state.stats.bones) : "-"}</dd>
              </div>
              <div className={styles.statItem}>
                <dt>재질 수</dt>
                <dd>{state.stats ? formatInteger(state.stats.materials) : "-"}</dd>
              </div>
              <div className={styles.statItem}>
                <dt>텍스처 수</dt>
                <dd>{state.stats ? formatInteger(state.stats.textures) : "-"}</dd>
              </div>
              <div className={styles.statItem}>
                <dt>동작 수</dt>
                <dd>{state.stats ? formatInteger(state.stats.clipCount) : "-"}</dd>
              </div>
            </dl>
          </section>

          {/* Profile Details */}
          <dl className={pageStyles.profileList}>
            <div className={pageStyles.profileRow}>
              <dt>축 방향</dt>
              <dd>{AXIS_LABELS[character.up_axis] || character.up_axis}</dd>
            </div>
            <div className={pageStyles.profileRow}>
              <dt>모델 파일</dt>
              <dd>{character.model_file}</dd>
            </div>
            {createdDate && (
              <div className={pageStyles.profileRow}>
                <dt>등록일</dt>
                <dd>{createdDate}</dd>
              </div>
            )}
          </dl>

          {Array.isArray(character.tags) && character.tags.length > 0 && (
            <ul className={pageStyles.tags} aria-label="태그">
              {character.tags.map((tag) => (
                <li key={tag} className={pageStyles.tag}>{tag}</li>
              ))}
            </ul>
          )}

          {/* Administrator-Only Source Download */}
          {isAdmin && (
            <section id="character-source" className={pageStyles.sourceCard} aria-labelledby="web3d-source-heading">
              <div className={pageStyles.sourceHead}>
                <h2 id="web3d-source-heading" className={pageStyles.blockTitle}>원본 파일 다운로드</h2>
                <span className={pageStyles.adminPill}>관리자 전용</span>
              </div>
              <div className={pageStyles.sourceMetaRow}>
                <span className={pageStyles.sourceSize}>{formatFileSize(character.size_bytes)}</span>
                <span className={pageStyles.sourceFilename}>{character.model_file}</span>
              </div>
              {downloadError && (
                <p className={pageStyles.sourceError} role="alert">{downloadError}</p>
              )}
              <button
                type="button"
                className={pageStyles.sourceButton}
                disabled={Boolean(downloadingFile)}
                onClick={() => handleDownloadFile(character.model_file)}
              >
                <svg className={pageStyles.sourceIcon} viewBox="0 0 16 16" aria-hidden="true" focusable="false">
                  <path
                    d="M8 2.25v7.5m0 0L5.25 7m2.75 2.75L10.75 7M3 12.75h10"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
                <span>
                  {downloadingFile === character.model_file
                    ? "다운로드 링크 준비 중…"
                    : `원본 모델 내려받기 (${(character.format || "").toUpperCase()})`}
                </span>
              </button>

              {Array.isArray(character.extra_files) && character.extra_files.length > 0 && (
                <div className={styles.extraDownloadList}>
                  {character.extra_files.map((extra) => (
                    <button
                      key={extra.filename}
                      type="button"
                      className={styles.extraDownloadBtn}
                      disabled={Boolean(downloadingFile)}
                      onClick={() => handleDownloadFile(extra.filename)}
                    >
                      <span>{extra.filename}</span>
                      <span>{formatFileSize(extra.size_bytes)}</span>
                    </button>
                  ))}
                </div>
              )}
            </section>
          )}

          {/* Administrator Edit / Thumbnail / Delete */}
          {isAdmin && (
            <section className={styles.adminBox} aria-labelledby="web3d-admin-heading">
              <div className={pageStyles.sourceHead}>
                <h2 id="web3d-admin-heading" className={pageStyles.blockTitle}>캐릭터 관리</h2>
                <span className={pageStyles.adminPill}>관리자</span>
              </div>

              {adminNotice.text && (
                <p className={adminNotice.type === "error" ? styles.feedbackErr : styles.feedbackOk} role="status">
                  {adminNotice.text}
                </p>
              )}

              {!editing ? (
                <div className={styles.adminActionRow}>
                  <button
                    type="button"
                    className={styles.adminBtn}
                    onClick={() => {
                      setAdminNotice({ type: "", text: "" });
                      setEditing(true);
                    }}
                  >
                    정보 수정
                  </button>
                  {isReady && (
                    <button
                      type="button"
                      className={styles.adminBtn}
                      disabled={capturingThumb}
                      onClick={() => uploadCapturedThumbnail(false)}
                    >
                      {capturingThumb ? "저장 중…" : "현재 화면 썸네일 저장"}
                    </button>
                  )}
                  <button
                    type="button"
                    className={styles.dangerBtn}
                    onClick={() => setConfirmDelete((v) => !v)}
                  >
                    삭제
                  </button>
                </div>
              ) : (
                <form className={styles.editForm} onSubmit={handleSaveEdit}>
                  <label className={styles.field}>
                    <span className={styles.fieldLabel}>이름</span>
                    <input
                      className={styles.input}
                      value={editName}
                      onChange={(e) => setEditName(e.target.value)}
                      maxLength={120}
                      required
                    />
                  </label>
                  <label className={styles.field}>
                    <span className={styles.fieldLabel}>설명</span>
                    <textarea
                      className={styles.textarea}
                      value={editSummary}
                      onChange={(e) => setEditSummary(e.target.value)}
                      maxLength={2000}
                    />
                  </label>
                  <label className={styles.field}>
                    <span className={styles.fieldLabel}>축 방향</span>
                    <select
                      className={styles.select}
                      value={editUpAxis}
                      onChange={(e) => setEditUpAxis(e.target.value)}
                    >
                      <option value="auto">자동 감지</option>
                      <option value="y">Y-up (표준)</option>
                      <option value="z">Z-up (Blender·CAD)</option>
                    </select>
                  </label>
                  <label className={styles.field}>
                    <span className={styles.fieldLabel}>태그 (쉼표로 구분)</span>
                    <input
                      className={styles.input}
                      value={editTags}
                      onChange={(e) => setEditTags(e.target.value)}
                      placeholder="예: 사이버, VRM, 아바타"
                    />
                  </label>
                  <label className={styles.checkboxRow}>
                    <input
                      type="checkbox"
                      checked={editPublic}
                      onChange={(e) => setEditPublic(e.target.checked)}
                    />
                    <span>모든 방문자에게 공개 (해제 시 관리자만 열람)</span>
                  </label>
                  <div className={styles.adminActionRow}>
                    <button type="submit" className={styles.adminBtn} disabled={savingEdit}>
                      {savingEdit ? "저장 중…" : "변경 저장"}
                    </button>
                    <button
                      type="button"
                      className={styles.adminBtn}
                      disabled={savingEdit}
                      onClick={() => setEditing(false)}
                    >
                      취소
                    </button>
                  </div>
                </form>
              )}

              {confirmDelete && (
                <div className={styles.confirmBox} role="alertdialog" aria-label="캐릭터 삭제 확인">
                  <p className={styles.confirmText}>
                    정말 &ldquo;{character.name}&rdquo; 캐릭터를 삭제하시겠습니까? 모델 파일과 추가 파일이 서버에서 영구 삭제됩니다.
                  </p>
                  <div className={styles.adminActionRow}>
                    <button
                      type="button"
                      className={styles.dangerBtn}
                      disabled={deleting}
                      onClick={handleDelete}
                    >
                      {deleting ? "삭제 중…" : "영구 삭제"}
                    </button>
                    <button
                      type="button"
                      className={styles.adminBtn}
                      disabled={deleting}
                      onClick={() => setConfirmDelete(false)}
                    >
                      취소
                    </button>
                  </div>
                </div>
              )}
            </section>
          )}
        </aside>
      </div>
    </div>
  );
}
