import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync, type StatementSync, type SQLInputValue } from 'node:sqlite';
import type { AppConfig } from './config.js';
import type {
  AppSettings, CleanupLogRecord, CustomSubtitleRecord, MediaItemRecord, MediaSubscriptionFeedItem,
  MediaSubscriptionItemRecord, MediaSubscriptionRecord, PersonalStatsSummary, QualityProfile,
  RssSeenItemRecord, RssSubscriptionRecord, SpeedTestRecord, TmdbCacheRecord, TorrentPolicyRecord,
  TorznabIndexerRecord, WatchHistoryRecord,
} from './types.js';

export type {
  AppSettings, CleanupLogRecord, CustomSubtitleRecord, MediaItemRecord, MediaSubscriptionFeedItem,
  MediaSubscriptionItemRecord, MediaSubscriptionRecord, PersonalStatsSummary, QualityProfile,
  RssSeenItemRecord, RssSubscriptionRecord, SpeedTestRecord, TmdbCacheRecord, TorrentPolicyRecord,
  TorznabIndexerRecord, WatchHistoryRecord,
} from './types.js';

type Row = Record<string, unknown>;
const SETTINGS_KEYS: Array<keyof AppSettings> = [
  'storageLimitGb', 'autoDeleteDelayHours', 'watchedThreshold', 'uploadLimitKbps', 'autoCleanupEnabled',
  'stopSeedingOnComplete', 'bingePreloadCount', 'tmdbApiKey', 'proxyEnabled', 'proxyType', 'proxyHost',
  'proxyPort', 'proxyUsername', 'proxyPassword', 'telegramBotToken', 'telegramChatId', 'webhookUrl',
  'prowlarrUrl', 'prowlarrApiKey', 'assrtToken', 'subdlApiKey', 'openSubtitlesApiKey', 'openSubtitlesUsername', 'openSubtitlesPassword',
];
const BOOLS = new Set(['pinned', 'removed_file', 'binge_mode', 'initialized', 'completed_notified', 'is_anime', 'completed', 'enabled', 'sequential', 'matched', 'pushed', 'prefer_chinese_sub', 'exclude_cam', 'auto_upgrade']);
const NULL_NUMS = new Set(['watched_at', 'delete_after_at', 'last_played_at', 'deleted_at', 'tmdb_id', 'last_checked_at', 'episode']);
const snake = (k: string) => k.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

function hydrate<T>(row: Row): T {
  const out: Row = {};
  for (const [k, v] of Object.entries(row)) {
    const ck = k.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());
    out[ck] = BOOLS.has(k) ? Boolean(v) : NULL_NUMS.has(k) ? (v == null ? null : Number(v)) : (v ?? '');
  }
  return out as T;
}

