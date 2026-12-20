import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, Download, Languages, Loader2, RotateCcw, Search, SlidersHorizontal, Subtitles, Upload, X } from 'lucide-react';
import type { OnlineSubtitleResult, OnlineSubtitleSearchResponse, SubtitleTrack } from '../types';
import { apiFetch } from '../lib/api';
import {
  activeCuesSignature, buildSubtitleTextShadow, DEFAULT_SUB_STYLE, findActiveCues, resolveBilingualLines,
  SUB_COLOR_SWATCHES, SUB_LANG_MODES, SUB_STYLE_PRESETS, type CueIndex, type ParsedVttCue, type SubStylePrefs,
} from '../lib/subtitles';
import { Badge, EmptyState, Modal, SegmentedControl } from './ui';

const stop = (e: React.SyntheticEvent) => e.stopPropagation();
const EN_TRACK_RE = /\b(en|eng|english)\b|英文|英语|英字/i;

/** High-frequency subtitle renderer subscribed directly to <video> -> ZERO parent re-renders. */
export const SubtitleOverlay: React.FC<{
  videoRef: React.RefObject<HTMLVideoElement | null>; streamSrc: string; mode: 'direct' | 'remux'; remuxOffset: number;
  cueIndex: CueIndex; subOffsetSec: number; subStyle: SubStylePrefs; stageFullscreen: boolean;
  nativeVideoFullscreen: boolean; hudVisible: boolean; enabled: boolean; peekZh?: boolean;
}> = ({ videoRef, streamSrc, mode, remuxOffset, cueIndex, subOffsetSec, subStyle, stageFullscreen, nativeVideoFullscreen, hudVisible, enabled, peekZh = false }) => {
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
  const trackIsBilingual = cueIndex.hasChinese && cueIndex.hasForeign;

  const renderGroup = (cues: ParsedVttCue[]) => {
    const { items } = resolveBilingualLines(cues.flatMap((c) => c.lines), subStyle, { trackIsBilingual, peekZh });
    if (!items.length) return null;
    return (
      <div className={`inline-flex flex-col items-center gap-0.5 max-w-[92%] text-center leading-snug tracking-wide ${hasBg ? 'px-4 py-1.5 rounded-2xl backdrop-blur-md shadow-lg' : ''}`}
        style={{
          backgroundColor: hasBg ? `rgba(7,7,9,${(subStyle.bgOpacity / 100).toFixed(2)})` : 'transparent',
          textShadow: shadow,
          ...(stageFullscreen && !hasBg ? { backdropFilter: 'brightness(1.0001)' } : {}),
        }}>
        {items.map((it, i) => (
          <div
            key={`${i}-${it.text}`}
            style={{
              fontSize: `${it.secondary ? secPx : fontPx}px`,
              fontWeight: it.secondary ? Math.max(400, subStyle.fontWeight - 100) : subStyle.fontWeight,
              color: it.peek ? '#FDE68A' : subStyle.color,
              opacity: it.secondary ? 0.86 : 1,
            }}
          >
            {it.text}
          </div>
        ))}
      </div>
    );
  };

  const subZ = stageFullscreen ? 'z-[2147483640]' : 'z-20';

  return (
    <>
      {topCues.length > 0 && (
        <div
          className={`pointer-events-none absolute inset-x-4 ${subZ} flex justify-center transition-transform duration-200 will-change-transform`}
          style={{ top: '1rem', transform: `translate3d(0, ${hudVisible ? '52px' : '0px'}, 0)`, backfaceVisibility: 'hidden' }}
        >
          {renderGroup(topCues)}
        </div>
      )}
      {bottomCues.length > 0 && (
        <div
          className={`pointer-events-none absolute inset-x-4 ${subZ} flex justify-center transition-transform duration-200 will-change-transform`}
          style={{ bottom: `${subStyle.bottomPct}%`, transform: `translate3d(0, ${hudVisible ? '-56px' : '0px'}, 0)`, backfaceVisibility: 'hidden' }}
        >
          {renderGroup(bottomCues)}
        </div>
      )}
    </>
  );
};

