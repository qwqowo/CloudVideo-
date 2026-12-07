import fs from 'node:fs/promises';
import path from 'node:path';
import type { AppConfig } from '../config.js';
import type { AppDatabase, MediaItemRecord } from '../db.js';
import { createLimiter, resolveSafeRealPath } from '../types.js';
import type { IQBittorrentClient } from './qbittorrent.js';
import { allocatedBytes, buildStorageStats, type MediaStateStore } from './state.js';
import { isVideoFile } from './media.js';
import { classifyMediaCategory } from './tmdb.js';

export interface StorageStats {
  usedBytes: number; limitBytes: number; usagePercent: number;
  diskFreeBytes: number; diskTotalBytes: number; pendingDeleteCount: number;
}
export interface CleanupRunResult {
  deletedItems: Array<{ torrentHash: string; fileIndex: number; relativePath: string; reason: string }>;
  deletedTorrents: string[]; freedBytes: number; storageAfter: StorageStats;
}
export interface INotifier {
  send(p: { title: string; message: string; event: 'download_complete' | 'rss_matched' | 'test'; torrentName?: string; sizeBytes?: number }): Promise<{ telegramSent: boolean; webhookSent: boolean; errors: string[] }>;
}

const ACTIVE_PROTECT_MS = 120_000;
const BINGE_PRELOAD = 0.7;

export const sortVideoFilesNaturally = <T extends { name: string; index: number }>(files: T[]): T[] =>
  [...files].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));

async function removeEmptyParentDirs(filePath: string, rootDir: string): Promise<void> {
  const root = path.resolve(rootDir), prefix = root.endsWith(path.sep) ? root : root + path.sep;
  let cur = path.dirname(path.resolve(filePath));
  while (cur.startsWith(prefix) && cur !== root) {
    try { if ((await fs.readdir(cur)).length) break; await fs.rmdir(cur); cur = path.dirname(cur); } catch { break; }
  }
}

export class CleanupService {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private lock = createLimiter(1);
  private bingeJobs = new Map<string, Promise<number>>();
  private seenIncomplete = new Set<string>();

  constructor(private config: AppConfig, private db: AppDatabase, private qbit: IQBittorrentClient, private notifier?: INotifier, private state?: MediaStateStore) {}

  attachState(state: MediaStateStore): void { this.state = state; }
  startScheduler(ms = 30_000): void {
    if (this.timer) return;
    this.timer = setInterval(() => { this.runCleanupCycle().catch((e) => console.error('[Cleanup] error:', e)); }, ms);
    this.timer.unref();
  }
  stopScheduler(): void { if (this.timer) { clearInterval(this.timer); this.timer = null; } }
  getStorageStats(force = false): Promise<StorageStats> {
    return this.state ? this.state.getStorageStats(force) : buildStorageStats(this.config.downloadDir, this.db);
  }

  private async removeCachedFiles(prefix: string): Promise<void> {
    for (const dir of [path.join(this.config.dataDir, 'thumbs'), path.join(this.config.dataDir, 'cache', 'subs')]) {
      const names = await fs.readdir(dir).catch(() => null);
      if (names) await Promise.all(names.filter((n) => n.startsWith(prefix)).map((n) => fs.unlink(path.join(dir, n)).catch(() => {})));
    }
  }
  private async removeTorrentArtifacts(hash: string): Promise<void> {
    const subs = this.db.deleteTorrentRecords(hash);
    await Promise.all([this.removeCachedFiles(`${hash}_`), ...subs.map((s) => fs.unlink(s.filePath).catch(() => {}))]);
  }

  private recordHistory(item: MediaItemRecord, o: { durationSec: number; positionSec: number; progress: number; completed: boolean; now: number }): void {
    const tmdb = this.db.getTmdbCache(item.torrentHash), rel = (item.relativePath || '').replace(/\\/g, '/'), short = rel.split('/').pop() || rel || '未知影片';
    this.db.upsertWatchHistory({
      torrentHash: item.torrentHash, fileIndex: item.fileIndex, title: tmdb?.title || short, fileName: short,
      mediaCategory: classifyMediaCategory({ tmdb, rawName: rel || short, videoCount: this.state?.getCachedVideoCount(item.torrentHash) ?? 1 }),
      posterUrl: tmdb?.posterUrl || '', backdropUrl: tmdb?.backdropUrl || '', year: tmdb?.year || '', rating: tmdb?.rating || 0, ...o,
    });
  }