const SCHEMA_SQL = `
PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON; PRAGMA temp_store=MEMORY; PRAGMA cache_size=-16000; PRAGMA mmap_size=67108864;
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS media_items (torrent_hash TEXT NOT NULL, file_index INTEGER NOT NULL, relative_path TEXT NOT NULL DEFAULT '', size_bytes INTEGER NOT NULL DEFAULT 0, duration_sec REAL NOT NULL DEFAULT 0, position_sec REAL NOT NULL DEFAULT 0, progress REAL NOT NULL DEFAULT 0, watched_at INTEGER, delete_after_at INTEGER, last_played_at INTEGER, pinned INTEGER NOT NULL DEFAULT 0, removed_file INTEGER NOT NULL DEFAULT 0, deleted_at INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (torrent_hash, file_index));
CREATE TABLE IF NOT EXISTS torrent_policies (torrent_hash TEXT PRIMARY KEY, binge_mode INTEGER NOT NULL DEFAULT 0, binge_window INTEGER NOT NULL DEFAULT 2, initialized INTEGER NOT NULL DEFAULT 0, completed_notified INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS cleanup_logs (id INTEGER PRIMARY KEY AUTOINCREMENT, created_at INTEGER NOT NULL, torrent_hash TEXT NOT NULL, relative_path TEXT NOT NULL, reason TEXT NOT NULL, freed_bytes INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS tmdb_cache (torrent_hash TEXT PRIMARY KEY, tmdb_id INTEGER, media_type TEXT NOT NULL DEFAULT '', title TEXT NOT NULL DEFAULT '', original_title TEXT NOT NULL DEFAULT '', year TEXT NOT NULL DEFAULT '', overview TEXT NOT NULL DEFAULT '', rating REAL NOT NULL DEFAULT 0, poster_url TEXT NOT NULL DEFAULT '', backdrop_url TEXT NOT NULL DEFAULT '', is_anime INTEGER NOT NULL DEFAULT 0, fetched_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS custom_subtitles (id INTEGER PRIMARY KEY AUTOINCREMENT, torrent_hash TEXT NOT NULL, file_index INTEGER NOT NULL, title TEXT NOT NULL, file_path TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS speed_tests (id INTEGER PRIMARY KEY AUTOINCREMENT, created_at INTEGER NOT NULL, ping_ms REAL NOT NULL, single_thread_mbps REAL NOT NULL, multi_thread_mbps REAL NOT NULL, rating TEXT NOT NULL, note TEXT NOT NULL DEFAULT '');
CREATE TABLE IF NOT EXISTS torznab_indexers (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, url TEXT NOT NULL, api_key TEXT NOT NULL DEFAULT '', enabled INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS rss_subscriptions (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, feed_url TEXT NOT NULL, include_regex TEXT NOT NULL DEFAULT '', exclude_regex TEXT NOT NULL DEFAULT '', min_size_mb INTEGER NOT NULL DEFAULT 0, max_size_mb INTEGER NOT NULL DEFAULT 0, interval_min INTEGER NOT NULL DEFAULT 30, sequential INTEGER NOT NULL DEFAULT 1, binge_mode INTEGER NOT NULL DEFAULT 0, enabled INTEGER NOT NULL DEFAULT 1, last_checked_at INTEGER, last_error TEXT NOT NULL DEFAULT '', matched_count INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS rss_seen_items (subscription_id INTEGER NOT NULL, item_guid TEXT NOT NULL, title TEXT NOT NULL, download_url TEXT NOT NULL DEFAULT '', size_bytes INTEGER NOT NULL DEFAULT 0, matched INTEGER NOT NULL DEFAULT 0, pushed INTEGER NOT NULL DEFAULT 0, reason TEXT NOT NULL DEFAULT '', seen_at INTEGER NOT NULL, PRIMARY KEY (subscription_id, item_guid), FOREIGN KEY (subscription_id) REFERENCES rss_subscriptions(id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS tmdb_credits_cache (media_type TEXT NOT NULL, tmdb_id INTEGER NOT NULL, payload_json TEXT NOT NULL, fetched_at INTEGER NOT NULL, PRIMARY KEY (media_type, tmdb_id));
CREATE TABLE IF NOT EXISTS watch_history (id INTEGER PRIMARY KEY AUTOINCREMENT, torrent_hash TEXT NOT NULL, file_index INTEGER NOT NULL, title TEXT NOT NULL, file_name TEXT NOT NULL DEFAULT '', media_category TEXT NOT NULL DEFAULT 'movie', poster_url TEXT NOT NULL DEFAULT '', backdrop_url TEXT NOT NULL DEFAULT '', year TEXT NOT NULL DEFAULT '', rating REAL NOT NULL DEFAULT 0, duration_sec REAL NOT NULL DEFAULT 0, position_sec REAL NOT NULL DEFAULT 0, progress REAL NOT NULL DEFAULT 0, completed INTEGER NOT NULL DEFAULT 0, watched_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, UNIQUE (torrent_hash, file_index));
CREATE TABLE IF NOT EXISTS media_subscriptions (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL DEFAULT 'anime', title TEXT NOT NULL, original_title TEXT NOT NULL DEFAULT '', search_query TEXT NOT NULL DEFAULT '', tmdb_id INTEGER, media_type TEXT NOT NULL DEFAULT 'tv', year TEXT NOT NULL DEFAULT '', poster_url TEXT NOT NULL DEFAULT '', backdrop_url TEXT NOT NULL DEFAULT '', rating REAL NOT NULL DEFAULT 0, overview TEXT NOT NULL DEFAULT '', season INTEGER NOT NULL DEFAULT 1, start_episode INTEGER NOT NULL DEFAULT 1, last_episode INTEGER NOT NULL DEFAULT 0, fansub_group TEXT NOT NULL DEFAULT '', rss_url TEXT NOT NULL DEFAULT '', preferred_quality TEXT NOT NULL DEFAULT '1080P', quality_profile TEXT NOT NULL DEFAULT 'custom', prefer_chinese_sub INTEGER NOT NULL DEFAULT 1, exclude_cam INTEGER NOT NULL DEFAULT 1, auto_upgrade INTEGER NOT NULL DEFAULT 0, min_seeders INTEGER NOT NULL DEFAULT 1, min_size_mb INTEGER NOT NULL DEFAULT 0, max_size_mb INTEGER NOT NULL DEFAULT 0, include_regex TEXT NOT NULL DEFAULT '', exclude_regex TEXT NOT NULL DEFAULT '', interval_min INTEGER NOT NULL DEFAULT 60, binge_mode INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'active', best_quality_score INTEGER NOT NULL DEFAULT 0, matched_count INTEGER NOT NULL DEFAULT 0, last_checked_at INTEGER, last_error TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS media_subscription_items (id INTEGER PRIMARY KEY AUTOINCREMENT, subscription_id INTEGER NOT NULL, item_key TEXT NOT NULL, title TEXT NOT NULL, episode INTEGER, fansub TEXT NOT NULL DEFAULT '', resolution TEXT NOT NULL DEFAULT '', quality_score INTEGER NOT NULL DEFAULT 0, size_bytes INTEGER NOT NULL DEFAULT 0, seeders INTEGER NOT NULL DEFAULT 0, pushed INTEGER NOT NULL DEFAULT 0, reason TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, UNIQUE (subscription_id, item_key), FOREIGN KEY (subscription_id) REFERENCES media_subscriptions(id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS user_favorites (torrent_hash TEXT PRIMARY KEY, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS media_series_prefs (torrent_hash TEXT PRIMARY KEY, skip_intro_sec INTEGER NOT NULL DEFAULT 85, updated_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS idx_cleanup_logs_created ON cleanup_logs(created_at DESC); CREATE INDEX IF NOT EXISTS idx_watch_history_watched ON watch_history(watched_at DESC); CREATE INDEX IF NOT EXISTS idx_custom_subtitles_file ON custom_subtitles(torrent_hash, file_index);
CREATE INDEX IF NOT EXISTS idx_rss_seen_sub_time ON rss_seen_items(subscription_id, seen_at DESC); CREATE INDEX IF NOT EXISTS idx_speed_tests_created ON speed_tests(created_at DESC); CREATE INDEX IF NOT EXISTS idx_media_items_delete ON media_items(delete_after_at);
CREATE INDEX IF NOT EXISTS idx_media_sub_items_sub_time ON media_subscription_items(subscription_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_media_sub_items_created ON media_subscription_items(created_at DESC);
`;

const clampSettings = (s: AppSettings): AppSettings => ({
  ...s, storageLimitGb: Math.max(0.0001, Number(s.storageLimitGb)), autoDeleteDelayHours: Math.max(0, Number(s.autoDeleteDelayHours)),
  watchedThreshold: Math.min(0.99, Math.max(0.5, Number(s.watchedThreshold))), uploadLimitKbps: Math.max(0, Number(s.uploadLimitKbps)),
  bingePreloadCount: Math.min(10, Math.max(1, Math.round(Number(s.bingePreloadCount)))),
  proxyPort: Math.min(65535, Math.max(1, Math.round(Number(s.proxyPort)))),
  proxyType: s.proxyType === 'http' || s.proxyType === 'socks5' ? s.proxyType : 'none',
});

export class AppDatabase {
  private db: DatabaseSync;
  private stmts = new Map<string, StatementSync>();
  private settingsCache!: AppSettings;
  private mediaCache = new Map<string, MediaItemRecord>();
  private policyCache = new Map<string, TorrentPolicyRecord>();
  private tmdbCache = new Map<string, TmdbCacheRecord>();
  private closed = false;
  private pruneTick = 0;

