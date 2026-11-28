import { Link, useParams } from "react-router-dom";
import { findPresetCategory } from "../../data/productPresets";
import { canViewAdminMedia } from "../../data/presetMedia";
import { readToken, readUser, tokenSecondsLeft } from "../../services/session";
import styles from "./Product.module.css";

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
  const isCharacterShowroom = Boolean(item.showroom?.app && item.showroom?.id);
  const showroomPath = isCharacterShowroom ? `/product/${slug}/${item.id}` : null;
  const detailPath = !isCharacterShowroom && item.detail ? `/product/${slug}/${item.id}` : null;
  const titleLinkPath = showroomPath || detailPath;
  const cardAccent = item.showroom?.accent;
  const profile = item.character;

  return (
    <li
      className={`${styles.presetCard} ${isCharacterShowroom ? styles.characterCard : ""}`}
      style={cardAccent ? { "--card-accent": cardAccent } : undefined}
    >
      {isCharacterShowroom ? (
        <Link
          to={showroomPath}
          className={styles.characterMediaLink}
          aria-label={`${item.name} 메타휴먼 실시간 뷰어 열기`}
        >
          {item.thumbnail ? (
            <img
              className={styles.characterThumb}
              src={item.thumbnail}
              alt={`${item.name} 미리보기`}
              loading="lazy"
              decoding="async"
            />
          ) : (
            <div className={styles.characterFallback} aria-hidden="true">
              <span className={styles.characterHalo} />
              <span className={styles.characterInitial}>{(item.name || "?").trim().charAt(0)}</span>
            </div>
          )}
          <div className={styles.characterMediaBadges} aria-hidden="true">
            {profile?.gateColorName && (
              <span className={styles.characterGateBadge}>
                <span className={styles.characterGateDot} />
                <span>{profile.gateColorName}</span>
              </span>
            )}
            <span className={styles.characterLiveBadge}>UE 5.8</span>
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

        {showroomPath && (
          <div className={styles.characterActions}>
            <Link to={showroomPath} className={`${styles.openLink} ${styles.characterOpenLink}`}>
              실시간 보기
            </Link>
            {hasAdminSource && (
              <Link
                to={`${showroomPath}#character-source`}
                className={styles.characterSourceBadge}
                aria-label={`${item.name} 언리얼 소스 다운로드`}
                title="관리자 전용 언리얼 5.8 원본 소스"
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
  const category = findPresetCategory(slug);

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
  const token = readToken();
  const isSignedIn = (tokenSecondsLeft(token) ?? 0) > 0;
  const isAdmin = isSignedIn && canViewAdminMedia(readUser(), token);
  const items = category.items.filter((item) => !item.memberOnly || isSignedIn);

  return (
    <div className={styles.page}>
      <header className={styles.pageHeader}>
        <span className={styles.overline}>Product · Presets</span>
        <h1 className={styles.title}>{label} ({items.length})</h1>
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
    </div>
  );
}
