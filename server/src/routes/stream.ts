import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { AppConfig } from '../config.js';
import type { AppDatabase } from '../db.js';
import { extractSessionToken, signStreamToken, verifySessionToken, verifyStreamToken } from '../auth.js';
import { buildSafePublicBaseUrl, parseFileIndex, sanitizeCleanHash, type RequireAuthHook } from '../types.js';
import type { IQBittorrentClient } from '../services/qbittorrent.js';
import type { MediaStateStore } from '../services/state.js';
import {
  convertSubtitleBufferToVtt, extractSubtitleToCleanVtt, extractVideoThumbnail, getMimeType,
  killAllFfmpeg, probeMedia, resolveSafePath, sanitizeAndDeduplicateWebVtt, spawnManagedRemux,
  type MediaProbeResult,
} from '../services/media.js';
import { OnlineSubtitleService, type SubtitleProvider } from '../services/subtitles.js';

export { killAllFfmpeg };

const inflightThumbs = new Map<string, Promise<boolean>>(), vttCache = new Map<string, string>();
const getVtt = (k: string) => { const v = vttCache.get(k); if (v !== undefined) { vttCache.delete(k); vttCache.set(k, v); } return v; };
const putVtt = (k: string, v: string) => { if (vttCache.size >= 64) { const o = vttCache.keys().next().value; if (o) vttCache.delete(o); } vttCache.set(k, v); };
const encodeRfc5987 = (name: string) => encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

