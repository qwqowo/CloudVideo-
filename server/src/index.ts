import { isTestEnv, isWeakDefaultSecret, loadConfig } from './config.js';
import { buildApp } from './app.js';
import { syncQbitSettings } from './services/qbittorrent.js';

async function main() {
  const config = loadConfig();
  const ctx = await buildApp(config);
  if (!isTestEnv() && isWeakDefaultSecret(config)) {
    ctx.app.log.warn('SECURITY WARNING: APP_PASSWORD or JWT_SECRET uses a weak default value!');
  }

  const syncAbort = new AbortController();
  const syncQbitPrefs = async () => {
    for (let i = 0; i < 10 && !syncAbort.signal.aborted; i++) {
      try {
        await syncQbitSettings(ctx.qbit, ctx.db.getSettings());
        ctx.app.log.info('Synced upload/seeding/proxy preferences to qBittorrent');
        return;
      } catch {
        await new Promise<void>((resolve) => {
          const t = setTimeout(resolve, 3000);
          t.unref();
          syncAbort.signal.addEventListener('abort', () => { clearTimeout(t); resolve(); }, { once: true });
        });
      }
    }
    if (!syncAbort.signal.aborted) ctx.app.log.warn('qBittorrent not reachable during startup; will keep retrying on API requests');
  };
  void syncQbitPrefs();

  let closing = false;
  const shutdown = async (signal: string) => {
    if (closing) return;
    closing = true;
    syncAbort.abort();
    ctx.app.log.info(`Received ${signal}, shutting down...`);
    const force = setTimeout(() => process.exit(1), 10_000);
    force.unref();
    try { await ctx.close(); process.exit(0); }
    catch (err) { ctx.app.log.error(err, 'Shutdown error'); process.exit(1); }
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));

  await ctx.app.listen({ port: config.port, host: config.host });
  ctx.app.log.info(`CloudVideo listening on http://${config.host}:${config.port}`);
}

main().catch((err) => { console.error('Fatal startup error:', err); process.exit(1); });