  async reconcileBingeTorrents(targetHash?: string): Promise<number> {
    const policies = targetHash ? [this.db.getTorrentPolicy(targetHash)].filter((p): p is NonNullable<typeof p> => Boolean(p)) : this.db.listTorrentPolicies();
    let count = 0;
    for (const p of policies) {
      if (!p.bingeMode || p.initialized) continue;
      let job = this.bingeJobs.get(p.torrentHash);
      if (!job) {
        job = (async () => {
          const fresh = this.db.getTorrentPolicy(p.torrentHash);
          if (!fresh?.bingeMode || fresh.initialized) return 0;
          const files = await this.qbit.getTorrentFiles(fresh.torrentHash).catch(() => []);
          if (!files.length) return 0;
          const videos = sortVideoFilesNaturally(files.filter((f) => isVideoFile(f.name)));
          if (!videos.length) { this.db.upsertTorrentPolicy({ torrentHash: fresh.torrentHash, initialized: true }); return 0; }
          const win = Math.max(1, fresh.bingeWindow), en = videos.slice(0, win).map((v) => v.index), dis = videos.slice(win).map((v) => v.index);
          if (dis.length) await this.qbit.setFilePriority(fresh.torrentHash, dis, 0);
          if (en.length) await this.qbit.setFilePriority(fresh.torrentHash, en, 1);
          await this.qbit.resumeTorrents([fresh.torrentHash]).catch(() => {});
          this.db.upsertTorrentPolicy({ torrentHash: fresh.torrentHash, initialized: true });
          this.state?.invalidate(fresh.torrentHash);
          return 1;
        })().finally(() => { this.bingeJobs.delete(p.torrentHash); });
        this.bingeJobs.set(p.torrentHash, job);
      }
      count += await job;
    }
    return count;
  }

  async maybePreloadNextEpisode(hash: string, idx: number, progress: number) {
    if (progress < BINGE_PRELOAD || !this.db.getTorrentPolicy(hash)?.bingeMode) return null;
    const videos = sortVideoFilesNaturally((await this.qbit.getTorrentFiles(hash).catch(() => [])).filter((f) => isVideoFile(f.name)));
    const cur = videos.findIndex((v) => v.index === idx);
    if (cur === -1 || cur >= videos.length - 1) return null;
    for (let i = cur + 1; i < videos.length; i++) {
      const c = videos[i], rec = this.db.getMediaItem(hash, c.index);
      if (rec?.watchedAt || rec?.removedFile) continue;
      if (c.priority !== 0) return null;
      await this.qbit.setFilePriority(hash, [c.index], 1);
      await this.qbit.resumeTorrents([hash]).catch(() => {});
      this.state?.invalidate(hash);
      return { preloadedIndex: c.index, preloadedName: c.name };
    }
    return null;
  }

  async recordProgress(p: { torrentHash: string; fileIndex: number; positionSec: number; durationSec: number; relativePath?: string; sizeBytes?: number; now?: number }) {
    const now = p.now ?? Date.now(), s = this.db.getSettings(), ex = this.db.getMediaItem(p.torrentHash, p.fileIndex);
    const duration = p.durationSec > 0 ? p.durationSec : (ex?.durationSec ?? 0);
    const progress = duration > 0 ? Math.min(1, Math.max(0, p.positionSec / duration)) : (ex?.progress ?? 0);
    let watchedAt = ex?.watchedAt ?? null, deleteAfterAt = ex?.deleteAfterAt ?? null;
    if (progress >= s.watchedThreshold && watchedAt === null) {
      watchedAt = now;
      if (s.autoCleanupEnabled && !ex?.pinned) deleteAfterAt = now + Math.round(s.autoDeleteDelayHours * 3_600_000);
    }
    const item = this.db.upsertMediaItem({ torrentHash: p.torrentHash, fileIndex: p.fileIndex, relativePath: p.relativePath ?? ex?.relativePath, sizeBytes: p.sizeBytes ?? ex?.sizeBytes, durationSec: duration, positionSec: p.positionSec, progress, watchedAt, deleteAfterAt, lastPlayedAt: now, now });
    if (p.positionSec >= 5 || progress >= 0.02 || watchedAt !== null) this.recordHistory(item, { durationSec: duration, positionSec: p.positionSec, progress, completed: watchedAt !== null, now });
    const preloadedNext = await this.maybePreloadNextEpisode(item.torrentHash, item.fileIndex, progress).catch(() => null);
    const active = Boolean(this.state?.isStreamActive(item.torrentHash, item.fileIndex));
    if (s.autoCleanupEnabled && !item.pinned && item.deleteAfterAt !== null && item.deleteAfterAt <= now && !active && progress >= 0.99) {
      await this.unloadFile(item.torrentHash, item.fileIndex, 'watched_immediate');
      return { item: this.db.getMediaItem(item.torrentHash, item.fileIndex) ?? item, unloadedImmediately: true, preloadedNext };
    }
    this.state?.invalidate(item.torrentHash);
    return { item, unloadedImmediately: false, preloadedNext };
  }