export async function registerStreamRoutes(
  app: FastifyInstance,
  deps: { config: AppConfig; db: AppDatabase; state: MediaStateStore; qbit?: IQBittorrentClient; requireAuth: RequireAuthHook }
): Promise<void> {
  const { config, db, state, requireAuth } = deps, auth = { preHandler: requireAuth };
  const onlineSubs = new OnlineSubtitleService(db, config.dataDir, config);

  const authStream = (req: FastifyRequest, reply: FastifyReply, hash: string, idx: number): boolean => {
    if (verifySessionToken(extractSessionToken(req), config.jwtSecret) || verifyStreamToken((req.query as { token?: string }).token, config.jwtSecret, hash, idx)) return true;
    reply.code(401).send({ error: 'Unauthorized', message: '播放凭证无效或已过期' });
    return false;
  };
  const fileParams = (req: FastifyRequest, reply: FastifyReply) => {
    const { hash, fileIndex } = req.params as { hash: string; fileIndex: string }, idx = parseFileIndex(fileIndex);
    if (idx === null) { reply.code(400).send({ error: 'Bad Request', message: '无效的文件索引' }); return null; }
    return { hash, idx };
  };
  const subTrack = (hash: string, idx: number, id: string, title: string, token: string, source: 'uploaded' | 'embedded' | 'external' = 'uploaded', codec = 'webvtt', language = 'zh') => ({
    id, source, codec, language, title,
    url: `/api/stream/${encodeURIComponent(hash.toLowerCase())}/${idx}/subtitle/${encodeURIComponent(id)}?token=${encodeURIComponent(token)}`,
  });
  const serveVtt = async (reply: FastifyReply, key: string, loader: () => Promise<string>, errCode: string, errMsg: string) => {
    const hit = getVtt(key);
    if (hit) return reply.send(hit);
    try { const vtt = await loader(); putVtt(key, vtt); return reply.send(vtt); }
    catch (err) { return reply.code(500).send({ error: errCode, message: err instanceof Error ? err.message : errMsg }); }
  };

  app.get('/api/stream/:hash/:fileIndex/status', auth, async (req, reply) => {
    const p = fileParams(req, reply); return p ? state.getFileStatus(p.hash, p.idx) : undefined;
  });

  app.get('/api/stream/:hash/:fileIndex/probe', auth, async (req, reply) => {
    const p = fileParams(req, reply); if (!p) return;
    const target = await state.resolveFile(p.hash, p.idx);
    if (!target) return reply.code(404).send({ error: 'NotFound', message: '文件尚未在磁盘生成，请等待片刻缓冲后再试' });
    let probe: MediaProbeResult;
    try { probe = await probeMedia(target.absPath); } catch (err) {
      return reply.code(422).send({ error: 'ProbeError', message: `媒体头尚未完整或无法解析（边下边播请等待前 2–5% 缓冲）：${err instanceof Error ? err.message : String(err)}` });
    }
    const token = signStreamToken(config.jwtSecret, p.hash, p.idx, 12 * 3600);
    const base = buildSafePublicBaseUrl(req, config), enc = encodeURIComponent(p.hash.toLowerCase()), qTok = encodeURIComponent(token);
    const directUrl = `${base}/api/stream/${enc}/${p.idx}/direct?token=${qTok}`, remuxUrl = `${base}/api/stream/${enc}/${p.idx}/remux?token=${qTok}`;
    const mediaItem = db.upsertMediaItem({ torrentHash: p.hash, fileIndex: p.idx, relativePath: target.relativePath, sizeBytes: target.size, durationSec: probe.durationSec });
    const subtitles = [
      ...db.listCustomSubtitles(p.hash, p.idx).map((s) => subTrack(p.hash, p.idx, `usr:${s.id}`, `[上传] ${s.title}`, token)),
      ...probe.subtitles.map((s) => subTrack(p.hash, p.idx, s.id, s.title, token, s.source, s.codec, s.language)),
    ];
    return {
      fileName: target.fileName, relativePath: target.relativePath, sizeBytes: target.size,
      probe: { ...probe, subtitles }, downloadStatus: await state.getFileStatus(p.hash, p.idx), mediaItem, streamToken: token,
      urls: {
        direct: directUrl, remux: remuxUrl, potplayer: `potplayer://${directUrl}`,
        iina: `iina://weblink?url=${encodeURIComponent(directUrl)}`, mpv: `mpv://${directUrl}`,
        infuse: `infuse://x-callback-url/play?url=${encodeURIComponent(directUrl)}`, vlc: `vlc://${directUrl}`, nplayer: `nplayer-${directUrl}`,
      },
    };
  });

  app.post('/api/stream/:hash/:fileIndex/subtitle/upload', auth, async (req, reply) => {
    const p = fileParams(req, reply); if (!p) return;
    const part = await req.file().catch(() => null);
    if (!part) return reply.code(400).send({ error: 'Bad Request', message: '请选择字幕文件（.srt / .ass / .vtt）' });
    if (!['.srt', '.ass', '.ssa', '.vtt'].includes(path.extname(part.filename || '').toLowerCase())) {
      return reply.code(400).send({ error: 'UnsupportedFormat', message: '仅支持 .srt / .ass / .ssa / .vtt 字幕格式' });
    }
    const outPath = path.join(config.dataDir, 'subtitles', `${sanitizeCleanHash(p.hash) || 'sub'}_${p.idx}_${Date.now()}_${crypto.randomUUID().slice(0, 8)}.vtt`);
    try { await convertSubtitleBufferToVtt(await part.toBuffer(), part.filename || 'upload.srt', outPath); } catch (err) {
      return reply.code(422).send({ error: 'SubtitleConvertError', message: `字幕解析转换失败：${err instanceof Error ? err.message : String(err)}` });
    }
    const rec = db.addCustomSubtitle({ torrentHash: p.hash, fileIndex: p.idx, title: part.filename || '外挂字幕.vtt', filePath: outPath });
    return { ok: true, subtitle: subTrack(p.hash, p.idx, `usr:${rec.id}`, `[上传] ${rec.title}`, signStreamToken(config.jwtSecret, p.hash, p.idx, 12 * 3600)) };
  });

  app.get('/api/stream/:hash/:fileIndex/subtitles/search', auth, async (req, reply) => {
    const p = fileParams(req, reply); if (!p) return;
    const target = await state.resolveFile(p.hash, p.idx);
    if (!target) return reply.code(404).send({ error: 'NotFound', message: '视频文件不存在' });
    const q = req.query as { q?: string; lang?: string }, tmdbRec = db.getTmdbCache(p.hash), userQ = (q.q || '').trim();
    const customQ = Boolean(userQ) && userQ !== (tmdbRec?.title || '') && userQ !== (tmdbRec?.originalTitle || '');
    const lang = q.lang === 'all' ? 'all' : q.lang === 'en' ? 'en' : 'zh';
    return onlineSubs.search({
      filePath: target.absPath, fileName: target.fileName, query: userQ || tmdbRec?.title || tmdbRec?.originalTitle || '',
      tmdbId: customQ ? null : (tmdbRec?.tmdbId ?? null), mediaType: customQ ? undefined : (tmdbRec?.mediaType || undefined), lang,
    });
  });

  app.post('/api/stream/:hash/:fileIndex/subtitles/download', auth, async (req, reply) => {
    const p = fileParams(req, reply); if (!p) return;
    const target = await state.resolveFile(p.hash, p.idx);
    if (!target) return reply.code(404).send({ error: 'NotFound', message: '视频文件不存在' });
    const body = (req.body || {}) as { provider?: SubtitleProvider; providerId?: string; title?: string; downloadUrl?: string; fileHint?: string };
    if (!body.provider || !['shooter', 'assrt', 'subdl', 'opensubtitles'].includes(body.provider) || !body.providerId) return reply.code(400).send({ error: 'Bad Request', message: '字幕参数无效' });
    try {
      const rec = await onlineSubs.downloadAndInstall({
        torrentHash: p.hash, fileIndex: p.idx, videoFileName: target.fileName, provider: body.provider,
        providerId: body.providerId, title: body.title || '在线字幕', downloadUrl: body.downloadUrl, fileHint: body.fileHint,
      });
      return { ok: true, subtitle: subTrack(p.hash, p.idx, `usr:${rec.id}`, `[在线] ${rec.title}`, signStreamToken(config.jwtSecret, p.hash, p.idx, 12 * 3600)) };
    } catch (err) {
      return reply.code((err as { statusCode?: number })?.statusCode || 502).send({ error: 'OnlineSubtitleDownloadError', message: err instanceof Error ? err.message : '在线下载字幕失败' });
    }
  });

  async function handleDirect(req: FastifyRequest, reply: FastifyReply, headOnly: boolean) {
    const p = fileParams(req, reply);
    if (!p || !authStream(req, reply, p.hash, p.idx)) return;
    const target = await state.resolveFile(p.hash, p.idx);
    if (!target) return reply.code(404).send({ error: 'NotFound', message: '视频文件不存在' });
    const total = target.size, etag = `"${total.toString(16)}-${Math.floor(target.mtimeMs).toString(16)}"`, lastMod = new Date(target.mtimeMs).toUTCString();
    reply.header('Accept-Ranges', 'bytes').header('Content-Type', getMimeType(target.absPath))
      .header('Content-Disposition', `inline; filename*=UTF-8''${encodeRfc5987(target.fileName)}`)
      .header('ETag', etag).header('Last-Modified', lastMod).header('Cache-Control', 'no-store');
    const ifRange = req.headers['if-range'], useRange = Boolean(req.headers.range) && (!ifRange || ifRange === etag || ifRange === lastMod);
    let start = 0, end = total - 1, partial = false;
    if (useRange && req.headers.range) {
      const m = total > 0 ? /^bytes=(\d*)-(\d*)$/.exec(req.headers.range.trim()) : null;
      if (!m || (!m[1] && !m[2])) return reply.code(416).header('Content-Range', `bytes */${total}`).send();
      if (!m[1]) {
        const suffix = Number(m[2]);
        if (!Number.isFinite(suffix) || suffix <= 0) return reply.code(416).header('Content-Range', `bytes */${total}`).send();
        start = Math.max(0, total - suffix);
      } else { start = Number(m[1]); end = m[2] ? Number(m[2]) : total - 1; }
      if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= total || start > end) return reply.code(416).header('Content-Range', `bytes */${total}`).send();
      end = Math.min(end, total - 1); partial = true;
    }
    reply.code(partial ? 206 : 200).header('Content-Length', total === 0 ? 0 : end - start + 1);
    if (partial) reply.header('Content-Range', `bytes ${start}-${end}/${total}`);
    if (headOnly || total === 0) return reply.send();
    const release = state.acquireStream(p.hash, p.idx);
    const stream = fs.createReadStream(target.absPath, { ...(partial ? { start, end } : {}), highWaterMark: 256 * 1024 });
    const done = () => { if (!stream.destroyed) stream.destroy(); release(); };
    reply.raw.once('close', done); stream.once('close', release); stream.once('error', done);
    return reply.send(stream);
  }

  app.head('/api/stream/:hash/:fileIndex/direct', (req, reply) => handleDirect(req, reply, true));
  app.get('/api/stream/:hash/:fileIndex/direct', (req, reply) => handleDirect(req, reply, false));

  app.get('/api/stream/:hash/:fileIndex/remux', async (req, reply) => {
    const p = fileParams(req, reply);
    if (!p || !authStream(req, reply, p.hash, p.idx)) return;
    const target = await state.resolveFile(p.hash, p.idx);
    if (!target) return reply.code(404).send({ error: 'NotFound', message: '视频文件不存在' });
    const q = req.query as { start?: string; audio?: string };
    const startSec = Math.max(0, Number(q.start || 0) || 0), audioIdx = Math.max(0, Math.floor(Number(q.audio || 0) || 0));
    const probe = await probeMedia(target.absPath).catch(() => null);
    const { proc, cleanup } = spawnManagedRemux({ key: `${p.hash.toLowerCase()}:${p.idx}`, filePath: target.absPath, startSec, audioIdx, videoCodec: probe?.videoCodec, audioTrack: probe?.audioTracks[audioIdx] });
    const ok = await new Promise<boolean>((r) => { proc.once('spawn', () => r(true)); proc.once('error', () => r(false)); });
    if (!ok || !proc.stdout) { cleanup(); return reply.code(500).send({ error: 'RemuxError', message: '无法启动 FFmpeg 转封装进程' }); }
    const release = state.acquireStream(p.hash, p.idx), finish = () => { cleanup(); release(); };
    reply.raw.once('close', finish); proc.once('exit', release); proc.once('error', finish); proc.stdout.once('error', finish);
    return reply.header('Content-Type', 'video/mp4').header('Cache-Control', 'no-store').header('X-Accel-Buffering', 'no').send(proc.stdout);
  });

  app.get('/api/stream/:hash/:fileIndex/subtitle/:subId', async (req, reply) => {
    const p = fileParams(req, reply), { subId } = req.params as { subId: string };
    if (!p || !authStream(req, reply, p.hash, p.idx)) return;
    reply.header('Content-Type', 'text/vtt; charset=utf-8').header('Cache-Control', 'private, max-age=300');
    if (subId.startsWith('usr:')) {
      const idNum = Number(subId.slice(4)), sub = Number.isInteger(idNum) && idNum > 0 ? db.getCustomSubtitle(idNum) : null;
      if (!sub || sub.torrentHash !== p.hash.toLowerCase() || sub.fileIndex !== p.idx) return reply.code(404).send({ error: 'SubtitleNotFound' });
      const hit = getVtt(`usr:${sub.id}`);
      if (hit) return reply.send(hit);
      let safePath: string;
      try { safePath = resolveSafePath(path.join(config.dataDir, 'subtitles'), path.basename(sub.filePath)); } catch { return reply.code(404).send({ error: 'SubtitleNotFound' }); }
      const raw = await fsp.readFile(safePath, 'utf8').catch(() => null);
      if (!raw) return reply.code(404).send({ error: 'SubtitleNotFound' });
      const vtt = raw.startsWith('WEBVTT') ? raw : sanitizeAndDeduplicateWebVtt(raw);
      putVtt(`usr:${sub.id}`, vtt); return reply.send(vtt);
    }
    const target = await state.resolveFile(p.hash, p.idx);
    if (!target) return reply.code(404).send({ error: 'NotFound' });
    const probe = await probeMedia(target.absPath).catch(() => null);
    if (!probe) return reply.code(422).send({ error: 'ProbeError', message: '视频尚未就绪，暂无法读取字幕轨' });
    const track = probe.subtitles.find((s) => s.id === subId);
    if (!track) return reply.code(404).send({ error: 'SubtitleNotFound' });
    if (track.source === 'external' && track.externalPath) {
      const st = await fsp.stat(track.externalPath).catch(() => null);
      if (!st || st.size > 20 * 1024 * 1024) return reply.code(404).send({ error: 'SubtitleNotFound' });
      return serveVtt(reply, `ext:${track.externalPath}:${st.mtimeMs}:${st.size}`, () => extractSubtitleToCleanVtt(track.externalPath!), 'SubtitleConvertError', '外挂字幕解析失败');
    }
    if (track.source === 'embedded' && track.streamIndex !== undefined) {
      const diskCache = path.join(config.dataDir, 'cache', 'subs', `${sanitizeCleanHash(p.hash) || 'sub'}_${p.idx}_s${track.streamIndex}_${target.size}.vtt`);
      return serveVtt(reply, `emb:${target.absPath}:${track.streamIndex}:${target.mtimeMs}:${target.size}`, () => extractSubtitleToCleanVtt(target.absPath, track.streamIndex, diskCache), 'SubtitleExtractError', '内封字幕提取失败');
    }
    return reply.code(404).send({ error: 'SubtitleNotFound' });
  });

  app.get('/api/stream/:hash/:fileIndex/thumb', async (req, reply) => {
    const p = fileParams(req, reply);
    if (!p || !authStream(req, reply, p.hash, p.idx)) return;
    const cleanHash = sanitizeCleanHash(p.hash);
    if (!cleanHash) return reply.code(400).send({ error: 'Bad Request' });
    const rawSlot = Number((req.query as { slot?: string }).slot ?? 0), slot: 0 | 1 | 2 = rawSlot === 1 ? 1 : rawSlot === 2 ? 2 : 0;
    const thumbPath = path.join(config.dataDir, 'thumbs', `${cleanHash}_${p.idx}_s${slot}.jpg`);
    const sendThumb = async () => reply.header('Content-Type', 'image/jpeg').header('Cache-Control', 'private, max-age=86400').send(await fsp.readFile(thumbPath));
    const cached = await fsp.stat(thumbPath).catch(() => null);
    if (cached && cached.size > 512) return sendThumb();
    const target = await state.resolveFile(p.hash, p.idx);
    if (!target || target.size < 8 * 1024) return reply.code(404).send({ error: 'NotReady' });
    const key = `${cleanHash}_${p.idx}_s${slot}`;
    let job = inflightThumbs.get(key);
    if (!job) { job = extractVideoThumbnail(target.absPath, thumbPath, slot).finally(() => inflightThumbs.delete(key)); inflightThumbs.set(key, job); }
    return (await job) ? sendThumb() : reply.code(404).send({ error: 'ThumbUnavailable' });
  });
}
