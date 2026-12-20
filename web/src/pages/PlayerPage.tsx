import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, CheckCircle2, Film, Pin, Sparkles, Trash2 } from 'lucide-react';
import type { DownloadLiveStatus, PlayerPageProps, ProbeResponse, SubtitleTrack, TorrentFileItem } from '../types';
import { apiFetch, formatBytes, formatCountdown, formatDuration, parseEpisodeLabel, parseMediaTitle } from '../lib/api';
import {
  buildNativeCueCss, buildStyledNativeVtt, EMPTY_CUE_INDEX, loadSubStylePrefs,
  parseWebVttCues, sanitizeSubStyle, saveSubStylePrefs, type CueIndex, type SubLangMode, type SubStylePrefs,
} from '../lib/subtitles';
import {
  buildVideoFilterCss, DEFAULT_PICTURE_LAB, ExternalLinksRow, PLAYBACK_SPEEDS, PlayerHud,
  type AspectMode, type PictureLabPrefs,
} from '../components/PlayerHud';
import { OnlineSubModal, SubtitleOverlay, SubtitleStudio } from '../components/PlayerSubtitles';
import { Badge, Skeleton, useToast } from '../components/ui';

const sortVideos = (files: TorrentFileItem[]) => [...files].filter((f) => f.isVideo).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));

type FullscreenDocument = Document & {
  webkitFullscreenElement?: Element | null;
  mozFullScreenElement?: Element | null;
  msFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => Promise<void> | void;
  mozCancelFullScreen?: () => Promise<void> | void;
  msExitFullscreen?: () => Promise<void> | void;
};

type FullscreenEl = HTMLElement & {
  webkitRequestFullscreen?: () => Promise<void> | void;
  mozRequestFullScreen?: () => Promise<void> | void;
  msRequestFullscreen?: () => Promise<void> | void;
};

const getFullscreenElement = (): Element | null => {
  const d = document as FullscreenDocument;
  return d.fullscreenElement || d.webkitFullscreenElement || d.mozFullScreenElement || d.msFullscreenElement || null;
};

const exitAnyFullscreen = (): void => {
  const d = document as FullscreenDocument;
  const fn = d.exitFullscreen || d.webkitExitFullscreen || d.mozCancelFullScreen || d.msExitFullscreen;
  if (fn) {
    try {
      const res = fn.call(d);
      if (res && typeof (res as Promise<void>).catch === 'function') (res as Promise<void>).catch(() => {});
    } catch { /* ignore */ }
  }
};

// Scoped fullscreen CSS keeps the stage locked to 100% viewport and prevents
// Windows Edge/Chrome DirectComposition hardware overlays from occluding subtitles/HUD.
const STAGE_FULLSCREEN_CSS = `
.cv-player-stage:fullscreen,
.cv-player-stage:-webkit-full-screen,
.cv-player-stage:-moz-full-screen {
  position: fixed !important;
  inset: 0 !important;
  width: 100% !important;
  height: 100% !important;
  max-width: none !important;
  max-height: none !important;
  margin: 0 !important;
  border: 0 !important;
  border-radius: 0 !important;
  background-color: #010101 !important;
  isolation: isolate !important;
}
.cv-player-stage:fullscreen > video,
.cv-player-stage:-webkit-full-screen > video,
.cv-player-stage:-moz-full-screen > video {
  position: relative !important;
  z-index: 0 !important;
  width: 100% !important;
  height: 100% !important;
  max-height: 100% !important;
}
`;

