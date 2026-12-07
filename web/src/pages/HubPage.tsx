import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Check, Download, ExternalLink, Repeat, Rss, Search, Server, Sparkles, Star, X } from 'lucide-react';
import type { HubConfigResponse, HubPageProps, HubSearchResponse, HubSearchResult, RssSubscriptionRecord, TmdbMeta } from '../types';
import { apiFetch, formatBytes, formatTimeAgo, parseMediaTitle, safeExternalUrl } from '../lib/api';
import { Badge, EmptyState, SegmentedControl, useToast } from '../components/ui';
import { HubRssPanel } from '../components/HubRssPanel';

type SubTab = 'search' | 'rss' | 'indexers';
type CategoryFilter = 'all' | 'movies' | 'tv' | 'anime';
type SortMode = 'seeders' | 'date' | 'size_asc' | 'size_desc';

export const HubPage: React.FC<HubPageProps> = ({ initialSearchQuery, onConsumedInitialQuery, onDownloaded, onGoLibrary }) => {
  const { toast } = useToast();
  const [subTab, setSubTab] = useState<SubTab>('search');
  const [config, setConfig] = useState<HubConfigResponse | null>(null);
  const [subs, setSubs] = useState<RssSubscriptionRecord[]>([]);
  const [loadingSubs, setLoadingSubs] = useState(false);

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
    catch (err) { if (!signal?.aborted) toast.err(err instanceof Error ? err.message : '加载自动追更列表失败'); }
    finally { if (!signal?.aborted) setLoadingSubs(false); }
  }, [toast]);

  useEffect(() => {
    const ctrl = new AbortController();
    void loadConfig(ctrl.signal); void loadSubs(ctrl.signal);
    return () => { ctrl.abort(); searchAbortRef.current?.abort(); };
  }, [loadConfig, loadSubs]);

  const hasAnyIndexer = useMemo(() => Boolean(config && (config.prowlarrConfigured || config.torznabIndexers.some((i) => i.enabled))), [config]);
  const prowlarrExternalUrl = useMemo(() => (typeof window === 'undefined' ? 'http://127.0.0.1:9696' : `${window.location.protocol}//${window.location.hostname}:9696`), []);

  const runSearch = useCallback(async (qText: string, opts?: { cat?: CategoryFilter; bi?: boolean; tmdb?: TmdbMeta | null; keepCandidates?: boolean }) => {
    const trimmed = qText.trim(); if (!trimmed) return;
    searchAbortRef.current?.abort();
    const ctrl = new AbortController(); searchAbortRef.current = ctrl;
    setSearching(true);
    try {
      const p = new URLSearchParams({ q: trimmed, category: opts?.cat ?? category, sort, bilingual: String(opts?.bi ?? bilingual) });
      const res = await apiFetch<HubSearchResponse>(`/api/hub/search?${p}`, { signal: ctrl.signal, timeoutMs: 30_000 });
      if (ctrl.signal.aborted) return;
      setSearchData(res);
      if (!opts?.keepCandidates) setTmdbCandidates(res.bilingual?.candidates ?? []);
      setActiveTmdb(opts?.tmdb !== undefined ? opts.tmdb : res.bilingual?.candidates?.[0] ?? null);
    } catch (err) { if (!ctrl.signal.aborted) toast.err(err instanceof Error ? err.message : '搜索失败'); }
    finally { if (!ctrl.signal.aborted) setSearching(false); }
  }, [bilingual, category, sort, toast]);

  useEffect(() => {
    const q = initialSearchQuery?.trim();
    if (q && consumedInitRef.current !== q) {
      consumedInitRef.current = q; setSubTab('search'); setQuery(q);
      void runSearch(q); onConsumedInitialQuery?.();
    }
  }, [initialSearchQuery, onConsumedInitialQuery, runSearch]);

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
      const tmdbPayload = tmdb && (tmdb.mediaType === 'movie' || tmdb.mediaType === 'tv') ? { tmdbCandidate: tmdb } : {};
      const res = await apiFetch<{ ok: boolean; warning?: string }>('/api/hub/download', {
        method: 'POST', body: JSON.stringify({ magnetUrl: item.magnetUrl, downloadUrl: item.downloadUrl, title: item.title, sequential: true, bingeMode, ...tmdbPayload }),
      });
      setPushedIds((p) => ({ ...p, [item.id]: true }));
      const label = tmdb?.title || parseMediaTitle(item.title).title;
      toast.ok(bingeMode ? `已按「追剧托管」加入影院：${label}` : `已加入影院边下边播：${label}`, onGoLibrary ? { label: '前往影院', onClick: onGoLibrary } : undefined);
      onDownloaded?.(res.warning);
    } catch (err) { toast.err(err instanceof Error ? err.message : '推送下载失败'); }
    finally { setPushingIds((p) => { const n = new Set(p); n.delete(item.id); return n; }); }
  }, [activeTmdb, onDownloaded, onGoLibrary, toast]);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div><h1 className="text-2xl font-semibold tracking-tight text-white">找片与追更</h1><p className="text-xs text-zinc-400 mt-1">聚合搜索在线片源一键开播，或挂载 RSS 规则自动追番追剧</p></div>
        <SegmentedControl value={subTab} onChange={setSubTab} options={[
          { id: 'search', label: '搜片源', icon: Search },
          { id: 'rss', label: '自动追更', icon: Rss, count: subs.filter((s) => s.enabled).length },
          { id: 'indexers', label: '片源接入', icon: Server },
        ]} />
      </div>

      {subTab === 'search' ? (
        <div className="space-y-5">
          {config && !hasAnyIndexer && (
            <div className="cinema-surface rounded-3xl p-5 border-amber-400/25 flex flex-col md:flex-row md:items-center justify-between gap-4">
              <div className="flex items-start gap-3"><AlertTriangle className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" /><div><div className="text-sm font-medium text-white">先接入片源索引，即可全网搜片</div><p className="text-xs text-zinc-400 mt-1">打开 Prowlarr 添加索引站，复制 API Key 粘贴到「片源接入」即可开始。</p></div></div>
              <div className="flex items-center gap-2 shrink-0"><a href={prowlarrExternalUrl} target="_blank" rel="noopener noreferrer" className="btn-ghost px-4 py-2 text-xs">打开 Prowlarr <ExternalLink className="w-3.5 h-3.5" /></a><button type="button" onClick={() => setSubTab('indexers')} className="btn-ivory px-4 py-2 text-xs">去配置</button></div>
            </div>
          )}

          <form onSubmit={(e) => { e.preventDefault(); void runSearch(query); }} className="cinema-surface rounded-3xl p-4 sm:p-5 space-y-4">
            <div className="flex flex-col sm:flex-row gap-2.5">
              <div className="relative flex-1">
                <Search className="w-4 h-4 text-zinc-400 absolute left-4 top-1/2 -translate-y-1/2" />
                <input type="text" aria-label="搜索片源关键词" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="搜索电影、剧集或番剧名称（开启双语联动可直接搜中文）..." className="cinema-input w-full pl-11 pr-10 py-3 text-sm rounded-2xl" />
                {query && <button type="button" aria-label="清空搜索" onClick={() => setQuery('')} className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1.5 rounded-full text-zinc-400 hover:text-white hover:bg-white/10 transition"><X className="w-3.5 h-3.5" /></button>}
              </div>
              <button type="submit" disabled={searching || !query.trim()} className="btn-ivory px-6 py-3 text-sm rounded-2xl shrink-0"><Search className={`w-4 h-4 ${searching ? 'animate-pulse' : ''}`} />{searching ? '搜索中...' : '搜索'}</button>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-1.5">
                {([['all', '全部'], ['movies', '电影'], ['tv', '剧集'], ['anime', '动漫']] as const).map(([v, label]) => (
                  <button key={v} type="button" onClick={() => { setCategory(v); if (searchData && query.trim()) void runSearch(query, { cat: v }); }} className={`px-3 py-1 rounded-full text-xs transition ${category === v ? 'bg-white text-zinc-950 font-medium' : 'bg-white/[0.05] text-zinc-400 hover:text-zinc-100'}`}>{label}</button>
                ))}
                <span className="text-zinc-700 mx-1">·</span>
                {(['ALL', '4K', '1080P'] as const).map((q) => (
                  <button key={q} type="button" onClick={() => setQualityFilter(q)} className={`px-3 py-1 rounded-full text-xs border transition ${qualityFilter === q ? 'bg-amber-400/20 text-amber-200 border-amber-400/35' : 'bg-white/[0.04] text-zinc-400 hover:text-zinc-100 border-transparent'}`}>{q === 'ALL' ? '全部画质' : q}</button>
                ))}
                <button type="button" onClick={() => { const next = !bilingual; setBilingual(next); if (searchData && query.trim()) void runSearch(query, { bi: next }); }} title="搜中文片名自动联动英文原名并发搜索，下载时自动绑定 TMDB 海报"
                  className={`inline-flex items-center gap-1 px-3 py-1 rounded-full text-xs border transition ${bilingual ? 'bg-emerald-500/15 border-emerald-400/30 text-emerald-200' : 'bg-white/[0.04] border-transparent text-zinc-500 hover:text-zinc-200'}`}><Sparkles className="w-3 h-3" />双语联动</button>
              </div>
              <select aria-label="排序方式" value={sort} onChange={(e) => setSort(e.target.value as SortMode)} className="cinema-input px-3 py-1.5 text-xs rounded-full">
                <option value="seeders">做种数优先</option><option value="date">最新发布</option><option value="size_asc">体积从小到大</option><option value="size_desc">体积从大到小</option>
              </select>
            </div>
          </form>

          {searchData && searchData.errors.length > 0 && <div className="rounded-2xl border border-amber-400/25 bg-amber-500/10 px-4 py-3 text-xs text-amber-200 space-y-1">{searchData.errors.map((err, i) => <div key={i}>{err}</div>)}</div>}

          {(tmdbCandidates.length > 0 || activeTmdb) && (
            <div className="cinema-surface rounded-3xl p-4 sm:p-5 space-y-3">
              <div className="flex items-start gap-3.5">
                {activeTmdb?.posterUrl && <img src={activeTmdb.posterUrl} alt={activeTmdb.title} className="w-11 h-16 rounded-xl object-cover shrink-0 border border-white/10" />}
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <Badge tone="emerald"><Sparkles className="w-3 h-3" />{searchData?.bilingual?.triggered ? `已联动「${searchData.bilingual.expandedQuery}」并发搜片` : 'TMDB 已锁定海报（下载自动绑定）'}</Badge>
                    {activeTmdb && activeTmdb.rating > 0 && <span className="inline-flex items-center gap-1 text-xs text-amber-300 tabular-nums"><Star className="w-3 h-3 fill-amber-400 text-amber-400" />{activeTmdb.rating.toFixed(1)}</span>}
                  </div>
                  {activeTmdb && <div className="mt-1 text-sm font-medium text-white">{activeTmdb.title}{activeTmdb.year && <span className="text-zinc-400 font-normal ml-1.5">({activeTmdb.year})</span>}{activeTmdb.englishTitle && activeTmdb.englishTitle !== activeTmdb.title && <span className="text-xs text-zinc-400 font-normal ml-2">{activeTmdb.englishTitle}</span>}</div>}
                  {activeTmdb?.overview && <p className="text-xs text-zinc-400 line-clamp-1 mt-0.5">{activeTmdb.overview}</p>}
                </div>
                {activeTmdb && <button type="button" aria-label="取消绑定海报" onClick={() => setActiveTmdb(null)} className="p-1.5 rounded-full text-zinc-500 hover:text-white hover:bg-white/[0.08]"><X className="w-3.5 h-3.5" /></button>}
              </div>
              {tmdbCandidates.length > 1 && (
                <div className="flex items-center gap-1.5 flex-wrap pt-2 border-t border-white/[0.06] text-xs">
                  <span className="text-zinc-500 text-[11px]">切换同名版本：</span>
                  {tmdbCandidates.map((c) => {
                    const en = (c.englishTitle || c.originalTitle || c.title).trim(), nextQ = c.year && en ? `${en} ${c.year}` : en || c.title;
                    return <button key={`${c.mediaType}-${c.tmdbId}`} type="button" onClick={() => { setQuery(nextQ); void runSearch(nextQ, { bi: false, tmdb: c, keepCandidates: true }); }} className={`px-2.5 py-1 rounded-full text-[11px] transition ${activeTmdb?.tmdbId === c.tmdbId ? 'bg-white text-zinc-950 font-medium' : 'bg-white/[0.05] text-zinc-300 hover:bg-white/[0.12]'}`}>{c.title}{c.year ? ` (${c.year})` : ''}{c.englishTitle && c.englishTitle !== c.title ? ` · ${c.englishTitle}` : ''}</button>;
                  })}
                </div>
              )}
            </div>
          )}

          {searchData && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-400 px-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span>找到 <strong className="text-white tabular-nums">{visibleResults.length}</strong> 条 · 已查 {searchData.sourcesQueried} 个站点</span>
                  {searchData.indexerBreakdown?.map((b) => <Badge key={b.name} className={b.count > 0 ? 'text-zinc-200' : 'opacity-50'}>{b.name} {b.count}</Badge>)}
                </div>
                <span className="tabular-nums">配额上限 {formatBytes(searchData.storageLimitBytes)}</span>
              </div>

              {!visibleResults.length ? (
                <EmptyState icon={<Search className="w-5 h-5" />} title="没有找到匹配结果" description="可以尝试换用英文原名、切换画质或放宽分类筛选。" />
              ) : (
                <div className="space-y-2.5">
                  {visibleResults.map((item: HubSearchResult) => {
                    const isPushing = pushingIds.has(item.id), isPushed = Boolean(pushedIds[item.id]);
                    const hasDownload = Boolean(item.magnetUrl || item.downloadUrl), parsed = parseMediaTitle(item.title), safeInfo = safeExternalUrl(item.infoUrl);
                    return (
                      <div key={item.id} className="cinema-card rounded-2xl p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3.5" style={{ contentVisibility: 'auto' }}>
                        <div className="min-w-0 flex-1 space-y-1.5">
                          <div className="flex items-start gap-2">
                            <div className="text-sm font-medium text-white leading-snug break-words">{parsed.title}{parsed.year && <span className="text-zinc-400 font-normal ml-1.5">({parsed.year})</span>}</div>
                            {safeInfo && <a href={safeInfo} target="_blank" rel="noopener noreferrer" aria-label="打开原站详情" className="text-zinc-500 hover:text-white shrink-0 mt-0.5"><ExternalLink className="w-3.5 h-3.5" /></a>}
                          </div>
                          {parsed.title !== item.title && <div className="text-[11px] text-zinc-500 break-all line-clamp-1">{item.title}</div>}
                          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                            <Badge>{item.indexer}</Badge>
                            {item.resolution && <Badge tone={item.resolution === '4K' ? 'amber' : 'ivory'}>{item.resolution}</Badge>}
                            {item.tags.map((tag) => <Badge key={tag} className="text-zinc-400">{tag}</Badge>)}
                            <span className="text-zinc-500 ml-1">{formatTimeAgo(item.publishTimestamp || null)}</span>
                          </div>
                        </div>

                        <div className="flex flex-wrap sm:flex-nowrap items-center justify-between lg:justify-end gap-4 shrink-0">
                          <div className="flex items-center gap-3 text-xs tabular-nums">
                            <div className="text-right">
                              <div className={item.exceedsLimit ? 'text-rose-400 font-medium' : 'text-zinc-200'}>{item.sizeBytes > 0 ? formatBytes(item.sizeBytes) : '未知体积'}</div>
                              {item.exceedsLimit && <div className="text-[10px] text-rose-400">超配额 · 建议追剧模式</div>}
                            </div>
                            <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-white/[0.04] text-xs">
                              <span className={`w-1.5 h-1.5 rounded-full ${item.seeders >= 10 ? 'bg-emerald-400' : item.seeders > 0 ? 'bg-amber-400' : 'bg-zinc-600'}`} />
                              <span className="text-zinc-200">{item.seeders}</span><span className="text-zinc-500">做种</span>
                            </div>
                          </div>
                          <div className="flex items-center gap-2">
                            {isPushed ? (
                              <button type="button" onClick={onGoLibrary} className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-emerald-500/15 border border-emerald-400/30 text-emerald-300 text-xs font-medium"><Check className="w-3.5 h-3.5" />已加入 · 查看</button>
                            ) : !hasDownload ? (
                              <div className="flex items-center gap-1.5">
                                <span title={item.unavailableReason || '索引站未提供下载链接'} className="px-3 py-1.5 rounded-full bg-white/[0.04] text-zinc-500 text-xs">无种子直链</span>
                                {safeInfo && <a href={safeInfo} target="_blank" rel="noopener noreferrer" className="btn-ghost px-3 py-1.5 text-xs">原站页 <ExternalLink className="w-3 h-3" /></a>}
                              </div>
                            ) : (
                              <>
                                <button type="button" disabled={isPushing} onClick={() => void handlePushItem(item, false)} title={item.seeders === 0 ? '做种数为 0，仍可尝试下载' : '加入影院并开启边下边播'} className="btn-ivory px-4 py-1.5 text-xs"><Download className="w-3.5 h-3.5" />{isPushing ? '推送中...' : '边下边播'}</button>
                                <button type="button" disabled={isPushing} onClick={() => void handlePushItem(item, true)} title="整季合集：仅先下前几集，看到 70% 自动预载下集" className="btn-ghost px-3 py-1.5 text-xs text-amber-200 hover:border-amber-400/40"><Repeat className="w-3.5 h-3.5 text-amber-400" />追剧模式</button>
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
          )}
        </div>
      ) : (
        <HubRssPanel mode={subTab} config={config} prowlarrExternalUrl={prowlarrExternalUrl} subs={subs} loadingSubs={loadingSubs}
          pushingIds={pushingIds} pushedIds={pushedIds} onReloadConfig={loadConfig} onReloadSubs={loadSubs} onDownloaded={onDownloaded} onPushItem={handlePushItem} />
      )}
    </div>
  );
};

export default HubPage;