  constructor(dbPath: string, defaults: AppConfig['defaults'], hub: { prowlarrUrl?: string; prowlarrApiKey?: string } = {}) {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    this.db = new DatabaseSync(dbPath);
    const e = process.env;
    const base: AppSettings = {
      ...defaults, bingePreloadCount: 2, tmdbApiKey: e.TMDB_API_KEY || '', proxyEnabled: false, proxyType: 'none',
      proxyHost: '', proxyPort: 1080, proxyUsername: '', proxyPassword: '', telegramBotToken: e.TELEGRAM_BOT_TOKEN || '',
      telegramChatId: e.TELEGRAM_CHAT_ID || '', webhookUrl: e.WEBHOOK_URL || '',
      prowlarrUrl: (hub.prowlarrUrl ?? e.PROWLARR_URL ?? 'http://prowlarr:9696').replace(/\/+$/, ''),
      prowlarrApiKey: hub.prowlarrApiKey ?? e.PROWLARR_API_KEY ?? '', assrtToken: e.ASSRT_TOKEN || '',
      subdlApiKey: e.SUBDL_API_KEY || '', openSubtitlesApiKey: e.OPENSUBTITLES_API_KEY || '',
      openSubtitlesUsername: e.OPENSUBTITLES_USERNAME || '', openSubtitlesPassword: e.OPENSUBTITLES_PASSWORD || '',
    };
    this.db.exec(SCHEMA_SQL);
    try { this.db.exec('ALTER TABLE tmdb_cache ADD COLUMN is_anime INTEGER NOT NULL DEFAULT 0'); } catch { /* exists */ }
    try { this.db.exec("ALTER TABLE media_subscriptions ADD COLUMN quality_profile TEXT NOT NULL DEFAULT 'custom'"); } catch { /* exists */ }
    for (const r of this.all<MediaItemRecord>('SELECT * FROM media_items')) this.mediaCache.set(`${r.torrentHash}:${r.fileIndex}`, r);
    for (const r of this.all<TorrentPolicyRecord>('SELECT * FROM torrent_policies')) this.policyCache.set(r.torrentHash, r);
    for (const r of this.all<TmdbCacheRecord>('SELECT * FROM tmdb_cache')) this.tmdbCache.set(r.torrentHash, r);
    const cur = { ...base } as Record<string, unknown>;
    for (const { key, value } of this.stmt('SELECT key, value FROM settings').all() as Array<{ key: string; value: string }>) {
      if (!(key in cur)) continue;
      if (typeof cur[key] === 'number') { const n = Number(value); if (Number.isFinite(n)) cur[key] = n; }
      else cur[key] = typeof cur[key] === 'boolean' ? value === 'true' || value === '1' : value;
    }
    this.settingsCache = clampSettings(cur as unknown as AppSettings);
  }

  private stmt(sql: string): StatementSync {
    let s = this.stmts.get(sql);
    if (!s) { s = this.db.prepare(sql); this.stmts.set(sql, s); }
    return s;
  }
  private all<T>(sql: string, ...a: SQLInputValue[]): T[] { return (this.stmt(sql).all(...a) as Row[]).map((r) => hydrate<T>(r)); }
  private one<T>(sql: string, ...a: SQLInputValue[]): T | null { const r = this.stmt(sql).get(...a) as Row | undefined; return r ? hydrate<T>(r) : null; }
  private upsertObj(table: string, conflict: string[], obj: Record<string, unknown>, skip: string[] = []): void {
    const keys = Object.keys(obj), cols = keys.map(snake), skipSet = new Set([...conflict, ...skip]);
    const vals = keys.map((k) => { const v = obj[k]; return typeof v === 'boolean' ? (v ? 1 : 0) : (v as SQLInputValue); });
    const upd = cols.filter((c) => !skipSet.has(c)).map((c) => `${c}=excluded.${c}`).join(',');
    this.stmt(`INSERT INTO ${table} (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')}) ON CONFLICT(${conflict.join(',')}) DO UPDATE SET ${upd}`).run(...vals);
  }

  tx<T>(fn: () => T): T {
    this.db.exec('BEGIN');
    try { const res = fn(); this.db.exec('COMMIT'); return res; }
    catch (err) { try { this.db.exec('ROLLBACK'); } catch { /* ignore */ } throw err; }
  }
  close(): void {
    if (this.closed) return;
    this.closed = true;
    try { this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } catch { /* ignore */ }
    this.stmts.clear();
    this.db.close();
  }

  getSettings(): AppSettings { return { ...this.settingsCache }; }
  updateSettings(partial: Partial<AppSettings>): AppSettings {
    const next = clampSettings({ ...this.settingsCache, ...partial });
    const entries = SETTINGS_KEYS.filter((k) => partial[k] !== undefined).map((k) => [k, next[k]] as const);
    if (entries.length) {
      const s = this.stmt('INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value');
      this.tx(() => { for (const [k, v] of entries) s.run(k, String(v)); });
      this.settingsCache = next;
    }
    return this.getSettings();
  }

  getMediaItem(hash: string, idx: number): MediaItemRecord | null { const r = this.mediaCache.get(`${hash.toLowerCase()}:${idx}`); return r ? { ...r } : null; }
  listMediaItems(hash?: string): MediaItemRecord[] {
    if (hash) { const h = hash.toLowerCase(); return Array.from(this.mediaCache.values()).filter((m) => m.torrentHash === h).map((m) => ({ ...m })).sort((a, b) => a.fileIndex - b.fileIndex); }
    return Array.from(this.mediaCache.values(), (m) => ({ ...m })).sort((a, b) => b.updatedAt - a.updatedAt);
  }
  countPendingDelete(): number { let n = 0; for (const m of this.mediaCache.values()) if (!m.removedFile && !m.pinned && m.deleteAfterAt !== null) n++; return n; }
  upsertMediaItem(i: Partial<MediaItemRecord> & { torrentHash: string; fileIndex: number; now?: number }): MediaItemRecord {
    const h = i.torrentHash.toLowerCase(), key = `${h}:${i.fileIndex}`, now = i.now ?? Date.now(), ex = this.mediaCache.get(key);
    const n: MediaItemRecord = {
      torrentHash: h, fileIndex: i.fileIndex, relativePath: i.relativePath ?? ex?.relativePath ?? '', sizeBytes: i.sizeBytes ?? ex?.sizeBytes ?? 0,
      durationSec: i.durationSec ?? ex?.durationSec ?? 0, positionSec: i.positionSec ?? ex?.positionSec ?? 0, progress: i.progress ?? ex?.progress ?? 0,
      watchedAt: i.watchedAt !== undefined ? i.watchedAt : (ex?.watchedAt ?? null), deleteAfterAt: i.deleteAfterAt !== undefined ? i.deleteAfterAt : (ex?.deleteAfterAt ?? null),
      lastPlayedAt: i.lastPlayedAt !== undefined ? i.lastPlayedAt : (ex?.lastPlayedAt ?? null), pinned: i.pinned ?? ex?.pinned ?? false,
      removedFile: i.removedFile ?? ex?.removedFile ?? false, deletedAt: i.deletedAt !== undefined ? i.deletedAt : (ex?.deletedAt ?? null),
      createdAt: ex?.createdAt ?? now, updatedAt: now,
    };
    this.upsertObj('media_items', ['torrent_hash', 'file_index'], n as unknown as Row, ['created_at']);
    this.mediaCache.set(key, n);
    return { ...n };
  }
  listKnownTorrentHashes(): Set<string> {
    const s = new Set<string>([...this.policyCache.keys(), ...this.tmdbCache.keys()]);
    for (const m of this.mediaCache.values()) s.add(m.torrentHash);
    for (const r of this.stmt('SELECT DISTINCT torrent_hash FROM custom_subtitles').all() as Array<{ torrent_hash: string }>) s.add(String(r.torrent_hash));
    return s;
  }
  deleteTorrentRecords(hash: string): CustomSubtitleRecord[] {
    const h = hash.toLowerCase(), subs = this.listCustomSubtitles(h);
    this.tx(() => { for (const t of ['media_items', 'torrent_policies', 'tmdb_cache', 'custom_subtitles', 'user_favorites', 'media_series_prefs']) this.stmt(`DELETE FROM ${t} WHERE torrent_hash=?`).run(h); });
    for (const k of Array.from(this.mediaCache.keys())) if (k.startsWith(`${h}:`)) this.mediaCache.delete(k);
    this.policyCache.delete(h); this.tmdbCache.delete(h);
    return subs;
  }

