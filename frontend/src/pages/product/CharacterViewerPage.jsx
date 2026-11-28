import { useCallback, useMemo, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { findPreset, findPresetCategory } from "../../data/productPresets";
import { presetMediaUrl } from "../../data/presetMedia";
import CharacterViewport from "../../characters/CharacterViewport";
import { resolveCharacterRoute } from "../../characters/characterViewerLogic";
import PresetDetailPage from "./PresetDetailPage";
import productStyles from "./Product.module.css";
import styles from "./CharacterViewerPage.module.css";

const CATEGORY_SLUG = "character";

function CharacterShowroom({ preset, category }) {
  const viewportApiRef = useRef(null);
  const [availableIds, setAvailableIds] = useState(null);
  const [activeAnimationId, setActiveAnimationId] = useState(null);
  const [stageReady, setStageReady] = useState(false);

  const model = preset.model;
  const profile = preset.character ?? {};
  const accent = model.accent || "#00d4ff";
  const declaredAnimations = useMemo(() => (Array.isArray(model.animations) ? model.animations : []), [model.animations]);
  const modelUrl = presetMediaUrl(preset.id, model.file, model.access || "public");

  const handleAvailableAnimations = useCallback((ids) => {
    setAvailableIds(Array.isArray(ids) ? ids : []);
  }, []);

  const handleActiveAnimationChange = useCallback((id) => {
    setActiveAnimationId(id);
  }, []);

  const handleReadyStateChange = useCallback((isReady) => {
    setStageReady(Boolean(isReady));
  }, []);

  const visibleAnimations = useMemo(() => {
    if (!stageReady || availableIds === null) return declaredAnimations;
    const availableSet = new Set(availableIds);
    return declaredAnimations.filter((anim) => availableSet.has(anim.id));
  }, [declaredAnimations, availableIds, stageReady]);

  const peerGuides = useMemo(
    () => (category?.items ?? []).filter((item) => Boolean(item.model?.file)),
    [category],
  );

  const handleSelectAnimation = (id) => {
    viewportApiRef.current?.playAnimation(id);
  };

  return (
    <div className={`${productStyles.page} ${styles.page}`} style={{ "--char-accent": accent }}>
      <div className={styles.topBar}>
        <Link to={`/product/${CATEGORY_SLUG}`} className={styles.backLink}>
          <span aria-hidden="true">←</span>
          <span>캐릭터 프리셋 목록으로</span>
        </Link>
        <span className={styles.overline}>Product · 캐릭터 3D 쇼룸</span>
      </div>

      <div className={styles.layout}>
        <div className={styles.viewportCol}>
          <CharacterViewport
            name={preset.name}
            gateColorName={profile.gateColorName}
            modelUrl={modelUrl}
            accent={accent}
            heightCm={model.heightCm}
            declaredAnimations={declaredAnimations}
            thumbnail={preset.thumbnail}
            apiRef={viewportApiRef}
            onAvailableAnimations={handleAvailableAnimations}
            onActiveAnimationChange={handleActiveAnimationChange}
            onReadyStateChange={handleReadyStateChange}
          />
        </div>

        <aside className={styles.panel} aria-label={`${preset.name} 캐릭터 정보`}>
          <div className={styles.identity}>
            {profile.gateColorName && (
              <span className={styles.colorChip}>
                <span className={styles.colorDot} aria-hidden="true" />
                <span>{profile.gateColorName}</span>
              </span>
            )}
            <h1 className={styles.name}>{preset.name}</h1>
            {(profile.region || profile.gate) && (
              <p className={styles.roleLine}>
                {[profile.region, profile.gate].filter(Boolean).join(" · ")}
              </p>
            )}
          </div>

          <p className={styles.summary}>{preset.summary}</p>

          {visibleAnimations.length > 0 && (
            <section className={styles.motionBlock} aria-labelledby="character-motions-heading">
              <div className={styles.blockHeader}>
                <h2 id="character-motions-heading" className={styles.blockTitle}>동작 전환</h2>
                {!stageReady && <span className={styles.blockHint}>모델 준비 중</span>}
              </div>
              <div className={styles.motionGrid} role="group" aria-label="캐릭터 동작 선택">
                {visibleAnimations.map((anim) => (
                  <button
                    key={anim.id}
                    type="button"
                    className={styles.motionButton}
                    aria-pressed={stageReady && activeAnimationId === anim.id}
                    disabled={!stageReady}
                    onClick={() => handleSelectAnimation(anim.id)}
                  >
                    {anim.label}
                  </button>
                ))}
              </div>
            </section>
          )}

          <dl className={styles.profileList}>
            {profile.region && profile.gate && (
              <div className={styles.profileRow}>
                <dt>대륙 · 담당 관문</dt>
                <dd>{profile.region} · {profile.gate}</dd>
              </div>
            )}
            {profile.personality && (
              <div className={styles.profileRow}>
                <dt>성격</dt>
                <dd>{profile.personality}</dd>
              </div>
            )}
            {profile.uniform && (
              <div className={styles.profileRow}>
                <dt>유니폼</dt>
                <dd>{profile.uniform}</dd>
              </div>
            )}
            {preset.tool && (
              <div className={styles.profileRow}>
                <dt>제작 도구</dt>
                <dd>{preset.tool}</dd>
              </div>
            )}
            {Number.isFinite(model.heightCm) && (
              <div className={styles.profileRow}>
                <dt>기준 신장</dt>
                <dd>{model.heightCm} cm</dd>
              </div>
            )}
          </dl>

          {Array.isArray(preset.tags) && preset.tags.length > 0 && (
            <ul className={styles.tags} aria-label="태그">
              {preset.tags.map((tag) => (
                <li key={tag} className={styles.tag}>{tag}</li>
              ))}
            </ul>
          )}
        </aside>
      </div>

      {peerGuides.length > 1 && (
        <nav className={styles.rosterSection} aria-label="크립월드 하늘광장 안내원 바로가기">
          <h2 className={styles.rosterTitle}>크립월드 하늘광장 안내원 ({peerGuides.length})</h2>
          <ul className={styles.rosterList}>
            {peerGuides.map((item) => (
              <li key={item.id}>
                <Link
                  to={`/product/${CATEGORY_SLUG}/${item.id}`}
                  className={styles.rosterLink}
                  style={{ "--item-accent": item.model?.accent || "#00d4ff" }}
                  aria-current={item.id === preset.id ? "page" : undefined}
                >
                  <span className={styles.rosterDot} aria-hidden="true" />
                  <span>{item.name}</span>
                  {item.character?.gateColorName && (
                    <span className={styles.rosterMeta}>{item.character.gateColorName}</span>
                  )}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
      )}
    </div>
  );
}

export default function CharacterViewerPage() {
  const { presetId } = useParams();
  const category = findPresetCategory(CATEGORY_SLUG);
  const preset = findPreset(CATEGORY_SLUG, presetId);
  const routeKind = resolveCharacterRoute(preset);

  if (routeKind === "detail") {
    return <PresetDetailPage categorySlug={CATEGORY_SLUG} />;
  }

  if (routeKind !== "viewer") {
    return (
      <div className={productStyles.page}>
        <header className={productStyles.pageHeader}>
          <span className={productStyles.overline}>Product · 캐릭터 프리셋</span>
          <h1 className={productStyles.title}>찾을 수 없는 캐릭터입니다.</h1>
        </header>
        <Link to={`/product/${CATEGORY_SLUG}`} className={productStyles.textLink}>
          캐릭터 프리셋 목록으로 돌아가기
        </Link>
      </div>
    );
  }

  return <CharacterShowroom key={preset.id} preset={preset} category={category} />;
}
