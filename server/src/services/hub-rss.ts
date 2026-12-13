import crypto from 'node:crypto';
import type { AppConfig } from '../config.js';
import type { AppDatabase } from '../db.js';
import {
  createLimiter, extractHashFromMagnet, parseContentDispositionFilename, readResponseBuffer,
  readResponseText, safeFetch, validateSafeRegex,
  type RssSeenItemRecord, type RssSubscriptionRecord, type SafeFetchOptions, type TmdbSearchCandidate,
} from '../types.js';
import { syncQbitSettings, type IQBittorrentClient } from './qbittorrent.js';
import type { MediaStateStore } from './state.js';
import type { TmdbService } from './tmdb.js';

export { extractHashFromMagnet as extractHexHashFromMagnet };
export type HubCategory = 'all' | 'movies' | 'tv' | 'anime';
export type HubSort = 'seeders' | 'date' | 'size_asc' | 'size_desc';
export interface HubSearchResult {
  id: string; title: string; indexer: string; sourceType: 'prowlarr' | 'torznab';
  sizeBytes: number; seeders: number; leechers: number; publishDate: string; publishTimestamp: number;
  downloadUrl: string; magnetUrl: string; infoUrl: string; infoHash: string;
  categories: number[]; resolution: string; tags: string[]; exceedsLimit: boolean; unavailableReason?: string;
}
export interface ProwlarrTestResult { ok: boolean; indexerCount: number; enabledIndexers: Array<{ id: number; name: string; protocol: string; enable: boolean }>; error?: string }
export interface HubBilingualInfo { triggered: boolean; expandedQuery: string; matchedTitle: string; candidates: TmdbSearchCandidate[] }
export interface HubSearchResponse {
  query: string; category: HubCategory; results: HubSearchResult[]; sourcesQueried: number;
  indexerBreakdown: Array<{ name: string; count: number }>; bilingual?: HubBilingualInfo; errors: string[]; storageLimitBytes: number;
}
export interface ParsedFeedItem { guid: string; title: string; downloadUrl: string; magnetUrl: string; sizeBytes: number; publishDate: string; publishTimestamp: number }
export interface RssRuleSpec { includeRegex: string; excludeRegex: string; minSizeMb: number; maxSizeMb: number }
export interface RssPreviewItem extends ParsedFeedItem { matched: boolean; reason: string; alreadySeen: boolean }
export interface RssRunSummary { subscriptionId: number; fetchedCount: number; matchedCount: number; pushedCount: number; skippedCount: number; errors: string[] }

const CAT_MAP: Record<HubCategory, number[]> = { all: [], movies: [2000], tv: [5000], anime: [5070] };
const MAX_XML = 10 * 1024 * 1024;
const XML_ENT: Record<string, string> = { quot: '"', apos: "'", lt: '<', gt: '>', amp: '&' };
const SIZE_MULT: Record<string, number> = { b: 1, kb: 1e3, kib: 1024, mb: 1e6, mib: 1024 ** 2, gb: 1e9, gib: 1024 ** 3, tb: 1e12, tib: 1024 ** 4 };
const tagReCache = new Map<string, RegExp>();
const safeCp = (c: number) => (Number.isInteger(c) && c >= 0 && c <= 0x10ffff ? String.fromCodePoint(c) : '');
const sha1Hex = (s: string, len = 40) => crypto.createHash('sha1').update(s).digest('hex').slice(0, len);
const isMagnet = (s: string) => /^magnet:/i.test(s);
const netOpts = (config?: AppConfig, allowed: string[] = [], extra: SafeFetchOptions = {}): SafeFetchOptions => ({
  allowPrivate: config?.allowPrivateNetworkUrls, allowedPrivateOrigins: allowed.filter(Boolean),
  blockedOrigins: config?.qbitUrl ? [config.qbitUrl] : [], ...extra,
});
const allowedIndexerOrigins = (db: AppDatabase) => [db.getSettings().prowlarrUrl, ...db.listTorznabIndexers().map((i) => i.url)].filter(Boolean);