  getTorrentPolicy(hash: string): TorrentPolicyRecord | null { const p = this.policyCache.get(hash.toLowerCase()); return p ? { ...p } : null; }
  listTorrentPolicies(): TorrentPolicyRecord[] { return Array.from(this.policyCache.values(), (p) => ({ ...p })).sort((a, b) => b.updatedAt - a.updatedAt); }
  upsertTorrentPolicy(i: Partial<TorrentPolicyRecord> & { torrentHash: string }): TorrentPolicyRecord {
    const h = i.torrentHash.toLowerCase(), now = Date.now(), ex = this.policyCache.get(h);
    const n: TorrentPolicyRecord = {
      torrentHash: h, bingeMode: i.bingeMode ?? ex?.bingeMode ?? false, bingeWindow: i.bingeWindow ?? ex?.bingeWindow ?? 2,
      initialized: i.initialized ?? ex?.initialized ?? false, completedNotified: i.completedNotified ?? ex?.completedNotified ?? false,
      createdAt: ex?.createdAt ?? now, updatedAt: now,
    };
    this.upsertObj('torrent_policies', ['torrent_hash'], n as unknown as Row, ['created_at']);
    this.policyCache.set(h, n);
    return { ...n };
  }

  addCleanupLog(e: Omit<CleanupLogRecord, 'id' | 'createdAt'> & { createdAt?: number }): CleanupLogRecord {
    const createdAt = e.createdAt ?? Date.now(), h = e.torrentHash.toLowerCase();
    const res = this.stmt('INSERT INTO cleanup_logs (created_at,torrent_hash,relative_path,reason,freed_bytes) VALUES (?,?,?,?,?)').run(createdAt, h, e.relativePath, e.reason, e.freedBytes);
    if (++this.pruneTick % 50 === 0) this.stmt('DELETE FROM cleanup_logs WHERE id NOT IN (SELECT id FROM cleanup_logs ORDER BY created_at DESC LIMIT 500)').run();
    return { id: Number(res.lastInsertRowid), createdAt, torrentHash: h, relativePath: e.relativePath, reason: e.reason, freedBytes: e.freedBytes };
  }
  listCleanupLogs(limit = 50): CleanupLogRecord[] { return this.all('SELECT * FROM cleanup_logs ORDER BY created_at DESC LIMIT ?', limit); }

  getTmdbCache(hash: string): TmdbCacheRecord | null { const r = this.tmdbCache.get(hash.toLowerCase()); return r ? { ...r } : null; }
  listTmdbCache(): Map<string, TmdbCacheRecord> { return new Map(Array.from(this.tmdbCache.entries(), ([k, v]) => [k, { ...v }])); }
  upsertTmdbCache(rec: TmdbCacheRecord): void {
    const n: TmdbCacheRecord = {
      torrentHash: rec.torrentHash.toLowerCase(), tmdbId: rec.tmdbId ?? null, mediaType: rec.mediaType || '',
      title: rec.title || '', originalTitle: rec.originalTitle || '', year: rec.year || '', overview: rec.overview || '',
      rating: rec.rating || 0, posterUrl: rec.posterUrl || '', backdropUrl: rec.backdropUrl || '',
      isAnime: Boolean(rec.isAnime), fetchedAt: rec.fetchedAt ?? Date.now(),
    };
    this.upsertObj('tmdb_cache', ['torrent_hash'], n as unknown as Row);
    this.tmdbCache.set(n.torrentHash, n);
  }
  deleteTmdbCache(hash: string): void { const h = hash.toLowerCase(); this.stmt('DELETE FROM tmdb_cache WHERE torrent_hash=?').run(h); this.tmdbCache.delete(h); }
  getTmdbCreditsCache(mediaType: string, tmdbId: number) { return this.one<{ payloadJson: string; fetchedAt: number }>('SELECT payload_json,fetched_at FROM tmdb_credits_cache WHERE media_type=? AND tmdb_id=?', mediaType, tmdbId); }
  upsertTmdbCreditsCache(mediaType: string, tmdbId: number, payloadJson: string, fetchedAt = Date.now()): void { this.upsertObj('tmdb_credits_cache', ['media_type', 'tmdb_id'], { mediaType, tmdbId, payloadJson, fetchedAt }); }

