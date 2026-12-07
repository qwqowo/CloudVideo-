import React, { Suspense, lazy, memo, useCallback, useEffect, useMemo, useState } from 'react';
import {
  HardDrive, Gauge, RefreshCw, Trash2, Play, Pause, Zap, Repeat, ArrowDown,
  ArrowUp, History, SlidersHorizontal, Check, Sparkles,
} from 'lucide-react';
import type { CleanupLogRecord, TorrentsResponse, TorrentSummary } from '../types';
import { apiFetch, formatBytes, formatCountdown, formatSpeed, isTorrentPaused, parseMediaTitle, translateTorrentState } from '../lib/api';
import { useTorrentActions } from '../hooks/useLiveLibrary';
import { SegmentedControl, Skeleton, useToast } from '../components/ui';

const SpeedTestPage = lazy(() => import('./SpeedTestPage').then((m) => ({ default: m.SpeedTestPage })));

const REASONS: Record<string, string> = {
  watched_delay_expired: '看完到期自动卸载', watched_immediate: '看完立即卸载',
  storage_limit_lru: '超水位自动淘汰', manual_watched_cleanup: '一键清理已看',
  manual_unload: '手动单集卸载', manual_torrent_unload: '手动整包卸载', batch_manual_unload: '批量卸载',
};
const ICON_BTN = 'w-9 h-9 rounded-full border flex items-center justify-center transition';

