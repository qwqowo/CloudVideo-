import { useCallback, useEffect, useRef, useState } from 'react';
import type { TorrentsResponse, TorrentSummary } from '../types';
import { apiFetch, formatBytes, isTorrentPaused, parseMediaTitle, triggerUnauthorized } from '../lib/api';
import { useToast } from '../components/ui';

export interface LiveLibraryState {
  data: TorrentsResponse | null; initialLoading: boolean; error: string;
  connectedViaSse: boolean; refresh: (silent?: boolean) => Promise<void>; reset: () => void;
}

function extractSnapshot(raw: unknown): TorrentsResponse | null {
  if (!raw || typeof raw !== 'object') return null;
  const p = raw as Record<string, unknown>;
  if (Array.isArray(p.torrents) && p.storage) return p as unknown as TorrentsResponse;
  for (const k of ['data', 'snapshot'] as const) {
    const sub = p[k] as Record<string, unknown> | undefined;
    if (sub && typeof sub === 'object' && Array.isArray(sub.torrents)) return sub as unknown as TorrentsResponse;
  }
  return null;
}

export function useLiveLibrary(enabled: boolean, paused = false): LiveLibraryState {
  const [data, setData] = useState<TorrentsResponse | null>(null);
  const [initialLoading, setInitialLoading] = useState(false);
  const [error, setError] = useState('');
  const [connectedViaSse, setConnectedViaSse] = useState(false);
  const r = useRef({ etag: '', lastRaw: '', inFlight: false, pending: false, hasData: false, activeCount: 0, ctrl: null as AbortController | null });

  const apply = useCallback((next: TorrentsResponse, rawHint?: string) => {
    const sig = rawHint ?? JSON.stringify(next);
    if (sig === r.current.lastRaw) return;
    r.current.lastRaw = sig; r.current.hasData = true;
    r.current.activeCount = next.torrents.filter((t) => t.progress < 0.999).length;
    setData(next); setError('');
  }, []);

  const refresh = useCallback(async (silent = true) => {
    if (!enabled) return;
    if (r.current.inFlight) { r.current.pending = true; return; }
    r.current.inFlight = true; r.current.pending = false;
    if (!silent && !r.current.hasData) setInitialLoading(true);
    r.current.ctrl?.abort();
    const ctrl = new AbortController();
    r.current.ctrl = ctrl;
    try {
      const headers: Record<string, string> = r.current.etag ? { 'If-None-Match': r.current.etag } : {};
      const res = await fetch('/api/torrents', { credentials: 'include', headers, signal: ctrl.signal });
      if (res.status === 304) { setError(''); return; }
      if (res.status === 401) { triggerUnauthorized(); return; }
      if (!res.ok) throw new Error(`同步片库失败 (${res.status})`);
      const etag = res.headers.get('etag');
      if (etag) r.current.etag = etag;
      const text = await res.text();
      apply(JSON.parse(text) as TorrentsResponse, text);
    } catch (e) {
      if (!(e instanceof DOMException && e.name === 'AbortError')) setError(e instanceof Error ? e.message : '片库连接异常');
    } finally {
      r.current.inFlight = false; setInitialLoading(false);
      if (r.current.pending && !ctrl.signal.aborted) { r.current.pending = false; void refresh(true); }
    }
  }, [enabled, apply]);

  const reset = useCallback(() => {
    r.current.ctrl?.abort();
    Object.assign(r.current, { etag: '', lastRaw: '', inFlight: false, pending: false, hasData: false, activeCount: 0, ctrl: null });
    setData(null); setError(''); setConnectedViaSse(false); setInitialLoading(false);
  }, []);

  useEffect(() => {
    if (!enabled) { reset(); return; }
    if (paused) return;
    let es: EventSource | null = null, pollTimer = 0, disposed = false;
    const stopPoll = () => { if (pollTimer) { window.clearTimeout(pollTimer); pollTimer = 0; } };
    const schedulePoll = () => {
      if (disposed || document.hidden) return;
      pollTimer = window.setTimeout(async () => { if (!disposed && !document.hidden) { await refresh(true); schedulePoll(); } }, r.current.activeCount > 0 ? 5000 : 12000);
    };
    const start = () => {
      if (disposed || document.hidden) return;
      void refresh(r.current.hasData);
      if (typeof EventSource === 'undefined') { schedulePoll(); return; }
      try {
        es = new EventSource('/api/events', { withCredentials: true });
        const onSnap = (ev: MessageEvent) => {
          try { const snap = extractSnapshot(JSON.parse(ev.data)); if (snap) { setConnectedViaSse(true); stopPoll(); apply(snap, ev.data); } }
          catch { /* heartbeat */ }
        };
        es.addEventListener('snapshot', onSnap); es.onmessage = onSnap;
        es.onopen = () => { setConnectedViaSse(true); stopPoll(); };
        es.onerror = () => { setConnectedViaSse(false); es?.close(); es = null; if (!pollTimer) schedulePoll(); };
      } catch { schedulePoll(); }
    };
    const onVis = () => { if (document.hidden) { stopPoll(); es?.close(); es = null; setConnectedViaSse(false); } else start(); };
    start(); document.addEventListener('visibilitychange', onVis);
    return () => { disposed = true; stopPoll(); es?.close(); r.current.ctrl?.abort(); document.removeEventListener('visibilitychange', onVis); };
  }, [enabled, paused, refresh, reset, apply]);

  return { data, initialLoading, error, connectedViaSse, refresh, reset };
}

export function useTorrentActions(onRefresh: () => void) {
  const { toast, confirm } = useToast();
  const post = useCallback(async (url: string, msg: string, body?: unknown) => {
    try {
      await apiFetch(url, { method: 'POST', ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
      toast.ok(msg); onRefresh(); return true;
    } catch (e) { toast.err(e instanceof Error ? e.message : '操作失败'); return false; }
  }, [onRefresh, toast]);

  const pauseResume = useCallback((t: TorrentSummary) => {
    const p = isTorrentPaused(t.state);
    return post(`/api/torrents/${encodeURIComponent(t.hash)}/${p ? 'resume' : 'pause'}`, p ? '已恢复下载' : '已暂停下载');
  }, [post]);
  const toggleSequential = useCallback((t: TorrentSummary) => post(`/api/torrents/${encodeURIComponent(t.hash)}/sequential`, t.sequential ? '已关闭边下边播' : '已开启边下边播'), [post]);
  const toggleBinge = useCallback((t: TorrentSummary) => post(`/api/torrents/${encodeURIComponent(t.hash)}/binge`, !t.bingeMode ? '已开启追剧托管（自动预载下集）' : '已关闭追剧托管', { bingeMode: !t.bingeMode }), [post]);

  const deleteTorrent = useCallback(async (t: TorrentSummary): Promise<boolean> => {
    const title = t.tmdb?.title || parseMediaTitle(t.name).title;
    if (!(await confirm({ title: `卸载《${title}》？`, description: '将从下载引擎移除任务并彻底删除本地视频文件以释放空间。', confirmLabel: '确认卸载', danger: true }))) return false;
    try {
      const res = await apiFetch<{ freedBytes: number }>(`/api/torrents/${encodeURIComponent(t.hash)}`, { method: 'DELETE' });
      toast.ok(`已卸载，释放 ${formatBytes(res.freedBytes)}`); onRefresh(); return true;
    } catch (e) { toast.err(e instanceof Error ? e.message : '卸载失败'); return false; }
  }, [confirm, onRefresh, toast]);

  return { pauseResume, toggleSequential, toggleBinge, deleteTorrent };
}