export const SubtitleStudio: React.FC<{
  open: boolean; subtitles: SubtitleTrack[]; selectedSubId: string; uploadingSub: boolean; subStyle: SubStylePrefs; subOffsetSec: number;
  cueIndex: CueIndex; stageFullscreen?: boolean;
  onSelectSub: (id: string) => void; onUploadFile: (file: File) => void; onOpenOnlineSearch: (lang?: 'zh' | 'en' | 'all') => void;
  onUpdateStyle: (patch: Partial<SubStylePrefs>) => void; onOffsetChange: (fn: (cur: number) => number) => void; onClose: () => void;
}> = ({ open, subtitles, selectedSubId, uploadingSub, subStyle, subOffsetSec, cueIndex, stageFullscreen = false, onSelectSub, onUploadFile, onOpenOnlineSearch, onUpdateStyle, onOffsetChange, onClose }) => {
  const fileRef = useRef<HTMLInputElement | null>(null);
  if (!open) return null;
  const preview = resolveBilingualLines(['实时字幕效果预览', 'Live Subtitle Preview'], subStyle, { trackIsBilingual: true });
  const pPx = Math.min(24, subStyle.fontSizePx), pSec = Math.max(10, Math.round(pPx * (subStyle.secondaryScale / 100)));
  const missingForeignInTrack = Boolean(selectedSubId && subStyle.langMode === 'en' && cueIndex.cues.length > 0 && !cueIndex.hasForeign);
  const altEnglishTrack = missingForeignInTrack
    ? subtitles.find((s) => s.id !== selectedSubId && (EN_TRACK_RE.test(s.title) || /^en/i.test(s.language)))
    : null;

  return (
    <div onClick={stop} onDoubleClick={stop} onTouchStart={stop} onTouchMove={stop} onTouchEnd={stop}
      style={{ transform: 'translateZ(0)', backfaceVisibility: 'hidden' }}
      className={`keep-dark absolute top-14 right-3 ${stageFullscreen ? 'z-[2147483647]' : 'z-40'} w-[332px] max-w-[calc(100%-24px)] max-h-[calc(100%-108px)] overflow-y-auto rounded-2xl bg-[#111114]/95 backdrop-blur-xl p-4 space-y-3 text-xs text-white shadow-2xl border border-white/12`}>
      <div className="flex items-center justify-between gap-2 pb-2 border-b border-white/[0.08]">
        <span className="font-semibold text-white flex items-center gap-1.5"><SlidersHorizontal className="w-3.5 h-3.5 text-zinc-300" />字幕轨道与样式</span>
        <div className="flex items-center gap-1.5">
          <button type="button" onClick={() => { onUpdateStyle(DEFAULT_SUB_STYLE); onOffsetChange(() => 0); }} className="inline-flex items-center gap-1 text-[11px] text-zinc-400 hover:text-white"><RotateCcw className="w-3 h-3" />默认</button>
          <button type="button" aria-label="关闭字幕设置" onClick={onClose} className="p-1 rounded-full bg-white/[0.06] hover:bg-white/[0.15] text-zinc-300"><X className="w-3.5 h-3.5" /></button>
        </div>
      </div>

      <div className="space-y-2">
        <select aria-label="选择字幕轨道" value={selectedSubId} onChange={(e) => onSelectSub(e.target.value)} className="w-full rounded-xl bg-white/[0.06] border border-white/12 text-white px-3 py-2 text-xs focus:outline-none focus:border-white/30">
          <option value="" className="bg-[#111114] text-white">关闭字幕</option>
          {subtitles.map((s) => <option key={s.id} value={s.id} className="bg-[#111114] text-white">{s.title}</option>)}
        </select>
        <div className="grid grid-cols-2 gap-1.5">
          <button type="button" onClick={() => onOpenOnlineSearch(subStyle.langMode === 'en' ? 'en' : 'zh')} className="py-1.5 px-2.5 rounded-xl bg-white/[0.08] hover:bg-white/[0.15] border border-white/10 text-zinc-100 inline-flex items-center justify-center gap-1.5 transition"><Search className="w-3 h-3" />在线搜字幕</button>
          <button type="button" disabled={uploadingSub} onClick={() => fileRef.current?.click()} className="py-1.5 px-2.5 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] border border-white/10 text-zinc-200 inline-flex items-center justify-center gap-1.5 transition disabled:opacity-50"><Upload className="w-3 h-3" />{uploadingSub ? '转换中...' : '上传本地字幕'}</button>
          <input ref={fileRef} type="file" accept=".srt,.ass,.ssa,.vtt" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) onUploadFile(f); e.target.value = ''; }} />
        </div>
      </div>

      {selectedSubId && (
        <>
          {/* Language Learning Mode: Bilingual / English-Only / Chinese-Only */}
          <div className="space-y-2 pt-2 border-t border-white/[0.08]">
            <div className="flex items-center justify-between text-[11px]">
              <span className="text-zinc-300 font-medium inline-flex items-center gap-1.5">
                <Languages className="w-3.5 h-3.5 text-zinc-400" />语言显示模式
              </span>
              <span className="text-zinc-500 font-mono">快捷键 L</span>
            </div>
            <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-white/[0.05] border border-white/[0.08]">
              {SUB_LANG_MODES.map((m) => {
                const active = subStyle.langMode === m.id;
                return (
                  <button
                    key={m.id}
                    type="button"
                    title={m.desc}
                    onClick={() => onUpdateStyle({ langMode: m.id })}
                    className={`py-1.5 rounded-lg text-xs transition ${
                      active ? 'bg-white text-zinc-950 font-semibold shadow-sm' : 'text-zinc-300 hover:text-white hover:bg-white/[0.08]'
                    }`}
                  >
                    {m.label}
                  </button>
                );
              })}
            </div>

            {missingForeignInTrack && (
              <div className="flex items-center justify-between gap-2 text-[11px] text-amber-200/90 pt-0.5">
                <span className="truncate">当前轨道未含英文字幕</span>
                <div className="flex items-center gap-1.5 shrink-0">
                  {altEnglishTrack && (
                    <button type="button" onClick={() => onSelectSub(altEnglishTrack.id)} className="px-2 py-0.5 rounded-lg bg-white text-zinc-950 font-medium hover:bg-zinc-200 transition">
                      切英文轨
                    </button>
                  )}
                  <button type="button" onClick={() => onOpenOnlineSearch('en')} className="px-2 py-0.5 rounded-lg bg-white/10 hover:bg-white/20 text-white transition">
                    搜英文字幕
                  </button>
                </div>
              </div>
            )}

            {subStyle.langMode === 'bilingual' && (
              <button
                type="button"
                onClick={() => onUpdateStyle({ swapBilingual: !subStyle.swapBilingual })}
                className={`w-full py-1.5 rounded-xl border text-[11px] transition ${subStyle.swapBilingual ? 'bg-white/15 border-white/30 text-white' : 'bg-white/[0.04] border-white/[0.08] text-zinc-300 hover:text-white'}`}
              >
                双语上下互换（英文在上 / 中文在下）：{subStyle.swapBilingual ? '开' : '关'}
              </button>
            )}
          </div>

          <div className="flex items-center gap-1.5 flex-wrap pt-2 border-t border-white/[0.07]">
            {SUB_STYLE_PRESETS.map((p) => <button key={p.label} type="button" onClick={() => onUpdateStyle(p.patch)} className={`px-2.5 py-1 rounded-full transition ${p.accent ? 'bg-amber-400/15 hover:bg-amber-400/25 text-amber-200' : 'bg-white/[0.08] hover:bg-white/[0.16] text-zinc-200'}`}>{p.label}</button>)}
          </div>
          <div className="rounded-xl bg-black/65 border border-white/[0.07] py-2 px-3 flex justify-center overflow-hidden">
            <div className={`inline-flex flex-col items-center gap-0.5 text-center leading-snug ${subStyle.bgOpacity > 0 ? 'px-3 py-1 rounded-xl' : ''}`}
              style={{ backgroundColor: subStyle.bgOpacity > 0 ? `rgba(7,7,9,${(subStyle.bgOpacity / 100).toFixed(2)})` : 'transparent', textShadow: buildSubtitleTextShadow(subStyle.strokeStrength) }}>
              {preview.items.map((it) => <div key={it.text} style={{ fontSize: `${it.secondary ? pSec : pPx}px`, fontWeight: it.secondary ? Math.max(400, subStyle.fontWeight - 100) : subStyle.fontWeight, color: subStyle.color, opacity: it.secondary ? 0.86 : 1 }}>{it.text}</div>)}
            </div>
          </div>
          <div className="space-y-2">
            {([['字号大小', `${subStyle.fontSizePx} px`, subStyle.fontSizePx, 14, 52, 1, 'fontSizePx'], ['距底高度', `${subStyle.bottomPct}%`, subStyle.bottomPct, 4, 42, 1, 'bottomPct'], ['背景黑底', subStyle.bgOpacity === 0 ? '无底框' : `${subStyle.bgOpacity}%`, subStyle.bgOpacity, 0, 85, 5, 'bgOpacity'], ...(subStyle.langMode === 'bilingual' ? [['双语副行', `${subStyle.secondaryScale}%`, subStyle.secondaryScale, 60, 100, 5, 'secondaryScale'] as const] : [])] as const).map(([label, text, val, min, max, step, key]) => (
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
  open: boolean; torrentHash: string; fileIndex: number; fileName: string; initialLang?: 'zh' | 'en' | 'all';
  onClose: () => void; onMounted: (subtitle: SubtitleTrack, label: string) => void;
}> = ({ open, torrentHash, fileIndex, fileName, initialLang = 'zh', onClose, onMounted }) => {
  const [query, setQuery] = useState('');
  const [lang, setLang] = useState<'zh' | 'en' | 'all'>(initialLang);
  const [loading, setLoading] = useState(false);
  const [data, setData] = useState<OnlineSubtitleSearchResponse | null>(null);
  const [error, setError] = useState('');
  const [busyId, setBusyId] = useState('');
  const abortRef = useRef<AbortController | null>(null);
  const autoSearchedRef = useRef(false);
  const keyRef = useRef(`${torrentHash}:${fileIndex}`);
  keyRef.current = `${torrentHash}:${fileIndex}`;

  useEffect(() => { setData(null); setQuery(''); setError(''); setBusyId(''); autoSearchedRef.current = false; }, [torrentHash, fileIndex]);

  const runSearch = useCallback(async (qO?: string, lO?: 'zh' | 'en' | 'all') => {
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
    if (!autoSearchedRef.current) {
      autoSearchedRef.current = true;
      setLang(initialLang);
      void runSearch('', initialLang);
    }
    return () => { abortRef.current?.abort(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, torrentHash, fileIndex, initialLang]);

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
    <Modal open={open} onClose={onClose} maxWidth="2xl" title={<span className="inline-flex items-center gap-2"><Subtitles className="w-4 h-4 text-ink-2" />在线寻找字幕</span>} subtitle={`当前影片：${fileName}`}>
      <div className="px-5 sm:px-6 py-4 border-b border-hairline space-y-3 bg-[var(--surface)] shrink-0">
        <form onSubmit={(e) => { e.preventDefault(); void runSearch(query, lang); }} className="flex items-center gap-2">
          <input type="text" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="输入中/英文片名或集数关键词（如 Shogun S01E04）" className="cv-input flex-1 px-4 py-2 text-xs" />
          <button type="submit" disabled={loading} className="btn-primary px-4 py-2 text-xs shrink-0">{loading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Search className="w-3.5 h-3.5" />}搜索</button>
        </form>
        <div className="flex items-center justify-between gap-3 flex-wrap text-[11px]">
          <SegmentedControl
            size="sm"
            value={lang}
            onChange={(n) => { setLang(n); void runSearch(query, n); }}
            options={[
              { id: 'zh', label: '中文 / 双语优先' },
              { id: 'en', label: '英文字幕优先' },
              { id: 'all', label: '全部语言' },
            ]}
          />
          {data && <span className="text-ink-3">已查源：{data.providersUsed.join(' · ') || '无'}</span>}
        </div>
        {onlyBuiltIn && <div className="border border-hairline bg-[var(--surface-2)] radius-theme px-3.5 py-2 text-[11px] text-ink-2">当前仅启用内置「射手哈希直配」。前往 <strong className="text-ink">设置 → 海报与推送</strong> 填入 Assrt / SubDL / OpenSubtitles Key 可扩展中英文字幕库。</div>}
        {error && <div className="border border-rose-500/30 bg-rose-500/10 radius-theme px-3.5 py-2 text-xs text-rose-300 flex items-center gap-2"><AlertCircle className="w-4 h-4 shrink-0" /><span>{error}</span></div>}
        {data && data.errors.length > 0 && <div className="text-[11px] text-ink-3">部分源提示：{data.errors.join('；')}</div>}
      </div>
      <div className="flex-1 overflow-y-auto px-5 sm:px-6 py-4 space-y-2.5">
        {loading ? (
          <div className="py-16 text-center space-y-2"><Loader2 className="w-6 h-6 text-ink-3 animate-spin mx-auto" /><div className="text-xs text-ink-2">正在并发检索多源字幕库...</div></div>
        ) : !data?.results.length ? (
          <EmptyState icon={<Subtitles className="w-5 h-5" />} title="暂未匹配到在线字幕" description="尝试换用英文原名重新搜索，或在设置中补充 SubDL / OpenSubtitles / Assrt Key。" />
        ) : data.results.map((item) => (
          <div key={item.id} className="cv-card p-3.5 flex items-center justify-between gap-4">
            <div className="min-w-0 flex-1 space-y-1.5">
              <div className="text-xs font-medium text-ink break-all leading-snug">{item.title}</div>
              <div className="flex items-center gap-1.5 flex-wrap text-[11px]">
                <Badge tone={PROVIDER_TONE[item.provider]}>{item.providerLabel}</Badge>
                <Badge>{item.language}</Badge><Badge className="font-mono">{item.format}</Badge>
                {typeof item.downloads === 'number' && item.downloads > 0 && <span className="text-ink-3 font-mono-num">{item.downloads} 次下载</span>}
              </div>
            </div>
            <button type="button" disabled={Boolean(busyId)} onClick={() => void handleMount(item)} className="btn-primary px-3.5 py-2 text-xs shrink-0">
              {busyId === item.id ? <><Loader2 className="w-3.5 h-3.5 animate-spin" />挂载中</> : <><Download className="w-3.5 h-3.5" />一键挂载</>}
            </button>
          </div>
        ))}
      </div>
    </Modal>
  );
};
