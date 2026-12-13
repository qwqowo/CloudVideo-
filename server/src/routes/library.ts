import fs from 'node:fs/promises';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppConfig } from '../config.js';
import type { AppDatabase } from '../db.js';
import { parseBody, parseFileIndex, parsePositiveInt, resolveSafeRealPath, type RequireAuthHook, type TmdbSearchCandidate } from '../types.js';
import type { IQBittorrentClient } from '../services/qbittorrent.js';
import type { CleanupService } from '../services/cleanup.js';
import type { MediaStateStore } from '../services/state.js';
import { isVideoFile } from '../services/media.js';

export interface ITmdbLibraryService {
  searchCandidates(query: string, year?: string): Promise<TmdbSearchCandidate[]>;
  bindManualMatch(torrentHash: string, candidate: TmdbSearchCandidate): unknown;
  getMediaDetailsAndCredits(mediaType: 'movie' | 'tv', tmdbId: number): Promise<unknown>;
}

const addMagnetSchema = z.object({
  magnet: z.string().trim().min(8).refine((v) => /^(magnet:|https?:\/\/)/i.test(v), '仅支持 magnet: 或 http(s):// 链接'),
  sequential: z.boolean().optional().default(true), firstLastPiecePrio: z.boolean().optional().default(true),
  paused: z.boolean().optional().default(false), bingeMode: z.boolean().optional().default(false), bingeWindow: z.number().int().min(1).max(10).optional(),
});
const prioritySchema = z.object({ fileIndices: z.array(z.number().int().min(0)).min(1), priority: z.union([z.literal(0), z.literal(1), z.literal(6), z.literal(7)]) });
const batchSchema = z.object({ action: z.enum(['pause', 'resume', 'delete']), hashes: z.array(z.string().min(8)).min(1) });
const bingeSchema = z.object({ bingeMode: z.boolean(), bingeWindow: z.number().int().min(1).max(10).optional() });
const tmdbBindSchema = z.object({
  clear: z.boolean().optional(),
  candidate: z.object({
    tmdbId: z.number().int(), mediaType: z.enum(['movie', 'tv']), title: z.string(), originalTitle: z.string().default(''),
    year: z.string().default(''), overview: z.string().default(''), rating: z.number().default(0),
    posterUrl: z.string().default(''), backdropUrl: z.string().default(''), isAnime: z.boolean().optional(),
  }).optional(),
});
const progressSchema = z.object({ torrentHash: z.string().min(8), fileIndex: z.number().int().min(0), positionSec: z.number().min(0), durationSec: z.number().min(0), relativePath: z.string().optional(), sizeBytes: z.number().min(0).optional() });
const watchedSchema = z.object({ immediate: z.boolean().optional().default(false), relativePath: z.string().optional(), sizeBytes: z.number().min(0).optional() });
const pinSchema = z.object({ pinned: z.boolean(), relativePath: z.string().optional(), sizeBytes: z.number().min(0).optional() });
const favoriteSchema = z.object({ favorite: z.boolean() });
const seriesPrefsSchema = z.object({ skipIntroSec: z.number().finite() });
const HASH_PARAM_RE = /^[a-zA-Z0-9_-]{4,128}$/;

async function withQbit<T>(reply: FastifyReply, errMsg: string, fn: () => Promise<T>): Promise<T | FastifyReply> {
  try { return await fn(); } catch (err) { return reply.code(502).send({ error: 'QBittorrentError', message: err instanceof Error ? err.message : errMsg }); }
}
const withFileIdx = (fn: (hash: string, idx: number, req: FastifyRequest, reply: FastifyReply) => unknown) => async (req: FastifyRequest, reply: FastifyReply) => {
  const { hash, fileIndex } = req.params as { hash: string; fileIndex: string }, idx = parseFileIndex(fileIndex);
  return idx === null ? reply.code(400).send({ error: 'Bad Request', message: '无效的文件索引' }) : fn(hash, idx, req, reply);
};