export const PlayerPage: React.FC<PlayerPageProps> = ({ torrentHash, fileIndex, torrentName, onBack, onSelectEpisode, onDataChanged }) => {
  const { toast, confirm } = useToast();
  const stageRef = useRef<HTMLDivElement | null>(null), videoRef = useRef<HTMLVideoElement | null>(null);
  const mountedRef = useRef(true), busyRef = useRef(false);
  const loadGenRef = useRef(0), resumeDoneRef = useRef(false), lastReportRef = useRef(0), lastSecRef = useRef(0);
  const prefsRef = useRef({ volume: 1, muted: false, rate: 1 });
  const timersRef = useRef({ ctrl: 0, click: 0, hud: 0, remux: 0, long: 0 });
  const lastMouseRef = useRef<{ x: number; y: number } | null>(null);
  const pendingRemuxRef = useRef<number | null>(null), pendingDirectSeekRef = useRef<number | null>(null);
  const touchRef = useRef({ sx: 0, sy: 0, st: 0, base: 0, swiping: false, delta: 0, long: false, prevRate: 1, tapAt: 0, tapZone: '' });
  const activeEpRef = useRef<{ hash: string; idx: number; probe: ProbeResponse } | null>(null);
  const playPosRef = useRef({ mode: 'direct' as 'direct' | 'remux', remuxOffset: 0 });

  const [probeData, setProbeData] = useState<ProbeResponse | null>(null);
  const [liveDownload, setLiveDownload] = useState<DownloadLiveStatus | null>(null);
  const [episodes, setEpisodes] = useState<TorrentFileItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [directError, setDirectError] = useState(false);
  const [mode, setMode] = useState<'direct' | 'remux'>('direct');
  const [audioTrack, setAudioTrack] = useState(0);
  const [remuxOffset, setRemuxOffset] = useState(0);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [aspectMode, setAspectMode] = useState<AspectMode>('contain');
  const [skipIntroSec, setSkipIntroSec] = useState(85);
  const [pictureLab, setPictureLab] = useState<PictureLabPrefs>(DEFAULT_PICTURE_LAB);
  const [sub, setSub] = useState({ id: '', offset: 0, studioOpen: false, onlineOpen: false, onlineLang: 'zh' as 'zh' | 'en' | 'all', uploading: false });
  const [peekZh, setPeekZh] = useState(false);
  const [cueIndex, setCueIndex] = useState<CueIndex>(EMPTY_CUE_INDEX);
  const [fallbackSubUrl, setFallbackSubUrl] = useState('');
  const [nativeBlobUrl, setNativeBlobUrl] = useState('');
  const [subTrackRev, setSubTrackRev] = useState(0);
  const [subStyle, setSubStyle] = useState<SubStylePrefs>(loadSubStylePrefs);
  const [ui, setUi] = useState({ stageFs: false, nativeFs: false, chrome: true, playing: false, hold: false, drawer: true, hud: '', lp2x: false, busy: false });
  playPosRef.current = { mode, remuxOffset };

  const patchMediaItem = useCallback((item: ProbeResponse['mediaItem']) => {
    if (activeEpRef.current) activeEpRef.current = { ...activeEpRef.current, probe: { ...activeEpRef.current.probe, mediaItem: item } };
    setProbeData((cur) => (cur ? { ...cur, mediaItem: item } : cur));
  }, []);

  const flashHud = useCallback((hud: string) => {
    setUi((u) => ({ ...u, hud }));
    if (timersRef.current.hud) window.clearTimeout(timersRef.current.hud);
    timersRef.current.hud = window.setTimeout(() => setUi((u) => ({ ...u, hud: '' })), 950);
  }, []);

  const showControls = useCallback(() => {
    setUi((u) => (u.chrome ? u : { ...u, chrome: true }));
    if (timersRef.current.ctrl) window.clearTimeout(timersRef.current.ctrl);
    timersRef.current.ctrl = window.setTimeout(() => setUi((u) => (u.chrome ? { ...u, chrome: false } : u)), 3000);
  }, []);

  const onStagePointerMove = useCallback((e: { clientX: number; clientY: number }) => {
    const prev = lastMouseRef.current;
    if (prev && Math.abs(e.clientX - prev.x) < 1 && Math.abs(e.clientY - prev.y) < 1) return;
    lastMouseRef.current = { x: e.clientX, y: e.clientY };
    showControls();
  }, [showControls]);

  const getCurrentSec = useCallback((): number => {
    const v = videoRef.current, { mode: m, remuxOffset: off } = playPosRef.current, ep = activeEpRef.current;
    const raw = v && Number.isFinite(v.currentTime) ? (m === 'remux' ? off + v.currentTime : v.currentTime) : lastSecRef.current || off;
    if (v && Number.isFinite(v.currentTime) && raw > 0) lastSecRef.current = raw;
    if (raw <= 0.5 && !resumeDoneRef.current && ep) {
      const saved = ep.probe.mediaItem?.positionSec || 0, dur = ep.probe.probe.durationSec || 0;
      if (saved > 5 && (dur === 0 || saved < dur * 0.95)) return saved;
    }
    return raw;
  }, []);

  const pinActionRef = useRef<() => Promise<void>>(async () => {});

  const refreshEpisodes = useCallback(async (hash: string, gen: number) => {
    try {
      const fl = await apiFetch<{ files: TorrentFileItem[] }>(`/api/torrents/${encodeURIComponent(hash)}/files`, { timeoutMs: 8000 });
      if (mountedRef.current && loadGenRef.current === gen) setEpisodes(sortVideos(fl.files));
    } catch { /* silent background episode refresh */ }
  }, []);

  const reportProgress = useCallback(async (posSec: number, force = false) => {
    const ep = activeEpRef.current;
    if (!ep || !Number.isFinite(posSec) || posSec < 0) return;
    const now = Date.now();
    if (!force && now - lastReportRef.current < 10_000) return;
    lastReportRef.current = now;
    const dur = ep.probe.probe.durationSec || videoRef.current?.duration || 0;
    if (!Number.isFinite(dur) || dur <= 0) return;
    const gen = loadGenRef.current;
    try {
      const res = await apiFetch<{ item: ProbeResponse['mediaItem']; unloadedImmediately: boolean; preloadedNext?: { preloadedIndex: number; preloadedName: string } | null }>('/api/media/progress', {
        method: 'POST', body: JSON.stringify({ torrentHash: ep.hash, fileIndex: ep.idx, positionSec: posSec, durationSec: dur, relativePath: ep.probe.relativePath, sizeBytes: ep.probe.sizeBytes }),
      });
      if (!mountedRef.current || loadGenRef.current !== gen) return;
      patchMediaItem(res.item);
      if (res.preloadedNext) { toast.info(`追剧托管已自动预载下一集：${res.preloadedNext.preloadedName.split(/[\\/]/).pop()}`); onDataChanged(); void refreshEpisodes(ep.hash, gen); }
      else if (res.unloadedImmediately) { toast.ok('已达看完阈值，已自动卸载释放空间'); onDataChanged(); }
      else if (res.item.deleteAfterAt && !res.item.pinned) toast.info(`已标记看完，${formatCountdown(res.item.deleteAfterAt)}`, { label: '锁定保留', onClick: () => void pinActionRef.current() });
    } catch { /* silent background progress */ }
  }, [onDataChanged, patchMediaItem, refreshEpisodes, toast]);

  const flushAndClear = useCallback(() => {
    const pos = getCurrentSec();
    if (activeEpRef.current && pos > 2) void reportProgress(pos, true);
    activeEpRef.current = null;
  }, [getCurrentSec, reportProgress]);

  const loadMedia = useCallback(async (signal?: AbortSignal) => {
    const gen = ++loadGenRef.current;
    activeEpRef.current = null; lastSecRef.current = 0; pendingDirectSeekRef.current = null;
    setLoading(true); setError(''); setDirectError(false); resumeDoneRef.current = false; lastReportRef.current = 0;
    setMode('direct'); setRemuxOffset(0); setAudioTrack(0); setCueIndex(EMPTY_CUE_INDEX); setFallbackSubUrl('');
    setSub((s) => ({ ...s, offset: 0, studioOpen: false })); setUi((u) => ({ ...u, chrome: true }));
    try {
      const [probe, fl] = await Promise.all([
        apiFetch<ProbeResponse>(`/api/stream/${encodeURIComponent(torrentHash)}/${fileIndex}/probe`, { signal }),
        apiFetch<{ files: TorrentFileItem[] }>(`/api/torrents/${encodeURIComponent(torrentHash)}/files`, { signal }).catch(() => ({ files: [] })),
      ]);
      if (signal?.aborted || loadGenRef.current !== gen) return;
      activeEpRef.current = { hash: torrentHash, idx: fileIndex, probe };
      setProbeData(probe); setLiveDownload(probe.downloadStatus ?? null);
      setEpisodes(sortVideos(fl.files)); setSub((s) => ({ ...s, id: probe.probe.subtitles[0]?.id || '' }));
    } catch (err) { if (!signal?.aborted && loadGenRef.current === gen) setError(err instanceof Error ? err.message : '加载影片信息失败'); }
    finally { if (!signal?.aborted && loadGenRef.current === gen) setLoading(false); }
  }, [torrentHash, fileIndex]);

  useEffect(() => {
    const ctrl = new AbortController();
    void loadMedia(ctrl.signal);
    return () => { flushAndClear(); ctrl.abort(); };
  }, [loadMedia, flushAndClear]);

  useEffect(() => {
    const ctrl = new AbortController();
    setSkipIntroSec(85);
    void apiFetch<{ skipIntroSec: number }>(`/api/media/${encodeURIComponent(torrentHash)}/prefs`, { signal: ctrl.signal, timeoutMs: 6000 })
      .then((r) => {
        if (!ctrl.signal.aborted && Number.isFinite(r.skipIntroSec)) {
          setSkipIntroSec(Math.min(300, Math.max(10, Math.round(r.skipIntroSec))));
        }
      })
      .catch(() => { /* fallback 85s */ });
    return () => ctrl.abort();
  }, [torrentHash]);

  useEffect(() => {
    mountedRef.current = true;
    const t = timersRef.current;
    return () => {
      mountedRef.current = false;
      Object.values(t).forEach((id) => { if (id) window.clearTimeout(id); });
      const v = videoRef.current;
      if (v) { v.pause(); v.removeAttribute('src'); v.load(); }
    };
  }, []);

  const needsLivePoll = Boolean(liveDownload && liveDownload.fileProgress < 0.999);
  useEffect(() => {
    if (!needsLivePoll) return;
    let dead = false, ctrl: AbortController | null = null;
    const id = window.setInterval(async () => {
      if (document.hidden || dead) return;
      ctrl?.abort(); ctrl = new AbortController();
      try {
        const st = await apiFetch<DownloadLiveStatus>(`/api/stream/${encodeURIComponent(torrentHash)}/${fileIndex}/status`, { signal: ctrl.signal, timeoutMs: 8000 });
        if (!dead) setLiveDownload(st);
      } catch { /* transient */ }
    }, 4000);
    return () => { dead = true; ctrl?.abort(); window.clearInterval(id); };
  }, [needsLivePoll, torrentHash, fileIndex]);

  const activeSub = useMemo(() => probeData?.probe.subtitles.find((s) => s.id === sub.id) || null, [probeData, sub.id]);

  useEffect(() => {
    if (!activeSub) { setCueIndex(EMPTY_CUE_INDEX); setFallbackSubUrl(''); return; }
    const ctrl = new AbortController(); setFallbackSubUrl('');
    fetch(activeSub.url, { credentials: 'include', signal: ctrl.signal })
      .then((r) => { if (!r.ok) throw new Error('vtt'); return r.text(); })
      .then((txt) => { if (ctrl.signal.aborted) return; const idx = parseWebVttCues(txt); setCueIndex(idx); if (!idx.cues.length) setFallbackSubUrl(activeSub.url); })
      .catch(() => { if (!ctrl.signal.aborted) { setCueIndex(EMPTY_CUE_INDEX); setFallbackSubUrl(activeSub.url); } });
    return () => ctrl.abort();
  }, [activeSub]);

  useEffect(() => {
    if (!activeSub || !cueIndex.cues.length) { setNativeBlobUrl(''); return; }
    let url = '';
    const t = window.setTimeout(() => {
      url = URL.createObjectURL(new Blob([buildStyledNativeVtt(cueIndex, subStyle, sub.offset)], { type: 'text/vtt;charset=utf-8' }));
      setNativeBlobUrl(url); setSubTrackRev((r) => r + 1);
    }, 120);
    return () => { window.clearTimeout(t); if (url) URL.revokeObjectURL(url); };
  }, [activeSub, cueIndex, subStyle, sub.offset]);

  const trackSrc = nativeBlobUrl || fallbackSubUrl;
  const useNativeTrack = ui.nativeFs || Boolean(fallbackSubUrl);
  const hasProbe = Boolean(probeData);

  useEffect(() => {
    const syncFs = () => {
      const fsEl = getFullscreenElement();
      const stageFs = Boolean(fsEl && stageRef.current && (fsEl === stageRef.current || stageRef.current.contains(fsEl) && fsEl !== videoRef.current));
      const nativeFs = Boolean(fsEl && fsEl === videoRef.current);
      lastMouseRef.current = null;
      setUi((u) => (u.stageFs === stageFs && u.nativeFs === nativeFs ? u : { ...u, stageFs, nativeFs }));
      showControls();
    };
    const v = videoRef.current;
    const onIn = () => setUi((u) => ({ ...u, nativeFs: true }));
    const onOut = () => { setUi((u) => ({ ...u, nativeFs: false })); showControls(); };
    const fsEvents = ['fullscreenchange', 'webkitfullscreenchange', 'mozfullscreenchange', 'MSFullscreenChange'] as const;
    fsEvents.forEach((ev) => document.addEventListener(ev, syncFs));
    v?.addEventListener('webkitbeginfullscreen', onIn as EventListener);
    v?.addEventListener('webkitendfullscreen', onOut as EventListener);
    syncFs();
    return () => {
      fsEvents.forEach((ev) => document.removeEventListener(ev, syncFs));
      v?.removeEventListener('webkitbeginfullscreen', onIn as EventListener);
      v?.removeEventListener('webkitendfullscreen', onOut as EventListener);
    };
  }, [hasProbe, showControls]);

  // Document-level mouse/pointer wake in fullscreen so moving the mouse anywhere
  // (including over edges, cursor-none states, or video layers) always reveals HUD.
  useEffect(() => {
    if (!ui.stageFs) return;
    const onMove = (e: MouseEvent | PointerEvent) => onStagePointerMove(e);
    const onDown = () => showControls();
    window.addEventListener('mousemove', onMove, { passive: true, capture: true });
    window.addEventListener('pointermove', onMove, { passive: true, capture: true });
    window.addEventListener('pointerdown', onDown, { passive: true, capture: true });
    return () => {
      window.removeEventListener('mousemove', onMove, true);
      window.removeEventListener('pointermove', onMove, true);
      window.removeEventListener('pointerdown', onDown, true);
    };
  }, [ui.stageFs, onStagePointerMove, showControls]);

  useEffect(() => {
    const v = videoRef.current;
    if (!v?.textTracks) return;
    const sync = () => { for (let i = 0; i < v.textTracks.length; i++) v.textTracks[i].mode = useNativeTrack ? 'showing' : 'hidden'; };
    sync(); v.textTracks.addEventListener('addtrack', sync);
    return () => v.textTracks.removeEventListener('addtrack', sync);
  }, [useNativeTrack, trackSrc, subTrackRev]);

  const updateSubStyle = useCallback((patch: Partial<SubStylePrefs>) => setSubStyle((prev) => { const n = sanitizeSubStyle(patch, prev); saveSubStylePrefs(n); return n; }), []);
  const cycleSubLang = useCallback(() => {
    setSubStyle((prev) => {
      const order: SubLangMode[] = ['bilingual', 'en', 'zh'];
      const nextMode = order[(order.indexOf(prev.langMode) + 1) % order.length];
      const next = sanitizeSubStyle({ langMode: nextMode }, prev);
      saveSubStylePrefs(next);
      flashHud(nextMode === 'en' ? '仅看英文 · 按住 H 偷看中文' : nextMode === 'zh' ? '字幕：仅看中文' : '字幕：双语模式');
      return next;
    });
  }, [flashHud]);
  const toggleFullscreen = useCallback(() => {
    if (getFullscreenElement()) {
      exitAnyFullscreen();
      showControls();
      return;
    }
    const stage = stageRef.current as FullscreenEl | null;
    const v = videoRef.current as (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | null;
    const fallbackVideoFs = () => {
      if (v?.webkitEnterFullscreen) {
        try { v.webkitEnterFullscreen(); } catch { /* ignore */ }
      } else if (v?.requestFullscreen) {
        void v.requestFullscreen().catch(() => {});
      }
    };
    const stageReq = stage?.requestFullscreen || stage?.webkitRequestFullscreen || stage?.mozRequestFullScreen || stage?.msRequestFullscreen;
    if (stage && stageReq) {
      try {
        const res = stageReq.call(stage);
        if (res && typeof (res as Promise<void>).catch === 'function') {
          (res as Promise<void>).catch(() => fallbackVideoFs());
        }
      } catch {
        fallbackVideoFs();
      }
    } else {
      fallbackVideoFs();
    }
    showControls();
  }, [showControls]);
  const togglePlay = useCallback(() => { const v = videoRef.current; if (!v) return; if (v.paused) void v.play(); else v.pause(); showControls(); }, [showControls]);
  const seekTo = useCallback((sec: number) => {
    const c = Math.max(0, sec), v = videoRef.current;
    if (mode === 'direct' && v) v.currentTime = Math.min(Number.isFinite(v.duration) ? v.duration : Infinity, c);
    else setRemuxOffset(Math.floor(c));
  }, [mode]);
  const seekBy = useCallback((delta: number) => {
    const v = videoRef.current; if (!v) return;
    if (mode === 'direct') {
      v.currentTime = Math.min(Number.isFinite(v.duration) ? v.duration : Infinity, Math.max(0, v.currentTime + delta));
      flashHud(delta > 0 ? `快进 ${delta} 秒 »` : `« 快退 ${Math.abs(delta)} 秒`);
    } else {
      const next = Math.max(0, Math.floor((pendingRemuxRef.current ?? remuxOffset + (v.currentTime || 0)) + delta));
      pendingRemuxRef.current = next; flashHud(`跳转至 ${formatDuration(next)}`);
      if (timersRef.current.remux) window.clearTimeout(timersRef.current.remux);
      timersRef.current.remux = window.setTimeout(() => { const t = pendingRemuxRef.current; pendingRemuxRef.current = null; if (t !== null) setRemuxOffset(t); }, 250);
    }
    showControls();
  }, [mode, remuxOffset, flashHud, showControls]);
  const selectRate = useCallback((rate: number) => { prefsRef.current.rate = rate; setPlaybackRate(rate); if (videoRef.current) videoRef.current.playbackRate = rate; flashHud(`${rate}x 倍速`); }, [flashHud]);
  const cycleAspect = useCallback(() => {
    setAspectMode((cur) => {
      const next: AspectMode = cur === 'contain' ? 'cover' : cur === 'cover' ? 'fill' : 'contain';
      flashHud(next === 'contain' ? '画面：原比例适应' : next === 'cover' ? '画面：铺满去黑边' : '画面：全屏拉伸');
      return next;
    });
  }, [flashHud]);
  const updateSkipIntroSec = useCallback((sec: number) => {
    const clamped = Math.min(300, Math.max(10, Math.round(sec)));
    setSkipIntroSec(clamped);
    flashHud(`本剧跳片头：+${clamped}s`);
    void apiFetch(`/api/media/${encodeURIComponent(torrentHash)}/prefs`, {
      method: 'PUT', body: JSON.stringify({ skipIntroSec: clamped }), timeoutMs: 8000,
    }).catch(() => { /* keep optimistic local value */ });
  }, [torrentHash, flashHud]);

  const updatePictureLab = useCallback((patch: Partial<PictureLabPrefs>) => {
    setPictureLab((cur) => ({
      brightness: Math.min(140, Math.max(70, Math.round(patch.brightness ?? cur.brightness))),
      contrast: Math.min(140, Math.max(80, Math.round(patch.contrast ?? cur.contrast))),
      saturation: Math.min(150, Math.max(80, Math.round(patch.saturation ?? cur.saturation))),
    }));
  }, []);

  const resetPictureLab = useCallback(() => {
    setPictureLab(DEFAULT_PICTURE_LAB);
    flashHud('画质已还原默认');
  }, [flashHud]);

  const switchMode = useCallback((next: 'direct' | 'remux', atSec?: number) => {
    setDirectError(false);
    const pos = Math.max(0, atSec && atSec > 0 ? atSec : getCurrentSec());
    if (next === 'remux') { pendingDirectSeekRef.current = null; setRemuxOffset(Math.floor(pos)); }
    else if (playPosRef.current.mode === 'remux' && pos > 1) pendingDirectSeekRef.current = pos;
    setMode(next);
  }, [getCurrentSec]);

  const nextEpisode = useMemo(() => {
    const pos = episodes.findIndex((e) => e.index === fileIndex);
    if (pos === -1 || pos >= episodes.length - 1) return null;
    const ep = episodes[pos + 1], p = parseEpisodeLabel(ep.name, pos + 1);
    return { index: ep.index, label: `${p.code} · ${p.title}`, existsOnDisk: ep.existsOnDisk };
  }, [episodes, fileIndex]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (sub.onlineOpen || e.ctrlKey || e.metaKey || e.altKey || document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      const t = e.target as HTMLElement | null;
      if (t && (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable)) return;
      if (e.key === 'Escape' && sub.studioOpen) { setSub((s) => ({ ...s, studioOpen: false })); return; }
      const v = videoRef.current; if (!v) return;
      const k = e.key.toLowerCase();
      if (e.code === 'Space') { e.preventDefault(); togglePlay(); }
      else if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { e.preventDefault(); seekBy(e.key === 'ArrowRight' ? 10 : -10); }
      else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault(); const dv = e.key === 'ArrowUp' ? 0.1 : -0.1; if (dv > 0) v.muted = false;
        v.volume = Math.min(1, Math.max(0, Number((v.volume + dv).toFixed(2))));
        flashHud(v.volume === 0 ? '已静音' : `音量 ${Math.round(v.volume * 100)}%`);
      } else if (k === 'm') { v.muted = !v.muted; flashHud(v.muted ? '已静音' : `音量 ${Math.round(v.volume * 100)}%`); }
      else if (k === 'f') toggleFullscreen();
      else if (k === 's') { e.preventDefault(); seekBy(skipIntroSec); }
      else if (k === 'a') { e.preventDefault(); cycleAspect(); }
      else if (k === 'l') { e.preventDefault(); cycleSubLang(); }
      else if (k === 'h' && !e.repeat && subStyle.langMode === 'en') { setPeekZh(true); }
      else if (k === 'c') { setSub((s) => ({ ...s, studioOpen: !s.studioOpen })); showControls(); }
      else if (e.key === ']' || e.key === '[') {
        const idx = PLAYBACK_SPEEDS.indexOf(playbackRate as (typeof PLAYBACK_SPEEDS)[number]);
        selectRate(PLAYBACK_SPEEDS[Math.min(PLAYBACK_SPEEDS.length - 1, Math.max(0, (idx === -1 ? 2 : idx) + (e.key === ']' ? 1 : -1)))]);
      } else if (k === 'n' && nextEpisode?.existsOnDisk) onSelectEpisode(nextEpisode.index);
    };
    const onKeyUp = (e: KeyboardEvent) => { if (e.key.toLowerCase() === 'h') setPeekZh(false); };
    const clearPeek = () => setPeekZh(false);
    window.addEventListener('keydown', onKey);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', clearPeek);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', clearPeek);
    };
  }, [sub.onlineOpen, sub.studioOpen, subStyle.langMode, playbackRate, skipIntroSec, nextEpisode, onSelectEpisode, togglePlay, seekBy, flashHud, toggleFullscreen, showControls, selectRate, cycleAspect, cycleSubLang]);

  const onTouch = (kind: 'start' | 'move' | 'end', e: React.TouchEvent<HTMLDivElement>) => {
    const s = touchRef.current;
    if (kind === 'start') {
      if (e.touches.length !== 1) return;
      const t = e.touches[0], r = e.currentTarget.getBoundingClientRect();
      if (t.clientY > r.bottom - 88 || t.clientY < r.top + 52) return;
      Object.assign(s, { sx: t.clientX, sy: t.clientY, st: Date.now(), base: getCurrentSec(), swiping: false, delta: 0, long: false });
      if (timersRef.current.long) window.clearTimeout(timersRef.current.long);
      timersRef.current.long = window.setTimeout(() => { const v = videoRef.current; if (!v || s.swiping) return; s.long = true; s.prevRate = v.playbackRate; v.playbackRate = 2; setUi((u) => ({ ...u, lp2x: true })); }, 360);
    } else if (kind === 'move') {
      if (e.touches.length !== 1 || !s.st) return;
      const dx = e.touches[0].clientX - s.sx, dy = e.touches[0].clientY - s.sy;
      if (!s.swiping && Math.abs(dx) > 24 && Math.abs(dx) > Math.abs(dy) * 1.4) { s.swiping = true; if (timersRef.current.long) { window.clearTimeout(timersRef.current.long); timersRef.current.long = 0; } }
      if (s.swiping) { s.delta = Math.round(dx / 3.5); setUi((u) => ({ ...u, hud: `${s.delta >= 0 ? `+${s.delta}` : s.delta}s · ${formatDuration(Math.max(0, s.base + s.delta))}` })); }
    } else {
      if (timersRef.current.long) { window.clearTimeout(timersRef.current.long); timersRef.current.long = 0; }
      if (s.long) { if (videoRef.current) videoRef.current.playbackRate = s.prevRate || playbackRate; setUi((u) => ({ ...u, lp2x: false })); s.long = false; s.st = 0; return; }
      if (s.swiping) { const d = s.delta; s.swiping = false; s.st = 0; setUi((u) => ({ ...u, hud: '' })); if (Math.abs(d) >= 2) seekBy(d); return; }
      const dt = Date.now() - s.st, ch = e.changedTouches[0]; s.st = 0;
      if (!ch || dt > 260) return;
      const r = e.currentTarget.getBoundingClientRect(), rel = (ch.clientX - r.left) / Math.max(1, r.width);
      const zone = rel < 0.35 ? 'L' : rel > 0.65 ? 'R' : 'C', now = Date.now();
      if (now - s.tapAt < 300 && s.tapZone === zone) { s.tapAt = 0; s.tapZone = ''; if (zone === 'L') seekBy(-10); else if (zone === 'R') seekBy(10); else togglePlay(); }
      else { s.tapAt = now; s.tapZone = zone; setUi((u) => ({ ...u, chrome: !u.chrome })); }
    }
  };

  const handleTogglePin = useCallback(async () => {
    const p = activeEpRef.current?.probe; if (!p || busyRef.current) return;
    busyRef.current = true; setUi((u) => ({ ...u, busy: true }));
    try {
      const next = !p.mediaItem.pinned;
      const res = await apiFetch<{ item: ProbeResponse['mediaItem'] }>(`/api/media/${encodeURIComponent(torrentHash)}/${fileIndex}/pin`, {
        method: 'POST', body: JSON.stringify({ pinned: next, relativePath: p.relativePath, sizeBytes: p.sizeBytes }),
      });
      patchMediaItem(res.item); toast.ok(next ? '已锁定，自动清理将跳过本片' : '已取消锁定'); onDataChanged();
    } catch (err) { toast.err(err instanceof Error ? err.message : '更新锁定失败'); }
    finally { busyRef.current = false; setUi((u) => ({ ...u, busy: false })); }
  }, [torrentHash, fileIndex, patchMediaItem, toast, onDataChanged]);
  pinActionRef.current = handleTogglePin;

  const handleMarkWatched = useCallback(async (immediate: boolean, thenNext = false) => {
    const p = activeEpRef.current?.probe; if (!p || busyRef.current) return;
    if (immediate && !thenNext && !(await confirm({ title: '立即看完并卸载释放空间？', description: `将删除本地文件 ${p.fileName}，观看历史仍会保留。`, confirmLabel: '确认卸载', danger: true }))) return;
    busyRef.current = true; setUi((u) => ({ ...u, busy: true }));
    try {
      const res = await apiFetch<{ item: ProbeResponse['mediaItem'] | null; unloadedImmediately: boolean }>(`/api/media/${encodeURIComponent(torrentHash)}/${fileIndex}/watched`, {
        method: 'POST', body: JSON.stringify({ immediate, relativePath: p.relativePath, sizeBytes: p.sizeBytes }),
      });
      onDataChanged();
      if (thenNext && nextEpisode?.existsOnDisk) { activeEpRef.current = null; onSelectEpisode(nextEpisode.index); return; }
      if (res.unloadedImmediately) { activeEpRef.current = null; toast.ok('已卸载释放空间'); onBack(); }
      else if (res.item) { patchMediaItem(res.item); toast.ok(`已标记看完，${formatCountdown(res.item.deleteAfterAt)}`); }
    } catch (err) { toast.err(err instanceof Error ? err.message : '操作失败'); }
    finally { busyRef.current = false; setUi((u) => ({ ...u, busy: false })); }
  }, [confirm, torrentHash, fileIndex, onDataChanged, nextEpisode, onSelectEpisode, toast, onBack, patchMediaItem]);

  const handleBack = useCallback(() => { flushAndClear(); onBack(); }, [flushAndClear, onBack]);

  const handleSubtitleUpload = async (file: File) => {
    setSub((s) => ({ ...s, uploading: true }));
    try {
      const form = new FormData(); form.append('file', file);
      const res = await apiFetch<{ ok: boolean; subtitle: SubtitleTrack }>(`/api/stream/${encodeURIComponent(torrentHash)}/${fileIndex}/subtitle/upload`, { method: 'POST', body: form });
      setProbeData((p) => (p ? { ...p, probe: { ...p.probe, subtitles: [res.subtitle, ...p.probe.subtitles] } } : p));
      setSub((s) => ({ ...s, id: res.subtitle.id, offset: 0 })); toast.ok(`已挂载字幕：${file.name}`);
    } catch (err) { toast.err(err instanceof Error ? err.message : '字幕上传失败'); }
    finally { setSub((s) => ({ ...s, uploading: false })); }
  };

  const hudActions = useMemo(() => ({
    back: handleBack, togglePlay, seekBy, seekTo, switchMode, selectRate, cycleAspect,
    setSkipIntroSec: updateSkipIntroSec, updatePictureLab, resetPictureLab,
    toggleFullscreen, selectEpisode: onSelectEpisode,
    selectAudio: (idx: number, sec: number) => { setAudioTrack(idx); switchMode('remux', sec); },
    toggleSubStudio: () => { setSub((s) => ({ ...s, studioOpen: !s.studioOpen })); showControls(); },
    cycleSubLang,
    openOnlineSub: (lang?: 'zh' | 'en' | 'all') => { if (getFullscreenElement()) exitAnyFullscreen(); setSub((s) => ({ ...s, studioOpen: false, onlineOpen: true, onlineLang: lang ?? (subStyle.langMode === 'en' ? 'en' : 'zh') })); },
    toggleEpisodes: () => setUi((u) => ({ ...u, drawer: !u.drawer })),
    markWatchedNext: () => void handleMarkWatched(true, true),
    keepChrome: (hold: boolean) => setUi((u) => (u.hold === hold ? u : { ...u, hold })),
    persistVol: (v: number, m: boolean) => { prefsRef.current.volume = v; prefsRef.current.muted = m; },
    setPlaying: (playing: boolean) => setUi((u) => (u.playing === playing ? u : { ...u, playing })),
    notify: (m: string, isErr?: boolean) => (isErr ? toast.err(m) : toast.ok(m)),
  }), [handleBack, togglePlay, seekBy, seekTo, switchMode, selectRate, cycleAspect, cycleSubLang, subStyle.langMode, updateSkipIntroSec, updatePictureLab, resetPictureLab, toggleFullscreen, onSelectEpisode, showControls, handleMarkWatched, toast]);

  const videoFilterCss = useMemo(() => buildVideoFilterCss(pictureLab), [pictureLab]);

  const streamSrc = probeData ? (mode === 'direct' ? probeData.urls.direct : `${probeData.urls.remux}${probeData.urls.remux.includes('?') ? '&' : '?'}start=${remuxOffset}&audio=${audioTrack}`) : '';
  const epMeta = useMemo(() => { const pos = episodes.findIndex((e) => e.index === fileIndex); return pos >= 0 && episodes.length > 1 ? parseEpisodeLabel(episodes[pos].name, pos) : null; }, [episodes, fileIndex]);
  const displayTitle = epMeta ? `${torrentName || (probeData ? parseMediaTitle(probeData.fileName).title : '')} · ${epMeta.code} ${epMeta.title}` : torrentName || (probeData ? parseMediaTitle(probeData.fileName).title : '影院播放');
  const nativeCss = useMemo(() => (useNativeTrack ? buildNativeCueCss(subStyle, ui.nativeFs) : ''), [useNativeTrack, ui.nativeFs, subStyle]);
  const hudVisible = ui.chrome || !ui.playing || sub.studioOpen || ui.hold;
  const showSidebar = episodes.length > 1 && ui.drawer;

  return (
    <div className="min-h-dvh bg-[#070709] text-zinc-100">
      <style>{STAGE_FULLSCREEN_CSS}</style>
      {nativeCss && <style>{nativeCss}</style>}
      <div className="max-w-[1460px] mx-auto px-3 sm:px-6 py-3 sm:py-5 space-y-4">
        {loading ? (
          <div className="space-y-4"><Skeleton className="w-full aspect-video rounded-3xl" /><Skeleton className="w-full h-24 rounded-3xl" /></div>
        ) : error ? (
          <div className="cinema-surface rounded-3xl border-rose-500/30 p-8 max-w-xl mx-auto mt-16 space-y-4">
            <div className="flex items-start gap-3"><AlertCircle className="w-5 h-5 text-rose-400 shrink-0 mt-0.5" /><div><h1 className="text-base font-semibold text-white">无法启动播放</h1><p className="text-xs text-rose-200/85 mt-1">{error}</p></div></div>
            <div className="flex items-center gap-2"><button type="button" onClick={() => void loadMedia()} className="btn-ivory px-5 py-2 text-xs">重试加载</button><button type="button" onClick={onBack} className="btn-ghost px-4 py-2 text-xs">返回影院</button></div>
          </div>
        ) : probeData && (
          <div className={`grid grid-cols-1 gap-5 ${showSidebar ? 'xl:grid-cols-4' : ''}`}>
            <div className={`${showSidebar ? 'xl:col-span-3' : ''} space-y-4`}>
              <div ref={stageRef} onMouseMove={onStagePointerMove} onPointerMove={onStagePointerMove} onMouseLeave={() => { if (!ui.stageFs && ui.playing && !sub.studioOpen && !ui.hold) setUi((u) => (u.chrome ? { ...u, chrome: false } : u)); }}
                onTouchStart={(e) => onTouch('start', e)} onTouchMove={(e) => onTouch('move', e)} onTouchEnd={(e) => onTouch('end', e)}
                className={`cv-player-stage overflow-hidden relative select-none ${ui.stageFs ? `fixed inset-0 w-full h-full bg-[#010101] flex flex-col justify-center ${hudVisible ? '' : 'cursor-none'}` : 'bg-black rounded-3xl border border-white/[0.08] shadow-[0_32px_90px_-24px_rgba(0,0,0,0.96)]'}`}>
                <video ref={videoRef} src={streamSrc} autoPlay playsInline controls={ui.nativeFs} crossOrigin="anonymous"
                  onClick={() => { if (timersRef.current.click) { window.clearTimeout(timersRef.current.click); timersRef.current.click = 0; return; } timersRef.current.click = window.setTimeout(() => { timersRef.current.click = 0; togglePlay(); }, 200); }}
                  onDoubleClick={() => { if (timersRef.current.click) { window.clearTimeout(timersRef.current.click); timersRef.current.click = 0; } toggleFullscreen(); }}
                  onLoadedMetadata={(e) => {
                    const v = e.currentTarget;
                    v.volume = prefsRef.current.volume; v.muted = prefsRef.current.muted; v.playbackRate = prefsRef.current.rate;
                    if (mode === 'direct' && pendingDirectSeekRef.current !== null) {
                      v.currentTime = Math.min(Number.isFinite(v.duration) ? v.duration : Infinity, pendingDirectSeekRef.current);
                      pendingDirectSeekRef.current = null; resumeDoneRef.current = true; return;
                    }
                    if (resumeDoneRef.current) return; resumeDoneRef.current = true;
                    const saved = probeData.mediaItem?.positionSec || 0, dur = probeData.probe.durationSec || v.duration || 0;
                    if (mode === 'direct' && saved > 5 && (dur === 0 || saved < dur * 0.95)) v.currentTime = saved;
                  }}
                  onTimeUpdate={() => void reportProgress(getCurrentSec(), false)}
                  onPause={() => void reportProgress(getCurrentSec(), true)}
                  onEnded={() => void reportProgress(probeData.probe.durationSec || videoRef.current?.duration || getCurrentSec(), true)}
                  onError={() => { if (mode === 'direct') setDirectError(true); }}
                  style={videoFilterCss ? { filter: videoFilterCss } : undefined}
                  className={`cloudvideo-player relative z-0 w-full bg-black ${ui.stageFs ? 'h-full min-h-0' : 'aspect-video'} ${aspectMode === 'cover' ? 'object-cover' : aspectMode === 'fill' ? 'object-fill' : 'object-contain'}`}>
                  {activeSub && trackSrc && <track key={`${activeSub.id}-${subTrackRev}`} kind="subtitles" src={trackSrc} label={activeSub.title} default={useNativeTrack} />}
                </video>
                <SubtitleOverlay videoRef={videoRef} streamSrc={streamSrc} mode={mode} remuxOffset={remuxOffset} cueIndex={cueIndex} subOffsetSec={sub.offset} subStyle={subStyle} stageFullscreen={ui.stageFs} nativeVideoFullscreen={ui.nativeFs} hudVisible={hudVisible} enabled={Boolean(activeSub)} peekZh={peekZh} />
                <SubtitleStudio open={sub.studioOpen} subtitles={probeData.probe.subtitles} selectedSubId={sub.id} uploadingSub={sub.uploading} subStyle={subStyle} subOffsetSec={sub.offset} cueIndex={cueIndex} stageFullscreen={ui.stageFs}
                  onSelectSub={(id) => setSub((s) => ({ ...s, id, offset: 0 }))} onUploadFile={(f) => void handleSubtitleUpload(f)} onOpenOnlineSearch={hudActions.openOnlineSub}
                  onUpdateStyle={updateSubStyle} onOffsetChange={(fn) => setSub((s) => ({ ...s, offset: fn(s.offset) }))} onClose={() => setSub((s) => ({ ...s, studioOpen: false }))} />
                <PlayerHud videoRef={videoRef} streamSrc={streamSrc} probeData={probeData} displayTitle={displayTitle} mode={mode} remuxOffset={remuxOffset} audioTrack={audioTrack} playbackRate={playbackRate} aspectMode={aspectMode}
                  skipIntroSec={skipIntroSec} pictureLab={pictureLab}
                  liveDownload={liveDownload} hasSubtitle={Boolean(sub.id)} subLangMode={subStyle.langMode} subStudioOpen={sub.studioOpen} stageFullscreen={ui.stageFs} controlsVisible={ui.chrome} gestureHud={ui.hud} longPress2x={ui.lp2x}
                  episodesCount={episodes.length} episodeDrawerOpen={ui.drawer} nextEpisode={nextEpisode} actions={hudActions} />
              </div>

              {directError && mode === 'direct' && (
                <div className="rounded-2xl border border-amber-400/30 bg-amber-500/10 px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="text-xs text-amber-200">浏览器不支持直接解码（{probeData.probe.container.toUpperCase()} / {probeData.probe.audioCodec.toUpperCase()}），可一键切换无损 Remux（保留断点进度）或调用本地播放器。</div>
                  <div className="flex items-center gap-2 shrink-0"><button type="button" onClick={() => switchMode('remux')} className="btn-ivory px-4 py-1.5 text-xs">切换无损 Remux</button><a href={probeData.urls.potplayer} className="btn-ghost px-3.5 py-1.5 text-xs">PotPlayer</a></div>
                </div>
              )}

              <div className="cinema-surface rounded-3xl p-5 space-y-4">
                <div className="flex flex-col md:flex-row md:items-start justify-between gap-4">
                  <div className="min-w-0 space-y-2">
                    <h1 className="text-lg font-semibold tracking-tight text-white break-words">{displayTitle}</h1>
                    <div className="text-[11px] text-zinc-500 break-all">{probeData.fileName}</div>
                    <div className="flex items-center gap-1.5 flex-wrap tabular-nums">
                      {probeData.probe.width > 0 && <Badge>{probeData.probe.width} × {probeData.probe.height}</Badge>}
                      <Badge className="uppercase">{probeData.probe.videoCodec || 'VIDEO'} · {probeData.probe.audioCodec || 'AUDIO'}</Badge>
                      <Badge>{formatBytes(probeData.sizeBytes)}</Badge>
                      <Badge>建议 ≥ {probeData.probe.requiredMbps} Mbps</Badge>
                      {probeData.mediaItem.deleteAfterAt && !probeData.mediaItem.pinned && <Badge tone="rose">{formatCountdown(probeData.mediaItem.deleteAfterAt)}</Badge>}
                      {!probeData.probe.canDirectPlay && mode === 'direct' && !directError && <button type="button" onClick={() => switchMode('remux')} className="px-2.5 py-0.5 rounded-full text-[11px] bg-amber-400/15 border border-amber-400/30 text-amber-200 hover:bg-amber-400/25">若无声点此切 Remux</button>}
                      {!probeData.probe.subtitles.length && <button type="button" onClick={() => hudActions.openOnlineSub()} className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] bg-sky-500/15 border border-sky-400/30 text-sky-200 hover:bg-sky-500/25"><Sparkles className="w-3 h-3" />暂无字幕 · 在线搜字幕</button>}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0 flex-wrap">
                    <button type="button" disabled={ui.busy} onClick={() => void handleTogglePin()} className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full text-xs border transition ${probeData.mediaItem.pinned ? 'bg-amber-400/15 border-amber-400/35 text-amber-200' : 'bg-white/[0.06] border-white/[0.08] text-zinc-200 hover:bg-white/[0.12]'}`}><Pin className="w-3.5 h-3.5" />{probeData.mediaItem.pinned ? '已锁定' : '锁定'}</button>
                    <button type="button" disabled={ui.busy} onClick={() => void handleMarkWatched(false)} className="btn-ghost px-3.5 py-2 text-xs"><CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />标为已看</button>
                    <button type="button" disabled={ui.busy} onClick={() => void handleMarkWatched(true)} className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full text-xs border border-rose-500/30 bg-rose-500/10 hover:bg-rose-500 text-rose-200 hover:text-white transition"><Trash2 className="w-3.5 h-3.5" />看完卸载</button>
                  </div>
                </div>
                <ExternalLinksRow urls={probeData.urls} onNotify={hudActions.notify} />
              </div>
            </div>

            {showSidebar && (
              <aside className="cinema-surface rounded-3xl p-4 h-fit max-h-[760px] flex flex-col">
                <div className="flex items-center justify-between pb-3 border-b border-white/[0.075] px-1">
                  <span className="flex items-center gap-2 text-sm font-medium text-white"><Film className="w-4 h-4 text-zinc-400" />剧集列表</span>
                  <span className="text-xs text-zinc-400 tabular-nums">{episodes.length} 集</span>
                </div>
                <div className="mt-3 space-y-1.5 overflow-y-auto pr-1">
                  {episodes.map((ep, i) => {
                    const active = ep.index === fileIndex, p = parseEpisodeLabel(ep.name, i), pct = Math.min(100, Math.round(ep.progress * 100)), watched = Boolean(ep.media?.watchedAt);
                    return (
                      <button key={ep.index} type="button" disabled={!ep.existsOnDisk} onClick={() => onSelectEpisode(ep.index)}
                        className={`w-full text-left p-3 rounded-2xl border text-xs transition relative overflow-hidden ${active ? 'bg-white text-zinc-950 border-white font-medium shadow-md' : ep.existsOnDisk ? 'bg-white/[0.03] border-white/[0.06] text-zinc-200 hover:bg-white/[0.08]' : 'bg-white/[0.01] border-transparent text-zinc-600 cursor-not-allowed'}`}>
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0"><span className={`text-[11px] font-mono shrink-0 ${active ? 'text-zinc-600' : 'text-zinc-500'}`}>{p.code}</span><span className="truncate" title={ep.name}>{p.title}</span></div>
                          <div className="flex items-center gap-1 shrink-0">
                            {ep.media?.pinned && <Pin className={`w-3 h-3 ${active ? 'text-amber-700' : 'text-amber-400'}`} />}
                            {watched && <CheckCircle2 className={`w-3.5 h-3.5 ${active ? 'text-emerald-700' : 'text-emerald-400'}`} />}
                          </div>
                        </div>
                        <div className={`flex items-center justify-between text-[11px] mt-1 tabular-nums ${active ? 'text-zinc-700' : 'text-zinc-500'}`}>
                          <span>{formatBytes(ep.size)}</span>
                          <span>{watched ? '已看' : ep.existsOnDisk ? (pct >= 100 ? '可播' : `缓冲 ${pct}%`) : ep.priority > 0 ? '下载中' : '待预载'}</span>
                        </div>
                        {ep.existsOnDisk && pct > 0 && pct < 100 && <div className="absolute bottom-0 inset-x-0 h-[2px] bg-white/10"><div className={active ? 'h-full bg-zinc-900' : 'h-full bg-amber-400'} style={{ width: `${pct}%` }} /></div>}
                      </button>
                    );
                  })}
                </div>
              </aside>
            )}
          </div>
        )}
      </div>

      {probeData && (
        <OnlineSubModal open={sub.onlineOpen} torrentHash={torrentHash} fileIndex={fileIndex} fileName={probeData.fileName} initialLang={sub.onlineLang}
          onClose={() => setSub((s) => ({ ...s, onlineOpen: false }))}
          onMounted={(track, label) => { setProbeData((p) => (p ? { ...p, probe: { ...p.probe, subtitles: [track, ...p.probe.subtitles] } } : p)); setSub((s) => ({ ...s, id: track.id, offset: 0 })); toast.ok(`已在线挂载字幕（${label}）`); }} />
      )}
    </div>
  );
};

export default PlayerPage;
