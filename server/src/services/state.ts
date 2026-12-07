import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { AppConfig } from '../config.js';
import type { AppDatabase } from '../db.js';
import {
  bencodeInfoHash, createLimiter, extractHashFromMagnet, resolveSafeRealPath,
  type EnqueueTorrentInput, type MediaCategory, type TmdbSearchCandidate,
} from '../types.js';
import type { IQBittorrentClient, QBitFile, QBitTorrent } from './qbittorrent.js';
import type { CleanupService, StorageStats } from './cleanup.js';
import { isVideoFile } from './media.js';
import { classifyMediaCategory } from './tmdb.js';

export interface ResolvedMediaFile { absPath: string; relativePath: string; size: number; mtimeMs: number; fileName: string; }
export interface LibrarySnapshot { etag: string; json: string; payload: Record<string, unknown>; }
export interface ITmdbBinding {
  scheduleAutoMatch(torrentHash: string, rawName: string, videoCount: number): void;
  bindManualMatch(torrentHash: string, candidate: TmdbSearchCandidate): unknown;
}
interface CachedTorrentFiles {
  sig: string; checkedAt: number; files: QBitFile[]; videoCount: number; playableCount: number;
  primaryVideo: { index: number; name: string; size: number; progress: number; existsOnDisk: boolean } | null;
}

const walkLimiter = createLimiter(16);
const makeEtag = (json: string) => `W/"${crypto.createHash('sha1').update(json).digest('base64url').slice(0, 16)}"`;
export const allocatedBytes = (st: { size: number; blocks?: number }): number =>
  process.platform !== 'win32' && typeof st.blocks === 'number' && st.blocks > 0 ? Math.min(st.size, st.blocks * 512) : st.size;

export async function calcDirectoryBytes(dir: string): Promise<number> {
  const walk = async (cur: string): Promise<number> => {
    const entries = await walkLimiter(() => fs.readdir(cur, { withFileTypes: true })).catch(() => null);
    if (!entries) return 0;
    const parts: Promise<number>[] = [];
    for (const e of entries) {
      if (e.isSymbolicLink()) continue;
      const full = path.join(cur, e.name);
      if (e.isDirectory()) parts.push(walk(full));
      else if (e.isFile()) parts.push(walkLimiter(async () => { const st = await fs.stat(full).catch(() => null); return st ? allocatedBytes(st) : 0; }));
    }
    return (await Promise.all(parts)).reduce((a, b) => a + b, 0);
  };
  return walk(dir);
}

export async function buildStorageStats(dir: string, db: AppDatabase): Promise<StorageStats> {
  await fs.mkdir(dir, { recursive: true });
  const [usedBytes, fsStat] = await Promise.all([calcDirectoryBytes(dir), fs.statfs(dir).catch(() => null)]);
  const limitBytes = Math.round(db.getSettings().storageLimitGb * 1024 ** 3);
  return {
    usedBytes, limitBytes,
    usagePercent: limitBytes > 0 ? Math.min(100, Number(((usedBytes / limitBytes) * 100).toFixed(1))) : 0,
    diskFreeBytes: fsStat ? Number(fsStat.bavail) * Number(fsStat.bsize) : 0,
    diskTotalBytes: fsStat ? Number(fsStat.blocks) * Number(fsStat.bsize) : 0,
    pendingDeleteCount: db.countPendingDelete(),
  };
}

export class MediaStateStore {
  private filesCache = new Map<string, CachedTorrentFiles>();
  private filePathCache = new Map<string, string>();
  private activeStreams = new Map<string, number>();
  private storageCache: { stats: StorageStats; at: number } | null = null;
  private storageInflight: Promise<StorageStats> | null = null;
  private snapshotCache: { result: LibrarySnapshot; at: number } | null = null;
  private snapshotInflight: Promise<LibrarySnapshot> | null = null;
  private qbitVer: { version: string; at: number } | null = null;
  private listeners = new Set<(evt: { etag: string; json: string }) => void>();
  private syncTimer: NodeJS.Timeout | null = null;
  private syncEnabled = false;
  private lastEtag = '';
  private cleanup?: CleanupService;
  private tmdb?: ITmdbBinding;

