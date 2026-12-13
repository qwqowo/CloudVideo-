import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpRight, Check, Compass, Dices, Film, Heart, History,
  Info, LayoutGrid, List, Play, Plus, Search, SlidersHorizontal, X,
} from 'lucide-react';
import type {
  DiscoverCalendarDay, DiscoverCalendarResponse, FavoritesResponse, LibraryPageProps,
  MediaCategory, PersonalStatsSummary, TorrentSummary, WatchHistoryRecord,
} from '../types';
import { apiFetch, formatBytes, formatCountdown, formatDuration, formatSpeed, parseMediaTitle } from '../lib/api';
import { DEMO_FAVORITE_HASHES, DEMO_STATS, isDemoHash } from '../lib/demoData';
import { useTheme, type UiSkinId } from '../lib/theme';
import { DetailModal, MediaThumb } from '../components/DetailModal';
import { EmptyState, Modal, Skeleton, useToast } from '../components/ui';

type CategoryTab = 'all' | MediaCategory | 'history';
type FilterMode = 'all' | 'favorite' | 'playable' | 'downloading' | 'pinned' | 'scheduled';
type LibrarySort = 'recent' | 'rating' | 'size' | 'progress';

const cardKeyHandler = (fn: () => void) => (e: React.KeyboardEvent) => {
  if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fn(); }
};

function categoryLabel(t: TorrentSummary): string {
  const k = t.mediaCategory || (t.videoCount > 1 ? 'tv' : 'movie');
  return k === 'anime' ? '动漫' : k === 'tv' ? '剧集' : '电影';
}

function buildMetaLine(t: TorrentSummary): string {
  const parsed = parseMediaTitle(t.name);
  const year = t.tmdb?.year || parsed.year;
  const pct = Math.min(100, Math.round(t.progress * 1000) / 10);
  const parts: string[] = [];
  if (year) parts.push(year);
  if (t.videoCount > 1) parts.push(t.watchedCount > 0 ? `${t.watchedCount}/${t.videoCount} 集` : `${t.videoCount} 集`);
  else if (parsed.resolution) parts.push(parsed.resolution);
  if (pct < 100 && t.dlSpeed > 0) parts.push(`↓ ${formatSpeed(t.dlSpeed)}`);
  else if (t.nextDeleteAt) parts.push(formatCountdown(t.nextDeleteAt));
  else parts.push(formatBytes(t.size));
  return parts.join(' · ');
}

interface HeroProps {
  skin: UiSkinId; hero: TorrentSummary; heroTitle: string; heroBg: string;
  onHeroImgError: () => void; isFav: boolean;
  onToggleFav: (hash: string, e: React.MouseEvent) => void;
  onPlay: (h: string, i: number, n: string) => void;
  onOpen: (h: string) => void;
}

