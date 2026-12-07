import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, Download, Loader2, RotateCcw, Search, SlidersHorizontal, Subtitles, Upload, X } from 'lucide-react';
import type { OnlineSubtitleResult, OnlineSubtitleSearchResponse, SubtitleTrack } from '../types';
import { apiFetch } from '../lib/api';
import {
  activeCuesSignature, buildSubtitleTextShadow, DEFAULT_SUB_STYLE, findActiveCues, resolveBilingualLines,
  SUB_COLOR_SWATCHES, SUB_STYLE_PRESETS, type CueIndex, type ParsedVttCue, type SubStylePrefs,
} from '../lib/subtitles';
import { Badge, EmptyState, Modal, SegmentedControl } from './ui';

const stop = (e: React.SyntheticEvent) => e.stopPropagation();

/** High-frequency subtitle renderer subscribed directly to <video> -> ZERO parent re-renders. */
export const SubtitleOverlay: React.FC<{
  videoRef: React.RefObject<HTMLVideoElement | null>; streamSrc: string; mode: 'direct' | 'remux'; remuxOffset: number;
  cueIndex: CueIndex; subOffsetSec: number; subStyle: SubStylePrefs; stageFullscreen: boolean;
  nativeVideoFullscreen: boolean; hudVisible: boolean; enabled: boolean;
}> = ({ videoRef, streamSrc, mode, remuxOffset, cueIndex, subOffsetSec, subStyle, stageFullscreen, nativeVideoFullscreen, hudVisible, enabled }) => {
  const [activeCues, setActiveCues] = useState<ParsedVttCue[]>([]);
  const lastSigRef = useRef('');

  useEffect(() => {
    const v = videoRef.current;
    if (!enabled || nativeVideoFullscreen || !cueIndex.cues.length || !v) {
      if (lastSigRef.current) { lastSigRef.current = ''; setActiveCues([]); }
      return;
    }
    let rafId = 0, rvfcId = 0;
    const vAny = v as HTMLVideoElement & { requestVideoFrameCallback?: (cb: () => void) => number; cancelVideoFrameCallback?: (id: number) => void };
    const sync = () => {
      const matched = findActiveCues(cueIndex, mode === 'remux' ? remuxOffset + (v.currentTime || 0) : v.currentTime || 0, subOffsetSec);
      const sig = activeCuesSignature(matched);
      if (sig !== lastSigRef.current) { lastSigRef.current = sig; setActiveCues(matched); }
    };
    const tick = () => {
      sync();
      if (!v.paused && !v.ended) {
        if (vAny.requestVideoFrameCallback) rvfcId = vAny.requestVideoFrameCallback(tick);
        else rafId = window.requestAnimationFrame(tick);
      }
    };
    const startLoop = () => { if (rafId) window.cancelAnimationFrame(rafId); if (rvfcId && vAny.cancelVideoFrameCallback) vAny.cancelVideoFrameCallback(rvfcId); tick(); };
    sync();
    if (!v.paused && !v.ended) startLoop();
    const evs: Array<[string, () => void]> = [['play', startLoop], ['playing', startLoop], ['seeked', sync], ['timeupdate', sync]];
    evs.forEach(([e, fn]) => v.addEventListener(e, fn));
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      if (rvfcId && vAny.cancelVideoFrameCallback) vAny.cancelVideoFrameCallback(rvfcId);
      evs.forEach(([e, fn]) => v.removeEventListener(e, fn));
    };
  }, [videoRef, streamSrc, mode, remuxOffset, cueIndex, subOffsetSec, enabled, nativeVideoFullscreen]);

  if (!enabled || nativeVideoFullscreen || !activeCues.length) return null;
  const topCues = activeCues.filter((c) => c.alignTop), bottomCues = activeCues.filter((c) => !c.alignTop);
  const fontPx = Math.round(subStyle.fontSizePx * (stageFullscreen ? 1.35 : 1));
  const secPx = Math.max(11, Math.round(fontPx * (subStyle.secondaryScale / 100)));
  const shadow = buildSubtitleTextShadow(subStyle.strokeStrength), hasBg = subStyle.bgOpacity > 0;

  const renderGroup = (cues: ParsedVttCue[]) => {
    const { items } = resolveBilingualLines(cues.flatMap((c) => c.lines), subStyle);
    if (!items.length) return null;
    return (
      <div className={`inline-flex flex-col items-center gap-0.5 max-w-[92%] text-center leading-snug tracking-wide ${hasBg ? 'px-4 py-1.5 rounded-2xl backdrop-blur-md shadow-lg' : ''}`}
        style={{ backgroundColor: hasBg ? `rgba(7,7,9,${(subStyle.bgOpacity / 100).toFixed(2)})` : 'transparent', textShadow: shadow }}>
        {items.map((it, i) => (
          <div key={`${i}-${it.text}`} style={{ fontSize: `${it.secondary ? secPx : fontPx}px`, fontWeight: it.secondary ? Math.max(400, subStyle.fontWeight - 100) : subStyle.fontWeight, color: subStyle.color, opacity: it.secondary ? 0.86 : 1 }}>{it.text}</div>
        ))}
      </div>
    );
  };

  return (
    <>
      {topCues.length > 0 && <div className="pointer-events-none absolute inset-x-4 z-20 flex justify-center transition-transform duration-200 will-change-transform" style={{ top: '1rem', transform: hudVisible ? 'translateY(52px)' : 'translateY(0)' }}>{renderGroup(topCues)}</div>}
      {bottomCues.length > 0 && <div className="pointer-events-none absolute inset-x-4 z-20 flex justify-center transition-transform duration-200 will-change-transform" style={{ bottom: `${subStyle.bottomPct}%`, transform: hudVisible ? 'translateY(-56px)' : 'translateY(0)' }}>{renderGroup(bottomCues)}</div>}
    </>
  );
};