const TaskRow = memo<{
  t: TorrentSummary; checked: boolean; onSelect: (h: string) => void; onDetail: (h: string) => void;
  onPlay: (h: string, i: number, n: string) => void; onPause: (t: TorrentSummary) => void;
  onSeq: (t: TorrentSummary) => void; onBinge: (t: TorrentSummary) => void; onDel: (t: TorrentSummary) => void;
}>(({ t, checked, onSelect, onDetail, onPlay, onPause, onSeq, onBinge, onDel }) => {
  const title = t.tmdb?.title || parseMediaTitle(t.name).title;
  const pct = Math.min(100, Math.round(t.progress * 1000) / 10);
  const st = translateTorrentState(t.state);
  const paused = isTorrentPaused(t.state);
  const activeDl = t.progress < 0.999;

  return (
    <div className={`cv-auto px-5 py-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4 transition ${checked ? 'bg-white/[0.045]' : activeDl ? 'bg-amber-500/[0.025] hover:bg-amber-500/[0.04]' : 'hover:bg-white/[0.02]'}`}>
      <div className="flex items-start gap-3.5 min-w-0 flex-1">
        <button type="button" role="checkbox" aria-checked={checked} aria-label={`选择 ${title}`} onClick={() => onSelect(t.hash)} className="p-2 -m-1.5 mt-0 flex items-center justify-center shrink-0">
          <span className={`w-4 h-4 rounded-md border flex items-center justify-center transition ${checked ? 'bg-white border-white text-zinc-950' : 'border-white/25 hover:border-white/60'}`}>{checked && <Check className="w-3 h-3 stroke-[3]" />}</span>
        </button>
        <div className="min-w-0 flex-1 space-y-2">
          <div className="flex items-center gap-2 flex-wrap">
            <button type="button" onClick={() => onDetail(t.hash)} className="text-sm font-medium text-white hover:underline truncate text-left" title={t.name}>{title}</button>
            <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] border ${st.badge}`}><span className={`w-1.5 h-1.5 rounded-full ${st.dot}`} />{st.label}</span>
            {t.nextDeleteAt && <span className="px-2 py-0.5 rounded-full text-[10px] bg-rose-500/15 text-rose-300 border border-rose-400/25">{formatCountdown(t.nextDeleteAt)}</span>}
          </div>
          <div className="flex items-center gap-3 text-xs text-zinc-400 tabular-nums flex-wrap">
            <span>{formatBytes(t.size)}{t.totalSize > t.size ? ` / ${formatBytes(t.totalSize)}` : ''}</span>
            <span>{pct.toFixed(1)}%</span>
            {t.dlSpeed > 0 && <span className="text-emerald-300 font-medium">↓ {formatSpeed(t.dlSpeed)}</span>}
            {t.upSpeed > 0 && <span className="text-zinc-500">↑ {formatSpeed(t.upSpeed)}</span>}
            <span className="text-zinc-500">连接 {t.numSeeds} 做种 / {t.numLeechs} 下载</span>
          </div>
          <div className="h-1.5 w-full max-w-md rounded-full bg-white/[0.06] overflow-hidden">
            <div className={`h-full rounded-full transition-all ${pct >= 100 ? 'bg-emerald-400' : 'bg-amber-400'}`} style={{ width: `${pct}%` }} />
          </div>
        </div>
      </div>

      <div className="flex items-center gap-1.5 shrink-0 pl-7 lg:pl-0 flex-wrap">
        {t.primaryVideo?.existsOnDisk && <button type="button" onClick={() => onPlay(t.hash, t.primaryVideo!.index, title)} className="btn-ivory px-3 py-1.5 text-xs"><Play className="w-3 h-3 fill-current" /> 播放</button>}
        <button type="button" onClick={() => onDetail(t.hash)} title="查看选集与文件详情" className="btn-ghost px-3 py-1.5 text-xs"><SlidersHorizontal className="w-3 h-3" /> 选集</button>
        <button type="button" aria-label={paused ? '恢复下载' : '暂停下载'} onClick={() => onPause(t)} title={paused ? '恢复下载' : '暂停下载'} className={`${ICON_BTN} border-white/[0.08] text-zinc-300 hover:bg-white/[0.08]`}>{paused ? <Play className="w-3.5 h-3.5" /> : <Pause className="w-3.5 h-3.5" />}</button>
        <button type="button" aria-label="边下边播" aria-pressed={t.sequential} onClick={() => onSeq(t)} title="边下边播（顺序下载）" className={`${ICON_BTN} ${t.sequential ? 'border-amber-400/35 bg-amber-400/15 text-amber-300' : 'border-white/[0.08] text-zinc-500 hover:text-zinc-200'}`}><Zap className="w-3.5 h-3.5" /></button>
        <button type="button" aria-label="追剧托管" aria-pressed={t.bingeMode} onClick={() => onBinge(t)} title="追剧托管模式" className={`${ICON_BTN} ${t.bingeMode ? 'border-amber-400/35 bg-amber-400/15 text-amber-300' : 'border-white/[0.08] text-zinc-500 hover:text-zinc-200'}`}><Repeat className="w-3.5 h-3.5" /></button>
        <button type="button" aria-label={`卸载 ${title}`} onClick={() => onDel(t)} title="卸载并删除文件" className={`${ICON_BTN} border-white/[0.08] text-zinc-400 hover:text-rose-300 hover:border-rose-400/40 hover:bg-rose-500/10`}><Trash2 className="w-3.5 h-3.5" /></button>
      </div>
    </div>
  );
});

export const ActivityPage: React.FC<{
  data: TorrentsResponse | null; onRefresh: () => void;
  onOpenDetail: (hash: string) => void; onPlay: (hash: string, fileIndex: number, title: string) => void;
}> = ({ data, onRefresh, onOpenDetail, onPlay }) => {
  const { toast, confirm } = useToast();
  const { pauseResume, toggleSequential, toggleBinge, deleteTorrent } = useTorrentActions(onRefresh);
  const [tab, setTab] = useState<'storage' | 'speed'>('storage');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [logs, setLogs] = useState<CleanupLogRecord[]>([]);
  const [cleaning, setCleaning] = useState(false);

  const loadLogs = useCallback(async (signal?: AbortSignal) => {
    try { const r = await apiFetch<{ logs: CleanupLogRecord[] }>('/api/cleanup/logs', { signal }); setLogs(r.logs); } catch { /* non-fatal */ }
  }, []);
  useEffect(() => { const c = new AbortController(); void loadLogs(c.signal); return () => c.abort(); }, [loadLogs]);

  const torrents = data?.torrents ?? [];
  const storage = data?.storage;

  useEffect(() => {
    if (selected.size === 0) return;
    const valid = new Set(torrents.map((t) => t.hash));
    setSelected((prev) => { const next = new Set([...prev].filter((h) => valid.has(h))); return next.size === prev.size ? prev : next; });
  }, [torrents, selected.size]);

  const ordered = useMemo(() => {
    const a: TorrentSummary[] = [], b: TorrentSummary[] = [];
    for (const t of torrents) (t.progress < 0.999 || t.dlSpeed > 0 ? a : b).push(t);
    return [...a, ...b];
  }, [torrents]);

  const breakdown = useMemo(() => {
    const limit = Math.max(1, storage?.limitBytes || 1);
    let dl = 0, sched = 0, ready = 0;
    for (const t of torrents) {
      const onDisk = t.progress >= 0.999 ? Math.max(0, t.downloaded || t.size) : Math.max(0, t.downloaded);
      if (t.progress < 0.999) dl += onDisk; else if (t.nextDeleteAt) sched += onDisk; else ready += onDisk;
    }
    const sum = ready + dl + sched;
    const sc = sum > 0 && storage ? Math.min(1, storage.usedBytes / sum) : 1;
    return {
      r: ready * sc, d: dl * sc, s: sched * sc,
      rPct: Math.min(100, ((ready * sc) / limit) * 100), dPct: Math.min(100, ((dl * sc) / limit) * 100), sPct: Math.min(100, ((sched * sc) / limit) * 100),
    };
  }, [torrents, storage]);

  const toggleSelect = useCallback((h: string) => setSelected((p) => { const n = new Set(p); n.has(h) ? n.delete(h) : n.add(h); return n; }), []);

  const handleCleanup = async (forceWatchedNow: boolean) => {
    if (forceWatchedNow && !(await confirm({ title: '立即清理全部已看影片？', description: '将卸载所有已标记看完（且未锁定）的视频文件释放空间。', confirmLabel: '立即清理', danger: true }))) return;
    setCleaning(true);
    try {
      const res = await apiFetch<{ deletedItems: Array<{ relativePath: string }>; freedBytes: number }>('/api/cleanup/run', { method: 'POST', body: JSON.stringify({ forceWatchedNow }) });
      toast.ok(res.deletedItems.length > 0 ? `已清理 ${res.deletedItems.length} 个文件，释放 ${formatBytes(res.freedBytes)}` : '空间良好，暂无需要清理的文件');
      await loadLogs(); onRefresh();
    } catch (e) { toast.err(e instanceof Error ? e.message : '清理失败'); }
    finally { setCleaning(false); }
  };

  const handleBatch = async (action: 'pause' | 'resume' | 'delete') => {
    const hashes = [...selected];
    if (!hashes.length) return;
    if (action === 'delete' && !(await confirm({ title: `批量卸载选中的 ${hashes.length} 个影片？`, description: '将彻底删除本地视频文件，此操作不可撤销。', confirmLabel: '批量卸载', danger: true }))) return;
    try {
      const res = await apiFetch<{ count: number; freedBytes: number }>('/api/torrents/batch', { method: 'POST', body: JSON.stringify({ action, hashes }) });
      toast.ok(action === 'delete' ? `已批量卸载 ${res.count} 项，释放 ${formatBytes(res.freedBytes)}` : `已${action === 'pause' ? '暂停' : '恢复'} ${res.count} 项`);
      setSelected(new Set()); await loadLogs(); onRefresh();
    } catch (e) { toast.err(e instanceof Error ? e.message : '批量操作失败'); }
  };

  const handleDeleteOne = useCallback(async (t: TorrentSummary) => { if (await deleteTorrent(t)) await loadLogs(); }, [deleteTorrent, loadLogs]);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-[-0.02em] text-white">传输与空间</h1>
          <p className="text-xs text-zinc-400 mt-1">管理实时下载、磁盘空间配额、批量清理以及服务器观影带宽测速</p>
        </div>
        <SegmentedControl value={tab} onChange={setTab} className="self-start" options={[{ id: 'storage', label: '下载与空间', icon: HardDrive }, { id: 'speed', label: '节点测速', icon: Gauge }]} />
      </div>

      {tab === 'speed' ? (
        <Suspense fallback={<Skeleton className="h-80 w-full rounded-3xl" />}><SpeedTestPage /></Suspense>
      ) : (
        <div className="space-y-6">
          <div className="cinema-surface rounded-3xl p-6 space-y-5">
            <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
              <div>
                <div className="text-xs text-zinc-400">影院存储配额</div>
                <div className="flex items-baseline gap-2.5 mt-1 tabular-nums">
                  <span className="text-3xl font-semibold text-white">{storage ? formatBytes(storage.usedBytes) : '--'}</span>
                  <span className="text-sm text-zinc-400">/ 上限 {storage ? formatBytes(storage.limitBytes) : '--'}</span>
                  {storage && <span className={`text-xs px-2 py-0.5 rounded-full ${storage.usagePercent >= 85 ? 'bg-rose-500/15 text-rose-300' : 'bg-white/[0.07] text-zinc-300'}`}>{storage.usagePercent.toFixed(1)}%</span>}
                </div>
                {storage && storage.diskFreeBytes > 0 && <div className="text-xs text-zinc-400 mt-1 tabular-nums">服务器磁盘真实剩余 {formatBytes(storage.diskFreeBytes)} · 总容量 {formatBytes(storage.diskTotalBytes)}</div>}
              </div>
              <div className="flex items-center gap-2 flex-wrap">
                <div className="flex items-center gap-3 px-3.5 py-2 rounded-full bg-white/[0.04] border border-white/[0.075] text-xs tabular-nums">
                  <span className="flex items-center gap-1 text-emerald-300"><ArrowDown className="w-3.5 h-3.5" />{data ? formatSpeed(data.transfer.dlSpeed) : '0 B/s'}</span>
                  <span className="text-zinc-700">|</span>
                  <span className="flex items-center gap-1 text-zinc-400"><ArrowUp className="w-3.5 h-3.5" />{data ? formatSpeed(data.transfer.upSpeed) : '0 B/s'}</span>
                </div>
                <button type="button" disabled={cleaning} onClick={() => void handleCleanup(false)} className="btn-ghost px-4 py-2 text-xs"><RefreshCw className={`w-3.5 h-3.5 ${cleaning ? 'animate-spin' : ''}`} /> 巡检水位</button>
                <button type="button" disabled={cleaning} onClick={() => void handleCleanup(true)} className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full text-xs border border-rose-500/30 bg-rose-500/10 hover:bg-rose-500 hover:text-white text-rose-200 transition"><Sparkles className="w-3.5 h-3.5" /> 清理全部已看</button>
              </div>
            </div>
            <div className="space-y-2.5">
              <div className="h-2.5 w-full rounded-full bg-white/[0.06] overflow-hidden flex">
                <div className="h-full bg-[#F5F5F7] transition-all duration-500" style={{ width: `${breakdown.rPct}%` }} />
                <div className="h-full bg-amber-400 transition-all duration-500" style={{ width: `${breakdown.dPct}%` }} />
                <div className="h-full bg-rose-400 transition-all duration-500" style={{ width: `${breakdown.sPct}%` }} />
              </div>
              <div className="flex items-center gap-4 text-[11px] text-zinc-400 flex-wrap tabular-nums">
                <span className="flex items-center gap-1.5"><span className="w-2 h-2 rounded-full bg-[#F5F5F7]" />已就绪可播 ({formatBytes(breakdown.r)})</span>
                <span className="flex items-center gap-1.5"><span className="w-2 h-2 rounded-full bg-amber-400" />正在下载 ({formatBytes(breakdown.d)})</span>
                <span className="flex items-center gap-1.5"><span className="w-2 h-2 rounded-full bg-rose-400" />倒计时自动清理 {storage?.pendingDeleteCount ?? 0} 项 ({formatBytes(breakdown.s)})</span>
              </div>
            </div>
          </div>

          <div className="cinema-surface rounded-3xl overflow-hidden">
            <div className="px-6 py-4 border-b border-white/[0.07] flex items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <h2 className="text-sm font-semibold text-white">全部任务与磁盘占用 ({torrents.length})</h2>
                {torrents.length > 0 && <button type="button" onClick={() => setSelected(selected.size === torrents.length ? new Set() : new Set(torrents.map((t) => t.hash)))} className="text-xs text-zinc-400 hover:text-white transition">{selected.size === torrents.length ? '取消全选' : '全选'}</button>}
              </div>
              <button type="button" onClick={onRefresh} className="text-xs text-zinc-400 hover:text-white flex items-center gap-1"><RefreshCw className="w-3.5 h-3.5" /> 刷新</button>
            </div>
            {ordered.length === 0 ? <div className="p-12 text-center text-xs text-zinc-500">当前没有任何下载任务</div> : (
              <div className="divide-y divide-white/[0.05]">
                {ordered.map((t) => <TaskRow key={t.hash} t={t} checked={selected.has(t.hash)} onSelect={toggleSelect} onDetail={onOpenDetail} onPlay={onPlay} onPause={(x) => void pauseResume(x)} onSeq={(x) => void toggleSequential(x)} onBinge={(x) => void toggleBinge(x)} onDel={(x) => void handleDeleteOne(x)} />)}
              </div>
            )}
          </div>

          {selected.size > 0 && (
            <div className="fixed bottom-20 md:bottom-6 left-1/2 -translate-x-1/2 z-40 cinema-glass rounded-full px-4 py-2 flex items-center gap-2.5 shadow-2xl max-w-[calc(100%-2rem)] overflow-x-auto">
              <span className="text-xs text-zinc-200 pl-2 whitespace-nowrap tabular-nums">已选 {selected.size} 项</span>
              <button type="button" onClick={() => void handleBatch('resume')} className="btn-ghost px-3 py-1.5 text-xs whitespace-nowrap">批量继续</button>
              <button type="button" onClick={() => void handleBatch('pause')} className="btn-ghost px-3 py-1.5 text-xs whitespace-nowrap">批量暂停</button>
              <button type="button" onClick={() => void handleBatch('delete')} className="px-3.5 py-1.5 rounded-full bg-rose-500 hover:bg-rose-400 text-white text-xs font-medium whitespace-nowrap transition">批量卸载</button>
              <button type="button" onClick={() => setSelected(new Set())} className="text-xs text-zinc-400 hover:text-white pr-1 whitespace-nowrap">取消</button>
            </div>
          )}

          <div className="cinema-surface rounded-3xl p-6 space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-sm font-semibold text-white"><History className="w-4 h-4 text-zinc-400" /> 最近空间清理记录</div>
              <span className="text-xs text-zinc-500 tabular-nums">共 {logs.length} 条</span>
            </div>
            {logs.length === 0 ? <div className="text-xs text-zinc-500 py-6 text-center">暂无清理记录，后续每次看完自动卸载或超水位淘汰都会清晰记录在此。</div> : (
              <div className="divide-y divide-white/[0.05]">
                {logs.slice(0, 20).map((log) => (
                  <div key={log.id} className="py-2.5 flex items-center justify-between gap-4 text-xs">
                    <div className="min-w-0 flex items-center gap-2.5">
                      <span className="px-2 py-0.5 rounded-full bg-white/[0.06] text-zinc-300 text-[11px] shrink-0">{REASONS[log.reason] || log.reason}</span>
                      <span className="text-zinc-200 truncate" title={log.relativePath}>{log.relativePath}</span>
                    </div>
                    <div className="flex items-center gap-3 shrink-0 tabular-nums">
                      <span className="text-emerald-400 font-medium">+{formatBytes(log.freedBytes)}</span>
                      <span className="text-zinc-500 hidden sm:inline">{new Date(log.createdAt).toLocaleString()}</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