  async markWatched(hash: string, idx: number, opts: { immediate?: boolean; relativePath?: string; sizeBytes?: number; now?: number } = {}) {
    const now = opts.now ?? Date.now(), s = this.db.getSettings(), ex = this.db.getMediaItem(hash, idx);
    const delayMs = opts.immediate ? 0 : Math.round(s.autoDeleteDelayHours * 3_600_000), pinned = opts.immediate ? false : (ex?.pinned ?? false);
    const item = this.db.upsertMediaItem({
      torrentHash: hash, fileIndex: idx, relativePath: opts.relativePath ?? ex?.relativePath, sizeBytes: opts.sizeBytes ?? ex?.sizeBytes,
      progress: 1, watchedAt: ex?.watchedAt ?? now, pinned, lastPlayedAt: now, now,
      deleteAfterAt: pinned ? null : (opts.immediate || s.autoCleanupEnabled ? now + delayMs : (ex?.deleteAfterAt ?? null)),
    });
    this.recordHistory(item, { durationSec: item.durationSec, positionSec: item.durationSec || item.positionSec, progress: 1, completed: true, now });
    await this.maybePreloadNextEpisode(hash, idx, 1).catch(() => {});
    if (opts.immediate || (s.autoCleanupEnabled && !item.pinned && delayMs === 0)) {
      await this.unloadFile(item.torrentHash, item.fileIndex, opts.immediate ? 'manual_unload' : 'watched_immediate');
      return { item: this.db.getMediaItem(item.torrentHash, item.fileIndex), unloadedImmediately: true };
    }
    this.state?.invalidate(item.torrentHash);
    return { item, unloadedImmediately: false };
  }

  setPinned(hash: string, idx: number, pinned: boolean, relativePath?: string, sizeBytes?: number): MediaItemRecord {
    const item = this.db.upsertMediaItem({ torrentHash: hash, fileIndex: idx, relativePath, sizeBytes, pinned, deleteAfterAt: pinned ? null : undefined });
    this.state?.invalidate(hash);
    return item;
  }
  cancelScheduledDelete(hash: string, idx: number): MediaItemRecord | null {
    if (!this.db.getMediaItem(hash, idx)) return null;
    const item = this.db.upsertMediaItem({ torrentHash: hash, fileIndex: idx, deleteAfterAt: null });
    this.state?.invalidate(hash);
    return item;
  }