export const SubtitleStudio: React.FC<{
  open: boolean; subtitles: SubtitleTrack[]; selectedSubId: string; uploadingSub: boolean; subStyle: SubStylePrefs; subOffsetSec: number;
  onSelectSub: (id: string) => void; onUploadFile: (file: File) => void; onOpenOnlineSearch: () => void;
  onUpdateStyle: (patch: Partial<SubStylePrefs>) => void; onOffsetChange: (fn: (cur: number) => number) => void; onClose: () => void;
}> = ({ open, subtitles, selectedSubId, uploadingSub, subStyle, subOffsetSec, onSelectSub, onUploadFile, onOpenOnlineSearch, onUpdateStyle, onOffsetChange, onClose }) => {
  const fileRef = useRef<HTMLInputElement | null>(null);
  if (!open) return null;
  const preview = resolveBilingualLines(['实时字幕效果预览', 'Live Subtitle Preview'], subStyle);
  const pPx = Math.min(24, subStyle.fontSizePx), pSec = Math.max(10, Math.round(pPx * (subStyle.secondaryScale / 100)));

  return (
    <div onClick={stop} onDoubleClick={stop} onTouchStart={stop} onTouchMove={stop} onTouchEnd={stop}
      className="absolute top-14 right-3 z-40 w-[328px] max-w-[calc(100%-24px)] max-h-[calc(100%-108px)] overflow-y-auto cinema-glass rounded-2xl p-4 space-y-3 text-xs shadow-2xl border border-white/15">
      <div className="flex items-center justify-between gap-2 pb-2 border-b border-white/[0.08]">
        <span className="font-semibold text-white flex items-center gap-1.5"><SlidersHorizontal className="w-3.5 h-3.5 text-zinc-300" />字幕轨道与样式</span>
        <div className="flex items-center gap-1.5">
          <button type="button" onClick={() => { onUpdateStyle(DEFAULT_SUB_STYLE); onOffsetChange(() => 0); }} className="inline-flex items-center gap-1 text-[11px] text-zinc-400 hover:text-white"><RotateCcw className="w-3 h-3" />默认</button>
          <button type="button" aria-label="关闭字幕设置" onClick={onClose} className="p-1 rounded-full bg-white/[0.06] hover:bg-white/[0.15] text-zinc-300"><X className="w-3.5 h-3.5" /></button>
        </div>
      </div>

      <div className="space-y-2">
        <select aria-label="选择字幕轨道" value={selectedSubId} onChange={(e) => onSelectSub(e.target.value)} className="cinema-input w-full px-3 py-2 text-xs">
          <option value="">关闭字幕</option>
          {subtitles.map((s) => <option key={s.id} value={s.id}>{s.title}</option>)}
        </select>
        <div className="grid grid-cols-2 gap-1.5">
          <button type="button" onClick={onOpenOnlineSearch} className="py-1.5 px-2.5 rounded-xl bg-sky-500/15 hover:bg-sky-500/25 border border-sky-400/30 text-sky-200 inline-flex items-center justify-center gap-1.5 transition"><Search className="w-3 h-3" />在线搜字幕</button>
          <button type="button" disabled={uploadingSub} onClick={() => fileRef.current?.click()} className="py-1.5 px-2.5 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] border border-white/10 text-zinc-200 inline-flex items-center justify-center gap-1.5 transition disabled:opacity-50"><Upload className="w-3 h-3" />{uploadingSub ? '转换中...' : '上传本地字幕'}</button>
          <input ref={fileRef} type="file" accept=".srt,.ass,.ssa,.vtt" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) onUploadFile(f); e.target.value = ''; }} />
        </div>
      </div>

      {selectedSubId && (
        <>
          <div className="flex items-center gap-1.5 flex-wrap pt-1 border-t border-white/[0.07]">
            {SUB_STYLE_PRESETS.map((p) => <button key={p.label} type="button" onClick={() => onUpdateStyle(p.patch)} className={`px-2.5 py-1 rounded-full transition ${p.accent ? 'bg-amber-400/15 hover:bg-amber-400/25 text-amber-200' : 'bg-white/[0.08] hover:bg-white/[0.16] text-zinc-200'}`}>{p.label}</button>)}
          </div>
          <div className="rounded-xl bg-black/60 border border-white/[0.06] py-2 px-3 flex justify-center overflow-hidden">
            <div className={`inline-flex flex-col items-center gap-0.5 text-center leading-snug ${subStyle.bgOpacity > 0 ? 'px-3 py-1 rounded-xl' : ''}`}
              style={{ backgroundColor: subStyle.bgOpacity > 0 ? `rgba(7,7,9,${(subStyle.bgOpacity / 100).toFixed(2)})` : 'transparent', textShadow: buildSubtitleTextShadow(subStyle.strokeStrength) }}>
              {preview.items.map((it) => <div key={it.text} style={{ fontSize: `${it.secondary ? pSec : pPx}px`, fontWeight: it.secondary ? Math.max(400, subStyle.fontWeight - 100) : subStyle.fontWeight, color: subStyle.color, opacity: it.secondary ? 0.86 : 1 }}>{it.text}</div>)}
            </div>
          </div>
          <div className="space-y-2">
            {([['字号大小', `${subStyle.fontSizePx} px`, subStyle.fontSizePx, 14, 52, 1, 'fontSizePx'], ['距底高度', `${subStyle.bottomPct}%`, subStyle.bottomPct, 4, 42, 1, 'bottomPct'], ['背景黑底', subStyle.bgOpacity === 0 ? '无底框' : `${subStyle.bgOpacity}%`, subStyle.bgOpacity, 0, 85, 5, 'bgOpacity'], ['双语副行', `${subStyle.secondaryScale}%`, subStyle.secondaryScale, 60, 100, 5, 'secondaryScale']] as const).map(([label, text, val, min, max, step, key]) => (
              <div key={key} className="space-y-0.5">
                <div className="flex justify-between text-zinc-400 tabular-nums text-[11px]"><span>{label}</span><span className="text-white">{text}</span></div>
                <input type="range" aria-label={label} min={min} max={max} step={step} value={val} onChange={(e) => onUpdateStyle({ [key]: Number(e.target.value) })} className="w-full accent-white cursor-pointer" />
              </div>
            ))}
          </div>
          <div className="space-y-2 pt-2 border-t border-white/[0.07]">
            <div className="flex items-center justify-between gap-2">
              <span className="text-zinc-400">颜色</span>
              <div className="flex items-center gap-1.5">
                {SUB_COLOR_SWATCHES.map((sw) => <button key={sw.hex} type="button" aria-label={sw.label} title={sw.label} onClick={() => onUpdateStyle({ color: sw.hex })} className={`w-5 h-5 rounded-full border transition ${subStyle.color.toLowerCase() === sw.hex.toLowerCase() ? 'border-white scale-110 ring-2 ring-white/40' : 'border-white/20 hover:scale-105'}`} style={{ backgroundColor: sw.hex }} />)}
                <label title="自定义颜色" className="w-5 h-5 rounded-full border border-white/25 overflow-hidden cursor-pointer bg-gradient-to-tr from-rose-400 via-amber-300 to-sky-400"><input type="color" aria-label="自定义字幕颜色" value={subStyle.color} onChange={(e) => onUpdateStyle({ color: e.target.value })} className="opacity-0 w-full h-full cursor-pointer" /></label>
              </div>
            </div>
            {([['描边', subStyle.strokeStrength, [[0, '无'], [1, '细'], [2, '标准'], [3, '重']], (v: number) => onUpdateStyle({ strokeStrength: v as 0 | 1 | 2 | 3 })], ['字重', subStyle.fontWeight, [[400, '细'], [500, '常规'], [600, '加粗'], [700, '特粗']], (v: number) => onUpdateStyle({ fontWeight: v as 400 | 500 | 600 | 700 })]] as const).map(([label, cur, opts, set]) => (
              <div key={label} className="flex items-center justify-between gap-2">
                <span className="text-zinc-400">{label}</span>
                <div className="flex gap-1">{opts.map(([val, txt]) => <button key={val} type="button" onClick={() => set(val)} className={`px-2 py-0.5 rounded-full transition ${cur === val ? 'bg-white text-zinc-950 font-medium' : 'bg-white/[0.08] text-zinc-300 hover:bg-white/[0.15]'}`}>{txt}</button>)}</div>
              </div>
            ))}
            <div className="grid grid-cols-2 gap-1.5 pt-0.5">
              <button type="button" onClick={() => onUpdateStyle({ zhOnly: !subStyle.zhOnly })} className={`py-1 rounded-full border transition ${subStyle.zhOnly ? 'bg-amber-400/20 border-amber-400/40 text-amber-200' : 'bg-white/[0.06] border-white/10 text-zinc-300 hover:text-white'}`}>仅看中文：{subStyle.zhOnly ? '开' : '关'}</button>
              <button type="button" onClick={() => onUpdateStyle({ swapBilingual: !subStyle.swapBilingual })} className={`py-1 rounded-full border transition ${subStyle.swapBilingual ? 'bg-white/15 border-white/30 text-white' : 'bg-white/[0.06] border-white/10 text-zinc-300 hover:text-white'}`}>上下互换：{subStyle.swapBilingual ? '开' : '关'}</button>
            </div>
          </div>
          <div className="space-y-1.5 pt-2 border-t border-white/[0.07]">
            <div className="flex items-center justify-between text-zinc-400 tabular-nums"><span>时间轴同步</span><strong className="text-white">{subOffsetSec >= 0 ? `+${subOffsetSec.toFixed(1)}s` : `${subOffsetSec.toFixed(1)}s`}</strong></div>
            <div className="grid grid-cols-7 gap-1">{[-1, -0.5, -0.1, 0, 0.1, 0.5, 1].map((d) => <button key={d} type="button" onClick={() => onOffsetChange((o) => (d === 0 ? 0 : Number((o + d).toFixed(1))))} className={`py-1 rounded-lg text-[11px] tabular-nums transition ${d === 0 ? 'bg-white/[0.14] text-white' : 'bg-white/[0.06] text-zinc-300 hover:bg-white/[0.14]'}`}>{d === 0 ? '0' : d > 0 ? `+${d}` : d}</button>)}</div>
          </div>
        </>
      )}
    </div>
  );
};