  constructor(private config: AppConfig, private db: AppDatabase, private qbit: IQBittorrentClient) {}
  attach(deps: { cleanup?: CleanupService; tmdb?: ITmdbBinding }): void {
    if (deps.cleanup) this.cleanup = deps.cleanup;
    if (deps.tmdb) this.tmdb = deps.tmdb;
  }

  acquireStream(hash: string, fileIndex: number): () => void {
    const key = `${hash.toLowerCase()}:${fileIndex}`;
    this.activeStreams.set(key, (this.activeStreams.get(key) || 0) + 1);
    let done = false;
    return () => { if (done) return; done = true; const n = (this.activeStreams.get(key) || 1) - 1; n <= 0 ? this.activeStreams.delete(key) : this.activeStreams.set(key, n); };
  }
  isStreamActive(hash: string, fileIndex?: number): boolean {
    const h = hash.toLowerCase();
    if (fileIndex !== undefined) return (this.activeStreams.get(`${h}:${fileIndex}`) || 0) > 0;
    for (const [k, v] of this.activeStreams) if (v > 0 && k.startsWith(`${h}:`)) return true;
    return false;
  }
  invalidate(hash?: string): void {
    this.snapshotCache = null;
    if (hash) {
      const h = hash.toLowerCase();
      this.filesCache.delete(h);
      for (const k of Array.from(this.filePathCache.keys())) if (k.startsWith(`${h}:`)) this.filePathCache.delete(k);
    } else { this.filesCache.clear(); this.storageCache = null; }
    if (this.listeners.size) void this.refreshAndBroadcast();
  }
  invalidateStorage(): void { this.storageCache = null; this.snapshotCache = null; }
  adjustStorageDelta(deltaBytes: number): void { if (this.storageCache) this.storageCache.stats.usedBytes = Math.max(0, this.storageCache.stats.usedBytes + deltaBytes); this.snapshotCache = null; }
  getCachedVideoCount(hash: string): number { return this.filesCache.get(hash.toLowerCase())?.videoCount || 1; }

  async getStorageStats(force = false): Promise<StorageStats> {
    if (!force && this.storageCache && Date.now() - this.storageCache.at < 5000) {
      const s = this.storageCache.stats, limitBytes = Math.round(this.db.getSettings().storageLimitGb * 1024 ** 3);
      return { ...s, limitBytes, pendingDeleteCount: this.db.countPendingDelete(), usagePercent: limitBytes > 0 ? Math.min(100, Number(((s.usedBytes / limitBytes) * 100).toFixed(1))) : 0 };
    }
    if (!force && this.storageInflight) return this.storageInflight;
    this.storageInflight = buildStorageStats(this.config.downloadDir, this.db).then((stats) => { this.storageCache = { stats, at: Date.now() }; return stats; }).finally(() => { this.storageInflight = null; });
    return this.storageInflight;
  }

  private async statReal(rel: string): Promise<ResolvedMediaFile | null> {
    if (!rel) return null;
    try {
      const absPath = await resolveSafeRealPath(this.config.downloadDir, rel), st = await fs.stat(absPath);
      return st.isFile() ? { absPath, relativePath: rel, size: st.size, mtimeMs: st.mtimeMs, fileName: path.basename(absPath) } : null;
    } catch { return null; }
  }