  upsertWatchHistory(e: Partial<WatchHistoryRecord> & { torrentHash: string; fileIndex: number; title: string; fileName: string; durationSec: number; positionSec: number; progress: number; completed: boolean; now?: number }): void {
    const now = e.now ?? Date.now();
    this.stmt(
      `INSERT INTO watch_history (torrent_hash,file_index,title,file_name,media_category,poster_url,backdrop_url,year,rating,duration_sec,position_sec,progress,completed,watched_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(torrent_hash,file_index) DO UPDATE SET title=excluded.title,file_name=excluded.file_name,media_category=excluded.media_category,poster_url=CASE WHEN excluded.poster_url!='' THEN excluded.poster_url ELSE watch_history.poster_url END,backdrop_url=CASE WHEN excluded.backdrop_url!='' THEN excluded.backdrop_url ELSE watch_history.backdrop_url END,year=CASE WHEN excluded.year!='' THEN excluded.year ELSE watch_history.year END,rating=CASE WHEN excluded.rating>0 THEN excluded.rating ELSE watch_history.rating END,duration_sec=excluded.duration_sec,position_sec=excluded.position_sec,progress=excluded.progress,completed=MAX(watch_history.completed,excluded.completed),watched_at=excluded.watched_at,updated_at=excluded.updated_at`
    ).run(e.torrentHash.toLowerCase(), e.fileIndex, e.title, e.fileName, e.mediaCategory || 'movie', e.posterUrl || '', e.backdropUrl || '', e.year || '', e.rating || 0, e.durationSec, e.positionSec, e.progress, e.completed ? 1 : 0, now, now);
  }
  listWatchHistory(limit = 60): WatchHistoryRecord[] { return this.all('SELECT * FROM watch_history ORDER BY watched_at DESC LIMIT ?', limit); }
  deleteWatchHistory(id: number): void { this.stmt('DELETE FROM watch_history WHERE id=?').run(id); }

  addCustomSubtitle(e: Omit<CustomSubtitleRecord, 'id' | 'createdAt'>): CustomSubtitleRecord {
    const createdAt = Date.now(), h = e.torrentHash.toLowerCase();
    const res = this.stmt('INSERT INTO custom_subtitles (torrent_hash,file_index,title,file_path,created_at) VALUES (?,?,?,?,?)').run(h, e.fileIndex, e.title, e.filePath, createdAt);
    return { id: Number(res.lastInsertRowid), torrentHash: h, fileIndex: e.fileIndex, title: e.title, filePath: e.filePath, createdAt };
  }
  listCustomSubtitles(hash: string, idx?: number): CustomSubtitleRecord[] {
    const h = hash.toLowerCase();
    return idx !== undefined
      ? this.all('SELECT * FROM custom_subtitles WHERE torrent_hash=? AND file_index=? ORDER BY id DESC', h, idx)
      : this.all('SELECT * FROM custom_subtitles WHERE torrent_hash=? ORDER BY id DESC', h);
  }
  getCustomSubtitle(id: number): CustomSubtitleRecord | null { return this.one('SELECT * FROM custom_subtitles WHERE id=?', id); }
  deleteCustomSubtitlesForFile(hash: string, idx: number): CustomSubtitleRecord[] {
    const ex = this.listCustomSubtitles(hash, idx);
    this.stmt('DELETE FROM custom_subtitles WHERE torrent_hash=? AND file_index=?').run(hash.toLowerCase(), idx);
    return ex;
  }

  addSpeedTest(e: Omit<SpeedTestRecord, 'id' | 'createdAt'> & { createdAt?: number }): SpeedTestRecord {
    const createdAt = e.createdAt ?? Date.now();
    const res = this.stmt('INSERT INTO speed_tests (created_at,ping_ms,single_thread_mbps,multi_thread_mbps,rating,note) VALUES (?,?,?,?,?,?)').run(createdAt, e.pingMs, e.singleThreadMbps, e.multiThreadMbps, e.rating, e.note);
    if (++this.pruneTick % 50 === 0) this.stmt('DELETE FROM speed_tests WHERE id NOT IN (SELECT id FROM speed_tests ORDER BY created_at DESC LIMIT 500)').run();
    return { id: Number(res.lastInsertRowid), createdAt, ...e };
  }
  listSpeedTests(limit = 30): SpeedTestRecord[] { return this.all('SELECT * FROM speed_tests ORDER BY created_at DESC LIMIT ?', limit); }
  deleteSpeedTest(id: number): void { this.stmt('DELETE FROM speed_tests WHERE id=?').run(id); }

  listTorznabIndexers(): TorznabIndexerRecord[] { return this.all('SELECT * FROM torznab_indexers ORDER BY id ASC'); }
  getTorznabIndexer(id: number): TorznabIndexerRecord | null { return this.one('SELECT * FROM torznab_indexers WHERE id=?', id); }
  createTorznabIndexer(i: { name: string; url: string; apiKey?: string; enabled?: boolean }): TorznabIndexerRecord {
    const createdAt = Date.now(), enabled = i.enabled !== false, name = i.name.trim(), url = i.url.trim(), apiKey = (i.apiKey || '').trim();
    const res = this.stmt('INSERT INTO torznab_indexers (name,url,api_key,enabled,created_at) VALUES (?,?,?,?,?)').run(name, url, apiKey, enabled ? 1 : 0, createdAt);
    return { id: Number(res.lastInsertRowid), name, url, apiKey, enabled, createdAt };
  }
  updateTorznabIndexer(id: number, p: Partial<{ name: string; url: string; apiKey: string; enabled: boolean }>): TorznabIndexerRecord | null {
    const ex = this.getTorznabIndexer(id);
    if (!ex) return null;
    const n = { ...ex, name: p.name !== undefined ? p.name.trim() : ex.name, url: p.url !== undefined ? p.url.trim() : ex.url, apiKey: p.apiKey !== undefined ? p.apiKey.trim() : ex.apiKey, enabled: p.enabled ?? ex.enabled };
    this.stmt('UPDATE torznab_indexers SET name=?,url=?,api_key=?,enabled=? WHERE id=?').run(n.name, n.url, n.apiKey, n.enabled ? 1 : 0, id);
    return n;
  }
  deleteTorznabIndexer(id: number): void { this.stmt('DELETE FROM torznab_indexers WHERE id=?').run(id); }

