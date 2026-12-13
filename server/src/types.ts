import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import fsp from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { z } from 'zod';
import { isTestEnv, type AppConfig } from './config.js';

export type MediaCategory = 'movie' | 'tv' | 'anime';
export type RequireAuthHook = (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>;

export interface AppSettings {
  storageLimitGb: number; autoDeleteDelayHours: number; watchedThreshold: number; uploadLimitKbps: number;
  autoCleanupEnabled: boolean; stopSeedingOnComplete: boolean; bingePreloadCount: number; tmdbApiKey: string;
  proxyEnabled: boolean; proxyType: 'none' | 'http' | 'socks5'; proxyHost: string; proxyPort: number;
  proxyUsername: string; proxyPassword: string; telegramBotToken: string; telegramChatId: string;
  webhookUrl: string; prowlarrUrl: string; prowlarrApiKey: string; assrtToken: string; subdlApiKey: string;
  openSubtitlesApiKey: string; openSubtitlesUsername: string; openSubtitlesPassword: string;
}
export interface TorznabIndexerRecord { id: number; name: string; url: string; apiKey: string; enabled: boolean; createdAt: number; }
export interface RssSubscriptionRecord {
  id: number; name: string; feedUrl: string; includeRegex: string; excludeRegex: string;
  minSizeMb: number; maxSizeMb: number; intervalMin: number; sequential: boolean; bingeMode: boolean;
  enabled: boolean; lastCheckedAt: number | null; lastError: string; matchedCount: number; createdAt: number; updatedAt: number;
}
export interface RssSeenItemRecord {
  subscriptionId: number; itemGuid: string; title: string; downloadUrl: string;
  sizeBytes: number; matched: boolean; pushed: boolean; reason: string; seenAt: number;
}
export interface MediaItemRecord {
  torrentHash: string; fileIndex: number; relativePath: string; sizeBytes: number; durationSec: number;
  positionSec: number; progress: number; watchedAt: number | null; deleteAfterAt: number | null;
  lastPlayedAt: number | null; pinned: boolean; removedFile: boolean; deletedAt: number | null; createdAt: number; updatedAt: number;
}
export interface TorrentPolicyRecord {
  torrentHash: string; bingeMode: boolean; bingeWindow: number; initialized: boolean;
  completedNotified: boolean; createdAt: number; updatedAt: number;
}
export interface CleanupLogRecord { id: number; createdAt: number; torrentHash: string; relativePath: string; reason: string; freedBytes: number; }
export interface TmdbCacheRecord {
  torrentHash: string; tmdbId: number | null; mediaType: string; title: string; originalTitle: string;
  year: string; overview: string; rating: number; posterUrl: string; backdropUrl: string; isAnime?: boolean; fetchedAt: number;
}
export interface TmdbSearchCandidate {
  tmdbId: number; mediaType: 'movie' | 'tv'; title: string; originalTitle: string; englishTitle?: string;
  year: string; overview: string; rating: number; posterUrl: string; backdropUrl: string; isAnime?: boolean;
  bangumiId?: number; source?: 'tmdb' | 'bangumi' | 'itunes'; airDate?: string;
}
export interface BangumiCalendarItem {
  bangumiId: number; title: string; originalTitle: string; posterUrl: string; backdropUrl?: string;
  rating: number; airDate: string; weekday: number; summary: string; overview?: string;
}
export interface BangumiCalendarDay {
  weekday: number; weekdayLabel: string; isToday: boolean; items: BangumiCalendarItem[];
}
export interface BangumiCalendarResponse {
  source: 'bangumi'; todayWeekday: number; updatedAt: number; days: BangumiCalendarDay[]; error?: string;
}
export interface WatchHistoryRecord {
  id: number; torrentHash: string; fileIndex: number; title: string; fileName: string; mediaCategory: string;
  posterUrl: string; backdropUrl: string; year: string; rating: number; durationSec: number;
  positionSec: number; progress: number; completed: boolean; watchedAt: number; updatedAt: number;
}
export interface CustomSubtitleRecord { id: number; torrentHash: string; fileIndex: number; title: string; filePath: string; createdAt: number; }
export interface SpeedTestRecord { id: number; createdAt: number; pingMs: number; singleThreadMbps: number; multiThreadMbps: number; rating: string; note: string; }
export interface EnqueueTorrentInput {
  magnetUrl?: string; torrentBuffer?: Buffer; filename?: string; sequential?: boolean;
  firstLastPiecePrio?: boolean; paused?: boolean; bingeMode?: boolean; bingeWindow?: number; tmdbCandidate?: TmdbSearchCandidate;
}

export type SubscriptionKind = 'anime' | 'tv' | 'movie';
export type QualityPreference = '4K' | '1080P' | '720P' | 'ANY';
export type QualityProfile = '4k_collector' | '1080p_sweetspot' | 'fast_upgrade' | 'anime_chs' | 'custom';
export type MediaSubscriptionStatus = 'active' | 'paused' | 'completed';

export interface MediaSubscriptionRecord {
  id: number; kind: SubscriptionKind; title: string; originalTitle: string; searchQuery: string;
  tmdbId: number | null; mediaType: 'movie' | 'tv'; year: string; posterUrl: string; backdropUrl: string;
  rating: number; overview: string; season: number; startEpisode: number; lastEpisode: number;
  fansubGroup: string; rssUrl: string; preferredQuality: QualityPreference; qualityProfile: QualityProfile;
  preferChineseSub: boolean; excludeCam: boolean; autoUpgrade: boolean; minSeeders: number;
  minSizeMb: number; maxSizeMb: number; includeRegex: string; excludeRegex: string; intervalMin: number;
  bingeMode: boolean; status: MediaSubscriptionStatus; bestQualityScore: number; matchedCount: number;
  lastCheckedAt: number | null; lastError: string; createdAt: number; updatedAt: number;
}

export interface MediaSubscriptionItemRecord {
  id: number; subscriptionId: number; itemKey: string; title: string; episode: number | null;
  fansub: string; resolution: string; qualityScore: number; sizeBytes: number; seeders: number;
  pushed: boolean; reason: string; createdAt: number;
}

export interface MediaSubscriptionFeedItem extends MediaSubscriptionItemRecord {
  subscriptionTitle: string; subscriptionKind: SubscriptionKind; posterUrl: string;
}

export interface PersonalStatsSummary {
  totalWatchedCount: number; completedCount: number; totalWatchSec: number; totalFreedBytes: number;
  activeSubscriptions: number; activeRssCount: number; favoritesCount: number;
}

export type Limiter = <T>(fn: () => Promise<T>) => Promise<T>;
export function createLimiter(maxConcurrency: number): Limiter {
  const limit = Math.max(1, Math.floor(maxConcurrency));
  let active = 0;
  const q: Array<() => void> = [];
  return async <T>(fn: () => Promise<T>): Promise<T> => {
    if (active >= limit) await new Promise<void>((r) => q.push(r));
    active++;
    try { return await fn(); } finally { active--; q.shift()?.(); }
  };
}

const isVarBrace = (s: string, i: number) => { const e = s.indexOf('}', i); return e > i && s.slice(i, e).includes(','); };
export function validateSafeRegex(pattern: string): string | null {
  const t = pattern.trim();
  if (!t) return null;
  if (t.length > 300) return '正则表达式长度不能超过 300 字符';
  const stack: boolean[] = [];
  for (let i = 0, inClass = false; i < t.length; i++) {
    const c = t[i];
    if (c === '\\') { const n = t[++i]; if (!inClass && n >= '1' && n <= '9') return '检测到潜在回溯爆炸（ReDoS）语法，请避免反向引用'; continue; }
    if (c === '[') { inClass = true; continue; }
    if (c === ']') { inClass = false; continue; }
    if (inClass) continue;
    if (c === '(') stack.push(false);
    else if (c === ')') {
      const hadQ = stack.pop() ?? false;
      let j = i + 1; while (j < t.length && t[j] === ' ') j++;
      const q = t[j] === '+' || t[j] === '*' || t[j] === '{';
      if (hadQ && q) return '检测到潜在回溯爆炸（ReDoS）语法，请简化嵌套量词';
      if ((hadQ || q) && stack.length) stack[stack.length - 1] = true;
    } else if ((c === '+' || c === '*' || (c === '{' && isVarBrace(t, i))) && stack.length) stack[stack.length - 1] = true;
  }
  try { new RegExp(t, 'i'); return null; } catch (e) { return e instanceof Error ? e.message : '正则表达式语法错误'; }
}

const META_HOSTS = new Set(['metadata.google.internal', 'metadata.goog', 'instance-data']);
export function classifyIp(rawIp: string): 'metadata' | 'private' | null {
  let ip = rawIp.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (ip.startsWith('::ffff:')) {
    const m = ip.slice(7);
    if (net.isIPv4(m)) ip = m;
    else {
      const h = m.match(/^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
      if (h) { const hi = parseInt(h[1], 16), lo = parseInt(h[2], 16); ip = `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`; }
    }
  }
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    if (a === 0 || (a === 169 && b === 254)) return 'metadata';
    return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) ? 'private' : null;
  }
  if (net.isIPv6(ip)) {
    if (ip === '::' || /^fe[89ab]/.test(ip) || ip === 'fd00:ec2::254') return 'metadata';
    if (ip === '::1' || ip.startsWith('fc') || ip.startsWith('fd')) return 'private';
  }
  return null;
}