  async resolveFile(hash: string, fileIndex: number): Promise<ResolvedMediaFile | null> {
    const h = hash.toLowerCase(), key = `${h}:${fileIndex}`;
    const cached = this.filePathCache.get(key);
    if (cached) { const hit = await this.statReal(cached); if (hit) return hit; this.filePathCache.delete(key); }
    const dbRel = this.db.getMediaItem(h, fileIndex)?.relativePath;
    if (dbRel) { const hit = await this.statReal(dbRel); if (hit) { this.filePathCache.set(key, dbRel); return hit; } }
    try {
      const files = await this.qbit.getTorrentFiles(h);
      for (const f of files) this.filePathCache.set(`${h}:${f.index}`, f.name);
      const found = files.find((f) => f.index === fileIndex);
      if (found) return this.statReal(found.name);
    } catch { /* qBit offline */ }
    return null;
  }

  async getFileStatus(hash: string, fileIndex: number) {
    const h = hash.toLowerCase();
    try {
      const [torrents, files] = await Promise.all([this.qbit.listTorrents(), this.qbit.getTorrentFiles(h)]);
      const t = torrents.find((i) => i.hash === h), f = files.find((i) => i.index === fileIndex);
      return { dlSpeed: t?.dlspeed ?? 0, state: t?.state ?? 'unknown', fileProgress: f?.progress ?? 1, sequential: t?.seq_dl ?? false };
    } catch { return { dlSpeed: 0, state: 'unknown', fileProgress: 1, sequential: false }; }
  }

  private async inspectFiles(t: QBitTorrent): Promise<CachedTorrentFiles | null> {
    const now = Date.now(), sig = `${t.progress}:${t.downloaded}:${t.state}`, prev = this.filesCache.get(t.hash);
    if (prev && prev.sig === sig && now - prev.checkedAt < (t.progress >= 1 && prev.playableCount > 0 ? 30_000 : 2_000)) return prev;
    try {
      const files = await this.qbit.getTorrentFiles(t.hash);
      for (const f of files) this.filePathCache.set(`${t.hash}:${f.index}`, f.name);
      const videos = files.filter((f) => isVideoFile(f.name));
      const checked = await Promise.all(videos.map(async (f) => {
        if (f.priority <= 0) return { f, existsOnDisk: false };
        const st = await resolveSafeRealPath(this.config.downloadDir, f.name).then((p) => fs.stat(p)).catch(() => null);
        return { f, existsOnDisk: Boolean(st?.isFile() && st.size > 0) };
      }));
      const playable = checked.filter((c) => c.existsOnDisk);
      const best = [...playable].sort((a, b) => b.f.size - a.f.size)[0] || [...checked].sort((a, b) => b.f.size - a.f.size)[0];
      const entry: CachedTorrentFiles = {
        sig, checkedAt: now, files, videoCount: videos.length, playableCount: playable.length,
        primaryVideo: best ? { index: best.f.index, name: best.f.name, size: best.f.size, progress: best.f.progress, existsOnDisk: best.existsOnDisk } : null,
      };
      this.filesCache.set(t.hash, entry);
      return entry;
    } catch { return prev ?? null; }
  }

  async getSnapshot(force = false): Promise<LibrarySnapshot> {
    if (!force && this.snapshotCache && Date.now() - this.snapshotCache.at < 1500) return this.snapshotCache.result;
    if (!force && this.snapshotInflight) return this.snapshotInflight;
    this.snapshotInflight = this.computeSnapshot().finally(() => { this.snapshotInflight = null; });
    return this.snapshotInflight;
  }