  private normRss(p: Partial<RssSubscriptionRecord>, base?: RssSubscriptionRecord) {
    return {
      name: p.name !== undefined ? p.name.trim() : (base?.name ?? ''), feedUrl: p.feedUrl !== undefined ? p.feedUrl.trim() : (base?.feedUrl ?? ''),
      includeRegex: p.includeRegex !== undefined ? p.includeRegex.trim() : (base?.includeRegex ?? ''), excludeRegex: p.excludeRegex !== undefined ? p.excludeRegex.trim() : (base?.excludeRegex ?? ''),
      minSizeMb: p.minSizeMb !== undefined ? Math.max(0, Math.round(p.minSizeMb)) : (base?.minSizeMb ?? 0), maxSizeMb: p.maxSizeMb !== undefined ? Math.max(0, Math.round(p.maxSizeMb)) : (base?.maxSizeMb ?? 0),
      intervalMin: p.intervalMin !== undefined ? Math.min(1440, Math.max(5, Math.round(p.intervalMin))) : (base?.intervalMin ?? 30),
      sequential: p.sequential ?? base?.sequential ?? true, bingeMode: p.bingeMode ?? base?.bingeMode ?? false, enabled: p.enabled ?? base?.enabled ?? true,
    };
  }
  listRssSubscriptions(): RssSubscriptionRecord[] { return this.all('SELECT * FROM rss_subscriptions ORDER BY created_at DESC'); }
  getRssSubscription(id: number): RssSubscriptionRecord | null { return this.one('SELECT * FROM rss_subscriptions WHERE id=?', id); }
  createRssSubscription(input: Partial<RssSubscriptionRecord> & { name: string; feedUrl: string }): RssSubscriptionRecord {
    const now = Date.now(), r = this.normRss(input);
    const res = this.stmt('INSERT INTO rss_subscriptions (name,feed_url,include_regex,exclude_regex,min_size_mb,max_size_mb,interval_min,sequential,binge_mode,enabled,last_checked_at,last_error,matched_count,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,NULL,\'\',0,?,?)')
      .run(r.name, r.feedUrl, r.includeRegex, r.excludeRegex, r.minSizeMb, r.maxSizeMb, r.intervalMin, r.sequential ? 1 : 0, r.bingeMode ? 1 : 0, r.enabled ? 1 : 0, now, now);
    return { id: Number(res.lastInsertRowid), ...r, lastCheckedAt: null, lastError: '', matchedCount: 0, createdAt: now, updatedAt: now };
  }
  updateRssSubscription(id: number, patch: Partial<RssSubscriptionRecord>): RssSubscriptionRecord | null {
    const ex = this.getRssSubscription(id);
    if (!ex) return null;
    const now = Date.now(), r = this.normRss(patch, ex);
    this.stmt('UPDATE rss_subscriptions SET name=?,feed_url=?,include_regex=?,exclude_regex=?,min_size_mb=?,max_size_mb=?,interval_min=?,sequential=?,binge_mode=?,enabled=?,updated_at=? WHERE id=?')
      .run(r.name, r.feedUrl, r.includeRegex, r.excludeRegex, r.minSizeMb, r.maxSizeMb, r.intervalMin, r.sequential ? 1 : 0, r.bingeMode ? 1 : 0, r.enabled ? 1 : 0, now, id);
    return { ...ex, ...r, updatedAt: now };
  }
  recordRssCheckResult(id: number, checkedAt: number, err: string, added: number): void { this.stmt('UPDATE rss_subscriptions SET last_checked_at=?,last_error=?,matched_count=matched_count+?,updated_at=? WHERE id=?').run(checkedAt, err, added, checkedAt, id); }
  deleteRssSubscription(id: number): void { this.stmt('DELETE FROM rss_subscriptions WHERE id=?').run(id); }
  hasRssSeenItem(subId: number, guid: string): boolean { return Boolean(this.stmt('SELECT 1 FROM rss_seen_items WHERE subscription_id=? AND item_guid=?').get(subId, guid)); }
  getRssSeenGuidSet(subId: number): Set<string> { return new Set((this.stmt('SELECT item_guid FROM rss_seen_items WHERE subscription_id=?').all(subId) as Array<{ item_guid: string }>).map((r) => String(r.item_guid))); }
  addRssSeenItem(e: Omit<RssSeenItemRecord, 'seenAt'> & { seenAt?: number }): void { this.addRssSeenItemsBatch([e]); }
  addRssSeenItemsBatch(entries: Array<Omit<RssSeenItemRecord, 'seenAt'> & { seenAt?: number }>): void {
    if (!entries.length) return;
    const ins = this.stmt('INSERT INTO rss_seen_items (subscription_id,item_guid,title,download_url,size_bytes,matched,pushed,reason,seen_at) VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(subscription_id,item_guid) DO NOTHING');
    const run = () => { for (const e of entries) ins.run(e.subscriptionId, e.itemGuid, e.title, e.downloadUrl, e.sizeBytes, e.matched ? 1 : 0, e.pushed ? 1 : 0, e.reason, e.seenAt ?? Date.now()); };
    entries.length === 1 ? run() : this.tx(run);
    if (++this.pruneTick % 25 === 0) {
      const id = entries[0].subscriptionId;
      this.stmt('DELETE FROM rss_seen_items WHERE subscription_id=? AND item_guid NOT IN (SELECT item_guid FROM rss_seen_items WHERE subscription_id=? ORDER BY seen_at DESC LIMIT 500)').run(id, id);
    }
  }
  listRssSeenItems(subId: number, limit = 60): RssSeenItemRecord[] { return this.all('SELECT * FROM rss_seen_items WHERE subscription_id=? ORDER BY seen_at DESC LIMIT ?', subId, limit); }

