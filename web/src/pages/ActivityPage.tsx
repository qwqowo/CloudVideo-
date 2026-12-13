import React, { Suspense, lazy, memo, useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowDown, ArrowUp, Check, Gauge, HardDrive, History, Pause, Play,
  RefreshCw, Repeat, SlidersHorizontal, Sparkles, Trash2, Zap,
} from 'lucide-react';
import type { CleanupLogRecord, PersonalStatsSummary, TorrentsResponse, TorrentSummary } from '../types';
import {
  apiFetch, formatBytes, formatCountdown, formatSpeed, isTorrentPaused,
  parseMediaTitle, translateTorrentState,
} from '../lib/api';
import { DEMO_STATS } from '../lib/demoData';
import { useTorrentActions } from '../hooks/useLiveLibrary';
import { SegmentedControl, Skeleton, useToast } from '../components/ui';

const SpeedTestPage = lazy(() => import('./SpeedTestPage').then((m) => ({ default: m.SpeedTestPage })));

const REASONS: Record<string, string> = {
  watched_delay_expired: '看完到期卸载',
  watched_immediate: '看完立即卸载',
  storage_limit_lru: '超水位自动淘汰',
  manual_watched_cleanup: '清理全部已看',
  manual_unload: '手动单集卸载',
  manual_torrent_unload: '手动整包卸载',
  batch_manual_unload: '批量卸载',
};

function formatWatchHours(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return '0 小时';
  const hrs = sec / 3600;
  if (hrs < 1) return `${Math.max(1, Math.round(sec / 60))} 分钟`;
  return `${hrs.toFixed(1)} 小时`;
}

function stateDotColor(state: string): string {
  const s = state.toLowerCase();
  if (/error|missing/.test(s)) return 'var(--danger)';
  if (s.includes('downloading') || s === 'forceddl' || s.includes('metadl')) return 'var(--warn)';
  if (s.includes('up') || s === 'uploading') return 'var(--ok)';
  return 'var(--ink-3)';
}