/** 4 Architecturally Distinct Heroes: cinema (OLED widescreen) / mubi (0px serif split) / braun (1px spec frame) / paper (Swiss print split) */
const LibraryHero: React.FC<HeroProps> = ({
  skin, hero, heroTitle, heroBg, onHeroImgError, isFav, onToggleFav, onPlay, onOpen,
}) => {
  const parsed = parseMediaTitle(hero.name);
  const year = hero.tmdb?.year || parsed.year;
  const pct = Math.min(100, Math.round(hero.progress * 1000) / 10);
  const watching = hero.watchProgress > 0.01 && hero.watchProgress < 0.95;
  const ratingText = hero.tmdb && hero.tmdb.rating > 0 ? hero.tmdb.rating.toFixed(1) : null;
  const canPlay = Boolean(hero.primaryVideo?.existsOnDisk);
  const playAction = () => canPlay && onPlay(hero.hash, hero.primaryVideo!.index, heroTitle);

  const stillPlaceholder = !heroBg && (
    <div className="absolute inset-0 flex items-center justify-center text-zinc-700"><Film className="w-8 h-8" /></div>
  );

  // 1) CINEMA — Apple TV+ × Infuse: borderless full-bleed 16:9 melting into pure #000
  if (skin === 'cinema') {
    const eyebrow = [watching ? `继续观看 ${Math.round(hero.watchProgress * 100)}%` : categoryLabel(hero), year, parsed.resolution, ratingText].filter(Boolean).join(' · ');
    return (
      <section className="keep-dark relative w-full min-h-[320px] sm:min-h-[360px] overflow-hidden radius-theme bg-black flex items-end">
        {stillPlaceholder}
        {heroBg && <img src={heroBg} alt={heroTitle} onError={onHeroImgError} className="absolute inset-0 w-full h-full object-cover object-center opacity-90" />}
        <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black via-black/45 via-45% to-transparent" />
        <div className="pointer-events-none absolute inset-0 bg-gradient-to-r from-black/85 via-black/35 via-55% to-transparent" />
        <div className="relative z-10 p-6 sm:p-8 max-w-xl space-y-3">
          <div className="text-xs text-white/75 font-mono-num tracking-wide">{eyebrow}</div>
          <h1 className="text-3xl sm:text-[40px] font-semibold tracking-[-0.03em] text-white leading-[1.08]">{heroTitle}</h1>
          {hero.tmdb?.overview && <p className="text-[13px] sm:text-sm text-white/75 line-clamp-2 leading-relaxed max-w-lg">{hero.tmdb.overview}</p>}
          <div className="flex items-center gap-2.5 pt-1 flex-wrap">
            {canPlay && (
              <button type="button" onClick={playAction} className="btn-primary px-6 py-2.5 text-xs sm:text-[13px]">
                <Play className="w-3.5 h-3.5 fill-current" /> {watching ? '继续播放' : '立即播放'}
              </button>
            )}
            <button type="button" onClick={() => onOpen(hero.hash)} className="inline-flex items-center gap-1.5 px-5 py-2.5 rounded-full text-xs sm:text-[13px] bg-white/10 hover:bg-white/20 border border-white/15 text-white backdrop-blur-md transition">
              <Info className="w-3.5 h-3.5" /> 详情
            </button>
            <button
              type="button" aria-label={isFav ? `取消收藏 ${heroTitle}` : `收藏 ${heroTitle}`} aria-pressed={isFav}
              onClick={(e) => onToggleFav(hero.hash, e)}
              className={`w-10 h-10 rounded-full border flex items-center justify-center backdrop-blur-md transition ${isFav ? 'bg-white/20 border-white/35 text-rose-400' : 'bg-white/10 border-white/15 text-white/80 hover:text-white hover:bg-white/20'}`}
            >
              <Heart className={`w-4 h-4 ${isFav ? 'fill-current' : ''}`} />
            </button>
          </div>
        </div>
        {watching && (
          <div className="absolute bottom-0 inset-x-0 h-[2px] bg-white/15"><div className="h-full bg-white" style={{ width: `${Math.round(hero.watchProgress * 100)}%` }} /></div>
        )}
      </section>
    );
  }

  // 2) MUBI — MUBI × Criterion: strict 0px right angles, 12-col editorial serif split, pure 16:9 still
  if (skin === 'mubi') {
    const original = hero.tmdb?.originalTitle && hero.tmdb.originalTitle !== heroTitle ? hero.tmdb.originalTitle : '';
    return (
      <section className="border-b border-hairline pb-6 sm:pb-7">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 lg:gap-8 items-center">
          <div className="lg:col-span-5 order-2 lg:order-1 space-y-3">
            <div className="text-[11px] font-mono-num uppercase tracking-[0.14em] text-ink-3">
              {[watching ? `继续放映 · ${Math.round(hero.watchProgress * 100)}%` : '精选放映', categoryLabel(hero), year].filter(Boolean).join(' · ')}
            </div>
            <div className="space-y-1">
              <h1 className="font-display text-3xl sm:text-[38px] font-normal tracking-[-0.02em] text-ink leading-[1.14]">{heroTitle}</h1>
              {original && <div className="text-xs text-ink-3 tracking-wide">{original}</div>}
            </div>
            <div className="text-xs font-mono-num text-ink-2">
              {[ratingText ? `★ ${ratingText}` : null, parsed.resolution, formatBytes(hero.size), hero.videoCount > 1 ? `${hero.videoCount} 集` : null].filter(Boolean).join(' · ')}
            </div>
            {hero.tmdb?.overview && <p className="text-[13px] text-ink-2 line-clamp-2 leading-relaxed max-w-md">{hero.tmdb.overview}</p>}
            <div className="flex items-center gap-2.5 pt-1 flex-wrap">
              {canPlay && (
                <button type="button" onClick={playAction} className="btn-primary px-6 py-2.5 text-xs tracking-wider">
                  <Play className="w-3.5 h-3.5 fill-current" /> {watching ? '继续放映' : '立即放映'}
                </button>
              )}
              <button type="button" onClick={() => onOpen(hero.hash)} className="btn-ghost px-5 py-2.5 text-xs">影片详情</button>
              <button
                type="button" aria-label={isFav ? `取消收藏 ${heroTitle}` : `收藏 ${heroTitle}`} aria-pressed={isFav}
                onClick={(e) => onToggleFav(hero.hash, e)}
                className={`w-10 h-10 border flex items-center justify-center transition ${isFav ? 'border-[var(--signal)] text-[var(--signal)]' : 'border-hairline text-ink-2 hover:text-ink hover:border-[var(--border-strong)]'}`}
              >
                <Heart className={`w-4 h-4 ${isFav ? 'fill-current' : ''}`} />
              </button>
            </div>
          </div>

          <div className="lg:col-span-7 order-1 lg:order-2">
            <div role="button" tabIndex={0} onClick={() => onOpen(hero.hash)} onKeyDown={cardKeyHandler(() => onOpen(hero.hash))} className="keep-dark relative aspect-video lg:aspect-[21/10] lg:max-h-[320px] w-full overflow-hidden bg-[#111] cursor-pointer group">
              {stillPlaceholder}
              {heroBg && <img src={heroBg} alt={heroTitle} onError={onHeroImgError} className="w-full h-full object-cover transition-transform duration-500 ease-out group-hover:scale-[1.02]" />}
              {watching && <div className="absolute bottom-0 inset-x-0 h-[2px] bg-white/15"><div className="h-full bg-[var(--signal)]" style={{ width: `${Math.round(hero.watchProgress * 100)}%` }} /></div>}
            </div>
          </div>
        </div>
      </section>
    );
  }

  // 3) BRAUN — Teenage Engineering × Linear: 1px structural hairline frame + real AV monospace spec table + #FF4F00
  if (skin === 'braun') {
    const specs: Array<[string, string]> = [
      ['年份', year || '—'],
      ['规格', [parsed.resolution, parsed.tags[0]].filter(Boolean).join(' · ') || '高清'],
      ['体积', formatBytes(hero.size)],
      ['评分', ratingText || '—'],
      ['状态', pct < 100 ? `下载 ${pct.toFixed(0)}%` : watching ? `已看 ${Math.round(hero.watchProgress * 100)}%` : '已就绪'],
      ['片源', hero.videoCount > 1 ? `${hero.watchedCount}/${hero.videoCount} 集` : '单片'],
    ];
    return (
      <section className="bg-[var(--surface)] border border-hairline radius-theme overflow-hidden">
        <div className="grid grid-cols-1 lg:grid-cols-12">
          <div role="button" tabIndex={0} onClick={() => onOpen(hero.hash)} onKeyDown={cardKeyHandler(() => onOpen(hero.hash))} className="keep-dark lg:col-span-7 relative aspect-video lg:aspect-auto lg:min-h-[300px] bg-[#0b0c0e] overflow-hidden border-b lg:border-b-0 lg:border-r border-hairline cursor-pointer group">
            {stillPlaceholder}
            {heroBg && <img src={heroBg} alt={heroTitle} onError={onHeroImgError} className="w-full h-full object-cover transition-transform duration-500 ease-out group-hover:scale-[1.02]" />}
            {(pct < 100 || watching) && (
              <div className="absolute bottom-0 inset-x-0 h-[2px] bg-white/15">
                <div className="h-full" style={{ width: `${pct < 100 ? pct : Math.round(hero.watchProgress * 100)}%`, backgroundColor: pct < 100 ? 'var(--warn)' : 'var(--signal)' }} />
              </div>
            )}
          </div>

          <div className="lg:col-span-5 p-5 sm:p-6 flex flex-col justify-between gap-5">
            <div>
              <div className="flex items-center justify-between gap-2 text-[11px] font-mono-num text-ink-3">
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-1.5 h-1.5 rounded-full bg-[var(--signal)]" />
                  {watching ? '继续观看' : `${categoryLabel(hero)}精选`}
                </span>
                <button type="button" aria-label={isFav ? `取消收藏 ${heroTitle}` : `收藏 ${heroTitle}`} aria-pressed={isFav} onClick={(e) => onToggleFav(hero.hash, e)} className={`icon-btn w-7 h-7 ${isFav ? 'text-[var(--signal)]' : ''}`}>
                  <Heart className={`w-3.5 h-3.5 ${isFav ? 'fill-current' : ''}`} />
                </button>
              </div>
              <h1 className="text-xl sm:text-2xl font-semibold tracking-[-0.02em] text-ink mt-2 leading-snug">{heroTitle}</h1>
              {hero.tmdb?.overview && <p className="text-xs text-ink-2 mt-2 line-clamp-2 leading-relaxed">{hero.tmdb.overview}</p>}
            </div>

            <dl className="border-t border-b border-hairline py-3 grid grid-cols-2 gap-x-4 gap-y-2 text-[11px] font-mono-num">
              {specs.map(([k, v]) => (
                <div key={k} className="flex items-center justify-between gap-2">
                  <dt className="text-ink-3">{k}</dt>
                  <dd className="text-ink truncate">{v}</dd>
                </div>
              ))}
            </dl>

            <div className="flex items-center gap-2">
              {canPlay && (
                <button type="button" onClick={playAction} className="btn-primary flex-1 py-2 text-xs">
                  <Play className="w-3.5 h-3.5 fill-current" /> {watching ? '继续播放' : '立即播放'}
                </button>
              )}
              <button type="button" onClick={() => onOpen(hero.hash)} className="btn-ghost px-4 py-2 text-xs">详情</button>
            </div>
          </div>
        </div>
      </section>
    );
  }

  // 4) PAPER — Dieter Rams × Swiss Print: warm gallery white split + jet black ink + vermilion dot
  return (
    <section className="bg-[var(--surface)] border border-hairline radius-theme overflow-hidden">
      <div className="grid grid-cols-1 lg:grid-cols-12 items-stretch">
        <div className="lg:col-span-5 order-2 lg:order-1 p-5 sm:p-6 flex flex-col justify-between gap-4">
          <div>
            <div className="inline-flex items-center gap-2 text-[11px] font-mono-num text-ink-3">
              <span className="w-1.5 h-1.5 rounded-full bg-[var(--signal)] shrink-0" />
              <span>{[categoryLabel(hero), year, parsed.resolution, ratingText ? `★ ${ratingText}` : null].filter(Boolean).join(' · ')}</span>
            </div>
            <h1 className="text-2xl sm:text-[32px] font-semibold tracking-[-0.03em] text-ink leading-[1.12] mt-2.5">{heroTitle}</h1>
            {hero.tmdb?.overview && <p className="text-[13px] text-ink-2 mt-2 line-clamp-2 leading-relaxed">{hero.tmdb.overview}</p>}
          </div>

          <div className="space-y-3">
            <div className="pt-2.5 border-t border-hairline flex items-center justify-between text-[11px] font-mono-num text-ink-3">
              <span>{formatBytes(hero.size)}{hero.videoCount > 1 ? ` · ${hero.videoCount} 集` : ''}</span>
              <span>{watching ? `已看 ${Math.round(hero.watchProgress * 100)}%` : '已就绪'}</span>
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              {canPlay && (
                <button type="button" onClick={playAction} className="btn-primary px-5 py-2 text-xs">
                  <Play className="w-3.5 h-3.5 fill-current" /> {watching ? '继续播放' : '立即播放'}
                </button>
              )}
              <button type="button" onClick={() => onOpen(hero.hash)} className="btn-ghost px-4 py-2 text-xs">详情</button>
              <button
                type="button" aria-label={isFav ? `取消收藏 ${heroTitle}` : `收藏 ${heroTitle}`} aria-pressed={isFav}
                onClick={(e) => onToggleFav(hero.hash, e)}
                className={`btn-ghost w-9 h-9 p-0 ${isFav ? 'text-[var(--signal)] border-[var(--signal)]' : ''}`}
              >
                <Heart className={`w-3.5 h-3.5 ${isFav ? 'fill-current' : ''}`} />
              </button>
            </div>
          </div>
        </div>

        <div className="lg:col-span-7 order-1 lg:order-2 p-3 sm:p-4 bg-[var(--surface-2)] flex items-center">
          <div role="button" tabIndex={0} onClick={() => onOpen(hero.hash)} onKeyDown={cardKeyHandler(() => onOpen(hero.hash))} className="keep-dark relative aspect-video lg:aspect-[21/10] lg:max-h-[300px] w-full overflow-hidden radius-theme bg-[#141413] cursor-pointer group">
            {stillPlaceholder}
            {heroBg && <img src={heroBg} alt={heroTitle} onError={onHeroImgError} className="w-full h-full object-cover transition-transform duration-500 ease-out group-hover:scale-[1.02]" />}
            {watching && <div className="absolute bottom-0 inset-x-0 h-[2px] bg-white/20"><div className="h-full bg-[var(--signal)]" style={{ width: `${Math.round(hero.watchProgress * 100)}%` }} /></div>}
          </div>
        </div>
      </div>
    </section>
  );
};