  private async computeSnapshot(): Promise<LibrarySnapshot> {
    const storage = await this.getStorageStats();
    let torrents: QBitTorrent[];
    try { torrents = await this.qbit.listTorrents(); }
    catch (err) {
      const payload = { qbitConnected: false, qbitError: err instanceof Error ? err.message : String(err), transfer: { dlSpeed: 0, upSpeed: 0 }, storage, torrents: [] };
      const json = JSON.stringify(payload), result = { payload, json, etag: makeEtag(json) };
      this.snapshotCache = { result, at: Date.now() };
      return result;
    }
    const verP = this.qbitVer && Date.now() - this.qbitVer.at < 60_000
      ? Promise.resolve(this.qbitVer.version)
      : this.qbit.checkHealth().then((h) => (h.connected && h.version ? (this.qbitVer = { version: h.version, at: Date.now() }).version : this.qbitVer?.version)).catch(() => this.qbitVer?.version);
    const [qbitVersion, transfer] = await Promise.all([
      verP,
      this.qbit.getTransferInfo().catch(() => ({ dl_info_speed: 0, up_info_speed: 0, dl_info_data: 0, up_info_data: 0, connection_status: 'unknown' })),
      this.cleanup?.reconcileBingeTorrents().catch(() => 0),
    ]);
    const byHash = new Map<string, ReturnType<AppDatabase['listMediaItems']>>();
    for (const i of this.db.listMediaItems()) { const l = byHash.get(i.torrentHash); l ? l.push(i) : byHash.set(i.torrentHash, [i]); }
    const policies = new Map(this.db.listTorrentPolicies().map((p) => [p.torrentHash, p]));
    const tmdbMap = this.db.listTmdbCache();
    const live = new Set(torrents.map((t) => t.hash));
    for (const h of Array.from(this.filesCache.keys())) if (!live.has(h)) this.filesCache.delete(h);

    const enriched = await Promise.all(torrents.map(async (t) => {
      const items = byHash.get(t.hash) || [];
      let nextDeleteAt: number | null = null, watchedCount = 0, pinnedCount = 0, progSum = 0;
      for (const i of items) {
        progSum += i.progress;
        if (i.watchedAt !== null) watchedCount++;
        if (i.pinned) pinnedCount++;
        if (!i.removedFile && !i.pinned && i.deleteAfterAt !== null) nextDeleteAt = nextDeleteAt === null ? i.deleteAfterAt : Math.min(nextDeleteAt, i.deleteAfterAt);
      }
      const policy = policies.get(t.hash), ins = await this.inspectFiles(t), videoCount = ins?.videoCount ?? 0;
      this.tmdb?.scheduleAutoMatch(t.hash, t.name, videoCount);
      const tr = tmdbMap.get(t.hash);
      const tmdb = tr && tr.tmdbId !== null ? { tmdbId: tr.tmdbId, mediaType: tr.mediaType, title: tr.title, originalTitle: tr.originalTitle, year: tr.year, overview: tr.overview, rating: tr.rating, posterUrl: tr.posterUrl, backdropUrl: tr.backdropUrl, isAnime: Boolean(tr.isAnime) } : null;
      const mediaCategory: MediaCategory = classifyMediaCategory({ tmdb, rawName: t.name, videoCount });
      return {
        hash: t.hash, name: t.name, size: t.size, totalSize: t.total_size ?? t.size, downloaded: t.downloaded, progress: t.progress,
        dlSpeed: t.dlspeed, upSpeed: t.upspeed, state: t.state, eta: t.eta, addedOn: t.added_on * 1000,
        sequential: t.seq_dl, firstLastPiecePrio: t.f_l_piece_prio, numSeeds: t.num_seeds, numLeechs: t.num_leechs,
        nextDeleteAt, watchedCount, pinnedCount, videoCount, playableCount: ins?.playableCount ?? 0, primaryVideo: ins?.primaryVideo ?? null,
        watchProgress: items.length ? Number((progSum / items.length).toFixed(3)) : 0,
        bingeMode: policy?.bingeMode ?? false, bingeWindow: policy?.bingeWindow ?? 2, mediaCategory, tmdb,
      };
    }));
    const payload = { qbitConnected: true, qbitVersion, transfer: { dlSpeed: transfer.dl_info_speed, upSpeed: transfer.up_info_speed }, storage, torrents: enriched };
    const json = JSON.stringify(payload), result = { payload, json, etag: makeEtag(json) };
    this.snapshotCache = { result, at: Date.now() };
    return result;
  }

