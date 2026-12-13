import crypto from 'node:crypto';
import type { AppDatabase, TmdbCacheRecord } from '../db.js';
import {
  createLimiter, readResponseText, safeFetch,
  type BangumiCalendarDay, type BangumiCalendarItem, type BangumiCalendarResponse,
  type MediaCategory, type TmdbSearchCandidate,
} from '../types.js';

export type { BangumiCalendarDay, BangumiCalendarItem, BangumiCalendarResponse, MediaCategory, TmdbSearchCandidate };
export interface TmdbCastMember { id: number; name: string; character: string; profileUrl: string }
export interface TmdbMediaCredits { tmdbId: number; mediaType: 'movie' | 'tv'; genres: string[]; runtimeMin: number; tagline: string; directors: string[]; cast: TmdbCastMember[] }

const DEFAULT_BASE = 'https://api.themoviedb.org/3', IMG = 'https://image.tmdb.org/t/p';
const DEFAULT_BGM_BASE = 'https://api.bgm.tv';
const DEFAULT_ITUNES_BASE = 'https://itunes.apple.com';
const CREDITS_TTL = 7 * 24 * 3600 * 1000, FAIL_COOLDOWN = 5 * 60 * 1000;
const CALENDAR_TTL = 60 * 60 * 1000, ITUNES_TTL = 30 * 60 * 1000, PUBLIC_SEARCH_TTL = 2 * 60 * 1000;
const MAX_JSON_BYTES = 4 * 1024 * 1024;
const WEEKDAY_LABELS: Record<number, string> = { 1: '周一', 2: '周二', 3: '周三', 4: '周四', 5: '周五', 6: '周六', 7: '周日' };
const PUBLIC_UA = 'CloudVideo/5.0 (+https://github.com/cloudvideo)';
const TV_RE = /\b(s\d{1,2}e\d{1,2}|s\d{1,2}|season\s*\d+|complete|ep?\d{2,3})\b/i;
const TV_ZH_RE = /第\s*[0-9一二三四五六七八九十]+\s*[季集话]/i;
const YEAR_RE = /(?:^|[.\s(_[-])((?:19|20)\d{2})(?:$|[.\s)_\]-])/;
const CUT_RE = /\b(s\d{1,2}(?:e\d{1,2})?|season\s*\d+|2160p|1080p|720p|4k|uhd|web-?dl|webrip|blu-?ray|bdrip|remux|hdtv|x264|x265|hevc|h\.?264|h\.?265|10bit|hdr|dv|aac|dts|ddp)\b/i;
const ANIME_RE = /(字幕组|搬运|番剧|新番|动漫|Baha|ANi|LoliHouse|Lilith-Raws|NC-Raws|Sakurato|VCB-Studio)/i;

function getTodayWeekdayUtc8(): number {
  const d = new Date(Date.now() + 8 * 3600_000).getUTCDay();
  return d === 0 ? 7 : d;
}