export async function registerLibraryRoutes(
  app: FastifyInstance,
  deps: { config: AppConfig; db: AppDatabase; qbit: IQBittorrentClient; cleanup: CleanupService; state: MediaStateStore; tmdb: ITmdbLibraryService; requireAuth: RequireAuthHook }
): Promise<void> {
  const { config, db, qbit, cleanup, state, tmdb, requireAuth } = deps;
  const auth = { preHandler: requireAuth };

  app.get('/api/torrents', auth, async (req, reply) => {
    const snap = await state.getSnapshot();
    reply.header('ETag', snap.etag).header('Cache-Control', 'no-cache');
    if (req.headers['if-none-match'] === snap.etag) return reply.code(304).send();
    return reply.header('Content-Type', 'application/json; charset=utf-8').send(snap.json);
  });

  app.get('/api/torrents/:hash/files', auth, async (req, reply) => withQbit(reply, '获取文件列表失败', async () => {
    const { hash } = req.params as { hash: string };
    await cleanup.reconcileBingeTorrents(hash).catch(() => {});
    const files = await qbit.getTorrentFiles(hash), mediaMap = new Map(db.listMediaItems(hash).map((m) => [m.fileIndex, m]));
    const enriched = await Promise.all(files.map(async (f) => {
      let existsOnDisk = false, diskSize = 0;
      try { const st = await fs.stat(await resolveSafeRealPath(config.downloadDir, f.name)); if (st.isFile()) { existsOnDisk = true; diskSize = st.size; } } catch { /* missing */ }
      return { index: f.index, name: f.name, size: f.size, diskSize, progress: f.progress, priority: f.priority, isVideo: isVideoFile(f.name), existsOnDisk, media: mediaMap.get(f.index) ?? null };
    }));
    return { hash: hash.toLowerCase(), files: enriched };
  }));

  app.post('/api/torrents/magnet', auth, async (req, reply) => {
    const d = parseBody(addMagnetSchema, req.body, reply, '请输入有效的磁力链接或下载链接');
    if (!d) return;
    return withQbit(reply, '添加磁力链接失败', async () => ({ ok: true, warning: (await state.enqueueTorrent({ magnetUrl: d.magnet, sequential: d.sequential, firstLastPiecePrio: d.firstLastPiecePrio, paused: d.paused, bingeMode: d.bingeMode, bingeWindow: d.bingeWindow })).warning }));
  });

  app.post('/api/torrents/upload', auth, async (req, reply) => {
    if (!req.isMultipart()) return reply.code(400).send({ error: 'Bad Request', message: '请使用 multipart/form-data 上传种子文件' });
    let fileBuffer: Buffer | null = null, filename = 'upload.torrent', sequential = true, firstLastPiecePrio = true, paused = false, bingeMode = false, bingeWindow = db.getSettings().bingePreloadCount;
    for await (const p of req.parts()) {
      if (p.type === 'file') { filename = p.filename || filename; fileBuffer = await p.toBuffer(); }
      else {
        const v = String(p.value), n = Number(v);
        if (p.fieldname === 'sequential') sequential = v !== 'false';
        else if (p.fieldname === 'firstLastPiecePrio') firstLastPiecePrio = v !== 'false';
        else if (p.fieldname === 'paused') paused = v === 'true';
        else if (p.fieldname === 'bingeMode') bingeMode = v === 'true';
        else if (p.fieldname === 'bingeWindow' && Number.isInteger(n) && n >= 1 && n <= 10) bingeWindow = n;
      }
    }
    if (!fileBuffer?.length) return reply.code(400).send({ error: 'Bad Request', message: '请上传 .torrent 种子文件' });
    return withQbit(reply, '上传种子文件失败', async () => ({ ok: true, warning: (await state.enqueueTorrent({ torrentBuffer: fileBuffer!, filename, sequential, firstLastPiecePrio, paused, bingeMode, bingeWindow })).warning }));
  });

  app.post('/api/torrents/batch', auth, async (req, reply) => {
    const d = parseBody(batchSchema, req.body, reply, '批量操作参数无效');
    if (!d) return;
    const hashes = d.hashes.map((h) => h.toLowerCase());
    return withQbit(reply, '批量操作失败', async () => {
      let freedBytes = 0;
      if (d.action === 'pause') await qbit.pauseTorrents(hashes);
      else if (d.action === 'resume') await qbit.resumeTorrents(hashes);
      else for (const h of hashes) freedBytes += (await cleanup.unloadTorrent(h, 'batch_manual_unload')).freedBytes;
      state.invalidate(); return { ok: true, count: hashes.length, freedBytes };
    });
  });

  app.post('/api/torrents/:hash/binge', auth, async (req, reply) => {
    const { hash } = req.params as { hash: string }, d = parseBody(bingeSchema, req.body, reply);
    if (!d) return;
    const policy = db.upsertTorrentPolicy({ torrentHash: hash, bingeMode: d.bingeMode, bingeWindow: d.bingeWindow ?? db.getSettings().bingePreloadCount, initialized: !d.bingeMode });
    if (d.bingeMode) await cleanup.reconcileBingeTorrents(hash).catch(() => {});
    state.invalidate(hash); return { ok: true, policy };
  });

  app.get('/api/tmdb/search', auth, async (req, reply) => {
    const q = (req.query as { q?: string; year?: string }) || {};
    if (!q.q?.trim()) return reply.code(400).send({ error: 'Bad Request', message: '请输入搜索关键词' });
    if (!db.getSettings().tmdbApiKey.trim()) return reply.code(400).send({ error: 'TmdbNotConfigured', message: '请先在「存储策略 -> TMDB 刮削」中填入 TMDB API Key 或 Read Token' });
    try { return { results: await tmdb.searchCandidates(q.q, q.year) }; }
    catch (err) { return reply.code(502).send({ error: 'TmdbError', message: err instanceof Error ? err.message : 'TMDB 查询失败' }); }
  });

  app.post('/api/torrents/:hash/tmdb', auth, async (req, reply) => {
    const { hash } = req.params as { hash: string }, d = parseBody(tmdbBindSchema, req.body, reply);
    if (!d) return;
    if (d.clear) { db.deleteTmdbCache(hash); state.invalidate(hash); return { ok: true, tmdb: null }; }
    if (!d.candidate) return reply.code(400).send({ error: 'Bad Request', message: '缺少匹配候选' });
    const rec = tmdb.bindManualMatch(hash, d.candidate); state.invalidate(hash); return { ok: true, tmdb: rec };
  });

  app.get('/api/torrents/:hash/credits', auth, async (req) => {
    const rec = db.getTmdbCache((req.params as { hash: string }).hash);
    if (!rec || rec.tmdbId === null || (rec.mediaType !== 'movie' && rec.mediaType !== 'tv')) return { credits: null };
    try { return { credits: await tmdb.getMediaDetailsAndCredits(rec.mediaType, rec.tmdbId) }; } catch { return { credits: null }; }
  });

  app.get('/api/media/history', auth, async () => {
    const active = new Set((await qbit.listTorrents().catch(() => [])).map((t) => t.hash.toLowerCase()));
    return { history: db.listWatchHistory(80).map((h) => ({ ...h, stillInLibrary: active.has(h.torrentHash.toLowerCase()) })) };
  });
  app.delete('/api/media/history/:id', auth, async (req, reply) => {
    const id = parsePositiveInt((req.params as { id: string }).id);
    if (!id) return reply.code(400).send({ error: 'Bad Request', message: '无效 ID' });
    db.deleteWatchHistory(id); return { ok: true };
  });

  app.post('/api/torrents/:hash/files/priority', auth, async (req, reply) => {
    const { hash } = req.params as { hash: string }, d = parseBody(prioritySchema, req.body, reply, '参数错误');
    if (!d) return;
    return withQbit(reply, '设置文件优先级失败', async () => {
      await qbit.setFilePriority(hash, d.fileIndices, d.priority);
      if (d.priority > 0) for (const idx of d.fileIndices) if (db.getMediaItem(hash, idx)?.removedFile) db.upsertMediaItem({ torrentHash: hash, fileIndex: idx, removedFile: false, deletedAt: null });
      state.invalidate(hash);
      return { ok: true };
    });
  });

  const qbitOp = (fn: (h: string) => Promise<void>, msg: string) => async (req: FastifyRequest, reply: FastifyReply) =>
    withQbit(reply, msg, async () => { const h = (req.params as { hash: string }).hash.toLowerCase(); await fn(h); state.invalidate(h); return { ok: true }; });

  app.post('/api/torrents/:hash/pause', auth, qbitOp((h) => qbit.pauseTorrents([h]), '暂停失败'));
  app.post('/api/torrents/:hash/resume', auth, qbitOp((h) => qbit.resumeTorrents([h]), '恢复失败'));
  app.post('/api/torrents/:hash/sequential', auth, qbitOp((h) => qbit.toggleSequential(h), '切换顺序下载失败'));
  app.delete('/api/torrents/:hash', auth, async (req, reply) => withQbit(reply, '卸载失败', async () => ({ ok: true, ...(await cleanup.unloadTorrent((req.params as { hash: string }).hash, 'manual_torrent_unload')) })));

  app.post('/api/media/progress', auth, async (req, reply) => {
    const d = parseBody(progressSchema, req.body, reply, '进度参数无效');
    return d ? { ok: true, ...(await cleanup.recordProgress(d)) } : undefined;
  });
  app.post('/api/media/:hash/:fileIndex/watched', auth, withFileIdx(async (h, idx, req) => {
    const p = watchedSchema.safeParse(req.body ?? {});
    return { ok: true, ...(await cleanup.markWatched(h, idx, p.success ? p.data : { immediate: false })) };
  }));
  app.post('/api/media/:hash/:fileIndex/pin', auth, withFileIdx((h, idx, req, reply) => {
    const d = parseBody(pinSchema, req.body, reply);
    return d ? { ok: true, item: cleanup.setPinned(h, idx, d.pinned, d.relativePath, d.sizeBytes) } : undefined;
  }));
  app.post('/api/media/:hash/:fileIndex/cancel-delete', auth, withFileIdx((h, idx) => ({ ok: true, item: cleanup.cancelScheduledDelete(h, idx) })));
  app.delete('/api/media/:hash/:fileIndex', auth, withFileIdx(async (h, idx) => ({ ok: true, ...(await cleanup.unloadFile(h, idx, 'manual_unload')) })));

  app.get('/api/favorites', auth, async () => ({ hashes: db.listFavorites() }));
  app.post('/api/favorites/:hash', auth, async (req, reply) => {
    const hash = String((req.params as { hash: string }).hash || '').trim();
    if (!HASH_PARAM_RE.test(hash)) return reply.code(400).send({ error: 'Bad Request', message: '无效的影片哈希' });
    const d = parseBody(favoriteSchema, req.body, reply, '收藏参数无效');
    if (!d) return;
    return { ok: true, favorite: d.favorite, hashes: db.setFavorite(hash, d.favorite) };
  });

  app.get('/api/media/:hash/prefs', auth, async (req, reply) => {
    const hash = String((req.params as { hash: string }).hash || '').trim();
    if (!HASH_PARAM_RE.test(hash)) return reply.code(400).send({ error: 'Bad Request', message: '无效的影片哈希' });
    return db.getMediaSeriesPrefs(hash);
  });
  app.put('/api/media/:hash/prefs', auth, async (req, reply) => {
    const hash = String((req.params as { hash: string }).hash || '').trim();
    if (!HASH_PARAM_RE.test(hash)) return reply.code(400).send({ error: 'Bad Request', message: '无效的影片哈希' });
    const d = parseBody(seriesPrefsSchema, req.body, reply, '跳过片头参数无效');
    if (!d) return;
    return { ok: true, ...db.setMediaSeriesPrefs(hash, d.skipIntroSec) };
  });
}
