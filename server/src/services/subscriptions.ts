import crypto from 'node:crypto';
import type { AppConfig } from '../config.js';
import type { AppDatabase } from '../db.js';
import {
  createLimiter, readResponseText, safeFetch, validateSafeRegex,
  type MediaSubscriptionItemRecord, type MediaSubscriptionRecord, type QualityPreference,
  type QualityProfile, type SafeFetchOptions, type SubscriptionKind, type TmdbSearchCandidate,
} from '../types.js';
import { parseFeedXml, type HubCategory, type HubService, type NotifierService } from './hub-rss.js';
import type { MediaStateStore } from './state.js';
import type { TmdbService } from './tmdb.js';

export interface ParsedReleaseInfo {
  fansub: string; season: number | null; episode: number | null; isBatch: boolean;
  isCam: boolean; resolution: '4K' | '1080P' | '720P' | ''; source: string; codec: string;
  hdr: boolean; hasChineseSub: boolean; qualityScore: number;
}

export interface SubscriptionCandidate {
  guid: string; title: string; magnetUrl: string; downloadUrl: string;
  sizeBytes: number; seeders: number; indexer: string; publishTimestamp: number;
}

export interface EvaluatedSubscriptionCandidate extends SubscriptionCandidate {
  parsed: ParsedReleaseInfo; itemKey: string; matched: boolean; selected: boolean;
  alreadyDownloaded: boolean; reason: string;
}

export interface SubscriptionRunSummary {
  subscriptionId: number; fetchedCount: number; matchedCount: number; pushedCount: number;
  skippedCount: number; upgraded: boolean; completed: boolean; deferredReason?: string; errors: string[];
}

export interface RssBangumiCluster {
  key: string;
  title: string;
  originalTitle?: string;
  suggestedKind: SubscriptionKind;
  fansubGroups: string[];
  resolutions: string[];
  itemCount: number;
  minEpisode: number | null;
  maxEpisode: number | null;
  hasChineseSub: boolean;
  sampleTitle: string;
  posterUrl: string;
  rating: number;
  suggestedIncludeRegex?: string;
}

export interface AnalyzedRssBangumi {
  suggestedTitle: string; suggestedKind: SubscriptionKind; fansubGroups: string[];
  resolutions: string[]; hasChineseSub: boolean; sampleCount: number;
  samples: Array<{ title: string; fansub: string; episode: number | null; resolution: string; sizeBytes: number }>;
  bangumis: RssBangumiCluster[];
}

const CAM_RE = /\b(hd-?cam|cam-?rip|cam|hd-?ts|telesync|ts|tc|telecine|dvdscr|screener|scr|r5|workprint)\b|(枪版|抢先版|清晰抢先|TC版|TS版|偷拍)/i;
const BATCH_RE = /(\b\d{1,3}\s*[-~～]\s*\d{1,3}\b|\bcomplete\b|\bbatch\b|\bs\d{1,2}\s*complete\b|全\s*\d+\s*[集话]|合集|全集|全季)/i;
const ZH_SUB_RE = /(简繁|简中|繁中|中字|中英|双语|简日|繁日|内封|内嵌|国语|粤语|\bchs\b|\bcht\b|\bbig5\b|\bgb\b|\bzh\b)/i;
const NON_FANSUB_RE = /^(new|hot|1080p|2160p|720p|4k|uhd|web-?dl|webrip|bdrip|hevc|avc|x264|x265|chs|cht|mp4|mkv|aac|flac|10bit|hdr|\d+月新番|\d+)$/i;

const RES_SCORE: Record<string, number> = { '4K': 400, '1080P': 300, '720P': 200, '': 100 };
const SRC_SCORE: Record<string, number> = { REMUX: 95, BLURAY: 80, 'WEB-DL': 70, WEBRIP: 55, '': 25 };