/** Zero-Sticker Library Card — adapts geometry & aspect ratio across all 4 skins */
const LibraryCard = memo<{
  t: TorrentSummary; skin: UiSkinId; isFav: boolean;
  onToggleFav: (hash: string, e: React.MouseEvent) => void;
  onOpen: (h: string) => void;
  onPlay: (h: string, i: number, n: string) => void;
}>(({ t, skin, isFav, onToggleFav, onOpen, onPlay }) => {
  const parsed = parseMediaTitle(t.name);
  const title = t.tmdb?.title || parsed.title;
  const pct = Math.min(100, Math.round(t.progress * 1000) / 10);
  const watching = t.watchProgress > 0.01 && t.watchProgress < 0.95;
  const downloading = pct < 100;
  const isDemo = isDemoHash(t.hash);
  const isPortrait = skin === 'mubi' || skin === 'paper';
  const artSrc = isPortrait ? (t.tmdb?.posterUrl || t.tmdb?.backdropUrl) : (t.tmdb?.backdropUrl || t.tmdb?.posterUrl);

  const playBtnClass = skin === 'mubi'
    ? 'w-11 h-11 bg-[var(--accent)] text-white flex items-center justify-center transition hover:bg-[var(--accent-hover)]'
    : skin === 'braun'
      ? 'w-11 h-11 radius-theme bg-[var(--accent)] text-white flex items-center justify-center transition hover:bg-[var(--accent-hover)]'
      : 'w-11 h-11 rounded-full bg-white/95 text-[#111] flex items-center justify-center shadow-lg transition hover:scale-105';

  const mediaFrame = (
    <div className={`keep-dark relative w-full overflow-hidden bg-[#111114] ${isPortrait ? 'aspect-[2/3]' : 'aspect-video'} ${skin === 'mubi' ? '' : skin === 'braun' ? 'border-b border-hairline' : 'radius-theme'} ${skin === 'paper' ? 'border border-hairline' : ''}`}>
      <MediaThumb
        hash={t.hash} fileIndex={t.primaryVideo?.index}
        existsOnDisk={isDemo ? false : t.primaryVideo?.existsOnDisk}
        title={title} progress={t.progress} tmdbBackdrop={artSrc}
        hoverCycling={!isDemo && !isPortrait} vignette={false}
      />

      {/* Hover-only controls (100% sticker-free at rest) */}
      <div className="absolute inset-0 bg-black/25 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity duration-200 flex items-center justify-center">
        {t.primaryVideo?.existsOnDisk && (
          <button type="button" aria-label={`播放 ${title}`} onClick={(e) => { e.stopPropagation(); onPlay(t.hash, t.primaryVideo!.index, title); }} className={playBtnClass}>
            <Play className="w-4 h-4 fill-current ml-0.5" />
          </button>
        )}
        <button
          type="button" aria-label={isFav ? `取消收藏 ${title}` : `收藏 ${title}`} aria-pressed={isFav}
          onClick={(e) => onToggleFav(t.hash, e)}
          className={`absolute top-2.5 right-2.5 w-8 h-8 flex items-center justify-center bg-black/60 backdrop-blur-sm transition ${skin === 'mubi' ? '' : 'rounded-full'} ${isFav ? 'text-rose-400' : 'text-white/85 hover:text-white'}`}
        >
          <Heart className={`w-3.5 h-3.5 ${isFav ? 'fill-current' : ''}`} />
        </button>
      </div>

      {downloading && (
        <span className="pointer-events-none absolute bottom-2 right-2.5 text-[11px] font-mono-num text-white/90 drop-shadow-[0_1px_2px_rgba(0,0,0,0.9)]">{pct.toFixed(0)}%</span>
      )}

      {(downloading || watching) && (
        <div className="pointer-events-none absolute bottom-0 inset-x-0 h-[2px] bg-white/15">
          <div className="h-full transition-all" style={{ width: `${downloading ? pct : Math.round(t.watchProgress * 100)}%`, backgroundColor: downloading ? 'var(--warn)' : skin === 'cinema' ? '#ffffff' : 'var(--signal)' }} />
        </div>
      )}
    </div>
  );

  if (skin === 'braun') {
    const year = t.tmdb?.year || parsed.year;
    const leftMeta = [year, t.videoCount > 1 ? (t.watchedCount > 0 ? `${t.watchedCount}/${t.videoCount} 集` : `${t.videoCount} 集`) : parsed.resolution].filter(Boolean).join(' · ');
    const rightMeta = downloading && t.dlSpeed > 0 ? `↓ ${formatSpeed(t.dlSpeed)}` : formatBytes(t.size);
    return (
      <article role="button" tabIndex={0} onClick={() => onOpen(t.hash)} onKeyDown={cardKeyHandler(() => onOpen(t.hash))} className="cv-card group cursor-pointer overflow-hidden flex flex-col text-left">
        {mediaFrame}
        <div className="px-3.5 py-3 space-y-1">
          <div className="flex items-baseline justify-between gap-2">
            <h3 className="text-[13px] font-medium text-ink truncate" title={t.name}>{title}</h3>
            {t.tmdb && t.tmdb.rating > 0 && <span className="text-[11px] font-mono-num text-ink-2 shrink-0">{t.tmdb.rating.toFixed(1)}</span>}
          </div>
          <div className="flex items-center justify-between gap-2 text-[11px] font-mono-num text-ink-3">
            <span className="truncate">{leftMeta || '高清'}</span>
            <span className="shrink-0">{rightMeta}</span>
          </div>
        </div>
      </article>
    );
  }

  return (
    <article role="button" tabIndex={0} onClick={() => onOpen(t.hash)} onKeyDown={cardKeyHandler(() => onOpen(t.hash))} className="group cursor-pointer flex flex-col text-left">
      {mediaFrame}
      <div className="pt-2.5 px-0.5 space-y-0.5">
        <div className="flex items-baseline justify-between gap-2">
          <h3 className="text-[13px] font-medium text-ink truncate group-hover:opacity-80 transition" title={t.name}>{title}</h3>
          {t.tmdb && t.tmdb.rating > 0 && <span className="text-[11px] font-mono-num text-ink-2 shrink-0">{t.tmdb.rating.toFixed(1)}</span>}
        </div>
        <div className="text-[11.5px] font-mono-num text-ink-3 truncate">{buildMetaLine(t)}</div>
      </div>
    </article>
  );
});

