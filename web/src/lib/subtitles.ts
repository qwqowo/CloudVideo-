export interface ParsedVttCue { start: number; end: number; lines: string[]; alignTop: boolean; }
export interface CueIndex { cues: ParsedVttCue[]; maxEnd: number[]; hasChinese: boolean; hasForeign: boolean; }
export type SubLangMode = 'bilingual' | 'en' | 'zh';
export interface SubStylePrefs {
  fontSizePx: number;
  bottomPct: number;
  color: string;
  fontWeight: 400 | 500 | 600 | 700;
  strokeStrength: 0 | 1 | 2 | 3;
  bgOpacity: number;
  secondaryScale: number;
  langMode: SubLangMode;
  zhOnly: boolean;
  swapBilingual: boolean;
}

const STORAGE_KEY = 'cloudvideo_sub_style_v2';
export const EMPTY_CUE_INDEX: CueIndex = { cues: [], maxEnd: [], hasChinese: false, hasForeign: false };
export const DEFAULT_SUB_STYLE: SubStylePrefs = {
  fontSizePx: 22, bottomPct: 10, color: '#FFFFFF', fontWeight: 600,
  strokeStrength: 2, bgOpacity: 0, secondaryScale: 80, langMode: 'bilingual', zhOnly: false, swapBilingual: false,
};
export const SUB_LANG_MODES: Array<{ id: SubLangMode; label: string; short: string; desc: string }> = [
  { id: 'bilingual', label: '双语', short: '双语', desc: '同时显示中英文 / 原文字幕' },
  { id: 'en', label: '仅英文', short: '仅英', desc: '隐藏中文翻译专练外语，按住 H 可临时偷看中文' },
  { id: 'zh', label: '仅中文', short: '仅中', desc: '隐藏外语行，仅保留中文字幕' },
];
export const SUB_COLOR_SWATCHES = [
  { label: '纯净白', hex: '#FFFFFF' }, { label: '经典黄', hex: '#FDE68A' },
  { label: '柔灰白', hex: '#E4E4E7' }, { label: '冰河蓝', hex: '#BAE6FD' },
  { label: '薄荷青', hex: '#A7F3D0' },
] as const;
export const SUB_STYLE_PRESETS: Array<{ label: string; patch: Partial<SubStylePrefs>; accent?: boolean }> = [
  { label: '影院描边', patch: { color: '#FFFFFF', strokeStrength: 2, bgOpacity: 0, fontWeight: 600 } },
  { label: '柔雾胶囊', patch: { color: '#FFFFFF', strokeStrength: 0, bgOpacity: 55, fontWeight: 500 } },
  { label: '经典暖黄', patch: { color: '#FDE68A', strokeStrength: 2, bgOpacity: 0, fontWeight: 600 }, accent: true },
];

const clamp = (v: unknown, min: number, max: number, fb: number) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : fb;
};

export function sanitizeSubStyle(patch: Partial<SubStylePrefs>, base: SubStylePrefs = DEFAULT_SUB_STYLE): SubStylePrefs {
  const m = { ...base, ...patch };
  const fw = m.fontWeight === 400 || m.fontWeight === 500 || m.fontWeight === 600 || m.fontWeight === 700 ? m.fontWeight : base.fontWeight;
  const st = m.strokeStrength === 0 || m.strokeStrength === 1 || m.strokeStrength === 2 || m.strokeStrength === 3 ? m.strokeStrength : base.strokeStrength;
  const color = typeof m.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(m.color) ? m.color : base.color;
  let langMode: SubLangMode = base.langMode;
  if (patch.langMode === 'bilingual' || patch.langMode === 'en' || patch.langMode === 'zh') {
    langMode = patch.langMode;
  } else if (patch.zhOnly !== undefined) {
    langMode = patch.zhOnly ? 'zh' : 'bilingual';
  }
  return {
    fontSizePx: clamp(m.fontSizePx, 14, 52, base.fontSizePx),
    bottomPct: clamp(m.bottomPct, 4, 42, base.bottomPct),
    color, fontWeight: fw, strokeStrength: st,
    bgOpacity: clamp(m.bgOpacity, 0, 85, base.bgOpacity),
    secondaryScale: clamp(m.secondaryScale, 60, 100, base.secondaryScale),
    langMode, zhOnly: langMode === 'zh', swapBilingual: Boolean(m.swapBilingual),
  };
}

export const loadSubStylePrefs = (): SubStylePrefs => {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? sanitizeSubStyle(JSON.parse(raw) as Partial<SubStylePrefs>) : DEFAULT_SUB_STYLE;
  } catch { return DEFAULT_SUB_STYLE; }
};

export const saveSubStylePrefs = (style: SubStylePrefs): void => {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(style)); } catch { /* quota */ }
};

