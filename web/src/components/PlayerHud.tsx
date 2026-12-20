import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity, ArrowLeft, Check, ChevronRight, Copy, ExternalLink, FastForward, Film,
  Keyboard, Languages, Loader2, Maximize2, Minimize2, Pause, PictureInPicture2, Play,
  RectangleHorizontal, Repeat, RotateCcw, RotateCw, Search, Settings, SkipForward,
  SlidersHorizontal, Sparkles, SunMedium, Volume1, Volume2, VolumeX, X,
} from 'lucide-react';
import type { DownloadLiveStatus, ProbeResponse } from '../types';
import { copyToClipboard, formatDuration, formatSpeed } from '../lib/api';
import type { SubLangMode } from '../lib/subtitles';

export const PLAYBACK_SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2] as const;
export const SKIP_INTRO_PRESETS = [60, 85, 90, 120] as const;

export interface PictureLabPrefs {
  brightness: number;
  contrast: number;
  saturation: number;
}

export const DEFAULT_PICTURE_LAB: PictureLabPrefs = {
  brightness: 100,
  contrast: 100,
  saturation: 100,
};

export function buildVideoFilterCss(p: PictureLabPrefs): string | undefined {
  if (p.brightness === 100 && p.contrast === 100 && p.saturation === 100) return undefined;
  return `brightness(${p.brightness}%) contrast(${p.contrast}%) saturate(${p.saturation}%)`;
}

