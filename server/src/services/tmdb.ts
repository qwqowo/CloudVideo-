import type { AppDatabase, TmdbCacheRecord } from '../db.js';
import { createLimiter, type MediaCategory, type TmdbSearchCandidate } from '../types.js';

export type { MediaCategory, TmdbSearchCandidate };
export interface TmdbCastMember { id: number; name: string; character: string; profileUrl: string }
export interface TmdbMediaCredits { tmdbId: number; mediaType: 'movie' | 'tv'; genres: string[]; runtimeMin: number; tagline: string; directors: string[]; cast: TmdbCastMember[] }

const DEFAULT_BASE = 'https://api.themoviedb.org/3', IMG = 'https://image.tmdb.org/t/p';
const CREDITS_TTL = 7 * 24 * 3600 * 1000, FAIL_COOLDOWN = 5 * 60 * 1000;
const TV_RE = /\b(s\d{1,2}e\d{1,2}|s\d{1,2}|season\s*\d+|complete|ep?\d{2,3})\b/i;
const TV_ZH_RE = /第\s*[0-9一二三四五六七八九十]+\s*[季集话]/i;
const YEAR_RE = /(?:^|[.\s(_[-])((?:19|20)\d{2})(?:$|[.\s)_\]-])/;
const CUT_RE = /\b(s\d{1,2}(?:e\d{1,2})?|season\s*\d+|2160p|1080p|720p|4k|uhd|web-?dl|webrip|blu-?ray|bdrip|remux|hdtv|x264|x265|hevc|h\.?264|h\.?265|10bit|hdr|dv|aac|dts|ddp)\b/i;
const ANIME_RE = /(字幕组|搬运|番剧|新番|动漫|Baha|ANi|LoliHouse|Lilith-Raws|NC-Raws|Sakurato|VCB-Studio)/i;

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
  private limiter = createLimiter(2);
  private apiBaseOverride?: string;
  constructor(private db: AppDatabase, apiBase?: string) { this.apiBaseOverride = apiBase?.replace(/\/+$/, ''); }
  private get apiBase() { return (this.apiBaseOverride || process.env.TMDB_API_BASE || DEFAULT_BASE).replace(/\/+$/, ''); }

  private async tmdbGet(apiKey: string, endpoint: string, params: Record<string, string>): Promise<any> {
    const trimmed = apiKey.trim(), url = new URL(`${this.apiBase}${endpoint}`), headers: Record<string, string> = { Accept: 'application/json' };
    if (trimmed.length > 45 || trimmed.includes('.')) headers.Authorization = `Bearer ${trimmed}`;
    else url.searchParams.set('api_key', trimmed);
    for (const [k, v] of Object.entries(params)) if (v) url.searchParams.set(k, v);
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(8000) });
    if (!res.ok) { await res.body?.cancel().catch(() => {}); throw new Error(`TMDB API error (${res.status})`); }
    return res.json();
  }

  private mapCandidate(it: any, fb?: 'movie' | 'tv'): TmdbSearchCandidate | null {
    const mediaType = (it.media_type || fb) as 'movie' | 'tv', title = it.title || it.name || '';
    if ((mediaType !== 'movie' && mediaType !== 'tv') || !title) return null;
    const genres: number[] = Array.isArray(it.genre_ids) ? it.genre_ids.map(Number).filter(Number.isFinite) : [];
    return {
      tmdbId: Number(it.id), mediaType, title, originalTitle: it.original_title || it.original_name || title,
      year: String(it.release_date || it.first_air_date || '').slice(0, 4), overview: String(it.overview || ''),
      rating: Number(Number(it.vote_average || 0).toFixed(1)), isAnime: genres.includes(16),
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

  bindManualMatch(torrentHash: string, candidate: TmdbSearchCandidate): TmdbCacheRecord {
    const rec = this.toRec(torrentHash.toLowerCase(), candidate);
    this.db.upsertTmdbCache(rec);
    return rec;
  }
}