export function buildSubtitleTextShadow(s: 0 | 1 | 2 | 3): string {
  if (s === 0) return '0 1px 4px rgba(0,0,0,0.78)';
  if (s === 1) return '0 2px 5px rgba(0,0,0,0.9),1px 1px 0 rgba(0,0,0,0.85),-1px -1px 0 rgba(0,0,0,0.85),1px -1px 0 rgba(0,0,0,0.85),-1px 1px 0 rgba(0,0,0,0.85)';
  if (s === 2) return '0 2px 7px rgba(0,0,0,0.95),0 0 12px rgba(0,0,0,0.85),1.5px 1.5px 0 rgba(0,0,0,0.95),-1.5px -1.5px 0 rgba(0,0,0,0.95),1.5px -1.5px 0 rgba(0,0,0,0.95),-1.5px 1.5px 0 rgba(0,0,0,0.95),0 1.5px 0 rgba(0,0,0,0.95),0 -1.5px 0 rgba(0,0,0,0.95)';
  return '0 3px 10px rgba(0,0,0,1),0 0 16px rgba(0,0,0,0.95),2px 2px 0 #000,-2px -2px 0 #000,2px -2px 0 #000,-2px 2px 0 #000,0 2px 0 #000,0 -2px 0 #000,2px 0 0 #000,-2px 0 0 #000';
}

const TIME_RE = /^(\d{1,2}:\d{2}:\d{2}[.,]\d{1,3}|\d{1,2}:\d{2}[.,]\d{1,3})\s*-->\s*(\d{1,2}:\d{2}:\d{2}[.,]\d{1,3}|\d{1,2}:\d{2}[.,]\d{1,3})(.*)$/;

const parseTs = (ts: string): number => {
  const p = ts.trim().replace(',', '.').split(':');
  const sec = Number(p.pop() || '0'), min = Number(p.pop() || '0'), hr = p.length ? Number(p.pop() || '0') : 0;
  return Number.isFinite(sec + min + hr) ? hr * 3600 + min * 60 + sec : 0;
};

