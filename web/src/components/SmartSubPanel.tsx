import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight, CalendarDays, Check, CheckSquare, Clapperboard, Download, Edit3, Eye, Film,
  History, Layers, Pause, Play, Plus, Radar, RefreshCw, Repeat, Search, Square, Trash2, Wand2, X,
} from 'lucide-react';
import type {
  AnalyzedRssBangumi, DiscoverCalendarDay, DiscoverCalendarItem, DiscoverCalendarResponse,
  DiscoverItem, DiscoverResponse, EvaluatedSubscriptionCandidate, HubSearchResponse, HubSearchResult,
  MediaSubscriptionItemRecord, MediaSubscriptionRecord, ParsedRssBangumiCluster, QualityPreference,
  QualityProfile, SubscriptionFeedItem, SubscriptionKind, TmdbMeta,
} from '../types';
import { apiFetch, formatBytes, formatTimeAgo, parseMediaTitle } from '../lib/api';
import { EmptyState, Modal, NumberInput, SegmentedControl, Skeleton, Switch, useToast } from './ui';

export interface SubDraft {
  id?: number;
  kind: SubscriptionKind;
  title: string;
  originalTitle: string;
  searchQuery: string;
  tmdbId: number | null;
  mediaType: 'movie' | 'tv';
  year: string;
  posterUrl: string;
  backdropUrl: string;
  rating: number;
  overview: string;
  season: number;
  startEpisode: number;
  fansubGroup: string;
  rssUrl: string;
  preferredQuality: QualityPreference;
  qualityProfile: QualityProfile;
  preferChineseSub: boolean;
  excludeCam: boolean;
  autoUpgrade: boolean;
  minSeeders: number;
  minSizeMb: number;
  maxSizeMb: number;
  includeRegex: string;
  excludeRegex: string;
  intervalMin: number;
  bingeMode: boolean;
  status: 'active' | 'paused' | 'completed';
  bestQualityScore?: number;
}

interface QualityPresetSpec {
  id: Exclude<QualityProfile, 'custom'>;
  label: string;
  badge: string;
  desc: string;
  tone: 'amber' | 'sky' | 'emerald' | 'ivory';
  apply: (cur: SubDraft) => Partial<SubDraft>;
}

export const QUALITY_PRESETS: QualityPresetSpec[] = [
  {
    id: '4k_collector',
    label: '极致 4K 收藏',
    badge: '4K · HDR',
    desc: '锁定 4K 高码率原盘/WEB-DL，屏蔽枪版并自动洗版',
    tone: 'amber',
    apply: (cur) => ({
      qualityProfile: '4k_collector',
      preferredQuality: '4K',
      preferChineseSub: true,
      excludeCam: true,
      autoUpgrade: cur.kind === 'movie',
      minSeeders: cur.kind === 'movie' ? 3 : 2,
      maxSizeMb: cur.kind === 'movie' ? 45000 : 12000,
    }),
  },
  {
    id: '1080p_sweetspot',
    label: '小盘 1080P 甜点',
    badge: '省空间',
    desc: '体积精简的 1080P 高清源，小盘 VPS 首选不爆盘',
    tone: 'sky',
    apply: (cur) => ({
      qualityProfile: '1080p_sweetspot',
      preferredQuality: '1080P',
      preferChineseSub: true,
      excludeCam: true,
      autoUpgrade: false,
      minSeeders: 2,
      maxSizeMb: cur.kind === 'movie' ? 12000 : 4500,
      bingeMode: cur.kind !== 'movie',
    }),
  },
  {
    id: 'fast_upgrade',
    label: '抢鲜 + 自动洗版',
    badge: '1080P → 4K',
    desc: '屏蔽枪版，先下 1080P 尝鲜，出 4K/BluRay 自动升级',
    tone: 'emerald',
    apply: () => ({
      kind: 'movie',
      mediaType: 'movie',
      season: 0,
      qualityProfile: 'fast_upgrade',
      preferredQuality: '4K',
      preferChineseSub: true,
      excludeCam: true,
      autoUpgrade: true,
      minSeeders: 2,
      maxSizeMb: 35000,
      intervalMin: 30,
      bingeMode: false,
    }),
  },
  {
    id: 'anime_chs',
    label: '动漫简繁追更',
    badge: 'AutoBangumi',
    desc: '新番 1080P 简繁内封字幕优先，高频巡检按集去重',
    tone: 'ivory',
    apply: () => ({
      kind: 'anime',
      mediaType: 'tv',
      season: 1,
      qualityProfile: 'anime_chs',
      preferredQuality: '1080P',
      preferChineseSub: true,
      excludeCam: true,
      autoUpgrade: false,
      minSeeders: 1,
      maxSizeMb: 4000,
      intervalMin: 30,
      bingeMode: true,
    }),
  },
];

const PROFILE_LABEL: Record<QualityProfile, string> = {
  '4k_collector': '极致 4K 收藏',
  '1080p_sweetspot': '小盘 1080P 甜点',
  fast_upgrade: '抢鲜洗版',
  anime_chs: '动漫简繁追更',
  custom: '自定义规则',
};

const KIND_LABEL: Record<SubscriptionKind, string> = {
  anime: '新番',
  tv: '剧集',
  movie: '电影',
};

export function makeSubDraft(kind: SubscriptionKind = 'anime', tmdb?: TmdbMeta | null): SubDraft {
  const k: SubscriptionKind = tmdb ? (tmdb.isAnime ? 'anime' : tmdb.mediaType === 'movie' ? 'movie' : 'tv') : kind;
  const rawTmdbId = tmdb?.tmdbId ?? null;
  const normalizedTmdbId = rawTmdbId !== null && rawTmdbId > 0 ? rawTmdbId : null;
  return {
    kind: k,
    title: tmdb?.title || '',
    originalTitle: tmdb?.englishTitle || tmdb?.originalTitle || '',
    searchQuery: '',
    tmdbId: normalizedTmdbId,
    mediaType: k === 'movie' ? 'movie' : 'tv',
    year: tmdb?.year || '',
    posterUrl: tmdb?.posterUrl || '',
    backdropUrl: tmdb?.backdropUrl || '',
    rating: tmdb?.rating || 0,
    overview: tmdb?.overview || '',
    season: k === 'movie' ? 0 : 1,
    startEpisode: 1,
    fansubGroup: '',
    rssUrl: '',
    preferredQuality: k === 'movie' ? '4K' : '1080P',
    qualityProfile: k === 'anime' ? 'anime_chs' : k === 'movie' ? 'fast_upgrade' : '1080p_sweetspot',
    preferChineseSub: true,
    excludeCam: true,
    autoUpgrade: k === 'movie',
    minSeeders: k === 'movie' ? 2 : 1,
    minSizeMb: 0,
    maxSizeMb: k === 'movie' ? 30000 : 6000,
    includeRegex: '',
    excludeRegex: '',
    intervalMin: k === 'anime' ? 30 : 60,
    bingeMode: k !== 'movie',
    status: 'active',
  };
}

function calendarItemToMeta(item: DiscoverCalendarItem): TmdbMeta {
  return {
    tmdbId: -Math.abs(item.bangumiId || 1),
    mediaType: 'tv',
    title: item.title,
    originalTitle: item.originalTitle,
    englishTitle: item.originalTitle,
    year: item.airDate ? item.airDate.slice(0, 4) : '',
    overview: item.summary || item.overview || '',
    rating: item.rating || 0,
    posterUrl: item.posterUrl || '',
    backdropUrl: item.backdropUrl || item.posterUrl || '',
    isAnime: true,
  };
}

/** Minimalist 3-Stage Hairline Track for Movie Quality Upgrades */
const MovieQualityTrack: React.FC<{ sub: MediaSubscriptionRecord }> = ({ sub }) => {
  const step1Done = sub.excludeCam;
  const step2Done = sub.matchedCount > 0 || sub.bestQualityScore >= 280;
  const wants4k = sub.preferredQuality === '4K' || sub.autoUpgrade;
  const step3Done = sub.status === 'completed' || (wants4k ? sub.bestQualityScore >= 500 : step2Done);
  const step3Label = wants4k ? '4K 洗版' : `${sub.preferredQuality} 达成`;

  const steps = [
    { label: '屏蔽枪版', done: step1Done, active: !step1Done },
    { label: '1080P 入库', done: step2Done, active: step1Done && !step2Done },
    { label: step3Label, done: step3Done, active: step2Done && !step3Done },
  ];

  return (
    <div className="pt-1 flex items-center gap-2 text-[11px]" aria-label="电影洗版进度">
      {steps.map((st, idx) => (
        <React.Fragment key={st.label}>
          <div className="inline-flex items-center gap-1.5 whitespace-nowrap">
            <span
              className="w-1.5 h-1.5 rounded-full shrink-0"
              style={{
                backgroundColor: st.done ? 'var(--ok)' : st.active ? 'var(--signal)' : 'var(--border-strong)',
              }}
            />
            <span className={st.done ? 'text-ink font-medium' : st.active ? 'text-ink-2' : 'text-ink-3'}>
              {st.label}
            </span>
          </div>
          {idx < steps.length - 1 && (
            <div
              className="h-px flex-1 min-w-[12px]"
              style={{ backgroundColor: st.done ? 'var(--ok)' : 'var(--border)', opacity: st.done ? 0.55 : 1 }}
            />
          )}
        </React.Fragment>
      ))}
    </div>
  );
};

/** Clean 2:3 Overseerr × MUBI Vertical Poster Card — clicking opens Instant Download Modal */
const DiscoverPosterCard: React.FC<{
  title: string;
  subtitle: string;
  posterUrl: string;
  subbed: boolean;
  onOpen: () => void;
  onSubscribe: () => void;
}> = ({ title, subtitle, posterUrl, subbed, onOpen, onSubscribe }) => (
  <article className="group flex flex-col">
    <div
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpen(); } }}
      className="keep-dark relative aspect-[2/3] w-full overflow-hidden bg-[#111114] border border-hairline radius-theme cursor-pointer text-left"
    >
      {posterUrl ? (
        <img
          src={posterUrl}
          alt={title}
          loading="lazy"
          className="w-full h-full object-cover transition-transform duration-500 ease-out group-hover:scale-[1.03]"
        />
      ) : (
        <div className="w-full h-full flex items-center justify-center text-white/25">
          <Film className="w-6 h-6" />
        </div>
      )}

      {/* Quiet subscribed check — the ONLY resting mark allowed on artwork */}
      {subbed && (
        <span
          title="已订阅"
          aria-label="已订阅"
          className="absolute top-2 right-2 w-[22px] h-[22px] flex items-center justify-center bg-black/70 backdrop-blur-sm text-white border border-white/15 radius-theme"
        >
          <Check className="w-3 h-3 stroke-[2.5]" />
        </span>
      )}

      {/* Desktop hover / keyboard-focus action veil */}
      <div className="hidden sm:flex opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity duration-200 absolute inset-0 bg-gradient-to-t from-black/88 via-black/25 to-transparent flex-col justify-end p-2.5">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); onOpen(); }}
            className="flex-1 py-1.5 text-[11px] font-medium inline-flex items-center justify-center gap-1 bg-white text-black hover:bg-white/90 transition radius-theme"
          >
            <Download className="w-3 h-3" />下载
          </button>
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); onSubscribe(); }}
            className="flex-1 py-1.5 text-[11px] font-medium inline-flex items-center justify-center gap-1 bg-black/65 backdrop-blur-sm border border-white/20 text-white hover:bg-black/85 transition radius-theme"
          >
            {subbed ? <><Check className="w-3 h-3" />已订</> : <><Radar className="w-3 h-3" />订阅</>}
          </button>
        </div>
      </div>
    </div>

    {/* Clean 2-line caption beneath poster */}
    <div className="mt-2.5 space-y-0.5 min-w-0">
      <button
        type="button"
        onClick={onOpen}
        className="block w-full text-left text-[13px] font-medium text-ink hover:opacity-80 leading-snug truncate transition"
        title={title}
      >
        {title}
      </button>
      <div className="text-[11px] text-ink-3 font-mono-num truncate">
        {subtitle}
      </div>
      {/* Touch-friendly minimal text links on mobile only */}
      <div className="flex sm:hidden items-center gap-3 pt-1 text-[11px]">
        <button type="button" onClick={onOpen} className="text-ink font-medium">
          下载
        </button>
        <span className="text-ink-3">·</span>
        <button
          type="button"
          onClick={onSubscribe}
          className={subbed ? 'text-[var(--ok)] font-medium' : 'text-ink-2'}
        >
          {subbed ? '已订阅' : '订阅'}
        </button>
      </div>
    </div>
  </article>
);

