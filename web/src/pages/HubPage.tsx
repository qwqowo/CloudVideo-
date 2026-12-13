import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle, Check, Download, ExternalLink, Radar, Repeat, Search, X,
} from 'lucide-react';
import type {
  HubConfigResponse, HubPageProps, HubSearchResponse, HubSearchResult,
  MediaSubscriptionRecord, RssSubscriptionRecord, TmdbMeta,
} from '../types';
import { apiFetch, formatBytes, formatTimeAgo, parseMediaTitle, safeExternalUrl } from '../lib/api';
import { EmptyState, SegmentedControl, useToast } from '../components/ui';
import { HubRssPanel } from '../components/HubRssPanel';
import { makeSubDraft, SmartSubEditorModal, SmartSubPanel, type SubDraft } from '../components/SmartSubPanel';

type SubTab = 'discover' | 'search' | 'autosub' | 'rss' | 'indexers';
type CategoryFilter = 'all' | 'movies' | 'tv' | 'anime';
type SortMode = 'seeders' | 'date' | 'size_asc' | 'size_desc';

export const HubPage: React.FC<HubPageProps> = ({
  initialSearchQuery, initialSubTab, onConsumedInitialQuery, onDownloaded, onGoLibrary,
}) => {
  const { toast } = useToast();
  const [subTab, setSubTab] = useState<SubTab>(initialSubTab || 'discover');
  const [config, setConfig] = useState<HubConfigResponse | null>(null);
  const [subs, setSubs] = useState<RssSubscriptionRecord[]>([]);
  const [mediaSubs, setMediaSubs] = useState<MediaSubscriptionRecord[]>([]);
  const [loadingSubs, setLoadingSubs] = useState(false);
  const [loadingMediaSubs, setLoadingMediaSubs] = useState(false);
  const [subEditor, setSubEditor] = useState<{ open: boolean; draft: SubDraft | null }>({ open: false, draft: null });

  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<CategoryFilter>('all');
  const [sort, setSort] = useState<SortMode>('seeders');
  const [qualityFilter, setQualityFilter] = useState<'ALL' | '4K' | '1080P'>('ALL');
  const [bilingual, setBilingual] = useState(true);
  const [activeTmdb, setActiveTmdb] = useState<TmdbMeta | null>(null);
  const [tmdbCandidates, setTmdbCandidates] = useState<TmdbMeta[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchData, setSearchData] = useState<HubSearchResponse | null>(null);
  const [pushingIds, setPushingIds] = useState<Set<string>>(() => new Set());
  const [pushedIds, setPushedIds] = useState<Record<string, boolean>>({});
  const searchAbortRef = useRef<AbortController | null>(null);
  const consumedInitRef = useRef<string | null>(null);

  const loadConfig = useCallback(async (signal?: AbortSignal) => {
    try { setConfig(await apiFetch<HubConfigResponse>('/api/hub/config', { signal })); }
    catch (err) { if (!signal?.aborted) toast.err(err instanceof Error ? err.message : '加载片源配置失败'); }
  }, [toast]);

  const loadSubs = useCallback(async (signal?: AbortSignal) => {
    setLoadingSubs(true);
    try { setSubs((await apiFetch<{ subscriptions: RssSubscriptionRecord[] }>('/api/rss/subscriptions', { signal })).subscriptions); }
    catch (err) { if (!signal?.aborted) toast.err(err instanceof Error ? err.message : '加载 RSS 列表失败'); }
    finally { if (!signal?.aborted) setLoadingSubs(false); }
  }, [toast]);

  const loadMediaSubs = useCallback(async (signal?: AbortSignal) => {
    setLoadingMediaSubs(true);
    try { setMediaSubs((await apiFetch<{ subscriptions: MediaSubscriptionRecord[] }>('/api/subscriptions', { signal })).subscriptions); }
    catch (err) { if (!signal?.aborted) toast.err(err instanceof Error ? err.message : '加载智能订阅失败'); }
    finally { if (!signal?.aborted) setLoadingMediaSubs(false); }
  }, [toast]);

  useEffect(() => {
    const ctrl = new AbortController();
    void loadConfig(ctrl.signal);
    void loadSubs(ctrl.signal);
    void loadMediaSubs(ctrl.signal);
    return () => { ctrl.abort(); searchAbortRef.current?.abort(); };
  }, [loadConfig, loadSubs, loadMediaSubs]);

  const hasAnyIndexer = useMemo(
    () => Boolean(config && (config.prowlarrConfigured || config.torznabIndexers.some((i) => i.enabled))),
    [config]
  );
  const prowlarrExternalUrl = useMemo(
    () => (typeof window === 'undefined' ? 'http://127.0.0.1:9696' : `${window.location.protocol}//${window.location.hostname}:9696`),
    []
  );

  const runSearch = useCallback(async (qText: string, opts?: { cat?: CategoryFilter; bi?: boolean; tmdb?: TmdbMeta | null; keepCandidates?: boolean }) => {
    const trimmed = qText.trim();
    if (!trimmed) return;
    searchAbortRef.current?.abort();
    const ctrl = new AbortController();
    searchAbortRef.current = ctrl;
    setSearching(true);
    try {
      const p = new URLSearchParams({ q: trimmed, category: opts?.cat ?? category, sort, bilingual: String(opts?.bi ?? bilingual) });
      const res = await apiFetch<HubSearchResponse>(`/api/hub/search?${p}`, { signal: ctrl.signal, timeoutMs: 30_000 });
      if (ctrl.signal.aborted) return;
      setSearchData(res);
      if (!opts?.keepCandidates) setTmdbCandidates(res.bilingual?.candidates ?? []);
      setActiveTmdb(opts?.tmdb !== undefined ? opts.tmdb : res.bilingual?.candidates?.[0] ?? null);
    } catch (err) {
      if (!ctrl.signal.aborted) toast.err(err instanceof Error ? err.message : '搜索失败');
    } finally {
      if (!ctrl.signal.aborted) setSearching(false);
    }
  }, [bilingual, category, sort, toast]);

  useEffect(() => {
    const q = initialSearchQuery?.trim();
    if (q && consumedInitRef.current !== q) {
      consumedInitRef.current = q;
      setSubTab('search');
      setQuery(q);
      void runSearch(q);
      onConsumedInitialQuery?.();
    } else if (initialSubTab) {
      setSubTab(initialSubTab);
      onConsumedInitialQuery?.();
    }
  }, [initialSearchQuery, initialSubTab, onConsumedInitialQuery, runSearch]);

  const visibleResults = useMemo(() => {
    if (!searchData) return [];
    const list = qualityFilter === 'ALL' ? [...searchData.results] : searchData.results.filter((r) => r.resolution === qualityFilter);
    return list.sort((a, b) => sort === 'date' ? (b.publishTimestamp || 0) - (a.publishTimestamp || 0)
      : sort === 'size_asc' ? (a.sizeBytes || Infinity) - (b.sizeBytes || Infinity)
      : sort === 'size_desc' ? (b.sizeBytes || 0) - (a.sizeBytes || 0)
      : (b.seeders || 0) - (a.seeders || 0));
  }, [searchData, qualityFilter, sort]);

  const handlePushItem = useCallback(async (item: { id: string; title: string; magnetUrl: string; downloadUrl: string }, bingeMode: boolean, bindTmdb = true) => {
    setPushingIds((p) => new Set(p).add(item.id));
    try {
      const tmdb = bindTmdb ? activeTmdb : null;
      const tmdbPayload = tmdb && tmdb.tmdbId > 0 && (tmdb.mediaType === 'movie' || tmdb.mediaType === 'tv') ? { tmdbCandidate: tmdb } : {};
      const res = await apiFetch<{ ok: boolean; warning?: string }>('/api/hub/download', {
        method: 'POST',
        body: JSON.stringify({ magnetUrl: item.magnetUrl, downloadUrl: item.downloadUrl, title: item.title, sequential: true, bingeMode, ...tmdbPayload }),
      });
      setPushedIds((p) => ({ ...p, [item.id]: true }));
      const label = tmdb?.title || parseMediaTitle(item.title).title;
      toast.ok(
        bingeMode ? `已按追剧模式加入影院：${label}` : `已加入影院边下边播：${label}`,
        onGoLibrary ? { label: '前往影院', onClick: onGoLibrary } : undefined
      );
      onDownloaded?.(res.warning);
    } catch (err) {
      toast.err(err instanceof Error ? err.message : '推送下载失败');
    } finally {
      setPushingIds((p) => { const n = new Set(p); n.delete(item.id); return n; });
    }
  }, [activeTmdb, onDownloaded, onGoLibrary, toast]);

  const activeMediaCount = useMemo(() => mediaSubs.filter((s) => s.status === 'active').length, [mediaSubs]);
  const activeRssCount = useMemo(() => subs.filter((s) => s.enabled).length, [subs]);

  return (
    <div className="space-y-8">
      {/* Minimal Header + 5 Underline Tabs */}
      <header className="space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-baseline justify-between gap-2">
          <h1 className="font-display text-2xl sm:text-[28px] font-semibold tracking-[-0.025em] text-ink">
            发现与订阅
          </h1>
          <p className="text-xs text-ink-3">
            实时放送日历、全网搜源与自动追更
          </p>
        </div>

        <div className="border-b border-hairline">
          <SegmentedControl
            value={subTab}
            onChange={setSubTab}
            className="border-b-0"
            options={[
              { id: 'discover', label: '发现' },
              { id: 'search', label: '全网搜源' },
              { id: 'autosub', label: '智能订阅', count: activeMediaCount },
              { id: 'rss', label: '自定义 RSS', count: activeRssCount },
              { id: 'indexers', label: '片源接入' },
            ]}
          />
        </div>
      </header>

      {/* Content */}
      {subTab === 'discover' || subTab === 'autosub' ? (
        <SmartSubPanel
          mode={subTab}
          subs={mediaSubs}
          loadingSubs={loadingMediaSubs}
          onReloadSubs={loadMediaSubs}
          onQuickSearch={(qText, tmdb) => {
            setSubTab('search');
            setQuery(qText);
            void runSearch(qText, { tmdb: tmdb ?? undefined });
          }}
          onOpenSubEditor={(draft) => setSubEditor({ open: true, draft })}
          onDownloaded={(w) => onDownloaded?.(w)}
          onGoLibrary={onGoLibrary}
        />
      ) : subTab === 'search' ? (
        <div className="space-y-6">
          {config && !hasAnyIndexer && (
            <div className="cv-surface px-4 py-3.5 flex flex-col md:flex-row md:items-center justify-between gap-3">
              <div className="flex items-start gap-2.5">
                <AlertTriangle className="w-4 h-4 text-[var(--warn)] shrink-0 mt-0.5" />
                <div className="text-xs">
                  <span className="font-medium text-ink">尚未接入片源索引站</span>
                  <span className="text-ink-2 ml-2">
                    配置 Prowlarr 或 Torznab 后即可全网搜源；也可直接在「智能订阅」粘贴蜜柑计划 RSS 追番。
                  </span>
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <a href={prowlarrExternalUrl} target="_blank" rel="noopener noreferrer" className="btn-ghost px-3 py-1.5 text-xs">
                  打开 Prowlarr <ExternalLink className="w-3 h-3" />
                </a>
                <button type="button" onClick={() => setSubTab('indexers')} className="btn-primary px-3.5 py-1.5 text-xs">
                  去配置
                </button>
              </div>
            </div>
          )}

          {/* Linear / Overseerr Flat Search Bar + Hairline Filter Strip */}
          <form onSubmit={(e) => { e.preventDefault(); void runSearch(query); }} className="space-y-4">
            <div className="flex flex-col sm:flex-row gap-2.5">
              <div className="relative flex-1">
                <Search className="w-4 h-4 text-ink-3 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  aria-label="搜索片源关键词"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="输入电影、剧集或番剧名称（开启双语联动可直接搜中文）"
                  className="cv-input w-full h-11 pl-10 pr-9 text-sm"
                />
                {query && (
                  <button
                    type="button"
                    aria-label="清空搜索"
                    onClick={() => setQuery('')}
                    className="icon-btn w-7 h-7 absolute right-2 top-1/2 -translate-y-1/2"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
              <button
                type="submit"
                disabled={searching || !query.trim()}
                className="btn-primary h-11 px-6 text-xs shrink-0"
              >
                <Search className={`w-3.5 h-3.5 ${searching ? 'animate-pulse' : ''}`} />
                {searching ? '搜索中...' : '全网搜索'}
              </button>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pb-3.5 border-b border-hairline text-xs">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                <div className="flex items-center gap-3">
                  {([['all', '全部'], ['movies', '电影'], ['tv', '剧集'], ['anime', '动漫']] as const).map(([v, label]) => (
                    <button
                      key={v}
                      type="button"
                      onClick={() => { setCategory(v); if (searchData && query.trim()) void runSearch(query, { cat: v }); }}
                      className={`py-0.5 transition ${
                        category === v ? 'text-ink font-medium underline underline-offset-[6px] decoration-[var(--signal)] decoration-2' : 'text-ink-3 hover:text-ink'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                <span className="h-3.5 w-px bg-[var(--border)] hidden sm:inline-block" />

                <div className="flex items-center gap-3">
                  {(['ALL', '4K', '1080P'] as const).map((q) => (
                    <button
                      key={q}
                      type="button"
                      onClick={() => setQualityFilter(q)}
                      className={`py-0.5 font-mono-num transition ${
                        qualityFilter === q ? 'text-ink font-medium underline underline-offset-[6px] decoration-[var(--signal)] decoration-2' : 'text-ink-3 hover:text-ink'
                      }`}
                    >
                      {q === 'ALL' ? '全部画质' : q}
                    </button>
                  ))}
                </div>

                <span className="h-3.5 w-px bg-[var(--border)] hidden sm:inline-block" />

                <button
                  type="button"
                  onClick={() => { const next = !bilingual; setBilingual(next); if (searchData && query.trim()) void runSearch(query, { bi: next }); }}
                  title="搜中文片名自动联动英文原名并发搜索，下载时自动绑定海报"
                  className={`inline-flex items-center gap-1.5 transition ${bilingual ? 'text-ink' : 'text-ink-3 hover:text-ink'}`}
                >
                  <span className={`w-1.5 h-1.5 rounded-full ${bilingual ? 'bg-[var(--ok)]' : 'bg-[var(--border-strong)]'}`} />
                  <span>双语联动</span>
                </button>
              </div>

              <select
                aria-label="排序方式"
                value={sort}
                onChange={(e) => setSort(e.target.value as SortMode)}
                className="cv-input px-2.5 py-1 text-xs"
              >
                <option value="seeders">做种优先</option>
                <option value="date">最新发布</option>
                <option value="size_asc">体积从小到大</option>
                <option value="size_desc">体积从大到小</option>
              </select>
            </div>
          </form>

          {searchData && searchData.errors.length > 0 && (
            <div className="cv-surface px-4 py-3 border-l-2 border-l-[var(--warn)] text-xs text-[var(--warn)] space-y-1">
              {searchData.errors.map((err, i) => <div key={i}>{err}</div>)}
            </div>
          )}

          {/* Matched Media Reference Bar */}
          {(tmdbCandidates.length > 0 || activeTmdb) && (
            <div className="cv-surface p-4 space-y-3">
              <div className="flex items-start gap-3.5">
                {activeTmdb?.posterUrl && (
                  <div className="keep-dark w-10 h-[60px] shrink-0 overflow-hidden bg-[#111114] border border-hairline radius-theme">
                    <img src={activeTmdb.posterUrl} alt={activeTmdb.title} className="w-full h-full object-cover" />
                  </div>
                )}
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex items-baseline gap-2 flex-wrap">
                    {activeTmdb && (
                      <span className="text-sm font-semibold text-ink">
                        {activeTmdb.title}
                        {activeTmdb.year && <span className="text-ink-3 font-normal ml-1.5 font-mono-num">{activeTmdb.year}</span>}
                      </span>
                    )}
                    {activeTmdb?.englishTitle && activeTmdb.englishTitle !== activeTmdb.title && (
                      <span className="text-xs text-ink-3 truncate">{activeTmdb.englishTitle}</span>
                    )}
                    {activeTmdb && activeTmdb.rating > 0 && (
                      <span className="text-xs text-ink-2 font-mono-num">★ {activeTmdb.rating.toFixed(1)}</span>
                    )}
                  </div>
                  <div className="text-[11px] text-ink-3 flex items-center gap-2 flex-wrap">
                    <span className="inline-flex items-center gap-1.5 text-ink-2">
                      <span className="w-1.5 h-1.5 rounded-full bg-[var(--ok)]" />
                      {searchData?.bilingual?.triggered
                        ? `已联动「${searchData.bilingual.expandedQuery}」并发搜源`
                        : activeTmdb && activeTmdb.tmdbId > 0
                          ? '已锁定影片海报，下载后自动绑定'
                          : '已匹配影片信息'}
                    </span>
                  </div>
                  {activeTmdb?.overview && (
                    <p className="text-xs text-ink-2 line-clamp-1">{activeTmdb.overview}</p>
                  )}
                </div>
                {activeTmdb && (
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => setSubEditor({ open: true, draft: makeSubDraft(activeTmdb.isAnime ? 'anime' : activeTmdb.mediaType === 'movie' ? 'movie' : 'tv', activeTmdb) })}
                      className="btn-primary px-3 py-1.5 text-xs"
                    >
                      <Radar className="w-3.5 h-3.5" />自动订阅
                    </button>
                    <button type="button" aria-label="取消绑定海报" onClick={() => setActiveTmdb(null)} className="icon-btn w-8 h-8">
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}
              </div>

              {tmdbCandidates.length > 1 && (
                <div className="flex items-center gap-x-3 gap-y-1.5 flex-wrap pt-2.5 border-t border-hairline text-xs">
                  <span className="text-ink-3 text-[11px]">同名条目</span>
                  {tmdbCandidates.map((c) => {
                    const en = (c.englishTitle || c.originalTitle || c.title).trim();
                    const nextQ = c.year && en ? `${en} ${c.year}` : en || c.title;
                    const active = activeTmdb?.tmdbId === c.tmdbId;
                    return (
                      <button
                        key={`${c.mediaType}-${c.tmdbId}`}
                        type="button"
                        onClick={() => { setQuery(nextQ); void runSearch(nextQ, { bi: false, tmdb: c, keepCandidates: true }); }}
                        className={`px-2 py-0.5 text-[11px] transition radius-theme ${
                          active ? 'bg-[var(--accent)] text-[var(--accent-fg)] font-medium' : 'text-ink-2 hover:text-ink hover:bg-[var(--surface-2)]'
                        }`}
                      >
                        {c.title}{c.year ? ` (${c.year})` : ''}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* Results Table */}
          {searchData ? (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-ink-3">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span className="font-mono-num">
                    <strong className="text-ink font-medium">{visibleResults.length}</strong> 条结果 · 已查 {searchData.sourcesQueried} 站
                  </span>
                  {searchData.indexerBreakdown && searchData.indexerBreakdown.length > 0 && (
                    <span className="text-[11px] font-mono-num">
                      {searchData.indexerBreakdown.map((b) => `${b.name} ${b.count}`).join(' · ')}
                    </span>
                  )}
                </div>
                <span className="font-mono-num text-[11px]">配额上限 {formatBytes(searchData.storageLimitBytes)}</span>
              </div>

              {!visibleResults.length ? (
                <EmptyState
                  icon={<Search className="w-5 h-5" />}
                  title="没有找到匹配片源"
                  description="可尝试改用英文原名、切换画质或放宽分类筛选。"
                />
              ) : (
                <div className="cv-surface overflow-hidden">
                  {visibleResults.map((item: HubSearchResult) => {
                    const isPushing = pushingIds.has(item.id);
                    const isPushed = Boolean(pushedIds[item.id]);
                    const hasDownload = Boolean(item.magnetUrl || item.downloadUrl);
                    const parsed = parseMediaTitle(item.title);
                    const safeInfo = safeExternalUrl(item.infoUrl);
                    const metaParts = [item.indexer, ...item.tags, formatTimeAgo(item.publishTimestamp || null)].filter(Boolean);

                    return (
                      <div
                        key={item.id}
                        className="px-4 py-3.5 border-b border-hairline last:border-b-0 hover:bg-[var(--surface-hover)] transition-colors flex flex-col lg:flex-row lg:items-center justify-between gap-3.5 cv-auto"
                      >
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex items-center gap-2 min-w-0">
                            <span className="text-sm font-medium text-ink leading-snug break-words">
                              {parsed.title}
                              {parsed.year && <span className="text-ink-3 font-normal ml-1.5 font-mono-num">{parsed.year}</span>}
                            </span>
                            {item.resolution && (
                              <span className={`text-[11px] font-mono-num shrink-0 ${item.resolution === '4K' ? 'text-signal font-semibold' : 'text-ink-2'}`}>
                                {item.resolution}
                              </span>
                            )}
                            {safeInfo && (
                              <a href={safeInfo} target="_blank" rel="noopener noreferrer" aria-label="打开原站详情" className="text-ink-3 hover:text-ink shrink-0">
                                <ExternalLink className="w-3.5 h-3.5" />
                              </a>
                            )}
                          </div>
                          {parsed.title !== item.title && (
                            <div className="text-[11px] text-ink-3 truncate font-mono-num" title={item.title}>{item.title}</div>
                          )}
                          <div className="text-[11px] text-ink-3 font-mono-num truncate">
                            {metaParts.join(' · ')}
                          </div>
                        </div>

                        <div className="flex flex-wrap sm:flex-nowrap items-center justify-between lg:justify-end gap-4 sm:gap-5 shrink-0">
                          <div className="flex items-center gap-4 text-xs font-mono-num">
                            <div className="inline-flex items-center gap-1.5" title={`做种数 ${item.seeders}`}>
                              <span
                                className="w-1.5 h-1.5 rounded-full shrink-0"
                                style={{
                                  backgroundColor: item.seeders >= 10 ? 'var(--ok)' : item.seeders > 0 ? 'var(--warn)' : 'var(--ink-3)',
                                }}
                              />
                              <span className="text-ink">{item.seeders}</span>
                              <span className="text-ink-3 text-[11px]">做种</span>
                            </div>

                            <div className="text-right min-w-[74px]">
                              <div className={item.exceedsLimit ? 'text-[var(--danger)] font-medium' : 'text-ink-2'}>
                                {item.sizeBytes > 0 ? formatBytes(item.sizeBytes) : '未知'}
                              </div>
                              {item.exceedsLimit && (
                                <div className="text-[10px] text-[var(--danger)]">超配额</div>
                              )}
                            </div>
                          </div>

                          <div className="flex items-center gap-2">
                            {isPushed ? (
                              <button
                                type="button"
                                onClick={onGoLibrary}
                                className="btn-ghost px-3 py-1.5 text-xs text-[var(--ok)]"
                              >
                                <Check className="w-3.5 h-3.5" />已加入 · 查看
                              </button>
                            ) : !hasDownload ? (
                              <div className="flex items-center gap-2">
                                <span title={item.unavailableReason || '索引站未提供下载链接'} className="text-xs text-ink-3 px-2">
                                  无直链
                                </span>
                                {safeInfo && (
                                  <a href={safeInfo} target="_blank" rel="noopener noreferrer" className="btn-ghost px-3 py-1.5 text-xs">
                                    原站页 <ExternalLink className="w-3 h-3" />
                                  </a>
                                )}
                              </div>
                            ) : (
                              <>
                                <button
                                  type="button"
                                  disabled={isPushing}
                                  onClick={() => void handlePushItem(item, false)}
                                  title={item.seeders === 0 ? '做种数为 0，仍可尝试下载' : '加入影院并开启边下边播'}
                                  className="btn-primary px-3.5 py-1.5 text-xs"
                                >
                                  <Download className="w-3.5 h-3.5" />
                                  {isPushing ? '推送中...' : '边下边播'}
                                </button>
                                <button
                                  type="button"
                                  disabled={isPushing}
                                  onClick={() => void handlePushItem(item, true)}
                                  title="整季合集：仅先下前几集，看到 70% 自动预载下集"
                                  className="btn-ghost px-3 py-1.5 text-xs"
                                >
                                  <Repeat className="w-3.5 h-3.5" />追剧模式
                                </button>
                              </>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          ) : !searching && (
            <div className="py-16 text-center text-xs text-ink-3">
              输入中英文片名即可聚合检索已接入的索引站点，一键边下边播或开启追剧模式。
            </div>
          )}
        </div>
      ) : (
        <HubRssPanel
          mode={subTab}
          config={config}
          prowlarrExternalUrl={prowlarrExternalUrl}
          subs={subs}
          loadingSubs={loadingSubs}
          pushingIds={pushingIds}
          pushedIds={pushedIds}
          onReloadConfig={loadConfig}
          onReloadSubs={loadSubs}
          onDownloaded={onDownloaded}
          onPushItem={handlePushItem}
        />
      )}

      <SmartSubEditorModal
        open={subEditor.open}
        initial={subEditor.draft}
        onClose={() => setSubEditor({ open: false, draft: null })}
        onSaved={() => void loadMediaSubs()}
      />
    </div>
  );
};

export default HubPage;
