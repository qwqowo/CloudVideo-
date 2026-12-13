import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Play, Pause, Trash2, Pin, CheckCircle2, Film, FileText, X, Repeat, Star,
  Sparkles, ChevronDown, ChevronUp, Download, Zap, Users,
} from 'lucide-react';
import type { TmdbMediaCredits, TmdbMeta, TorrentFileItem, TorrentSummary } from '../types';
import { apiFetch, formatBytes, formatCountdown, isTorrentPaused, parseEpisodeLabel, parseMediaTitle } from '../lib/api';
import { useTorrentActions } from '../hooks/useLiveLibrary';
import { Modal, useToast } from './ui';

const CREDITS_CACHE = new Map<string, TmdbMediaCredits | null>();

export const MediaThumb = memo<{
  hash: string; fileIndex?: number; existsOnDisk?: boolean; title?: string;
  progress: number; tmdbBackdrop?: string; compact?: boolean; hoverCycling?: boolean; vignette?: boolean;
}>(({ hash, fileIndex, existsOnDisk, title, progress, tmdbBackdrop, compact = false, hoverCycling = false, vignette = false }) => {
  const [slot, setSlot] = useState<0 | 1 | 2>(0);
  const [hovering, setHovering] = useState(false);
  const [failed, setFailed] = useState({ tmdb: false, frame: false });
  const [loaded, setLoaded] = useState(false);
  const imgRef = useRef<HTMLImageElement>(null);

  const frameUrl = useCallback(
    (s: number) => (existsOnDisk && fileIndex !== undefined ? `/api/stream/${encodeURIComponent(hash)}/${fileIndex}/thumb?slot=${s}` : ''),
    [existsOnDisk, fileIndex, hash]
  );

  useEffect(() => { setFailed({ tmdb: false, frame: false }); }, [hash, fileIndex, tmdbBackdrop]);

  useEffect(() => {
    if (!hoverCycling || !hovering || !existsOnDisk || fileIndex === undefined) { setSlot(0); return; }
    [1, 2].forEach((s) => { new Image().src = frameUrl(s); });
    const id = window.setInterval(() => setSlot((p) => ((p + 1) % 3) as 0 | 1 | 2), 1100);
    return () => window.clearInterval(id);
  }, [hoverCycling, hovering, existsOnDisk, fileIndex, frameUrl]);

  const currentFrame = frameUrl(slot);
  const activeSrc = hovering && hoverCycling && currentFrame && !failed.frame ? currentFrame
    : tmdbBackdrop && !failed.tmdb ? tmdbBackdrop
    : !failed.frame ? currentFrame : '';

  useEffect(() => {
    setLoaded(Boolean(activeSrc && imgRef.current?.complete && imgRef.current.naturalWidth > 0));
  }, [activeSrc]);

  return (
    <div onMouseEnter={() => setHovering(true)} onMouseLeave={() => setHovering(false)} className="keep-dark relative w-full h-full bg-[#111114] overflow-hidden select-none">
      <div className={`absolute inset-0 flex flex-col items-center justify-center p-3 text-center transition-opacity duration-300 ${loaded && activeSrc ? 'opacity-0' : 'opacity-100'}`}>
        <Film className={`${compact ? 'w-4 h-4' : 'w-6 h-6 mb-1.5'} text-zinc-600`} />
        {!compact && <div className="text-xs text-zinc-400 line-clamp-1 max-w-[82%] font-medium">{title || '正在准备画面'}</div>}
        {!compact && progress < 1 && <div className="text-[11px] text-zinc-500 mt-0.5 font-mono-num">{Math.round(progress * 100)}%</div>}
      </div>
      {activeSrc && (
        <img
          ref={imgRef} src={activeSrc} alt={title || ''} loading="lazy" decoding="async" onLoad={() => setLoaded(true)}
          onError={() => setFailed((f) => (activeSrc === tmdbBackdrop ? { ...f, tmdb: true } : { ...f, frame: true }))}
          className={`w-full h-full object-cover transition-transform duration-500 ease-out group-hover:scale-[1.03] ${loaded ? 'opacity-100' : 'opacity-0'}`}
        />
      )}
      {hoverCycling && hovering && existsOnDisk && !failed.frame && (
        <div className="absolute bottom-2.5 left-1/2 -translate-x-1/2 z-10 flex items-center gap-1 px-2 py-1 bg-black/70">
          {[0, 1, 2].map((i) => <span key={i} className={`h-0.5 transition-all ${slot === i ? 'w-3 bg-white' : 'w-1 bg-white/40'}`} />)}
        </div>
      )}
      {vignette && <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/55 via-transparent to-black/10" />}
    </div>
  );
});

export const DetailModal: React.FC<{
  torrent: TorrentSummary | null; onClose: () => void; onRefresh: () => void;
  onPlay: (hash: string, fileIndex: number, title: string) => void;
}> = ({ torrent, onClose, onRefresh, onPlay }) => {
  const { toast, confirm } = useToast();
  const { pauseResume, toggleSequential, toggleBinge, deleteTorrent } = useTorrentActions(onRefresh);

  const [files, setFiles] = useState<TorrentFileItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [credits, setCredits] = useState<TmdbMediaCredits | null>(null);
  const [showOther, setShowOther] = useState(false);
  const [tmdb, setTmdb] = useState({ open: false, q: '', busy: false, results: [] as TmdbMeta[] });
  const [artStage, setArtStage] = useState<0 | 1 | 2>(0);
  const loadedHashRef = useRef('');

  const hash = torrent?.hash ?? null;
  const parsed = useMemo(() => (torrent ? parseMediaTitle(torrent.name) : null), [torrent]);
  const title = torrent?.tmdb?.title || parsed?.title || torrent?.name || '';

  const loadFiles = useCallback(async (h: string, signal?: AbortSignal, silent = false) => {
    if (!silent && loadedHashRef.current !== h) setLoading(true);
    try {
      const res = await apiFetch<{ files: TorrentFileItem[] }>(`/api/torrents/${encodeURIComponent(h)}/files`, { signal });
      loadedHashRef.current = h;
      setFiles(res.files);
    } catch (err) {
      if (!(err instanceof DOMException && err.name === 'AbortError') && !silent) {
        toast.err(err instanceof Error ? err.message : '加载剧集列表失败');
      }
    } finally { setLoading(false); }
  }, [toast]);

  useEffect(() => {
    if (!hash) {
      loadedHashRef.current = ''; setFiles([]); setCredits(null);
      setTmdb((t) => ({ ...t, open: false })); setShowOther(false); setArtStage(0);
      return;
    }
    const ctrl = new AbortController();
    setArtStage(0);
    void loadFiles(hash, ctrl.signal, false);

    const cKey = torrent?.tmdb ? `tmdb:${torrent.tmdb.mediaType}:${torrent.tmdb.tmdbId}` : `hash:${hash}`;
    if (CREDITS_CACHE.has(cKey)) setCredits(CREDITS_CACHE.get(cKey) ?? null);
    else {
      setCredits(null);
      void apiFetch<{ credits: TmdbMediaCredits | null }>(`/api/torrents/${encodeURIComponent(hash)}/credits`, { signal: ctrl.signal })
        .then((r) => { if (CREDITS_CACHE.size >= 100) CREDITS_CACHE.clear(); CREDITS_CACHE.set(cKey, r.credits); setCredits(r.credits); })
        .catch(() => {});
    }
    const id = window.setInterval(() => { if (!document.hidden) void loadFiles(hash, ctrl.signal, true); }, 5000);
    return () => { ctrl.abort(); window.clearInterval(id); };
  }, [hash, torrent?.tmdb?.tmdbId, torrent?.tmdb?.mediaType, loadFiles]);

  const videoFiles = useMemo(
    () => [...files].filter((f) => f.isVideo).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })),
    [files]
  );
  const otherFiles = useMemo(() => files.filter((f) => !f.isVideo), [files]);

  if (!torrent || !hash) return null;

  const mutate = async (url: string, init: RequestInit, okMsg?: string, reloadFiles = true) => {
    try {
      const res = await apiFetch<Record<string, unknown>>(url, init);
      if (okMsg) toast.ok(okMsg);
      if (reloadFiles) await loadFiles(hash, undefined, true);
      onRefresh();
      return res;
    } catch (err) { toast.err(err instanceof Error ? err.message : '操作失败'); return null; }
  };

  const setPrio = (fileIndices: number[], priority: 0 | 1, msg?: string) =>
    mutate(`/api/torrents/${encodeURIComponent(hash)}/files/priority`, { method: 'POST', body: JSON.stringify({ fileIndices, priority }) }, msg);

  const unloadFile = async (f: TorrentFileItem) => {
    if (!(await confirm({ title: '卸载该集释放硬盘空间？', description: f.name.split(/[\\/]/).pop() || f.name, confirmLabel: '确认卸载', danger: true }))) return;
    const res = await mutate(`/api/media/${encodeURIComponent(hash)}/${f.index}`, { method: 'DELETE' }, undefined, false);
    if (!res) return;
    toast.ok(`已释放 ${formatBytes(Number(res.freedBytes) || 0)}`);
    if (res.deletedTorrent) onClose();
    else await loadFiles(hash, undefined, true);
  };

  const searchTmdb = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!tmdb.q.trim()) return;
    setTmdb((s) => ({ ...s, busy: true }));
    try {
      const res = await apiFetch<{ results: TmdbMeta[] }>(`/api/tmdb/search?q=${encodeURIComponent(tmdb.q.trim())}`);
      setTmdb((s) => ({ ...s, results: res.results }));
    } catch (err) { toast.err(err instanceof Error ? err.message : '海报搜索失败'); }
    finally { setTmdb((s) => ({ ...s, busy: false })); }
  };

  const localThumb = torrent.primaryVideo?.existsOnDisk ? `/api/stream/${encodeURIComponent(hash)}/${torrent.primaryVideo.index}/thumb?slot=0` : '';
  const preferredArt = torrent.tmdb?.posterUrl || torrent.tmdb?.backdropUrl || localThumb;
  const isPortraitArt = Boolean(torrent.tmdb?.posterUrl && artStage === 0);
  const artSrc = artStage === 0 ? preferredArt : artStage === 1 && preferredArt !== localThumb ? localThumb : '';
  const paused = isTorrentPaused(torrent.state);
  const year = torrent.tmdb?.year || parsed?.year;

  return (
    <Modal open onClose={onClose} maxWidth="3xl" bareHeader>
      <div className="p-5 sm:p-6 border-b border-hairline bg-[var(--bg-elevated)] shrink-0">
        <div className="flex items-start gap-4 sm:gap-5">
          {artSrc && (
            <div className={`keep-dark hidden sm:block shrink-0 overflow-hidden border border-hairline radius-theme bg-[#111114] ${isPortraitArt ? 'w-24 aspect-[2/3]' : 'w-40 aspect-video'}`}>
              <img src={artSrc} alt={title} onError={() => setArtStage((s) => (s < 2 ? ((s + 1) as 1 | 2) : 2))} className="w-full h-full object-cover" />
            </div>
          )}

          <div className="min-w-0 flex-1">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap text-xs text-ink-2 font-mono-num">
                  {torrent.tmdb && torrent.tmdb.rating > 0 && (
                    <span className="inline-flex items-center gap-1 text-ink font-medium">
                      <Star className="w-3 h-3 fill-current text-[var(--warn)]" />{torrent.tmdb.rating.toFixed(1)}
                    </span>
                  )}
                  {year && <span>{year}</span>}
                  {parsed?.resolution && <span>· {parsed.resolution}</span>}
                  <span className="text-ink-3">· 已占 {formatBytes(torrent.size)}{torrent.totalSize > torrent.size ? ` / 整包 ${formatBytes(torrent.totalSize)}` : ''}</span>
                </div>
                <h2 className="font-display text-xl sm:text-2xl font-semibold tracking-tight text-ink mt-1.5 leading-snug">{title}</h2>
              </div>
              <button type="button" aria-label="关闭详情" onClick={onClose} className="icon-btn w-8 h-8 -mr-1 -mt-1 shrink-0"><X className="w-4 h-4" /></button>
            </div>

            {torrent.tmdb?.overview && <p className="text-xs text-ink-2 mt-2 line-clamp-3 leading-relaxed">{torrent.tmdb.overview}</p>}
            {credits && (credits.genres.length > 0 || credits.directors.length > 0 || credits.runtimeMin > 0) && (
              <div className="flex items-center gap-2 flex-wrap mt-2.5 text-[11px] text-ink-3">
                {credits.genres.length > 0 && <span>{credits.genres.join(' / ')}</span>}
                {credits.runtimeMin > 0 && <span className="font-mono-num">· {credits.runtimeMin} 分钟</span>}
                {credits.directors.length > 0 && <span>· 导演：{credits.directors.join(' / ')}</span>}
              </div>
            )}
            <div className="text-[11px] font-mono text-ink-3 mt-1.5 truncate" title={torrent.name}>{torrent.name}</div>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap pt-4 mt-4 border-t border-hairline">
          {torrent.primaryVideo?.existsOnDisk && (
            <button type="button" onClick={() => { onClose(); onPlay(hash, torrent.primaryVideo!.index, title); }} className="btn-primary px-4 py-2 text-xs">
              <Play className="w-3.5 h-3.5 fill-current" /> 立即播放
            </button>
          )}
          <button
            type="button"
            onClick={async () => { if (await toggleBinge(torrent)) void loadFiles(hash, undefined, true); }}
            className={`btn-ghost px-3.5 py-2 text-xs ${torrent.bingeMode ? 'border-[var(--signal)] bg-[var(--accent-subtle)] text-ink font-medium' : ''}`}
          >
            <Repeat className="w-3.5 h-3.5" /> 追剧托管：{torrent.bingeMode ? '开' : '关'}
          </button>
          <button
            type="button"
            onClick={() => void toggleSequential(torrent)}
            className={`btn-ghost px-3.5 py-2 text-xs ${torrent.sequential ? 'border-[var(--border-strong)] bg-[var(--surface-2)] text-ink' : 'text-ink-2'}`}
          >
            <Zap className="w-3.5 h-3.5" /> 边下边播
          </button>
          <button type="button" onClick={() => void pauseResume(torrent)} className="btn-ghost px-3.5 py-2 text-xs">
            {paused ? <Play className="w-3.5 h-3.5" /> : <Pause className="w-3.5 h-3.5" />} {paused ? '继续下载' : '暂停'}
          </button>
          <button type="button" onClick={() => setTmdb((s) => ({ open: !s.open, q: title, busy: false, results: [] }))} className="btn-ghost px-3.5 py-2 text-xs">
            <Sparkles className="w-3.5 h-3.5 text-ink-2" /> 匹配海报
          </button>
          <button
            type="button"
            onClick={async () => { if (await deleteTorrent(torrent)) onClose(); }}
            className="btn-ghost px-3.5 py-2 text-xs ml-auto text-[var(--danger)] hover:border-[var(--danger)]"
          >
            <Trash2 className="w-3.5 h-3.5" /> 卸载释放空间
          </button>
        </div>
      </div>

      {tmdb.open && (
        <div className="px-5 sm:px-6 py-4 border-b border-hairline bg-[var(--surface)] space-y-3 shrink-0">
          <form onSubmit={searchTmdb} className="flex items-center gap-2">
            <input type="text" value={tmdb.q} onChange={(e) => setTmdb((s) => ({ ...s, q: e.target.value }))} placeholder="输入中/英文片名搜索 TMDB 海报与简介..." className="cv-input flex-1 px-3.5 py-2 text-xs" />
            <button type="submit" disabled={tmdb.busy} className="btn-primary px-4 py-2 text-xs">{tmdb.busy ? '搜索中...' : '搜索'}</button>
            {torrent.tmdb && (
              <button type="button" onClick={() => void mutate(`/api/torrents/${encodeURIComponent(hash)}/tmdb`, { method: 'POST', body: JSON.stringify({ clear: true }) }, '已恢复本地抽帧封面', false).then(() => setTmdb((s) => ({ ...s, open: false })))} className="btn-ghost px-3 py-2 text-xs text-[var(--danger)]">
                恢复默认
              </button>
            )}
          </form>
          {tmdb.results.length > 0 && (
            <div className="max-h-48 overflow-y-auto divide-y divide-[var(--border)] border border-hairline bg-[var(--bg-elevated)] radius-theme">
              {tmdb.results.map((c) => (
                <button key={`${c.mediaType}-${c.tmdbId}`} type="button" onClick={() => void mutate(`/api/torrents/${encodeURIComponent(hash)}/tmdb`, { method: 'POST', body: JSON.stringify({ candidate: c }) }, `已匹配海报：${c.title}`, false).then(() => setTmdb((s) => ({ ...s, open: false })))} className="w-full text-left p-2.5 flex items-center gap-3 hover:bg-[var(--surface-2)] transition">
                  {c.posterUrl && <div className="keep-dark w-8 h-12 overflow-hidden shrink-0 radius-theme bg-[#111]"><img src={c.posterUrl} alt="" className="w-full h-full object-cover" /></div>}
                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-medium text-ink truncate">{c.title} <span className="text-ink-3 font-mono-num">({c.year || '--'})</span></div>
                    <div className="text-[11px] text-ink-2 truncate mt-0.5">{c.overview}</div>
                  </div>
                  <span className="text-xs text-ink-2 shrink-0 font-mono-num">★ {c.rating}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      <div className="flex-1 overflow-y-auto p-5 sm:p-6 space-y-6 bg-[var(--bg-elevated)]">
        {credits && credits.cast.length > 0 && (
          <div className="space-y-3 pb-5 border-b border-hairline">
            <div className="flex items-center gap-1.5 text-xs font-medium text-ink-2"><Users className="w-3.5 h-3.5 text-ink-3" /> 演职员表</div>
            <div className="flex items-start gap-3.5 overflow-x-auto no-scrollbar pb-1">
              {credits.cast.map((a) => (
                <div key={a.id} className="w-16 shrink-0 text-center space-y-1">
                  <div className="w-14 h-14 mx-auto rounded-full overflow-hidden bg-[var(--surface-2)] border border-hairline flex items-center justify-center">
                    {a.profileUrl ? <img src={a.profileUrl} alt={a.name} loading="lazy" className="w-full h-full object-cover" /> : <span className="text-xs text-ink-3">{a.name.slice(0, 1)}</span>}
                  </div>
                  <div className="text-[11px] text-ink truncate" title={a.name}>{a.name}</div>
                  {a.character && <div className="text-[10px] text-ink-3 truncate" title={a.character}>{a.character}</div>}
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="text-xs font-medium text-ink">
              剧集与视频文件 <span className="text-ink-3 font-mono-num">({videoFiles.length})</span>
              {loading && <span className="text-ink-3 ml-2 font-normal">加载中...</span>}
            </div>
            {videoFiles.length > 1 && (
              <div className="flex items-center gap-2 text-xs">
                <button type="button" onClick={() => void setPrio(videoFiles.map((v) => v.index), 1, '已勾选全部视频')} className="text-ink-2 hover:text-ink transition">全选下载</button>
                <span className="text-ink-3">·</span>
                <button type="button" onClick={() => void setPrio(videoFiles.map((v) => v.index), 0, '已取消全部下载')} className="text-ink-3 hover:text-ink transition">全部跳过</button>
              </div>
            )}
          </div>

          {files.length === 0 ? (
            <div className="py-12 text-center text-xs text-ink-3">{loading ? '正在加载剧集列表...' : '正在等待种子元数据解析...'}</div>
          ) : (
            <div className="divide-y divide-[var(--border)] border-t border-b border-hairline">
              {videoFiles.map((f, idx) => {
                const ep = parseEpisodeLabel(f.name, idx);
                const dlPct = Math.round(f.progress * 1000) / 10;
                const watchPct = Math.round((f.media?.progress ?? 0) * 100);
                const isPinned = Boolean(f.media?.pinned);
                const sched = f.media?.deleteAfterAt ?? null;
                const selected = f.priority > 0;
                return (
                  <div key={f.index} className={`cv-auto py-3 flex items-center justify-between gap-3 transition ${selected ? '' : 'opacity-55'}`}>
                    <div className="flex items-center gap-3 min-w-0 flex-1">
                      <button
                        type="button" disabled={!f.existsOnDisk} aria-label={f.existsOnDisk ? `播放 ${ep.code}` : ep.code}
                        onClick={() => { onClose(); onPlay(hash, f.index, title); }}
                        className={`keep-dark relative w-24 aspect-video radius-theme overflow-hidden shrink-0 border border-hairline ${f.existsOnDisk ? 'cursor-pointer group' : 'opacity-50 cursor-default'}`}
                      >
                        <MediaThumb hash={hash} fileIndex={f.index} existsOnDisk={f.existsOnDisk} progress={f.progress} compact />
                        {f.existsOnDisk && <div className="absolute inset-0 flex items-center justify-center bg-black/30 opacity-0 group-hover:opacity-100 transition"><Play className="w-4 h-4 fill-white text-white" /></div>}
                      </button>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-[11px] font-mono-num text-ink-3">{ep.code}</span>
                          <span className={`text-xs font-medium truncate ${selected ? 'text-ink' : 'text-ink-3 line-through'}`} title={f.name}>{ep.title}</span>
                          {f.media?.watchedAt && <span className="inline-flex items-center gap-0.5 text-[11px] text-[var(--ok)]"><CheckCircle2 className="w-3 h-3" /> 已看</span>}
                          {isPinned && <span className="text-[11px] text-[var(--warn)]">已锁定</span>}
                          {sched && !isPinned && !f.media?.removedFile && (
                            <button type="button" onClick={() => void mutate(`/api/media/${encodeURIComponent(hash)}/${f.index}/cancel-delete`, { method: 'POST' }, '已取消定时清理')} className="text-[11px] text-[var(--danger)] hover:underline underline-offset-2">
                              {formatCountdown(sched)} · 撤销
                            </button>
                          )}
                        </div>
                        <div className="mt-1 flex items-center gap-2 text-[11px] text-ink-3 font-mono-num flex-wrap">
                          <span>{formatBytes(f.size)}</span>
                          <span>·</span>
                          {selected ? <span className={dlPct >= 100 ? 'text-[var(--ok)]' : 'text-[var(--warn)]'}>{dlPct >= 100 ? '已就绪' : `下载 ${dlPct.toFixed(1)}%`}</span> : <span>未下载</span>}
                          {watchPct > 0 && <span>· 看到 {watchPct}%</span>}
                          {f.media?.removedFile && <span>· 已卸载</span>}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      {f.existsOnDisk ? (
                        <button type="button" onClick={() => { onClose(); onPlay(hash, f.index, title); }} className="btn-primary px-3 py-1.5 text-xs"><Play className="w-3 h-3 fill-current" /> 播放</button>
                      ) : (
                        <button type="button" onClick={() => void setPrio([f.index], selected ? 0 : 1)} className={`btn-ghost px-3 py-1.5 text-xs ${selected ? 'border-[var(--warn)] text-[var(--warn)]' : ''}`}>
                          <Download className="w-3 h-3" /> {selected ? '跳过' : '下载'}
                        </button>
                      )}
                      <button
                        type="button" aria-label={isPinned ? '解除锁定' : '锁定'} aria-pressed={isPinned}
                        onClick={() => void mutate(`/api/media/${encodeURIComponent(hash)}/${f.index}/pin`, { method: 'POST', body: JSON.stringify({ pinned: !isPinned, relativePath: f.name, sizeBytes: f.size }) }, !isPinned ? '已锁定，自动清理将跳过' : '已取消锁定')}
                        title={isPinned ? '解除锁定' : '锁定防止自动卸载'}
                        className={`w-8 h-8 flex items-center justify-center border transition radius-theme ${isPinned ? 'border-[var(--warn)] text-[var(--warn)] bg-[var(--surface-2)]' : 'border-hairline text-ink-3 hover:text-ink hover:border-[var(--border-strong)]'}`}
                      >
                        <Pin className="w-3.5 h-3.5" />
                      </button>
                      {f.existsOnDisk && (
                        <button type="button" aria-label="卸载本集" onClick={() => void unloadFile(f)} title="卸载本集释放空间" className="w-8 h-8 flex items-center justify-center border border-hairline text-ink-3 hover:text-[var(--danger)] hover:border-[var(--danger)] transition radius-theme">
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {otherFiles.length > 0 && (
          <div className="pt-2">
            <button type="button" onClick={() => setShowOther((v) => !v)} className="flex items-center gap-1.5 text-xs text-ink-3 hover:text-ink transition">
              <FileText className="w-3.5 h-3.5" /> 其他附属文件 ({otherFiles.length}) {showOther ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            </button>
            {showOther && (
              <div className="mt-2.5 divide-y divide-[var(--border)] border border-hairline bg-[var(--surface)] radius-theme">
                {otherFiles.map((f) => (
                  <div key={f.index} className="px-3 py-2 flex items-center justify-between gap-3 text-xs">
                    <label className="flex items-center gap-2.5 min-w-0 cursor-pointer">
                      <input type="checkbox" checked={f.priority > 0} onChange={() => void setPrio([f.index], f.priority > 0 ? 0 : 1)} className="accent-[var(--signal)]" />
                      <span className="text-ink-2 truncate">{f.name.split(/[\\/]/).pop()}</span>
                    </label>
                    <span className="text-[11px] text-ink-3 font-mono-num shrink-0">{formatBytes(f.size)}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
};