const CAM_QUICK_RE = /\b(cam|camrip|hdcam|ts|hdts|telesync|tc|telecine|scr|dvdscr|r5|枪版|抢先版)\b/i;

function scoreQuickSource(item: HubSearchResult, meta: TmdbMeta): number {
  if (!item.magnetUrl && !item.downloadUrl) return -9999;
  let score = Math.min(item.seeders, 120);
  if (item.seeders >= 5) score += 80;
  else if (item.seeders === 0) score -= 120;
  if (CAM_QUICK_RE.test(item.title)) score -= 500;
  if (item.exceedsLimit) score -= 240;
  if (item.resolution === '1080P') score += 120;
  else if (item.resolution === '4K') score += 115;
  else if (item.resolution === '720P') score += 40;
  if (item.tags.includes('中字')) score += 75;
  if (item.tags.includes('BLURAY') || item.tags.includes('WEB-DL') || item.tags.includes('REMUX')) score += 45;
  if (meta.mediaType === 'movie' && /^\d{4}$/.test(meta.year || '')) {
    const years = item.title.match(/\b(19|20)\d{2}\b/g);
    if (years?.includes(meta.year)) score += 70;
    else if (years && years.length > 0) score -= 140;
  }
  return score;
}

/** Apple TV+ × Overseerr Instant Media Detail & Direct Download Modal */
const DiscoverMediaModal: React.FC<{
  media: TmdbMeta | null;
  subbed: boolean;
  onClose: () => void;
  onSubscribe: (meta: TmdbMeta) => void;
  onFullSearch: (q: string, meta: TmdbMeta) => void;
  onDownloaded?: (warning?: string) => void;
  onGoLibrary?: () => void;
}> = ({ media, subbed, onClose, onSubscribe, onFullSearch, onDownloaded, onGoLibrary }) => {
  const { toast } = useToast();
  const [loading, setLoading] = useState(false);
  const [searchData, setSearchData] = useState<HubSearchResponse | null>(null);
  const [loadErr, setLoadErr] = useState('');
  const [qualityTab, setQualityTab] = useState<'ALL' | '4K' | '1080P' | 'CHS'>('ALL');
  const [pushingIds, setPushingIds] = useState<Set<string>>(() => new Set());
  const [pushedIds, setPushedIds] = useState<Record<string, boolean>>({});
  const abortRef = useRef<AbortController | null>(null);

  const isMovie = media?.mediaType === 'movie' && !media?.isAnime;
  const searchCategory = media?.isAnime ? 'anime' : media?.mediaType === 'movie' ? 'movies' : 'tv';

  const runQuickFetch = useCallback(async (m: TmdbMeta) => {
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setLoading(true);
    setLoadErr('');
    setSearchData(null);
    setQualityTab('ALL');
    setPushedIds({});

    const rawAlt = (m.englishTitle || m.originalTitle || '').trim();
    const hasLatinAlt = Boolean(rawAlt) && /[a-zA-Z]{2,}/.test(rawAlt) && rawAlt.toLowerCase() !== m.title.toLowerCase();
    const altQuery = hasLatinAlt
      ? (m.mediaType === 'movie' && !m.isAnime && /^\d{4}$/.test(m.year || '') ? `${rawAlt} ${m.year}` : rawAlt)
      : '';
    const primaryQuery = m.title.trim() || rawAlt;
    const cat = m.isAnime ? 'anime' : m.mediaType === 'movie' ? 'movies' : 'tv';

    try {
      const p = new URLSearchParams({ q: primaryQuery, category: cat, sort: 'seeders', bilingual: 'true' });
      if (altQuery) p.set('altQuery', altQuery);
      const res = await apiFetch<HubSearchResponse>(`/api/hub/search?${p}`, { signal: ctrl.signal, timeoutMs: 25_000 });
      if (!ctrl.signal.aborted) setSearchData(res);
    } catch (err) {
      if (!ctrl.signal.aborted) setLoadErr(err instanceof Error ? err.message : '搜索片源失败');
    } finally {
      if (!ctrl.signal.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!media) {
      abortRef.current?.abort();
      setSearchData(null);
      setLoadErr('');
      return;
    }
    void runQuickFetch(media);
    return () => { abortRef.current?.abort(); };
  }, [media, runQuickFetch]);

  const rankedResults = useMemo(() => {
    if (!media || !searchData) return [];
    return [...searchData.results]
      .filter((r) => Boolean(r.magnetUrl || r.downloadUrl))
      .sort((a, b) => scoreQuickSource(b, media) - scoreQuickSource(a, media));
  }, [media, searchData]);

  const recommended = useMemo(() => {
    if (!media || !rankedResults.length) return null;
    const best = rankedResults[0];
    return scoreQuickSource(best, media) > -200 ? best : null;
  }, [media, rankedResults]);

  const filteredResults = useMemo(() => {
    if (qualityTab === 'ALL') return rankedResults;
    if (qualityTab === 'CHS') return rankedResults.filter((r) => r.tags.includes('中字'));
    return rankedResults.filter((r) => r.resolution === qualityTab);
  }, [rankedResults, qualityTab]);

  const handleDownload = useCallback(async (item: HubSearchResult, bingeMode: boolean) => {
    if (!media) return;
    setPushingIds((p) => new Set(p).add(item.id));
    try {
      const tmdbPayload = media.tmdbId > 0 && (media.mediaType === 'movie' || media.mediaType === 'tv')
        ? { tmdbCandidate: media }
        : {};
      const res = await apiFetch<{ ok: boolean; warning?: string }>('/api/hub/download', {
        method: 'POST',
        body: JSON.stringify({
          magnetUrl: item.magnetUrl,
          downloadUrl: item.downloadUrl,
          title: item.title,
          sequential: true,
          bingeMode,
          ...tmdbPayload,
        }),
      });
      setPushedIds((p) => ({ ...p, [item.id]: true }));
      toast.ok(
        bingeMode ? `已按追剧模式加入影院：${media.title}` : `已加入影院边下边播：${media.title}`,
        onGoLibrary ? { label: '前往影院', onClick: () => { onClose(); onGoLibrary(); } } : undefined
      );
      onDownloaded?.(res.warning);
    } catch (err) {
      toast.err(err instanceof Error ? err.message : '推送下载失败');
    } finally {
      setPushingIds((p) => { const n = new Set(p); n.delete(item.id); return n; });
    }
  }, [media, onClose, onDownloaded, onGoLibrary, toast]);

  if (!media) return null;

  const altName = (media.englishTitle || media.originalTitle || '').trim();
  const kindLabel = media.isAnime ? '新番动漫' : media.mediaType === 'movie' ? '电影' : '剧集';
  const has4k = rankedResults.some((r) => r.resolution === '4K');
  const has1080 = rankedResults.some((r) => r.resolution === '1080P');
  const hasChs = rankedResults.some((r) => r.tags.includes('中字'));

  return (
    <Modal open={Boolean(media)} onClose={onClose} maxWidth="2xl" bareHeader>
      <div className="flex flex-col max-h-[90dvh]">
        {/* Top Media Overview */}
        <div className="p-5 sm:p-6 border-b border-hairline flex items-start gap-4 sm:gap-5 relative shrink-0">
          <div className="keep-dark w-20 sm:w-24 aspect-[2/3] shrink-0 overflow-hidden bg-[#111114] border border-hairline radius-theme">
            {media.posterUrl ? (
              <img src={media.posterUrl} alt={media.title} className="w-full h-full object-cover" />
            ) : (
              <div className="w-full h-full flex items-center justify-center text-white/25"><Film className="w-6 h-6" /></div>
            )}
          </div>

          <div className="min-w-0 flex-1 pr-8 space-y-2">
            <div>
              <div className="flex items-center gap-2 text-[11px] text-ink-3 font-mono-num flex-wrap">
                <span>{kindLabel}</span>
                {media.year && <><span>·</span><span>{media.year}</span></>}
                {media.rating > 0 && <><span>·</span><span>★ {media.rating.toFixed(1)}</span></>}
              </div>
              <h2 className="font-display text-xl sm:text-2xl font-semibold tracking-tight text-ink mt-1 leading-snug">
                {media.title}
              </h2>
              {altName && altName !== media.title && (
                <div className="text-xs text-ink-3 mt-0.5 truncate">{altName}</div>
              )}
            </div>

            {media.overview && (
              <p className="text-xs text-ink-2 leading-relaxed line-clamp-3">{media.overview}</p>
            )}

            <div className="flex items-center gap-2 pt-1 flex-wrap">
              <button
                type="button"
                onClick={() => { const m = media; onClose(); onSubscribe(m); }}
                className="btn-ghost px-3 py-1.5 text-xs"
              >
                {subbed ? <><Check className="w-3.5 h-3.5 text-[var(--ok)]" />已自动订阅</> : <><Radar className="w-3.5 h-3.5" />自动追更 / 洗版</>}
              </button>
              <button
                type="button"
                onClick={() => {
                  const m = media;
                  const q = altName && m.mediaType === 'movie' && !m.isAnime && m.year ? `${altName} ${m.year}` : m.title;
                  onClose();
                  onFullSearch(q, m);
                }}
                className="btn-ghost px-3 py-1.5 text-xs"
              >
                <Search className="w-3.5 h-3.5" />前往完整搜源
              </button>
            </div>
          </div>

          <button
            type="button"
            aria-label="关闭"
            onClick={onClose}
            className="icon-btn w-8 h-8 absolute top-4 right-4"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Instant Download Section */}
        <div className="p-5 sm:p-6 overflow-y-auto space-y-4">
          {loading ? (
            <div className="space-y-3">
              <div className="flex items-center justify-between text-xs text-ink-2">
                <span>正在并发检索可直接下载的高清片源...</span>
                <RefreshCw className="w-3.5 h-3.5 animate-spin text-ink-3" />
              </div>
              <Skeleton className="h-16 w-full" />
              <div className="space-y-2">
                <Skeleton className="h-12 w-full" />
                <Skeleton className="h-12 w-full" />
                <Skeleton className="h-12 w-full" />
              </div>
            </div>
          ) : loadErr ? (
            <div className="py-8 text-center space-y-3">
              <div className="text-xs text-[var(--danger)]">{loadErr}</div>
              <button type="button" onClick={() => void runQuickFetch(media)} className="btn-ghost px-4 py-1.5 text-xs">
                <RefreshCw className="w-3.5 h-3.5" />重试搜源
              </button>
            </div>
          ) : !rankedResults.length ? (
            <div className="py-8 text-center space-y-3 border border-hairline bg-[var(--surface)] radius-theme px-6">
              <div className="text-sm font-medium text-ink">
                {searchData && searchData.sourcesQueried === 0
                  ? '尚未配置搜索索引源'
                  : '暂未找到可直接下载的高清片源'}
              </div>
              <p className="text-xs text-ink-3 max-w-md mx-auto leading-relaxed">
                {searchData && searchData.sourcesQueried === 0
                  ? '请先在「片源接入」中配置 Prowlarr 或 Torznab 索引站。'
                  : '可能是影片尚未上映、流媒体未出，或原站片名略有差异。你可以开启自动蹲源，出清晰资源时自动下载入库。'}
              </p>
              <div className="flex items-center justify-center gap-2 pt-1 flex-wrap">
                <button
                  type="button"
                  onClick={() => { const m = media; onClose(); onSubscribe(m); }}
                  className="btn-primary px-4 py-2 text-xs"
                >
                  <Radar className="w-3.5 h-3.5" />设为自动蹲源
                </button>
                <button
                  type="button"
                  onClick={() => { const m = media; onClose(); onFullSearch(m.title, m); }}
                  className="btn-ghost px-4 py-2 text-xs"
                >
                  <Search className="w-3.5 h-3.5" />手动换词搜源
                </button>
              </div>
            </div>
          ) : (
            <>
              {/* Hero Recommended One-Click Download Strip */}
              {recommended && (() => {
                const isPushing = pushingIds.has(recommended.id);
                const isPushed = Boolean(pushedIds[recommended.id]);
                const recMeta = [
                  recommended.resolution || '高清',
                  ...recommended.tags.slice(0, 2),
                  recommended.sizeBytes > 0 ? formatBytes(recommended.sizeBytes) : '',
                  `${recommended.seeders} 做种`,
                  recommended.indexer,
                ].filter(Boolean).join(' · ');
                return (
                  <div className="p-4 border border-hairline bg-[var(--surface)] radius-theme flex flex-col sm:flex-row sm:items-center justify-between gap-3.5">
                    <div className="min-w-0 space-y-1">
                      <div className="flex items-center gap-2 text-[11px] text-ink-3">
                        <span className="w-1.5 h-1.5 rounded-full bg-[var(--signal)] shrink-0" />
                        <span className="text-ink font-medium">推荐最佳片源</span>
                        <span className="font-mono-num truncate">{recMeta}</span>
                      </div>
                      <div className="text-xs text-ink-2 truncate" title={recommended.title}>
                        {recommended.title}
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      {isPushed ? (
                        <button
                          type="button"
                          onClick={() => { onClose(); onGoLibrary?.(); }}
                          className="btn-primary px-4 py-2 text-xs"
                        >
                          <Check className="w-3.5 h-3.5" />已加入 · 去观看 <ArrowRight className="w-3.5 h-3.5" />
                        </button>
                      ) : (
                        <>
                          <button
                            type="button"
                            disabled={isPushing}
                            onClick={() => void handleDownload(recommended, false)}
                            className="btn-primary px-4 py-2 text-xs"
                          >
                            <Download className="w-3.5 h-3.5" />
                            {isPushing ? '推送中...' : '一键边下边播'}
                          </button>
                          {!isMovie && (
                            <button
                              type="button"
                              disabled={isPushing}
                              onClick={() => void handleDownload(recommended, true)}
                              title="仅先下前几集，保护服务器磁盘"
                              className="btn-ghost px-3 py-2 text-xs"
                            >
                              <Repeat className="w-3.5 h-3.5" />追剧
                            </button>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                );
              })()}

              {/* Quality Filter Strip + Count */}
              <div className="flex items-center justify-between gap-3 flex-wrap border-b border-hairline pb-2 text-xs">
                <div className="flex items-center gap-4">
                  {([
                    ['ALL', `全部 (${rankedResults.length})`, true],
                    ['4K', '4K', has4k],
                    ['1080P', '1080P', has1080],
                    ['CHS', '中字', hasChs],
                  ] as const).filter(([, , show]) => show).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setQualityTab(id)}
                      className={`pb-2 -mb-[9px] border-b-2 transition ${
                        qualityTab === id
                          ? 'border-[var(--signal)] text-ink font-medium'
                          : 'border-transparent text-ink-3 hover:text-ink'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <span className="text-[11px] text-ink-3 font-mono-num">
                  已查 {searchData?.sourcesQueried ?? 0} 站 · {searchCategory === 'movies' ? '电影分类' : searchCategory === 'anime' ? '动漫分类' : '剧集分类'}
                </span>
              </div>

              {/* Direct Download Source List */}
              <div className="divide-y divide-[var(--border)] border border-hairline bg-[var(--surface)] radius-theme">
                {filteredResults.slice(0, 25).map((item) => {
                  const isPushing = pushingIds.has(item.id);
                  const isPushed = Boolean(pushedIds[item.id]);
                  const parsed = parseMediaTitle(item.title);
                  const specLine = [
                    item.resolution,
                    ...item.tags.slice(0, 3),
                    item.sizeBytes > 0 ? formatBytes(item.sizeBytes) : '',
                    item.indexer,
                  ].filter(Boolean).join(' · ');

                  return (
                    <div
                      key={item.id}
                      className="px-3.5 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-[var(--surface-2)] transition"
                    >
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="text-xs font-medium text-ink truncate" title={item.title}>
                          {parsed.title}{parsed.year ? ` (${parsed.year})` : ''}
                        </div>
                        <div className="text-[11px] text-ink-3 truncate" title={item.title}>
                          {item.title}
                        </div>
                        <div className="flex items-center gap-2 text-[11px] text-ink-3 font-mono-num flex-wrap pt-0.5">
                          <span>{specLine}</span>
                          <span>·</span>
                          <span className="inline-flex items-center gap-1">
                            <span
                              className="w-1.5 h-1.5 rounded-full"
                              style={{ backgroundColor: item.seeders >= 10 ? 'var(--ok)' : item.seeders > 0 ? 'var(--warn)' : 'var(--border-strong)' }}
                            />
                            <span className="text-ink-2">{item.seeders}</span> 做种
                          </span>
                          {item.exceedsLimit && <span className="text-[var(--danger)]">超配额</span>}
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        {isPushed ? (
                          <button
                            type="button"
                            onClick={() => { onClose(); onGoLibrary?.(); }}
                            className="btn-ghost px-3 py-1.5 text-[11px] text-[var(--ok)]"
                          >
                            <Check className="w-3 h-3" />已加入 · 去观看
                          </button>
                        ) : (
                          <>
                            <button
                              type="button"
                              disabled={isPushing}
                              onClick={() => void handleDownload(item, false)}
                              className="btn-primary px-3 py-1.5 text-[11px]"
                            >
                              <Download className="w-3 h-3" />{isPushing ? '推送中' : '下载'}
                            </button>
                            {!isMovie && (
                              <button
                                type="button"
                                disabled={isPushing}
                                onClick={() => void handleDownload(item, true)}
                                title="追剧模式（按集预载）"
                                className="btn-ghost px-2.5 py-1.5 text-[11px]"
                              >
                                <Repeat className="w-3 h-3" />追剧
                              </button>
                            )}
                          </>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>

              {searchData && searchData.errors.length > 0 && (
                <div className="text-[11px] text-ink-3">
                  {searchData.errors.slice(0, 2).join(' · ')}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </Modal>
  );
};

const CandidateList: React.FC<{ items: EvaluatedSubscriptionCandidate[] }> = ({ items }) => (
  !items.length ? (
    <div className="py-6 text-center text-xs text-ink-3 border border-dashed border-hairline radius-theme">
      暂无候选种子，可尝试调整搜索词或接入更多索引站
    </div>
  ) : (
    <div className="max-h-72 overflow-y-auto border border-hairline bg-[var(--bg-elevated)] radius-theme">
      {items.slice(0, 30).map((it) => {
        const meta = [
          it.indexer,
          it.parsed.fansub ? `[${it.parsed.fansub}]` : '',
          it.parsed.episode !== null ? it.itemKey : '',
          it.parsed.resolution,
          it.parsed.source,
          it.parsed.hasChineseSub ? '中字' : '',
          it.sizeBytes > 0 ? formatBytes(it.sizeBytes) : '未知',
          `做种 ${it.seeders}`,
          `评分 ${it.parsed.qualityScore}`,
        ].filter(Boolean);
        return (
          <div key={`${it.guid}-${it.itemKey}`} className="px-3.5 py-2.5 border-b border-hairline last:border-b-0 flex items-center justify-between gap-3 text-xs">
            <div className="min-w-0 space-y-0.5">
              <div className="text-ink truncate">{it.title}</div>
              <div className="text-[11px] text-ink-3 font-mono-num truncate">{meta.join(' · ')}</div>
              <div className="text-[11px] text-ink-2">{it.reason}</div>
            </div>
            <span
              className={`text-[11px] font-medium shrink-0 ${
                it.selected ? 'text-[var(--ok)]' : it.matched ? 'text-signal' : 'text-ink-3'
              }`}
            >
              {it.selected ? '自动推送' : it.alreadyDownloaded ? '已推送' : it.matched ? '备选' : '过滤'}
            </span>
          </div>
        );
      })}
    </div>
  )
);

/** AutoBangumi Multi-Bangumi Aggregate RSS Batch Importer Modal */
interface BatchRowState {
  cluster: ParsedRssBangumiCluster;
  selected: boolean;
  title: string;
  selectedFansubs: string[];
  preferredQuality: QualityPreference;
  includeRegex: string;
}

const BatchRssImportModal: React.FC<{
  open: boolean;
  onClose: () => void;
  onImported: () => void;
}> = ({ open, onClose, onImported }) => {
  const { toast } = useToast();
  const [feedUrl, setFeedUrl] = useState('');
  const [parsing, setParsing] = useState(false);
  const [creating, setCreating] = useState(false);
  const [rows, setRows] = useState<BatchRowState[]>([]);
  const [sampleCount, setSampleCount] = useState(0);
  const [profile, setProfile] = useState<QualityProfile>('anime_chs');

  useEffect(() => {
    if (!open) {
      setParsing(false);
      setCreating(false);
    }
  }, [open]);

  const handleParse = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const url = feedUrl.trim();
    if (!url) { toast.err('请先粘贴蜜柑计划「我的追番 RSS」或 Nyaa RSS 链接'); return; }
    setParsing(true);
    setRows([]);
    try {
      const res = await apiFetch<{ ok: boolean; analysis: AnalyzedRssBangumi }>('/api/subscriptions/parse-rss', {
        method: 'POST', body: JSON.stringify({ feedUrl: url }), timeoutMs: 25_000,
      });
      const a = res.analysis;
      setSampleCount(a.sampleCount);
      const clusters: ParsedRssBangumiCluster[] = a.bangumis && a.bangumis.length > 0
        ? a.bangumis
        : a.suggestedTitle
          ? [{
              key: a.suggestedTitle.toLowerCase(),
              title: a.suggestedTitle,
              suggestedKind: a.suggestedKind,
              fansubGroups: a.fansubGroups,
              resolutions: a.resolutions,
              itemCount: a.sampleCount,
              minEpisode: a.samples.reduce<number | null>((m, s) => (s.episode !== null ? (m === null ? s.episode : Math.min(m, s.episode)) : m), null),
              maxEpisode: a.samples.reduce<number | null>((m, s) => (s.episode !== null ? (m === null ? s.episode : Math.max(m, s.episode)) : m), null),
              hasChineseSub: a.hasChineseSub,
              sampleTitle: a.samples[0]?.title || a.suggestedTitle,
              posterUrl: '',
              rating: 0,
            }]
          : [];

      if (!clusters.length) {
        toast.info('该 RSS 源未识别到可拆分的番剧条目，请确认链接有效');
        return;
      }

      setRows(clusters.map((c) => {
        const res0 = c.resolutions[0];
        const preferredQuality: QualityPreference = res0 === '4K' || res0 === '1080P' || res0 === '720P' ? res0 : '1080P';
        return {
          cluster: c,
          selected: true,
          title: c.title,
          selectedFansubs: c.fansubGroups.length > 0 ? [c.fansubGroups[0]] : [],
          preferredQuality,
          includeRegex: c.suggestedIncludeRegex || '',
        };
      }));
      toast.ok(`拆番完成：从 ${a.sampleCount} 条资源聚类出 ${clusters.length} 部独立番剧`);
    } catch (err) {
      toast.err(err instanceof Error ? err.message : '解析聚合 RSS 失败');
    } finally {
      setParsing(false);
    }
  };

  const selectedRows = useMemo(() => rows.filter((r) => r.selected && r.title.trim()), [rows]);

  const toggleRow = (key: string) => setRows((prev) => prev.map((r) => (r.cluster.key === key ? { ...r, selected: !r.selected } : r)));
  const toggleFansub = (key: string, fansub: string) => setRows((prev) => prev.map((r) => {
    if (r.cluster.key !== key) return r;
    const exists = r.selectedFansubs.includes(fansub);
    return { ...r, selectedFansubs: exists ? r.selectedFansubs.filter((f) => f !== fansub) : [...r.selectedFansubs, fansub] };
  }));
  const setRowQuality = (key: string, q: QualityPreference) => setRows((prev) => prev.map((r) => (r.cluster.key === key ? { ...r, preferredQuality: q } : r)));
  const setRowTitle = (key: string, title: string) => setRows((prev) => prev.map((r) => (r.cluster.key === key ? { ...r, title } : r)));

  const handleBatchCreate = async () => {
    if (!selectedRows.length) return;
    setCreating(true);
    try {
      const payload = selectedRows.slice(0, 30).map((r) => ({
        kind: r.cluster.suggestedKind || 'anime',
        title: r.title.trim(),
        originalTitle: r.cluster.originalTitle || '',
        searchQuery: '',
        tmdbId: null,
        mediaType: r.cluster.suggestedKind === 'movie' ? 'movie' : 'tv',
        year: '',
        posterUrl: r.cluster.posterUrl || '',
        backdropUrl: r.cluster.posterUrl || '',
        rating: r.cluster.rating || 0,
        overview: '',
        season: r.cluster.suggestedKind === 'movie' ? 0 : 1,
        startEpisode: r.cluster.minEpisode && r.cluster.minEpisode > 0 ? r.cluster.minEpisode : 1,
        fansubGroup: r.selectedFansubs.join('|'),
        rssUrl: feedUrl.trim(),
        preferredQuality: r.preferredQuality,
        qualityProfile: profile,
        preferChineseSub: r.cluster.hasChineseSub || true,
        excludeCam: true,
        autoUpgrade: false,
        minSeeders: 1,
        minSizeMb: 0,
        maxSizeMb: profile === '4k_collector' ? 12000 : 5000,
        includeRegex: r.includeRegex,
        excludeRegex: '',
        intervalMin: 30,
        bingeMode: r.cluster.suggestedKind !== 'movie',
        status: 'active' as const,
      }));

      const res = await apiFetch<{ ok: boolean; createdCount: number; skippedCount: number; skippedTitles?: string[] }>('/api/subscriptions/batch', {
        method: 'POST', body: JSON.stringify({ subscriptions: payload }), timeoutMs: 25_000,
      });
      toast.ok(`已批量创建 ${res.createdCount} 条追番订阅${res.skippedCount > 0 ? `（跳过 ${res.skippedCount} 条重复）` : ''}`);
      onImported();
      onClose();
    } catch (err) {
      toast.err(err instanceof Error ? err.message : '批量导入失败');
    } finally {
      setCreating(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      maxWidth="3xl"
      title="聚合 RSS 拆番导入"
      subtitle="粘贴蜜柑计划「我的追番聚合 RSS」或 Nyaa RSS，自动拆分全部番剧与字幕组并批量建规"
    >
      <div className="p-5 sm:p-6 overflow-y-auto space-y-5">
        <form onSubmit={handleParse} className="space-y-2">
          <label className="block text-xs text-ink-2">聚合 RSS 地址（Mikan MyBangumi / Bangumi / Nyaa）</label>
          <div className="flex flex-col sm:flex-row gap-2">
            <input
              type="url"
              required
              value={feedUrl}
              onChange={(e) => setFeedUrl(e.target.value)}
              placeholder="https://mikanani.me/RSS/MyBangumi?token=..."
              className="cv-input flex-1 px-3.5 py-2.5 text-xs font-mono"
            />
            <button type="submit" disabled={parsing || !feedUrl.trim()} className="btn-primary px-5 py-2.5 text-xs shrink-0">
              <Wand2 className={`w-3.5 h-3.5 ${parsing ? 'animate-spin' : ''}`} />
              {parsing ? '解析中...' : '解析拆番'}
            </button>
          </div>
        </form>

        {parsing && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-28 w-full" />)}
          </div>
        )}

        {!parsing && rows.length > 0 && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-hairline text-xs">
              <div className="flex items-center gap-3 flex-wrap">
                <span className="text-ink font-medium font-mono-num">
                  已拆出 {rows.length} 部（扫描 {sampleCount} 条）
                </span>
                <button
                  type="button"
                  onClick={() => {
                    const allChecked = rows.every((r) => r.selected);
                    setRows((prev) => prev.map((r) => ({ ...r, selected: !allChecked })));
                  }}
                  className="text-ink-2 hover:text-ink underline underline-offset-4"
                >
                  {rows.every((r) => r.selected) ? '取消全选' : '全选'}
                </button>
              </div>
              <div className="flex items-center gap-2">
                <span className="text-[11px] text-ink-3">画质策略</span>
                <select
                  value={profile}
                  onChange={(e) => setProfile(e.target.value as QualityProfile)}
                  className="cv-input px-2.5 py-1 text-xs"
                >
                  <option value="anime_chs">动漫简繁追更</option>
                  <option value="1080p_sweetspot">小盘 1080P 甜点</option>
                  <option value="4k_collector">极致 4K 收藏</option>
                </select>
              </div>
            </div>

            <div className="max-h-[46vh] overflow-y-auto pr-1 grid grid-cols-1 md:grid-cols-2 gap-3">
              {rows.map((r) => {
                const c = r.cluster;
                const epRange = c.minEpisode !== null && c.maxEpisode !== null
                  ? (c.minEpisode === c.maxEpisode ? `E${String(c.minEpisode).padStart(2, '0')}` : `E${String(c.minEpisode).padStart(2, '0')}–E${String(c.maxEpisode).padStart(2, '0')}`)
                  : `${c.itemCount} 条`;
                return (
                  <div
                    key={c.key}
                    className={`p-3.5 border transition space-y-2.5 radius-theme ${
                      r.selected
                        ? 'bg-[var(--surface-2)] border-[var(--border-strong)]'
                        : 'bg-[var(--surface)] border-hairline opacity-55'
                    }`}
                  >
                    <div className="flex items-start gap-2.5">
                      <button
                        type="button"
                        aria-label={`选择 ${r.title}`}
                        onClick={() => toggleRow(c.key)}
                        className={`mt-0.5 shrink-0 transition ${r.selected ? 'text-signal' : 'text-ink-3 hover:text-ink'}`}
                      >
                        {r.selected ? <CheckSquare className="w-4 h-4" /> : <Square className="w-4 h-4" />}
                      </button>
                      {c.posterUrl && (
                        <div className="keep-dark w-9 h-12 shrink-0 overflow-hidden bg-[#111114] border border-hairline radius-theme">
                          <img src={c.posterUrl} alt="" className="w-full h-full object-cover" />
                        </div>
                      )}
                      <div className="min-w-0 flex-1 space-y-1.5">
                        <input
                          type="text"
                          value={r.title}
                          onChange={(e) => setRowTitle(c.key, e.target.value)}
                          aria-label="番剧名称"
                          className="cv-input w-full px-2.5 py-1 text-xs font-medium"
                        />
                        <div className="flex items-center gap-2 flex-wrap text-[11px] font-mono-num text-ink-2">
                          <span>{epRange}</span>
                          <select
                            aria-label="画质"
                            value={r.preferredQuality}
                            onChange={(e) => setRowQuality(c.key, e.target.value as QualityPreference)}
                            className="cv-input px-2 py-0.5 text-[11px]"
                          >
                            <option value="1080P">1080P</option>
                            <option value="4K">4K</option>
                            <option value="720P">720P</option>
                            <option value="ANY">不限</option>
                          </select>
                          {c.hasChineseSub && <span className="text-[var(--ok)]">中字</span>}
                          {c.rating && c.rating > 0 ? <span>★ {c.rating.toFixed(1)}</span> : null}
                        </div>
                      </div>
                    </div>

                    {c.fansubGroups.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-hairline">
                        <span className="text-[11px] text-ink-3 mr-0.5">字幕组</span>
                        {c.fansubGroups.map((g) => {
                          const on = r.selectedFansubs.includes(g);
                          return (
                            <button
                              key={g}
                              type="button"
                              onClick={() => toggleFansub(c.key, g)}
                              className={`px-2 py-0.5 text-[11px] border transition radius-theme ${
                                on
                                  ? 'bg-[var(--accent)] text-[var(--accent-fg)] border-transparent font-medium'
                                  : 'bg-transparent border-hairline text-ink-2 hover:text-ink'
                              }`}
                            >
                              {g}
                            </button>
                          );
                        })}
                        {r.selectedFansubs.length === 0 && (
                          <span className="text-[11px] text-ink-3">不限</span>
                        )}
                      </div>
                    )}
                    <div className="text-[10px] text-ink-3 truncate font-mono-num" title={c.sampleTitle}>
                      样本：{c.sampleTitle}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-hairline">
          <span className="text-xs text-ink-3 font-mono-num">
            {rows.length > 0 ? `已选 ${selectedRows.length} / ${rows.length} 部（自动去重已有订阅）` : '单次支持解析最多 100 条聚合资源'}
          </span>
          <div className="flex items-center gap-2">
            <button type="button" onClick={onClose} className="btn-ghost px-4 py-2 text-xs">取消</button>
            <button
              type="button"
              disabled={creating || selectedRows.length === 0}
              onClick={() => void handleBatchCreate()}
              className="btn-primary px-5 py-2 text-xs"
            >
              {creating ? '创建中...' : `批量创建 ${selectedRows.length} 条订阅`}
            </button>
          </div>
        </div>
      </div>
    </Modal>
  );
};

export const SmartSubEditorModal: React.FC<{
  open: boolean; initial: SubDraft | null; onClose: () => void; onSaved: () => void;
}> = ({ open, initial, onClose, onSaved }) => {
  const { toast } = useToast();
  const [form, setForm] = useState<SubDraft>(() => makeSubDraft());
  const [saving, setSaving] = useState(false);
  const [analyzing, setAnalyzing] = useState(false);
  const [analysis, setAnalysis] = useState<AnalyzedRssBangumi | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [preview, setPreview] = useState<{ total: number; matchedCount: number; selectedCount: number; items: EvaluatedSubscriptionCandidate[]; errors: string[] } | null>(null);

  useEffect(() => {
    if (open && initial) {
      setForm({ ...initial, qualityProfile: initial.qualityProfile || 'custom' });
      setPreview(null);
      setAnalysis(null);
    }
  }, [open, initial]);

  const setKind = (kind: SubscriptionKind) => setForm((f) => ({
    ...f,
    kind,
    mediaType: kind === 'movie' ? 'movie' : 'tv',
    season: kind === 'movie' ? 0 : Math.max(1, f.season || 1),
    autoUpgrade: kind === 'movie' ? f.autoUpgrade : false,
    bingeMode: kind !== 'movie',
    minSeeders: kind === 'movie' ? Math.max(2, f.minSeeders) : 1,
  }));

  const handleAnalyzeRss = async () => {
    if (!form.rssUrl.trim()) { toast.err('请先粘贴蜜柑计划 / Nyaa RSS 链接'); return; }
    setAnalyzing(true);
    try {
      const res = await apiFetch<{ ok: boolean; analysis: AnalyzedRssBangumi }>('/api/subscriptions/parse-rss', {
        method: 'POST', body: JSON.stringify({ feedUrl: form.rssUrl.trim() }),
      });
      const a = res.analysis;
      setAnalysis(a);
      setForm((f) => ({
        ...f,
        kind: a.suggestedKind,
        title: f.title.trim() || a.suggestedTitle,
        fansubGroup: f.fansubGroup.trim() || a.fansubGroups[0] || '',
        preferredQuality: (a.resolutions[0] === '4K' || a.resolutions[0] === '1080P' || a.resolutions[0] === '720P') ? a.resolutions[0] : f.preferredQuality,
        preferChineseSub: a.hasChineseSub || f.preferChineseSub,
      }));
      toast.ok(`识别完成：检测到 ${a.sampleCount} 条资源、${a.fansubGroups.length} 个字幕组`);
    } catch (e) { toast.err(e instanceof Error ? e.message : '解析 RSS 失败'); }
    finally { setAnalyzing(false); }
  };

  const handlePreview = async () => {
    if (!form.title.trim()) { toast.err('请先填写片名'); return; }
    setPreviewing(true);
    try {
      const res = await apiFetch<{ total: number; matchedCount: number; selectedCount: number; items: EvaluatedSubscriptionCandidate[]; errors: string[] }>('/api/subscriptions/preview', {
        method: 'POST', body: JSON.stringify({ ...form, subscriptionId: form.id }), timeoutMs: 30_000,
      });
      setPreview(res);
      if (res.errors.length) toast.info(`部分来源提示：${res.errors[0]}`);
    } catch (e) { toast.err(e instanceof Error ? e.message : '试跑匹配失败'); }
    finally { setPreviewing(false); }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.title.trim()) return;
    setSaving(true);
    try {
      const payload = {
        ...form,
        title: form.title.trim(),
        originalTitle: form.originalTitle.trim(),
        searchQuery: form.searchQuery.trim(),
        rssUrl: form.rssUrl.trim(),
        fansubGroup: form.fansubGroup.trim(),
      };
      await apiFetch(form.id ? `/api/subscriptions/${form.id}` : '/api/subscriptions', {
        method: form.id ? 'PUT' : 'POST', body: JSON.stringify(payload),
      });
      toast.ok(form.id ? '智能订阅规则已更新' : `已加入自动订阅：${form.title}`);
      onSaved();
      onClose();
    } catch (err) { toast.err(err instanceof Error ? err.message : '保存订阅失败'); }
    finally { setSaving(false); }
  };

  const isMovie = form.kind === 'movie';

  return (
    <Modal
      open={open}
      onClose={onClose}
      maxWidth="2xl"
      title={form.id ? '编辑智能订阅' : '新建智能订阅'}
      subtitle="支持动漫追番、连载剧集与电影三阶画质自动洗版"
    >
      <form onSubmit={handleSave} className="p-5 sm:p-6 overflow-y-auto space-y-5">
        <div className="flex items-center justify-between gap-3 flex-wrap border-b border-hairline pb-2">
          <SegmentedControl
            size="sm"
            value={form.kind}
            onChange={setKind}
            className="border-b-0"
            options={[
              { id: 'anime', label: '动漫追番' },
              { id: 'tv', label: '连载剧集' },
              { id: 'movie', label: '电影蹲源' },
            ]}
          />
          {form.posterUrl && (
            <div className="flex items-center gap-2 text-xs text-ink-2">
              <div className="keep-dark w-6 h-9 overflow-hidden bg-[#111114] border border-hairline radius-theme">
                <img src={form.posterUrl} alt="" className="w-full h-full object-cover" />
              </div>
              <span className="font-mono-num text-[11px]">{form.tmdbId ? `TMDB #${form.tmdbId}` : '已绑定海报'}</span>
            </div>
          )}
        </div>

        {/* Quality Profile Presets */}
        <div className="space-y-2">
          <div className="flex items-center justify-between text-xs">
            <span className="font-medium text-ink">画质策略预设</span>
            <span className="text-[11px] text-ink-3">当前：{PROFILE_LABEL[form.qualityProfile]}</span>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            {QUALITY_PRESETS.map((p) => {
              const active = form.qualityProfile === p.id;
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => setForm((f) => ({ ...f, ...p.apply(f) }))}
                  className={`p-2.5 border text-left transition space-y-1 radius-theme ${
                    active
                      ? 'bg-[var(--surface-2)] border-[var(--signal)]'
                      : 'bg-[var(--surface)] border-hairline hover:border-[var(--border-strong)]'
                  }`}
                >
                  <div className="text-xs font-medium text-ink truncate">{p.label}</div>
                  <div className="text-[10px] font-mono-num text-signal">{p.badge}</div>
                  <div className="text-[10px] text-ink-3 line-clamp-2 leading-snug">{p.desc}</div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Optional AutoBangumi Single-Series RSS */}
        <div className="p-3.5 border border-hairline bg-[var(--surface)] radius-theme space-y-2">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="font-medium text-ink">专属 RSS 源（可选）</span>
            <span className="text-[11px] text-ink-3">留空则走 Prowlarr 聚合搜索</span>
          </div>
          <div className="flex gap-2">
            <input
              type="url"
              value={form.rssUrl}
              onChange={(e) => setForm({ ...form, rssUrl: e.target.value })}
              placeholder="https://mikanani.me/RSS/Bangumi?bangumiId=..."
              className="cv-input flex-1 px-3 py-2 text-xs font-mono"
            />
            <button
              type="button"
              disabled={analyzing || !form.rssUrl.trim()}
              onClick={() => void handleAnalyzeRss()}
              className="btn-ghost px-3.5 py-2 text-xs shrink-0"
            >
              <Wand2 className={`w-3.5 h-3.5 ${analyzing ? 'animate-spin' : ''}`} />
              {analyzing ? '解析中' : '识别'}
            </button>
          </div>
          {analysis && analysis.fansubGroups.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 pt-1 text-[11px]">
              <span className="text-ink-3">识别字幕组：</span>
              {analysis.fansubGroups.map((g) => (
                <button
                  key={g}
                  type="button"
                  onClick={() => setForm((f) => ({ ...f, fansubGroup: g }))}
                  className={`px-2 py-0.5 border transition radius-theme ${
                    form.fansubGroup === g
                      ? 'bg-[var(--accent)] text-[var(--accent-fg)] border-transparent font-medium'
                      : 'border-hairline text-ink-2 hover:text-ink'
                  }`}
                >
                  {g}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
          <div>
            <label className="block text-xs text-ink-2 mb-1.5">片名（必填）</label>
            <input
              required
              type="text"
              value={form.title}
              onChange={(e) => setForm({ ...form, title: e.target.value })}
              placeholder={isMovie ? '例如：沙丘 2' : '例如：葬送的芙莉莲'}
              className="cv-input w-full px-3.5 py-2 text-xs"
            />
          </div>
          <div>
            <label className="block text-xs text-ink-2 mb-1.5">英文 / 原名（提升外站命中率）</label>
            <input
              type="text"
              value={form.originalTitle}
              onChange={(e) => setForm({ ...form, originalTitle: e.target.value })}
              placeholder={isMovie ? 'Dune Part Two' : 'Sousou no Frieren'}
              className="cv-input w-full px-3.5 py-2 text-xs"
            />
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <div>
            <label className="block text-xs text-ink-2 mb-1.5">目标画质</label>
            <select
              value={form.preferredQuality}
              onChange={(e) => setForm({ ...form, preferredQuality: e.target.value as QualityPreference, qualityProfile: 'custom' })}
              className="cv-input w-full px-3 py-2 text-xs"
            >
              <option value="4K">4K UHD</option>
              <option value="1080P">1080P 高清</option>
              <option value="720P">720P</option>
              <option value="ANY">不限画质</option>
            </select>
          </div>
          {!isMovie ? (
            <>
              <div>
                <label className="block text-xs text-ink-2 mb-1.5">季数 (Season)</label>
                <NumberInput min={1} max={99} value={form.season || 1} onChange={(v) => setForm({ ...form, season: v })} className="py-2 text-xs" />
              </div>
              <div>
                <label className="block text-xs text-ink-2 mb-1.5">起始集数 (≥)</label>
                <NumberInput min={1} max={9999} value={form.startEpisode} onChange={(v) => setForm({ ...form, startEpisode: v })} className="py-2 text-xs" />
              </div>
            </>
          ) : (
            <div>
              <label className="block text-xs text-ink-2 mb-1.5">上映年份</label>
              <input
                type="text"
                value={form.year}
                onChange={(e) => setForm({ ...form, year: e.target.value })}
                placeholder="2026"
                className="cv-input w-full px-3 py-2 text-xs font-mono-num"
              />
            </div>
          )}
          <div>
            <label className="block text-xs text-ink-2 mb-1.5">最小做种数</label>
            <NumberInput min={0} max={500} value={form.minSeeders} onChange={(v) => setForm({ ...form, minSeeders: v })} className="py-2 text-xs" />
          </div>
          {isMovie && (
            <div>
              <label className="block text-xs text-ink-2 mb-1.5">巡检间隔 (分)</label>
              <NumberInput min={5} max={1440} value={form.intervalMin} onChange={(v) => setForm({ ...form, intervalMin: v })} className="py-2 text-xs" />
            </div>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          {!isMovie && (
            <div>
              <label className="block text-xs text-ink-2 mb-1.5">字幕组过滤（| 分隔）</label>
              <input
                type="text"
                value={form.fansubGroup}
                onChange={(e) => setForm({ ...form, fansubGroup: e.target.value })}
                placeholder="LoliHouse|ANi|喵萌"
                className="cv-input w-full px-3 py-2 text-xs font-mono"
              />
            </div>
          )}
          <div>
            <label className="block text-xs text-ink-2 mb-1.5">包含正则（可选）</label>
            <input
              type="text"
              value={form.includeRegex}
              onChange={(e) => setForm({ ...form, includeRegex: e.target.value })}
              placeholder="WEB-DL|BluRay"
              className="cv-input w-full px-3 py-2 text-xs font-mono"
            />
          </div>
          <div>
            <label className="block text-xs text-ink-2 mb-1.5">排除正则（可选）</label>
            <input
              type="text"
              value={form.excludeRegex}
              onChange={(e) => setForm({ ...form, excludeRegex: e.target.value })}
              placeholder="生肉|720p"
              className="cv-input w-full px-3 py-2 text-xs font-mono"
            />
          </div>
          {isMovie && (
            <div>
              <label className="block text-xs text-ink-2 mb-1.5">最大体积上限 (MB)</label>
              <NumberInput min={0} value={form.maxSizeMb} onChange={(v) => setForm({ ...form, maxSizeMb: v })} className="py-2 text-xs" />
            </div>
          )}
        </div>

        <div className="border border-hairline bg-[var(--surface)] radius-theme px-4">
          <div className="border-b border-hairline">
            <Switch
              checked={form.preferChineseSub}
              onChange={(v) => setForm({ ...form, preferChineseSub: v })}
              label="中文字幕 / 简繁双语优先"
              description="评分排序优先选中字、双语与内封字幕组版本"
            />
          </div>
          <div className="border-b border-hairline">
            <Switch
              checked={form.excludeCam}
              onChange={(v) => setForm({ ...form, excludeCam: v })}
              label="自动屏蔽枪版 / 抢先版 (CAM / TS / SCR)"
              description="电影推荐开启，待清晰 WEB-DL / BluRay 发布后再自动拉取"
            />
          </div>
          {isMovie ? (
            <Switch
              checked={form.autoUpgrade}
              onChange={(v) => setForm({ ...form, autoUpgrade: v })}
              label="开启电影自动洗版升级"
              description="先下 1080P 清晰版，出 4K / BluRay 时自动洗版（磁盘 ≥92% 自动暂缓）"
            />
          ) : (
            <Switch
              checked={form.bingeMode}
              onChange={(v) => setForm({ ...form, bingeMode: v })}
              label="小盘追剧托管"
              description="命中整季合集时自动按需分集预载，保护服务器磁盘"
            />
          )}
        </div>

        <div className="border-t border-hairline pt-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              disabled={previewing || !form.title.trim()}
              onClick={() => void handlePreview()}
              className="btn-ghost px-3.5 py-1.5 text-xs"
            >
              <Eye className="w-3.5 h-3.5" />
              {previewing ? '正在评分匹配...' : '试跑匹配（不下载）'}
            </button>
            {preview && (
              <span className="text-xs text-ink-2 font-mono-num">
                拉取 {preview.total} · 命中 <strong className="text-ink">{preview.matchedCount}</strong> · 将推送 <strong className="text-[var(--ok)]">{preview.selectedCount}</strong>
              </span>
            )}
          </div>
          {preview && <CandidateList items={preview.items} />}
        </div>

        <div className="flex justify-end gap-2 pt-3 border-t border-hairline">
          <button type="button" onClick={onClose} className="btn-ghost px-4 py-2 text-xs">取消</button>
          <button type="submit" disabled={saving || !form.title.trim()} className="btn-primary px-5 py-2 text-xs">
            {saving ? '保存中...' : '保存订阅'}
          </button>
        </div>
      </form>
    </Modal>
  );
};

type DiscoverCategory = 'calendar' | 'trending' | 'movie' | 'upcoming' | 'tv' | 'anime';

export const SmartSubPanel: React.FC<{
  mode: 'discover' | 'autosub';
  subs: MediaSubscriptionRecord[];
  loadingSubs: boolean;
  onReloadSubs: () => Promise<void>;
  onQuickSearch: (q: string, tmdb?: TmdbMeta) => void;
  onOpenSubEditor: (draft: SubDraft) => void;
  onDownloaded?: (warning?: string) => void;
  onGoLibrary?: () => void;
}> = ({ mode, subs, loadingSubs, onReloadSubs, onQuickSearch, onOpenSubEditor, onDownloaded, onGoLibrary }) => {
  const { toast, confirm } = useToast();

  // Discover state (Mon–Sun Calendar + Global Charts + Search + Instant Download Modal)
  const [discCat, setDiscCat] = useState<DiscoverCategory>('calendar');
  const [discQuery, setDiscQuery] = useState('');
  const [activeSearchQuery, setActiveSearchQuery] = useState('');
  const [discLoading, setDiscLoading] = useState(false);
  const [discConfigured, setDiscConfigured] = useState(true);
  const [discSource, setDiscSource] = useState<'tmdb' | 'public'>('public');
  const [discItems, setDiscItems] = useState<DiscoverItem[]>([]);
  const [inspectMedia, setInspectMedia] = useState<TmdbMeta | null>(null);

  const localTodayWeekday = useMemo(() => {
    const d = new Date().getDay();
    return d === 0 ? 7 : d;
  }, []);

  const [calDays, setCalDays] = useState<DiscoverCalendarDay[]>([]);
  const [calLoading, setCalLoading] = useState(false);
  const [selectedWeekday, setSelectedWeekday] = useState<number | null>(null);

  // Auto-Sub state
  const [kindFilter, setKindFilter] = useState<'all' | SubscriptionKind | 'completed'>('all');
  const [runningId, setRunningId] = useState<number | null>(null);
  const [runningAll, setRunningAll] = useState(false);
  const [batchOpen, setBatchOpen] = useState(false);
  const [feed, setFeed] = useState<SubscriptionFeedItem[]>([]);
  const [loadingFeed, setLoadingFeed] = useState(false);
  const [previewModal, setPreviewModal] = useState<{ title: string; loading: boolean; items: EvaluatedSubscriptionCandidate[]; total: number; selectedCount: number } | null>(null);
  const [historyModal, setHistoryModal] = useState<{ title: string; items: MediaSubscriptionItemRecord[] } | null>(null);

  const loadCalendar = useCallback(async (signal?: AbortSignal) => {
    setCalLoading(true);
    try {
      const res = await apiFetch<DiscoverCalendarResponse>('/api/discover/calendar', { signal, timeoutMs: 15_000 });
      if (signal?.aborted) return;
      const days = Array.isArray(res.days) ? res.days : [];
      setCalDays(days);
      setSelectedWeekday((cur) => {
        if (cur !== null && days.some((d) => d.weekday === cur)) return cur;
        return days.find((d) => d.isToday)?.weekday ?? days[0]?.weekday ?? 1;
      });
    } catch (e) {
      if (!signal?.aborted) toast.err(e instanceof Error ? e.message : '加载新番放送表失败');
    } finally {
      if (!signal?.aborted) setCalLoading(false);
    }
  }, [toast]);

  const loadDiscover = useCallback(async (cat: Exclude<DiscoverCategory, 'calendar'>, signal?: AbortSignal) => {
    setDiscLoading(true);
    try {
      const res = await apiFetch<DiscoverResponse>(`/api/discover?category=${cat}`, { signal, timeoutMs: 15_000 });
      if (signal?.aborted) return;
      setDiscConfigured(res.tmdbConfigured);
      setDiscSource(res.source === 'tmdb' ? 'tmdb' : 'public');
      setDiscItems(res.items || []);
    } catch (e) {
      if (!signal?.aborted) toast.err(e instanceof Error ? e.message : '加载热门片单失败');
    } finally {
      if (!signal?.aborted) setDiscLoading(false);
    }
  }, [toast]);

  const loadFeed = useCallback(async (signal?: AbortSignal) => {
    setLoadingFeed(true);
    try {
      const res = await apiFetch<{ items: SubscriptionFeedItem[] }>('/api/subscriptions/feed?limit=30', { signal });
      if (!signal?.aborted) setFeed(res.items || []);
    } catch { /* silent */ }
    finally { if (!signal?.aborted) setLoadingFeed(false); }
  }, []);

  useEffect(() => {
    if (mode !== 'discover' || activeSearchQuery) return;
    const c = new AbortController();
    if (discCat === 'calendar') void loadCalendar(c.signal);
    else void loadDiscover(discCat, c.signal);
    return () => c.abort();
  }, [mode, discCat, activeSearchQuery, loadCalendar, loadDiscover]);

  useEffect(() => {
    if (mode !== 'autosub') return;
    const c = new AbortController();
    void loadFeed(c.signal);
    return () => c.abort();
  }, [mode, loadFeed]);

  const handleDiscoverSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    const q = discQuery.trim();
    if (!q) {
      setActiveSearchQuery('');
      return;
    }
    setActiveSearchQuery(q);
    setDiscLoading(true);
    try {
      const res = await apiFetch<DiscoverResponse>(`/api/discover/search?q=${encodeURIComponent(q)}`, { timeoutMs: 15_000 });
      setDiscConfigured(res.tmdbConfigured);
      setDiscSource(res.source === 'tmdb' ? 'tmdb' : 'public');
      setDiscItems(res.items || []);
    } catch (err) {
      toast.err(err instanceof Error ? err.message : '搜索影视作品失败');
    } finally {
      setDiscLoading(false);
    }
  };

  const subscribedKeys = useMemo(() => {
    const tmdbSet = new Set<string>();
    const titleSet = new Set<string>();
    for (const s of subs) {
      if (s.tmdbId !== null && s.tmdbId > 0) tmdbSet.add(`${s.mediaType}:${s.tmdbId}`);
      if (s.title) titleSet.add(s.title.trim().toLowerCase());
    }
    return { tmdbSet, titleSet };
  }, [subs]);

  const isSubscribedItem = useCallback((title: string, mediaType?: string, tmdbId?: number) => {
    if (tmdbId && tmdbId > 0 && mediaType && subscribedKeys.tmdbSet.has(`${mediaType}:${tmdbId}`)) return true;
    return subscribedKeys.titleSet.has(title.trim().toLowerCase());
  }, [subscribedKeys]);

  const activeDay = useMemo(
    () => calDays.find((d) => d.weekday === selectedWeekday) || calDays.find((d) => d.isToday) || calDays[0] || null,
    [calDays, selectedWeekday]
  );

  const visibleSubs = useMemo(() => subs.filter((s) => (
    kindFilter === 'all' ? true : kindFilter === 'completed' ? s.status === 'completed' : s.kind === kindFilter
  )), [subs, kindFilter]);

  /* ============================================================================
   * MODE 1: DISCOVER — OVERSEERR × BANGUMI.TV CLEAN 2:3 POSTER WALL
   * ==========================================================================*/
  if (mode === 'discover') {
    const weekdays = calDays.length
      ? calDays
      : [1, 2, 3, 4, 5, 6, 7].map((w) => ({
          weekday: w,
          weekdayLabel: ['周一', '周二', '周三', '周四', '周五', '周六', '周日'][w - 1],
          isToday: w === localTodayWeekday,
          items: [],
        }));
    const activeWeekday = activeDay?.weekday ?? selectedWeekday ?? localTodayWeekday;

    return (
      <div className="space-y-6">
        {/* Flat Single-Layer Category Strip + Quiet Search Input */}
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 border-b border-hairline">
          <SegmentedControl
            size="sm"
            value={discCat}
            onChange={(c) => { setActiveSearchQuery(''); setDiscQuery(''); setDiscCat(c); }}
            className="border-b-0"
            options={[
              { id: 'calendar', label: '新番日历' },
              { id: 'trending', label: '全球热榜' },
              { id: 'movie', label: '热门电影' },
              { id: 'upcoming', label: '即将上映' },
              { id: 'tv', label: '热门剧集' },
              { id: 'anime', label: '高分新番' },
            ]}
          />

          <form onSubmit={handleDiscoverSearch} className="flex items-center gap-2 pb-2.5 lg:pb-1.5 lg:w-72 shrink-0">
            <div className="relative flex-1">
              <Search className="w-3.5 h-3.5 text-ink-3 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                aria-label="搜索片名"
                value={discQuery}
                onChange={(e) => setDiscQuery(e.target.value)}
                placeholder="查找电影、番剧或剧集..."
                className="cv-input w-full pl-8 pr-7 py-1.5 text-xs"
              />
              {discQuery && (
                <button
                  type="button"
                  aria-label="清空搜索"
                  onClick={() => { setDiscQuery(''); setActiveSearchQuery(''); }}
                  className="icon-btn w-6 h-6 absolute right-1 top-1/2 -translate-y-1/2"
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>
            <button type="submit" className="btn-ghost px-3 py-1.5 text-xs shrink-0">查找</button>
          </form>
        </div>

        {/* Mon–Sun Restrained Broadcast Strip (Today marked ONLY by 6px signal dot) */}
        {discCat === 'calendar' && !activeSearchQuery && (
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-1 overflow-x-auto no-scrollbar max-w-full">
              {weekdays.map((day) => {
                const active = activeWeekday === day.weekday;
                return (
                  <button
                    key={day.weekday}
                    type="button"
                    onClick={() => setSelectedWeekday(day.weekday)}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs whitespace-nowrap transition border-b-2 ${
                      active
                        ? 'border-[var(--signal)] text-ink font-medium'
                        : 'border-transparent text-ink-3 hover:text-ink'
                    }`}
                  >
                    {day.isToday && (
                      <span
                        title="今日"
                        className="w-1.5 h-1.5 rounded-full bg-[var(--signal)] shrink-0"
                      />
                    )}
                    <span>{day.weekdayLabel}</span>
                    {day.items.length > 0 && (
                      <span className="text-[11px] font-mono-num opacity-65">{day.items.length}</span>
                    )}
                  </button>
                );
              })}
            </div>
            <span className="text-[11px] text-ink-3 shrink-0">Bangumi.tv 实时放送</span>
          </div>
        )}

        {/* Quiet Source / Search Context Line */}
        {(discCat !== 'calendar' || activeSearchQuery) && !discLoading && discItems.length > 0 && (
          <div className="flex items-center justify-between gap-2 flex-wrap text-[11px] text-ink-3">
            <div className="flex items-center gap-3 flex-wrap">
              {activeSearchQuery ? (
                <>
                  <span className="text-ink-2">
                    搜索「<strong className="text-ink font-medium">{activeSearchQuery}</strong>」· <span className="font-mono-num">{discItems.length}</span> 部
                  </span>
                  <button
                    type="button"
                    onClick={() => { setDiscQuery(''); setActiveSearchQuery(''); }}
                    className="text-ink-3 hover:text-ink underline underline-offset-4"
                  >
                    返回列表
                  </button>
                </>
              ) : (
                <span>{discSource === 'tmdb' ? 'TMDB 实时片源库' : 'Bangumi.tv · Apple 实时榜单'}</span>
              )}
            </div>
            {!discConfigured && (
              <span>在「设置」填写 TMDB Key 可解锁全量剧集与双语资料</span>
            )}
          </div>
        )}

        {/* Poster Wall */}
        {discCat === 'calendar' && !activeSearchQuery ? (
          calLoading ? (
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-x-5 gap-y-7">
              {Array.from({ length: 12 }).map((_, i) => (
                <div key={i} className="space-y-2.5">
                  <Skeleton className="aspect-[2/3] w-full" />
                  <Skeleton className="h-3.5 w-4/5" />
                  <Skeleton className="h-3 w-1/2" />
                </div>
              ))}
            </div>
          ) : !activeDay || !activeDay.items.length ? (
            <EmptyState
              icon={<CalendarDays className="w-6 h-6" />}
              title="暂时未能获取当日新番放送数据"
              description="可能是服务器访问 Bangumi.tv 超时，你可以重试拉取或切换查看热门片单。"
              action={
                <>
                  <button type="button" onClick={() => void loadCalendar()} className="btn-primary px-4 py-2 text-xs">
                    <RefreshCw className="w-3.5 h-3.5" />重新拉取
                  </button>
                  <button type="button" onClick={() => setDiscCat('trending')} className="btn-ghost px-4 py-2 text-xs">
                    查看全球热榜
                  </button>
                </>
              }
            />
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-x-5 gap-y-7">
              {activeDay.items.map((item) => {
                const subbed = isSubscribedItem(item.title);
                const meta = calendarItemToMeta(item);
                const year = item.airDate ? item.airDate.slice(0, 4) : '';
                const subtitle = [
                  year,
                  item.rating > 0 ? `★ ${item.rating.toFixed(1)}` : '',
                  !year && item.originalTitle && item.originalTitle !== item.title ? item.originalTitle : '',
                ].filter(Boolean).join(' · ') || activeDay.weekdayLabel;

                return (
                  <DiscoverPosterCard
                    key={item.bangumiId}
                    title={item.title}
                    subtitle={subtitle}
                    posterUrl={item.posterUrl}
                    subbed={subbed}
                    onOpen={() => setInspectMedia(meta)}
                    onSubscribe={() => onOpenSubEditor(makeSubDraft('anime', meta))}
                  />
                );
              })}
            </div>
          )
        ) : discLoading ? (
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-x-5 gap-y-7">
            {Array.from({ length: 12 }).map((_, i) => (
              <div key={i} className="space-y-2.5">
                <Skeleton className="aspect-[2/3] w-full" />
                <Skeleton className="h-3.5 w-4/5" />
                <Skeleton className="h-3 w-1/2" />
              </div>
            ))}
          </div>
        ) : !discItems.length ? (
          <EmptyState
            icon={<Search className="w-5 h-5" />}
            title="没有找到匹配的影视作品"
            description="可以换一个中英文片名搜索，或切换分类查看新番日历与全球热榜。"
            action={
              <button type="button" onClick={() => onOpenSubEditor(makeSubDraft('anime'))} className="btn-primary px-5 py-2 text-xs">
                <Plus className="w-3.5 h-3.5" />手动新建订阅
              </button>
            }
          />
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-x-5 gap-y-7">
            {discItems.map((item) => {
              const subbed = isSubscribedItem(item.title, item.mediaType, item.tmdbId);
              const kindText = item.isAnime ? '新番' : item.mediaType === 'movie' ? '电影' : '剧集';
              const subtitle = [
                item.year || kindText,
                item.rating > 0 ? `★ ${item.rating.toFixed(1)}` : '',
              ].filter(Boolean).join(' · ');

              return (
                <DiscoverPosterCard
                  key={`${item.mediaType}-${item.tmdbId}-${item.title}`}
                  title={item.title}
                  subtitle={subtitle}
                  posterUrl={item.posterUrl}
                  subbed={subbed}
                  onOpen={() => setInspectMedia(item)}
                  onSubscribe={() => onOpenSubEditor(makeSubDraft(item.isAnime ? 'anime' : item.mediaType === 'movie' ? 'movie' : 'tv', item))}
                />
              );
            })}
          </div>
        )}

        <DiscoverMediaModal
          media={inspectMedia}
          subbed={Boolean(inspectMedia && isSubscribedItem(inspectMedia.title, inspectMedia.mediaType, inspectMedia.tmdbId))}
          onClose={() => setInspectMedia(null)}
          onSubscribe={(m) => onOpenSubEditor(makeSubDraft(m.isAnime ? 'anime' : m.mediaType === 'movie' ? 'movie' : 'tv', m))}
          onFullSearch={(q, m) => onQuickSearch(q, m)}
          onDownloaded={onDownloaded}
          onGoLibrary={onGoLibrary}
        />
      </div>
    );
  }

  /* ============================================================================
   * MODE 2: AUTOSUB — AUTOBANGUMI × MOVIE UPGRADE CENTER (ZERO CAPSULE SPAM)
   * ==========================================================================*/
  const filterItems: Array<{ id: 'all' | SubscriptionKind | 'completed'; label: string; count: number }> = [
    { id: 'all', label: '全部', count: subs.length },
    { id: 'anime', label: '新番动漫', count: subs.filter((s) => s.kind === 'anime').length },
    { id: 'tv', label: '连载剧集', count: subs.filter((s) => s.kind === 'tv').length },
    { id: 'movie', label: '电影蹲源', count: subs.filter((s) => s.kind === 'movie').length },
    { id: 'completed', label: '已达成', count: subs.filter((s) => s.status === 'completed').length },
  ];

  return (
    <div className="space-y-8">
      {/* Clean Header + 3 Restrained Actions (Zero Blue-Purple Gradient) */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h2 className="text-base font-semibold tracking-tight text-ink">
            智能订阅中心
          </h2>
          <p className="text-xs text-ink-3 mt-1">
            AutoBangumi 聚合 RSS 拆番与电影三阶画质自动洗版，磁盘达 92% 自动暂缓
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap shrink-0">
          <button
            type="button"
            onClick={() => setBatchOpen(true)}
            className="btn-primary px-4 py-2 text-xs"
          >
            <Layers className="w-3.5 h-3.5" />聚合 RSS 拆番导入
          </button>
          <button
            type="button"
            onClick={() => onOpenSubEditor(makeSubDraft('anime'))}
            className="btn-ghost px-3.5 py-2 text-xs"
          >
            <Plus className="w-3.5 h-3.5" />新建订阅
          </button>
          <button
            type="button"
            disabled={runningAll || !subs.length}
            onClick={async () => {
              setRunningAll(true);
              try {
                const res = await apiFetch<{ summaries: unknown[]; pushedTotal: number }>('/api/subscriptions/run-all', { method: 'POST', timeoutMs: 45_000 });
                await onReloadSubs();
                void loadFeed();
                toast.ok(`全部巡检完成：检测 ${res.summaries.length} 条，新推送 ${res.pushedTotal} 部`);
                if (res.pushedTotal > 0) onDownloaded?.();
              } catch (e) { toast.err(e instanceof Error ? e.message : '批量巡检失败'); }
              finally { setRunningAll(false); }
            }}
            className="btn-ghost px-3.5 py-2 text-xs"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${runningAll || loadingSubs ? 'animate-spin' : ''}`} />
            {runningAll ? '巡检中...' : '全部巡检'}
          </button>
        </div>
      </div>

      {/* Minimal Underline Filter Bar */}
      <div className="flex items-center gap-5 border-b border-hairline overflow-x-auto no-scrollbar text-xs">
        {filterItems.map((f) => {
          const active = kindFilter === f.id;
          return (
            <button
              key={f.id}
              type="button"
              onClick={() => setKindFilter(f.id)}
              className={`inline-flex items-center gap-1.5 pb-2.5 -mb-px border-b-2 whitespace-nowrap transition ${
                active ? 'border-[var(--signal)] text-ink font-medium' : 'border-transparent text-ink-3 hover:text-ink'
              }`}
            >
              <span>{f.label}</span>
              <span className="text-[11px] font-mono-num opacity-65">{f.count}</span>
            </button>
          );
        })}
      </div>

      {/* Subscription Cards */}
      {!visibleSubs.length ? (
        <EmptyState
          icon={<Radar className="w-6 h-6" />}
          title="还没有智能订阅"
          description="粘贴蜜柑计划聚合 RSS 一键批量拆番，或为院线电影设置蹲守与 4K 自动洗版。"
          action={
            <>
              <button type="button" onClick={() => setBatchOpen(true)} className="btn-primary px-4 py-2 text-xs">
                <Layers className="w-3.5 h-3.5" />聚合 RSS 拆番导入
              </button>
              <button type="button" onClick={() => onOpenSubEditor(makeSubDraft('anime'))} className="btn-ghost px-4 py-2 text-xs">
                <Plus className="w-3.5 h-3.5" />新建追番 / 追剧
              </button>
              <button type="button" onClick={() => onOpenSubEditor(makeSubDraft('movie'))} className="btn-ghost px-4 py-2 text-xs">
                <Clapperboard className="w-3.5 h-3.5" />订阅电影
              </button>
            </>
          }
        />
      ) : (
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
          {visibleSubs.map((sub) => {
            const isMovie = sub.kind === 'movie';
            const statusDotColor = sub.status === 'active' ? 'var(--ok)' : sub.status === 'completed' ? 'var(--signal)' : 'var(--ink-3)';
            const statusLabel = sub.status === 'active' ? '监控中' : sub.status === 'completed' ? '已达成' : '已暂停';

            const ruleParts: string[] = [KIND_LABEL[sub.kind], sub.preferredQuality];
            if (!isMovie) {
              ruleParts.push(`S${String(sub.season || 1).padStart(2, '0')} 已追至 E${String(sub.lastEpisode).padStart(2, '0')}`);
              if (sub.fansubGroup) ruleParts.push(sub.fansubGroup);
            } else {
              if (sub.qualityProfile && sub.qualityProfile !== 'custom') ruleParts.push(PROFILE_LABEL[sub.qualityProfile]);
              else if (sub.autoUpgrade) ruleParts.push('自动洗版');
              if (sub.bestQualityScore > 0) ruleParts.push(`质量分 ${sub.bestQualityScore}`);
            }
            ruleParts.push(sub.rssUrl ? '专属 RSS' : 'Prowlarr');
            const ruleSummary = ruleParts.join(' · ');

            return (
              <article key={sub.id} className="cv-card p-4 sm:p-5 flex flex-col justify-between gap-4">
                <div className="flex items-start gap-4">
                  {/* Pure 2:3 Poster */}
                  <div className="keep-dark w-16 sm:w-[72px] aspect-[2/3] shrink-0 overflow-hidden bg-[#111114] border border-hairline radius-theme flex items-center justify-center text-white/25">
                    {sub.posterUrl ? (
                      <img src={sub.posterUrl} alt={sub.title} loading="lazy" className="w-full h-full object-cover" />
                    ) : (
                      isMovie ? <Clapperboard className="w-5 h-5" /> : <Film className="w-5 h-5" />
                    )}
                  </div>

                  {/* 3-Layer Typographic Hierarchy */}
                  <div className="min-w-0 flex-1 space-y-2">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <h3 className="text-sm sm:text-[15px] font-semibold text-ink leading-snug truncate">
                          {sub.title}
                          {sub.year && <span className="text-xs font-normal text-ink-3 font-mono-num ml-1.5">{sub.year}</span>}
                        </h3>
                        {sub.originalTitle && sub.originalTitle !== sub.title && (
                          <div className="text-[11px] text-ink-3 truncate mt-0.5">{sub.originalTitle}</div>
                        )}
                      </div>

                      <span className="inline-flex items-center gap-1.5 text-[11px] text-ink-2 shrink-0 pt-0.5">
                        <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ backgroundColor: statusDotColor }} />
                        <span>{statusLabel}</span>
                      </span>
                    </div>

                    {/* Single-Line Mono Rule Summary */}
                    <div className="text-xs text-ink-2 font-mono-num truncate" title={ruleSummary}>
                      {ruleSummary}
                    </div>

                    {/* Minimalist 3-Stage Hairline Track for Movies */}
                    {isMovie && <MovieQualityTrack sub={sub} />}

                    {sub.lastError && (
                      <div className="border-l-2 border-[var(--danger)] pl-2 text-[11px] text-[var(--danger)] line-clamp-1" title={sub.lastError}>
                        {sub.lastError}
                      </div>
                    )}
                  </div>
                </div>

                {/* Quiet Bottom Action Bar */}
                <div className="pt-3 border-t border-hairline flex flex-wrap items-center justify-between gap-2">
                  <div className="text-[11px] text-ink-3 font-mono-num flex items-center gap-3">
                    <span>巡检 {formatTimeAgo(sub.lastCheckedAt)}</span>
                    <span>已入库 <strong className="text-ink font-medium">{sub.matchedCount}</strong></span>
                  </div>

                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      disabled={runningId === sub.id}
                      onClick={async () => {
                        setRunningId(sub.id);
                        try {
                          const res = await apiFetch<{ summary: { fetchedCount: number; pushedCount: number; upgraded: boolean; completed: boolean; deferredReason?: string; errors: string[] } }>(`/api/subscriptions/${sub.id}/run`, { method: 'POST', timeoutMs: 35_000 });
                          await onReloadSubs();
                          void loadFeed();
                          if (res.summary.pushedCount > 0) {
                            toast.ok(`「${sub.title}」命中并推送 ${res.summary.pushedCount} 部${res.summary.upgraded ? '（洗版升级）' : ''}`);
                            onDownloaded?.();
                          } else if (res.summary.deferredReason) {
                            toast.info(`「${sub.title}」${res.summary.deferredReason}`);
                          } else if (res.summary.errors.length) {
                            toast.err(res.summary.errors[0]);
                          } else {
                            toast.info(`「${sub.title}」扫描 ${res.summary.fetchedCount} 条，暂无新资源`);
                          }
                        } catch (e) { toast.err(e instanceof Error ? e.message : '巡检失败'); }
                        finally { setRunningId(null); }
                      }}
                      className="btn-ghost px-2.5 py-1 text-[11px] mr-1"
                    >
                      <Play className="w-3 h-3 fill-current" />
                      {runningId === sub.id ? '检测中' : '立即检测'}
                    </button>

                    <button
                      type="button"
                      aria-label="试跑评分"
                      title="试跑评分匹配"
                      onClick={async () => {
                        setPreviewModal({ title: sub.title, loading: true, items: [], total: 0, selectedCount: 0 });
                        try {
                          const r = await apiFetch<{ total: number; selectedCount: number; items: EvaluatedSubscriptionCandidate[] }>('/api/subscriptions/preview', { method: 'POST', body: JSON.stringify({ ...sub, subscriptionId: sub.id }), timeoutMs: 30_000 });
                          setPreviewModal({ title: sub.title, loading: false, items: r.items, total: r.total, selectedCount: r.selectedCount });
                        } catch (e) { toast.err(e instanceof Error ? e.message : '试跑失败'); setPreviewModal(null); }
                      }}
                      className="icon-btn w-7 h-7"
                    >
                      <Eye className="w-3.5 h-3.5" />
                    </button>

                    <button
                      type="button"
                      aria-label="推送历史"
                      title="推送历史"
                      onClick={async () => {
                        try {
                          const r = await apiFetch<{ items: MediaSubscriptionItemRecord[] }>(`/api/subscriptions/${sub.id}/history`);
                          setHistoryModal({ title: sub.title, items: r.items });
                        } catch (e) { toast.err(e instanceof Error ? e.message : '获取记录失败'); }
                      }}
                      className="icon-btn w-7 h-7"
                    >
                      <History className="w-3.5 h-3.5" />
                    </button>

                    <button
                      type="button"
                      aria-label={sub.status === 'active' ? '暂停监控' : '恢复监控'}
                      title={sub.status === 'active' ? '暂停监控' : '恢复监控'}
                      onClick={async () => {
                        try {
                          const next = sub.status === 'active' ? 'paused' : 'active';
                          await apiFetch(`/api/subscriptions/${sub.id}`, { method: 'PUT', body: JSON.stringify({ status: next }) });
                          await onReloadSubs();
                        } catch (e) { toast.err(e instanceof Error ? e.message : '更新状态失败'); }
                      }}
                      className="icon-btn w-7 h-7"
                    >
                      {sub.status === 'active' ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                    </button>

                    <button
                      type="button"
                      aria-label="编辑订阅"
                      title="编辑"
                      onClick={() => onOpenSubEditor({ ...sub, qualityProfile: sub.qualityProfile || 'custom' })}
                      className="icon-btn w-7 h-7"
                    >
                      <Edit3 className="w-3.5 h-3.5" />
                    </button>

                    <button
                      type="button"
                      aria-label="删除订阅"
                      title="删除"
                      onClick={async () => {
                        if (!(await confirm({ title: `删除智能订阅「${sub.title}」？`, description: '已下载进片库的影片不受影响。', confirmLabel: '确认删除', danger: true }))) return;
                        try { await apiFetch(`/api/subscriptions/${sub.id}`, { method: 'DELETE' }); await onReloadSubs(); void loadFeed(); toast.ok('已删除订阅'); }
                        catch (e) { toast.err(e instanceof Error ? e.message : '删除失败'); }
                      }}
                      className="icon-btn w-7 h-7 hover:text-[var(--danger)]"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* Global Auto-Sub Activity Timeline — Clean 1px Hairline List */}
      <section className="space-y-3 pt-2">
        <div className="flex items-baseline justify-between gap-3 pb-2.5 border-b border-hairline">
          <div className="flex items-baseline gap-2.5">
            <h3 className="text-sm font-semibold text-ink">自动入库动态</h3>
            <span className="text-[11px] font-mono-num text-ink-3">{feed.length} 条</span>
          </div>
          <button
            type="button"
            onClick={() => void loadFeed()}
            className="inline-flex items-center gap-1.5 text-xs text-ink-2 hover:text-ink transition"
          >
            <RefreshCw className={`w-3 h-3 ${loadingFeed ? 'animate-spin' : ''}`} />刷新
          </button>
        </div>

        {loadingFeed && feed.length === 0 ? (
          <div className="space-y-2">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-12 w-full" />)}</div>
        ) : !feed.length ? (
          <div className="py-10 text-center text-xs text-ink-3">
            后台巡检命中新集、电影洗版升级或高水位保护事件后，时间线将自动记录于此。
          </div>
        ) : (
          <div>
            {feed.slice(0, 20).map((ev) => {
              const isDeferred = !ev.pushed && ev.reason.includes('暂缓');
              const dotColor = ev.pushed ? 'var(--ok)' : isDeferred ? 'var(--warn)' : 'var(--border-strong)';
              const statusText = ev.pushed ? '已入库' : isDeferred ? '高水位暂缓' : '已跳过';
              const detailMeta = [
                KIND_LABEL[ev.subscriptionKind] || '新番',
                ev.itemKey,
                ev.resolution,
                ev.fansub,
              ].filter(Boolean).join(' · ');

              return (
                <div
                  key={ev.id}
                  className="py-3 border-b border-hairline last:border-b-0 flex items-center justify-between gap-4 text-xs"
                >
                  <div className="flex items-center gap-3 min-w-0 flex-1">
                    <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ backgroundColor: dotColor }} />
                    {ev.posterUrl && (
                      <div className="keep-dark w-7 h-10 shrink-0 overflow-hidden bg-[#111114] border border-hairline radius-theme">
                        <img src={ev.posterUrl} alt="" className="w-full h-full object-cover" />
                      </div>
                    )}
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex items-baseline gap-2 min-w-0 flex-wrap">
                        <span className="font-medium text-ink truncate">{ev.subscriptionTitle}</span>
                        <span className="text-[11px] font-mono-num text-ink-2 shrink-0">{detailMeta}</span>
                      </div>
                      <div className="text-[11px] text-ink-3 truncate" title={ev.title}>
                        {ev.title}
                      </div>
                    </div>
                  </div>

                  <div className="shrink-0 text-right space-y-0.5">
                    <div
                      className="text-[11px] font-medium"
                      style={{ color: ev.pushed ? 'var(--ok)' : isDeferred ? 'var(--warn)' : 'var(--ink-3)' }}
                    >
                      {statusText}
                    </div>
                    <div className="text-[10px] font-mono-num text-ink-3">
                      {formatTimeAgo(ev.createdAt)}
                      {ev.sizeBytes > 0 ? ` · ${formatBytes(ev.sizeBytes)}` : ''}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      <BatchRssImportModal
        open={batchOpen}
        onClose={() => setBatchOpen(false)}
        onImported={() => { void onReloadSubs(); void loadFeed(); }}
      />

      <Modal open={Boolean(previewModal)} onClose={() => setPreviewModal(null)} maxWidth="3xl" title={`${previewModal?.title || ''} · 智能评分试跑`}>
        <div className="p-5 sm:p-6 overflow-y-auto space-y-3">
          {previewModal?.loading ? (
            <div className="py-10 text-center text-xs text-ink-3">正在拉取候选并评分...</div>
          ) : previewModal && (
            <>
              <div className="text-xs text-ink-2 font-mono-num">
                共评估 {previewModal.total} 条候选，将自动推送 <strong className="text-[var(--ok)]">{previewModal.selectedCount}</strong> 条
              </div>
              <CandidateList items={previewModal.items} />
            </>
          )}
        </div>
      </Modal>

      <Modal open={Boolean(historyModal)} onClose={() => setHistoryModal(null)} maxWidth="3xl" title={`${historyModal?.title || ''} · 自动入库记录`}>
        <div className="p-5 sm:p-6 overflow-y-auto">
          {!historyModal?.items.length ? (
            <div className="py-10 text-center text-xs text-ink-3">尚无自动推送记录</div>
          ) : (
            <div className="border border-hairline bg-[var(--bg-elevated)] radius-theme">
              {historyModal.items.map((it) => (
                <div key={it.id} className="px-4 py-3 border-b border-hairline last:border-b-0 flex items-center justify-between gap-3 text-xs">
                  <div className="min-w-0 space-y-0.5">
                    <div className="text-ink break-all">{it.title}</div>
                    <div className="text-[11px] text-ink-3 font-mono-num">
                      {formatTimeAgo(it.createdAt)} · {it.itemKey} · {it.resolution || 'HD'} · 评分 {it.qualityScore} · {it.reason}
                    </div>
                  </div>
                  <span className={`text-[11px] font-medium shrink-0 ${it.pushed ? 'text-[var(--ok)]' : 'text-ink-3'}`}>
                    {it.pushed ? '已入库' : '已跳过'}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </Modal>
    </div>
  );
};
