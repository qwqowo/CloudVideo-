import fs from 'node:fs';
import path from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import { isTestEnv, type AppConfig } from './config.js';
import { AppDatabase } from './db.js';
import { createAuthHook, LoginRateLimiter } from './auth.js';
import { QBittorrentClient, type IQBittorrentClient } from './services/qbittorrent.js';
import { MediaStateStore } from './services/state.js';
import { CleanupService } from './services/cleanup.js';
import { TmdbService } from './services/tmdb.js';
import { HubService, NotifierService, RssService, syncTrackersToQbit } from './services/hub-rss.js';
import { MediaSubscriptionService } from './services/subscriptions.js';
import { registerCoreRoutes } from './routes/core.js';
import { registerLibraryRoutes } from './routes/library.js';
import { killAllFfmpeg, registerStreamRoutes } from './routes/stream.js';
import { registerHubRoutes } from './routes/hub.js';

export interface AppContext {
  app: FastifyInstance; db: AppDatabase; qbit: IQBittorrentClient; state: MediaStateStore;
  cleanup: CleanupService; tmdb: TmdbService; notifier: NotifierService; hub: HubService;
  rss: RssService; subscriptions: MediaSubscriptionService; close: () => Promise<void>;
}

export async function buildApp(
  config: AppConfig,
  overrides: { qbit?: IQBittorrentClient; startScheduler?: boolean; loginRateLimiter?: LoginRateLimiter } = {}
): Promise<AppContext> {
  fs.mkdirSync(config.dataDir, { recursive: true });
  fs.mkdirSync(config.downloadDir, { recursive: true });

  const db = new AppDatabase(path.join(config.dataDir, 'cloudvideo.sqlite'), config.defaults, {
    prowlarrUrl: config.prowlarrUrl, prowlarrApiKey: config.prowlarrApiKey,
  });
  const qbit = overrides.qbit ?? new QBittorrentClient(config.qbitUrl, config.qbitUsername, config.qbitPassword);
  const state = new MediaStateStore(config, db, qbit);
  const notifier = new NotifierService(db, config);
  const tmdb = new TmdbService(db);
  const cleanup = new CleanupService(config, db, qbit, notifier, state);
  state.attach({ cleanup, tmdb });
  const hub = new HubService(db, state, config, tmdb);
  const rss = new RssService(db, hub, notifier, config);
  const subscriptions = new MediaSubscriptionService(db, hub, notifier, config);
  const requireAuth = createAuthHook(config.jwtSecret);

  const app = Fastify({
    logger: !isTestEnv(),
    bodyLimit: 10 * 1024 * 1024,
    trustProxy: config.trustProxy ?? 'loopback',
  });

  app.addHook('onSend', async (_req, reply) => {
    reply.header('X-Content-Type-Options', 'nosniff')
      .header('X-Frame-Options', 'SAMEORIGIN')
      .header('Referrer-Policy', 'strict-origin-when-cross-origin');
  });

  await app.register(cookie);
  await app.register(multipart, { limits: { fileSize: 50 * 1024 * 1024, files: 1 } });

  const core = await registerCoreRoutes(app, {
    config, db, qbit, cleanup, state, notifier,
    syncTrackers: () => syncTrackersToQbit(db, qbit, config),
    requireAuth, rateLimiter: overrides.loginRateLimiter,
    onSettingsUpdated: () => hub.invalidateProwlarrCache(),
  });
  await registerLibraryRoutes(app, { config, db, qbit, cleanup, state, tmdb, requireAuth });
  await registerStreamRoutes(app, { config, db, state, qbit, requireAuth });
  await registerHubRoutes(app, { db, hub, rss, subscriptions, tmdb, state, requireAuth });

  if (fs.existsSync(config.webDistDir)) {
    await app.register(fastifyStatic, { root: config.webDistDir, prefix: '/', wildcard: false });
    app.setNotFoundHandler((req, reply) =>
      req.url.startsWith('/api/')
        ? reply.code(404).send({ error: 'NotFound', message: '接口不存在' })
        : reply.sendFile('index.html')
    );
  }

  if (overrides.startScheduler !== false) {
    state.startSync();
    cleanup.startScheduler(30_000);
    rss.startScheduler(60_000);
    subscriptions.startScheduler(60_000);
  }

  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    state.stopSync(); cleanup.stopScheduler(); rss.stopScheduler(); subscriptions.stopScheduler();
    core.closeSseClients(); killAllFfmpeg();
    await app.close();
    db.close();
  };

  return { app, db, qbit, state, cleanup, tmdb, notifier, hub, rss, subscriptions, close };
}
