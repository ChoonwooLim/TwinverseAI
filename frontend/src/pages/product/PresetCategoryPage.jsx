import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import axios from "axios";
import { findPresetCategory } from "../../data/productPresets";
import { canViewAdminMedia } from "../../data/presetMedia";
import { readToken, readUser, tokenSecondsLeft } from "../../services/session";
import { fetchCharacters } from "../../services/charactersApi";
import CharacterUploadModal from "../../characters/CharacterUploadModal";
import {
  SUPPORTED_MODEL_FORMATS,
  VIEWER_TYPES,
  resolveCharacterViewer,
} from "../../characters/web3d/web3dLogic";
import styles from "./Product.module.css";

function adaptDynamicCharacter(asset) {
  const fmt = (asset.format || "glb").toLowerCase();
  const fmtMeta = SUPPORTED_MODEL_FORMATS[fmt];
  return {
    id: asset.id,
    name: asset.name,
    summary: asset.summary || `${fmtMeta?.label || fmt.toUpperCase()} 실시간 3D 캐릭터 모델입니다.`,
    viewer: asset.viewer || VIEWER_TYPES.WEB3D,
    format: fmt,
    tool: fmtMeta?.label || `${fmt.toUpperCase()} 3D 모델`,
    tags: Array.isArray(asset.tags) ? asset.tags : [],
    thumbnail: asset.thumbnail_url || null,
    updatedAt: asset.updated_at ? asset.updated_at.slice(0, 10) : undefined,
    isPublic: asset.is_public !== false,
    isDynamicCharacter: true,
    source: { access: "admin", file: asset.model_file },
  };
}