export interface SafeFetchOptions extends RequestInit {
  timeoutMs?: number; maxRedirects?: number; allowPrivate?: boolean;
  allowedPrivateOrigins?: string[]; blockedOrigins?: string[]; stopOnMagnet?: boolean;
}
const safeOrigin = (raw: string): string => { try { return new URL(raw).origin; } catch { return ''; } };

export async function assertSafeUrl(rawUrl: string, opts: SafeFetchOptions = {}): Promise<URL> {
  let u: URL;
  try { u = new URL(rawUrl); } catch { throw new Error('无效的 URL 地址'); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error(`不支持的协议: ${u.protocol}`);
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (META_HOSTS.has(host)) throw new Error('禁止访问云元数据地址');
  if ((opts.blockedOrigins || []).some((b) => b && safeOrigin(b) === u.origin)) throw new Error('禁止访问受保护的内部服务地址');
  const allowPrivate =
    (opts.allowPrivate ?? (process.env.ALLOW_PRIVATE_NETWORK_URLS === 'true' || isTestEnv())) ||
    (opts.allowedPrivateOrigins || []).some((o) => o && safeOrigin(o) === u.origin);
  const check = (addr: string) => {
    const cls = classifyIp(addr);
    if (cls === 'metadata') throw new Error('禁止访问云元数据或链路本地地址');
    if (cls === 'private' && !allowPrivate) throw new Error('禁止访问内网或回环地址');
  };
  if (net.isIP(host)) check(host);
  else {
    if ((host === 'localhost' || host.endsWith('.localhost')) && !allowPrivate) throw new Error('禁止访问内网或回环地址');
    for (const a of (await dns.lookup(host, { all: true }).catch(() => [])) || []) check(a.address);
  }
  return u;
}

export async function safeFetch(url: string, opts: SafeFetchOptions = {}): Promise<Response> {
  const { timeoutMs = 15000, maxRedirects = 5, allowPrivate, allowedPrivateOrigins, blockedOrigins, stopOnMagnet, ...init } = opts;
  const checkOpts = { allowPrivate, allowedPrivateOrigins, blockedOrigins };
  let cur = url.trim(), prevOrigin = '';
  const headers = new Headers(init.headers);
  for (let hop = 0; hop <= maxRedirects; hop++) {
    const parsed = await assertSafeUrl(cur, checkOpts);
    if (prevOrigin && parsed.origin !== prevOrigin) { headers.delete('authorization'); headers.delete('x-api-key'); headers.delete('cookie'); }
    prevOrigin = parsed.origin;
    const res = await fetch(parsed.toString(), { ...init, headers, redirect: 'manual', signal: init.signal ?? AbortSignal.timeout(timeoutMs) });
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location')?.trim();
      if (!loc || (stopOnMagnet && /^magnet:/i.test(loc))) return res;
      await res.body?.cancel().catch(() => {});
      if (hop === maxRedirects) throw new Error('重定向次数过多');
      cur = new URL(loc, parsed).toString();
      if (res.status === 303 || ((res.status === 301 || res.status === 302) && init.method === 'POST')) { init.method = 'GET'; delete init.body; headers.delete('content-length'); headers.delete('content-type'); }
      continue;
    }
    return res;
  }
  throw new Error('重定向次数过多');
}