  unloadFile(torrentHash: string, fileIndex: number, reason = 'manual_unload'): Promise<{ freedBytes: number; deletedTorrent: boolean }> {
    return this.lock(async () => {
      const hash = torrentHash.toLowerCase();
      if ((reason === 'storage_limit_lru' || reason === 'watched_delay_expired') && this.db.getMediaItem(hash, fileIndex)?.pinned) {
        return { freedBytes: 0, deletedTorrent: false };
      }
      let freedBytes = 0, relativePath = this.db.getMediaItem(hash, fileIndex)?.relativePath || '';
      let files: Awaited<ReturnType<IQBittorrentClient['getTorrentFiles']>> = [];
      try {
        files = await this.qbit.getTorrentFiles(hash);
        relativePath = files.find((f) => f.index === fileIndex)?.name || relativePath;
        await this.qbit.setFilePriority(hash, [fileIndex], 0);
      } catch { /* absent */ }
      if (relativePath) {
        try {
          const abs = await resolveSafeRealPath(this.config.downloadDir, relativePath), st = await fs.stat(abs).catch(() => null);
          if (st?.isFile()) { freedBytes = allocatedBytes(st); await fs.unlink(abs); await removeEmptyParentDirs(abs, this.config.downloadDir); }
        } catch { /* ignore */ }
      }
      this.db.upsertMediaItem({ torrentHash: hash, fileIndex, relativePath, removedFile: true, deleteAfterAt: null, deletedAt: Date.now() });
      this.db.addCleanupLog({ torrentHash: hash, relativePath: relativePath || `#${fileIndex}`, reason, freedBytes });
      const subs = this.db.deleteCustomSubtitlesForFile(hash, fileIndex);
      await Promise.all([this.removeCachedFiles(`${hash}_${fileIndex}_`), ...subs.map((s) => fs.unlink(s.filePath).catch(() => {}))]);

      let deletedTorrent = false;
      if (files.length) {
        const policy = this.db.getTorrentPolicy(hash), videos = files.filter((f) => isVideoFile(f.name));
        const anyLeft = (videos.length ? videos : files).some((f) => {
          if (f.index === fileIndex) return false;
          const r = this.db.getMediaItem(hash, f.index);
          return !r?.removedFile && ((policy?.bingeMode && !r?.watchedAt) || f.priority !== 0);
        });
        if (!anyLeft) { try { await this.qbit.deleteTorrents([hash], true); await this.removeTorrentArtifacts(hash); deletedTorrent = true; } catch { /* ignore */ } }
      }
      if (freedBytes > 0) this.state?.adjustStorageDelta(-freedBytes);
      this.state?.invalidate(hash);
      return { freedBytes, deletedTorrent };
    });
  }

  unloadTorrent(torrentHash: string, reason = 'manual_torrent_unload'): Promise<{ freedBytes: number }> {
    return this.lock(async () => {
      const hash = torrentHash.toLowerCase();
      let freedBytes = 0, label = hash;
      try {
        const [torrents, files] = await Promise.all([this.qbit.listTorrents(), this.qbit.getTorrentFiles(hash)]);
        label = torrents.find((t) => t.hash === hash)?.name || hash;
        freedBytes = (await Promise.all(files.map(async (f) => {
          try { const st = await fs.stat(await resolveSafeRealPath(this.config.downloadDir, f.name)); return st.isFile() ? allocatedBytes(st) : 0; } catch { return 0; }
        }))).reduce((a, b) => a + b, 0);
      } catch { /* ignore */ }
      await this.qbit.deleteTorrents([hash], true);
      await this.removeTorrentArtifacts(hash);
      this.db.addCleanupLog({ torrentHash: hash, relativePath: label, reason, freedBytes });
      this.state?.invalidateStorage(); this.state?.invalidate(hash);
      return { freedBytes };
    });
  }