const TaskRow = memo<{
  t: TorrentSummary;
  checked: boolean;
  onSelect: (h: string) => void;
  onDetail: (h: string) => void;
  onPlay: (h: string, i: number, n: string) => void;
  onPause: (t: TorrentSummary) => void;
  onSeq: (t: TorrentSummary) => void;
  onBinge: (t: TorrentSummary) => void;
  onDel: (t: TorrentSummary) => void;
}>(({ t, checked, onSelect, onDetail, onPlay, onPause, onSeq, onBinge, onDel }) => {
  const title = t.tmdb?.title || parseMediaTitle(t.name).title;
  const pct = Math.min(100, Math.round(t.progress * 1000) / 10);
  const st = translateTorrentState(t.state);
  const paused = isTorrentPaused(t.state);
  const dotColor = stateDotColor(t.state);

  return (
    <div
      className={`cv-auto px-5 py-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4 transition ${
        checked ? 'bg-[var(--surface-2)]' : 'hover:bg-[var(--surface-2)]'
      }`}
    >
      <div className="flex items-start gap-3.5 min-w-0 flex-1">
        <button
          type="button"
          role="checkbox"
          aria-checked={checked}
          aria-label={`选择 ${title}`}
          onClick={() => onSelect(t.hash)}
          className="p-2 -m-1.5 mt-0 flex items-center justify-center shrink-0"
        >
          <span
            className={`w-4 h-4 border flex items-center justify-center transition radius-theme ${
              checked
                ? 'bg-[var(--accent)] border-transparent text-[var(--accent-fg)]'
                : 'border-[var(--border-strong)] hover:border-[var(--ink)]'
            }`}
          >
            {checked && <Check className="w-3 h-3 stroke-[3]" />}
          </span>
        </button>

        <div className="min-w-0 flex-1 space-y-2">
          <div className="flex items-center gap-2.5 flex-wrap">
            <button
              type="button"
              onClick={() => onDetail(t.hash)}
              className="text-sm font-medium text-ink hover:underline underline-offset-4 truncate text-left"
              title={t.name}
            >
              {title}
            </button>
            <span className="inline-flex items-center gap-1.5 text-[11px] text-ink-2 shrink-0">
              <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ backgroundColor: dotColor }} />
              {st.label}
            </span>
            {t.nextDeleteAt && (
              <span className="text-[11px] font-mono-num text-[var(--danger)] shrink-0">
                · {formatCountdown(t.nextDeleteAt)}
              </span>
            )}
          </div>

          <div className="flex items-center gap-3 text-xs text-ink-2 font-mono-num flex-wrap">
            <span>
              {formatBytes(t.size)}
              {t.totalSize > t.size ? ` / ${formatBytes(t.totalSize)}` : ''}
            </span>
            <span>{pct.toFixed(1)}%</span>
            {t.dlSpeed > 0 && (
              <span style={{ color: 'var(--ok)' }} className="font-medium">
                ↓ {formatSpeed(t.dlSpeed)}
              </span>
            )}
            {t.upSpeed > 0 && <span className="text-ink-3">↑ {formatSpeed(t.upSpeed)}</span>}
            <span className="text-ink-3">
              {t.numSeeds} 做种 / {t.numLeechs} 下载
            </span>
          </div>

          <div className="h-[3px] w-full max-w-md bg-[var(--surface-2)] overflow-hidden">
            <div
              className="h-full transition-all duration-300"
              style={{
                width: `${pct}%`,
                backgroundColor: pct >= 100 ? 'var(--ok)' : 'var(--signal)',
              }}
            />
          </div>
        </div>
      </div>

      <div className="flex items-center gap-1.5 shrink-0 pl-7 lg:pl-0 flex-wrap">
        {t.primaryVideo?.existsOnDisk && (
          <button
            type="button"
            onClick={() => onPlay(t.hash, t.primaryVideo!.index, title)}
            className="btn-primary px-3 py-1.5 text-xs"
          >
            <Play className="w-3 h-3 fill-current" /> 播放
          </button>
        )}
        <button
          type="button"
          onClick={() => onDetail(t.hash)}
          title="查看选集与文件详情"
          className="btn-ghost px-3 py-1.5 text-xs"
        >
          <SlidersHorizontal className="w-3 h-3" /> 选集
        </button>
        <button
          type="button"
          aria-label={paused ? '恢复下载' : '暂停下载'}
          onClick={() => onPause(t)}
          title={paused ? '恢复下载' : '暂停下载'}
          className="icon-btn w-8 h-8 border border-hairline"
        >
          {paused ? <Play className="w-3.5 h-3.5" /> : <Pause className="w-3.5 h-3.5" />}
        </button>
        <button
          type="button"
          aria-label="边下边播"
          aria-pressed={t.sequential}
          onClick={() => onSeq(t)}
          title="边下边播（顺序下载）"
          className={`w-8 h-8 inline-flex items-center justify-center border border-hairline transition radius-theme ${
            t.sequential
              ? 'bg-[var(--surface-2)] text-ink'
              : 'text-ink-3 hover:text-ink hover:bg-[var(--surface-2)]'
          }`}
        >
          <Zap className={`w-3.5 h-3.5 ${t.sequential ? 'fill-current' : ''}`} />
        </button>
        <button
          type="button"
          aria-label="追剧托管"
          aria-pressed={t.bingeMode}
          onClick={() => onBinge(t)}
          title="追剧托管模式"
          className={`w-8 h-8 inline-flex items-center justify-center border border-hairline transition radius-theme ${
            t.bingeMode
              ? 'bg-[var(--surface-2)] text-ink'
              : 'text-ink-3 hover:text-ink hover:bg-[var(--surface-2)]'
          }`}
        >
          <Repeat className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          aria-label={`卸载 ${title}`}
          onClick={() => onDel(t)}
          title="卸载并删除文件"
          className="w-8 h-8 inline-flex items-center justify-center border border-hairline text-ink-3 hover:text-[var(--danger)] hover:border-rose-500/40 hover:bg-rose-500/10 transition radius-theme"
        >
          <Trash2 className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
});