export async function readResponseBuffer(res: Response, maxBytes: number): Promise<Buffer> {
  const err = () => new Error(`响应体积超过上限 (${Math.round(maxBytes / 1048576)} MB)`);
  if (Number(res.headers.get('content-length') || 0) > maxBytes) { await res.body?.cancel().catch(() => {}); throw err(); }
  if (!res.body) return Buffer.alloc(0);
  const reader = res.body.getReader(), chunks: Buffer[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if ((total += value.byteLength) > maxBytes) { await reader.cancel().catch(() => {}); throw err(); }
      chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
    }
  } finally { reader.releaseLock(); }
  return Buffer.concat(chunks, total);
}
export const readResponseText = async (res: Response, maxBytes: number): Promise<string> => (await readResponseBuffer(res, maxBytes)).toString('utf8');

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export function extractHashFromMagnet(uri: string): string | null {
  const hex = uri.match(/xt=urn:btih:([a-fA-F0-9]{40})(?:&|$)/i);
  if (hex) return hex[1].toLowerCase();
  const b32 = uri.match(/xt=urn:btih:([A-Za-z2-7]{32})(?:&|$)/i);
  if (b32) {
    const s = b32[1].toUpperCase();
    let bits = 0, val = 0;
    const out: number[] = [];
    for (let i = 0; i < 32; i++) {
      const idx = B32.indexOf(s[i]);
      if (idx === -1) return null;
      val = (val << 5) | idx; bits += 5;
      if (bits >= 8) { bits -= 8; out.push((val >>> bits) & 0xff); }
    }
    return out.length === 20 ? Buffer.from(out).toString('hex') : null;
  }
  const v2 = uri.match(/xt=urn:btmh:1220([a-fA-F0-9]{64})(?:&|$)/i);
  return v2 ? v2[1].slice(0, 40).toLowerCase() : null;
}