export function decodeXmlEntities(raw: string): string {
  return raw.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&(?:#x([0-9a-fA-F]+)|#(\d+)|(quot|apos|lt|gt|amp));/g, (m, hx, dc, nm) => hx ? safeCp(parseInt(hx, 16)) : dc ? safeCp(parseInt(dc, 10)) : XML_ENT[nm] ?? m).trim();
}

export function extractTagValue(block: string, tagName: string): string {
  let re = tagReCache.get(tagName);
  if (!re) { re = new RegExp(`<${tagName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tagName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}>`, 'i'); tagReCache.set(tagName, re); }
  const m = re.exec(block);
  return m ? decodeXmlEntities(m[1]) : '';
}

export function parseXmlAttributes(attrText: string): Record<string, string> {
  const attrs: Record<string, string> = {}, re = /([a-zA-Z0-9_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(attrText)) !== null) attrs[m[1].toLowerCase()] = decodeXmlEntities(m[2] ?? m[3] ?? '');
  return attrs;
}

export function parseHumanSizeToBytes(raw: string | number | undefined | null): number {
  if (typeof raw === 'number') return Number.isFinite(raw) && raw > 0 ? Math.round(raw) : 0;
  if (!raw) return 0;
  const s = String(raw).trim();
  if (/^\d+$/.test(s)) return Number(s);
  const m = s.match(/([\d.]+)\s*(B|KB|KiB|MB|MiB|GB|GiB|TB|TiB)/i), val = m ? parseFloat(m[1]) : 0;
  return m && Number.isFinite(val) && val > 0 ? Math.round(val * (SIZE_MULT[m[2].toLowerCase()] || 1)) : 0;
}

const TAG_GROUPS: Array<Array<[RegExp, string]>> = [
  [[/\b(hdr10\+?|hdr|dv|dovi|dolby\.?vision)\b/i, 'HDR']],
  [[/\bremux\b/i, 'REMUX'], [/\b(blu-?ray|bdrip|bdremux)\b/i, 'BLURAY'], [/\bweb-?dl\b/i, 'WEB-DL'], [/\bwebrip\b/i, 'WEBRIP']],
  [[/\b(x265|h\.?265|hevc)\b/i, 'HEVC'], [/\b(x264|h\.?264|avc)\b/i, 'H264'], [/\bav1\b/i, 'AV1']],
  [[/(简繁|简中|繁中|中字|中英|双语|\bchs\b|\bcht\b|\bzh\b)/i, '中字']],
];
export function parseReleaseMetadata(title: string): { resolution: string; tags: string[] } {
  const resolution = /\b(2160p|4k|uhd)\b/i.test(title) ? '4K' : /\b1080p\b/i.test(title) ? '1080P' : /\b720p\b/i.test(title) ? '720P' : '';
  const tags: string[] = [];
  for (const grp of TAG_GROUPS) for (const [re, tag] of grp) if (re.test(title)) { tags.push(tag); break; }
  return { resolution, tags: tags.slice(0, 4) };
}

export function buildMagnetFromInfoHash(infoHash: string, title: string): string {
  const c = infoHash.trim();
  return /^[a-fA-F0-9]{40}$/.test(c) || /^[a-zA-Z2-7]{32}$/.test(c) ? `magnet:?xt=urn:btih:${c.toLowerCase()}&dn=${encodeURIComponent(title)}` : '';
}

function resolveHttpUrl(raw: string | undefined | null, baseUrl?: string): string {
  const val = (raw || '').trim();
  if (!val || isMagnet(val)) return '';
  if (/^https?:\/\//i.test(val)) return val;
  try { return baseUrl ? new URL(val, baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`).toString() : ''; } catch { return ''; }
}

function makeHubResult(p: {
  sourceType: 'prowlarr' | 'torznab'; idSeed: string; title: string; indexer: string; sizeBytes: number;
  seeders: number; leechers: number; publishDate: string; publishTimestamp: number;
  downloadUrl: string; magnetUrl: string; infoUrl: string; rawInfoHash: string; categories: number[]; limitBytes: number;
}): HubSearchResult {
  let magnetUrl = p.magnetUrl;
  const infoHash = p.rawInfoHash.trim().toLowerCase() || (magnetUrl ? extractHashFromMagnet(magnetUrl) || '' : '');
  if (!magnetUrl && !p.downloadUrl && infoHash) magnetUrl = buildMagnetFromInfoHash(infoHash, p.title);
  const { resolution, tags } = parseReleaseMetadata(p.title);
  return {
    id: sha1Hex(p.idSeed, 16), title: p.title, indexer: p.indexer, sourceType: p.sourceType, sizeBytes: p.sizeBytes,
    seeders: Math.max(0, p.seeders), leechers: Math.max(0, p.leechers), publishDate: p.publishDate, publishTimestamp: p.publishTimestamp,
    downloadUrl: p.downloadUrl, magnetUrl, infoUrl: p.infoUrl, infoHash, categories: p.categories, resolution, tags,
    exceedsLimit: p.limitBytes > 0 && p.sizeBytes > p.limitBytes,
    unavailableReason: !magnetUrl && !p.downloadUrl ? '该索引站未返回磁力链接或种子直链' : undefined,
  };
}

interface RawXmlEntry { block: string; title: string; guid: string; comments: string; pubDate: string; publishTimestamp: number; magnetUrl: string; downloadUrl: string; sizeBytes: number; attrMap: Map<string, string[]> }

function parseXmlItems(xml: string, allowAtom: boolean): RawXmlEntry[] {
  const out: RawXmlEntry[] = [], toTs = (s: string) => { const t = s ? Date.parse(s) : 0; return Number.isFinite(t) ? t : 0; };
  let m: RegExpExecArray | null;
  const itemRe = /<item\b[^>]*>([\s\S]*?)<\/item>/gi;
  while ((m = itemRe.exec(xml)) !== null) {
    const block = m[1], title = extractTagValue(block, 'title');
    if (!title) continue;
    const guid = extractTagValue(block, 'guid'), link = extractTagValue(block, 'link'), comments = extractTagValue(block, 'comments');
    const pubDate = extractTagValue(block, 'pubDate') || extractTagValue(block, 'dc:date');
    let encUrl = '', encLen = 0, em: RegExpExecArray | null, am: RegExpExecArray | null;
    const encRe = /<enclosure\b([^>]*)\/?>/gi, attrMap = new Map<string, string[]>(), attrRe = /<(?:torznab|newznab):attr\b([^>]*)\/?>/gi;
    while ((em = encRe.exec(block)) !== null) {
      const a = parseXmlAttributes(em[1]);
      if (a.url && (!encUrl || a.type?.includes('bittorrent') || a.url.includes('.torrent'))) { encUrl = a.url; encLen = Number(a.length || 0) || 0; }
    }
    while ((am = attrRe.exec(block)) !== null) {
      const a = parseXmlAttributes(am[1]);
      if (a.name && a.value !== undefined) { const k = a.name.toLowerCase(), arr = attrMap.get(k); arr ? arr.push(a.value) : attrMap.set(k, [a.value]); }
    }
    const first = (k: string) => attrMap.get(k)?.[0] || '';
    const magnetUrl = first('magneturl') || extractTagValue(block, 'magnetURI') || extractTagValue(block, 'magnet') || (isMagnet(link) ? link : isMagnet(encUrl) ? encUrl : isMagnet(guid) ? guid : '');
    const downloadUrl = encUrl && !isMagnet(encUrl) ? encUrl : link && !isMagnet(link) ? link : '';
    const sizeBytes = parseHumanSizeToBytes(first('size')) || parseHumanSizeToBytes(extractTagValue(block, 'contentLength')) || parseHumanSizeToBytes(extractTagValue(block, 'size')) || encLen || parseHumanSizeToBytes(extractTagValue(block, 'nyaa:size'));
    out.push({ block, title, guid, comments, pubDate, publishTimestamp: toTs(pubDate), magnetUrl, downloadUrl, sizeBytes, attrMap });
  }
  if (out.length || !allowAtom) return out;
  const atomRe = /<entry\b[^>]*>([\s\S]*?)<\/entry>/gi;
  while ((m = atomRe.exec(xml)) !== null) {
    const block = m[1], title = extractTagValue(block, 'title');
    if (!title) continue;
    const guid = extractTagValue(block, 'id'), pubDate = extractTagValue(block, 'published') || extractTagValue(block, 'updated');
    let downloadUrl = '', magnetUrl = '', encLen = 0, lm: RegExpExecArray | null;
    const linkRe = /<link\b([^>]*)\/?>/gi;
    while ((lm = linkRe.exec(block)) !== null) {
      const a = parseXmlAttributes(lm[1]), href = a.href || '';
      if (!href) continue;
      if (isMagnet(href)) magnetUrl = href;
      else if (a.rel === 'enclosure' || a.type?.includes('bittorrent') || href.endsWith('.torrent')) { downloadUrl = href; encLen = Number(a.length || 0) || encLen; }
      else if (!downloadUrl) downloadUrl = href;
    }
    const sizeBytes = encLen || parseHumanSizeToBytes(extractTagValue(block, 'contentLength')) || parseHumanSizeToBytes(extractTagValue(block, 'size'));
    out.push({ block, title, guid, comments: '', pubDate, publishTimestamp: toTs(pubDate), magnetUrl, downloadUrl, sizeBytes, attrMap: new Map() });
  }
  return out;
}

export function parseTorznabXml(xml: string, fallbackIndexer: string, limitBytes: number): HubSearchResult[] {
  return parseXmlItems(xml, false).map((it) => {
    const first = (k: string) => it.attrMap.get(k)?.[0] || '';
    const seeders = parseInt(first('seeders') || '0', 10) || 0, leechAttr = parseInt(first('leechers') || '-1', 10);
    const leechers = leechAttr >= 0 ? leechAttr : (parseInt(first('peers') || '0', 10) || 0) - seeders;
    const indexer = extractTagValue(it.block, 'prowlarrindexer') || extractTagValue(it.block, 'jackettindexer') || fallbackIndexer;
    const rawInfoHash = first('infohash');
    return makeHubResult({
      sourceType: 'torznab', idSeed: `${indexer}:${it.guid || rawInfoHash || it.title}:${it.sizeBytes}`,
      title: it.title, indexer, sizeBytes: it.sizeBytes, seeders, leechers,
      publishDate: it.pubDate, publishTimestamp: it.publishTimestamp, downloadUrl: it.downloadUrl, magnetUrl: it.magnetUrl,
      infoUrl: it.comments || (it.guid.startsWith('http') ? it.guid : ''), rawInfoHash,
      categories: (it.attrMap.get('category') || []).map((v) => parseInt(v, 10)).filter(Number.isFinite), limitBytes,
    });
  });
}

export function parseFeedXml(xml: string): ParsedFeedItem[] {
  return parseXmlItems(xml, true).map((it) => ({
    guid: it.guid || sha1Hex(`${it.title}|${it.magnetUrl || it.downloadUrl}`),
    title: it.title, downloadUrl: it.downloadUrl, magnetUrl: it.magnetUrl, sizeBytes: it.sizeBytes, publishDate: it.pubDate, publishTimestamp: it.publishTimestamp,
  }));
}

export const validateRegexPattern = validateSafeRegex;

interface CompiledRule { inc?: RegExp; exc?: RegExp; incInvalid?: boolean; excInvalid?: boolean }
function compileRule(r: RssRuleSpec): CompiledRule {
  const out: CompiledRule = {};
  if (r.includeRegex.trim()) { if (validateSafeRegex(r.includeRegex)) out.incInvalid = true; else out.inc = new RegExp(r.includeRegex.trim(), 'i'); }
  if (r.excludeRegex.trim()) { if (validateSafeRegex(r.excludeRegex)) out.excInvalid = true; else out.exc = new RegExp(r.excludeRegex.trim(), 'i'); }
  return out;
}

export function evaluateRssRule(item: ParsedFeedItem, rule: RssRuleSpec, precompiled?: CompiledRule): { matched: boolean; reason: string } {
  if (!item.magnetUrl && !item.downloadUrl) return { matched: false, reason: '缺少下载链接' };
  const c = precompiled ?? compileRule(rule);
  if (c.incInvalid) return { matched: false, reason: '包含正则无效' };
  if (c.inc && !c.inc.test(item.title)) return { matched: false, reason: '未命中包含正则' };
  if (c.excInvalid) return { matched: false, reason: '排除正则无效' };
  if (c.exc && c.exc.test(item.title)) return { matched: false, reason: '命中排除正则' };
  if (rule.minSizeMb > 0 && item.sizeBytes > 0 && item.sizeBytes < rule.minSizeMb * 1024 * 1024) return { matched: false, reason: `小于最小体积 (${rule.minSizeMb} MB)` };
  if (rule.maxSizeMb > 0 && item.sizeBytes > 0 && item.sizeBytes > rule.maxSizeMb * 1024 * 1024) return { matched: false, reason: `超出最大体积 (${rule.maxSizeMb} MB)` };
  return { matched: true, reason: '命中订阅规则' };
}

export class HubService {
  private prowlarrCache: { key: string; ts: number; result: ProwlarrTestResult } | null = null;
  private searchCache = new Map<string, { ts: number; data: Omit<HubSearchResponse, 'results'> & { results: HubSearchResult[] } }>();
  private slowIndexerUntil = new Map<string, number>();
  constructor(private db: AppDatabase, private state: MediaStateStore, private config?: AppConfig, private tmdb?: TmdbService) {}
  invalidateProwlarrCache(): void { this.prowlarrCache = null; this.searchCache.clear(); this.slowIndexerUntil.clear(); }

  private async fetchText(url: string, allowed: string[], extra: SafeFetchOptions, maxBytes: number, errPrefix: string): Promise<string> {
    const res = await safeFetch(url, netOpts(this.config, allowed, extra));
    if (!res.ok) { await res.body?.cancel().catch(() => {}); throw new Error(`${errPrefix} (HTTP ${res.status})`); }
    return readResponseText(res, maxBytes);
  }

  async testProwlarrConnection(url?: string, apiKey?: string, useCache = false): Promise<ProwlarrTestResult> {
    const s = this.db.getSettings(), targetUrl = (url ?? s.prowlarrUrl).trim().replace(/\/+$/, ''), key = (apiKey ?? s.prowlarrApiKey).trim();
    if (!targetUrl || !/^https?:\/\//i.test(targetUrl)) return { ok: false, indexerCount: 0, enabledIndexers: [], error: '请输入合法的 Prowlarr 地址 (http:// 或 https://)' };
    if (!key) return { ok: false, indexerCount: 0, enabledIndexers: [], error: '请填写 Prowlarr API Key' };
    const cacheKey = `${targetUrl}|${key}`;
    if (useCache && this.prowlarrCache?.key === cacheKey && Date.now() - this.prowlarrCache.ts < 60_000) return this.prowlarrCache.result;
    try {
      const txt = await this.fetchText(`${targetUrl}/api/v1/indexer`, [targetUrl], { timeoutMs: 10000, headers: { 'X-Api-Key': key, Accept: 'application/json' } }, 4 * 1024 * 1024, 'Prowlarr 返回错误，请检查 API Key');
      const list = JSON.parse(txt) as Array<{ id: number; name: string; protocol?: string; enable?: boolean }>;
      const enabledIndexers = list.filter((i) => i.enable !== false).map((i) => ({ id: i.id, name: i.name, protocol: i.protocol || 'torrent', enable: true }));
      const result: ProwlarrTestResult = { ok: true, indexerCount: enabledIndexers.length, enabledIndexers };
      this.prowlarrCache = { key: cacheKey, ts: Date.now(), result };
      return result;
    } catch (err) { return { ok: false, indexerCount: 0, enabledIndexers: [], error: err instanceof Error ? err.message : '无法连接 Prowlarr 服务' }; }
  }

  private combineSignals(timeoutMs: number, external?: AbortSignal): AbortSignal {
    const timer = AbortSignal.timeout(timeoutMs);
    return external ? AbortSignal.any([external, timer]) : timer;
  }

  private async searchProwlarr(
    baseUrl: string, apiKey: string, query: string, category: HubCategory, limitBytes: number,
    opts: { indexerId?: number; timeoutMs?: number; signal?: AbortSignal } = {}
  ): Promise<HubSearchResult[]> {
    const params = new URLSearchParams({ query, type: 'search' });
    for (const cat of CAT_MAP[category]) params.append('categories', String(cat));
    if (opts.indexerId !== undefined) params.append('indexerIds', String(opts.indexerId));
    const timeoutMs = opts.timeoutMs ?? 8000;
    const txt = await this.fetchText(
      `${baseUrl.replace(/\/+$/, '')}/api/v1/search?${params}`,
      [baseUrl],
      { timeoutMs, signal: this.combineSignals(timeoutMs, opts.signal), headers: { 'X-Api-Key': apiKey, Accept: 'application/json' } },
      MAX_XML,
      'Prowlarr'
    );
    const results: HubSearchResult[] = [];
    for (const item of JSON.parse(txt) as any[]) {
      const title = String(item.title || '').trim();
      if (item.protocol?.toLowerCase() === 'usenet' || !title) continue;
      const sizeBytes = Number(item.size || 0) || 0, indexer = item.indexer || 'Prowlarr', ts = item.publishDate ? Date.parse(item.publishDate) : 0;
      const magnetUrl = [item.magnetUrl, item.downloadUrl, item.guid].find((v) => typeof v === 'string' && isMagnet(v))?.trim() || '';
      results.push(makeHubResult({
        sourceType: 'prowlarr', idSeed: `prowlarr:${indexer}:${item.guid || item.infoHash || title}:${sizeBytes}`,
        title, indexer, sizeBytes, seeders: Number(item.seeders || 0) || 0, leechers: Number(item.leechers || 0) || 0,
        publishDate: item.publishDate || '', publishTimestamp: Number.isFinite(ts) ? ts : 0, downloadUrl: resolveHttpUrl(item.downloadUrl, baseUrl),
        magnetUrl, infoUrl: item.infoUrl || '', rawInfoHash: String(item.infoHash || ''), limitBytes,
        categories: (item.categories || []).map((c: any) => typeof c === 'number' ? c : Number(c?.id)).filter(Number.isFinite),
      }));
    }
    return results;
  }

  private async searchTorznab(
    idx: { name: string; url: string; apiKey: string }, query: string, category: HubCategory, limitBytes: number,
    opts: { timeoutMs?: number; signal?: AbortSignal } = {}
  ): Promise<HubSearchResult[]> {
    const u = new URL(idx.url);
    u.searchParams.set('t', 'search'); u.searchParams.set('q', query);
    if (idx.apiKey) u.searchParams.set('apikey', idx.apiKey);
    if (CAT_MAP[category].length) u.searchParams.set('cat', CAT_MAP[category].join(','));
    const timeoutMs = opts.timeoutMs ?? 8000;
    const txt = await this.fetchText(
      u.toString(),
      [idx.url],
      { timeoutMs, signal: this.combineSignals(timeoutMs, opts.signal), headers: { Accept: 'application/rss+xml, application/xml, text/xml' } },
      MAX_XML,
      idx.name
    );
    return parseTorznabXml(txt, idx.name, limitBytes);
  }

  private sortResults(items: HubSearchResult[], sort: HubSort): HubSearchResult[] {
    return [...items].sort((a, b) =>
      sort === 'date' ? b.publishTimestamp - a.publishTimestamp || b.seeders - a.seeders
        : sort === 'size_asc' ? a.sizeBytes - b.sizeBytes || b.seeders - a.seeders
          : sort === 'size_desc' ? b.sizeBytes - a.sizeBytes || b.seeders - a.seeders
            : b.seeders - a.seeders || b.publishTimestamp - a.publishTimestamp
    );
  }

  private indexerTimeoutMs(key: string, defaultMs: number): number {
    const until = this.slowIndexerUntil.get(key) || 0;
    return until > Date.now() ? Math.min(defaultMs, 2500) : defaultMs;
  }

  private markSlowIndexer(key: string): void {
    if (this.slowIndexerUntil.size >= 100) {
      const old = this.slowIndexerUntil.keys().next().value;
      if (old) this.slowIndexerUntil.delete(old);
    }
    this.slowIndexerUntil.set(key, Date.now() + 5 * 60_000);
  }

  async search(opts: { query: string; altQuery?: string; category?: HubCategory; sort?: HubSort; bilingual?: boolean; useCache?: boolean }): Promise<HubSearchResponse> {
    const query = opts.query.trim(), explicitAlt = (opts.altQuery || '').trim(), category = opts.category || 'all', sort = opts.sort || 'seeders';
    const wantBilingual = opts.bilingual !== false;
    const s = this.db.getSettings(), limitBytes = Math.round(s.storageLimitGb * 1024 ** 3);
    const pUrl = s.prowlarrUrl.trim(), pKey = s.prowlarrApiKey.trim(), hasProwlarr = Boolean(pUrl && pKey);
    const torznabs = this.db.listTorznabIndexers().filter((i) => i.enabled);
    const hasExplicitAlt = Boolean(explicitAlt) && explicitAlt.toLowerCase() !== query.toLowerCase();
    const cacheKey = `${pUrl}|${torznabs.map((t) => t.id).join(',')}|${category}|${wantBilingual ? 1 : 0}|${query.toLowerCase()}|${hasExplicitAlt ? explicitAlt.toLowerCase() : ''}`;

    if (opts.useCache) {
      const hit = this.searchCache.get(cacheKey);
      if (hit && Date.now() - hit.ts < 45_000) {
        return { ...hit.data, results: this.sortResults(hit.data.results, sort).slice(0, 120) };
      }
    }

    const startTs = Date.now();
    // Kick off Prowlarr indexer list & TMDB bilingual lookup in parallel (skip TMDB wait when caller already supplies exact altQuery!)
    const metaPromise = hasProwlarr ? this.testProwlarrConnection(pUrl, pKey, true).catch(() => null) : Promise.resolve(null);
    const bilingualPromise: Promise<HubBilingualInfo | undefined> =
      hasExplicitAlt
        ? Promise.resolve({ triggered: true, expandedQuery: explicitAlt, matchedTitle: query, candidates: [] })
        : wantBilingual && this.tmdb && s.tmdbApiKey.trim() && /[\u4e00-\u9fff]/.test(query)
        ? Promise.race([
            this.tmdb.resolveBilingualSuggestions(query).then((cands): HubBilingualInfo | undefined => {
              if (!cands.length) return undefined;
              const alt = (cands[0].englishTitle || cands[0].originalTitle || '').trim();
              const hasLatin = Boolean(alt) && /[a-zA-Z]{2,}/.test(alt) && alt.toLowerCase() !== query.toLowerCase();
              return { triggered: hasLatin, expandedQuery: hasLatin ? alt : '', matchedTitle: cands[0].title, candidates: cands.slice(0, 5) };
            }).catch(() => undefined),
            new Promise<undefined>((r) => setTimeout(() => r(undefined), 2500)),
          ])
        : Promise.resolve(undefined);

    const pMeta = await metaPromise;
    const pIndexers = pMeta?.ok ? pMeta.enabledIndexers.filter((i) => i.protocol.toLowerCase() !== 'usenet') : [];
    if (!hasProwlarr && !torznabs.length) {
      const bilingual = await bilingualPromise;
      return { query, category, results: [], sourcesQueried: 0, indexerBreakdown: [], bilingual, errors: ['尚未配置任何搜索索引源，请先在「片源接入」中配置 Prowlarr 或 Torznab 源'], storageLimitBytes: limitBytes };
    }

    // Per-indexer parallel fan-out with individual AbortControllers & adaptive straggler cutoff
    interface RunningTask { label: string; indexerKey: string; ctrl: AbortController; done: boolean; timedOutByGrace: boolean; promise: Promise<void> }
    const tasks: RunningTask[] = [];
    const errors: string[] = [];
    const dedup = new Map<string, HubSearchResult>();
    let bilingualSettled = false;
    let settledCount = 0;
    let graceTimer: NodeJS.Timeout | null = null;
    let finishResolve!: () => void;
    const allDone = new Promise<void>((r) => { finishResolve = r; });

    const mergeItems = (items: HubSearchResult[]) => {
      for (const item of items) {
        const key = item.infoHash ? `hash:${item.infoHash}` : `title:${item.title.toLowerCase()}:${item.sizeBytes}`;
        const ex = dedup.get(key), dl = Boolean(item.magnetUrl || item.downloadUrl), exDl = Boolean(ex && (ex.magnetUrl || ex.downloadUrl));
        if (!ex || (dl && !exDl) || (dl === exDl && item.seeders > ex.seeders)) dedup.set(key, item);
      }
    };

    const checkCompletion = () => {
      if (!bilingualSettled) return;
      if (settledCount >= tasks.length) {
        if (graceTimer) { clearTimeout(graceTimer); graceTimer = null; }
        finishResolve();
        return;
      }
      // Once most indexers replied, give remaining stragglers a short grace period (never blocking 20s!)
      const hasResultsReady = dedup.size > 0 && tasks.length >= 2 && settledCount * 2 >= tasks.length;
      const superMajorityDone = tasks.length >= 3 && settledCount * 4 >= tasks.length * 3;
      if (!graceTimer && (hasResultsReady || superMajorityDone)) {
        const elapsed = Date.now() - startTs;
        const floorMs = hasResultsReady ? 3500 : 4500;
        const delayMs = Math.max(1200, Math.min(2000, Math.max(floorMs - elapsed, 1200)));
        graceTimer = setTimeout(() => {
          graceTimer = null;
          for (const t of tasks) {
            if (!t.done) {
              t.timedOutByGrace = true;
              this.markSlowIndexer(t.indexerKey);
              errors.push(`${t.label}: 响应较慢已自动跳过`);
              t.ctrl.abort();
            }
          }
          finishResolve();
        }, delayMs);
      }
    };

    const spawnForQuery = (qt: string) => {
      const isAlt = qt !== query;
      const scriptTag = /[\u4e00-\u9fff]/.test(qt) ? 'cjk' : 'lat';
      const launch = (label: string, indexerKey: string, run: (signal: AbortSignal, timeoutMs: number) => Promise<HubSearchResult[]>) => {
        const ctrl = new AbortController();
        const timeoutMs = this.indexerTimeoutMs(indexerKey, pIndexers.length > 1 || torznabs.length > 0 ? 7500 : 12000);
        const rec: RunningTask = { label, indexerKey, ctrl, done: false, timedOutByGrace: false, promise: Promise.resolve() };
        rec.promise = run(ctrl.signal, timeoutMs)
          .then((items) => {
            if (!rec.timedOutByGrace) {
              mergeItems(items);
              this.slowIndexerUntil.delete(indexerKey);
            }
          })
          .catch((err) => {
            if (rec.timedOutByGrace) return;
            const msg = err instanceof Error ? err.message : String(err);
            const isTimeout = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError' || /timeout|aborted/i.test(msg));
            if (isTimeout) {
              this.markSlowIndexer(indexerKey);
              errors.push(`${label}: 响应超时已跳过`);
            } else {
              errors.push(`${label}: ${msg}`);
            }
          })
          .finally(() => {
            rec.done = true;
            settledCount++;
            checkCompletion();
          });
        tasks.push(rec);
      };

      if (hasProwlarr) {
        if (pIndexers.length > 0) {
          // Fan out per Prowlarr indexer so 1 slow/504 site NEVER blocks or drops fast indexers!
          for (const idx of pIndexers) {
            const label = isAlt ? `${idx.name} (${qt})` : idx.name;
            const iKey = `prowlarr:${idx.id}:${scriptTag}`;
            launch(label, iKey, (signal, timeoutMs) =>
              this.searchProwlarr(pUrl, pKey, qt, category, limitBytes, { indexerId: idx.id, timeoutMs, signal })
            );
          }
        } else {
          const label = isAlt ? `Prowlarr (${qt})` : 'Prowlarr';
          launch(label, `prowlarr:all:${scriptTag}`, (signal, timeoutMs) =>
            this.searchProwlarr(pUrl, pKey, qt, category, limitBytes, { timeoutMs, signal })
          );
        }
      }
      for (const idx of torznabs) {
        const label = isAlt ? `${idx.name} (${qt})` : idx.name;
        const iKey = `torznab:${idx.id}:${scriptTag}`;
        launch(label, iKey, (signal, timeoutMs) =>
          this.searchTorznab(idx, qt, category, limitBytes, { timeoutMs, signal })
        );
      }
    };

    // Start primary query immediately without waiting on TMDB!
    spawnForQuery(query);

    const bilingual = await bilingualPromise;
    if (bilingual?.triggered && bilingual.expandedQuery) {
      spawnForQuery(bilingual.expandedQuery);
    }
    bilingualSettled = true;
    checkCompletion();

    await allDone;
    if (graceTimer) clearTimeout(graceTimer);

    const allItems = Array.from(dedup.values());
    const results = this.sortResults(allItems, sort);
    const bMap = new Map<string, number>();
    for (const idx of pIndexers) bMap.set(idx.name, 0);
    for (const idx of torznabs) if (!bMap.has(idx.name)) bMap.set(idx.name, 0);
    for (const r of results) bMap.set(r.indexer, (bMap.get(r.indexer) || 0) + 1);
    const indexerBreakdown = Array.from(bMap.entries()).map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
    const realSources = (pIndexers.length || (hasProwlarr ? 1 : 0)) + torznabs.length;
    const responseBase = { query, category, sourcesQueried: Math.max(realSources, indexerBreakdown.length), indexerBreakdown, bilingual, errors, storageLimitBytes: limitBytes };

    if (opts.useCache && allItems.length > 0) {
      if (this.searchCache.size >= 80) {
        const old = this.searchCache.keys().next().value;
        if (old) this.searchCache.delete(old);
      }
      this.searchCache.set(cacheKey, { ts: Date.now(), data: { ...responseBase, results: allItems } });
    }
    return { ...responseBase, results: results.slice(0, 120) };
  }

  private async fetchTorrentPayload(downloadUrl: string): Promise<{ kind: 'magnet'; magnet: string } | { kind: 'file'; buffer: Buffer; filename: string }> {
    const trimmed = downloadUrl.trim();
    if (isMagnet(trimmed)) return { kind: 'magnet', magnet: trimmed };
    const s = this.db.getSettings(), headers: Record<string, string> = { 'User-Agent': 'CloudVideo/2.1' };
    try { if (s.prowlarrUrl && s.prowlarrApiKey.trim() && new URL(trimmed).origin === new URL(s.prowlarrUrl).origin) headers['X-Api-Key'] = s.prowlarrApiKey.trim(); } catch { /* ignore */ }
    const res = await safeFetch(trimmed, netOpts(this.config, allowedIndexerOrigins(this.db), { timeoutMs: 15000, maxRedirects: 5, headers, stopOnMagnet: true }));
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location')?.trim() || '';
      await res.body?.cancel().catch(() => {});
      if (isMagnet(loc)) return { kind: 'magnet', magnet: loc };
      throw new Error(`重定向缺少有效目标 (HTTP ${res.status})`);
    }
    if (!res.ok) { await res.body?.cancel().catch(() => {}); throw new Error(`下载种子文件失败 (HTTP ${res.status})`); }
    const buf = await readResponseBuffer(res, MAX_XML);
    if (!buf.length) throw new Error('下载到的种子文件为空');
    if (isMagnet(buf.subarray(0, 128).toString('utf8').trim())) return { kind: 'magnet', magnet: buf.toString('utf8').trim() };
    const fn = parseContentDispositionFilename(res.headers.get('content-disposition'), 'hub-download.torrent');
    return { kind: 'file', buffer: buf, filename: fn.toLowerCase().endsWith('.torrent') ? fn : `${fn}.torrent` };
  }

  async pushDownloadToQbit(input: {
    magnetUrl?: string; downloadUrl?: string; title?: string; sequential?: boolean;
    bingeMode?: boolean; bingeWindow?: number; tmdbCandidate?: TmdbSearchCandidate;
  }): Promise<{ ok: true; method: 'magnet' | 'torrent_file'; warning?: string }> {
    const mag = (input.magnetUrl || '').trim(), url = (input.downloadUrl || '').trim();
    if (!mag && !url) throw new Error('缺少可用的磁力链接或种子下载地址');
    let magnetUrl: string | undefined, torrentBuffer: Buffer | undefined, filename: string | undefined;
    if (isMagnet(mag)) magnetUrl = mag;
    else if (isMagnet(url)) magnetUrl = url;
    else {
      const payload = await this.fetchTorrentPayload(url);
      if (payload.kind === 'magnet') magnetUrl = payload.magnet;
      else { torrentBuffer = payload.buffer; const safe = (input.title || payload.filename).replace(/[\\/:*?"<>|]+/g, '_').slice(0, 80); filename = safe.endsWith('.torrent') ? safe : `${safe}.torrent`; }
    }
    const res = await this.state.enqueueTorrent({
      magnetUrl, torrentBuffer, filename, sequential: input.sequential !== false, firstLastPiecePrio: true,
      bingeMode: Boolean(input.bingeMode), bingeWindow: input.bingeWindow, tmdbCandidate: input.tmdbCandidate,
    });
    return { ok: true, method: res.method, warning: res.warning };
  }
}

export class RssService {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private runningSubs = new Set<number>();
  private failCounts = new Map<string, number>();
  private limiter = createLimiter(2);
  constructor(private db: AppDatabase, private hub: HubService, private notifier: NotifierService, private config?: AppConfig) {}
  startScheduler(intervalMs = 60_000): void { if (!this.timer) { this.timer = setInterval(() => { void this.runDueSubscriptions(); }, intervalMs); this.timer.unref(); } }
  stopScheduler(): void { if (this.timer) { clearInterval(this.timer); this.timer = null; } }

  private async fetchFeed(feedUrl: string): Promise<ParsedFeedItem[]> {
    const res = await safeFetch(feedUrl.trim(), netOpts(this.config, allowedIndexerOrigins(this.db), {
      timeoutMs: 15000, headers: { 'User-Agent': 'CloudVideo-RSS/2.1', Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml, */*' },
    }));
    if (!res.ok) { await res.body?.cancel().catch(() => {}); throw new Error(`拉取 RSS 失败 (HTTP ${res.status})`); }
    return parseFeedXml(await readResponseText(res, MAX_XML));
  }

  async previewFeed(input: { feedUrl: string; includeRegex?: string; excludeRegex?: string; minSizeMb?: number; maxSizeMb?: number; subscriptionId?: number }): Promise<{ total: number; matchedCount: number; items: RssPreviewItem[] }> {
    const items = await this.fetchFeed(input.feedUrl);
    const rule: RssRuleSpec = { includeRegex: input.includeRegex || '', excludeRegex: input.excludeRegex || '', minSizeMb: input.minSizeMb || 0, maxSizeMb: input.maxSizeMb || 0 };
    const compiled = compileRule(rule), seen = input.subscriptionId ? this.db.getRssSeenGuidSet(input.subscriptionId) : null;
    const evaluated = items.slice(0, 80).map((it) => { const v = evaluateRssRule(it, rule, compiled); return { ...it, matched: v.matched, reason: v.reason, alreadySeen: Boolean(seen?.has(it.guid)) }; });
    return { total: evaluated.length, matchedCount: evaluated.filter((i) => i.matched).length, items: evaluated };
  }

  async runSubscription(subOrId: number | RssSubscriptionRecord, opts: { maxPushPerTick?: number } = {}): Promise<RssRunSummary> {
    const sub = typeof subOrId === 'number' ? this.db.getRssSubscription(subOrId) : subOrId;
    if (!sub) throw new Error('订阅规则不存在');
    const summary: RssRunSummary = { subscriptionId: sub.id, fetchedCount: 0, matchedCount: 0, pushedCount: 0, skippedCount: 0, errors: [] };
    if (this.runningSubs.has(sub.id)) return summary;
    this.runningSubs.add(sub.id);
    const now = Date.now(), maxPush = opts.maxPushPerTick ?? 5;
    try {
      const items = await this.fetchFeed(sub.feedUrl), compiled = compileRule(sub), seen = this.db.getRssSeenGuidSet(sub.id);
      const toMark: Array<Omit<RssSeenItemRecord, 'seenAt'> & { seenAt?: number }> = [], pushedTitles: string[] = [];
      summary.fetchedCount = items.length;
      const mark = (it: ParsedFeedItem, matched: boolean, pushed: boolean, reason: string) => {
        seen.add(it.guid);
        toMark.push({ subscriptionId: sub.id, itemGuid: it.guid, title: it.title, downloadUrl: it.magnetUrl || it.downloadUrl, sizeBytes: it.sizeBytes, matched, pushed, reason, seenAt: now });
      };
      for (const item of items.slice(0, 60)) {
        if (seen.has(item.guid)) { summary.skippedCount++; continue; }
        const v = evaluateRssRule(item, sub, compiled);
        if (!v.matched) { mark(item, false, false, v.reason); summary.skippedCount++; continue; }
        summary.matchedCount++;
        if (summary.pushedCount >= maxPush) continue;
        const fk = `${sub.id}:${item.guid}`;
        try {
          await this.hub.pushDownloadToQbit({ magnetUrl: item.magnetUrl, downloadUrl: item.downloadUrl, title: item.title, sequential: sub.sequential, bingeMode: sub.bingeMode });
          this.failCounts.delete(fk); summary.pushedCount++; pushedTitles.push(item.title); mark(item, true, true, '自动推送下载');
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err), fails = (this.failCounts.get(fk) || 0) + 1;
          summary.errors.push(`${item.title}: ${msg}`);
          if (fails >= 3) { this.failCounts.delete(fk); mark(item, true, false, `连续失败已跳过: ${msg.slice(0, 80)}`); }
          else { if (this.failCounts.size >= 500) { const o = this.failCounts.keys().next().value; if (o) this.failCounts.delete(o); } this.failCounts.set(fk, fails); }
        }
      }
      if (toMark.length) this.db.addRssSeenItemsBatch(toMark);
      this.db.recordRssCheckResult(sub.id, now, summary.errors.join('; '), summary.pushedCount);
      if (pushedTitles.length) void this.notifier.send({ event: 'rss_matched', title: `RSS 订阅自动推送 (${sub.name})`, message: pushedTitles.map((t) => `• ${t}`).join('\n'), torrentName: pushedTitles[0] });
      return summary;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.db.recordRssCheckResult(sub.id, now, msg, 0); summary.errors.push(msg); return summary;
    } finally { this.runningSubs.delete(sub.id); }
  }

  async runDueSubscriptions(now = Date.now()): Promise<RssRunSummary[]> {
    if (this.running) return [];
    this.running = true;
    try {
      const due = this.db.listRssSubscriptions().filter((s) => s.enabled && (s.lastCheckedAt === null || now - s.lastCheckedAt >= s.intervalMin * 60_000));
      return await Promise.all(due.map((sub) => this.limiter(() => this.runSubscription(sub))));
    } finally { this.running = false; }
  }
}

const FALLBACK_TRACKERS = [
  'udp://tracker.opentrackr.org:1337/announce', 'udp://open.stealth.si:80/announce', 'udp://tracker.torrent.eu.org:451/announce',
  'udp://tracker.bittor.pw:1337/announce', 'udp://public.popcorn-tracker.org:6969/announce', 'udp://tracker.dler.org:6969/announce',
  'udp://exodus.desync.com:6969/announce', 'udp://open.demonii.com:1337/announce', 'http://tracker.opentrackr.org:1337/announce', 'https://tracker.tamersunion.org:443/announce',
];
const TRACKER_SOURCES = ['https://cf.trackerslist.com/best.txt', 'https://raw.githubusercontent.com/ngosang/trackerslist/master/trackers_best.txt'];

export async function fetchPublicTrackers(config?: AppConfig): Promise<{ trackers: string[]; source: string }> {
  for (const url of TRACKER_SOURCES) {
    try {
      const res = await safeFetch(url, netOpts(config, [], { timeoutMs: 8000 }));
      if (!res.ok) { await res.body?.cancel().catch(() => {}); continue; }
      const list = Array.from(new Set((await readResponseText(res, 1024 * 1024)).split(/\r?\n/).map((l) => l.trim()).filter((l) => /^(udp|http|https|wss):\/\//i.test(l)))).slice(0, 60);
      if (list.length >= 5) return { trackers: list, source: url };
    } catch { /* next */ }
  }
  return { trackers: FALLBACK_TRACKERS, source: 'builtin-fallback' };
}

export async function syncTrackersToQbit(db: AppDatabase, qbit: IQBittorrentClient, config?: AppConfig): Promise<{ count: number; source: string; updatedTorrents: number }> {
  const { trackers, source } = await fetchPublicTrackers(config);
  await syncQbitSettings(qbit, db.getSettings(), trackers);
  let updatedTorrents = 0;
  try {
    const lim = createLimiter(4);
    await Promise.all((await qbit.listTorrents()).filter((t) => t.progress < 1).map((t) => lim(async () => { await qbit.addTrackers(t.hash, trackers).catch(() => {}); updatedTorrents++; })));
  } catch { /* ignore */ }
  return { count: trackers.length, source, updatedTorrents };
}

export class NotifierService {
  constructor(private db: AppDatabase, private config?: AppConfig) {}
  async send(payload: { title: string; message: string; event: 'download_complete' | 'rss_matched' | 'test'; torrentName?: string; sizeBytes?: number }): Promise<{ telegramSent: boolean; webhookSent: boolean; errors: string[] }> {
    const s = this.db.getSettings(), errors: string[] = [];
    const post = async (label: string, url: string, body: unknown, opts: SafeFetchOptions = {}): Promise<boolean> => {
      try {
        const res = await safeFetch(url, { method: 'POST', timeoutMs: 8000, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), ...opts });
        await res.body?.cancel().catch(() => {});
        if (!res.ok) { errors.push(`${label} HTTP ${res.status}`); return false; }
        return true;
      } catch (err) { errors.push(`${label}: ${err instanceof Error ? err.message : String(err)}`); return false; }
    };
    const telegramSent = s.telegramBotToken.trim() && s.telegramChatId.trim()
      ? await post('Telegram', `https://api.telegram.org/bot${encodeURIComponent(s.telegramBotToken.trim())}/sendMessage`, { chat_id: s.telegramChatId.trim(), text: `🎬 *${payload.title}*\n${payload.message}`, parse_mode: 'Markdown' })
      : false;
    const webhookSent = s.webhookUrl.trim()
      ? await post('Webhook', s.webhookUrl.trim(), { source: 'CloudVideo', timestamp: new Date().toISOString(), ...payload }, netOpts(this.config))
      : false;
    return { telegramSent, webhookSent, errors };
  }
}