  private normMediaSub(p: Partial<MediaSubscriptionRecord>, base?: MediaSubscriptionRecord) {
    const kind = p.kind ?? base?.kind ?? 'anime';
    const mediaType = p.mediaType ?? base?.mediaType ?? (kind === 'movie' ? 'movie' : 'tv');
    const q = p.preferredQuality ?? base?.preferredQuality ?? '1080P';
    const qp = p.qualityProfile ?? base?.qualityProfile ?? 'custom';
    const rawTmdbId = p.tmdbId !== undefined ? p.tmdbId : (base?.tmdbId ?? null);
    const tmdbId = rawTmdbId !== null && Number.isInteger(Number(rawTmdbId)) && Number(rawTmdbId) > 0 ? Number(rawTmdbId) : null;
    return {
      kind, title: (p.title ?? base?.title ?? '').trim(), originalTitle: (p.originalTitle ?? base?.originalTitle ?? '').trim(),
      searchQuery: (p.searchQuery ?? base?.searchQuery ?? '').trim(),
      tmdbId,
      mediaType, year: (p.year ?? base?.year ?? '').trim(),
      posterUrl: (p.posterUrl ?? base?.posterUrl ?? '').trim(), backdropUrl: (p.backdropUrl ?? base?.backdropUrl ?? '').trim(),
      rating: Number.isFinite(Number(p.rating)) ? Number(p.rating) : (base?.rating ?? 0),
      overview: (p.overview ?? base?.overview ?? '').trim(),
      season: Math.max(0, Math.min(99, Math.round(Number(p.season ?? base?.season ?? (kind === 'movie' ? 0 : 1))))),
      startEpisode: Math.max(1, Math.min(9999, Math.round(Number(p.startEpisode ?? base?.startEpisode ?? 1)))),
      lastEpisode: Math.max(0, Math.round(Number(p.lastEpisode ?? base?.lastEpisode ?? 0))),
      fansubGroup: (p.fansubGroup ?? base?.fansubGroup ?? '').trim(), rssUrl: (p.rssUrl ?? base?.rssUrl ?? '').trim(),
      preferredQuality: (['4K', '1080P', '720P', 'ANY'].includes(q) ? q : '1080P') as MediaSubscriptionRecord['preferredQuality'],
      qualityProfile: (['4k_collector', '1080p_sweetspot', 'fast_upgrade', 'anime_chs', 'custom'].includes(qp) ? qp : 'custom') as QualityProfile,
      preferChineseSub: p.preferChineseSub ?? base?.preferChineseSub ?? true,
      excludeCam: p.excludeCam ?? base?.excludeCam ?? true,
      autoUpgrade: p.autoUpgrade ?? base?.autoUpgrade ?? false,
      minSeeders: Math.max(0, Math.min(1000, Math.round(Number(p.minSeeders ?? base?.minSeeders ?? (kind === 'movie' ? 3 : 1))))),
      minSizeMb: Math.max(0, Math.round(Number(p.minSizeMb ?? base?.minSizeMb ?? 0))),
      maxSizeMb: Math.max(0, Math.round(Number(p.maxSizeMb ?? base?.maxSizeMb ?? 0))),
      includeRegex: (p.includeRegex ?? base?.includeRegex ?? '').trim(),
      excludeRegex: (p.excludeRegex ?? base?.excludeRegex ?? '').trim(),
      intervalMin: Math.min(1440, Math.max(5, Math.round(Number(p.intervalMin ?? base?.intervalMin ?? 60)))),
      bingeMode: p.bingeMode ?? base?.bingeMode ?? false,
      status: (['active', 'paused', 'completed'].includes(String(p.status ?? base?.status ?? 'active')) ? (p.status ?? base?.status ?? 'active') : 'active') as MediaSubscriptionRecord['status'],
      bestQualityScore: Math.max(0, Math.round(Number(p.bestQualityScore ?? base?.bestQualityScore ?? 0))),
    };
  }
  listMediaSubscriptions(): MediaSubscriptionRecord[] { return this.all('SELECT * FROM media_subscriptions ORDER BY CASE status WHEN \'active\' THEN 0 WHEN \'paused\' THEN 1 ELSE 2 END, updated_at DESC'); }
  getMediaSubscription(id: number): MediaSubscriptionRecord | null { return this.one('SELECT * FROM media_subscriptions WHERE id=?', id); }
  createMediaSubscription(input: Partial<MediaSubscriptionRecord> & { title: string }): MediaSubscriptionRecord {
    const now = Date.now(), r = this.normMediaSub(input);
    const res = this.stmt(
      `INSERT INTO media_subscriptions (kind,title,original_title,search_query,tmdb_id,media_type,year,poster_url,backdrop_url,rating,overview,season,start_episode,last_episode,fansub_group,rss_url,preferred_quality,quality_profile,prefer_chinese_sub,exclude_cam,auto_upgrade,min_seeders,min_size_mb,max_size_mb,include_regex,exclude_regex,interval_min,binge_mode,status,best_quality_score,matched_count,last_checked_at,last_error,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,0,NULL,'',?,?)`
    ).run(
      r.kind, r.title, r.originalTitle, r.searchQuery, r.tmdbId, r.mediaType, r.year, r.posterUrl, r.backdropUrl, r.rating, r.overview,
      r.season, r.startEpisode, r.lastEpisode, r.fansubGroup, r.rssUrl, r.preferredQuality, r.qualityProfile, r.preferChineseSub ? 1 : 0, r.excludeCam ? 1 : 0,
      r.autoUpgrade ? 1 : 0, r.minSeeders, r.minSizeMb, r.maxSizeMb, r.includeRegex, r.excludeRegex, r.intervalMin, r.bingeMode ? 1 : 0,
      r.status, r.bestQualityScore, now, now
    );
    return { id: Number(res.lastInsertRowid), ...r, matchedCount: 0, lastCheckedAt: null, lastError: '', createdAt: now, updatedAt: now };
  }
  createMediaSubscriptionsBatch(inputs: Array<Partial<MediaSubscriptionRecord> & { title: string }>): { created: MediaSubscriptionRecord[]; skippedTitles: string[] } {
    const existingKeys = new Set(
      this.listMediaSubscriptions().map((s) => `${s.title.trim().toLowerCase()}|${s.kind}|${s.rssUrl.trim().toLowerCase()}`)
    );
    const created: MediaSubscriptionRecord[] = [], skippedTitles: string[] = [];
    this.tx(() => {
      for (const inp of inputs) {
        const r = this.normMediaSub(inp);
        const key = `${r.title.toLowerCase()}|${r.kind}|${r.rssUrl.toLowerCase()}`;
        if (existingKeys.has(key)) { skippedTitles.push(r.title); continue; }
        existingKeys.add(key);
        created.push(this.createMediaSubscription(inp));
      }
    });
    return { created, skippedTitles };
  }
  updateMediaSubscription(id: number, patch: Partial<MediaSubscriptionRecord>): MediaSubscriptionRecord | null {
    const ex = this.getMediaSubscription(id);
    if (!ex) return null;
    const now = Date.now(), r = this.normMediaSub(patch, ex);
    this.stmt(
      `UPDATE media_subscriptions SET kind=?,title=?,original_title=?,search_query=?,tmdb_id=?,media_type=?,year=?,poster_url=?,backdrop_url=?,rating=?,overview=?,season=?,start_episode=?,last_episode=?,fansub_group=?,rss_url=?,preferred_quality=?,quality_profile=?,prefer_chinese_sub=?,exclude_cam=?,auto_upgrade=?,min_seeders=?,min_size_mb=?,max_size_mb=?,include_regex=?,exclude_regex=?,interval_min=?,binge_mode=?,status=?,best_quality_score=?,updated_at=? WHERE id=?`
    ).run(
      r.kind, r.title, r.originalTitle, r.searchQuery, r.tmdbId, r.mediaType, r.year, r.posterUrl, r.backdropUrl, r.rating, r.overview,
      r.season, r.startEpisode, r.lastEpisode, r.fansubGroup, r.rssUrl, r.preferredQuality, r.qualityProfile, r.preferChineseSub ? 1 : 0, r.excludeCam ? 1 : 0,
      r.autoUpgrade ? 1 : 0, r.minSeeders, r.minSizeMb, r.maxSizeMb, r.includeRegex, r.excludeRegex, r.intervalMin, r.bingeMode ? 1 : 0,
      r.status, r.bestQualityScore, now, id
    );
    return { ...ex, ...r, updatedAt: now };
  }
  recordMediaSubCheck(id: number, p: { checkedAt: number; error: string; added: number; lastEpisode?: number; bestQualityScore?: number; status?: MediaSubscriptionRecord['status'] }): void {
    const ex = this.getMediaSubscription(id);
    if (!ex) return;
    this.stmt('UPDATE media_subscriptions SET last_checked_at=?,last_error=?,matched_count=matched_count+?,last_episode=?,best_quality_score=?,status=?,updated_at=? WHERE id=?')
      .run(p.checkedAt, p.error, p.added, p.lastEpisode ?? ex.lastEpisode, p.bestQualityScore ?? ex.bestQualityScore, p.status ?? ex.status, p.checkedAt, id);
  }
  deleteMediaSubscription(id: number): void { this.stmt('DELETE FROM media_subscriptions WHERE id=?').run(id); }
  getMediaSubItemKeySet(subId: number): Set<string> {
    return new Set((this.stmt('SELECT item_key FROM media_subscription_items WHERE subscription_id=? AND pushed=1').all(subId) as Array<{ item_key: string }>).map((r) => String(r.item_key)));
  }
  addMediaSubItemsBatch(entries: Array<Omit<MediaSubscriptionItemRecord, 'id' | 'createdAt'> & { createdAt?: number }>): void {
    if (!entries.length) return;
    const ins = this.stmt('INSERT INTO media_subscription_items (subscription_id,item_key,title,episode,fansub,resolution,quality_score,size_bytes,seeders,pushed,reason,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(subscription_id,item_key) DO UPDATE SET pushed=MAX(media_subscription_items.pushed,excluded.pushed),reason=excluded.reason,quality_score=MAX(media_subscription_items.quality_score,excluded.quality_score),created_at=excluded.created_at');
    const run = () => { for (const e of entries) ins.run(e.subscriptionId, e.itemKey, e.title, e.episode, e.fansub, e.resolution, e.qualityScore, e.sizeBytes, e.seeders, e.pushed ? 1 : 0, e.reason, e.createdAt ?? Date.now()); };
    entries.length === 1 ? run() : this.tx(run);
    if (++this.pruneTick % 25 === 0) {
      const id = entries[0].subscriptionId;
      this.stmt('DELETE FROM media_subscription_items WHERE subscription_id=? AND id NOT IN (SELECT id FROM media_subscription_items WHERE subscription_id=? ORDER BY created_at DESC LIMIT 300)').run(id, id);
    }
  }
  listMediaSubItems(subId: number, limit = 60): MediaSubscriptionItemRecord[] { return this.all('SELECT * FROM media_subscription_items WHERE subscription_id=? ORDER BY created_at DESC LIMIT ?', subId, limit); }
  listMediaSubFeed(limit = 40): MediaSubscriptionFeedItem[] {
    return this.all(
      `SELECT i.*, s.title AS subscription_title, s.kind AS subscription_kind, s.poster_url AS poster_url
       FROM media_subscription_items i
       INNER JOIN media_subscriptions s ON s.id = i.subscription_id
       ORDER BY i.created_at DESC, i.id DESC
       LIMIT ?`,
      Math.max(1, Math.min(100, Math.round(limit)))
    );
  }

