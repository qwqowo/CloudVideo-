let unauthorizedHandler: (() => void) | null = null;
let lastUnauthAt = 0;

export function setUnauthorizedHandler(fn: () => void): void { unauthorizedHandler = fn; }
export function triggerUnauthorized(): void {
  if (Date.now() - lastUnauthAt > 500) { lastUnauthAt = Date.now(); unauthorizedHandler?.(); }
}

export interface ApiError extends Error { status?: number; retryAfterSec?: number; }
export interface ApiFetchOptions extends RequestInit { timeoutMs?: number; }

export async function apiFetch<T>(url: string, init: ApiFetchOptions = {}): Promise<T> {
  const { timeoutMs = 20_000, signal: extSignal, ...rest } = init;
  const headers = new Headers(rest.headers);
  if (rest.body && !(rest.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const ctrl = new AbortController();
  const onAbort = () => ctrl.abort(extSignal?.reason);
  if (extSignal) {
    if (extSignal.aborted) ctrl.abort(extSignal.reason);
    else extSignal.addEventListener('abort', onAbort, { once: true });
  }
  const timer = timeoutMs > 0 ? window.setTimeout(() => ctrl.abort(new Error('请求超时')), timeoutMs) : 0;
  try {
    const res = await fetch(url, { ...rest, headers, credentials: 'include', signal: ctrl.signal });
    if (!res.ok) {
      let msg = res.status === 401 ? '未登录或登录已过期' : `请求失败 (${res.status})`;
      let retryAfterSec = Number(res.headers.get('retry-after')) || undefined;
      try {
        const d = (await res.json()) as { message?: string; error?: string; retryAfterSec?: number };
        msg = d.message || d.error || msg;
        if (typeof d.retryAfterSec === 'number') retryAfterSec = d.retryAfterSec;
      } catch { /* non-JSON error */ }
      if (res.status === 401 && !url.startsWith('/api/auth/login')) triggerUnauthorized();
      const err: ApiError = new Error(msg);
      err.status = res.status;
      if (retryAfterSec) err.retryAfterSec = retryAfterSec;
      throw err;
    }
    if (res.status === 204 || res.headers.get('content-length') === '0') return undefined as T;
    const text = await res.text();
    return (text ? JSON.parse(text) : undefined) as T;
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError' && !extSignal?.aborted) {
      throw new Error('请求超时，请检查网络连接');
    }
    throw err;
  } finally {
    if (timer) window.clearTimeout(timer);
    extSignal?.removeEventListener('abort', onAbort);
  }
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0, v = bytes;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  if (v >= 1023.95 && i < units.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(i >= 2 ? 2 : i === 1 && v < 10 ? 1 : 0)} ${units[i]}`;
}

export const formatSpeed = (bps: number): string => `${formatBytes(bps)}/s`;

export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '00:00';
  const t = Math.floor(seconds), h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60;
  const p = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${p(m)}:${p(s)}` : `${p(m)}:${p(s)}`;
}

export function formatCountdown(targetMs: number | null): string {
  if (!targetMs) return '';
  const diff = targetMs - Date.now();
  if (diff <= 0) return '即将卸载';
  const mins = Math.ceil(diff / 60_000);
  if (mins < 60) return `${mins}m 后卸载`;
  const hrs = Math.floor(mins / 60), rm = mins % 60;
  if (hrs < 24) return rm > 0 ? `${hrs}h ${rm}m 后卸载` : `${hrs}h 后卸载`;
  const days = Math.floor(hrs / 24), rh = hrs % 24;
  return rh > 0 ? `${days}d ${rh}h 后卸载` : `${days}d 后卸载`;
}

export function formatTimeAgo(ts: number | null): string {
  if (!ts) return '—';
  const mins = Math.floor(Math.max(0, Date.now() - ts) / 60_000);
  if (mins < 1) return '刚刚';
  if (mins < 60) return `${mins} 分钟前`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs} 小时前`;
  const days = Math.floor(hrs / 24);
  return days < 365 ? `${days} 天前` : new Date(ts).toLocaleDateString();
}

export interface ParsedMediaTitle { title: string; year?: string; resolution?: string; tags: string[]; }

const TITLE_CACHE = new Map<string, ParsedMediaTitle>();
const CUT_RE = /\b(2160p|1080p|720p|4k|uhd|web-?dl|webrip|blu-?ray|bdrip|remux|hdtv|x264|x265|hevc|h\.?264|h\.?265|s\d{2}e?\d{0,2})\b/i;

export function parseMediaTitle(rawName: string): ParsedMediaTitle {
  const hit = TITLE_CACHE.get(rawName);
  if (hit) return hit;
  const base = rawName.replace(/\.[a-z0-9]{2,4}$/i, '');
  const tags: string[] = [];
  const resolution = /\b(2160p|4k|uhd)\b/i.test(base) ? '4K' : /\b1080p\b/i.test(base) ? '1080P' : /\b720p\b/i.test(base) ? '720P' : undefined;
  if (/\b(hdr10\+?|hdr|dv|dovi|dolby\.?vision)\b/i.test(base)) tags.push('HDR');
  if (/\bremux\b/i.test(base)) tags.push('REMUX');
  else if (/\b(blu-?ray|bdrip|bdremux)\b/i.test(base)) tags.push('BLURAY');
  else if (/\bweb-?dl\b/i.test(base)) tags.push('WEB-DL');
  else if (/\bwebrip\b/i.test(base)) tags.push('WEBRIP');
  if (/\b(x265|h\.?265|hevc)\b/i.test(base)) tags.push('HEVC');
  else if (/\b(x264|h\.?264|avc)\b/i.test(base)) tags.push('H264');
  else if (/\bav1\b/i.test(base)) tags.push('AV1');
  if (/\b(atmos|truehd|dts-?hd|dts|ddp5\.?1|eac3)\b/i.test(base)) tags.push('SURROUND');

  let cleaned = base.replace(/[._]+/g, ' ').replace(/\s+/g, ' ').trim();
  const cut = cleaned.match(CUT_RE);
  if (cut && cut.index !== undefined && cut.index >= 2) cleaned = cleaned.slice(0, cut.index).trim();

  const years = [...cleaned.matchAll(/(?:^|[\s([-])((?:19|20)\d{2})(?=$|[\s)\]-])/g)];
  let year: string | undefined;
  if (years.length > 0) {
    const last = years[years.length - 1];
    const idx = last.index ?? 0;
    const isRange = new RegExp(`${last[1]}\\s*-\\s*(?:19|20)\\d{2}|(?:19|20)\\d{2}\\s*-\\s*${last[1]}`).test(cleaned);
    if (idx > 0 && !isRange) { year = last[1]; cleaned = cleaned.slice(0, idx).trim(); }
    else if (years.length > 1) year = last[1];
  } else {
    const fb = base.match(/(?:^|[.\s(_[-])((?:19|20)\d{2})(?:$|[.\s)_\]-])/);
    if (fb && (fb.index ?? 0) > 0) year = fb[1];
  }
  cleaned = cleaned.replace(/[-([\s]+$/, '').trim();
  const res: ParsedMediaTitle = { title: cleaned.length >= 2 ? cleaned : base, year, resolution, tags: tags.slice(0, 3) };
  if (TITLE_CACHE.size >= 500) TITLE_CACHE.clear();
  TITLE_CACHE.set(rawName, res);
  return res;
}

export function parseEpisodeLabel(fileName: string, fallbackIdx: number): { code: string; title: string } {
  const leaf = (fileName.split(/[\\/]/).pop() || fileName).replace(/\.[a-z0-9]{2,4}$/i, '');
  const se = leaf.match(/\bS(\d{1,2})E(\d{1,3})\b[.\s_-]*(.*)/i);
  if (se) {
    const rest = se[3].replace(/[._]+/g, ' ').replace(CUT_RE, '§').split('§')[0].replace(/[-([\s]+$/, '').trim();
    return { code: `E${se[2].padStart(2, '0')}`, title: rest || `第 ${Number(se[2])} 集` };
  }
  const ep = leaf.match(/(?:\s-\s|\bEP?|\s\[)(\d{1,3})(?:\]|\s|$)/i);
  if (ep) return { code: `E${ep[1].padStart(2, '0')}`, title: parseMediaTitle(leaf).title };
  return { code: `E${String(fallbackIdx + 1).padStart(2, '0')}`, title: leaf.replace(/[._]+/g, ' ').trim() };
}

export const isTorrentPaused = (state: string): boolean => /paused|stopped/i.test(state);

export function translateTorrentState(state: string): { label: string; code: string; dot: string; badge: string } {
  const s = state.toLowerCase();
  if (/error|missing/.test(s)) return { label: '异常', code: '异常', dot: 'bg-rose-400', badge: 'text-rose-200 bg-rose-500/15 border-rose-400/30' };
  if (s.includes('checking')) return { label: '校验中', code: '校验中', dot: 'bg-zinc-200 animate-pulse', badge: 'text-zinc-200 bg-white/10 border-white/15' };
  if (/paused|stopped/.test(s)) return { label: '已暂停', code: '已暂停', dot: 'bg-zinc-500', badge: 'text-zinc-300 bg-white/[0.06] border-white/10' };
  if (s.includes('metadl')) return { label: '解析中', code: '解析中', dot: 'bg-amber-300 animate-pulse', badge: 'text-amber-200 bg-amber-500/15 border-amber-400/30' };
  if (s.includes('downloading') || s === 'forceddl') return { label: '下载中', code: '下载中', dot: 'bg-amber-400 animate-pulse', badge: 'text-amber-200 bg-amber-500/15 border-amber-400/30' };
  if (/^(stalleddl|queueddl|allocating)$/.test(s)) return { label: '等待连接', code: '等待连接', dot: 'bg-zinc-400', badge: 'text-zinc-300 bg-white/[0.07] border-white/10' };
  if (s.includes('up') || s === 'uploading') return { label: '已就绪', code: '可播放', dot: 'bg-emerald-400', badge: 'text-emerald-200 bg-emerald-500/15 border-emerald-400/30' };
  return { label: state, code: state, dot: 'bg-zinc-400', badge: 'text-zinc-300 bg-white/[0.06] border-white/10' };
}

export function safeExternalUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const p = new URL(url.trim(), window.location.origin);
    return p.protocol === 'http:' || p.protocol === 'https:' ? p.href : null;
  } catch { return null; }
}

export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(text); return true; }
  } catch { /* fallback below */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = text; ta.style.cssText = 'position:fixed;opacity:0';
    document.body.appendChild(ta); ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch { return false; }
}

export interface BandwidthVerdict {
  rating: string; summary: string; tier: 'poor' | 'ok' | 'good' | 'excellent';
  tiers: { p1080Web: boolean; p1080Remux: boolean; p4kWeb: boolean; p4kRemux: boolean };
}

export function evaluateBandwidth(singleMbps: number, multiMbps: number): BandwidthVerdict {
  const eff = Math.max(singleMbps, multiMbps * 0.85);
  const tiers = {
    p1080Web: singleMbps >= 10 || eff >= 12,
    p1080Remux: singleMbps >= 32 || eff >= 40,
    p4kWeb: singleMbps >= 28 || eff >= 35,
    p4kRemux: singleMbps >= 75 || eff >= 90,
  };
  if (tiers.p4kRemux) return { tier: 'excellent', tiers, rating: '极佳 · 畅享 4K 原盘与高码率 Remux', summary: '单线程与并发吞吐均非常充裕，网页直出与本地播放器均可丝滑播放高码率 4K 原盘。' };
  if (tiers.p4kWeb) return { tier: 'good', tiers, rating: '优秀 · 流畅 4K 流媒体与 1080P 高码率', summary: '可稳定播放 1080P Remux 与 4K Web-DL；超高码率 4K 原盘建议使用本地播放器缓冲。' };
  if (tiers.p1080Web) return { tier: 'ok', tiers, rating: '良好 · 流畅 1080P 标准片源', summary: '常规 1080P（4–10 Mbps）流畅播放；高码率片源建议使用本地播放器或切换更优节点。' };
  return { tier: 'poor', tiers, rating: '偏慢 · 1080P 可能出现缓冲', summary: '单线程速率偏低，建议确认服务器已开启 BBR 或切换晚高峰更稳定的节点。' };
}