function PresetCard({ item, slug, isAdmin }) {
  const hasTags = Array.isArray(item.tags) && item.tags.length > 0;
  const hasTextSource = typeof item.source === "string" && item.source.length > 0;
  const hasAdminSource =
    isAdmin &&
    item.source !== null &&
    typeof item.source === "object" &&
    item.source.access === "admin" &&
    Boolean(item.source.file);
  const hasMeta = Boolean(item.tool || hasTextSource || item.updatedAt);

  const viewerInfo = slug === "character" ? resolveCharacterViewer(item) : { viewer: null };
  const isCharacterShowroom = viewerInfo.viewer === VIEWER_TYPES.METAHUMAN_STREAM;
  const isCharacterWeb3D = viewerInfo.viewer === VIEWER_TYPES.WEB3D;
  const isCharacterCard = isCharacterShowroom || isCharacterWeb3D;

  const viewerPath = isCharacterCard ? `/product/${slug}/${item.id}` : null;
  const detailPath = !isCharacterCard && item.detail ? `/product/${slug}/${item.id}` : null;
  const titleLinkPath = viewerPath || detailPath;
  const cardAccent = isCharacterCard ? viewerInfo.accent : undefined;
  const profile = item.character;

  return (
    <li
      className={`${styles.presetCard} ${isCharacterCard ? styles.characterCard : ""}`}
      style={cardAccent ? { "--card-accent": cardAccent } : undefined}
    >
      {isCharacterCard ? (
        <Link
          to={viewerPath}
          className={styles.characterMediaLink}
          aria-label={`${item.name} ${isCharacterShowroom ? "메타휴먼 실시간 뷰어" : "실시간 3D 뷰어"} 열기`}
        >
          {item.thumbnail ? (
            <img
              className={styles.characterThumb}
              src={item.thumbnail}
              alt={`${item.name} 미리보기`}
              loading="lazy"
              decoding="async"
            />
          ) : isCharacterWeb3D ? (
            <div className={styles.characterFormatFallback} aria-hidden="true">
              <span className={styles.characterHalo} />
              <svg className={styles.characterFormatSvg} viewBox="0 0 48 48" fill="none">
                <path
                  d="M24 5L41 14.5V33.5L24 43L7 33.5V14.5L24 5Z"
                  stroke="currentColor"
                  strokeWidth="2.2"
                  strokeLinejoin="round"
                />
                <path
                  d="M24 24L41 14.5M24 24L7 14.5M24 24V43"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinejoin="round"
                  opacity="0.7"
                />
              </svg>
              <span className={styles.characterFormatCode}>
                {(item.format || "3D").toUpperCase()}
              </span>
            </div>
          ) : (
            <div className={styles.characterFallback} aria-hidden="true">
              <span className={styles.characterHalo} />
              <span className={styles.characterInitial}>{(item.name || "?").trim().charAt(0)}</span>
            </div>
          )}
          <div className={styles.characterMediaBadges} aria-hidden="true">
            {isCharacterShowroom && profile?.gateColorName ? (
              <span className={styles.characterGateBadge}>
                <span className={styles.characterGateDot} />
                <span>{profile.gateColorName}</span>
              </span>
            ) : isCharacterWeb3D && item.isPublic === false ? (
              <span className={styles.characterPrivateBadge}>비공개</span>
            ) : (
              <span />
            )}
            <span className={styles.characterLiveBadge}>{viewerInfo.badgeLabel}</span>
          </div>
        </Link>
      ) : (
        item.thumbnail && (
          <img
            className={styles.thumb}
            src={item.thumbnail}
            alt={`${item.name} 미리보기`}
            loading="lazy"
            decoding="async"
          />
        )
      )}
      <div className={styles.presetBody}>
        <div className={styles.presetHead}>
          <h3 className={styles.presetName}>
            {titleLinkPath ? (
              <Link to={titleLinkPath} className={styles.presetLink}>{item.name}</Link>
            ) : (
              item.name
            )}
          </h3>
          {isCharacterShowroom && (profile?.region || profile?.gate) && (
            <p className={styles.characterRole}>
              {[profile.region, profile.gate].filter(Boolean).join(" · ")}
            </p>
          )}
        </div>
        <p className={styles.presetSummary}>{item.summary}</p>

        {hasMeta && (
          <dl className={styles.meta}>
            {item.tool && (
              <div className={styles.metaRow}>
                <dt>도구</dt>
                <dd>{item.tool}</dd>
              </div>
            )}
            {hasTextSource && (
              <div className={styles.metaRow}>
                <dt>원본</dt>
                {/* Displayed as text only; the asset is never fetched or executed here. */}
                <dd><code className={styles.source}>{item.source}</code></dd>
              </div>
            )}
            {item.updatedAt && (
              <div className={styles.metaRow}>
                <dt>수정일</dt>
                <dd><time dateTime={item.updatedAt}>{item.updatedAt}</time></dd>
              </div>
            )}
          </dl>
        )}

        {hasTags && (
          <ul className={styles.tags} aria-label="태그">
            {item.tags.map((tag) => (
              <li key={tag} className={styles.tag}>{tag}</li>
            ))}
          </ul>
        )}

        {item.launchPath && (
          <Link to={item.launchPath} className={styles.openLink}>
            {item.name} 열기
          </Link>
        )}

        {item.externalUrl && (
          <a href={item.externalUrl} target="_blank" rel="noopener noreferrer" className={styles.openLink}>
            {item.name} 열기 (새 탭)
          </a>
        )}

        {item.scene && (
          <Link to={`/product/${slug}/${item.id}`} className={styles.openLink}>
            3D 공간 열기
          </Link>
        )}

        {viewerPath && (
          <div className={styles.characterActions}>
            <Link to={viewerPath} className={`${styles.openLink} ${styles.characterOpenLink}`}>
              {isCharacterWeb3D ? "실시간 3D 보기" : "실시간 보기"}
            </Link>
            {hasAdminSource && (
              <Link
                to={`${viewerPath}#character-source`}
                className={styles.characterSourceBadge}
                aria-label={`${item.name} 원본 소스 다운로드`}
                title={isCharacterWeb3D ? "관리자 전용 원본 모델 다운로드" : "관리자 전용 언리얼 5.8 원본 소스"}
              >
                <svg className={styles.characterSourceIcon} viewBox="0 0 16 16" aria-hidden="true" focusable="false">
                  <path
                    d="M8 2.25v7.5m0 0L5.25 7m2.75 2.75L10.75 7M3 12.75h10"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
                <span>소스</span>
              </Link>
            )}
          </div>
        )}

        {detailPath && (
          <Link to={detailPath} className={`${styles.textLink} ${styles.detailLink}`} aria-label={`작업 기록 보기: ${item.name}`}>
            작업 기록 보기
          </Link>
        )}
      </div>
    </li>
  );
}

