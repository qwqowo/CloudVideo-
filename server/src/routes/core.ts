import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import type { AppConfig } from '../config.js';
import type { AppDatabase } from '../db.js';
import { LoginRateLimiter, SESSION_COOKIE_NAME, extractSessionToken, signSessionToken, verifyPassword, verifySessionToken } from '../auth.js';
import { parseBody, parsePositiveInt, type RequireAuthHook } from '../types.js';
import { syncQbitSettings, type IQBittorrentClient } from '../services/qbittorrent.js';
import type { CleanupService, INotifier } from '../services/cleanup.js';
import type { MediaStateStore } from '../services/state.js';

const CHUNK_SIZE = 1024 * 1024;
const RANDOM_CHUNK = crypto.randomBytes(CHUNK_SIZE);
const MAX_SPEEDTESTS = 8;

const loginSchema = z.object({ password: z.string().min(1) });
const runCleanupSchema = z.object({ forceWatchedNow: z.boolean().optional().default(false) });
const speedTestSchema = z.object({
  pingMs: z.number().min(0).max(600_000), singleThreadMbps: z.number().min(0).max(100_000),
  multiThreadMbps: z.number().min(0).max(100_000), rating: z.string().min(1).max(100), note: z.string().max(120).optional().default(''),
});
const settingsSchema = z.object({
  storageLimitGb: z.number().min(1).max(10000).optional(), autoDeleteDelayHours: z.number().min(0).max(720).optional(),
  watchedThreshold: z.number().min(0.5).max(0.99).optional(), uploadLimitKbps: z.number().min(0).max(1_000_000).optional(),
  autoCleanupEnabled: z.boolean().optional(), stopSeedingOnComplete: z.boolean().optional(),
  bingePreloadCount: z.number().int().min(1).max(10).optional(), tmdbApiKey: z.string().max(500).optional(),
  proxyEnabled: z.boolean().optional(), proxyType: z.enum(['none', 'http', 'socks5']).optional(),
  proxyHost: z.string().max(255).optional(), proxyPort: z.number().int().min(1).max(65535).optional(),
  proxyUsername: z.string().max(128).optional(), proxyPassword: z.string().max(128).optional(),
  telegramBotToken: z.string().max(200).optional(), telegramChatId: z.string().max(100).optional(),
  webhookUrl: z.string().max(500).refine((v) => !v.trim() || /^https?:\/\//i.test(v.trim()), 'Webhook 仅支持 http(s)://').optional(),
  assrtToken: z.string().max(200).optional(), subdlApiKey: z.string().max(200).optional(),
  openSubtitlesApiKey: z.string().max(200).optional(), openSubtitlesUsername: z.string().max(128).optional(), openSubtitlesPassword: z.string().max(200).optional(),
});

export interface CoreRouteHandle { closeSseClients: () => void; }

export async function registerCoreRoutes(
  app: FastifyInstance,
  deps: {
    config: AppConfig; db: AppDatabase; qbit: IQBittorrentClient; cleanup: CleanupService; state: MediaStateStore;
    notifier: INotifier; syncTrackers: () => Promise<{ count: number; source: string; updatedTorrents: number }>;
    requireAuth: RequireAuthHook; rateLimiter?: LoginRateLimiter; onSettingsUpdated?: () => void;
  }
): Promise<CoreRouteHandle> {
  const { config, db, qbit, cleanup, state, notifier, syncTrackers, requireAuth, onSettingsUpdated } = deps;
  const auth = { preHandler: requireAuth }, rateLimiter = deps.rateLimiter ?? new LoginRateLimiter(), sseClients = new Set<FastifyReply>();
  let activeSpeedTests = 0;

  app.get('/api/health', async () => ({ ok: true, uptimeSec: Math.round(process.uptime()) }));
  app.get('/api/stats', auth, async () => ({ stats: db.getPersonalStats() }));
  app.get('/api/auth/me', async (req) => ({ authenticated: verifySessionToken(extractSessionToken(req), config.jwtSecret) }));

  app.post('/api/auth/login', async (req, reply) => {
    const ip = req.ip || 'unknown', lim = rateLimiter.check(ip);
    if (!lim.allowed) {
      return reply.header('Retry-After', String(lim.retryAfterSec)).code(429)
        .send({ error: 'TooManyRequests', retryAfterSec: lim.retryAfterSec, message: `尝试次数过多，请 ${Math.ceil(lim.retryAfterSec / 60)} 分钟后再试` });
    }
    const data = parseBody(loginSchema, req.body, reply, '请输入密码');
    if (!data) return;
    if (!verifyPassword(data.password, config.appPassword)) {
      const fail = rateLimiter.recordFailure(ip);
      if (fail.locked) {
        return reply.header('Retry-After', String(fail.retryAfterSec)).code(429)
          .send({ error: 'TooManyRequests', retryAfterSec: fail.retryAfterSec, message: `连续输错过多，已锁定 ${Math.ceil(fail.retryAfterSec / 60)} 分钟` });
      }
      return reply.code(401).send({ error: 'Unauthorized', remainingAttempts: fail.remainingAttempts, message: `密码错误（剩余 ${fail.remainingAttempts} 次机会）` });
    }
    rateLimiter.recordSuccess(ip);
    const token = signSessionToken(config.jwtSecret);
    reply.setCookie(SESSION_COOKIE_NAME, token, {
      httpOnly: true, secure: req.protocol === 'https' || config.publicBaseUrl.startsWith('https://'),
      sameSite: 'lax', path: '/', maxAge: 7 * 86400,
    });
    return { ok: true, token };
  });

  app.post('/api/auth/logout', async (_req, reply) => { reply.clearCookie(SESSION_COOKIE_NAME, { path: '/' }); return { ok: true }; });

  app.get('/api/events', auth, async (_req, reply) => {
    reply.hijack();
    reply.raw.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    sseClients.add(reply);
    const write = (ev: string, d: string) => { if (!reply.raw.writableEnded && !reply.raw.destroyed) reply.raw.write(`event: ${ev}\ndata: ${d}\n\n`); };
    const unsub = state.subscribe(({ json }) => write('snapshot', json));
    const hb = setInterval(() => { if (!reply.raw.writableEnded && !reply.raw.destroyed) reply.raw.write(': ping\n\n'); }, 25_000);
    hb.unref();
    const done = () => { clearInterval(hb); unsub(); sseClients.delete(reply); };
    reply.raw.on('close', done); reply.raw.on('error', done);
    try { write('snapshot', (await state.getSnapshot()).json); } catch { /* ignore */ }
  });

  app.get('/api/settings', auth, async () => {
    const [storage, qbitHealth] = await Promise.all([state.getStorageStats(), qbit.checkHealth()]);
    return { settings: db.getSettings(), storage, qbit: qbitHealth };
  });

  app.put('/api/settings', auth, async (req, reply) => {
    const data = parseBody(settingsSchema, req.body, reply, '设置参数无效');
    if (!data) return;
    const updated = db.updateSettings(data);
    onSettingsUpdated?.(); state.invalidateStorage();
    let qbitSynced = false;
    try { await syncQbitSettings(qbit, updated); qbitSynced = true; } catch { /* offline */ }
    return { ok: true, settings: updated, storage: await state.getStorageStats(), qbitSynced };
  });

  app.post('/api/cleanup/run', auth, async (req) => {
    const p = runCleanupSchema.safeParse(req.body ?? {});
    return { ok: true, ...(await cleanup.runCleanupCycle({ forceWatchedNow: p.success ? p.data.forceWatchedNow : false })) };
  });
  app.get('/api/cleanup/logs', auth, async () => ({ logs: db.listCleanupLogs(60) }));
  app.post('/api/trackers/sync', auth, async (_req, reply) => {
    try { return { ok: true, ...(await syncTrackers()) }; }
    catch (err) { return reply.code(502).send({ error: 'TrackerSyncError', message: err instanceof Error ? err.message : '注入公共 Tracker 失败' }); }
  });
  app.post('/api/notifications/test', auth, async () => {
    const res = await notifier.send({ event: 'test', title: 'CloudVideo 通知链路测试', message: 'Telegram / Webhook 通知已连通，后续离线下载完成后将自动推送提醒。' });
    return { ok: res.telegramSent || res.webhookSent, ...res };
  });

  app.get('/api/speedtest/ping', auth, async (_req, reply) => { reply.header('Cache-Control', 'no-store'); return { ok: true, serverTime: Date.now() }; });
  app.get('/api/speedtest/download', auth, async (req, reply) => {
    if (activeSpeedTests >= MAX_SPEEDTESTS) return reply.code(429).send({ error: 'TooManyRequests', message: '并发测速流过多，请稍后再试' });
    const mb = Math.min(100, Math.max(1, Math.round(Number((req.query as { mb?: string }).mb || 20) || 20))), total = mb * CHUNK_SIZE;
    activeSpeedTests++;
    let done = false, rem = total;
    const release = () => { if (!done) { done = true; activeSpeedTests = Math.max(0, activeSpeedTests - 1); } };
    const stream = new Readable({
      highWaterMark: CHUNK_SIZE,
      read() {
        if (rem <= 0) { this.push(null); return; }
        const n = Math.min(rem, CHUNK_SIZE); rem -= n;
        this.push(n === CHUNK_SIZE ? RANDOM_CHUNK : RANDOM_CHUNK.subarray(0, n));
      },
    });
    stream.on('close', release); stream.on('error', release);
    reply.raw.on('close', () => { stream.destroy(); release(); });
    return reply.header('Content-Type', 'application/octet-stream').header('Content-Length', total)
      .header('Cache-Control', 'no-store, no-transform').header('X-Accel-Buffering', 'no').send(stream);
  });
  app.get('/api/speedtest/history', auth, async () => ({ history: db.listSpeedTests(30) }));
  app.post('/api/speedtest/history', auth, async (req, reply) => {
    const d = parseBody(speedTestSchema, req.body, reply, '测速记录参数无效');
    return d ? { ok: true, record: db.addSpeedTest(d) } : undefined;
  });
  app.delete('/api/speedtest/history/:id', auth, async (req, reply) => {
    const id = parsePositiveInt((req.params as { id: string }).id);
    if (!id) return reply.code(400).send({ error: 'Bad Request' });
    db.deleteSpeedTest(id);
    return { ok: true };
  });

  return { closeSseClients: () => { for (const r of sseClients) { try { r.raw.end(); } catch { /* ignore */ } } sseClients.clear(); } };
}