export function parseReleaseInfo(title: string, seeders = 0): ParsedReleaseInfo {
  const raw = title.trim();
  const lead = raw.match(/^(?:\[([^\]]{1,32})\]|【([^】]{1,32})】)/);
  const candGroup = (lead?.[1] || lead?.[2] || '').trim();
  const fansub = candGroup && !NON_FANSUB_RE.test(candGroup) ? candGroup : '';

  const resolution: ParsedReleaseInfo['resolution'] = /\b(2160p|4k|uhd)\b/i.test(raw) ? '4K'
    : /\b1080[pi]\b/i.test(raw) ? '1080P' : /\b720p\b/i.test(raw) ? '720P' : '';
  const source = /\bremux\b/i.test(raw) ? 'REMUX'
    : /\b(blu-?ray|bdrip|bdremux)\b/i.test(raw) ? 'BLURAY'
      : /\bweb-?dl\b/i.test(raw) ? 'WEB-DL'
        : /\bwebrip\b/i.test(raw) ? 'WEBRIP' : '';
  const codec = /\b(x265|h\.?265|hevc)\b/i.test(raw) ? 'HEVC'
    : /\bav1\b/i.test(raw) ? 'AV1'
      : /\b(x264|h\.?264|avc)\b/i.test(raw) ? 'H264' : '';
  const hdr = /\b(hdr10\+?|hdr|dv|dovi|dolby\.?vision)\b/i.test(raw);
  const hasChineseSub = ZH_SUB_RE.test(raw);
  const isCam = CAM_RE.test(raw);
  const isBatch = BATCH_RE.test(raw);

  // Strip noise tokens (resolutions, codecs, years, bit depths, audio) before episode detection
  const cleaned = raw
    .replace(/\b(2160|1080|720|480)[pi]\b/gi, ' ')
    .replace(/\b(x264|x265|h\.?264|h\.?265|av1|10bit|8bit|ddp?5\.1|dd5\.1|aac2\.0|7\.1|5\.1|2\.0)\b/gi, ' ')
    .replace(/(?:^|[\s._([【-])(19\d{2}|20\d{2})(?=$|[\s._)\]】-])/g, ' ');

  let season: number | null = null, episode: number | null = null;
  const sxe = cleaned.match(/\bS(\d{1,2})\s*[._-]?\s*E(\d{1,3})(?:v\d)?\b/i);
  if (sxe) {
    season = parseInt(sxe[1], 10);
    if (!isBatch) episode = parseInt(sxe[2], 10);
  } else {
    const sOnly = cleaned.match(/\b(?:S(\d{1,2})|Season\s*(\d{1,2})|第\s*(\d{1,2})\s*季)\b/i);
    if (sOnly) season = parseInt(sOnly[1] || sOnly[2] || sOnly[3], 10);
    if (!isBatch) {
      const epMatch = cleaned.match(/(?:\bEP?(\d{1,3})(?:v\d)?\b|第\s*(\d{1,3})\s*[话集話]|[\s[-]\s*-\s*(\d{1,3})(?:v\d)?(?=\s*[\[【(]|$|\s)|[\[(【](\d{1,3})(?:v\d)?[\])】])/i);
      const num = epMatch ? parseInt(epMatch[1] || epMatch[2] || epMatch[3] || epMatch[4], 10) : NaN;
      if (Number.isInteger(num) && num >= 0 && num <= 1500) episode = num;
    }
  }

  let qualityScore = (RES_SCORE[resolution] ?? 100) + (SRC_SCORE[source] ?? 25);
  if (hdr) qualityScore += 20;
  if (codec === 'HEVC' || codec === 'AV1') qualityScore += 10;
  if (hasChineseSub) qualityScore += 30;
  if (seeders > 0) qualityScore += Math.min(25, Math.round(Math.log2(seeders + 1) * 4));
  if (isCam) qualityScore = Math.max(10, qualityScore - 350);

  return { fansub, season, episode, isBatch, isCam, resolution, source, codec, hdr, hasChineseSub, qualityScore };
}

function qualityRank(q: QualityPreference): number {
  return q === '4K' ? 400 : q === '1080P' ? 300 : q === '720P' ? 200 : 0;
}

const sha1 = (s: string) => crypto.createHash('sha1').update(s).digest('hex').slice(0, 16);

const NOISE_BRACKET_RE = /^(?:★?\d{1,2}月新番★?|新番|连载|完结|new|hot|baha|bilibili|v\d|1080[pi]|2160p|720p|480p|4k|uhd|1920x1080|1280x720|3840x2160|web-?dl|webrip|bdrip|blu-?ray|remux|hevc|avc|x264|x265|h\.?264|h\.?265|av1|10bit|8bit|aac|flac|mp4|mkv|chs|cht|gb|big5|jpsc|jptc|gb_mp4|big5_mp4|简日|繁日|简繁|中字|双语|简中|繁中|内封|内嵌|\d{1,3}(?:v\d)?|\d{1,3}\s*[-~～]\s*\d{1,3})$/i;
const SERIES_CUT_RE = /\b(S\d{1,2}\s*[._-]?\s*E\d{1,3}|Season\s*\d+|EP?\d{1,3}(?:v\d)?|2160p|1080[pi]|720p|480p|4K|UHD|WEB-?DL|WEBRip|Blu-?Ray|BDRip|REMUX|HDTV|HEVC|AVC|x265|x264|H\.?265|H\.?264|AV1|10bit|AAC|FLAC|DDP?\d\.\d|Complete|Batch)\b/i;
const CJK_RE = /[\u4e00-\u9fff]/;

export function normalizeSeriesKey(raw: string): string {
  return raw.toLowerCase().replace(/[\s\-–—_.,!?:;/\\'"()[\]【】★☆·・!！?？：；]+/g, '');
}

function escapeRegexLiteral(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function buildSafeTitleRegex(aliases: string[]): string {
  const parts: string[] = [];
  const seen = new Set<string>();
  for (const raw of aliases) {
    const t = raw.trim();
    if (t.length < 2) continue;
    const norm = t.toLowerCase();
    if (seen.has(norm)) continue;
    seen.add(norm);
    const pat = escapeRegexLiteral(t).replace(/\s+/g, '[\\s._-]+');
    if (pat.length <= 120) parts.push(pat);
    if (parts.length >= 3) break;
  }
  if (!parts.length) return '';
  const expr = parts.length === 1 ? parts[0] : `(?:${parts.join('|')})`;
  return expr.length <= 240 && !validateSafeRegex(expr) ? expr : '';
}

export function extractSeriesMeta(rawTitle: string): { title: string; originalTitle: string; aliases: string[]; key: string } {
  const withoutExt = rawTitle.trim().replace(/\.(mkv|mp4|avi|ts|m2ts|webm|flv|rmvb|ass|srt)$/i, '');
  let body = withoutExt.replace(/★[^★]{1,20}★/g, ' ').trim();
  // Strip leading fansub / banner brackets, saving first bracket as fallback
  let firstBracket = '';
  const leadRe = /^(?:\[([^\]]{1,40})\]|【([^】]{1,40})】)\s*/;
  const mFirst = body.match(leadRe);
  if (mFirst) {
    firstBracket = (mFirst[1] || mFirst[2] || '').trim();
    const rest = body.slice(mFirst[0].length).trim();
    if (rest) body = rest;
  }
  // Skip additional leading season/noise banners like 【10月新番】
  while (true) {
    const m = body.match(leadRe);
    if (!m) break;
    const inner = (m[1] || m[2] || '').trim();
    if (NOISE_BRACKET_RE.test(inner)) { body = body.slice(m[0].length).trim(); continue; }
    break;
  }

  let extracted = '';
  if (/^[\[【]/.test(body)) {
    // Fully bracketed format: [葬送的芙莉莲][12][1080p] or 【胆大党】【03】
    const bRe = /\[([^\]]{1,120})\]|【([^】]{1,120})】/g;
    let bm: RegExpExecArray | null;
    while ((bm = bRe.exec(body)) !== null) {
      const inner = (bm[1] || bm[2] || '').trim();
      if (!inner || NOISE_BRACKET_RE.test(inner)) continue;
      if (/^\d{1,3}(?:v\d)?$/.test(inner)) continue;
      extracted = inner;
      break;
    }
  } else {
    extracted = body
      .replace(/(?:\[[^\]]*\]|【[^】]*】)/g, ' ')
      .replace(/\s*[-–—~～]\s*\d{1,3}(?:v\d)?(?:\s*[-~～]\s*\d{1,3})?(?=\s|$|\(|（).*$/i, '')
      .replace(/第\s*\d{1,3}\s*[集话話].*$/i, '')
      .replace(/\(\s*(?:19|20)\d{2}\s*\).*$/, '')
      .replace(SERIES_CUT_RE, (match, _g1, offset) => (offset > 1 ? '\u0000' + match : match));
    const cutIdx = extracted.indexOf('\u0000');
    if (cutIdx > 1) extracted = extracted.slice(0, cutIdx);
    extracted = extracted.replace(/[\s._-]+(?:19|20)\d{2}(?=$|[\s._-]+).*$/, '');
  }

  const cleanText = (s: string) => s
    .replace(/[._]+/g, ' ')
    .replace(/\s*[-–—/|([【]+$/, '')
    .replace(/^[-–—/|)\]]+\s*/, '')
    .replace(/\s+/g, ' ')
    .trim();

  let cleaned = cleanText(extracted);
  if (!cleaned || cleaned.length < 2 || NOISE_BRACKET_RE.test(cleaned)) {
    cleaned = firstBracket && !NOISE_BRACKET_RE.test(firstBracket) ? cleanText(firstBracket) : cleanText(withoutExt);
  }

  const splitParts = cleaned.split(/\s*(?:\/|\||｜)\s*/).map(cleanText).filter((p) => p.length >= 2 && !NOISE_BRACKET_RE.test(p));
  const aliases = splitParts.length ? Array.from(new Set(splitParts)) : [cleaned || '未命名剧集'];
  const cjk = aliases.find((a) => CJK_RE.test(a));
  const latin = aliases.find((a) => !CJK_RE.test(a) && /[a-zA-Z]{2,}/.test(a));
  const title = cjk || aliases[0];
  const originalTitle = latin && latin !== title ? latin : (aliases[1] || '');
  const key = normalizeSeriesKey(title) || sha1(cleaned || rawTitle);
  return { title, originalTitle, aliases, key };
}

export const QUALITY_PROFILE_DEFAULTS: Record<QualityProfile, Partial<MediaSubscriptionRecord>> = {
  '4k_collector': { preferredQuality: '4K', preferChineseSub: true, excludeCam: true, autoUpgrade: true },
  '1080p_sweetspot': { preferredQuality: '1080P', preferChineseSub: true, excludeCam: true, autoUpgrade: false, maxSizeMb: 12000 },
  fast_upgrade: { preferredQuality: '4K', preferChineseSub: true, excludeCam: true, autoUpgrade: true },
  anime_chs: { preferredQuality: '1080P', preferChineseSub: true, excludeCam: true, autoUpgrade: false, bingeMode: true },
  custom: {},
};

export function applyQualityProfileDefaults<T extends Partial<MediaSubscriptionRecord>>(raw: Record<string, unknown>, parsed: T): T {
  const profile = (parsed.qualityProfile || 'custom') as QualityProfile;
  const preset = QUALITY_PROFILE_DEFAULTS[profile];
  if (!preset || profile === 'custom') return parsed;
  const out: Record<string, unknown> = { ...parsed };
  for (const [k, v] of Object.entries(preset)) {
    if (raw[k] === undefined && v !== undefined) out[k] = v;
  }
  return out as T;
}

export class MediaSubscriptionService {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private runningSubs = new Set<number>();
  private limiter = createLimiter(2);
  private state?: MediaStateStore;
  private tmdb?: TmdbService;

  constructor(private db: AppDatabase, private hub: HubService, private notifier: NotifierService, private config?: AppConfig, state?: MediaStateStore) {
    this.state = state;
  }
  attachState(state: MediaStateStore): void { this.state = state; }
  attachTmdb(tmdb: TmdbService): void { this.tmdb = tmdb; }

  startScheduler(intervalMs = 60_000): void {
    if (!this.timer) {
      this.timer = setInterval(() => { void this.runDueSubscriptions(); }, intervalMs);
      this.timer.unref();
    }
  }
  stopScheduler(): void { if (this.timer) { clearInterval(this.timer); this.timer = null; } }

  private netOpts(allowed: string[] = []): SafeFetchOptions {
    const s = this.db.getSettings();
    return {
      timeoutMs: 15_000,
      allowPrivate: this.config?.allowPrivateNetworkUrls,
      allowedPrivateOrigins: [s.prowlarrUrl, ...this.db.listTorznabIndexers().map((i) => i.url), ...allowed].filter(Boolean),
      blockedOrigins: this.config?.qbitUrl ? [this.config.qbitUrl] : [],
    };
  }

  async analyzeRssForBangumi(feedUrl: string): Promise<AnalyzedRssBangumi> {
    const res = await safeFetch(feedUrl.trim(), { ...this.netOpts(), headers: { 'User-Agent': 'CloudVideo-AutoSub/5.0', Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml, */*' } });
    if (!res.ok) { await res.body?.cancel().catch(() => {}); throw new Error(`拉取 RSS 失败 (HTTP ${res.status})`); }
    const items = parseFeedXml(await readResponseText(res, 10 * 1024 * 1024)).slice(0, 100);
    const groups = new Map<string, number>(), resMap = new Map<string, number>();
    let zhHits = 0;

    interface ClusterAcc {
      key: string; title: string; originalTitle: string; aliases: Set<string>;
      fansubs: Map<string, number>; resolutions: Map<string, number>;
      itemCount: number; minEpisode: number | null; maxEpisode: number | null;
      hasChineseSub: boolean; sampleTitle: string; hasAnimeHint: boolean; hasSeasonEp: boolean;
    }
    const clusters: ClusterAcc[] = [];
    const aliasToCluster = new Map<string, ClusterAcc>();
    const feedIsAnime = /mikan|nyaa|dmhy|acg|bangumi|anidex|subsplease/i.test(feedUrl);

    const samples = items.slice(0, 12).map((it) => {
      const p = parseReleaseInfo(it.title);
      return { title: it.title, fansub: p.fansub, episode: p.episode, resolution: p.resolution, sizeBytes: it.sizeBytes };
    });

    for (const it of items) {
      const p = parseReleaseInfo(it.title);
      if (p.fansub) groups.set(p.fansub, (groups.get(p.fansub) || 0) + 1);
      if (p.resolution) resMap.set(p.resolution, (resMap.get(p.resolution) || 0) + 1);
      if (p.hasChineseSub) zhHits++;

      const meta = extractSeriesMeta(it.title);
      const aliasKeys = [meta.key, ...meta.aliases.map(normalizeSeriesKey)].filter((k) => k.length >= 2);
      let acc: ClusterAcc | undefined;
      for (const ak of aliasKeys) { acc = aliasToCluster.get(ak); if (acc) break; }

      if (!acc) {
        acc = {
          key: meta.key, title: meta.title, originalTitle: meta.originalTitle, aliases: new Set(meta.aliases),
          fansubs: new Map(), resolutions: new Map(), itemCount: 0,
          minEpisode: null, maxEpisode: null, hasChineseSub: false, sampleTitle: it.title,
          hasAnimeHint: Boolean(p.fansub) || feedIsAnime, hasSeasonEp: p.season !== null,
        };
        clusters.push(acc);
      } else {
        for (const al of meta.aliases) acc.aliases.add(al);
        if (!CJK_RE.test(acc.title) && CJK_RE.test(meta.title)) {
          if (!acc.originalTitle) acc.originalTitle = acc.title;
          acc.title = meta.title;
        }
        if (!acc.originalTitle && meta.originalTitle) acc.originalTitle = meta.originalTitle;
        if (p.fansub) acc.hasAnimeHint = true;
        if (p.season !== null) acc.hasSeasonEp = true;
      }
      for (const ak of aliasKeys) aliasToCluster.set(ak, acc);

      acc.itemCount++;
      if (p.fansub) acc.fansubs.set(p.fansub, (acc.fansubs.get(p.fansub) || 0) + 1);
      if (p.resolution) acc.resolutions.set(p.resolution, (acc.resolutions.get(p.resolution) || 0) + 1);
      if (p.hasChineseSub) acc.hasChineseSub = true;
      if (p.episode !== null) {
        acc.minEpisode = acc.minEpisode === null ? p.episode : Math.min(acc.minEpisode, p.episode);
        acc.maxEpisode = acc.maxEpisode === null ? p.episode : Math.max(acc.maxEpisode, p.episode);
      }
    }

    // Optional 0ms enrichment from warm Bangumi.tv calendar RAM cache
    const calItems = this.tmdb?.getCachedBangumiCalendarItems() || [];
    const calIndex = calItems.map((c) => ({
      item: c,
      keys: [normalizeSeriesKey(c.title), normalizeSeriesKey(c.originalTitle)].filter((k) => k.length >= 2),
    }));
    const findCover = (aliases: string[]): { posterUrl: string; rating: number } => {
      if (!calIndex.length) return { posterUrl: '', rating: 0 };
      const qKeys = aliases.map(normalizeSeriesKey).filter((k) => k.length >= 2);
      for (const qk of qKeys) {
        const hit = calIndex.find((c) => c.keys.some((ck) => ck === qk || (qk.length >= 3 && ck.length >= 3 && (ck.includes(qk) || qk.includes(ck)))));
        if (hit) return { posterUrl: hit.item.posterUrl, rating: hit.item.rating };
      }
      return { posterUrl: '', rating: 0 };
    };

    const multiSeries = clusters.length > 1;
    const bangumis: RssBangumiCluster[] = clusters
      .sort((a, b) => b.itemCount - a.itemCount || (b.maxEpisode ?? -1) - (a.maxEpisode ?? -1) || a.title.localeCompare(b.title))
      .map((c) => {
        const aliasArr = Array.from(c.aliases);
        const cover = findCover(aliasArr);
        const fansubList = Array.from(c.fansubs.entries()).sort((a, b) => b[1] - a[1]).map(([g]) => g).slice(0, 8);
        const resList = Array.from(c.resolutions.entries()).sort((a, b) => b[1] - a[1]).map(([r]) => r);
        const kind: SubscriptionKind = c.hasAnimeHint ? 'anime' : (c.minEpisode !== null || c.hasSeasonEp) ? 'tv' : 'movie';
        return {
          key: c.key,
          title: c.title,
          originalTitle: c.originalTitle || undefined,
          suggestedKind: kind,
          fansubGroups: fansubList,
          resolutions: resList,
          itemCount: c.itemCount,
          minEpisode: c.minEpisode,
          maxEpisode: c.maxEpisode,
          hasChineseSub: c.hasChineseSub,
          sampleTitle: c.sampleTitle,
          posterUrl: cover.posterUrl,
          rating: cover.rating,
          suggestedIncludeRegex: multiSeries ? buildSafeTitleRegex(aliasArr) || undefined : undefined,
        };
      });

    const fansubGroups = Array.from(groups.entries()).sort((a, b) => b[1] - a[1]).map(([g]) => g).slice(0, 8);
    const resolutions = Array.from(resMap.entries()).sort((a, b) => b[1] - a[1]).map(([r]) => r);
    const isAnime = fansubGroups.length > 0 || feedIsAnime;
    return {
      suggestedTitle: bangumis[0]?.title || '新建智能订阅',
      suggestedKind: bangumis[0]?.suggestedKind ?? (isAnime ? 'anime' : 'tv'),
      fansubGroups, resolutions, hasChineseSub: zhHits > 0, sampleCount: items.length, samples, bangumis,
    };
  }

  private async fetchCandidates(sub: Pick<MediaSubscriptionRecord, 'kind' | 'title' | 'originalTitle' | 'searchQuery' | 'year' | 'rssUrl'>): Promise<{ candidates: SubscriptionCandidate[]; errors: string[] }> {
    const errors: string[] = [];
    if (sub.rssUrl.trim()) {
      const res = await safeFetch(sub.rssUrl.trim(), { ...this.netOpts(), headers: { 'User-Agent': 'CloudVideo-AutoSub/4.2', Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml, */*' } });
      if (!res.ok) { await res.body?.cancel().catch(() => {}); throw new Error(`拉取 RSS 失败 (HTTP ${res.status})`); }
      const items = parseFeedXml(await readResponseText(res, 10 * 1024 * 1024));
      return {
        candidates: items.slice(0, 60).map((it) => ({
          guid: it.guid, title: it.title, magnetUrl: it.magnetUrl, downloadUrl: it.downloadUrl,
          sizeBytes: it.sizeBytes, seeders: 10, indexer: 'RSS', publishTimestamp: it.publishTimestamp,
        })),
        errors,
      };
    }

    const category: HubCategory = sub.kind === 'movie' ? 'movies' : sub.kind === 'anime' ? 'anime' : 'tv';
    const baseQuery = sub.searchQuery.trim() || sub.originalTitle.trim() || sub.title.trim();
    const queries = Array.from(new Set([
      baseQuery,
      sub.kind === 'movie' && sub.year && !baseQuery.includes(sub.year) ? `${baseQuery} ${sub.year}` : '',
      sub.title.trim() && sub.title.trim().toLowerCase() !== baseQuery.toLowerCase() ? sub.title.trim() : '',
    ].filter(Boolean))).slice(0, 2);

    const dedup = new Map<string, SubscriptionCandidate>();
    for (const q of queries) {
      const res = await this.hub.search({ query: q, category, sort: 'seeders', bilingual: false });
      errors.push(...res.errors);
      for (const r of res.results) {
        if (!r.magnetUrl && !r.downloadUrl) continue;
        const k = r.infoHash || r.id;
        const ex = dedup.get(k);
        if (!ex || r.seeders > ex.seeders) {
          dedup.set(k, {
            guid: k, title: r.title, magnetUrl: r.magnetUrl, downloadUrl: r.downloadUrl,
            sizeBytes: r.sizeBytes, seeders: r.seeders, indexer: r.indexer, publishTimestamp: r.publishTimestamp,
          });
        }
      }
    }
    return { candidates: Array.from(dedup.values()), errors: Array.from(new Set(errors)) };
  }

  evaluateCandidates(
    sub: Pick<MediaSubscriptionRecord, 'kind' | 'title' | 'season' | 'startEpisode' | 'fansubGroup' | 'preferredQuality' | 'preferChineseSub' | 'excludeCam' | 'autoUpgrade' | 'minSeeders' | 'minSizeMb' | 'maxSizeMb' | 'includeRegex' | 'excludeRegex' | 'bestQualityScore' | 'rssUrl'>,
    rawCandidates: SubscriptionCandidate[],
    seenKeys: Set<string>
  ): EvaluatedSubscriptionCandidate[] {
    const incRe = sub.includeRegex.trim() && !validateSafeRegex(sub.includeRegex) ? new RegExp(sub.includeRegex.trim(), 'i') : null;
    const excRe = sub.excludeRegex.trim() && !validateSafeRegex(sub.excludeRegex) ? new RegExp(sub.excludeRegex.trim(), 'i') : null;
    const fansubs = sub.fansubGroup.split(/[|,，/]+/).map((s) => s.trim().toLowerCase()).filter(Boolean);
    const minBytes = sub.minSizeMb > 0 ? sub.minSizeMb * 1024 * 1024 : 0;
    const maxBytes = sub.maxSizeMb > 0 ? sub.maxSizeMb * 1024 * 1024 : 0;
    const targetResRank = qualityRank(sub.preferredQuality);
    const isRss = Boolean(sub.rssUrl.trim());

    const evaluated: EvaluatedSubscriptionCandidate[] = rawCandidates.map((cand) => {
      const parsed = parseReleaseInfo(cand.title, cand.seeders);
      const seasonNum = parsed.season ?? (sub.season || 1);
      const itemKey = sub.kind === 'movie'
        ? `movie:${sha1(cand.guid || cand.title)}`
        : parsed.episode !== null ? `S${String(seasonNum).padStart(2, '0')}E${String(parsed.episode).padStart(2, '0')}`
          : `item:${sha1(cand.guid || cand.title)}`;
      const alreadyDownloaded = seenKeys.has(itemKey) || seenKeys.has(`guid:${cand.guid}`);

      if (!cand.magnetUrl && !cand.downloadUrl) return { ...cand, parsed, itemKey, matched: false, selected: false, alreadyDownloaded, reason: '缺少下载链接' };
      if (sub.excludeCam && parsed.isCam) return { ...cand, parsed, itemKey, matched: false, selected: false, alreadyDownloaded, reason: '已过滤枪版/抢先版 (CAM/TS)' };
      if (!isRss && sub.minSeeders > 0 && cand.seeders < sub.minSeeders) return { ...cand, parsed, itemKey, matched: false, selected: false, alreadyDownloaded, reason: `做种不足 (${cand.seeders} < ${sub.minSeeders})` };
      if (minBytes > 0 && cand.sizeBytes > 0 && cand.sizeBytes < minBytes) return { ...cand, parsed, itemKey, matched: false, selected: false, alreadyDownloaded, reason: `小于最小体积 (${sub.minSizeMb} MB)` };
      if (maxBytes > 0 && cand.sizeBytes > 0 && cand.sizeBytes > maxBytes) return { ...cand, parsed, itemKey, matched: false, selected: false, alreadyDownloaded, reason: `超过最大体积 (${sub.maxSizeMb} MB)` };
      if (incRe && !incRe.test(cand.title)) return { ...cand, parsed, itemKey, matched: false, selected: false, alreadyDownloaded, reason: '未命中包含正则' };
      if (excRe && excRe.test(cand.title)) return { ...cand, parsed, itemKey, matched: false, selected: false, alreadyDownloaded, reason: '命中排除正则' };
      if (fansubs.length && !fansubs.some((g) => parsed.fansub.toLowerCase().includes(g) || cand.title.toLowerCase().includes(g))) {
        return { ...cand, parsed, itemKey, matched: false, selected: false, alreadyDownloaded, reason: `非指定字幕组 (${sub.fansubGroup})` };
      }

      if (sub.kind !== 'movie') {
        if (sub.season > 0 && parsed.season !== null && parsed.season !== sub.season) {
          return { ...cand, parsed, itemKey, matched: false, selected: false, alreadyDownloaded, reason: `季数不符 (S${parsed.season} ≠ S${sub.season})` };
        }
        if (parsed.episode !== null && parsed.episode < sub.startEpisode) {
          return { ...cand, parsed, itemKey, matched: false, selected: false, alreadyDownloaded, reason: `早于起始集数 (E${parsed.episode} < E${sub.startEpisode})` };
        }
        if (sub.preferredQuality !== 'ANY' && parsed.resolution && RES_SCORE[parsed.resolution] < targetResRank) {
          return { ...cand, parsed, itemKey, matched: false, selected: false, alreadyDownloaded, reason: `画质低于偏好 (${parsed.resolution} < ${sub.preferredQuality})` };
        }
      } else {
        if (sub.preferredQuality !== 'ANY' && !sub.autoUpgrade && parsed.resolution && RES_SCORE[parsed.resolution] < targetResRank) {
          return { ...cand, parsed, itemKey, matched: false, selected: false, alreadyDownloaded, reason: `等待目标画质 (${parsed.resolution} < ${sub.preferredQuality})` };
        }
        if (sub.bestQualityScore > 0 && !sub.autoUpgrade) {
          return { ...cand, parsed, itemKey, matched: false, selected: false, alreadyDownloaded, reason: '已获取目标版本' };
        }
        if (sub.bestQualityScore > 0 && sub.autoUpgrade && parsed.qualityScore <= sub.bestQualityScore + 25) {
          return { ...cand, parsed, itemKey, matched: false, selected: false, alreadyDownloaded, reason: `画质未高于当前版本 (${parsed.qualityScore} ≤ ${sub.bestQualityScore})` };
        }
      }

      const bonus = (sub.preferChineseSub && parsed.hasChineseSub ? 40 : 0)
        + (sub.preferredQuality !== 'ANY' && parsed.resolution === sub.preferredQuality ? 35 : 0);
      parsed.qualityScore += bonus;
      return { ...cand, parsed, itemKey, matched: true, selected: false, alreadyDownloaded, reason: alreadyDownloaded ? '已自动推送过' : '候选命中' };
    });

    // Pick winners: best single release for movie, or best release per episodeKey for anime/tv
    if (sub.kind === 'movie') {
      const winner = evaluated.filter((e) => e.matched && !e.alreadyDownloaded).sort((a, b) => b.parsed.qualityScore - a.parsed.qualityScore || b.seeders - a.seeders)[0];
      if (winner) {
        winner.selected = true;
        winner.reason = sub.bestQualityScore > 0 ? `洗版升级 (评分 ${winner.parsed.qualityScore} > ${sub.bestQualityScore})` : `最佳高清命中 (评分 ${winner.parsed.qualityScore})`;
      }
    } else {
      const byEp = new Map<string, EvaluatedSubscriptionCandidate>();
      for (const e of evaluated) {
        if (!e.matched || e.alreadyDownloaded) continue;
        const cur = byEp.get(e.itemKey);
        if (!cur || e.parsed.qualityScore > cur.parsed.qualityScore || (e.parsed.qualityScore === cur.parsed.qualityScore && e.seeders > cur.seeders)) {
          byEp.set(e.itemKey, e);
        }
      }
      for (const winner of Array.from(byEp.values()).sort((a, b) => (a.parsed.episode ?? 9999) - (b.parsed.episode ?? 9999))) {
        winner.selected = true;
        winner.reason = winner.parsed.episode !== null ? `将自动追更 ${winner.itemKey}` : '将自动推送';
      }
    }

    return evaluated.sort((a, b) => Number(b.selected) - Number(a.selected) || Number(b.matched) - Number(a.matched) || b.parsed.qualityScore - a.parsed.qualityScore);
  }

  async previewSubscription(
    spec: Partial<MediaSubscriptionRecord> & { title: string; subscriptionId?: number }
  ): Promise<{ total: number; matchedCount: number; selectedCount: number; items: EvaluatedSubscriptionCandidate[]; errors: string[] }> {
    const kind: SubscriptionKind = spec.kind || 'anime';
    const norm = {
      kind, title: spec.title.trim(), originalTitle: (spec.originalTitle || '').trim(),
      searchQuery: (spec.searchQuery || '').trim(), year: (spec.year || '').trim(),
      season: spec.season ?? (kind === 'movie' ? 0 : 1), startEpisode: spec.startEpisode ?? 1,
      fansubGroup: spec.fansubGroup || '', rssUrl: spec.rssUrl || '',
      preferredQuality: spec.preferredQuality || '1080P', preferChineseSub: spec.preferChineseSub ?? true,
      excludeCam: spec.excludeCam ?? true, autoUpgrade: spec.autoUpgrade ?? false,
      minSeeders: spec.minSeeders ?? (kind === 'movie' ? 3 : 1),
      minSizeMb: spec.minSizeMb ?? 0, maxSizeMb: spec.maxSizeMb ?? 0,
      includeRegex: spec.includeRegex || '', excludeRegex: spec.excludeRegex || '',
      bestQualityScore: spec.bestQualityScore ?? 0,
    };
    const { candidates, errors } = await this.fetchCandidates(norm);
    const seen = spec.subscriptionId ? this.db.getMediaSubItemKeySet(spec.subscriptionId) : new Set<string>();
    const items = this.evaluateCandidates(norm, candidates, seen);
    return {
      total: items.length,
      matchedCount: items.filter((i) => i.matched).length,
      selectedCount: items.filter((i) => i.selected).length,
      items: items.slice(0, 60),
      errors,
    };
  }

  async runSubscription(subOrId: number | MediaSubscriptionRecord, opts: { maxPushPerTick?: number } = {}): Promise<SubscriptionRunSummary> {
    const sub = typeof subOrId === 'number' ? this.db.getMediaSubscription(subOrId) : subOrId;
    if (!sub) throw new Error('智能订阅不存在');
    const summary: SubscriptionRunSummary = { subscriptionId: sub.id, fetchedCount: 0, matchedCount: 0, pushedCount: 0, skippedCount: 0, upgraded: false, completed: false, errors: [] };
    if (this.runningSubs.has(sub.id)) return summary;
    this.runningSubs.add(sub.id);
    const now = Date.now(), maxPush = opts.maxPushPerTick ?? (sub.kind === 'movie' ? 1 : 4);

    try {
      const { candidates, errors } = await this.fetchCandidates(sub);
      summary.errors.push(...errors);
      summary.fetchedCount = candidates.length;
      const seen = this.db.getMediaSubItemKeySet(sub.id);
      const evaluated = this.evaluateCandidates(sub, candidates, seen);
      summary.matchedCount = evaluated.filter((e) => e.matched).length;
      const winners = evaluated.filter((e) => e.selected).slice(0, maxPush);
      summary.skippedCount = Math.max(0, candidates.length - winners.length);

      // Disk headroom guard: defer non-urgent movie auto-upgrade ("洗版") when storage usage >= 92%
      if (sub.kind === 'movie' && sub.autoUpgrade && sub.bestQualityScore > 0 && winners.length > 0 && this.state) {
        const storage = await this.state.getStorageStats().catch(() => null);
        if (storage && storage.usagePercent >= 92) {
          const reason = '磁盘水位过高，暂缓洗版';
          summary.deferredReason = reason;
          summary.skippedCount = candidates.length;
          const w = winners[0];
          this.db.addMediaSubItemsBatch([{
            subscriptionId: sub.id, itemKey: w.itemKey, title: w.title, episode: w.parsed.episode,
            fansub: w.parsed.fansub, resolution: w.parsed.resolution, qualityScore: w.parsed.qualityScore,
            sizeBytes: w.sizeBytes, seeders: w.seeders, pushed: false, reason, createdAt: now,
          }]);
          this.db.recordMediaSubCheck(sub.id, { checkedAt: now, error: reason, added: 0 });
          return summary;
        }
      }

      const tmdbCandidate: TmdbSearchCandidate | undefined = sub.tmdbId !== null && sub.tmdbId > 0 ? {
        tmdbId: sub.tmdbId, mediaType: sub.mediaType, title: sub.title,
        originalTitle: sub.originalTitle || sub.title, year: sub.year, overview: sub.overview,
        rating: sub.rating, posterUrl: sub.posterUrl, backdropUrl: sub.backdropUrl, isAnime: sub.kind === 'anime',
      } : undefined;

      let nextLastEp = sub.lastEpisode, nextBestScore = sub.bestQualityScore, nextStatus = sub.status;
      const toRecord: Array<Omit<MediaSubscriptionItemRecord, 'id' | 'createdAt'> & { createdAt?: number }> = [];
      const pushedLabels: string[] = [];

      for (const w of winners) {
        try {
          await this.hub.pushDownloadToQbit({
            magnetUrl: w.magnetUrl, downloadUrl: w.downloadUrl, title: w.title,
            sequential: true, bingeMode: sub.bingeMode || w.parsed.isBatch, tmdbCandidate,
          });
          summary.pushedCount++;
          if (w.parsed.episode !== null && w.parsed.episode > nextLastEp) nextLastEp = w.parsed.episode;
          if (sub.kind === 'movie') {
            if (sub.bestQualityScore > 0) summary.upgraded = true;
            if (w.parsed.qualityScore > nextBestScore) nextBestScore = w.parsed.qualityScore;
            const reachedTarget = sub.preferredQuality === 'ANY' || (w.parsed.resolution && RES_SCORE[w.parsed.resolution] >= qualityRank(sub.preferredQuality));
            if (!sub.autoUpgrade || reachedTarget) { nextStatus = 'completed'; summary.completed = true; }
          }
          pushedLabels.push(`${w.parsed.episode !== null ? `[${w.itemKey}] ` : ''}${w.title}`);
          toRecord.push({
            subscriptionId: sub.id, itemKey: w.itemKey, title: w.title, episode: w.parsed.episode,
            fansub: w.parsed.fansub, resolution: w.parsed.resolution, qualityScore: w.parsed.qualityScore,
            sizeBytes: w.sizeBytes, seeders: w.seeders, pushed: true, reason: w.reason, createdAt: now,
          });
        } catch (err) {
          summary.errors.push(`${w.title}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }

      if (toRecord.length) this.db.addMediaSubItemsBatch(toRecord);
      this.db.recordMediaSubCheck(sub.id, {
        checkedAt: now, error: summary.errors.join('; ').slice(0, 300), added: summary.pushedCount,
        lastEpisode: nextLastEp, bestQualityScore: nextBestScore, status: nextStatus,
      });
      if (pushedLabels.length) {
        const tag = sub.kind === 'movie' ? (summary.upgraded ? '电影洗版升级' : '电影高清已出') : '自动追更新集';
        void this.notifier.send({
          event: 'rss_matched', title: `${tag} · ${sub.title}`,
          message: pushedLabels.map((l) => `• ${l}`).join('\n'), torrentName: pushedLabels[0],
        });
      }
      return summary;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.db.recordMediaSubCheck(sub.id, { checkedAt: now, error: msg, added: 0 });
      summary.errors.push(msg);
      return summary;
    } finally { this.runningSubs.delete(sub.id); }
  }

  async runDueSubscriptions(now = Date.now(), forceAllActive = false): Promise<SubscriptionRunSummary[]> {
    if (this.running) return [];
    this.running = true;
    try {
      const due = this.db.listMediaSubscriptions().filter((s) =>
        s.status === 'active' && (forceAllActive || s.lastCheckedAt === null || now - s.lastCheckedAt >= s.intervalMin * 60_000)
      );
      return await Promise.all(due.map((sub) => this.limiter(() => this.runSubscription(sub))));
    } finally { this.running = false; }
  }
}