/** Unified Filter, Sort & View Mode Popover */
const FilterPopover: React.FC<{
  filter: FilterMode; setFilter: (f: FilterMode) => void;
  libSort: LibrarySort; setLibSort: (s: LibrarySort) => void;
  viewMode: 'grid' | 'list'; setViewMode: (v: 'grid' | 'list') => void;
  favCount: number;
}> = ({ filter, setFilter, libSort, setLibSort, viewMode, setViewMode, favCount }) => {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const hasActive = filter !== 'all' || libSort !== 'recent' || viewMode !== 'grid';

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDown); window.removeEventListener('keydown', onKey); };
  }, [open]);

  return (
    <div ref={ref} className="relative">
      <button type="button" aria-expanded={open} aria-label="筛选与排序" onClick={() => setOpen((o) => !o)} className="btn-ghost px-3 py-1.5 text-xs relative whitespace-nowrap shrink-0">
        <SlidersHorizontal className="w-3.5 h-3.5" />
        <span>筛选</span>
        {hasActive && <span className="w-1.5 h-1.5 rounded-full bg-[var(--signal)] shrink-0" />}
      </button>

      {open && (
        <div className="absolute right-0 top-full mt-2 z-40 w-64 max-w-[calc(100vw-2rem)] cv-glass p-3.5 space-y-3.5 text-left">
          <div className="space-y-1">
            <div className="text-[11px] font-medium text-ink-3 px-1">状态筛选</div>
            <div className="grid grid-cols-2 gap-1">
              {([['all', '全部'], ['favorite', `已收藏${favCount > 0 ? ` (${favCount})` : ''}`], ['playable', '可播放'], ['downloading', '下载中'], ['pinned', '已锁定'], ['scheduled', '待清理']] as const).map(([id, label]) => (
                <button key={id} type="button" onClick={() => setFilter(id)} className={`px-2.5 py-1.5 text-xs text-left flex items-center justify-between transition radius-theme ${filter === id ? 'bg-[var(--surface-2)] text-ink font-medium' : 'text-ink-2 hover:text-ink hover:bg-[var(--surface-2)]'}`}>
                  <span className="truncate">{label}</span>
                  {filter === id && <Check className="w-3 h-3 text-signal shrink-0" />}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-1 pt-2.5 border-t border-hairline">
            <div className="text-[11px] font-medium text-ink-3 px-1">排序方式</div>
            <div className="grid grid-cols-2 gap-1">
              {([['recent', '最近添加'], ['rating', '评分最高'], ['size', '体积优先'], ['progress', '观看进度']] as const).map(([id, label]) => (
                <button key={id} type="button" onClick={() => setLibSort(id)} className={`px-2.5 py-1.5 text-xs text-left flex items-center justify-between transition radius-theme ${libSort === id ? 'bg-[var(--surface-2)] text-ink font-medium' : 'text-ink-2 hover:text-ink hover:bg-[var(--surface-2)]'}`}>
                  <span>{label}</span>
                  {libSort === id && <Check className="w-3 h-3 text-signal shrink-0" />}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-1.5 pt-2.5 border-t border-hairline">
            <div className="text-[11px] font-medium text-ink-3 px-1">陈列方式</div>
            <div className="grid grid-cols-2 gap-1">
              <button type="button" onClick={() => setViewMode('grid')} className={`px-2.5 py-1.5 text-xs inline-flex items-center justify-center gap-1.5 border transition radius-theme ${viewMode === 'grid' ? 'bg-[var(--accent)] text-[var(--accent-fg)] border-transparent font-medium' : 'border-hairline text-ink-2 hover:text-ink'}`}>
                <LayoutGrid className="w-3.5 h-3.5" /> 海报墙
              </button>
              <button type="button" onClick={() => setViewMode('list')} className={`px-2.5 py-1.5 text-xs inline-flex items-center justify-center gap-1.5 border transition radius-theme ${viewMode === 'list' ? 'bg-[var(--accent)] text-[var(--accent-fg)] border-transparent font-medium' : 'border-hairline text-ink-2 hover:text-ink'}`}>
                <List className="w-3.5 h-3.5" /> 列表
              </button>
            </div>
          </div>

          {hasActive && (
            <button type="button" onClick={() => { setFilter('all'); setLibSort('recent'); setViewMode('grid'); setOpen(false); }} className="w-full pt-2 border-t border-hairline text-center text-[11px] text-ink-3 hover:text-ink transition">
              重置筛选与排序
            </button>
          )}
        </div>
      )}
    </div>
  );
};

export const LibraryPage: React.FC<LibraryPageProps> = ({
  data, loading, onRefresh, onOpenAdd, onGoDiscover, onGoAutoSub, onPlay,
  initialDetailHash, onClearInitialDetail, demoMode = false, onToggleDemoMode,
}) => {
  const { toast } = useToast();
  const { prefs, activeTheme } = useTheme();
  const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid');
  const [categoryTab, setCategoryTab] = useState<CategoryTab>('all');
  const [filter, setFilter] = useState<FilterMode>('all');
  const [libSort, setLibSort] = useState<LibrarySort>('recent');
  const [query, setQuery] = useState('');
  const [detailHash, setDetailHash] = useState<string | null>(null);
  const [demoInspect, setDemoInspect] = useState<TorrentSummary | null>(null);
  const [history, setHistory] = useState<WatchHistoryRecord[]>([]);
  const [loadingHist, setLoadingHist] = useState(false);
  const [heroImgStage, setHeroImgStage] = useState<0 | 1 | 2>(0);
  const [stats, setStats] = useState<PersonalStatsSummary | null>(null);
  const [luckyPick, setLuckyPick] = useState<TorrentSummary | null>(null);
  const [rolling, setRolling] = useState(false);
  const [liveFavorites, setLiveFavorites] = useState<Set<string>>(() => new Set());
  const [demoFavorites, setDemoFavorites] = useState<Set<string>>(() => new Set(DEMO_FAVORITE_HASHES));
  const [calendarDays, setCalendarDays] = useState<DiscoverCalendarDay[]>([]);
  const [loadingCalendar, setLoadingCalendar] = useState(false);

  const all = data?.torrents ?? [];
  const favorites = demoMode ? demoFavorites : liveFavorites;
  const skin = activeTheme.id;

  useEffect(() => {
    const c = new AbortController();
    void apiFetch<FavoritesResponse>('/api/favorites', { signal: c.signal }).then((r) => setLiveFavorites(new Set(r.hashes || []))).catch(() => {});
    return () => c.abort();
  }, []);

  useEffect(() => {
    if (categoryTab !== 'history') return;
    const c = new AbortController();
    void apiFetch<{ stats: PersonalStatsSummary }>('/api/stats', { signal: c.signal }).then((r) => setStats(r.stats)).catch(() => {});
    return () => c.abort();
  }, [categoryTab]);

  useEffect(() => {
    if (all.length > 0 || calendarDays.length > 0) return;
    const c = new AbortController();
    setLoadingCalendar(true);
    void apiFetch<DiscoverCalendarResponse>('/api/discover/calendar', { signal: c.signal, timeoutMs: 12_000 })
      .then((r) => { if (!c.signal.aborted && Array.isArray(r.days)) setCalendarDays(r.days); })
      .catch(() => {})
      .finally(() => { if (!c.signal.aborted) setLoadingCalendar(false); });
    return () => c.abort();
  }, [all.length, calendarDays.length]);

  const todayCalendar = useMemo(() => calendarDays.find((d) => d.isToday) || calendarDays[0] || null, [calendarDays]);

  const toggleFavorite = useCallback((hash: string, e: React.MouseEvent) => {
    e.stopPropagation();
    const demo = demoMode || isDemoHash(hash);
    (demo ? setDemoFavorites : setLiveFavorites)((prev) => {
      const next = new Set(prev);
      const willFav = !next.has(hash);
      if (willFav) next.add(hash); else next.delete(hash);
      if (!demo) void apiFetch(`/api/favorites/${encodeURIComponent(hash)}`, { method: 'POST', body: JSON.stringify({ favorite: willFav }) }).catch(() => {});
      toast.ok(willFav ? '已加入收藏' : '已取消收藏');
      return next;
    });
  }, [demoMode, toast]);

  const openCard = useCallback((h: string) => {
    if (demoMode || isDemoHash(h)) {
      const found = all.find((x) => x.hash === h) || null;
      if (found) setDemoInspect(found);
      return;
    }
    setDetailHash(h);
  }, [demoMode, all]);

  useEffect(() => {
    if (initialDetailHash) { openCard(initialDetailHash); onClearInitialDetail?.(); }
  }, [initialDetailHash, onClearInitialDetail, openCard]);

  useEffect(() => {
    if (categoryTab !== 'history') return;
    const c = new AbortController();
    setLoadingHist(true);
    void apiFetch<{ history: WatchHistoryRecord[] }>('/api/media/history', { signal: c.signal })
      .then((r) => setHistory(r.history))
      .catch((e) => { if (!(e instanceof DOMException && e.name === 'AbortError')) toast.err(e instanceof Error ? e.message : '加载观看历史失败'); })
      .finally(() => setLoadingHist(false));
    return () => c.abort();
  }, [categoryTab, toast]);

  const continuing = useMemo(() => all.filter((t) => t.playableCount > 0 && t.watchProgress > 0.01 && t.watchProgress < 0.95), [all]);
  const hero = useMemo(() => continuing[0] || all.find((t) => t.playableCount > 0 && (t.tmdb?.backdropUrl || t.primaryVideo?.existsOnDisk)) || all.find((t) => t.playableCount > 0) || all[0] || null, [all, continuing]);
  useEffect(() => { setHeroImgStage(0); }, [hero?.hash, hero?.tmdb?.backdropUrl]);

  const rail = useMemo(() => {
    const watching = continuing.filter((t) => t.hash !== hero?.hash);
    const seen = new Set(watching.map((t) => t.hash));
    return [...watching, ...all.filter((t) => t.progress < 0.999 && t.hash !== hero?.hash && !seen.has(t.hash))];
  }, [all, continuing, hero?.hash]);

  const counts = useMemo(() => {
    const c = { movie: 0, tv: 0, anime: 0, fav: 0 };
    for (const t of all) {
      const k = t.mediaCategory || (t.videoCount > 1 ? 'tv' : 'movie');
      c[k === 'anime' ? 'anime' : k === 'tv' ? 'tv' : 'movie']++;
      if (favorites.has(t.hash)) c.fav++;
    }
    return c;
  }, [all, favorites]);

  const historyStats = useMemo<PersonalStatsSummary | null>(
    () => (stats && (stats.totalWatchSec > 0 || stats.totalWatchedCount > 0 || !demoMode) ? stats : demoMode ? DEMO_STATS : stats),
    [stats, demoMode]
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = all.filter((t) => {
      if (categoryTab !== 'all' && categoryTab !== 'history' && (t.mediaCategory || (t.videoCount > 1 ? 'tv' : 'movie')) !== categoryTab) return false;
      if (q && !t.name.toLowerCase().includes(q) && !(t.tmdb?.title || '').toLowerCase().includes(q)) return false;
      if (filter === 'favorite') return favorites.has(t.hash);
      if (filter === 'playable') return t.playableCount > 0;
      if (filter === 'downloading') return t.progress < 0.999;
      if (filter === 'pinned') return t.pinnedCount > 0;
      if (filter === 'scheduled') return t.nextDeleteAt !== null;
      return true;
    });
    return [...list].sort((a, b) => (
      libSort === 'rating' ? (b.tmdb?.rating || 0) - (a.tmdb?.rating || 0)
        : libSort === 'size' ? b.size - a.size
          : libSort === 'progress' ? b.watchProgress - a.watchProgress
            : b.addedOn - a.addedOn
    ));
  }, [all, categoryTab, filter, query, libSort, favorites]);

  const rollTonightPick = useCallback((excludeHash?: string) => {
    const playable = all.filter((t) => t.primaryVideo?.existsOnDisk);
    const unwatched = playable.filter((t) => t.watchProgress < 0.92 && t.hash !== excludeHash);
    const pool = unwatched.length ? unwatched : playable.filter((t) => t.hash !== excludeHash);
    const candidates = pool.length ? pool : playable;
    if (!candidates.length) { toast.info('当前片库还没有可播影片，先去发现页挑一部吧'); return; }
    setRolling(true);
    window.setTimeout(() => { setLuckyPick(candidates[Math.floor(Math.random() * candidates.length)] ?? null); setRolling(false); }, 180);
  }, [all, toast]);

  const detailTorrent = useMemo(() => (demoMode ? null : all.find((t) => t.hash === detailHash) ?? null), [all, detailHash, demoMode]);

  const delHist = async (id: number) => {
    try { await apiFetch(`/api/media/history/${id}`, { method: 'DELETE' }); setHistory((p) => p.filter((x) => x.id !== id)); toast.ok('已从观看历史移除'); }
    catch (e) { toast.err(e instanceof Error ? e.message : '移除历史记录失败'); }
  };

  if (loading && !data) {
    return (
      <div className="flex flex-col gap-[var(--section-gap)]">
        <Skeleton className="h-[360px] w-full" />
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-[var(--grid-gap)]">
          {[0, 1, 2].map((i) => <Skeleton key={i} className="aspect-video w-full" />)}
        </div>
      </div>
    );
  }

  const heroTitle = hero ? hero.tmdb?.title || parseMediaTitle(hero.name).title : '';
  const heroIsDemo = Boolean(hero && isDemoHash(hero.hash));
  const heroThumb = !heroIsDemo && hero?.primaryVideo?.existsOnDisk ? `/api/stream/${encodeURIComponent(hero.hash)}/${hero.primaryVideo.index}/thumb?slot=1` : '';
  const heroBg = heroImgStage === 0 ? (hero?.tmdb?.backdropUrl || heroThumb) : heroImgStage === 1 && hero?.tmdb?.backdropUrl ? heroThumb : '';
  const showHomeHeader = !query.trim() && filter === 'all' && categoryTab === 'all';
  const compact = prefs.density === 'compact';

  const gridClass = skin === 'mubi' || skin === 'paper'
    ? `grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 ${compact ? 'lg:grid-cols-6' : 'lg:grid-cols-5'} gap-[var(--grid-gap)]`
    : `grid grid-cols-1 sm:grid-cols-2 ${compact ? 'lg:grid-cols-3 xl:grid-cols-4' : 'lg:grid-cols-3'} gap-[var(--grid-gap)]`;

  const tabs: Array<{ id: CategoryTab; label: string; count?: number }> = [
    { id: 'all', label: '全部', count: all.length },
    { id: 'movie', label: '电影', count: counts.movie },
    { id: 'tv', label: '剧集', count: counts.tv },
    { id: 'anime', label: '动漫', count: counts.anime },
    { id: 'history', label: '观看历史' },
  ];

  return (
    <div className={`flex flex-col ${compact ? 'gap-6' : 'gap-7'}`}>
      {all.length === 0 && categoryTab !== 'history' ? (
        <div className="flex flex-col gap-10">
          {/* Quiet Gallery Empty Welcome */}
          <section className="py-8 sm:py-12 border-b border-hairline">
            <div className="max-w-2xl space-y-4">
              <div className="text-[11px] font-mono-num uppercase tracking-[0.14em] text-ink-3">CloudVideo · 私人影院</div>
              <h1 className={`text-2xl sm:text-4xl tracking-[-0.025em] text-ink leading-tight ${skin === 'mubi' ? 'font-display font-normal' : 'font-semibold'}`}>
                片库尚空，从一部好电影开始
              </h1>
              <p className="text-sm text-ink-2 leading-relaxed max-w-lg">
                添加磁力链接或种子即可边下边播；也可以浏览当季新番与热门片单，或开启演示片库体验四套界面风格。
              </p>
              <div className="flex items-center gap-2.5 flex-wrap pt-2">
                <button type="button" onClick={onOpenAdd} className="btn-primary px-5 py-2.5 text-xs sm:text-[13px]"><Plus className="w-4 h-4" /> 添加磁力 / 种子</button>
                <button type="button" onClick={() => onGoDiscover()} className="btn-ghost px-5 py-2.5 text-xs sm:text-[13px]"><Compass className="w-4 h-4" /> 发现新番与热片</button>
                {onToggleDemoMode && <button type="button" onClick={onToggleDemoMode} className="btn-ghost px-5 py-2.5 text-xs sm:text-[13px]"><Film className="w-4 h-4" /> 开启演示片库</button>}
                <button type="button" onClick={() => setCategoryTab('history')} className="px-2 py-2 text-xs text-ink-3 hover:text-ink transition inline-flex items-center gap-1.5">
                  <History className="w-3.5 h-3.5" /> 观看历史
                </button>
              </div>
              {data && !data.qbitConnected && !demoMode && (
                <p title={data.qbitError || undefined} className="text-xs text-ink-3 pt-2">
                  下载引擎未连接，容器启动时请稍候自动重连，或先开启演示片库预览。
                </p>
              )}
            </div>
          </section>

          {/* Today's Live Airing Anime — 6 clean 2:3 vertical posters */}
          <section className="space-y-5">
            <div className="flex items-baseline justify-between gap-4 flex-wrap">
              <div className="flex items-baseline gap-2.5">
                <h2 className="text-sm font-medium text-ink">今日放送新番</h2>
                {todayCalendar && <span className="text-xs font-mono-num text-ink-3">{todayCalendar.weekdayLabel} · Bangumi.tv</span>}
              </div>
              <div className="flex items-center gap-4 text-xs">
                {onGoAutoSub && <button type="button" onClick={onGoAutoSub} className="text-ink-3 hover:text-ink transition">智能追更</button>}
                <button type="button" onClick={() => onGoDiscover()} className="text-ink-2 hover:text-ink inline-flex items-center gap-0.5 transition">完整日历 <ArrowUpRight className="w-3.5 h-3.5" /></button>
              </div>
            </div>

            {loadingCalendar ? (
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-6 gap-4 sm:gap-5">
                {Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="aspect-[2/3] w-full" />)}
              </div>
            ) : todayCalendar && todayCalendar.items.length > 0 ? (
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-6 gap-4 sm:gap-5">
                {todayCalendar.items.slice(0, 6).map((item) => (
                  <article key={item.bangumiId} className="group flex flex-col text-left">
                    <div
                      role="button" tabIndex={0} onClick={() => onGoDiscover(item.title)} onKeyDown={cardKeyHandler(() => onGoDiscover(item.title))}
                      className={`keep-dark relative aspect-[2/3] w-full overflow-hidden bg-[#141416] cursor-pointer ${skin === 'mubi' ? '' : 'radius-theme'} ${skin === 'paper' ? 'border border-hairline' : ''}`}
                    >
                      {item.posterUrl
                        ? <img src={item.posterUrl} alt={item.title} loading="lazy" className="w-full h-full object-cover transition-transform duration-500 ease-out group-hover:scale-[1.03]" />
                        : <div className="w-full h-full flex items-center justify-center text-zinc-600"><Film className="w-5 h-5" /></div>}
                      <div className="absolute inset-0 bg-gradient-to-t from-black/75 via-transparent to-transparent opacity-0 group-hover:opacity-100 transition-opacity duration-200 flex items-end p-2.5 gap-1.5">
                        <button type="button" onClick={(e) => { e.stopPropagation(); onGoDiscover(item.title); }} className="flex-1 py-1.5 text-[11px] font-medium bg-white/95 text-[#111] hover:bg-white transition radius-theme">搜源</button>
                        <button type="button" onClick={(e) => { e.stopPropagation(); (onGoAutoSub ? onGoAutoSub() : onGoDiscover()); }} className="flex-1 py-1.5 text-[11px] bg-black/70 text-white border border-white/20 hover:bg-black/90 transition radius-theme">追番</button>
                      </div>
                    </div>
                    <div className="pt-2 space-y-0.5">
                      <button type="button" onClick={() => onGoDiscover(item.title)} className="text-xs font-medium text-ink truncate block w-full text-left hover:opacity-80 transition" title={item.title}>{item.title}</button>
                      <div className="text-[11px] font-mono-num text-ink-3">{item.rating > 0 ? `★ ${item.rating.toFixed(1)}` : '今日放送'}</div>
                    </div>
                  </article>
                ))}
              </div>
            ) : (
              <p className="py-6 text-xs text-ink-3">前往「发现与订阅」浏览周一至周日新番放送表与热门片单。</p>
            )}
          </section>
        </div>
      ) : (
        <>
          {data && !data.qbitConnected && !demoMode && (
            <p title={data.qbitError || undefined} className="text-xs text-ink-3">下载引擎未连接，正在等待自动重连。</p>
          )}

          {hero && showHomeHeader && (
            <LibraryHero
              skin={skin} hero={hero} heroTitle={heroTitle} heroBg={heroBg}
              onHeroImgError={() => setHeroImgStage((s) => (s < 2 ? ((s + 1) as 1 | 2) : 2))}
              isFav={favorites.has(hero.hash)} onToggleFav={toggleFavorite}
              onPlay={onPlay} onOpen={openCard}
            />
          )}

          {/* Continue Watching Horizontal Shelf */}
          {rail.length > 0 && showHomeHeader && (
            <section className="space-y-3">
              <div className="flex items-baseline justify-between">
                <h2 className="text-sm font-medium text-ink">继续观看</h2>
                <span className="text-xs font-mono-num text-ink-3">{rail.length} 部</span>
              </div>
              <div className="flex gap-3.5 overflow-x-auto no-scrollbar snap-x snap-mandatory pb-0.5">
                {rail.map((t) => {
                  const title = t.tmdb?.title || parseMediaTitle(t.name).title;
                  const dlPct = Math.min(100, Math.round(t.progress * 100));
                  const watchPct = Math.round(t.watchProgress * 100);
                  const downloading = t.progress < 0.999;
                  const isDemo = isDemoHash(t.hash);
                  const rem = t.videoCount > 1 ? Math.max(0, t.videoCount - t.watchedCount) : 0;
                  const sub = downloading
                    ? `下载 ${dlPct}%${t.dlSpeed > 0 ? ` · ${formatSpeed(t.dlSpeed)}` : ''}`
                    : rem > 0 ? `已看 ${watchPct}% · 余 ${rem} 集` : `已看 ${watchPct}%`;
                  return (
                    <button key={t.hash} type="button" onClick={() => (t.primaryVideo?.existsOnDisk ? onPlay(t.hash, t.primaryVideo.index, title) : openCard(t.hash))} className="group w-[208px] sm:w-[232px] shrink-0 snap-start text-left flex flex-col">
                      <div className={`keep-dark relative aspect-video w-full overflow-hidden bg-[#111114] ${skin === 'mubi' ? '' : 'radius-theme'} ${skin === 'braun' || skin === 'paper' ? 'border border-hairline' : ''}`}>
                        <MediaThumb hash={t.hash} fileIndex={t.primaryVideo?.index} existsOnDisk={isDemo ? false : t.primaryVideo?.existsOnDisk} title={title} progress={t.progress} tmdbBackdrop={t.tmdb?.backdropUrl || t.tmdb?.posterUrl} compact vignette={false} />
                        <div className="absolute inset-0 bg-black/25 opacity-0 group-hover:opacity-100 transition flex items-center justify-center"><Play className="w-5 h-5 fill-white text-white" /></div>
                        <div className="absolute bottom-0 inset-x-0 h-[2px] bg-white/15">
                          <div className="h-full" style={{ width: `${downloading ? dlPct : watchPct}%`, backgroundColor: downloading ? 'var(--warn)' : skin === 'cinema' ? '#ffffff' : 'var(--signal)' }} />
                        </div>
                      </div>
                      <div className="pt-2 space-y-0.5">
                        <div className="text-xs font-medium text-ink truncate">{title}</div>
                        <div className="text-[11px] font-mono-num text-ink-3 truncate">{sub}</div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </section>
          )}

          {/* Minimalist Toolbar + Main Library Wall */}
          <section className="space-y-5">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 border-b border-hairline">
              <div role="tablist" aria-label="片库分类" className="flex items-center gap-1 overflow-x-auto no-scrollbar max-w-full">
                {tabs.map(({ id, label, count }) => {
                  const active = categoryTab === id;
                  return (
                    <button key={id} type="button" role="tab" aria-selected={active} onClick={() => setCategoryTab(id)} className={`relative inline-flex items-center gap-1.5 px-3 py-2.5 text-[13px] whitespace-nowrap transition -mb-px border-b-2 ${active ? 'border-[var(--signal)] text-ink font-medium' : 'border-transparent text-ink-3 hover:text-ink'}`}>
                      <span>{label}</span>
                      {count !== undefined && count > 0 && <span className="text-[11px] font-mono-num opacity-60">{count}</span>}
                    </button>
                  );
                })}
              </div>

              {categoryTab !== 'history' && (
                <div className="flex items-center gap-2 pb-2.5 md:pb-1.5">
                  <div className="relative flex-1 sm:flex-none sm:w-44 md:w-48">
                    <Search className="w-3.5 h-3.5 text-ink-3 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input type="text" aria-label="搜索片库" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="搜索片库..." className="cv-input w-full pl-8 pr-7 py-1.5 text-xs" />
                    {query && <button type="button" aria-label="清空搜索" onClick={() => setQuery('')} className="absolute right-1.5 top-1/2 -translate-y-1/2 p-1 text-ink-3 hover:text-ink"><X className="w-3 h-3" /></button>}
                  </div>
                  <FilterPopover filter={filter} setFilter={setFilter} libSort={libSort} setLibSort={setLibSort} viewMode={viewMode} setViewMode={setViewMode} favCount={counts.fav} />
                  <button type="button" aria-label="今晚随机推荐" title="今晚看什么（随机推荐）" onClick={() => rollTonightPick()} className="btn-ghost w-8 h-8 p-0 shrink-0">
                    <Dices className={`w-3.5 h-3.5 ${rolling ? 'animate-spin' : ''}`} />
                  </button>
                </div>
              )}
            </div>

            {categoryTab === 'history' ? (
              <div className="space-y-5">
                {historyStats && (
                  <div className="text-xs font-mono-num text-ink-3">
                    累计观影 {(historyStats.totalWatchSec / 3600).toFixed(1)}h · 已看完 {historyStats.completedCount} / {historyStats.totalWatchedCount} 部 · 已自动释放 {formatBytes(historyStats.totalFreedBytes)}
                  </div>
                )}
                {loadingHist ? (
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-[var(--grid-gap)]">{[0, 1, 2].map((i) => <Skeleton key={i} className="aspect-video w-full" />)}</div>
                ) : history.length === 0 ? (
                  <EmptyState icon={<History className="w-6 h-6" />} title="暂无观看历史" description="播放影片后会自动记录在这里，即便文件看完后被自动卸载也会保留观影足迹。" />
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-[var(--grid-gap)]">
                    {history.map((h) => {
                      const wp = Math.min(100, Math.round(h.progress * 100));
                      const art = h.backdropUrl || h.posterUrl;
                      return (
                        <article key={h.id} className="group flex flex-col">
                          <div className={`keep-dark relative aspect-video w-full bg-[#111114] overflow-hidden ${skin === 'mubi' ? '' : 'radius-theme'} ${skin === 'braun' || skin === 'paper' ? 'border border-hairline' : ''}`}>
                            {art ? <img src={art} alt={h.title} loading="lazy" onError={(e) => { e.currentTarget.style.display = 'none'; }} className="w-full h-full object-cover" />
                              : <div className="w-full h-full flex items-center justify-center text-zinc-600"><Film className="w-6 h-6" /></div>}
                            <button type="button" aria-label="删除观看历史" onClick={() => void delHist(h.id)} className={`absolute top-2.5 right-2.5 w-7 h-7 bg-black/65 hover:bg-rose-600 text-white/85 hover:text-white opacity-0 group-hover:opacity-100 focus-visible:opacity-100 flex items-center justify-center transition ${skin === 'mubi' ? '' : 'rounded-full'}`}>
                              <X className="w-3.5 h-3.5" />
                            </button>
                            <div className="absolute bottom-0 inset-x-0 h-[2px] bg-white/15">
                              <div className="h-full" style={{ width: `${wp}%`, backgroundColor: h.completed ? 'var(--ok)' : 'var(--signal)' }} />
                            </div>
                          </div>
                          <div className="pt-2.5 flex items-center justify-between gap-3">
                            <div className="min-w-0">
                              <div className="text-[13px] font-medium text-ink truncate" title={h.title}>{h.title}</div>
                              <div className="text-[11px] font-mono-num text-ink-3 mt-0.5 truncate">
                                {[h.completed ? '已看完' : `看到 ${wp}%`, h.durationSec > 0 ? `${formatDuration(h.positionSec)}/${formatDuration(h.durationSec)}` : null, !h.stillInLibrary ? '已释放' : null, new Date(h.watchedAt).toLocaleDateString()].filter(Boolean).join(' · ')}
                              </div>
                            </div>
                            {h.stillInLibrary
                              ? <button type="button" onClick={() => onPlay(h.torrentHash, h.fileIndex, h.title)} className="btn-primary px-3 py-1.5 text-xs shrink-0"><Play className="w-3 h-3 fill-current" /> 重看</button>
                              : <button type="button" onClick={() => onGoDiscover(h.title)} className="btn-ghost px-3 py-1.5 text-xs shrink-0">再搜</button>}
                          </div>
                        </article>
                      );
                    })}
                  </div>
                )}
              </div>
            ) : filtered.length === 0 ? (
              <div className="py-16 text-center space-y-2 border-b border-hairline">
                <div className="text-sm text-ink">{filter === 'favorite' ? '还没有收藏影片' : '当前筛选下没有匹配的影片'}</div>
                <p className="text-xs text-ink-3">{filter === 'favorite' ? '悬停影片封面点击右上角心形即可收藏' : '尝试清空搜索关键词或调整筛选条件'}</p>
              </div>
            ) : viewMode === 'grid' ? (
              <div className={gridClass}>
                {filtered.map((t) => <LibraryCard key={t.hash} t={t} skin={skin} isFav={favorites.has(t.hash)} onToggleFav={toggleFavorite} onOpen={openCard} onPlay={onPlay} />)}
              </div>
            ) : (
              <div className="divide-y divide-[var(--border)] border-b border-hairline">
                {filtered.map((t) => {
                  const parsed = parseMediaTitle(t.name);
                  const title = t.tmdb?.title || parsed.title;
                  const pct = Math.min(100, Math.round(t.progress * 1000) / 10);
                  const isDemo = isDemoHash(t.hash);
                  const fav = favorites.has(t.hash);
                  return (
                    <div key={t.hash} role="button" tabIndex={0} onClick={() => openCard(t.hash)} onKeyDown={cardKeyHandler(() => openCard(t.hash))} className="cv-auto py-3 px-2 flex items-center justify-between gap-4 hover:bg-[var(--surface)] cursor-pointer transition radius-theme">
                      <div className="flex items-center gap-3.5 min-w-0 flex-1">
                        <div className={`keep-dark w-24 aspect-video overflow-hidden shrink-0 border border-hairline ${skin === 'mubi' ? '' : 'radius-theme'}`}>
                          <MediaThumb hash={t.hash} fileIndex={t.primaryVideo?.index} existsOnDisk={isDemo ? false : t.primaryVideo?.existsOnDisk} title={title} progress={t.progress} tmdbBackdrop={t.tmdb?.backdropUrl || t.tmdb?.posterUrl} compact />
                        </div>
                        <div className="min-w-0">
                          <div className="text-sm font-medium text-ink truncate">{title}</div>
                          <div className="text-xs font-mono-num text-ink-3 mt-0.5 truncate">
                            {[t.tmdb?.year || parsed.year, parsed.resolution, formatBytes(t.size), t.videoCount > 1 ? `${t.videoCount} 集` : null, pct < 100 ? `下载 ${pct.toFixed(0)}%` : null, t.nextDeleteAt ? formatCountdown(t.nextDeleteAt) : null].filter(Boolean).join(' · ')}
                          </div>
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <button type="button" aria-label={fav ? `取消收藏 ${title}` : `收藏 ${title}`} aria-pressed={fav} onClick={(e) => toggleFavorite(t.hash, e)} className={`icon-btn w-8 h-8 ${fav ? 'text-[var(--danger)]' : ''}`}>
                          <Heart className={`w-3.5 h-3.5 ${fav ? 'fill-current' : ''}`} />
                        </button>
                        {t.primaryVideo?.existsOnDisk && (
                          <button type="button" onClick={(e) => { e.stopPropagation(); onPlay(t.hash, t.primaryVideo!.index, title); }} className="btn-primary px-3.5 py-1.5 text-xs"><Play className="w-3 h-3 fill-current" /> 播放</button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </>
      )}

      <DetailModal torrent={detailTorrent} onClose={() => setDetailHash(null)} onRefresh={onRefresh} onPlay={onPlay} />

      {/* Demo Showcase Preview Modal (Zero 404s for demo-* items) */}
      <Modal open={Boolean(demoInspect)} onClose={() => setDemoInspect(null)} maxWidth="md" title="影片档案预览">
        {demoInspect && (() => {
          const parsed = parseMediaTitle(demoInspect.name);
          const title = demoInspect.tmdb?.title || parsed.title;
          return (
            <div className="p-5 sm:p-6 space-y-4">
              <div className={`keep-dark relative aspect-video overflow-hidden border border-hairline ${skin === 'mubi' ? '' : 'radius-theme'}`}>
                <MediaThumb hash={demoInspect.hash} existsOnDisk={false} title={title} progress={demoInspect.progress} tmdbBackdrop={demoInspect.tmdb?.backdropUrl || demoInspect.tmdb?.posterUrl} />
              </div>
              <div className="space-y-1.5">
                <h3 className="font-display text-lg font-semibold text-ink">{title}</h3>
                <div className="text-xs font-mono-num text-ink-3">
                  {[demoInspect.tmdb?.year || parsed.year, demoInspect.tmdb && demoInspect.tmdb.rating > 0 ? `★ ${demoInspect.tmdb.rating.toFixed(1)}` : null, parsed.resolution, formatBytes(demoInspect.size), demoInspect.videoCount > 1 ? `${demoInspect.videoCount} 集` : null].filter(Boolean).join(' · ')}
                </div>
                {demoInspect.tmdb?.overview && <p className="text-xs text-ink-2 leading-relaxed pt-1">{demoInspect.tmdb.overview}</p>}
              </div>
              <p className="text-[11px] text-ink-3 border-t border-hairline pt-3 leading-relaxed">
                当前为离线演示片库，可在右上角切换四套界面风格；添加真实磁力或连接下载引擎后即可原画直出播放。
              </p>
              <div className="flex items-center justify-between gap-2 pt-1">
                {onToggleDemoMode && <button type="button" onClick={() => { setDemoInspect(null); onToggleDemoMode(); }} className="btn-ghost px-3.5 py-2 text-xs">切回真实片库</button>}
                <button type="button" onClick={() => { setDemoInspect(null); onGoDiscover(title); }} className="btn-primary px-4 py-2 text-xs ml-auto"><Compass className="w-3.5 h-3.5" /> 去搜真实片源</button>
              </div>
            </div>
          );
        })()}
      </Modal>

      {/* Tonight Pick Random Shuffle Modal */}
      <Modal open={Boolean(luckyPick)} onClose={() => setLuckyPick(null)} maxWidth="md" title="今晚看什么">
        {luckyPick && (() => {
          const parsed = parseMediaTitle(luckyPick.name);
          const title = luckyPick.tmdb?.title || parsed.title;
          const isDemo = isDemoHash(luckyPick.hash);
          return (
            <div className="p-5 sm:p-6 space-y-4">
              <div className={`keep-dark relative aspect-video overflow-hidden border border-hairline transition duration-200 ${skin === 'mubi' ? '' : 'radius-theme'} ${rolling ? 'scale-[0.98] opacity-60' : 'scale-100 opacity-100'}`}>
                <MediaThumb hash={luckyPick.hash} fileIndex={luckyPick.primaryVideo?.index} existsOnDisk={isDemo ? false : luckyPick.primaryVideo?.existsOnDisk} title={title} progress={luckyPick.progress} tmdbBackdrop={luckyPick.tmdb?.backdropUrl || luckyPick.tmdb?.posterUrl} />
              </div>
              <div className="space-y-1.5">
                <h3 className="font-display text-lg font-semibold text-ink">{title}</h3>
                <div className="text-xs font-mono-num text-ink-3">
                  {[luckyPick.tmdb?.year || parsed.year, luckyPick.tmdb && luckyPick.tmdb.rating > 0 ? `★ ${luckyPick.tmdb.rating.toFixed(1)}` : null, parsed.resolution, formatBytes(luckyPick.size)].filter(Boolean).join(' · ')}
                </div>
                {luckyPick.tmdb?.overview && <p className="text-xs text-ink-2 leading-relaxed line-clamp-3 pt-1">{luckyPick.tmdb.overview}</p>}
              </div>
              <div className="flex items-center justify-between gap-2 pt-2 border-t border-hairline">
                <button type="button" disabled={rolling} onClick={() => rollTonightPick(luckyPick.hash)} className="btn-ghost px-4 py-2 text-xs">
                  <Dices className={`w-3.5 h-3.5 ${rolling ? 'animate-spin' : ''}`} /> {rolling ? '挑选...' : '换一部'}
                </button>
                <div className="flex items-center gap-2">
                  <button type="button" onClick={() => { openCard(luckyPick.hash); setLuckyPick(null); }} className="btn-ghost px-4 py-2 text-xs">详情</button>
                  {luckyPick.primaryVideo?.existsOnDisk && (
                    <button type="button" onClick={() => { const p = luckyPick; setLuckyPick(null); onPlay(p.hash, p.primaryVideo!.index, title); }} className="btn-primary px-5 py-2 text-xs"><Play className="w-3.5 h-3.5 fill-current" /> 立即播放</button>
                  )}
                </div>
              </div>
            </div>
          );
        })()}
      </Modal>
    </div>
  );
};
