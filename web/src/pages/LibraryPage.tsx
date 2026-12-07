import React, { memo, useCallback, useEffect, useMemo, useState } from 'react';
import {
  Play, Clock, AlertTriangle, Film, Plus, Search, LayoutGrid, List, X, Repeat, Star,
  Compass, Info, History, Clapperboard, Tv, Sparkles,
} from 'lucide-react';
import type { MediaCategory, TorrentsResponse, TorrentSummary, WatchHistoryRecord } from '../types';
import { apiFetch, formatBytes, formatCountdown, formatDuration, formatSpeed, parseMediaTitle, translateTorrentState } from '../lib/api';
import { DetailModal, MediaThumb } from '../components/DetailModal';
import { EmptyState, SegmentedControl, Skeleton, useToast } from '../components/ui';

type CategoryTab = 'all' | MediaCategory | 'history';
type FilterMode = 'all' | 'playable' | 'downloading' | 'scheduled';

const cardKeyHandler = (fn: () => void) => (e: React.KeyboardEvent) => {
  if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fn(); }
};

const PosterCard = memo<{ t: TorrentSummary; onOpen: (h: string) => void; onPlay: (h: string, i: number, n: string) => void }>(
  ({ t, onOpen, onPlay }) => {
    const parsed = parseMediaTitle(t.name);
    const title = t.tmdb?.title || parsed.title;
    const year = t.tmdb?.year || parsed.year;
    const pct = Math.min(100, Math.round(t.progress * 1000) / 10);
    const st = translateTorrentState(t.state);
    return (
      <div role="button" tabIndex={0} onClick={() => onOpen(t.hash)} onKeyDown={cardKeyHandler(() => onOpen(t.hash))} className="cinema-card group rounded-2xl overflow-hidden cursor-pointer flex flex-col text-left">
        <div className="relative aspect-video w-full overflow-hidden">
          <MediaThumb hash={t.hash} fileIndex={t.primaryVideo?.index} existsOnDisk={t.primaryVideo?.existsOnDisk} title={title} progress={t.progress} tmdbBackdrop={t.tmdb?.backdropUrl || t.tmdb?.posterUrl} hoverCycling />
          <div className="absolute top-2.5 left-2.5 flex items-center gap-1.5">
            {pct < 100 && <span className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] border bg-zinc-950/85 ${st.badge}`}><span className={`w-1.5 h-1.5 rounded-full ${st.dot}`} />{t.dlSpeed > 0 ? `${pct.toFixed(0)}% · ${formatSpeed(t.dlSpeed)}` : st.label}</span>}
            {t.bingeMode && <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] bg-zinc-950/85 border border-amber-400/35 text-amber-200"><Repeat className="w-2.5 h-2.5" /> 追剧</span>}
          </div>
          <div className="absolute top-2.5 right-2.5 flex items-center gap-1.5">
            {t.tmdb && t.tmdb.rating > 0 && <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-zinc-950/85 border border-white/10 text-amber-300 tabular-nums"><Star className="w-2.5 h-2.5 fill-amber-400 text-amber-400" />{t.tmdb.rating.toFixed(1)}</span>}
            {parsed.resolution && <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-zinc-950/85 border border-white/10 text-zinc-100">{parsed.resolution}</span>}
          </div>
          {t.primaryVideo?.existsOnDisk && (
            <div className="absolute inset-0 flex items-center justify-center opacity-0 group-hover:opacity-100 transition duration-200 bg-black/25">
              <button type="button" aria-label={`播放 ${title}`} onClick={(e) => { e.stopPropagation(); onPlay(t.hash, t.primaryVideo!.index, title); }} className="w-12 h-12 rounded-full bg-[#F5F5F7] text-zinc-950 flex items-center justify-center shadow-[0_8px_30px_rgba(0,0,0,0.65)] hover:scale-105 transition">
                <Play className="w-5 h-5 fill-current ml-0.5" />
              </button>
            </div>
          )}
          {t.nextDeleteAt && <div className="absolute bottom-2.5 left-2.5 inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] bg-zinc-950/90 border border-rose-400/40 text-rose-200"><Clock className="w-2.5 h-2.5" /> {formatCountdown(t.nextDeleteAt)}</div>}
          {(pct < 100 || t.watchProgress > 0.01) && (
            <div className="absolute bottom-0 inset-x-0 h-[3px] bg-white/15">
              <div className={`h-full transition-all ${pct < 100 ? 'bg-amber-400' : 'bg-[#F5F5F7]'}`} style={{ width: `${pct < 100 ? pct : Math.round(t.watchProgress * 100)}%` }} />
            </div>
          )}
        </div>
        <div className="px-4 py-3 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <h3 className="text-sm font-medium text-zinc-100 truncate group-hover:text-white transition" title={t.name}>{title}</h3>
            <div className="mt-1 flex items-center gap-1.5 text-xs text-zinc-400 tabular-nums">
              {year && <><span>{year}</span><span className="text-zinc-600">·</span></>}
              <span>{formatBytes(t.size)}</span>
              {t.videoCount > 1 && <><span className="text-zinc-600">·</span><span>{t.videoCount} 集</span></>}
              {t.watchedCount > 0 && <><span className="text-zinc-600">·</span><span className="text-emerald-400">已看 {t.watchedCount}</span></>}
            </div>
          </div>
          <span className="text-[11px] text-zinc-500 group-hover:text-zinc-200 shrink-0 transition">详情 →</span>
        </div>
      </div>
    );
  }
);

export const LibraryPage: React.FC<{
  data: TorrentsResponse | null; loading: boolean; onRefresh: () => void; onOpenAdd: () => void;
  onGoDiscover: (q?: string) => void; onPlay: (h: string, i: number, n: string) => void;
  initialDetailHash?: string | null; onClearInitialDetail?: () => void;
}> = ({ data, loading, onRefresh, onOpenAdd, onGoDiscover, onPlay, initialDetailHash, onClearInitialDetail }) => {
  const { toast } = useToast();
  const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid');
  const [categoryTab, setCategoryTab] = useState<CategoryTab>('all');
  const [filter, setFilter] = useState<FilterMode>('all');
  const [query, setQuery] = useState('');
  const [detailHash, setDetailHash] = useState<string | null>(null);
  const [history, setHistory] = useState<WatchHistoryRecord[]>([]);
  const [loadingHist, setLoadingHist] = useState(false);
  const [heroImgStage, setHeroImgStage] = useState<0 | 1 | 2>(0);

  useEffect(() => { if (initialDetailHash) { setDetailHash(initialDetailHash); onClearInitialDetail?.(); } }, [initialDetailHash, onClearInitialDetail]);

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

  const all = data?.torrents ?? [];
  const continuing = useMemo(() => all.filter((t) => t.playableCount > 0 && t.watchProgress > 0.01 && t.watchProgress < 0.95), [all]);
  const hero = useMemo(() => continuing[0] || all.find((t) => t.playableCount > 0 && (t.tmdb?.backdropUrl || t.primaryVideo?.existsOnDisk)) || all.find((t) => t.playableCount > 0) || all[0] || null, [all, continuing]);
  useEffect(() => { setHeroImgStage(0); }, [hero?.hash, hero?.tmdb?.backdropUrl]);
  const rail = useMemo(() => continuing.filter((t) => t.hash !== hero?.hash), [continuing, hero?.hash]);

  const counts = useMemo(() => {
    const c = { movie: 0, tv: 0, anime: 0 };
    for (const t of all) { const k = t.mediaCategory || (t.videoCount > 1 ? 'tv' : 'movie'); c[k === 'anime' ? 'anime' : k === 'tv' ? 'tv' : 'movie']++; }
    return c;
  }, [all]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return all.filter((t) => {
      if (categoryTab !== 'all' && categoryTab !== 'history' && (t.mediaCategory || (t.videoCount > 1 ? 'tv' : 'movie')) !== categoryTab) return false;
      if (q && !t.name.toLowerCase().includes(q) && !(t.tmdb?.title || '').toLowerCase().includes(q)) return false;
      return filter === 'playable' ? t.playableCount > 0 : filter === 'downloading' ? t.progress < 0.999 : filter === 'scheduled' ? t.nextDeleteAt !== null : true;
    });
  }, [all, categoryTab, filter, query]);

  const detailTorrent = useMemo(() => all.find((t) => t.hash === detailHash) ?? null, [all, detailHash]);
  const openDetail = useCallback((h: string) => setDetailHash(h), []);

  const delHist = async (id: number) => {
    try { await apiFetch(`/api/media/history/${id}`, { method: 'DELETE' }); setHistory((p) => p.filter((x) => x.id !== id)); toast.ok('已从观看历史移除'); }
    catch (e) { toast.err(e instanceof Error ? e.message : '移除历史记录失败'); }
  };

  if (loading && !data) {
    return <div className="space-y-6"><Skeleton className="h-[300px] w-full rounded-3xl" /><div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">{[0, 1, 2].map((i) => <Skeleton key={i} className="aspect-video w-full" />)}</div></div>;
  }

  const heroParsed = hero ? parseMediaTitle(hero.name) : null;
  const heroTitle = hero ? hero.tmdb?.title || heroParsed?.title || hero.name : '';
  const heroThumb = hero?.primaryVideo?.existsOnDisk ? `/api/stream/${encodeURIComponent(hero.hash)}/${hero.primaryVideo.index}/thumb?slot=1` : '';
  const heroBg = heroImgStage === 0 ? (hero?.tmdb?.backdropUrl || heroThumb) : heroImgStage === 1 && hero?.tmdb?.backdropUrl ? heroThumb : '';

  return (
    <div className="space-y-6">
      {data && !data.qbitConnected && (
        <div className="rounded-2xl border border-amber-400/25 bg-amber-500/10 p-4 flex items-start gap-3 text-xs">
          <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
          <div><div className="font-medium text-amber-200">下载引擎正在启动中</div><p className="text-amber-200/75 mt-0.5">容器刚启动时请稍等 5–10 秒，页面将自动重连。{data.qbitError ? `（${data.qbitError}）` : ''}</p></div>
        </div>
      )}

      {all.length === 0 && categoryTab !== 'history' ? (
        <div className="max-w-2xl mx-auto mt-6">
          <EmptyState
            icon={<Film className="w-6 h-6" />} title="今晚想看点什么？"
            description="直接在线搜索片源一键边下边播，或粘贴磁力链接。支持自动追更、原生直出，看完自动释放硬盘空间。"
            action={
              <>
                <button type="button" onClick={() => onGoDiscover()} className="btn-ivory px-6 py-2.5 text-sm"><Compass className="w-4 h-4" /> 去发现片源</button>
                <button type="button" onClick={onOpenAdd} className="btn-ghost px-5 py-2.5 text-sm"><Plus className="w-4 h-4" /> 粘贴磁力 / 上传种子</button>
                <button type="button" onClick={() => setCategoryTab('history')} className="btn-ghost px-5 py-2.5 text-sm"><History className="w-4 h-4" /> 观看历史</button>
              </>
            }
          />
        </div>
      ) : (
        <>
          {hero && !query.trim() && filter === 'all' && categoryTab === 'all' && (
            <section className="relative rounded-3xl overflow-hidden border border-white/[0.08] bg-[#101014] min-h-[260px] sm:min-h-[300px] flex items-end shadow-[0_28px_72px_-26px_rgba(0,0,0,0.95)]">
              {heroBg && <img src={heroBg} alt={heroTitle} onError={() => setHeroImgStage((s) => (s < 2 ? ((s + 1) as 1 | 2) : 2))} className="absolute inset-0 w-full h-full object-cover object-right opacity-80" />}
              <div className="absolute inset-0 bg-gradient-to-r from-[#070709] via-[#070709]/80 via-45% to-transparent" />
              <div className="absolute inset-0 bg-gradient-to-t from-[#070709]/95 via-transparent to-black/15" />
              <div className="relative z-10 p-6 sm:p-9 max-w-2xl space-y-3.5">
                <div className="flex items-center gap-2 flex-wrap text-xs">
                  <span className="px-2.5 py-0.5 rounded-full bg-white/15 border border-white/15 text-white font-medium">
                    {hero.watchProgress > 0.01 && hero.watchProgress < 0.95 ? `继续观看 · ${Math.round(hero.watchProgress * 100)}%` : hero.playableCount > 0 ? '片库精选' : '正在下载'}
                  </span>
                  {hero.tmdb && hero.tmdb.rating > 0 && <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-amber-400/15 border border-amber-400/30 text-amber-300 tabular-nums"><Star className="w-3 h-3 fill-amber-400 text-amber-400" />{hero.tmdb.rating.toFixed(1)}</span>}
                  {heroParsed?.resolution && <span className="px-2.5 py-0.5 rounded-full bg-white/10 text-zinc-100 font-medium">{heroParsed.resolution}</span>}
                  {(hero.tmdb?.year || heroParsed?.year) && <span className="text-zinc-300">{hero.tmdb?.year || heroParsed?.year}</span>}
                  <span className="text-zinc-400 tabular-nums">{formatBytes(hero.size)}{hero.videoCount > 1 ? ` · 共 ${hero.videoCount} 集` : ''}</span>
                </div>
                <h1 className="text-2xl sm:text-4xl font-semibold tracking-[-0.025em] text-white leading-tight">{heroTitle}</h1>
                {hero.tmdb?.overview && <p className="text-xs sm:text-sm text-zinc-300/90 line-clamp-2 leading-relaxed max-w-xl">{hero.tmdb.overview}</p>}
                <div className="flex items-center gap-3 pt-0.5 flex-wrap">
                  {hero.primaryVideo?.existsOnDisk && <button type="button" onClick={() => onPlay(hero.hash, hero.primaryVideo!.index, heroTitle)} className="btn-ivory px-6 py-2.5 text-sm shadow-[0_8px_28px_rgba(255,255,255,0.18)]"><Play className="w-4 h-4 fill-current" /> {hero.watchProgress > 0.01 ? '继续播放' : '立即播放'}</button>}
                  <button type="button" onClick={() => setDetailHash(hero.hash)} className="btn-ghost px-5 py-2.5 text-sm backdrop-blur-md"><Info className="w-4 h-4" /> {hero.videoCount > 1 ? '选集与详情' : '影片详情'}</button>
                </div>
              </div>
              {hero.watchProgress > 0.01 && hero.watchProgress < 0.95 && <div className="absolute bottom-0 inset-x-0 h-[3px] bg-white/10"><div className="h-full bg-[#F5F5F7]" style={{ width: `${Math.round(hero.watchProgress * 100)}%` }} /></div>}
            </section>
          )}

          {rail.length > 0 && !query.trim() && filter === 'all' && categoryTab === 'all' && (
            <section className="space-y-2.5">
              <div className="flex items-center justify-between"><h2 className="text-sm font-semibold text-white tracking-tight">继续观看</h2><span className="text-xs text-zinc-500 tabular-nums">{rail.length} 部待续</span></div>
              <div className="flex gap-3.5 overflow-x-auto pb-1 snap-x snap-mandatory">
                {rail.map((t) => {
                  const title = t.tmdb?.title || parseMediaTitle(t.name).title;
                  const wp = Math.round(t.watchProgress * 100);
                  return (
                    <button key={t.hash} type="button" onClick={() => (t.primaryVideo?.existsOnDisk ? onPlay(t.hash, t.primaryVideo.index, title) : setDetailHash(t.hash))} className="cinema-card group rounded-2xl overflow-hidden text-left shrink-0 w-[260px] sm:w-[290px] snap-start flex items-center gap-3 p-2">
                      <div className="relative w-28 aspect-video rounded-xl overflow-hidden shrink-0">
                        <MediaThumb hash={t.hash} fileIndex={t.primaryVideo?.index} existsOnDisk={t.primaryVideo?.existsOnDisk} title={title} progress={t.progress} tmdbBackdrop={t.tmdb?.backdropUrl || t.tmdb?.posterUrl} compact />
                        <div className="absolute inset-0 flex items-center justify-center bg-black/30 opacity-0 group-hover:opacity-100 transition"><Play className="w-4 h-4 fill-white text-white" /></div>
                        <div className="absolute bottom-0 inset-x-0 h-[3px] bg-white/20"><div className="h-full bg-[#F5F5F7]" style={{ width: `${wp}%` }} /></div>
                      </div>
                      <div className="min-w-0 flex-1 pr-1.5"><div className="text-xs font-medium text-white truncate">{title}</div><div className="text-[11px] text-zinc-400 mt-1 tabular-nums">已看 {wp}%</div></div>
                    </button>
                  );
                })}
              </div>
            </section>
          )}

          <section className="space-y-4">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
              <div className="flex items-center gap-2 flex-wrap">
                <SegmentedControl value={categoryTab} onChange={setCategoryTab} options={[{ id: 'all', label: '全部片库', count: all.length, icon: Film }, { id: 'movie', label: '电影', count: counts.movie, icon: Clapperboard }, { id: 'tv', label: '剧集', count: counts.tv, icon: Tv }, { id: 'anime', label: '动漫', count: counts.anime, icon: Sparkles }, { id: 'history', label: '观看历史', icon: History }]} />
                {categoryTab !== 'history' && (
                  <div className="flex items-center gap-1 flex-wrap">
                    {([['all', '全部'], ['playable', '可播'], ['downloading', '下载中'], ['scheduled', '待清理']] as const).map(([id, label]) => (
                      <button key={id} type="button" onClick={() => setFilter(id)} className={`px-2.5 py-1 rounded-full text-[11px] transition ${filter === id ? 'bg-white/15 text-white font-medium' : 'text-zinc-500 hover:text-zinc-200'}`}>{label}</button>
                    ))}
                  </div>
                )}
              </div>
              {categoryTab !== 'history' && (
                <div className="flex items-center gap-2">
                  <div className="relative flex-1 sm:w-52">
                    <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input type="text" aria-label="搜索片库" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="搜索片库..." className="w-full rounded-full bg-white/[0.04] border border-white/[0.08] pl-9 pr-8 py-1.5 text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-white/25" />
                    {query && <button type="button" aria-label="清空搜索" onClick={() => setQuery('')} className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-zinc-400 hover:text-white"><X className="w-3 h-3" /></button>}
                  </div>
                  <div className="flex items-center p-0.5 rounded-full bg-white/[0.04] border border-white/[0.075]">
                    <button type="button" aria-label="海报视图" aria-pressed={viewMode === 'grid'} onClick={() => setViewMode('grid')} className={`p-1.5 rounded-full transition ${viewMode === 'grid' ? 'bg-white text-zinc-950' : 'text-zinc-400 hover:text-white'}`}><LayoutGrid className="w-3.5 h-3.5" /></button>
                    <button type="button" aria-label="列表视图" aria-pressed={viewMode === 'list'} onClick={() => setViewMode('list')} className={`p-1.5 rounded-full transition ${viewMode === 'list' ? 'bg-white text-zinc-950' : 'text-zinc-400 hover:text-white'}`}><List className="w-3.5 h-3.5" /></button>
                  </div>
                </div>
              )}
            </div>

            {categoryTab === 'history' ? (
              loadingHist ? <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">{[0, 1, 2].map((i) => <Skeleton key={i} className="aspect-video w-full" />)}</div>
              : history.length === 0 ? <EmptyState icon={<History className="w-6 h-6" />} title="暂无观看历史" description="播放影片后会自动记录在这里，即便文件看完后被自动卸载也会保留你的观影足迹。" />
              : (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                  {history.map((h) => {
                    const wp = Math.min(100, Math.round(h.progress * 100));
                    const art = h.backdropUrl || h.posterUrl;
                    return (
                      <div key={h.id} className="cinema-card rounded-2xl overflow-hidden flex flex-col">
                        <div className="relative aspect-video w-full bg-[#0d0d12] overflow-hidden">
                          {art ? <img src={art} alt={h.title} loading="lazy" onError={(e) => { e.currentTarget.style.display = 'none'; }} className="w-full h-full object-cover opacity-85" /> : <div className="w-full h-full flex items-center justify-center"><Film className="w-7 h-7 text-zinc-700" /></div>}
                          <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/15 to-transparent" />
                          <div className="absolute top-2.5 left-2.5 flex items-center gap-1.5">
                            <span className={`px-2.5 py-0.5 rounded-full text-[10px] ${h.completed ? 'bg-zinc-950/85 text-emerald-300 border border-emerald-400/35' : 'bg-zinc-950/85 text-zinc-200'}`}>{h.completed ? '已看完' : `看到 ${wp}%`}</span>
                            {!h.stillInLibrary && <span className="px-2 py-0.5 rounded-full text-[10px] bg-zinc-950/85 text-zinc-400">已释放空间</span>}
                          </div>
                          <button type="button" aria-label="删除观看历史" onClick={() => void delHist(h.id)} className="absolute top-2.5 right-2.5 p-1.5 rounded-full bg-black/60 hover:bg-rose-500/90 text-zinc-300 hover:text-white transition"><X className="w-3.5 h-3.5" /></button>
                          <div className="absolute bottom-0 inset-x-0 h-[3px] bg-white/10"><div className={h.completed ? 'h-full bg-emerald-400' : 'h-full bg-white'} style={{ width: `${wp}%` }} /></div>
                        </div>
                        <div className="p-3.5 flex items-center justify-between gap-3">
                          <div className="min-w-0">
                            <div className="text-sm font-medium text-white truncate" title={h.title}>{h.title}</div>
                            <div className="text-[11px] text-zinc-400 mt-0.5 flex items-center gap-1.5 tabular-nums">
                              {h.year && <span>{h.year}</span>}
                              {h.durationSec > 0 && <>{h.year && <span>·</span>}<span>{formatDuration(h.positionSec)} / {formatDuration(h.durationSec)}</span></>}
                              <span>·</span><span>{new Date(h.watchedAt).toLocaleDateString()}</span>
                            </div>
                          </div>
                          {h.stillInLibrary
                            ? <button type="button" onClick={() => onPlay(h.torrentHash, h.fileIndex, h.title)} className="btn-ivory px-3.5 py-1.5 text-xs shrink-0"><Play className="w-3 h-3 fill-current" /> 重看</button>
                            : <button type="button" onClick={() => onGoDiscover(h.title)} className="btn-ghost px-3 py-1.5 text-xs shrink-0"><Compass className="w-3 h-3" /> 再搜</button>}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )
            ) : filtered.length === 0 ? (
              <div className="cinema-surface rounded-3xl p-12 text-center text-sm text-zinc-400">当前筛选下没有匹配的影片</div>
            ) : viewMode === 'grid' ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">{filtered.map((t) => <PosterCard key={t.hash} t={t} onOpen={openDetail} onPlay={onPlay} />)}</div>
            ) : (
              <div className="cinema-surface rounded-2xl divide-y divide-white/[0.06] overflow-hidden">
                {filtered.map((t) => {
                  const parsed = parseMediaTitle(t.name);
                  const title = t.tmdb?.title || parsed.title;
                  const pct = Math.min(100, Math.round(t.progress * 1000) / 10);
                  return (
                    <div key={t.hash} role="button" tabIndex={0} onClick={() => setDetailHash(t.hash)} onKeyDown={cardKeyHandler(() => setDetailHash(t.hash))} className="cv-auto p-3.5 flex items-center justify-between gap-4 hover:bg-white/[0.03] cursor-pointer transition">
                      <div className="flex items-center gap-3.5 min-w-0 flex-1">
                        <div className="w-24 aspect-video rounded-xl overflow-hidden shrink-0 border border-white/[0.08]">
                          <MediaThumb hash={t.hash} fileIndex={t.primaryVideo?.index} existsOnDisk={t.primaryVideo?.existsOnDisk} title={title} progress={t.progress} tmdbBackdrop={t.tmdb?.backdropUrl || t.tmdb?.posterUrl} compact />
                        </div>
                        <div className="min-w-0">
                          <div className="text-sm font-medium text-white truncate">{title}</div>
                          <div className="text-xs text-zinc-400 mt-0.5 flex items-center gap-2 flex-wrap tabular-nums">
                            <span>{formatBytes(t.size)}</span>
                            {parsed.resolution && <span>· {parsed.resolution}</span>}
                            {t.videoCount > 1 && <span>· {t.videoCount} 集</span>}
                            {pct < 100 && <span className="text-amber-300">· 下载 {pct.toFixed(0)}%</span>}
                            {t.nextDeleteAt && <span className="text-rose-300">· {formatCountdown(t.nextDeleteAt)}</span>}
                          </div>
                        </div>
                      </div>
                      {t.primaryVideo?.existsOnDisk && <button type="button" onClick={(e) => { e.stopPropagation(); onPlay(t.hash, t.primaryVideo!.index, title); }} className="btn-ivory px-3.5 py-1.5 text-xs shrink-0"><Play className="w-3 h-3 fill-current" /> 播放</button>}
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </>
      )}
      <DetailModal torrent={detailTorrent} onClose={() => setDetailHash(null)} onRefresh={onRefresh} onPlay={onPlay} />
    </div>
  );
};