const cleanLine = (raw: string): string =>
  raw.replace(/\{[^}]*\}/g, '').replace(/<\/?[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'").replace(/&amp;/gi, '&').trim();

export const isForeignLine = (l: string): boolean =>
  /[\u3040-\u30ff\uac00-\ud7af]/.test(l) || (/[a-zA-Z\u00c0-\u024f]/.test(l) && !/[\u4e00-\u9fff]/.test(l));
export const isChineseLine = (l: string): boolean =>
  /[\u4e00-\u9fff]/.test(l) && !/[\u3040-\u30ff]/.test(l);

export function parseWebVttCues(vtt: string): CueIndex {
  const cues: ParsedVttCue[] = [];
  let hasChinese = false, hasForeign = false;
  for (const block of vtt.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split(/\n[ \t]*\n+/)) {
    const trimmed = block.trimStart();
    if (!trimmed || /^(?:WEBVTT|NOTE|STYLE|REGION)\b/.test(trimmed)) continue;
    const lines = block.split('\n');
    const idx = lines.findIndex((l) => l.includes('-->'));
    const m = idx >= 0 ? lines[idx].trim().match(TIME_RE) : null;
    if (!m) continue;
    const start = parseTs(m[1]), end = parseTs(m[2]);
    if (end <= start) continue;
    const textLines = lines.slice(idx + 1).map(cleanLine).filter(Boolean);
    if (textLines.length) {
      if (!hasChinese && textLines.some(isChineseLine)) hasChinese = true;
      if (!hasForeign && textLines.some(isForeignLine)) hasForeign = true;
      cues.push({ start, end, lines: textLines, alignTop: /\bline:\s*(?:[0-9]|1[0-9]|20)%/i.test(m[3] || '') });
    }
  }
  cues.sort((a, b) => a.start - b.start || a.end - b.end);
  const maxEnd = new Array<number>(cues.length);
  let hi = 0;
  for (let i = 0; i < cues.length; i++) { if (cues[i].end > hi) hi = cues[i].end; maxEnd[i] = hi; }
  return { cues, maxEnd, hasChinese, hasForeign };
}

/** O(log N + k) binary-search cue lookup using prefix maxEnd pruning. */
export function findActiveCues(index: CueIndex, timeSec: number, offsetSec: number): ParsedVttCue[] {
  const { cues, maxEnd } = index;
  if (!cues.length) return [];
  const t = timeSec - offsetSec;
  let lo = 0, hi = cues.length - 1, ub = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (cues[mid].start <= t) { ub = mid; lo = mid + 1; } else hi = mid - 1;
  }
  if (ub === -1) return [];
  const matched: ParsedVttCue[] = [];
  for (let i = ub; i >= 0 && maxEnd[i] > t; i--) if (cues[i].end > t) matched.push(cues[i]);
  if (matched.length <= 1) return matched;
  matched.reverse();
  const seen = new Set<string>();
  return matched.filter((c) => {
    const k = `${c.alignTop ? 'T' : 'B'}:${c.lines.join('\n').replace(/\s+/g, '').toLowerCase()}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

export const activeCuesSignature = (cues: ParsedVttCue[]): string =>
  cues.length ? cues.map((c) => `${c.alignTop ? 1 : 0}:${c.start}:${c.end}:${c.lines.join('|')}`).join('\n') : '';

export function resolveBilingualLines(
  lines: string[],
  style: Pick<SubStylePrefs, 'langMode' | 'zhOnly' | 'swapBilingual'>,
  opts: { trackIsBilingual?: boolean; peekZh?: boolean } = {}
): { isBilingual: boolean; items: Array<{ text: string; secondary: boolean; peek?: boolean }> } {
  const hasZh = lines.some(isChineseLine);
  const hasFg = lines.some(isForeignLine);
  const isBilingual = hasZh && hasFg;
  const trackBilingual = Boolean(opts.trackIsBilingual || isBilingual);
  const mode: SubLangMode = style.langMode || (style.zhOnly ? 'zh' : 'bilingual');

  if (mode === 'en') {
    if (opts.peekZh && hasZh) {
      const fg = lines.filter((l) => !isChineseLine(l));
      const zh = lines.filter(isChineseLine);
      return {
        isBilingual,
        items: [
          ...fg.map((text) => ({ text, secondary: false })),
          ...zh.map((text) => ({ text, secondary: true, peek: true })),
        ],
      };
    }
    if (hasFg) {
      const fg = lines.filter((l) => !isChineseLine(l));
      return { isBilingual, items: fg.map((text) => ({ text, secondary: false })) };
    }
    // Suppress stray Chinese-only cues / ASS timing tails when the track itself has foreign lines
    if (trackBilingual && hasZh) return { isBilingual, items: [] };
    return { isBilingual, items: lines.map((text) => ({ text, secondary: false })) };
  }

  if (mode === 'zh') {
    if (hasZh) {
      const zh = lines.filter((l) => !isForeignLine(l));
      return { isBilingual, items: zh.map((text) => ({ text, secondary: false })) };
    }
    if (trackBilingual && hasFg) return { isBilingual, items: [] };
    return { isBilingual, items: lines.map((text) => ({ text, secondary: false })) };
  }

  let visible = [...lines];
  if (isBilingual && style.swapBilingual && visible.length >= 2) {
    const zh = visible.filter((l) => !isForeignLine(l)), fg = visible.filter(isForeignLine);
    visible = isForeignLine(visible[0]) ? [...zh, ...fg] : [...fg, ...zh];
  }
  return { isBilingual, items: visible.map((text) => ({ text, secondary: isBilingual && isForeignLine(text) })) };
}

const fmtTs = (sec: number) => {
  const ms = Math.round(Math.max(0, sec) * 1000);
  const h = Math.floor(ms / 3_600_000), m = Math.floor((ms % 3_600_000) / 60_000), s = Math.floor((ms % 60_000) / 1000);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(ms % 1000).padStart(3, '0')}`;
};
const escVtt = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function buildStyledNativeVtt(cueIndex: CueIndex, style: SubStylePrefs, offsetSec: number): string {
  const out = ['WEBVTT', ''];
  const bottomLine = Math.max(45, Math.min(94, 98 - style.bottomPct));
  const trackIsBilingual = cueIndex.hasChinese && cueIndex.hasForeign;
  for (const cue of cueIndex.cues) {
    const start = Math.max(0, cue.start + offsetSec), end = Math.max(0, cue.end + offsetSec);
    if (end <= start) continue;
    const { items } = resolveBilingualLines(cue.lines, style, { trackIsBilingual });
    if (!items.length) continue;
    out.push(`${fmtTs(start)} --> ${fmtTs(end)} ${cue.alignTop ? 'line:6%' : `line:${bottomLine}%`} align:center`);
    for (const it of items) out.push(it.secondary ? `<c.sec>${escVtt(it.text)}</c>` : escVtt(it.text));
    out.push('');
  }
  return out.join('\n');
}

export function buildNativeCueCss(raw: SubStylePrefs, nativeFs: boolean): string {
  const s = sanitizeSubStyle(raw);
  const basePx = Math.round(s.fontSizePx * (nativeFs ? 1.45 : 1.15));
  const secPx = Math.max(12, Math.round(basePx * (s.secondaryScale / 100)));
  const bg = s.bgOpacity > 0 ? `rgba(7,7,9,${(s.bgOpacity / 100).toFixed(2)})` : 'transparent';
  return `video.cloudvideo-player::cue{color:${s.color}!important;font-size:${basePx}px!important;font-weight:${s.fontWeight}!important;background:${bg}!important;text-shadow:${buildSubtitleTextShadow(s.strokeStrength)}!important;line-height:1.42!important;}video.cloudvideo-player::cue(.sec){font-size:${secPx}px!important;opacity:0.86!important;}`;
}