function normalizeBgmCover(raw: unknown): string {
  const u = typeof raw === 'string' ? raw.trim() : '';
  if (!u) return '';
  return u.replace(/^http:\/\/lain\.bgm\.tv\//i, 'https://lain.bgm.tv/');
}

export function upscaleItunesArtwork(raw: unknown): string {
  const u = typeof raw === 'string' ? raw.trim() : '';
  if (!u) return '';
  return u.replace(/\/\d+x\d+(?:bb)?(?=[.-][^/]+$|$)/i, '/600x900bb');
}

function stableNegId(seed: string, rawNum?: unknown): number {
  const n = Number(rawNum);
  if (Number.isInteger(n) && n > 0) return -n;
  const hash = crypto.createHash('sha1').update(seed).digest().readUInt32BE(0) & 0x7fffffff;
  return -(hash || 1);
}

export function cleanQueryFromTorrentName(rawName: string): { query: string; year?: string; likelyTv: boolean } {
  const base = rawName.replace(/\.[a-z0-9]{2,4}$/i, ''), year = base.match(YEAR_RE)?.[1];
  let cleaned = base.replace(/\[[^\]]*\]/g, ' ').replace(/[._]+/g, ' ').replace(/\s+/g, ' ').trim();
  const cut = cleaned.match(CUT_RE);
  if (cut?.index && cut.index > 2) cleaned = cleaned.slice(0, cut.index).trim();
  if (year) cleaned = cleaned.replaceAll(`(${year})`, '').replaceAll(year, '').replace(/\s+/g, ' ').trim();
  cleaned = cleaned.replace(/[-(\[]+$/, '').trim();
  return { query: cleaned.length >= 2 ? cleaned : base, year, likelyTv: TV_RE.test(base) || TV_ZH_RE.test(base) };
}

export function classifyMediaCategory(input: { tmdb?: { mediaType?: string; isAnime?: boolean } | null; rawName: string; videoCount: number }): MediaCategory {
  if (input.tmdb?.isAnime) return 'anime';
  if (input.tmdb?.mediaType === 'tv' || input.tmdb?.mediaType === 'movie') return input.tmdb.mediaType;
  if (/^\[[^\]]{2,24}\]/.test(input.rawName) || ANIME_RE.test(input.rawName) || /第\s*\d+\s*话/.test(input.rawName)) return 'anime';
  return cleanQueryFromTorrentName(input.rawName).likelyTv || input.videoCount > 1 ? 'tv' : 'movie';
}

export class TmdbService {
  private inflight = new Set<string>();
  private failedUntil = new Map<string, number>();
  private creditsInflight = new Map<string, Promise<TmdbMediaCredits | null>>();
  private bilingualCache = new Map<string, { ts: number; data: TmdbSearchCandidate[] }>();
  private discoverCache = new Map<string, { ts: number; data: TmdbSearchCandidate[] }>();
  private calendarCache = new Map<string, { ts: number; days: Array<{ weekday: number; items: BangumiCalendarItem[] }> }>();
  private calendarInflight = new Map<string, Promise<{ days: Array<{ weekday: number; items: BangumiCalendarItem[] }>; updatedAt: number; error?: string }>>();
  private itunesCache = new Map<string, { ts: number; data: TmdbSearchCandidate[] }>();
  private publicSearchCache = new Map<string, { ts: number; data: TmdbSearchCandidate[] }>();
  private limiter = createLimiter(2);
  private apiBaseOverride?: string;
  constructor(private db: AppDatabase, apiBase?: string) { this.apiBaseOverride = apiBase?.replace(/\/+$/, ''); }
  private get apiBase() { return (this.apiBaseOverride || process.env.TMDB_API_BASE || DEFAULT_BASE).replace(/\/+$/, ''); }
  private get bgmBase() { return (process.env.BGM_API_BASE || DEFAULT_BGM_BASE).replace(/\/+$/, ''); }
  private get itunesBase() { return (process.env.ITUNES_API_BASE || DEFAULT_ITUNES_BASE).replace(/\/+$/, ''); }

  private async fetchSafeJson(url: string, headers: Record<string, string> = {}, timeoutMs = 10_000): Promise<any> {
    const res = await safeFetch(url, { timeoutMs, headers: { Accept: 'application/json', 'User-Agent': PUBLIC_UA, ...headers } });
    if (!res.ok) { await res.body?.cancel().catch(() => {}); throw new Error(`HTTP ${res.status}`); }
    const txt = await readResponseText(res, MAX_JSON_BYTES);
    return JSON.parse(txt);
  }

  private async tmdbGet(apiKey: string, endpoint: string, params: Record<string, string>): Promise<any> {
    const trimmed = apiKey.trim(), url = new URL(`${this.apiBase}${endpoint}`), headers: Record<string, string> = { Accept: 'application/json' };
    if (trimmed.length > 45 || trimmed.includes('.')) headers.Authorization = `Bearer ${trimmed}`;
    else url.searchParams.set('api_key', trimmed);
    for (const [k, v] of Object.entries(params)) if (v) url.searchParams.set(k, v);
    try { return await this.fetchSafeJson(url.toString(), headers, 8000); }
    catch (err) { throw new Error(`TMDB API error (${err instanceof Error ? err.message : String(err)})`); }
  }

  private mapCandidate(it: any, fb?: 'movie' | 'tv'): TmdbSearchCandidate | null {
    const mediaType = (it.media_type || fb) as 'movie' | 'tv', title = it.title || it.name || '';
    if ((mediaType !== 'movie' && mediaType !== 'tv') || !title) return null;
    const genres: number[] = Array.isArray(it.genre_ids) ? it.genre_ids.map(Number).filter(Number.isFinite) : [];
    return {
      tmdbId: Number(it.id), mediaType, title, originalTitle: it.original_title || it.original_name || title,
      year: String(it.release_date || it.first_air_date || '').slice(0, 4), overview: String(it.overview || ''),
      rating: Number(Number(it.vote_average || 0).toFixed(1)), isAnime: genres.includes(16), source: 'tmdb',
      posterUrl: it.poster_path ? `${IMG}/w500${it.poster_path}` : '', backdropUrl: it.backdrop_path ? `${IMG}/w780${it.backdrop_path}` : '',
    };
  }

  private toRec(hash: string, c: TmdbSearchCandidate | null): TmdbCacheRecord {
    const base = { torrentHash: hash, tmdbId: null, mediaType: '', title: '', originalTitle: '', year: '', overview: '', rating: 0, posterUrl: '', backdropUrl: '', isAnime: false, fetchedAt: Date.now() };
    return c ? { ...base, ...c, isAnime: Boolean(c.isAnime) } : base;
  }

  async searchCandidates(query: string, year?: string): Promise<TmdbSearchCandidate[]> {
    const apiKey = this.db.getSettings().tmdbApiKey.trim(), q = query.trim(), y = year?.trim();
    if (!apiKey || !q) return [];
    if (y && /^\d{4}$/.test(y)) {
      const [mRes, tRes] = await Promise.all([
        this.tmdbGet(apiKey, '/search/movie', { query: q, language: 'zh-CN', include_adult: 'false', year: y }).catch(() => null),
        this.tmdbGet(apiKey, '/search/tv', { query: q, language: 'zh-CN', include_adult: 'false', first_air_date_year: y }).catch(() => null),
      ]);
      const combined = [...(mRes?.results || []).map((r: any) => this.mapCandidate(r, 'movie')), ...(tRes?.results || []).map((r: any) => this.mapCandidate(r, 'tv'))].filter((x): x is TmdbSearchCandidate => Boolean(x));
      if (combined.length) return combined.slice(0, 10);
    }
    const data = await this.tmdbGet(apiKey, '/search/multi', { query: q, language: 'zh-CN', include_adult: 'false' });
    return (Array.isArray(data?.results) ? data.results : []).map((r: any) => this.mapCandidate(r))
      .filter((c: TmdbSearchCandidate | null): c is TmdbSearchCandidate => Boolean(c) && (!y || !c!.year || c!.year === y)).slice(0, 10);
  }

  async resolveBilingualSuggestions(query: string): Promise<TmdbSearchCandidate[]> {
    const apiKey = this.db.getSettings().tmdbApiKey.trim(), q = query.trim();
    if (!apiKey || !q) return [];
    const key = `${apiKey.slice(-6)}:${q.toLowerCase()}`, hit = this.bilingualCache.get(key);
    if (hit && Date.now() - hit.ts < 60_000) return hit.data;
    const [zh, en] = await Promise.all(['zh-CN', 'en-US'].map((language) => this.tmdbGet(apiKey, '/search/multi', { query: q, language, include_adult: 'false' }).catch(() => ({ results: [] }))));
    const enById = new Map<string, string>();
    for (const r of Array.isArray(en?.results) ? en.results : []) if ((r.media_type === 'movie' || r.media_type === 'tv') && (r.title || r.name)) enById.set(`${r.media_type}:${r.id}`, String(r.title || r.name).trim());
    const merged: TmdbSearchCandidate[] = [];
    for (const r of Array.isArray(zh?.results) ? zh.results : []) {
      const c = this.mapCandidate(r);
      if (!c) continue;
      c.englishTitle = enById.get(`${c.mediaType}:${c.tmdbId}`) || c.originalTitle;
      merged.push(c); if (merged.length >= 6) break;
    }
    if (this.bilingualCache.size >= 100) { const old = this.bilingualCache.keys().next().value; if (old) this.bilingualCache.delete(old); }
    this.bilingualCache.set(key, { ts: Date.now(), data: merged });
    return merged;
  }

  async getMediaDetailsAndCredits(mediaType: 'movie' | 'tv', tmdbId: number): Promise<TmdbMediaCredits | null> {
    const cached = this.db.getTmdbCreditsCache(mediaType, tmdbId);
    if (cached && Date.now() - cached.fetchedAt < CREDITS_TTL) { try { return JSON.parse(cached.payloadJson); } catch { /* refetch */ } }
    const apiKey = this.db.getSettings().tmdbApiKey.trim();
    if (!apiKey) return null;
    const key = `${mediaType}:${tmdbId}`, existing = this.creditsInflight.get(key);
    if (existing) return existing;
    const job = this.limiter(async () => {
      const data = await this.tmdbGet(apiKey, `/${mediaType}/${tmdbId}`, { language: 'zh-CN', append_to_response: 'credits' });
      const result: TmdbMediaCredits = {
        tmdbId, mediaType, tagline: String(data?.tagline || ''),
        genres: (Array.isArray(data?.genres) ? data.genres : []).map((g: any) => String(g?.name || '')).filter(Boolean).slice(0, 5),
        runtimeMin: typeof data?.runtime === 'number' && data.runtime > 0 ? data.runtime : typeof data?.episode_run_time?.[0] === 'number' ? data.episode_run_time[0] : 0,
        directors: Array.from(new Set<string>([...(data?.created_by || []).map((c: any) => c?.name), ...(data?.credits?.crew || []).filter((c: any) => c?.job === 'Director').map((c: any) => c?.name)].filter(Boolean).map(String))).slice(0, 3),
        cast: (Array.isArray(data?.credits?.cast) ? data.credits.cast : []).slice(0, 10)
          .map((m: any) => ({ id: Number(m.id || 0), name: String(m.name || ''), character: String(m.character || ''), profileUrl: m.profile_path ? `${IMG}/w185${m.profile_path}` : '' })).filter((c: TmdbCastMember) => c.name),
      };
      this.db.upsertTmdbCreditsCache(mediaType, tmdbId, JSON.stringify(result));
      return result;
    }).finally(() => this.creditsInflight.delete(key));
    this.creditsInflight.set(key, job);
    return job;
  }

  private markFailed(hash: string): void {
    if (this.failedUntil.size >= 500) { const o = this.failedUntil.keys().next().value; if (o) this.failedUntil.delete(o); }
    this.failedUntil.set(hash, Date.now() + FAIL_COOLDOWN);
  }

  scheduleAutoMatch(torrentHash: string, rawName: string, videoCount: number): void {
    if (!this.db.getSettings().tmdbApiKey.trim()) return;
    const hash = torrentHash.toLowerCase(), cached = this.db.getTmdbCache(hash);
    if (cached && (cached.tmdbId !== null || Date.now() - cached.fetchedAt < 24 * 3600 * 1000)) return;
    if (this.inflight.has(hash) || (this.failedUntil.get(hash) ?? 0) > Date.now()) return;
    this.inflight.add(hash);
    void this.limiter(() => this.matchAndCache(hash, rawName, videoCount > 1))
      .then((rec) => { if (!rec) this.markFailed(hash); else this.failedUntil.delete(hash); })
      .catch(() => this.markFailed(hash)).finally(() => this.inflight.delete(hash));
  }

  async matchAndCache(torrentHash: string, rawName: string, multiEpisode: boolean): Promise<TmdbCacheRecord | null> {
    const apiKey = this.db.getSettings().tmdbApiKey.trim();
    if (!apiKey) return null;
    const hash = torrentHash.toLowerCase(), { query, year, likelyTv } = cleanQueryFromTorrentName(rawName), preferTv = likelyTv || multiEpisode;
    let best: TmdbSearchCandidate | null = null;
    try {
      const params: Record<string, string> = { query, language: 'zh-CN', include_adult: 'false', ...(year ? { [preferTv ? 'first_air_date_year' : 'year']: year } : {}) };
      const primary = await this.tmdbGet(apiKey, preferTv ? '/search/tv' : '/search/movie', params);
      if (Array.isArray(primary?.results) && primary.results[0]) best = this.mapCandidate(primary.results[0], preferTv ? 'tv' : 'movie');
      if (!best) best = (await this.searchCandidates(query))[0] ?? null;
    } catch { return null; }
    const rec = this.toRec(hash, best);
    this.db.upsertTmdbCache(rec);
    return rec;
  }

  async discoverMedia(category: 'trending' | 'movie' | 'tv' | 'anime' | 'upcoming'): Promise<TmdbSearchCandidate[]> {
    const apiKey = this.db.getSettings().tmdbApiKey.trim();
    if (!apiKey) return [];
    const cacheKey = `${apiKey.slice(-6)}:${category}`, hit = this.discoverCache.get(cacheKey);
    if (hit && Date.now() - hit.ts < 15 * 60_000) return hit.data;
    let endpoint = '/trending/all/week', params: Record<string, string> = { language: 'zh-CN' }, fb: 'movie' | 'tv' | undefined;
    if (category === 'movie') { endpoint = '/movie/popular'; fb = 'movie'; }
    else if (category === 'upcoming') { endpoint = '/movie/upcoming'; fb = 'movie'; }
    else if (category === 'tv') { endpoint = '/tv/popular'; fb = 'tv'; }
    else if (category === 'anime') {
      endpoint = '/discover/tv'; fb = 'tv';
      params = { language: 'zh-CN', with_genres: '16', with_original_language: 'ja', sort_by: 'popularity.desc', 'vote_count.gte': '20' };
    }
    const [zh, en] = await Promise.all([
      this.tmdbGet(apiKey, endpoint, params),
      this.tmdbGet(apiKey, endpoint, { ...params, language: 'en-US' }).catch(() => ({ results: [] })),
    ]);
    const enById = new Map<string, string>();
    for (const r of Array.isArray(en?.results) ? en.results : []) {
      const mt = (r.media_type || fb) as string;
      if ((mt === 'movie' || mt === 'tv') && (r.title || r.name)) enById.set(`${mt}:${r.id}`, String(r.title || r.name).trim());
    }
    const items: TmdbSearchCandidate[] = [];
    for (const r of Array.isArray(zh?.results) ? zh.results : []) {
      const c = this.mapCandidate(r, fb);
      if (!c) continue;
      if (category === 'anime') c.isAnime = true;
      c.englishTitle = enById.get(`${c.mediaType}:${c.tmdbId}`) || c.originalTitle;
      items.push(c);
      if (items.length >= 18) break;
    }
    this.discoverCache.set(cacheKey, { ts: Date.now(), data: items });
    return items;
  }

  private formatCalendarResponse(
    rawDays: Array<{ weekday: number; items: BangumiCalendarItem[] }>,
    updatedAt: number,
    error?: string
  ): BangumiCalendarResponse {
    const todayWeekday = getTodayWeekdayUtc8();
    const byDay = new Map<number, BangumiCalendarItem[]>(rawDays.map((d) => [d.weekday, d.items]));
    const days: BangumiCalendarDay[] = [1, 2, 3, 4, 5, 6, 7].map((w) => ({
      weekday: w,
      weekdayLabel: WEEKDAY_LABELS[w] || `周${w}`,
      isToday: w === todayWeekday,
      items: byDay.get(w) || [],
    }));
    return error ? { source: 'bangumi', todayWeekday, updatedAt, days, error } : { source: 'bangumi', todayWeekday, updatedAt, days };
  }

  async getBangumiCalendar(): Promise<BangumiCalendarResponse> {
    const base = this.bgmBase, hit = this.calendarCache.get(base);
    if (hit && Date.now() - hit.ts < CALENDAR_TTL) return this.formatCalendarResponse(hit.days, hit.ts);
    const existing = this.calendarInflight.get(base);
    if (existing) { const r = await existing; return this.formatCalendarResponse(r.days, r.updatedAt, r.error); }

    const job = (async () => {
      try {
        const raw = await this.fetchSafeJson(`${base}/calendar`, {}, 10_000);
        const rawList = Array.isArray(raw) ? raw : [];
        const dayMap = new Map<number, BangumiCalendarItem[]>();
        for (const group of rawList) {
          const w = Number(group?.weekday?.id || 0);
          if (w < 1 || w > 7) continue;
          const items: BangumiCalendarItem[] = [];
          for (const it of Array.isArray(group?.items) ? group.items : []) {
            const bangumiId = Number(it?.id || 0);
            const nameCn = String(it?.name_cn || '').trim();
            const nameJa = String(it?.name || '').trim();
            const title = nameCn || nameJa;
            if (!title) continue;
            const posterUrl = normalizeBgmCover(it?.images?.large || it?.images?.common || it?.images?.medium || '');
            const rating = Number(Number(it?.rating?.score || 0).toFixed(1));
            const summary = String(it?.summary || '').trim();
            items.push({
              bangumiId, title, originalTitle: nameJa || title, posterUrl, backdropUrl: posterUrl, rating,
              airDate: String(it?.air_date || '').trim(), weekday: w, summary, overview: summary,
            });
          }
          items.sort((a, b) => b.rating - a.rating || a.bangumiId - b.bangumiId);
          dayMap.set(w, items);
        }
        const days = [1, 2, 3, 4, 5, 6, 7].map((w) => ({ weekday: w, items: dayMap.get(w) || [] }));
        const ts = Date.now();
        this.calendarCache.set(base, { ts, days });
        return { days, updatedAt: ts };
      } catch (err) {
        if (hit) return { days: hit.days, updatedAt: hit.ts };
        return { days: [], updatedAt: Date.now(), error: err instanceof Error ? err.message : 'Bangumi 放送表拉取失败' };
      }
    })().finally(() => this.calendarInflight.delete(base));
    this.calendarInflight.set(base, job);
    const r = await job;
    return this.formatCalendarResponse(r.days, r.updatedAt, r.error);
  }

  getCachedBangumiCalendarItems(): BangumiCalendarItem[] {
    const hit = this.calendarCache.get(this.bgmBase);
    if (!hit) return [];
    const out: BangumiCalendarItem[] = [];
    for (const d of hit.days) out.push(...d.items);
    return out;
  }

  private mapBangumiToCandidate(it: BangumiCalendarItem): TmdbSearchCandidate {
    return {
      tmdbId: stableNegId(`bgm:${it.bangumiId || it.title}`, it.bangumiId),
      bangumiId: it.bangumiId,
      source: 'bangumi',
      mediaType: 'tv',
      isAnime: true,
      title: it.title,
      originalTitle: it.originalTitle,
      englishTitle: it.originalTitle,
      year: it.airDate.slice(0, 4),
      overview: it.summary,
      rating: it.rating,
      posterUrl: it.posterUrl,
      backdropUrl: it.posterUrl,
      airDate: it.airDate,
    };
  }

  private async fetchItunesTopMovies(): Promise<TmdbSearchCandidate[]> {
    const base = this.itunesBase, hit = this.itunesCache.get(base);
    if (hit && Date.now() - hit.ts < ITUNES_TTL) return hit.data;
    try {
      const data = await this.fetchSafeJson(`${base}/cn/rss/topmovies/limit=24/json`, {}, 10_000);
      const entries = Array.isArray(data?.feed?.entry) ? data.feed.entry : [];
      const items: TmdbSearchCandidate[] = [];
      for (const e of entries) {
        const title = String(e?.['im:name']?.label || '').trim();
        if (!title) continue;
        const imgs = Array.isArray(e?.['im:image']) ? e['im:image'] : [];
        const rawCover = imgs.length ? imgs[imgs.length - 1]?.label : '';
        const posterUrl = upscaleItunesArtwork(rawCover);
        const rawId = e?.id?.attributes?.['im:id'] || String(e?.id?.label || '').match(/\/id(\d+)/i)?.[1];
        const year = String(e?.['im:releaseDate']?.label || '').slice(0, 4);
        const genre = String(e?.category?.attributes?.label || '');
        items.push({
          tmdbId: stableNegId(`itunes:${rawId || title}`, rawId),
          source: 'itunes',
          mediaType: 'movie',
          isAnime: /动画|anime|animation/i.test(genre),
          title,
          originalTitle: title,
          year,
          overview: String(e?.summary?.label || '').trim(),
          rating: 0,
          posterUrl,
          backdropUrl: posterUrl,
        });
      }
      if (items.length) this.itunesCache.set(base, { ts: Date.now(), data: items });
      return items;
    } catch {
      return hit?.data || [];
    }
  }

  async discoverPublicMedia(category: 'trending' | 'movie' | 'tv' | 'anime' | 'upcoming'): Promise<TmdbSearchCandidate[]> {
    const loadAnime = async (): Promise<TmdbSearchCandidate[]> => {
      const cal = await this.getBangumiCalendar();
      const dedup = new Map<number, BangumiCalendarItem>();
      for (const d of cal.days) {
        for (const it of d.items) {
          const ex = dedup.get(it.bangumiId);
          if (!ex || it.rating > ex.rating) dedup.set(it.bangumiId, it);
        }
      }
      return Array.from(dedup.values())
        .sort((a, b) => b.rating - a.rating || a.bangumiId - b.bangumiId)
        .slice(0, 24)
        .map((it) => this.mapBangumiToCandidate(it));
    };

    if (category === 'anime' || category === 'tv') return loadAnime();
    if (category === 'movie') return (await this.fetchItunesTopMovies()).slice(0, 24);
    if (category === 'upcoming') {
      return [...(await this.fetchItunesTopMovies())]
        .sort((a, b) => (Number(b.year) || 0) - (Number(a.year) || 0))
        .slice(0, 24);
    }
    // trending: interleave live seasonal anime + Apple iTunes top movies
    const [anime, movies] = await Promise.all([loadAnime(), this.fetchItunesTopMovies()]);
    const out: TmdbSearchCandidate[] = [];
    const maxLen = Math.max(anime.length, movies.length);
    for (let i = 0; i < maxLen && out.length < 24; i++) {
      if (i < movies.length) out.push(movies[i]);
      if (out.length < 24 && i < anime.length) out.push(anime[i]);
    }
    return out;
  }

  async searchPublicMedia(query: string): Promise<TmdbSearchCandidate[]> {
    const q = query.trim();
    if (!q) return [];
    const key = `${this.bgmBase}|${this.itunesBase}|${q.toLowerCase()}`, hit = this.publicSearchCache.get(key);
    if (hit && Date.now() - hit.ts < PUBLIC_SEARCH_TTL) return hit.data;

    const bgmTask = async (): Promise<TmdbSearchCandidate[]> => {
      const data = await this.fetchSafeJson(`${this.bgmBase}/search/subject/${encodeURIComponent(q)}?type=2&responseGroup=small&max_results=10`, {}, 8000);
      const list = Array.isArray(data?.list) ? data.list : [];
      return list.map((it: any): TmdbSearchCandidate | null => {
        const title = String(it?.name_cn || it?.name || '').trim();
        if (!title) return null;
        const bangumiId = Number(it?.id || 0);
        const posterUrl = normalizeBgmCover(it?.images?.large || it?.images?.common || it?.images?.medium || '');
        return {
          tmdbId: stableNegId(`bgm:${bangumiId || title}`, bangumiId),
          bangumiId,
          source: 'bangumi',
          mediaType: 'tv',
          isAnime: true,
          title,
          originalTitle: String(it?.name || title).trim(),
          englishTitle: String(it?.name || title).trim(),
          year: String(it?.air_date || '').slice(0, 4),
          overview: String(it?.summary || '').trim(),
          rating: Number(Number(it?.rating?.score || 0).toFixed(1)),
          posterUrl,
          backdropUrl: posterUrl,
        };
      }).filter((x: TmdbSearchCandidate | null): x is TmdbSearchCandidate => Boolean(x));
    };

    const itunesTask = async (): Promise<TmdbSearchCandidate[]> => {
      const data = await this.fetchSafeJson(`${this.itunesBase}/search?term=${encodeURIComponent(q)}&media=movie&country=cn&lang=zh_cn&limit=10`, {}, 8000);
      const list = Array.isArray(data?.results) ? data.results : [];
      return list.map((r: any): TmdbSearchCandidate | null => {
        const title = String(r?.trackName || r?.trackCensoredName || '').trim();
        if (!title) return null;
        const posterUrl = upscaleItunesArtwork(r?.artworkUrl100 || r?.artworkUrl60 || '');
        return {
          tmdbId: stableNegId(`itunes:${r?.trackId || title}`, r?.trackId),
          source: 'itunes',
          mediaType: 'movie',
          isAnime: /动画|anime|animation/i.test(String(r?.primaryGenreName || '')),
          title,
          originalTitle: String(r?.trackCensoredName || title).trim(),
          year: String(r?.releaseDate || '').slice(0, 4),
          overview: String(r?.longDescription || r?.shortDescription || '').trim(),
          rating: 0,
          posterUrl,
          backdropUrl: posterUrl,
        };
      }).filter((x: TmdbSearchCandidate | null): x is TmdbSearchCandidate => Boolean(x));
    };

    const [bgmRes, itunesRes] = await Promise.allSettled([bgmTask(), itunesTask()]);
    const bgm = bgmRes.status === 'fulfilled' ? bgmRes.value : [];
    const itunes = itunesRes.status === 'fulfilled' ? itunesRes.value : [];
    const seen = new Set<string>(), merged: TmdbSearchCandidate[] = [];
    const maxLen = Math.max(bgm.length, itunes.length);
    for (let i = 0; i < maxLen && merged.length < 20; i++) {
      for (const cand of [bgm[i], itunes[i]]) {
        if (!cand) continue;
        const k = `${cand.mediaType}:${cand.title.toLowerCase()}`;
        if (seen.has(k)) continue;
        seen.add(k);
        merged.push(cand);
      }
    }
    if (this.publicSearchCache.size >= 100) { const old = this.publicSearchCache.keys().next().value; if (old) this.publicSearchCache.delete(old); }
    this.publicSearchCache.set(key, { ts: Date.now(), data: merged });
    return merged;
  }

  bindManualMatch(torrentHash: string, candidate: TmdbSearchCandidate): TmdbCacheRecord {
    const rec = this.toRec(torrentHash.toLowerCase(), candidate);
    this.db.upsertTmdbCache(rec);
    return rec;
  }
}