export const ActivityPage: React.FC<{
  data: TorrentsResponse | null;
  demoMode?: boolean;
  onRefresh: () => void;
  onOpenDetail: (hash: string) => void;
  onPlay: (hash: string, fileIndex: number, title: string) => void;
}> = ({ data, demoMode = false, onRefresh, onOpenDetail, onPlay }) => {
  const { toast, confirm } = useToast();
  const { pauseResume, toggleSequential, toggleBinge, deleteTorrent } = useTorrentActions(onRefresh);
  const [tab, setTab] = useState<'storage' | 'speed'>('storage');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [logs, setLogs] = useState<CleanupLogRecord[]>([]);
  const [liveStats, setLiveStats] = useState<PersonalStatsSummary | null>(null);
  const [cleaning, setCleaning] = useState(false);

  const loadLogs = useCallback(async (signal?: AbortSignal) => {
    try {
      const r = await apiFetch<{ logs: CleanupLogRecord[] }>('/api/cleanup/logs', { signal });
      setLogs(r.logs);
    } catch { /* non-fatal */ }
  }, []);

  const loadStats = useCallback(async (signal?: AbortSignal) => {
    try {
      const r = await apiFetch<PersonalStatsSummary>('/api/stats', { signal });
      setLiveStats(r);
    } catch { /* non-fatal */ }
  }, []);

  useEffect(() => {
    const c = new AbortController();
    void loadLogs(c.signal);
    if (!demoMode) void loadStats(c.signal);
    return () => c.abort();
  }, [loadLogs, loadStats, demoMode]);

  const stats = demoMode ? DEMO_STATS : liveStats;
  const torrents = data?.torrents ?? [];
  const storage = data?.storage;

  useEffect(() => {
    if (selected.size === 0) return;
    const valid = new Set(torrents.map((t) => t.hash));
    setSelected((prev) => {
      const next = new Set([...prev].filter((h) => valid.has(h)));
      return next.size === prev.size ? prev : next;
    });
  }, [torrents, selected.size]);

  const ordered = useMemo(() => {
    const active: TorrentSummary[] = [];
    const rest: TorrentSummary[] = [];
    for (const t of torrents) (t.progress < 0.999 || t.dlSpeed > 0 ? active : rest).push(t);
    return [...active, ...rest];
  }, [torrents]);

  const breakdown = useMemo(() => {
    const limit = Math.max(1, storage?.limitBytes || 1);
    let dl = 0, sched = 0, ready = 0;
    for (const t of torrents) {
      const onDisk = t.progress >= 0.999 ? Math.max(0, t.downloaded || t.size) : Math.max(0, t.downloaded);
      if (t.progress < 0.999) dl += onDisk;
      else if (t.nextDeleteAt) sched += onDisk;
      else ready += onDisk;
    }
    const sum = ready + dl + sched;
    const sc = sum > 0 && storage ? Math.min(1, storage.usedBytes / sum) : 1;
    return {
      r: ready * sc,
      d: dl * sc,
      s: sched * sc,
      rPct: Math.min(100, ((ready * sc) / limit) * 100),
      dPct: Math.min(100, ((dl * sc) / limit) * 100),
      sPct: Math.min(100, ((sched * sc) / limit) * 100),
    };
  }, [torrents, storage]);

  const toggleSelect = useCallback((h: string) => {
    setSelected((p) => {
      const n = new Set(p);
      n.has(h) ? n.delete(h) : n.add(h);
      return n;
    });
  }, []);

  const handleCleanup = async (forceWatchedNow: boolean) => {
    if (
      forceWatchedNow &&
      !(await confirm({
        title: '立即清理全部已看影片？',
        description: '将卸载所有已标记看完（且未锁定）的视频文件释放空间。',
        confirmLabel: '立即清理',
        danger: true,
      }))
    ) return;
    setCleaning(true);
    try {
      const res = await apiFetch<{ deletedItems: Array<{ relativePath: string }>; freedBytes: number }>('/api/cleanup/run', {
        method: 'POST',
        body: JSON.stringify({ forceWatchedNow }),
      });
      toast.ok(
        res.deletedItems.length > 0
          ? `已清理 ${res.deletedItems.length} 个文件，释放 ${formatBytes(res.freedBytes)}`
          : '空间良好，暂无需要清理的文件'
      );
      await loadLogs();
      if (!demoMode) await loadStats();
      onRefresh();
    } catch (e) {
      toast.err(e instanceof Error ? e.message : '清理失败');
    } finally {
      setCleaning(false);
    }
  };

  const handleBatch = async (action: 'pause' | 'resume' | 'delete') => {
    const hashes = [...selected];
    if (!hashes.length) return;
    if (
      action === 'delete' &&
      !(await confirm({
        title: `批量卸载选中的 ${hashes.length} 个影片？`,
        description: '将彻底删除本地视频文件，此操作不可撤销。',
        confirmLabel: '批量卸载',
        danger: true,
      }))
    ) return;
    try {
      const res = await apiFetch<{ count: number; freedBytes: number }>('/api/torrents/batch', {
        method: 'POST',
        body: JSON.stringify({ action, hashes }),
      });
      toast.ok(
        action === 'delete'
          ? `已批量卸载 ${res.count} 项，释放 ${formatBytes(res.freedBytes)}`
          : `已${action === 'pause' ? '暂停' : '恢复'} ${res.count} 项`
      );
      setSelected(new Set());
      await loadLogs();
      onRefresh();
    } catch (e) {
      toast.err(e instanceof Error ? e.message : '批量操作失败');
    }
  };

  const handleDeleteOne = useCallback(async (t: TorrentSummary) => {
    if (await deleteTorrent(t)) await loadLogs();
  }, [deleteTorrent, loadLogs]);

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-semibold tracking-[-0.02em] text-ink">传输与空间</h1>
          <p className="text-xs text-ink-2 mt-1">管理下载队列、存储配额、个人观影概览与节点带宽测速。</p>
        </div>
        <SegmentedControl
          value={tab}
          onChange={setTab}
          className="self-start sm:self-end"
          options={[
            { id: 'storage', label: '下载与空间', icon: HardDrive },
            { id: 'speed', label: '节点测速', icon: Gauge },
          ]}
        />
      </div>

      {/* Restrained Monospace Overview Strip */}
      <section aria-label="观影与空间概览" className="grid grid-cols-2 lg:grid-cols-4 gap-px bg-[var(--border)] border border-hairline overflow-hidden radius-theme">
        <div className="bg-[var(--surface)] px-4 sm:px-5 py-3.5">
          <div className="text-[11px] text-ink-3">累计观影</div>
          <div className="text-lg sm:text-xl font-semibold text-ink font-mono-num mt-1">
            {stats ? formatWatchHours(stats.totalWatchSec) : '--'}
          </div>
          <div className="text-[11px] text-ink-3 font-mono-num mt-0.5">
            {stats ? `共记录 ${stats.totalWatchedCount} 部` : '等待统计'}
          </div>
        </div>
        <div className="bg-[var(--surface)] px-4 sm:px-5 py-3.5">
          <div className="text-[11px] text-ink-3">已看完</div>
          <div className="text-lg sm:text-xl font-semibold text-ink font-mono-num mt-1">
            {stats ? `${stats.completedCount} 部` : '--'}
          </div>
          <div className="text-[11px] text-ink-3 font-mono-num mt-0.5">
            {stats ? `已收藏 ${stats.favoritesCount ?? 0} 部` : '—'}
          </div>
        </div>
        <div className="bg-[var(--surface)] px-4 sm:px-5 py-3.5">
          <div className="text-[11px] text-ink-3">累计自动释放</div>
          <div className="text-lg sm:text-xl font-semibold text-ink font-mono-num mt-1">
            {stats ? formatBytes(stats.totalFreedBytes) : '--'}
          </div>
          <div className="text-[11px] text-ink-3 mt-0.5">自动卸载回收空间</div>
        </div>
        <div className="bg-[var(--surface)] px-4 sm:px-5 py-3.5">
          <div className="text-[11px] text-ink-3">活跃订阅</div>
          <div className="text-lg sm:text-xl font-semibold text-ink font-mono-num mt-1">
            {stats ? `${stats.activeSubscriptions} 项` : '--'}
          </div>
          <div className="text-[11px] text-ink-3 font-mono-num mt-0.5">
            {stats ? `自定义 RSS ${stats.activeRssCount} 条` : '—'}
          </div>
        </div>
      </section>

      {tab === 'speed' ? (
        <Suspense fallback={<Skeleton className="h-80 w-full" />}>
          <SpeedTestPage />
        </Suspense>
      ) : (
        <div className="space-y-6">
          {/* Storage Quota Card */}
          <div className="cv-surface p-5 sm:p-6 space-y-5">
            <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
              <div>
                <div className="text-xs text-ink-3">存储配额</div>
                <div className="flex items-baseline gap-2.5 mt-1 font-mono-num flex-wrap">
                  <span className="text-2xl sm:text-3xl font-semibold text-ink">
                    {storage ? formatBytes(storage.usedBytes) : '--'}
                  </span>
                  <span className="text-xs sm:text-sm text-ink-2">
                    / {storage ? formatBytes(storage.limitBytes) : '--'}
                  </span>
                  {storage && (
                    <span
                      className="text-xs font-medium"
                      style={{ color: storage.usagePercent >= 85 ? 'var(--danger)' : 'var(--ink-2)' }}
                    >
                      {storage.usagePercent.toFixed(1)}%
                    </span>
                  )}
                </div>
                {storage && storage.diskFreeBytes > 0 && (
                  <div className="text-xs text-ink-3 mt-1 font-mono-num">
                    磁盘真实可用 {formatBytes(storage.diskFreeBytes)} · 总容量 {formatBytes(storage.diskTotalBytes)}
                  </div>
                )}
              </div>

              <div className="flex items-center gap-2 flex-wrap">
                <div className="inline-flex items-center gap-3 px-3 py-1.5 border border-hairline bg-[var(--surface-2)] text-xs font-mono-num radius-theme">
                  <span className="inline-flex items-center gap-1" style={{ color: data && data.transfer.dlSpeed > 0 ? 'var(--ok)' : 'var(--ink-2)' }}>
                    <ArrowDown className="w-3.5 h-3.5" />
                    {data ? formatSpeed(data.transfer.dlSpeed) : '0 B/s'}
                  </span>
                  <span className="text-ink-3">/</span>
                  <span className="inline-flex items-center gap-1 text-ink-3">
                    <ArrowUp className="w-3.5 h-3.5" />
                    {data ? formatSpeed(data.transfer.upSpeed) : '0 B/s'}
                  </span>
                </div>
                <button type="button" disabled={cleaning} onClick={() => void handleCleanup(false)} className="btn-ghost px-3.5 py-1.5 text-xs">
                  <RefreshCw className={`w-3.5 h-3.5 ${cleaning ? 'animate-spin' : ''}`} /> 巡检水位
                </button>
                <button
                  type="button"
                  disabled={cleaning}
                  onClick={() => void handleCleanup(true)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs border border-hairline text-[var(--danger)] hover:bg-rose-500/10 hover:border-rose-500/35 transition radius-theme"
                >
                  <Sparkles className="w-3.5 h-3.5" /> 清理已看
                </button>
              </div>
            </div>

            {/* Clean Hairline Usage Bar */}
            <div className="space-y-2.5">
              <div className="h-1.5 w-full bg-[var(--surface-2)] overflow-hidden flex">
                <div className="h-full transition-all duration-500" style={{ width: `${breakdown.rPct}%`, backgroundColor: 'var(--ink)' }} />
                <div className="h-full transition-all duration-500" style={{ width: `${breakdown.dPct}%`, backgroundColor: 'var(--warn)' }} />
                <div className="h-full transition-all duration-500" style={{ width: `${breakdown.sPct}%`, backgroundColor: 'var(--danger)' }} />
              </div>
              <div className="flex items-center gap-5 text-[11px] text-ink-2 flex-wrap font-mono-num">
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full" style={{ backgroundColor: 'var(--ink)' }} />
                  已就绪 {formatBytes(breakdown.r)}
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full" style={{ backgroundColor: 'var(--warn)' }} />
                  下载中 {formatBytes(breakdown.d)}
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full" style={{ backgroundColor: 'var(--danger)' }} />
                  待自动清理 {storage?.pendingDeleteCount ?? 0} 项 ({formatBytes(breakdown.s)})
                </span>
              </div>
            </div>
          </div>

          {/* Task List */}
          <div className="cv-surface overflow-hidden">
            <div className="px-5 py-3.5 border-b border-hairline flex items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <h2 className="text-sm font-medium text-ink">
                  任务与占用 <span className="font-mono-num text-ink-3 font-normal ml-1">{torrents.length}</span>
                </h2>
                {torrents.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setSelected(selected.size === torrents.length ? new Set() : new Set(torrents.map((t) => t.hash)))}
                    className="text-xs text-ink-3 hover:text-ink transition"
                  >
                    {selected.size === torrents.length ? '取消全选' : '全选'}
                  </button>
                )}
              </div>
              <button type="button" onClick={onRefresh} className="inline-flex items-center gap-1 text-xs text-ink-3 hover:text-ink transition">
                <RefreshCw className="w-3.5 h-3.5" /> 刷新
              </button>
            </div>

            {ordered.length === 0 ? (
              <div className="p-12 text-center text-xs text-ink-3">当前没有任何下载任务</div>
            ) : (
              <div className="divide-y divide-[var(--border)]">
                {ordered.map((t) => (
                  <TaskRow
                    key={t.hash}
                    t={t}
                    checked={selected.has(t.hash)}
                    onSelect={toggleSelect}
                    onDetail={onOpenDetail}
                    onPlay={onPlay}
                    onPause={(x) => void pauseResume(x)}
                    onSeq={(x) => void toggleSequential(x)}
                    onBinge={(x) => void toggleBinge(x)}
                    onDel={(x) => void handleDeleteOne(x)}
                  />
                ))}
              </div>
            )}
          </div>

          {/* Batch Floating Action Bar */}
          {selected.size > 0 && (
            <div className="fixed bottom-20 md:bottom-6 left-1/2 -translate-x-1/2 z-40 cv-glass px-4 py-2 flex items-center gap-2 max-w-[calc(100%-2rem)] overflow-x-auto">
              <span className="text-xs text-ink pl-1 whitespace-nowrap font-mono-num">已选 {selected.size} 项</span>
              <button type="button" onClick={() => void handleBatch('resume')} className="btn-ghost px-3 py-1.5 text-xs whitespace-nowrap">继续</button>
              <button type="button" onClick={() => void handleBatch('pause')} className="btn-ghost px-3 py-1.5 text-xs whitespace-nowrap">暂停</button>
              <button
                type="button"
                onClick={() => void handleBatch('delete')}
                className="px-3.5 py-1.5 bg-rose-600 hover:bg-rose-500 text-white text-xs font-medium whitespace-nowrap transition radius-theme"
              >
                批量卸载
              </button>
              <button type="button" onClick={() => setSelected(new Set())} className="text-xs text-ink-3 hover:text-ink px-1 whitespace-nowrap">
                取消
              </button>
            </div>
          )}

          {/* Cleanup History */}
          <div className="cv-surface p-5 sm:p-6 space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-sm font-medium text-ink">
                <History className="w-4 h-4 text-ink-3" /> 最近清理记录
              </div>
              <span className="text-xs text-ink-3 font-mono-num">{logs.length} 条</span>
            </div>

            {logs.length === 0 ? (
              <div className="text-xs text-ink-3 py-6 text-center">
                暂无清理记录，自动卸载或超水位释放的记录会显示在这里。
              </div>
            ) : (
              <div className="divide-y divide-[var(--border)]">
                {logs.slice(0, 20).map((log) => (
                  <div key={log.id} className="py-2.5 flex items-center justify-between gap-4 text-xs">
                    <div className="min-w-0 flex items-center gap-2.5">
                      <span className="px-2 py-0.5 bg-[var(--surface-2)] border border-hairline text-ink-2 text-[11px] shrink-0 radius-theme">
                        {REASONS[log.reason] || log.reason}
                      </span>
                      <span className="text-ink truncate" title={log.relativePath}>{log.relativePath}</span>
                    </div>
                    <div className="flex items-center gap-3 shrink-0 font-mono-num">
                      <span style={{ color: 'var(--ok)' }} className="font-medium">+{formatBytes(log.freedBytes)}</span>
                      <span className="text-ink-3 hidden sm:inline">{new Date(log.createdAt).toLocaleString()}</span>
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
