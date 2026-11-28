/**
 * Virtualized Unreal Engine animation browser for hundreds of MetaHuman clips.
 * Supports Korean-translated group tabs, instant deferred search, prev/next + ArrowUp/ArrowDown
 * stepping, playback speed (0.5x / 1x / 1.5x), and pause/resume.
 */
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import {
  SPEED_OPTIONS,
  buildAnimationGroups,
  filterAnimations,
  formatDuration,
  stepAnimation,
} from "./characterShowroomLogic";
import styles from "./AnimationBrowser.module.css";

const ROW_HEIGHT = 40;
const LIST_HEIGHT = 320;
const OVERSCAN = 8;

export default function AnimationBrowser({
  isStreaming,
  catalog,
  activeAnimationId,
  paused,
  rate,
  reducedMotion,
  onSelectAnimation,
  onTogglePause,
  onChangeRate,
}) {
  const [selectedGroup, setSelectedGroup] = useState("ALL");
  const [query, setQuery] = useState("");
  const [scrollTop, setScrollTop] = useState(0);
  const deferredQuery = useDeferredValue(query);
  const listRef = useRef(null);

  const animations = catalog?.animations ?? [];
  const groups = useMemo(
    () => buildAnimationGroups(animations, catalog?.declaredGroups),
    [animations, catalog?.declaredGroups],
  );

  // Reset group filter if the current group disappeared after a fresh catalog load.
  useEffect(() => {
    if (selectedGroup !== "ALL" && !groups.some((g) => g.key === selectedGroup)) {
      setSelectedGroup("ALL");
    }
  }, [groups, selectedGroup]);

  const filtered = useMemo(
    () => filterAnimations(animations, { group: selectedGroup, query: deferredQuery }),
    [animations, selectedGroup, deferredQuery],
  );

  // Reset scroll to top when group or search changes.
  useEffect(() => {
    setScrollTop(0);
    if (listRef.current) listRef.current.scrollTop = 0;
  }, [selectedGroup, deferredQuery]);

  const activeIndex = useMemo(
    () => filtered.findIndex((anim) => anim.id === activeAnimationId),
    [filtered, activeAnimationId],
  );

  const scrollRowIntoView = useCallback(
    (index) => {
      const container = listRef.current;
      if (!container || index < 0) return;
      const top = index * ROW_HEIGHT;
      const bottom = top + ROW_HEIGHT;
      const viewTop = container.scrollTop;
      const viewBottom = viewTop + container.clientHeight;
      if (top < viewTop) {
        container.scrollTo({ top, behavior: reducedMotion ? "auto" : "smooth" });
      } else if (bottom > viewBottom) {
        container.scrollTo({
          top: Math.max(0, bottom - container.clientHeight),
          behavior: reducedMotion ? "auto" : "smooth",
        });
      }
    },
    [reducedMotion],
  );

  const handleStep = useCallback(
    (delta) => {
      const next = stepAnimation(filtered, activeAnimationId, delta);
      if (!next) return;
      onSelectAnimation(next.id);
      const nextIndex = filtered.findIndex((item) => item.id === next.id);
      scrollRowIntoView(nextIndex);
    },
    [filtered, activeAnimationId, onSelectAnimation, scrollRowIntoView],
  );

  const handleArrowKey = useCallback(
    (event) => {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        handleStep(1);
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        handleStep(-1);
      }
    },
    [handleStep],
  );

  // Stream not yet started -> show clean quiet guidance.
  if (!isStreaming) {
    return (
      <section className={styles.section} aria-labelledby="character-anims-heading">
        <div className={styles.headerRow}>
          <h2 id="character-anims-heading" className={styles.heading}>보유 동작</h2>
        </div>
        <div className={styles.idleBox}>
          <p className={styles.idleText}>실시간 보기를 시작하면 보유 동작 전체를 골라 볼 수 있습니다.</p>
        </div>
      </section>
    );
  }

  // Streaming started, waiting for catalog chunks from UE.
  if (animations.length === 0) {
    const progressText =
      catalog?.totalParts > 0
        ? `(${catalog.receivedParts.length} / ${catalog.totalParts})`
        : "";
    return (
      <section className={styles.section} aria-labelledby="character-anims-heading">
        <div className={styles.headerRow}>
          <h2 id="character-anims-heading" className={styles.heading}>보유 동작</h2>
          <span className={styles.countMeta}>불러오는 중 {progressText}</span>
        </div>
        <div className={styles.idleBox} role="status" aria-live="polite">
          <p className={styles.idleText}>언리얼 엔진에서 동작 카탈로그를 받아 오는 중입니다…</p>
        </div>
      </section>
    );
  }

  const totalHeight = filtered.length * ROW_HEIGHT;
  const visibleCount = Math.ceil(LIST_HEIGHT / ROW_HEIGHT);
  const startIndex = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN);
  const endIndex = Math.min(filtered.length, startIndex + visibleCount + OVERSCAN * 2);
  const visibleSlice = filtered.slice(startIndex, endIndex);
  const topOffset = startIndex * ROW_HEIGHT;

  return (
    <section className={styles.section} aria-labelledby="character-anims-heading">
      <div className={styles.headerRow}>
        <h2 id="character-anims-heading" className={styles.heading}>보유 동작</h2>
        <span className={styles.countMeta}>
          {filtered.length === animations.length
            ? `총 ${animations.length}개`
            : `${filtered.length} / ${animations.length}개`}
          {!catalog.complete && catalog.totalParts > 1 && ` · 수신 ${catalog.receivedParts.length}/${catalog.totalParts}`}
        </span>
      </div>

      {/* Transport & Playback Speed Controls */}
      <div className={styles.transportRow}>
        <div className={styles.navGroup} role="group" aria-label="동작 탐색 및 재생 제어">
          <button
            type="button"
            className={styles.ctrlBtn}
            onClick={() => handleStep(-1)}
            disabled={filtered.length === 0}
            aria-label="이전 동작"
            title="이전 동작 (↑)"
          >
            이전
          </button>
          <button
            type="button"
            className={styles.ctrlBtn}
            aria-pressed={paused}
            onClick={() => onTogglePause(!paused)}
          >
            {paused ? "재생" : "일시 정지"}
          </button>
          <button
            type="button"
            className={styles.ctrlBtn}
            onClick={() => handleStep(1)}
            disabled={filtered.length === 0}
            aria-label="다음 동작"
            title="다음 동작 (↓)"
          >
            다음
          </button>
        </div>

        <div className={styles.speedGroup} role="group" aria-label="재생 속도">
          {SPEED_OPTIONS.map((option) => (
            <button
              key={option}
              type="button"
              className={styles.speedBtn}
              aria-pressed={Math.abs(rate - option) < 0.01}
              onClick={() => onChangeRate(option)}
            >
              {option}×
            </button>
          ))}
        </div>
      </div>

      {/* Group Tabs */}
      <div className={styles.groupTabs} role="tablist" aria-label="동작 분류">
        {groups.map((group) => (
          <button
            key={group.key}
            type="button"
            role="tab"
            aria-selected={selectedGroup === group.key}
            className={styles.groupTab}
            onClick={() => setSelectedGroup(group.key)}
          >
            <span>{group.label}</span>
            <span className={styles.groupCount}>{group.count}</span>
          </button>
        ))}
      </div>

      {/* Search Input */}
      <div className={styles.searchWrap}>
        <input
          type="search"
          className={styles.searchInput}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={handleArrowKey}
          placeholder="동작 이름 검색… (↑↓ 이동)"
          aria-label="동작 검색"
          autoComplete="off"
          spellCheck={false}
        />
        {query && (
          <button
            type="button"
            className={styles.clearBtn}
            onClick={() => setQuery("")}
            aria-label="검색어 지우기"
          >
            ×
          </button>
        )}
      </div>

      {/* Virtualized Animation List */}
      {filtered.length === 0 ? (
        <div className={styles.emptyBox}>
          <p className={styles.emptyText}>조건에 맞는 동작이 없습니다.</p>
        </div>
      ) : (
        <div
          ref={listRef}
          className={styles.listViewport}
          style={{ height: `${Math.min(LIST_HEIGHT, Math.max(ROW_HEIGHT * 3, totalHeight))}px` }}
          tabIndex={0}
          role="listbox"
          aria-label="애니메이션 목록"
          aria-activedescendant={activeIndex >= 0 ? `anim-row-${activeIndex}` : undefined}
          onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
          onKeyDown={handleArrowKey}
        >
          <div className={styles.listSpacer} style={{ height: `${totalHeight}px` }}>
            <div className={styles.listWindow} style={{ transform: `translateY(${topOffset}px)` }}>
              {visibleSlice.map((anim, offset) => {
                const index = startIndex + offset;
                const isActive = anim.id === activeAnimationId;
                const dur = formatDuration(anim.seconds);
                return (
                  <button
                    key={anim.id}
                    id={`anim-row-${index}`}
                    type="button"
                    role="option"
                    aria-selected={isActive}
                    className={styles.animRow}
                    style={{ height: `${ROW_HEIGHT}px` }}
                    title={anim.name}
                    onClick={() => onSelectAnimation(anim.id)}
                  >
                    <span className={styles.animDot} aria-hidden="true" />
                    <span className={styles.animName}>{anim.displayName}</span>
                    {selectedGroup === "ALL" && (
                      <span className={styles.animGroupTag}>{anim.groupLabel}</span>
                    )}
                    {dur && <span className={styles.animDur}>{dur}</span>}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