export default function PresetCategoryPage() {
  const { category: slug } = useParams();
  const navigate = useNavigate();
  const category = findPresetCategory(slug);
  const isCharacterCategory = slug === "character";

  const [dynamicCharacters, setDynamicCharacters] = useState([]);
  const [uploadOpen, setUploadOpen] = useState(false);

  const token = readToken();
  const isSignedIn = (tokenSecondsLeft(token) ?? 0) > 0;
  const isAdmin = isSignedIn && canViewAdminMedia(readUser(), token);

  useEffect(() => {
    if (!isCharacterCategory) return undefined;
    let alive = true;
    const controller = new AbortController();

    fetchCharacters({ signal: controller.signal })
      .then((list) => {
        if (alive) setDynamicCharacters(list.map(adaptDynamicCharacter));
      })
      .catch((err) => {
        if (!alive || axios.isCancel(err)) return;
        setDynamicCharacters([]);
      });

    return () => {
      alive = false;
      controller.abort();
    };
  }, [isCharacterCategory, isSignedIn]);

  const items = useMemo(() => {
    if (!category) return [];
    const staticItems = category.items.filter((item) => !item.memberOnly || isSignedIn);
    if (!isCharacterCategory) return staticItems;
    const staticIds = new Set(staticItems.map((item) => item.id));
    const extras = dynamicCharacters.filter((item) => !staticIds.has(item.id));
    return [...staticItems, ...extras];
  }, [category, isSignedIn, isCharacterCategory, dynamicCharacters]);

  if (!category) {
    return (
      <div className={styles.page}>
        <header className={styles.pageHeader}>
          <span className={styles.overline}>Product · Presets</span>
          <h1 className={styles.title}>찾을 수 없는 프리셋 분류입니다.</h1>
        </header>
        <Link to="/product" className={styles.textLink}>프리셋 라이브러리로 돌아가기</Link>
      </div>
    );
  }

  const { label, desc, holds } = category;

  return (
    <div className={styles.page}>
      <header className={styles.pageHeader}>
        <div className={styles.headerTopRow}>
          <div className={styles.headerTitleWrap}>
            <span className={styles.overline}>Product · Presets</span>
            <h1 className={styles.title}>{label} ({items.length})</h1>
          </div>
          {isCharacterCategory && isAdmin && (
            <button
              type="button"
              className={styles.registerBtn}
              onClick={() => setUploadOpen(true)}
            >
              <span aria-hidden="true">+</span>
              <span>캐릭터 등록</span>
            </button>
          )}
        </div>
        <p className={styles.headerDesc}>{desc}</p>
      </header>

      <section className={styles.section} aria-labelledby="preset-holds">
        <h2 id="preset-holds" className={styles.sectionTitle}>이 분류에 담는 내용</h2>
        <ul className={styles.holdsList}>
          {holds.map((entry) => (
            <li key={entry}>{entry}</li>
          ))}
        </ul>
      </section>

      <section className={styles.section} aria-labelledby="preset-items">
        <h2 id="preset-items" className={styles.sectionTitle}>프리셋</h2>
        {items.length > 0 ? (
          <ul className={styles.grid}>
            {items.map((item) => (
              <PresetCard key={item.id} item={item} slug={category.slug} isAdmin={isAdmin} />
            ))}
          </ul>
        ) : (
          <div className={styles.empty}>
            <p className={styles.emptyTitle}>아직 등록된 프리셋이 없습니다.</p>
            <p className={styles.emptyText}>프리셋이 추가되면 이곳에 카드로 표시됩니다.</p>
          </div>
        )}
      </section>

      {uploadOpen && (
        <CharacterUploadModal
          onClose={() => setUploadOpen(false)}
          onUploaded={(created) => {
            setUploadOpen(false);
            navigate(`/product/character/${created.id}`, {
              state: { autoStart: true },
            });
          }}
        />
      )}
    </div>
  );
}