export const ExternalLinksRow: React.FC<{
  urls: ProbeResponse['urls']; compact?: boolean; onNotify: (msg: string, isErr?: boolean) => void;
}> = ({ urls, compact, onNotify }) => {
  const [copied, setCopied] = useState(false);
  const copyTimer = useRef(0);
  useEffect(() => () => { if (copyTimer.current) window.clearTimeout(copyTimer.current); }, []);
  const players = [
    ['PotPlayer', urls.potplayer], ['IINA', urls.iina], ['MPV', urls.mpv],
    ['Infuse', urls.infuse], ['VLC', urls.vlc], ['nPlayer', urls.nplayer],
  ] as const;
  const copy = async () => {
    if (await copyToClipboard(urls.direct)) {
      setCopied(true);
      if (copyTimer.current) window.clearTimeout(copyTimer.current);
      copyTimer.current = window.setTimeout(() => setCopied(false), 2000);
      onNotify('已复制 12 小时有效直链');
    } else onNotify('复制失败，请检查剪贴板权限', true);
  };
  return (
    <div className={compact ? 'space-y-2' : 'pt-3.5 border-t border-white/[0.07] flex items-center gap-2 flex-wrap'}>
      {!compact && <span className="text-[11px] text-zinc-400 mr-1">本地播放器：</span>}
      <div className={compact ? 'grid grid-cols-2 gap-1.5' : 'contents'}>
        {players.map(([l, href]) => (
          <a key={l} href={href} className={compact ? 'inline-flex items-center justify-center gap-1 py-1.5 rounded-xl bg-white/[0.06] hover:bg-white/[0.14] border border-white/[0.08] text-xs text-zinc-100 transition' : 'btn-ghost px-3 py-1 text-[11px]'}>
            <ExternalLink className="w-3 h-3 text-zinc-400" />{l}
          </a>
        ))}
      </div>
      <button type="button" onClick={() => void copy()} className={compact ? 'w-full btn-ghost py-1.5 text-xs' : 'btn-ghost px-3 py-1 text-[11px]'}>
        {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
        {copied ? '已复制直链 (12h)' : '复制直链 (VidHub)'}
      </button>
    </div>
  );
};

type HudPopover = 'none' | 'speed' | 'audio' | 'external' | 'shortcuts' | 'picture' | 'skip' | 'more';
export type AspectMode = 'contain' | 'cover' | 'fill';

export interface PlayerHudActions {
  back: () => void;
  togglePlay: () => void;
  seekBy: (d: number) => void;
  seekTo: (s: number) => void;
  switchMode: (m: 'direct' | 'remux', atSec: number) => void;
  selectAudio: (i: number, atSec: number) => void;
  selectRate: (r: number) => void;
  cycleAspect: () => void;
  setSkipIntroSec: (sec: number) => void;
  updatePictureLab: (patch: Partial<PictureLabPrefs>) => void;
  resetPictureLab: () => void;
  toggleSubStudio: () => void;
  cycleSubLang: () => void;
  openOnlineSub: (lang?: 'zh' | 'en' | 'all') => void;
  toggleFullscreen: () => void;
  toggleEpisodes: () => void;
  selectEpisode: (i: number) => void;
  markWatchedNext: () => void;
  keepChrome: (hold: boolean) => void;
  persistVol: (v: number, m: boolean) => void;
  setPlaying: (p: boolean) => void;
  notify: (m: string, err?: boolean) => void;
}

export interface PlayerHudProps {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  streamSrc: string;
  probeData: ProbeResponse;
  displayTitle: string;
  mode: 'direct' | 'remux';
  remuxOffset: number;
  audioTrack: number;
  playbackRate: number;
  aspectMode: AspectMode;
  skipIntroSec: number;
  pictureLab: PictureLabPrefs;
  liveDownload: DownloadLiveStatus | null;
  hasSubtitle: boolean;
  subLangMode: SubLangMode;
  subStudioOpen: boolean;
  stageFullscreen: boolean;
  controlsVisible: boolean;
  gestureHud: string;
  longPress2x: boolean;
  episodesCount: number;
  episodeDrawerOpen: boolean;
  nextEpisode: { index: number; label: string; existsOnDisk: boolean } | null;
  actions: PlayerHudActions;
}

const stop = (e: React.SyntheticEvent) => e.stopPropagation();
const iconBtn = 'min-w-[34px] min-h-[34px] rounded-full flex items-center justify-center hover:bg-white/15 transition';

export const PlayerHud: React.FC<PlayerHudProps> = ({
  videoRef, streamSrc, probeData, displayTitle, mode, remuxOffset, audioTrack, playbackRate, aspectMode,
  skipIntroSec, pictureLab, liveDownload, hasSubtitle, subLangMode, subStudioOpen, stageFullscreen, controlsVisible,
  gestureHud, longPress2x, episodesCount, episodeDrawerOpen, nextEpisode, actions,
}) => {
  const scrubRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<number | null>(null);
  const actRef = useRef(actions);
  actRef.current = actions;
  const abLoopRef = useRef<{ a: number | null; b: number | null }>({ a: null, b: null });
  const lastLoopJumpRef = useRef(0);
  const timeSecRef = useRef(remuxOffset);

  const [timeSec, setTimeSec] = useState(remuxOffset);
  const [durationSec, setDurationSec] = useState(probeData.probe.durationSec || 0);
  const [bufferedSec, setBufferedSec] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isBuffering, setIsBuffering] = useState(false);
  const [ended, setEnded] = useState(false);
  const [vol, setVol] = useState({ v: 1, m: false });
  const [hoverSeek, setHoverSeek] = useState<{ pct: number; sec: number } | null>(null);
  const [dragSec, setDragSec] = useState<number | null>(null);
  const [popover, setPopover] = useState<HudPopover>('none');
  const [nextDismissed, setNextDismissed] = useState(false);
  const [countdown, setCountdown] = useState<number | null>(null);
  const [abLoop, setAbLoop] = useState<{ a: number | null; b: number | null }>({ a: null, b: null });

  abLoopRef.current = abLoop;
  timeSecRef.current = timeSec;

  useEffect(() => {
    dragRef.current = null;
    setEnded(false);
    setNextDismissed(false);
    setCountdown(null);
    setDragSec(null);
    setPopover('none');
    setAbLoop({ a: null, b: null });
    setDurationSec(probeData.probe.durationSec || 0);
  }, [probeData.relativePath, probeData.probe.durationSec]);

  useEffect(() => {
    if (subStudioOpen) setPopover('none');
  }, [subStudioOpen]);

  useEffect(() => { actRef.current.keepChrome(popover !== 'none' || dragSec !== null); }, [popover, dragSec]);

  useEffect(() => {
    if (dragSec === null) return;
    const onUp = () => {
      const t = dragRef.current;
      if (t !== null) { dragRef.current = null; setDragSec(null); actRef.current.seekTo(t); }
    };
    window.addEventListener('pointerup', onUp);
    return () => window.removeEventListener('pointerup', onUp);
  }, [dragSec]);

  useEffect(() => {
    if (!ended || nextDismissed || !nextEpisode?.existsOnDisk) { setCountdown(null); return; }
    let left = 8;
    setCountdown(left);
    const id = window.setInterval(() => {
      left -= 1;
      if (left <= 0) { window.clearInterval(id); setCountdown(null); actRef.current.selectEpisode(nextEpisode.index); }
      else setCountdown(left);
    }, 1000);
    return () => window.clearInterval(id);
  }, [ended, nextDismissed, nextEpisode?.index, nextEpisode?.existsOnDisk]);

  const toggleAbLoop = useCallback(() => {
    const v = videoRef.current;
    const now = v && Number.isFinite(v.currentTime)
      ? (mode === 'remux' ? remuxOffset + v.currentTime : v.currentTime)
      : timeSecRef.current;
    const cur = abLoopRef.current;
    if (cur.a === null) {
      setAbLoop({ a: now, b: null });
      actRef.current.notify(`已设 A 点 (${formatDuration(now)})，再按设定终点 B`);
    } else if (cur.b === null) {
      if (Math.abs(now - cur.a) < 0.8) {
        actRef.current.notify('请播放或拖动至少 1 秒后再设定终点 B', true);
        return;
      }
      const start = Math.min(cur.a, now);
      const end = Math.max(cur.a, now);
      setAbLoop({ a: start, b: end });
      actRef.current.notify(`A-B 片段循环已开启：${formatDuration(start)} – ${formatDuration(end)}`);
    } else {
      setAbLoop({ a: null, b: null });
      actRef.current.notify('已关闭 A-B 循环复读');
    }
  }, [videoRef, mode, remuxOffset]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && popover !== 'none') {
        e.stopPropagation();
        setPopover('none');
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey || document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      const t = e.target as HTMLElement | null;
      if (t && (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable)) return;
      const k = e.key.toLowerCase();
      if (k === 'b') { e.preventDefault(); toggleAbLoop(); }
      else if (k === 'p') { e.preventDefault(); setPopover((c) => (c === 'picture' ? 'none' : 'picture')); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [popover, toggleAbLoop]);

  // Direct DOM subscription to <video> -> ZERO parent PlayerPage re-renders!
  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    const syncTime = () => {
      const cur = mode === 'remux' ? remuxOffset + (v.currentTime || 0) : v.currentTime || 0;
      setTimeSec(cur);
      const loop = abLoopRef.current;
      if (loop.a !== null && loop.b !== null && cur >= loop.b) {
        const cooldown = mode === 'remux' ? 1500 : 350;
        if (Date.now() - lastLoopJumpRef.current > cooldown) {
          lastLoopJumpRef.current = Date.now();
          if (mode === 'direct') {
            v.currentTime = loop.a;
            if (v.paused && !v.ended) void v.play();
          } else {
            actRef.current.seekTo(loop.a);
          }
        }
      }
    };
    const syncDur = () => { if (Number.isFinite(v.duration) && v.duration > 0) setDurationSec(v.duration); };
    const syncBuf = () => {
      if (v.buffered.length) {
        const e = v.buffered.end(v.buffered.length - 1);
        setBufferedSec(mode === 'remux' ? remuxOffset + e : e);
      }
    };
    const syncVol = () => { setVol({ v: v.volume, m: v.muted }); actRef.current.persistVol(v.volume, v.muted); };
    const onPlay = () => { setIsPlaying(true); setIsBuffering(false); setEnded(false); actRef.current.setPlaying(true); };
    const onPause = () => { setIsPlaying(false); syncTime(); actRef.current.setPlaying(false); };
    const onEnd = () => { setIsPlaying(false); setEnded(true); syncTime(); actRef.current.setPlaying(false); };
    if (mode === 'remux' && v.readyState === 0) { setTimeSec(remuxOffset); setBufferedSec(remuxOffset); } else { syncTime(); syncBuf(); }
    syncDur(); setVol({ v: v.volume, m: v.muted }); setIsPlaying(!v.paused);
    const map: Array<[string, () => void]> = [
      ['timeupdate', syncTime], ['seeked', syncTime], ['loadedmetadata', syncDur], ['durationchange', syncDur],
      ['progress', syncBuf], ['volumechange', syncVol], ['play', onPlay], ['playing', onPlay],
      ['pause', onPause], ['waiting', () => setIsBuffering(true)], ['canplay', () => setIsBuffering(false)], ['ended', onEnd],
    ];
    map.forEach(([ev, fn]) => v.addEventListener(ev, fn));
    return () => map.forEach(([ev, fn]) => v.removeEventListener(ev, fn));
  }, [videoRef, streamSrc, mode, remuxOffset]);

  const totalDur = Math.max(durationSec, probeData.probe.durationSec || 0);
  const displaySec = dragSec ?? timeSec;
  const playedPct = totalDur > 0 ? Math.min(100, Math.max(0, (displaySec / totalDur) * 100)) : 0;
  const bufferedPct = totalDur > 0 ? Math.min(100, Math.max(0, (bufferedSec / totalDur) * 100)) : 0;
  const abStartPct = abLoop.a !== null && totalDur > 0 ? Math.min(100, Math.max(0, (abLoop.a / totalDur) * 100)) : null;
  const abEndPct = abLoop.b !== null && totalDur > 0 ? Math.min(100, Math.max(0, (abLoop.b / totalDur) * 100)) : null;
  const isPictureCustom = pictureLab.brightness !== 100 || pictureLab.contrast !== 100 || pictureLab.saturation !== 100;

  const showChrome = controlsVisible || !isPlaying || subStudioOpen || popover !== 'none' || dragSec !== null;
  const showNext = !nextDismissed && Boolean(nextEpisode?.existsOnDisk) && totalDur > 30 && (ended || totalDur - timeSec <= 20);
  const isLiveDl = Boolean(liveDownload && liveDownload.fileProgress < 0.999);
  const dlHealthy = liveDownload ? (liveDownload.dlSpeed * 8) / 1_000_000 >= probeData.probe.requiredMbps : true;
  const effVol = vol.m ? 0 : vol.v;
  const togglePop = (p: HudPopover) => setPopover((c) => (c === p ? 'none' : p));
  const commitDrag = () => { const t = dragRef.current; if (t !== null) { dragRef.current = null; setDragSec(null); actions.seekTo(t); } };

  const hudZ = stageFullscreen ? 'z-[2147483645]' : 'z-30';
  const popZ = stageFullscreen ? 'z-[2147483647]' : 'z-40';
  const midZ = stageFullscreen ? 'z-[2147483642]' : 'z-20';

  return (
    <>
      {/* Top HUD */}
      <div onClick={stop} onDoubleClick={stop} onTouchStart={stop} onTouchMove={stop} onTouchEnd={stop}
        style={{ transform: 'translateZ(0)', backfaceVisibility: 'hidden' }}
        className={`absolute inset-x-0 top-0 ${hudZ} bg-gradient-to-b from-black/80 via-black/45 to-transparent px-3.5 sm:px-5 pt-3 pb-10 flex items-center justify-between gap-2 transition-opacity duration-200 will-change-[opacity] ${showChrome ? 'opacity-100' : 'opacity-0 pointer-events-none'}`}>
        <div className="flex items-center gap-2.5 min-w-0">
          <button type="button" onClick={actions.back} aria-label="返回影院" className="inline-flex items-center gap-1.5 min-h-[38px] px-3 rounded-full bg-black/50 hover:bg-white/15 border border-white/10 text-xs text-zinc-100 backdrop-blur-md transition shrink-0">
            <ArrowLeft className="w-3.5 h-3.5" /><span className="hidden sm:inline">返回</span>
          </button>
          <div className="min-w-0">
            <div className="text-xs sm:text-sm font-medium text-white truncate drop-shadow">{displayTitle}</div>
            <div className="hidden sm:flex items-center gap-1.5 text-[11px] text-zinc-300/80 tabular-nums">
              {probeData.probe.width > 0 && <><span>{probeData.probe.width}×{probeData.probe.height}</span><span>·</span></>}
              <span className="uppercase">{probeData.probe.videoCodec || 'VIDEO'} / {probeData.probe.audioCodec || 'AUDIO'}</span><span>·</span>
              <span>≥{probeData.probe.requiredMbps} Mbps</span>
            </div>
          </div>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          {isLiveDl && liveDownload && (
            <span title={`当前下载 ${formatSpeed(liveDownload.dlSpeed)} · 影片建议 ≥ ${probeData.probe.requiredMbps} Mbps`} className={`hidden md:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] border backdrop-blur-md tabular-nums ${dlHealthy ? 'border-emerald-400/30 bg-emerald-500/15 text-emerald-200' : 'border-amber-400/35 bg-amber-500/15 text-amber-200'}`}>
              <Activity className="w-3 h-3" />{formatSpeed(liveDownload.dlSpeed)} / {probeData.probe.requiredMbps}M · {(liveDownload.fileProgress * 100).toFixed(0)}%
            </span>
          )}
          <div className="inline-flex p-0.5 rounded-full bg-black/55 border border-white/10 backdrop-blur-md text-[11px]">
            {(['direct', 'remux'] as const).map((m) => (
              <button key={m} type="button" onClick={() => actions.switchMode(m, timeSec)} className={`px-2.5 py-1 rounded-full transition ${mode === m ? 'bg-white text-zinc-950 font-medium' : 'text-zinc-300 hover:text-white'}`}>{m === 'direct' ? '直出' : 'Remux'}</button>
            ))}
          </div>
          {episodesCount > 1 && (
            <button type="button" onClick={actions.toggleEpisodes} aria-label="切换剧集列表" className={`inline-flex items-center gap-1.5 min-h-[34px] px-3 rounded-full text-xs border backdrop-blur-md transition ${episodeDrawerOpen ? 'bg-white text-zinc-950 border-white font-medium' : 'bg-black/50 border-white/10 text-zinc-200 hover:bg-white/15'}`}>
              <Film className="w-3.5 h-3.5" /><span className="hidden sm:inline">选集</span>
            </button>
          )}
          <button type="button" onClick={() => togglePop('shortcuts')} aria-label="快捷键与手势" className={`border backdrop-blur-md ${iconBtn} ${popover === 'shortcuts' ? 'bg-white text-zinc-950 border-white' : 'bg-black/50 border-white/10 text-zinc-200'}`}><Keyboard className="w-3.5 h-3.5" /></button>
        </div>
      </div>

      {popover === 'shortcuts' && (
        <div onClick={stop} onTouchStart={stop} className={`absolute top-14 right-3.5 ${popZ} w-72 cinema-glass rounded-2xl p-4 text-xs text-zinc-200 space-y-2.5 shadow-2xl`}>
          <div className="flex items-center justify-between text-white font-medium"><span>快捷键 & 触屏手势</span><button type="button" aria-label="关闭" onClick={() => setPopover('none')} className="p-1 text-zinc-400 hover:text-white"><X className="w-3.5 h-3.5" /></button></div>
          <div className="grid grid-cols-2 gap-1.5 text-[11px]">
            {[
              ['Space', '播放/暂停'], ['←/→', '快退/进 10s'],
              ['L', '双语/仅英/仅中'], ['H', '按住偷看中文'],
              ['S', `跳过片头 +${skipIntroSec}s`], ['A', '画面比例切换'],
              ['↑/↓', '音量调节'], ['[/]', '倍速调节'],
              ['F', '影院全屏'], ['M', '静音切换'],
              ['C', '字幕样式'], ['N', '下一集'],
            ].map(([k, d]) => (
              <div key={k} className="flex items-center gap-1.5"><kbd className="px-1.5 py-0.5 rounded bg-white/10 text-white font-mono text-[10px]">{k}</kbd><span className="text-zinc-400">{d}</span></div>
            ))}
          </div>
          <div className="pt-2 border-t border-white/10 text-[11px] text-zinc-400">触屏：双击左/右 ±10s · 双击中播/停 · 长按 2.0x · 左右滑调进度</div>
        </div>
      )}

      {longPress2x && <div className={`pointer-events-none absolute top-14 left-1/2 -translate-x-1/2 ${hudZ} px-4 py-1.5 rounded-full bg-black/80 border border-amber-400/35 backdrop-blur-md text-xs font-medium text-white flex items-center gap-1.5 shadow-xl`}><span className="w-2 h-2 rounded-full bg-amber-400 animate-pulse" />2.0x 倍速快进中 »</div>}
      {gestureHud && !longPress2x && <div className={`pointer-events-none absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 ${hudZ} px-5 py-2.5 rounded-full bg-black/80 border border-white/15 backdrop-blur-md text-sm font-medium text-white tabular-nums shadow-2xl`}>{gestureHud}</div>}
      {isBuffering && isPlaying && <div className={`pointer-events-none absolute inset-0 ${midZ} flex items-center justify-center`}><div className="w-12 h-12 rounded-full bg-black/65 backdrop-blur-md border border-white/15 flex items-center justify-center"><Loader2 className="w-6 h-6 text-white animate-spin" /></div></div>}
      {!isPlaying && !isBuffering && !gestureHud && (
        <button type="button" aria-label="播放" onClick={(e) => { e.stopPropagation(); actions.togglePlay(); }} className={`absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 ${midZ} w-16 h-16 rounded-full bg-white/15 hover:bg-white/25 border border-white/25 backdrop-blur-md text-white flex items-center justify-center shadow-2xl transition active:scale-95`}>
          <Play className="w-7 h-7 fill-current ml-0.5" />
        </button>
      )}

      {/* Next Episode Floating Card */}
      {showNext && nextEpisode && (
        <div onClick={stop} onTouchStart={stop} className={`absolute bottom-24 right-4 ${hudZ} cinema-glass rounded-2xl p-4 w-72 max-w-[calc(100%-32px)] space-y-3 shadow-2xl border border-white/15 overflow-hidden`}>
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="text-[11px] text-amber-300 font-medium tabular-nums">{countdown !== null ? `${countdown}s 后自动连播下一集` : '下一集已就绪 · 追剧连播'}</div>
              <div className="text-xs font-medium text-white truncate mt-0.5">{nextEpisode.label}</div>
            </div>
            <button type="button" aria-label="暂不连播" onClick={() => setNextDismissed(true)} className="p-1 text-zinc-400 hover:text-white"><X className="w-3.5 h-3.5" /></button>
          </div>
          {countdown !== null && <div className="h-1 rounded-full bg-white/10 overflow-hidden"><div className="h-full bg-amber-400 transition-all duration-1000 ease-linear" style={{ width: `${(countdown / 8) * 100}%` }} /></div>}
          <div className="flex items-center gap-2">
            <button type="button" onClick={() => actions.selectEpisode(nextEpisode.index)} className="btn-ivory flex-1 py-2 text-xs"><SkipForward className="w-3.5 h-3.5" />立即连播</button>
            <button type="button" onClick={actions.markWatchedNext} title="卸载本集并连播下一集" className="px-3 py-2 rounded-full bg-rose-500/20 hover:bg-rose-500 text-rose-200 hover:text-white border border-rose-400/30 text-xs transition shrink-0">卸载本集连播</button>
          </div>
        </div>
      )}

      {/* Bottom HUD */}
      <div onClick={stop} onDoubleClick={stop} onTouchStart={stop} onTouchMove={stop} onTouchEnd={stop}
        style={{ transform: 'translateZ(0)', backfaceVisibility: 'hidden' }}
        className={`absolute inset-x-0 bottom-0 ${hudZ} bg-gradient-to-t from-black/90 via-black/55 to-transparent pt-10 pb-3 px-3.5 sm:px-5 transition-opacity duration-200 will-change-[opacity] ${showChrome ? 'opacity-100' : 'opacity-0 pointer-events-none'}`}>

        {/* Unified More Settings Popover (keeps the play bar ultra-clean) */}
        {popover === 'more' && (
          <div className="keep-dark absolute bottom-16 right-3 sm:right-5 z-40 w-64 max-w-[calc(100vw-28px)] rounded-2xl bg-[#111114]/95 border border-white/12 backdrop-blur-xl shadow-2xl p-2 text-xs text-zinc-200 space-y-0.5">
            {hasSubtitle && (
              <button
                type="button"
                onClick={actions.cycleSubLang}
                className="w-full px-3 py-2 rounded-xl flex items-center justify-between hover:bg-white/10 transition"
              >
                <span className="flex items-center gap-2.5"><Languages className="w-3.5 h-3.5 text-zinc-400" />字幕语言</span>
                <span className="text-[11px] text-white font-medium">
                  {subLangMode === 'en' ? '仅英文' : subLangMode === 'zh' ? '仅中文' : '双语'}
                </span>
              </button>
            )}

            <button
              type="button"
              onClick={() => { actions.openOnlineSub(subLangMode === 'en' ? 'en' : 'zh'); setPopover('none'); }}
              className="w-full px-3 py-2 rounded-xl flex items-center justify-between hover:bg-white/10 transition"
            >
              <span className="flex items-center gap-2.5"><Search className="w-3.5 h-3.5 text-zinc-400" />在线搜字幕</span>
              <ChevronRight className="w-3.5 h-3.5 text-zinc-500" />
            </button>

            <button
              type="button"
              onClick={() => { actions.cycleAspect(); }}
              className="w-full px-3 py-2 rounded-xl flex items-center justify-between hover:bg-white/10 transition"
            >
              <span className="flex items-center gap-2.5"><RectangleHorizontal className="w-3.5 h-3.5 text-zinc-400" />画面比例</span>
              <span className="text-[11px] text-zinc-400">{aspectMode === 'contain' ? '适应' : aspectMode === 'cover' ? '铺满' : '拉伸'}</span>
            </button>

            <button
              type="button"
              onClick={() => setPopover('picture')}
              className="w-full px-3 py-2 rounded-xl flex items-center justify-between hover:bg-white/10 transition"
            >
              <span className="flex items-center gap-2.5"><SunMedium className="w-3.5 h-3.5 text-zinc-400" />画质调节</span>
              <span className="flex items-center gap-1 text-[11px] text-zinc-400">
                {isPictureCustom ? '已调校' : '默认'}
                <ChevronRight className="w-3.5 h-3.5 text-zinc-500" />
              </span>
            </button>

            <button
              type="button"
              onClick={() => setPopover('skip')}
              className="w-full px-3 py-2 rounded-xl flex items-center justify-between hover:bg-white/10 transition"
            >
              <span className="flex items-center gap-2.5"><FastForward className="w-3.5 h-3.5 text-zinc-400" />片头跳过时长</span>
              <span className="flex items-center gap-1 text-[11px] font-mono text-zinc-400">
                +{skipIntroSec}s
                <ChevronRight className="w-3.5 h-3.5 text-zinc-500" />
              </span>
            </button>

            {probeData.probe.audioTracks.length > 0 && (
              <button
                type="button"
                onClick={() => setPopover('audio')}
                className="w-full px-3 py-2 rounded-xl flex items-center justify-between hover:bg-white/10 transition"
              >
                <span className="flex items-center gap-2.5"><Volume2 className="w-3.5 h-3.5 text-zinc-400" />切换音轨</span>
                <ChevronRight className="w-3.5 h-3.5 text-zinc-500" />
              </button>
            )}

            <button
              type="button"
              onClick={() => setPopover('external')}
              className="w-full px-3 py-2 rounded-xl flex items-center justify-between hover:bg-white/10 transition"
            >
              <span className="flex items-center gap-2.5"><ExternalLink className="w-3.5 h-3.5 text-zinc-400" />外部播放器 / 直链</span>
              <ChevronRight className="w-3.5 h-3.5 text-zinc-500" />
            </button>

            {typeof document !== 'undefined' && document.pictureInPictureEnabled && (
              <button
                type="button"
                onClick={async () => {
                  setPopover('none');
                  const v = videoRef.current;
                  if (!v) return;
                  try {
                    if (document.pictureInPictureElement) await document.exitPictureInPicture();
                    else await v.requestPictureInPicture();
                  } catch { /* ignore */ }
                }}
                className="w-full px-3 py-2 rounded-xl flex items-center justify-between hover:bg-white/10 transition"
              >
                <span className="flex items-center gap-2.5"><PictureInPicture2 className="w-3.5 h-3.5 text-zinc-400" />画中画</span>
              </button>
            )}
          </div>
        )}

        {/* Skip-Intro Duration Popover */}
        {popover === 'skip' && (
          <div className="keep-dark absolute bottom-16 right-3 sm:right-5 z-40 rounded-2xl bg-[#111114]/95 border border-white/12 backdrop-blur-xl p-3.5 w-64 space-y-3 shadow-2xl text-white">
            <div className="flex items-center justify-between gap-2">
              <div className="text-xs font-medium text-white flex items-center gap-1.5">
                <FastForward className="w-3.5 h-3.5 text-zinc-300" />本剧跳过片头 (OP)
              </div>
              <button type="button" aria-label="返回" onClick={() => setPopover('more')} className="p-0.5 text-zinc-400 hover:text-white"><X className="w-3.5 h-3.5" /></button>
            </div>
            <div className="grid grid-cols-4 gap-1.5">
              {SKIP_INTRO_PRESETS.map((s) => (
                <button
                  key={s} type="button"
                  onClick={() => actions.setSkipIntroSec(s)}
                  className={`py-1.5 rounded-xl text-xs font-mono tabular-nums transition ${skipIntroSec === s ? 'bg-white text-zinc-950 font-semibold' : 'bg-white/[0.08] text-zinc-200 hover:bg-white/[0.15]'}`}
                >
                  {s}s
                </button>
              ))}
            </div>
            <div className="flex items-center justify-between gap-2 pt-1 border-t border-white/[0.08] text-xs">
              <span className="text-[11px] text-zinc-400">微调 (10–300s)</span>
              <div className="flex items-center gap-1">
                <button type="button" onClick={() => actions.setSkipIntroSec(Math.max(10, skipIntroSec - 5))} className="px-2 py-0.5 rounded-lg bg-white/[0.08] hover:bg-white/[0.16] text-zinc-200 font-mono">-5</button>
                <span className="px-2 font-mono text-white tabular-nums">{skipIntroSec}s</span>
                <button type="button" onClick={() => actions.setSkipIntroSec(Math.min(300, skipIntroSec + 5))} className="px-2 py-0.5 rounded-lg bg-white/[0.08] hover:bg-white/[0.16] text-zinc-200 font-mono">+5</button>
              </div>
            </div>
            <button type="button" onClick={() => { actions.seekBy(skipIntroSec); setPopover('none'); }} className="w-full py-1.5 rounded-xl bg-white text-zinc-950 font-medium text-xs hover:bg-zinc-200 transition">
              立即快进 +{skipIntroSec}s
            </button>
          </div>
        )}

        {/* Picture Lab Popover */}
        {popover === 'picture' && (
          <div className="keep-dark absolute bottom-16 right-3 sm:right-5 z-40 rounded-2xl bg-[#111114]/95 border border-white/12 backdrop-blur-xl p-4 w-72 max-w-[calc(100vw-28px)] space-y-3 shadow-2xl text-xs text-white">
            <div className="flex items-center justify-between gap-2 pb-2 border-b border-white/[0.08]">
              <span className="font-medium text-white flex items-center gap-1.5">
                <SunMedium className="w-3.5 h-3.5 text-zinc-300" />画质调节
              </span>
              <div className="flex items-center gap-1.5">
                {isPictureCustom && (
                  <button type="button" onClick={actions.resetPictureLab} className="text-[11px] text-zinc-400 hover:text-white inline-flex items-center gap-1">
                    <RotateCcw className="w-3 h-3" />还原
                  </button>
                )}
                <button type="button" aria-label="关闭画质面板" onClick={() => setPopover('none')} className="p-0.5 text-zinc-400 hover:text-white"><X className="w-3.5 h-3.5" /></button>
              </div>
            </div>

            <div className="grid grid-cols-3 gap-1.5">
              <button
                type="button"
                onClick={() => actions.updatePictureLab({ brightness: 118, contrast: 108, saturation: 108 })}
                className="py-1.5 px-2 rounded-xl bg-white/[0.08] hover:bg-white/[0.16] text-zinc-100 text-[11px] transition"
              >
                暗部提亮
              </button>
              <button
                type="button"
                onClick={() => actions.updatePictureLab({ brightness: 106, contrast: 120, saturation: 124 })}
                className="py-1.5 px-2 rounded-xl bg-white/[0.08] hover:bg-white/[0.16] text-zinc-100 text-[11px] inline-flex items-center justify-center gap-1 transition"
              >
                <Sparkles className="w-3 h-3" />通透增强
              </button>
              <button
                type="button"
                onClick={actions.resetPictureLab}
                className="py-1.5 px-2 rounded-xl bg-white/[0.06] hover:bg-white/[0.14] text-zinc-300 text-[11px] transition"
              >
                默认
              </button>
            </div>

            <div className="space-y-2.5">
              {([
                ['亮度', 'brightness', 70, 140],
                ['对比度', 'contrast', 80, 140],
                ['饱和度', 'saturation', 80, 150],
              ] as const).map(([label, key, min, max]) => (
                <div key={key} className="space-y-1">
                  <div className="flex items-center justify-between text-[11px] tabular-nums">
                    <span className="text-zinc-300">{label}</span>
                    <span className={`font-mono ${pictureLab[key] !== 100 ? 'text-white font-semibold' : 'text-zinc-400'}`}>{pictureLab[key]}%</span>
                  </div>
                  <input
                    type="range" aria-label={label} min={min} max={max} step={2} value={pictureLab[key]}
                    onChange={(e) => actions.updatePictureLab({ [key]: Number(e.target.value) })}
                    className="w-full accent-white cursor-pointer"
                  />
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Speed / Audio / External Popovers */}
        {(popover === 'speed' || popover === 'audio' || popover === 'external') && (
          <div className={`keep-dark absolute bottom-16 z-40 rounded-2xl bg-[#111114]/95 border border-white/12 backdrop-blur-xl shadow-2xl text-white ${popover === 'speed' ? 'right-24 p-1.5 flex flex-col gap-0.5 w-24' : popover === 'audio' ? 'right-16 p-2 w-64 max-w-[calc(100vw-32px)] space-y-1' : 'right-5 p-3 w-64 space-y-2'}`}>
            {popover === 'speed' && PLAYBACK_SPEEDS.map((sp) => (
              <button key={sp} type="button" onClick={() => { actions.selectRate(sp); setPopover('none'); }} className={`px-3 py-1.5 rounded-xl text-xs tabular-nums text-left transition ${playbackRate === sp ? 'bg-white text-zinc-950 font-semibold' : 'text-zinc-300 hover:bg-white/10'}`}>{sp}x</button>
            ))}
            {popover === 'audio' && (
              <>
                <div className="px-2 py-1 text-[11px] text-zinc-400">切换音轨（非默认轨自动启用 Remux）</div>
                {(probeData.probe.audioTracks.length ? probeData.probe.audioTracks : [{ index: 0, streamIndex: 0, codec: probeData.probe.audioCodec || 'audio', language: '', title: '默认音轨', channels: 2 }]).map((a) => (
                  <button key={a.index} type="button" onClick={() => { actions.selectAudio(a.index, timeSec); setPopover('none'); }}
                    className={`w-full px-3 py-2 rounded-xl text-left text-xs transition flex items-center justify-between gap-2 ${audioTrack === a.index ? 'bg-white text-zinc-950 font-medium' : 'text-zinc-200 hover:bg-white/10'}`}>
                    <span className="truncate">{a.title || `音轨 #${a.index + 1}`}</span>
                    <span className={`text-[10px] uppercase shrink-0 ${audioTrack === a.index ? 'text-zinc-700' : 'text-zinc-400'}`}>{a.codec} {a.channels}ch</span>
                  </button>
                ))}
              </>
            )}
            {popover === 'external' && (<><div className="text-[11px] text-zinc-400">本地播放器（HDR / 杜比视界 / 特效字幕）</div><ExternalLinksRow urls={probeData.urls} compact onNotify={actions.notify} /></>)}
          </div>
        )}

        {/* Active A-B Loop Banner */}
        {abLoop.a !== null && (
          <div className="mb-1.5 flex items-center gap-2">
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-black/75 border border-amber-400/40 backdrop-blur-md text-[11px] text-amber-200 tabular-nums shadow-lg">
              <Repeat className="w-3 h-3 text-amber-300 animate-pulse" />
              <span>
                {abLoop.b !== null
                  ? `A-B 循环中：${formatDuration(abLoop.a)} – ${formatDuration(abLoop.b)}`
                  : `起点 A：${formatDuration(abLoop.a)} · 再次点击设终点 B`}
              </span>
              <button type="button" aria-label="清除 A-B 循环" onClick={() => setAbLoop({ a: null, b: null })} className="p-0.5 rounded-full hover:bg-white/15 text-amber-100"><X className="w-3 h-3" /></button>
            </div>
          </div>
        )}

        {/* Scrubber with Glowing A-B Loop Range Markers */}
        <div ref={scrubRef} className="relative h-5 flex items-center cursor-pointer group/scrub mb-1.5"
          onMouseMove={(e) => { if (totalDur <= 0 || !scrubRef.current) return; const r = scrubRef.current.getBoundingClientRect(); const pct = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)); setHoverSeek({ pct: pct * 100, sec: pct * totalDur }); }}
          onMouseLeave={() => setHoverSeek(null)}>
          {(hoverSeek || dragSec !== null) && (
            <div className="pointer-events-none absolute -top-7 -translate-x-1/2 px-2 py-0.5 rounded-md bg-[#0a0a0e]/90 border border-white/15 backdrop-blur-md text-[11px] text-white tabular-nums whitespace-nowrap shadow-lg"
              style={{ left: `${Math.min(96, Math.max(4, dragSec !== null ? playedPct : hoverSeek!.pct))}%` }}>
              {formatDuration(dragSec ?? hoverSeek!.sec)}{mode === 'remux' && dragSec !== null ? ' · 松手跳转' : ''}
            </div>
          )}
          <div className="w-full h-1 group-hover/scrub:h-1.5 rounded-full bg-white/20 overflow-hidden transition-[height] relative">
            <div className="absolute inset-y-0 left-0 bg-white/30 rounded-full" style={{ width: `${bufferedPct}%` }} />
            <div className="absolute inset-y-0 left-0 bg-white rounded-full" style={{ width: `${playedPct}%` }} />
            {abStartPct !== null && abEndPct !== null && (
              <div
                className="absolute inset-y-0 bg-gradient-to-r from-amber-400 to-sky-400 shadow-[0_0_12px_rgba(251,191,36,0.85)] rounded-full z-10"
                style={{ left: `${abStartPct}%`, width: `${Math.max(0.6, abEndPct - abStartPct)}%` }}
              />
            )}
          </div>
          {abStartPct !== null && (
            <div className="pointer-events-none absolute top-1/2 -translate-y-1/2 -translate-x-1/2 z-20 flex flex-col items-center" style={{ left: `${abStartPct}%` }}>
              <span className="w-1.5 h-3.5 rounded-full bg-amber-400 shadow-[0_0_8px_rgba(251,191,36,0.95)]" />
            </div>
          )}
          {abEndPct !== null && (
            <div className="pointer-events-none absolute top-1/2 -translate-y-1/2 -translate-x-1/2 z-20 flex flex-col items-center" style={{ left: `${abEndPct}%` }}>
              <span className="w-1.5 h-3.5 rounded-full bg-sky-400 shadow-[0_0_8px_rgba(56,189,248,0.95)]" />
            </div>
          )}
          <div className="pointer-events-none absolute w-3.5 h-3.5 rounded-full bg-white shadow-[0_0_10px_rgba(255,255,255,0.6)] -translate-x-1/2 opacity-0 group-hover/scrub:opacity-100 transition-opacity z-20" style={{ left: `${playedPct}%` }} />
          <input type="range" aria-label="播放进度" aria-valuetext={`${formatDuration(displaySec)} / ${formatDuration(totalDur)}`}
            min={0} max={Math.max(1, Math.floor(totalDur))} step={mode === 'direct' ? 0.5 : 1} value={Math.min(Math.max(1, Math.floor(totalDur)), displaySec)}
            onChange={(e) => { const v = Number(e.target.value); if (mode === 'direct') actions.seekTo(v); else { dragRef.current = v; setDragSec(v); } }}
            onPointerUp={commitDrag} onKeyUp={commitDrag} className="absolute inset-0 w-full h-full opacity-0 cursor-pointer z-30" />
        </div>

        {/* Minimalist Control Row (Infuse × Apple TV+ restraint) */}
        <div className="flex items-center justify-between gap-2 text-xs text-white">
          <div className="flex items-center gap-1 sm:gap-1.5 min-w-0">
            <button type="button" onClick={actions.togglePlay} aria-label={isPlaying ? '暂停' : '播放'} className="min-w-[38px] min-h-[38px] rounded-full flex items-center justify-center hover:bg-white/15 transition">
              {isPlaying ? <Pause className="w-4 h-4 fill-current" /> : <Play className="w-4 h-4 fill-current" />}
            </button>
            <button type="button" onClick={() => actions.seekBy(-10)} aria-label="快退 10 秒" className={`hidden sm:inline-flex text-zinc-200 ${iconBtn}`}>
              <RotateCcw className="w-3.5 h-3.5" />
            </button>
            <button type="button" onClick={() => actions.seekBy(10)} aria-label="快进 10 秒" className={`hidden sm:inline-flex text-zinc-200 ${iconBtn}`}>
              <RotateCw className="w-3.5 h-3.5" />
            </button>

            <div className="flex items-center gap-1.5">
              <button type="button" aria-label={effVol === 0 ? '取消静音' : '静音'} onClick={() => { const v = videoRef.current; if (!v) return; v.muted = !v.muted; if (!v.muted && v.volume === 0) v.volume = 0.6; }} className={iconBtn}>
                {effVol === 0 ? <VolumeX className="w-4 h-4 text-zinc-400" /> : effVol < 0.5 ? <Volume1 className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
              </button>
              <div className="hidden sm:flex relative w-16 h-5 items-center">
                <div className="w-full h-1 rounded-full bg-white/20 overflow-hidden"><div className="h-full bg-white rounded-full" style={{ width: `${effVol * 100}%` }} /></div>
                <div className="pointer-events-none absolute w-2.5 h-2.5 rounded-full bg-white shadow -translate-x-1/2" style={{ left: `${effVol * 100}%` }} />
                <input type="range" aria-label="音量" min={0} max={1} step={0.05} value={effVol}
                  onChange={(e) => { const v = videoRef.current; if (!v) return; const n = Math.min(1, Math.max(0, Number(e.target.value))); v.volume = n; v.muted = n === 0; }}
                  className="absolute inset-0 w-full h-full opacity-0 cursor-pointer" />
              </div>
            </div>

            <span className="text-[11px] sm:text-xs text-zinc-200 tabular-nums whitespace-nowrap ml-1">
              {formatDuration(displaySec)}<span className="text-zinc-500 mx-1">/</span><span className="text-zinc-400">{formatDuration(totalDur)}</span>
            </span>

            {episodesCount > 1 && (
              <button
                type="button"
                onClick={() => actions.seekBy(skipIntroSec)}
                aria-label={`跳过片头 ${skipIntroSec} 秒`}
                title={`跳过片头 (+${skipIntroSec}s · 快捷键 S)`}
                className="hidden md:inline-flex items-center gap-1 ml-1 min-h-[28px] px-2.5 rounded-full text-[11px] font-mono tabular-nums text-zinc-300 hover:text-white hover:bg-white/15 transition"
              >
                <FastForward className="w-3 h-3" />+{skipIntroSec}s
              </button>
            )}
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() => togglePop('speed')}
              aria-label="倍速设置"
              className={`min-h-[34px] px-2.5 rounded-full text-[11px] font-medium tabular-nums transition ${popover === 'speed' ? 'bg-white text-zinc-950' : 'text-zinc-200 hover:bg-white/15'}`}
            >
              {playbackRate}x
            </button>

            {probeData.probe.audioTracks.length > 1 && (
              <button
                type="button"
                onClick={() => togglePop('audio')}
                aria-label="切换音轨"
                className={`hidden sm:inline-flex items-center gap-1 min-h-[34px] px-2.5 rounded-full text-[11px] transition ${popover === 'audio' ? 'bg-white text-zinc-950 font-medium' : 'text-zinc-200 hover:bg-white/15'}`}
              >
                <Volume2 className="w-3.5 h-3.5" />音轨
              </button>
            )}

            <button
              type="button"
              onClick={actions.toggleSubStudio}
              aria-label="字幕轨道与样式"
              className={`inline-flex items-center gap-1.5 min-h-[34px] px-2.5 rounded-full text-[11px] transition ${subStudioOpen ? 'bg-white text-zinc-950 font-medium' : 'text-zinc-100 hover:bg-white/15'}`}
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">
                {hasSubtitle && subLangMode === 'en' ? '仅英文' : hasSubtitle && subLangMode === 'zh' ? '仅中文' : '字幕'}
              </span>
              {hasSubtitle && !subStudioOpen && <span className="w-1.5 h-1.5 rounded-full bg-white/80" />}
            </button>

            <button
              type="button"
              onClick={() => togglePop(popover === 'more' || popover === 'picture' || popover === 'skip' || popover === 'external' ? 'none' : 'more')}
              aria-label="更多播放设置"
              title="更多设置（画质、比例、搜字幕、外链、画中画）"
              className={`relative ${iconBtn} ${popover === 'more' || popover === 'picture' || popover === 'skip' || popover === 'external' ? 'bg-white text-zinc-950' : 'text-zinc-200'}`}
            >
              <Settings className="w-4 h-4" />
              {(isPictureCustom || aspectMode !== 'contain') && popover === 'none' && (
                <span className="absolute top-1.5 right-1.5 w-1.5 h-1.5 rounded-full bg-white" />
              )}
            </button>

            <button
              type="button"
              onClick={actions.toggleFullscreen}
              aria-label={stageFullscreen ? '退出全屏' : '影院全屏'}
              className="min-w-[38px] min-h-[38px] rounded-full flex items-center justify-center hover:bg-white/15 text-white transition"
            >
              {stageFullscreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
            </button>
          </div>
        </div>
      </div>
    </>
  );
};