  async runCleanupCycle(options: { forceWatchedNow?: boolean; now?: number } = {}): Promise<CleanupRunResult> {
    if (this.running) return { deletedItems: [], deletedTorrents: [], freedBytes: 0, storageAfter: await this.getStorageStats() };
    this.running = true;
    const now = options.now ?? Date.now(), deletedItems: CleanupRunResult['deletedItems'] = [], deletedTorrents: string[] = [];
    let freedBytes = 0;
    try {
      const settings = this.db.getSettings();
      let activeTorrents: Awaited<ReturnType<IQBittorrentClient['listTorrents']>> = [], qbitOk = true;
      try { activeTorrents = await this.qbit.listTorrents(); } catch { qbitOk = false; }

      if (qbitOk) {
        await this.reconcileBingeTorrents().catch(() => {});
        if (this.notifier) {
          for (const t of activeTorrents) {
            const h = t.hash.toLowerCase();
            if (t.progress < 1) { this.seenIncomplete.add(h); continue; }
            if (!this.seenIncomplete.delete(h) || this.db.getTorrentPolicy(h)?.completedNotified) continue;
            this.db.upsertTorrentPolicy({ torrentHash: h, completedNotified: true });
            const link = this.config.publicBaseUrl ? `\n直达影院：${this.config.publicBaseUrl}` : '';
            await this.notifier.send({ event: 'download_complete', title: '下载完成 · 可立即播放', message: `片源：${t.name}\n体积：${(t.size / 1024 ** 3).toFixed(2)} GB${link}`, torrentName: t.name, sizeBytes: t.size }).catch(() => {});
          }
        }
        const activeSet = new Set(activeTorrents.map((t) => t.hash.toLowerCase()));
        for (const h of this.db.listKnownTorrentHashes()) {
          if (activeSet.has(h)) continue;
          const newest = Math.max(this.db.getTorrentPolicy(h)?.createdAt ?? 0, this.db.getTmdbCache(h)?.fetchedAt ?? 0);
          if (newest > 0 && now - newest < 60_000 && !this.db.listMediaItems(h).length) continue;
          await this.removeTorrentArtifacts(h);
        }
      }

      if (settings.autoCleanupEnabled || options.forceWatchedNow) {
        for (const item of this.db.listMediaItems()) {
          if (item.removedFile || item.pinned || this.state?.isStreamActive(item.torrentHash, item.fileIndex)) continue;
          if (!options.forceWatchedNow && item.lastPlayedAt !== null && now - item.lastPlayedAt < ACTIVE_PROTECT_MS) continue;
          const dueForce = Boolean(options.forceWatchedNow && item.watchedAt !== null);
          if (!dueForce && !(item.deleteAfterAt !== null && item.deleteAfterAt <= now)) continue;
          const reason = dueForce ? 'manual_watched_cleanup' : 'watched_delay_expired';
          const res = await this.unloadFile(item.torrentHash, item.fileIndex, reason);
          freedBytes += res.freedBytes;
          deletedItems.push({ torrentHash: item.torrentHash, fileIndex: item.fileIndex, relativePath: item.relativePath, reason });
          if (res.deletedTorrent) deletedTorrents.push(item.torrentHash);
        }
      }

      const stats = await this.getStorageStats(true);
      let curUsed = stats.usedBytes;
      const target = Math.round(stats.limitBytes * 0.85);
      if (settings.autoCleanupEnabled && curUsed > stats.limitBytes && qbitOk) {
        const cands: Array<{ torrentHash: string; fileIndex: number; relativePath: string; bucket: number; sortTime: number }> = [], lim = createLimiter(6);
        await Promise.all(activeTorrents.map((t) => lim(async () => {
          for (const f of await this.qbit.getTorrentFiles(t.hash).catch(() => [])) {
            if (f.priority === 0) continue;
            const r = this.db.getMediaItem(t.hash, f.index);
            if (r?.pinned || r?.removedFile || this.state?.isStreamActive(t.hash, f.index) || (r?.lastPlayedAt && now - r.lastPlayedAt < ACTIVE_PROTECT_MS)) continue;
            try { const st = await fs.stat(await resolveSafeRealPath(this.config.downloadDir, f.name)); if (!st.isFile() || !st.size) continue; } catch { continue; }
            const bucket = r?.deleteAfterAt != null ? 0 : r?.watchedAt != null ? 1 : 2;
            cands.push({ torrentHash: t.hash, fileIndex: f.index, relativePath: f.name, bucket, sortTime: bucket === 0 ? r!.deleteAfterAt! : bucket === 1 ? r!.watchedAt! : (r?.lastPlayedAt ?? r?.createdAt ?? t.added_on * 1000) });
          }
        })));
        cands.sort((a, b) => a.bucket - b.bucket || a.sortTime - b.sortTime);
        const delSet = new Set(deletedTorrents);
        for (const c of cands) {
          if (curUsed <= target) break;
          if (delSet.has(c.torrentHash)) continue;
          const latest = this.db.getMediaItem(c.torrentHash, c.fileIndex);
          if (latest?.pinned || latest?.removedFile || this.state?.isStreamActive(c.torrentHash, c.fileIndex)) continue;
          const res = await this.unloadFile(c.torrentHash, c.fileIndex, 'storage_limit_lru');
          freedBytes += res.freedBytes; curUsed = Math.max(0, curUsed - res.freedBytes);
          deletedItems.push({ torrentHash: c.torrentHash, fileIndex: c.fileIndex, relativePath: c.relativePath, reason: 'storage_limit_lru' });
          if (res.deletedTorrent) { deletedTorrents.push(c.torrentHash); delSet.add(c.torrentHash); }
        }
      }
      return { deletedItems, deletedTorrents, freedBytes, storageAfter: await this.getStorageStats(true) };
    } finally { this.running = false; }
  }
}