  async enqueueTorrent(input: EnqueueTorrentInput): Promise<{ ok: true; method: 'magnet' | 'torrent_file'; hashes: string[]; warning?: string }> {
    let warning: string | undefined;
    const before = await this.getStorageStats();
    if (before.usedBytes >= before.limitBytes && this.cleanup) {
      const res = await this.cleanup.runCleanupCycle();
      if (res.storageAfter.usedBytes >= res.storageAfter.limitBytes) warning = '当前存储已接近或达到设定上限，建议先清理空间或开启「追剧托管」。';
    }
    const bingeMode = Boolean(input.bingeMode), bingeWindow = input.bingeWindow ?? this.db.getSettings().bingePreloadCount;
    const needHash = bingeMode || Boolean(input.tmdbCandidate);
    const directHash = input.magnetUrl ? extractHashFromMagnet(input.magnetUrl) : input.torrentBuffer ? bencodeInfoHash(input.torrentBuffer) : null;
    const beforeHashes = needHash && !directHash ? new Set((await this.qbit.listTorrents().catch(() => [])).map((t) => t.hash)) : null;

    let method: 'magnet' | 'torrent_file';
    const addOpts = { sequential: input.sequential !== false, firstLastPiecePrio: input.firstLastPiecePrio !== false };
    if (input.magnetUrl) { await this.qbit.addMagnet(input.magnetUrl, { ...addOpts, paused: Boolean(input.paused) }); method = 'magnet'; }
    else if (input.torrentBuffer) { await this.qbit.addTorrentFile(input.torrentBuffer, input.filename || 'upload.torrent', { ...addOpts, paused: Boolean(input.paused) || bingeMode }); method = 'torrent_file'; }
    else throw new Error('缺少可用的磁力链接或种子文件');

    const hashes = directHash ? [directHash] : [];
    if (!directHash && beforeHashes) {
      await new Promise((r) => setTimeout(r, 250));
      for (const t of await this.qbit.listTorrents().catch(() => [])) if (!beforeHashes.has(t.hash)) hashes.push(t.hash);
    }
    for (const h of hashes) {
      if (bingeMode) { this.db.upsertTorrentPolicy({ torrentHash: h, bingeMode: true, bingeWindow, initialized: false }); await this.cleanup?.reconcileBingeTorrents(h).catch(() => {}); }
      if (input.tmdbCandidate && this.tmdb) this.tmdb.bindManualMatch(h, input.tmdbCandidate);
    }
    this.invalidate();
    return { ok: true, method, hashes, warning };
  }

  subscribe(fn: (evt: { etag: string; json: string }) => void): () => void {
    this.listeners.add(fn);
    if (this.syncEnabled) this.scheduleSync(100);
    return () => { this.listeners.delete(fn); };
  }
  startSync(): void { if (!this.syncEnabled) { this.syncEnabled = true; this.scheduleSync(2000); } }
  stopSync(): void { this.syncEnabled = false; if (this.syncTimer) { clearTimeout(this.syncTimer); this.syncTimer = null; } this.listeners.clear(); }

  private scheduleSync(ms: number): void {
    if (!this.syncEnabled) return;
    if (this.syncTimer) clearTimeout(this.syncTimer);
    this.syncTimer = setTimeout(() => {
      void this.refreshAndBroadcast().finally(() => {
        const p = this.snapshotCache?.result.payload as { torrents?: Array<{ progress: number; dlSpeed: number }> } | undefined;
        this.scheduleSync(this.listeners.size > 0 || Boolean(p?.torrents?.some((t) => t.progress < 1 || t.dlSpeed > 0)) ? 2000 : 10_000);
      });
    }, ms);
    this.syncTimer.unref();
  }
  private async refreshAndBroadcast(): Promise<void> {
    if (!this.listeners.size) return;
    try {
      this.snapshotCache = null;
      const snap = await this.getSnapshot();
      if (snap.etag !== this.lastEtag) { this.lastEtag = snap.etag; for (const fn of this.listeners) { try { fn({ etag: snap.etag, json: snap.json }); } catch { /* ignore */ } } }
    } catch { /* ignore */ }
  }
}