const PROVIDER_TONE = { shooter: 'emerald', assrt: 'amber', subdl: 'sky', opensubtitles: 'ivory' } as const;

export const OnlineSubModal: React.FC<{
  open: boolean; torrentHash: string; fileIndex: number; fileName: string;
  onClose: () => void; onMounted: (subtitle: SubtitleTrack, label: string) => void;
}> = ({ open, torrentHash, fileIndex, fileName, onClose, onMounted }) => {
  const [query, setQuery] = useState('');
  const [lang, setLang] = useState<'zh' | 'all'>('zh');
  const [loading, setLoading] = useState(false);
  const [data, setData] = useState<OnlineSubtitleSearchResponse | null>(null);
  const [error, setError] = useState('');
  const [busyId, setBusyId] = useState('');
  const abortRef = useRef<AbortController | null>(null);
  const autoSearchedRef = useRef(false);
  const keyRef = useRef(`${torrentHash}:${fileIndex}`);
  keyRef.current = `${torrentHash}:${fileIndex}`;

  useEffect(() => { setData(null); setQuery(''); setError(''); setBusyId(''); autoSearchedRef.current = false; }, [torrentHash, fileIndex]);

  const runSearch = useCallback(async (qO?: string, lO?: 'zh' | 'all') => {
    abortRef.current?.abort();
    const ctrl = new AbortController(); abortRef.current = ctrl;
    setLoading(true); setError('');
    try {
      const p = new URLSearchParams({ lang: lO ?? lang }), qVal = (qO !== undefined ? qO : query).trim();
      if (qVal) p.set('q', qVal);
      const res = await apiFetch<OnlineSubtitleSearchResponse>(`/api/stream/${encodeURIComponent(torrentHash)}/${fileIndex}/subtitles/search?${p}`, { signal: ctrl.signal });
      if (ctrl.signal.aborted) return;
      setData(res);
      if (!qVal && res.query) setQuery(res.query);
    } catch (err) { if (!ctrl.signal.aborted) setError(err instanceof Error ? err.message : '在线搜索字幕失败'); }
    finally { if (!ctrl.signal.aborted) setLoading(false); }
  }, [torrentHash, fileIndex, query, lang]);

  useEffect(() => {
    if (!open) { abortRef.current?.abort(); autoSearchedRef.current = false; return; }
    if (!autoSearchedRef.current) { autoSearchedRef.current = true; void runSearch('', lang); }
    return () => { abortRef.current?.abort(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, torrentHash, fileIndex]);

  const handleMount = async (item: OnlineSubtitleResult) => {
    const reqKey = keyRef.current;
    setBusyId(item.id); setError('');
    try {
      const res = await apiFetch<{ ok: boolean; subtitle: SubtitleTrack }>(`/api/stream/${encodeURIComponent(torrentHash)}/${fileIndex}/subtitles/download`, {
        method: 'POST', body: JSON.stringify({ provider: item.provider, providerId: item.providerId, title: item.title, downloadUrl: item.downloadUrl, fileHint: item.fileHint }),
      });
      if (keyRef.current !== reqKey) return;
      onMounted(res.subtitle, `${item.providerLabel} · ${item.title}`); onClose();
    } catch (err) { if (keyRef.current === reqKey) setError(err instanceof Error ? err.message : '在线挂载失败'); }
    finally { if (keyRef.current === reqKey) setBusyId(''); }
  };

  const onlyBuiltIn = data && !data.configuredProviders.assrt && !data.configuredProviders.subdl && !data.configuredProviders.opensubtitles;

  return (
    <Modal open={open} onClose={onClose} maxWidth="2xl" title={<span className="inline-flex items-center gap-2"><Subtitles className="w-4 h-4 text-sky-300" />在线寻找中文字幕</span>} subtitle={`当前影片：${fileName}`}>
      <div className="px-5 sm:px-6 py-4 border-b border-white/[0.06] space-y-3 bg-white/[0.02] shrink-0">
        <form onSubmit={(e) => { e.preventDefault(); void runSearch(query, lang); }} className="flex items-center gap-2">
          <input type="text" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="输入中/英文片名或集数关键词（如 Shogun S01E04）" className="cinema-input flex-1 px-4 py-2 text-xs" />
          <button type="submit" disabled={loading} className="btn-ivory px-4 py-2 text-xs shrink-0">{loading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Search className="w-3.5 h-3.5" />}搜索</button>
        </form>
        <div className="flex items-center justify-between gap-3 flex-wrap text-[11px]">
          <SegmentedControl size="sm" value={lang} onChange={(n) => { setLang(n); void runSearch(query, n); }} options={[{ id: 'zh', label: '中文字幕优先' }, { id: 'all', label: '全部语言' }]} />
          {data && <span className="text-zinc-400">已查源：{data.providersUsed.join(' · ') || '无'}</span>}
        </div>
        {onlyBuiltIn && <div className="rounded-2xl bg-amber-500/10 border border-amber-400/25 px-3.5 py-2 text-[11px] text-amber-200">当前仅启用内置「射手哈希直配」。前往 <strong className="text-amber-100">设置 → 海报、字幕与推送</strong> 填入 Assrt / SubDL Token 可扩展词库。</div>}
        {error && <div className="rounded-2xl bg-rose-500/10 border border-rose-500/30 px-3.5 py-2 text-xs text-rose-200 flex items-center gap-2"><AlertCircle className="w-4 h-4 shrink-0" /><span>{error}</span></div>}
        {data && data.errors.length > 0 && <div className="text-[11px] text-zinc-400">部分源提示：{data.errors.join('；')}</div>}
      </div>
      <div className="flex-1 overflow-y-auto px-5 sm:px-6 py-4 space-y-2.5">
        {loading ? (
          <div className="py-16 text-center space-y-2"><Loader2 className="w-6 h-6 text-zinc-400 animate-spin mx-auto" /><div className="text-xs text-zinc-300">正在并发检索多源字幕库...</div></div>
        ) : !data?.results.length ? (
          <EmptyState icon={<Subtitles className="w-5 h-5" />} title="暂未匹配到在线字幕" description="尝试换用英文原名重新搜索，或在设置中补充 Assrt / SubDL Key。" />
        ) : data.results.map((item) => (
          <div key={item.id} className="rounded-2xl bg-white/[0.03] hover:bg-white/[0.06] border border-white/[0.075] p-3.5 flex items-center justify-between gap-4 transition">
            <div className="min-w-0 flex-1 space-y-1.5">
              <div className="text-xs font-medium text-white break-all leading-snug">{item.title}</div>
              <div className="flex items-center gap-1.5 flex-wrap text-[11px]">
                <Badge tone={PROVIDER_TONE[item.provider]}>{item.providerLabel}</Badge>
                <Badge>{item.language}</Badge><Badge className="font-mono">{item.format}</Badge>
                {typeof item.downloads === 'number' && item.downloads > 0 && <span className="text-zinc-400 tabular-nums">{item.downloads} 次下载</span>}
              </div>
            </div>
            <button type="button" disabled={Boolean(busyId)} onClick={() => void handleMount(item)} className="btn-ivory px-3.5 py-2 text-xs shrink-0">
              {busyId === item.id ? <><Loader2 className="w-3.5 h-3.5 animate-spin" />挂载中</> : <><Download className="w-3.5 h-3.5" />一键挂载</>}
            </button>
          </div>
        ))}
      </div>
    </Modal>
  );
};