export function bencodeInfoHash(buf: Buffer): string | null {
  const len = buf.length;
  if (len < 12 || buf[0] !== 0x64) return null;
  const skip = (pos: number, d = 0): number => {
    if (pos >= len || d > 32) return -1;
    const ch = buf[pos];
    if (ch === 0x69) { const e = buf.indexOf(0x65, pos + 1); return e === -1 ? -1 : e + 1; }
    if (ch === 0x6c || ch === 0x64) { let p = pos + 1; while (p < len && buf[p] !== 0x65) if ((p = skip(p, d + 1)) === -1) return -1; return p < len ? p + 1 : -1; }
    if (ch >= 0x30 && ch <= 0x39) {
      const c = buf.indexOf(0x3a, pos);
      const n = c === -1 ? -1 : parseInt(buf.subarray(pos, c).toString('ascii'), 10);
      return Number.isFinite(n) && n >= 0 && c + 1 + n <= len ? c + 1 + n : -1;
    }
    return -1;
  };
  let p = 1;
  while (p < len && buf[p] !== 0x65) {
    const c = buf.indexOf(0x3a, p);
    const kLen = c === -1 ? -1 : parseInt(buf.subarray(p, c).toString('ascii'), 10);
    const valStart = c + 1 + kLen;
    if (!Number.isFinite(kLen) || kLen < 0 || valStart >= len) return null;
    const valEnd = skip(valStart);
    if (valEnd === -1) return null;
    if (buf.subarray(c + 1, valStart).toString('ascii') === 'info') return crypto.createHash('sha1').update(buf.subarray(valStart, valEnd)).digest('hex');
    p = valEnd;
  }
  return null;
}

export function parseContentDispositionFilename(disp: string | null | undefined, fallback: string): string {
  const raw = disp?.match(/filename\*?=(?:UTF-8''|"?)([^";\r\n"]+)/i)?.[1]?.replace(/"/g, '');
  if (!raw) return fallback;
  try { return decodeURIComponent(raw) || fallback; } catch { return raw || fallback; }
}
export function parseBody<S extends z.ZodTypeAny>(schema: S, body: unknown, reply: FastifyReply, message = '参数无效'): z.output<S> | null {
  const res = schema.safeParse(body);
  if (!res.success) { reply.code(400).send({ error: 'Bad Request', message }); return null; }
  return res.data;
}
export const parsePositiveInt = (raw: string): number | null => { const n = Number(raw); return Number.isInteger(n) && n > 0 ? n : null; };
export const parseFileIndex = (raw: string): number | null => { const n = Number(raw); return Number.isInteger(n) && n >= 0 ? n : null; };
export const sanitizeCleanHash = (hash: string): string => hash.toLowerCase().replace(/[^a-f0-9]/g, '');

export function resolveSafePath(downloadDir: string, relativePath: string): string {
  const root = path.resolve(downloadDir), prefix = root.endsWith(path.sep) ? root : root + path.sep;
  const resolved = path.resolve(root, relativePath.replace(/^[/\\]+/, ''));
  if (resolved !== root && !resolved.startsWith(prefix)) throw new Error('Invalid file path: path traversal detected');
  return resolved;
}
export async function resolveSafeRealPath(downloadDir: string, relativePath: string): Promise<string> {
  const lexical = resolveSafePath(downloadDir, relativePath);
  const realRoot = await fsp.realpath(path.resolve(downloadDir)).catch(() => path.resolve(downloadDir));
  const prefix = realRoot.endsWith(path.sep) ? realRoot : realRoot + path.sep;
  const realTarget = await fsp.realpath(lexical);
  if (realTarget !== realRoot && !realTarget.startsWith(prefix)) throw new Error('Invalid file path: symlink escape detected');
  return realTarget;
}
const SAFE_HOST_RE = /^[a-zA-Z0-9._:[\]-]+$/;
export function buildSafePublicBaseUrl(req: FastifyRequest, config: AppConfig): string {
  if (config.publicBaseUrl) return config.publicBaseUrl;
  const proto = req.protocol === 'https' ? 'https' : 'http';
  const raw = req.host || req.headers.host || `127.0.0.1:${config.port}`;
  return `${proto}://${typeof raw === 'string' && SAFE_HOST_RE.test(raw) ? raw : `127.0.0.1:${config.port}`}`;
}