  listFavorites(): string[] {
    return (this.stmt('SELECT torrent_hash FROM user_favorites ORDER BY created_at DESC').all() as Array<{ torrent_hash: string }>).map((r) => String(r.torrent_hash));
  }
  setFavorite(hash: string, favorite: boolean): string[] {
    const h = hash.trim().toLowerCase();
    if (favorite) this.stmt('INSERT INTO user_favorites (torrent_hash, created_at) VALUES (?, ?) ON CONFLICT(torrent_hash) DO NOTHING').run(h, Date.now());
    else this.stmt('DELETE FROM user_favorites WHERE torrent_hash=?').run(h);
    return this.listFavorites();
  }
  getMediaSeriesPrefs(hash: string): { skipIntroSec: number } {
    const row = this.stmt('SELECT skip_intro_sec FROM media_series_prefs WHERE torrent_hash=?').get(hash.trim().toLowerCase()) as { skip_intro_sec?: number } | undefined;
    return { skipIntroSec: row && Number.isFinite(Number(row.skip_intro_sec)) ? Number(row.skip_intro_sec) : 85 };
  }
  setMediaSeriesPrefs(hash: string, skipIntroSec: number): { skipIntroSec: number } {
    const h = hash.trim().toLowerCase();
    const raw = Number(skipIntroSec);
    const clamped = Math.min(300, Math.max(10, Math.round(Number.isFinite(raw) ? raw : 85)));
    this.stmt('INSERT INTO media_series_prefs (torrent_hash, skip_intro_sec, updated_at) VALUES (?, ?, ?) ON CONFLICT(torrent_hash) DO UPDATE SET skip_intro_sec=excluded.skip_intro_sec, updated_at=excluded.updated_at')
      .run(h, clamped, Date.now());
    return { skipIntroSec: clamped };
  }

  getPersonalStats(): PersonalStatsSummary {
    const wh = this.stmt('SELECT COUNT(*) AS total, COALESCE(SUM(completed),0) AS comp, COALESCE(SUM(CASE WHEN completed=1 AND duration_sec>0 THEN duration_sec ELSE position_sec END),0) AS sec FROM watch_history').get() as { total: number; comp: number; sec: number };
    const cl = this.stmt('SELECT COALESCE(SUM(freed_bytes),0) AS freed FROM cleanup_logs').get() as { freed: number };
    const ms = this.stmt("SELECT COUNT(*) AS cnt FROM media_subscriptions WHERE status='active'").get() as { cnt: number };
    const rs = this.stmt('SELECT COUNT(*) AS cnt FROM rss_subscriptions WHERE enabled=1').get() as { cnt: number };
    const fv = this.stmt('SELECT COUNT(*) AS cnt FROM user_favorites').get() as { cnt: number };
    return {
      totalWatchedCount: Number(wh?.total || 0), completedCount: Number(wh?.comp || 0),
      totalWatchSec: Math.round(Number(wh?.sec || 0)), totalFreedBytes: Number(cl?.freed || 0),
      activeSubscriptions: Number(ms?.cnt || 0), activeRssCount: Number(rs?.cnt || 0),
      favoritesCount: Number(fv?.cnt || 0),
    };
  }
}
