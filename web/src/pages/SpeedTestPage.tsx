import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Activity, CheckCircle2, Gauge, Play, Square, Trash2, Wifi, XCircle } from 'lucide-react';
import type { SpeedTestRecord } from '../types';
import { apiFetch, evaluateBandwidth } from '../lib/api';
import { useToast } from '../components/ui';

async function drainDownload(url: string, signal: AbortSignal, onBytes: (n: number) => void) {
  const res = await fetch(url, { credentials: 'include', cache: 'no-store', signal });
  if (!res.ok || !res.body) throw new Error(`测速请求失败 (${res.status})`);
  const reader = res.body.getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) onBytes(value.byteLength);
    }
  } finally {
    reader.releaseLock();
  }
}

const toMbps = (bytes: number, sec: number) => Number(((bytes * 8) / (Math.max(0.05, sec) * 1e6)).toFixed(2));

export const SpeedTestPage: React.FC = () => {
  const { toast, confirm } = useToast();
  const gradId = useId();
  const abortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);
  const [note, setNote] = useState('');
  const [singleMb, setSingleMb] = useState(25);
  const [running, setRunning] = useState(false);
  const [stage, setStage] = useState<'idle' | 'ping' | 'single' | 'multi' | 'done'>('idle');
  const [metrics, setMetrics] = useState({ ping: 0, single: 0, multi: 0 });
  const [samples, setSamples] = useState<Array<{ sec: number; mbps: number }>>([]);
  const [history, setHistory] = useState<SpeedTestRecord[]>([]);
  const [error, setError] = useState('');

  const loadHistory = useCallback(async (signal?: AbortSignal) => {
    try {
      const r = await apiFetch<{ history: SpeedTestRecord[] }>('/api/speedtest/history', { signal });
      setHistory(r.history);
    } catch { /* non-fatal */ }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    const c = new AbortController();
    void loadHistory(c.signal);
    return () => {
      mountedRef.current = false;
      c.abort();
      abortRef.current?.abort();
    };
  }, [loadHistory]);

  const runTest = async () => {
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setRunning(true);
    setError('');
    setSamples([]);
    setMetrics({ ping: 0, single: 0, multi: 0 });
    try {
      setStage('ping');
      const rtts: number[] = [];
      for (let i = 0; i < 5; i++) {
        const t0 = performance.now();
        const r = await fetch(`/api/speedtest/ping?t=${Date.now()}-${i}`, { credentials: 'include', cache: 'no-store', signal: ctrl.signal });
        if (!r.ok) throw new Error(`延迟测试失败 (${r.status})`);
        rtts.push(performance.now() - t0);
      }
      rtts.sort((a, b) => a - b);
      const ping = Number(rtts[2].toFixed(1));
      setMetrics((m) => ({ ...m, ping }));

      setStage('single');
      const t1 = performance.now();
      let lastTick = t1, sTotal = 0, win = 0;
      const collected: Array<{ sec: number; mbps: number }> = [];
      await drainDownload(`/api/speedtest/download?mb=${singleMb}&r=${Date.now()}`, ctrl.signal, (n) => {
        sTotal += n;
        win += n;
        const now = performance.now();
        if (now - lastTick >= 150) {
          collected.push({ sec: Number(((now - t1) / 1000).toFixed(2)), mbps: toMbps(win, (now - lastTick) / 1000) });
          setSamples([...collected]);
          setMetrics((m) => ({ ...m, single: toMbps(sTotal, (now - t1) / 1000) }));
          lastTick = now;
          win = 0;
        }
      });
      const single = toMbps(sTotal, (performance.now() - t1) / 1000);
      setMetrics((m) => ({ ...m, single }));

      setStage('multi');
      const t2 = performance.now();
      let mTotal = 0;
      const ticker = window.setInterval(
        () => setMetrics((m) => ({ ...m, multi: toMbps(mTotal, Math.max(0.1, (performance.now() - t2) / 1000)) })),
        150
      );
      try {
        const mbPer = Math.max(8, Math.round(singleMb / 2));
        await Promise.all(
          [0, 1, 2, 3].map((i) =>
            drainDownload(`/api/speedtest/download?mb=${mbPer}&c=${i}&r=${Date.now()}`, ctrl.signal, (n) => { mTotal += n; })
          )
        );
      } finally {
        window.clearInterval(ticker);
      }
      const multi = toMbps(mTotal, (performance.now() - t2) / 1000);
      setMetrics((m) => ({ ...m, multi }));

      setStage('done');
      const v = evaluateBandwidth(single, multi);
      await apiFetch('/api/speedtest/history', {
        method: 'POST',
        signal: ctrl.signal,
        body: JSON.stringify({ pingMs: ping, singleThreadMbps: single, multiThreadMbps: multi, rating: v.rating, note: note.trim() || '当前节点' }),
      });
      await loadHistory();
    } catch (e) {
      if (!mountedRef.current) return;
      setStage('idle');
      if (e instanceof DOMException && e.name === 'AbortError') toast.info('已停止测速');
      else setError(e instanceof Error ? e.message : '测速中断');
    } finally {
      if (mountedRef.current) setRunning(false);
    }
  };

  const delRec = async (id: number) => {
    if (!(await confirm({ title: '删除这条测速记录？', confirmLabel: '删除', danger: true }))) return;
    try {
      await apiFetch(`/api/speedtest/history/${id}`, { method: 'DELETE' });
      await loadHistory();
      toast.ok('已删除测速记录');
    } catch (e) {
      toast.err(e instanceof Error ? e.message : '删除失败');
    }
  };

  const verdict = stage === 'done' ? evaluateBandwidth(metrics.single, metrics.multi) : null;
  const peakIdx = samples.reduce((bi, s, i) => (s.mbps > (samples[bi]?.mbps ?? -1) ? i : bi), 0);
  const peak = samples[peakIdx]?.mbps ?? 0;
  const maxAxis = Math.max(20, peak * 1.12);
  const avgY = metrics.single > 0 ? 140 - Math.min(132, (metrics.single / maxAxis) * 128) : null;
  const coords = samples.map((s, i) => [samples.length > 1 ? (i / (samples.length - 1)) * 600 : 0, 140 - Math.min(132, (s.mbps / maxAxis) * 128)] as const);
  const pts = coords.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
  const peakPt = coords[peakIdx];

  const kpis = [
    {
      active: stage === 'ping',
      icon: <Wifi className="w-3.5 h-3.5 text-ink-3" />,
      label: '往返延迟',
      val: metrics.ping > 0 ? `${metrics.ping} ms` : stage === 'ping' ? '测试中...' : '--',
      sub: '影响起播与拖动响应',
    },
    {
      active: stage === 'single',
      icon: <Activity className="w-3.5 h-3.5 text-ink-3" />,
      label: '单线程吞吐（网页直出）',
      val: metrics.single > 0 ? `${metrics.single} Mbps` : stage === 'single' ? '采样中...' : '--',
      sub: metrics.single > 0 ? `约 ${(metrics.single / 8).toFixed(2)} MB/s` : '浏览器直播的核心参考',
    },
    {
      active: stage === 'multi',
      icon: <Gauge className="w-3.5 h-3.5 text-ink-3" />,
      label: '4 线程并发（本地播放器）',
      val: metrics.multi > 0 ? `${metrics.multi} Mbps` : stage === 'multi' ? '采样中...' : '--',
      sub: metrics.multi > 0 ? `约 ${(metrics.multi / 8).toFixed(2)} MB/s` : 'Infuse / PotPlayer 缓冲上限',
    },
  ];

  return (
    <div className="space-y-6">
      <div className="cv-surface p-5 sm:p-6 space-y-6">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <h2 className="text-sm font-medium text-ink">观影链路测速与清晰度评估</h2>
            <p className="text-xs text-ink-2 mt-0.5">纯内存不可压缩随机流实测，验证当前网络能否流畅播放 1080P / 4K 原盘。</p>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <input
              type="text"
              aria-label="节点备注"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="备注节点（如 香港CN2）"
              disabled={running}
              className="cv-input px-3 py-2 text-xs w-44"
            />
            <select
              aria-label="测速样本大小"
              value={singleMb}
              onChange={(e) => setSingleMb(Number(e.target.value))}
              disabled={running}
              className="cv-input px-3 py-2 text-xs"
            >
              <option value={15}>15 MB 轻测</option>
              <option value={25}>25 MB 标准</option>
              <option value={50}>50 MB 压测</option>
            </select>
            {running ? (
              <button
                type="button"
                onClick={() => abortRef.current?.abort()}
                className="inline-flex items-center gap-1.5 px-4 py-2 bg-rose-600 hover:bg-rose-500 text-white text-xs font-medium transition radius-theme"
              >
                <Square className="w-3 h-3 fill-current" /> 停止测速
              </button>
            ) : (
              <button type="button" onClick={() => void runTest()} className="btn-primary px-4 py-2 text-xs">
                <Play className="w-3.5 h-3.5 fill-current" /> 开始测速
              </button>
            )}
          </div>
        </div>

        {error && (
          <div role="alert" className="border border-rose-500/30 bg-rose-500/10 px-4 py-2.5 text-xs text-[var(--danger)] radius-theme">
            {error}
          </div>
        )}

        {/* Unified 3-Column Hairline Telemetry Strip */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-px bg-[var(--border)] border border-hairline overflow-hidden radius-theme">
          {kpis.map((k) => (
            <div
              key={k.label}
              className={`p-5 transition ${k.active ? 'bg-[var(--surface-2)]' : 'bg-[var(--bg-elevated)]'}`}
            >
              <div className="text-xs text-ink-2 flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5">{k.icon} {k.label}</span>
                {k.active && <span className="w-1.5 h-1.5 rounded-full bg-[var(--signal)] animate-pulse" />}
              </div>
              <div className="text-2xl sm:text-3xl font-semibold text-ink mt-2 font-mono-num">{k.val}</div>
              <div className="text-[11px] text-ink-3 mt-1 font-mono-num">{k.sub}</div>
            </div>
          ))}
        </div>

        {samples.length > 1 && (
          <div className="border border-hairline bg-[var(--bg-elevated)] p-4 sm:p-5 radius-theme">
            <div className="flex items-center justify-between text-xs text-ink-2 mb-3 font-mono-num">
              <span>单线程实时速率</span>
              <span>
                峰值 <strong className="text-ink font-medium">{peak.toFixed(1)}</strong> Mbps · 均值 {metrics.single.toFixed(1)} Mbps
              </span>
            </div>
            <svg viewBox="0 0 600 145" className="w-full h-36 overflow-visible" role="img" aria-label={`单线程吞吐曲线，峰值 ${peak.toFixed(1)} Mbps`}>
              <defs>
                <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="var(--ink)" stopOpacity="0.16" />
                  <stop offset="100%" stopColor="var(--ink)" stopOpacity="0.01" />
                </linearGradient>
              </defs>
              <line x1="0" y1="35" x2="600" y2="35" stroke="var(--border)" strokeDasharray="4 4" />
              <line x1="0" y1="88" x2="600" y2="88" stroke="var(--border)" strokeDasharray="4 4" />
              {avgY !== null && <line x1="0" y1={avgY} x2="600" y2={avgY} stroke="var(--ok)" strokeOpacity="0.55" strokeDasharray="6 4" />}
              <polygon fill={`url(#${gradId})`} points={`0,140 ${pts} 600,140`} />
              <polyline fill="none" stroke="var(--ink)" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" points={pts} />
              {peakPt && (
                <g>
                  <circle cx={peakPt[0]} cy={peakPt[1]} r="5" fill="var(--signal)" fillOpacity="0.22" />
                  <circle cx={peakPt[0]} cy={peakPt[1]} r="2.5" fill="var(--signal)" />
                </g>
              )}
            </svg>
          </div>
        )}

        {verdict && (
          <div className="border border-hairline bg-[var(--surface-2)] p-4 sm:p-5 space-y-3.5 radius-theme">
            <div>
              <div className="text-sm font-medium text-ink">{verdict.rating}</div>
              <div className="text-xs text-ink-2 mt-0.5">{verdict.summary}</div>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              {([
                ['1080P 流媒体', verdict.tiers.p1080Web],
                ['1080P 原盘 Remux', verdict.tiers.p1080Remux],
                ['4K 流媒体', verdict.tiers.p4kWeb],
                ['4K 原盘 Remux', verdict.tiers.p4kRemux],
              ] as const).map(([l, ok]) => (
                <div
                  key={l}
                  className={`flex items-center gap-2 px-3 py-2 border text-xs radius-theme ${
                    ok
                      ? 'bg-[var(--surface)] border-hairline text-ink'
                      : 'bg-transparent border-hairline text-ink-3'
                  }`}
                >
                  {ok ? (
                    <CheckCircle2 className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--ok)' }} />
                  ) : (
                    <XCircle className="w-3.5 h-3.5 text-ink-3 shrink-0" />
                  )}
                  <span className="truncate">{l}</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* History Table */}
      <div className="cv-surface p-5 sm:p-6 space-y-4">
        <div className="text-sm font-medium text-ink">历史测速记录</div>
        {history.length === 0 ? (
          <div className="text-xs text-ink-3 py-6 text-center">暂无历史测速记录</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="text-ink-3 border-b border-hairline">
                <tr>
                  <th className="py-2.5 pr-3 font-normal">时间</th>
                  <th className="py-2.5 pr-3 font-normal">节点备注</th>
                  <th className="py-2.5 pr-3 font-normal">延迟</th>
                  <th className="py-2.5 pr-3 font-normal">单线程</th>
                  <th className="py-2.5 pr-3 font-normal">4 线程</th>
                  <th className="py-2.5 pr-3 font-normal">评估</th>
                  <th className="py-2.5 text-right font-normal">删除</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border)] text-ink font-mono-num">
                {history.map((r) => (
                  <tr key={r.id} className="hover:bg-[var(--surface-2)] transition">
                    <td className="py-3 pr-3 text-ink-3 whitespace-nowrap">{new Date(r.createdAt).toLocaleString()}</td>
                    <td className="py-3 pr-3 font-sans font-medium text-ink">{r.note || '--'}</td>
                    <td className="py-3 pr-3 text-ink-2">{r.pingMs} ms</td>
                    <td className="py-3 pr-3 text-ink">
                      {r.singleThreadMbps} Mbps <span className="text-ink-3">({(r.singleThreadMbps / 8).toFixed(1)} MB/s)</span>
                    </td>
                    <td className="py-3 pr-3" style={{ color: 'var(--ok)' }}>
                      {r.multiThreadMbps} Mbps <span className="text-ink-3">({(r.multiThreadMbps / 8).toFixed(1)} MB/s)</span>
                    </td>
                    <td className="py-3 pr-3 font-sans text-ink-2">{r.rating}</td>
                    <td className="py-3 text-right">
                      <button
                        type="button"
                        aria-label={`删除 ${r.note || '测速记录'}`}
                        onClick={() => void delRec(r.id)}
                        className="icon-btn w-7 h-7 hover:text-[var(--danger)]"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
