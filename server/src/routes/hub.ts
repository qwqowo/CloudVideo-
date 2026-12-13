import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppDatabase } from '../db.js';
import { parseBody, parsePositiveInt, validateSafeRegex, type RequireAuthHook } from '../types.js';
import type { HubCategory, HubService, HubSort, RssService } from '../services/hub-rss.js';
import { applyQualityProfileDefaults, buildSafeTitleRegex, type MediaSubscriptionService } from '../services/subscriptions.js';
import type { TmdbService } from '../services/tmdb.js';
import type { MediaStateStore } from '../services/state.js';

const httpUrl = z.string().trim().url().refine((v) => /^https?:\/\//i.test(v), '仅支持 http(s):// 地址');
const prowlarrConfigSchema = z.object({ prowlarrUrl: httpUrl.or(z.literal('')), prowlarrApiKey: z.string().max(256) });
const prowlarrTestSchema = z.object({ prowlarrUrl: z.string().optional(), prowlarrApiKey: z.string().optional() });
const torznabCreateSchema = z.object({ name: z.string().min(1).max(80), url: httpUrl, apiKey: z.string().max(256).optional().default(''), enabled: z.boolean().optional().default(true) });
const torznabUpdateSchema = torznabCreateSchema.partial();
const tmdbCandidateSchema = z.object({
  tmdbId: z.number().int(), mediaType: z.enum(['movie', 'tv']), title: z.string(), originalTitle: z.string().default(''),
  englishTitle: z.string().optional(), year: z.string().default(''), overview: z.string().default(''), rating: z.number().default(0),
  posterUrl: z.string().default(''), backdropUrl: z.string().default(''), isAnime: z.boolean().optional(),
});
const hubDownloadSchema = z.object({
  magnetUrl: z.string().optional().default(''), downloadUrl: z.string().optional().default(''), title: z.string().max(300).optional().default(''),
  sequential: z.boolean().optional().default(true), bingeMode: z.boolean().optional().default(false),
  bingeWindow: z.number().int().min(1).max(10).optional(), tmdbCandidate: tmdbCandidateSchema.optional(),
});
const rssRuleFields = {
  feedUrl: httpUrl, includeRegex: z.string().max(300).optional().default(''), excludeRegex: z.string().max(300).optional().default(''),
  minSizeMb: z.number().int().min(0).max(500000).optional().default(0), maxSizeMb: z.number().int().min(0).max(500000).optional().default(0),
};
const rssCreateSchema = z.object({
  name: z.string().min(1).max(100), ...rssRuleFields, intervalMin: z.number().int().min(5).max(1440).optional().default(30),
  sequential: z.boolean().optional().default(true), bingeMode: z.boolean().optional().default(false), enabled: z.boolean().optional().default(true),
});
const rssUpdateSchema = rssCreateSchema.partial();
const rssPreviewSchema = z.object({ ...rssRuleFields, subscriptionId: z.number().int().positive().optional() });

const mediaSubCreateSchema = z.object({
  kind: z.enum(['anime', 'tv', 'movie']).default('anime'),
  title: z.string().trim().min(1).max(160),
  originalTitle: z.string().max(160).optional().default(''),
  searchQuery: z.string().max(160).optional().default(''),
  tmdbId: z.number().int().nullable().optional().default(null),
  mediaType: z.enum(['movie', 'tv']).optional(),
  year: z.string().max(10).optional().default(''),
  posterUrl: z.string().max(500).optional().default(''),
  backdropUrl: z.string().max(500).optional().default(''),
  rating: z.number().min(0).max(10).optional().default(0),
  overview: z.string().max(1200).optional().default(''),
  season: z.number().int().min(0).max(99).optional(),
  startEpisode: z.number().int().min(1).max(9999).optional().default(1),
  fansubGroup: z.string().max(200).optional().default(''),
  rssUrl: httpUrl.or(z.literal('')).optional().default(''),
  preferredQuality: z.enum(['4K', '1080P', '720P', 'ANY']).optional().default('1080P'),
  qualityProfile: z.enum(['4k_collector', '1080p_sweetspot', 'fast_upgrade', 'anime_chs', 'custom']).optional().default('custom'),
  preferChineseSub: z.boolean().optional().default(true),
  excludeCam: z.boolean().optional().default(true),
  autoUpgrade: z.boolean().optional().default(false),
  minSeeders: z.number().int().min(0).max(1000).optional(),
  minSizeMb: z.number().int().min(0).max(500000).optional().default(0),
  maxSizeMb: z.number().int().min(0).max(500000).optional().default(0),
  includeRegex: z.string().max(300).optional().default(''),
  excludeRegex: z.string().max(300).optional().default(''),
  intervalMin: z.number().int().min(5).max(1440).optional().default(60),
  bingeMode: z.boolean().optional().default(false),
  status: z.enum(['active', 'paused', 'completed']).optional().default('active'),
});
const mediaSubUpdateSchema = mediaSubCreateSchema.partial();
const mediaSubBatchSchema = z.object({ subscriptions: z.array(mediaSubCreateSchema).min(1).max(30) });
const mediaSubPreviewSchema = mediaSubCreateSchema.extend({ subscriptionId: z.number().int().positive().optional(), bestQualityScore: z.number().int().min(0).optional() });
const parseRssSchema = z.object({ feedUrl: httpUrl });
const DISCOVER_CATS = ['trending', 'movie', 'tv', 'anime', 'upcoming'] as const;

const CATS: HubCategory[] = ['all', 'movies', 'tv', 'anime'];
const SORTS: HubSort[] = ['seeders', 'date', 'size_asc', 'size_desc'];

function checkRules(reply: FastifyReply, inc?: string, exc?: string, minMb?: number, maxMb?: number): boolean {
  const incErr = inc !== undefined ? validateSafeRegex(inc) : null;
  if (incErr) { reply.code(400).send({ error: 'InvalidRegex', message: `包含正则语法错误: ${incErr}` }); return false; }
  const excErr = exc !== undefined ? validateSafeRegex(exc) : null;
  if (excErr) { reply.code(400).send({ error: 'InvalidRegex', message: `排除正则语法错误: ${excErr}` }); return false; }
  if (minMb && maxMb && minMb > maxMb) { reply.code(400).send({ error: 'Bad Request', message: '最小体积不能大于最大体积' }); return false; }
  return true;
}

export async function registerHubRoutes(
  app: FastifyInstance,
  deps: { db: AppDatabase; hub: HubService; rss: RssService; subscriptions: MediaSubscriptionService; tmdb: TmdbService; state?: MediaStateStore; requireAuth: RequireAuthHook }
): Promise<void> {
  const { db, hub, rss, subscriptions, tmdb, requireAuth } = deps, auth = { preHandler: requireAuth };
  if (deps.state) subscriptions.attachState(deps.state);
  subscriptions.attachTmdb(tmdb);
  const byId = (fn: (id: number, req: FastifyRequest, reply: FastifyReply) => unknown, msg = '无效 ID') =>
    async (req: FastifyRequest, reply: FastifyReply) => {
      const id = parsePositiveInt((req.params as { id: string }).id);
      return id ? fn(id, req, reply) : reply.code(400).send({ error: 'Bad Request', message: msg });
    };

  app.get('/api/hub/config', auth, async () => {
    const s = db.getSettings();
    return { prowlarrUrl: s.prowlarrUrl, prowlarrApiKey: s.prowlarrApiKey, prowlarrConfigured: Boolean(s.prowlarrUrl.trim() && s.prowlarrApiKey.trim()), torznabIndexers: db.listTorznabIndexers(), storageLimitGb: s.storageLimitGb };
  });
  app.put('/api/hub/prowlarr', auth, async (req, reply) => {
    const data = parseBody(prowlarrConfigSchema, req.body, reply, 'Prowlarr 地址或 API Key 格式无效');
    if (!data) return;
    const next = db.updateSettings({ prowlarrUrl: data.prowlarrUrl.trim().replace(/\/+$/, ''), prowlarrApiKey: data.prowlarrApiKey.trim() });
    hub.invalidateProwlarrCache();
    return { ok: true, prowlarrUrl: next.prowlarrUrl, prowlarrApiKey: next.prowlarrApiKey, prowlarrConfigured: Boolean(next.prowlarrUrl && next.prowlarrApiKey) };
  });
  app.post('/api/hub/prowlarr/test', auth, async (req) => {
    const p = prowlarrTestSchema.safeParse(req.body ?? {});
    return hub.testProwlarrConnection(p.success ? p.data.prowlarrUrl : undefined, p.success ? p.data.prowlarrApiKey : undefined);
  });

  app.post('/api/hub/indexers', auth, async (req, reply) => {
    const data = parseBody(torznabCreateSchema, req.body, reply, '请填写有效的 Torznab 名称与 URL');
    if (!data) return;
    hub.invalidateProwlarrCache();
    return { ok: true, indexer: db.createTorznabIndexer(data) };
  });
  app.put('/api/hub/indexers/:id', auth, byId((id, req, reply) => {
    const data = parseBody(torznabUpdateSchema, req.body, reply, '参数无效');
    if (!data) return;
    const updated = db.updateTorznabIndexer(id, data);
    if (updated) hub.invalidateProwlarrCache();
    return updated ? { ok: true, indexer: updated } : reply.code(404).send({ error: 'Not Found', message: '索引源不存在' });
  }, '参数无效'));
  app.delete('/api/hub/indexers/:id', auth, byId((id) => { db.deleteTorznabIndexer(id); hub.invalidateProwlarrCache(); return { ok: true }; }));

  app.get('/api/hub/search', auth, async (req, reply) => {
    const q = req.query as { q?: string; altQuery?: string; category?: string; sort?: string; bilingual?: string }, query = (q.q || '').trim();
    if (!query) return reply.code(400).send({ error: 'Bad Request', message: '请输入要搜索的片名或关键词' });
    const altQuery = (q.altQuery || '').trim().slice(0, 160);
    return hub.search({ query, altQuery: altQuery || undefined, category: CATS.includes(q.category as HubCategory) ? (q.category as HubCategory) : 'all', sort: SORTS.includes(q.sort as HubSort) ? (q.sort as HubSort) : 'seeders', bilingual: q.bilingual !== 'false', useCache: true });
  });
  app.post('/api/hub/download', auth, async (req, reply) => {
    const data = parseBody(hubDownloadSchema, req.body, reply, '下载参数无效');
    if (!data) return;
    try { return await hub.pushDownloadToQbit(data as z.infer<typeof hubDownloadSchema>); } catch (err) {
      return reply.code(502).send({ error: 'HubDownloadError', message: err instanceof Error ? err.message : '推送下载失败' });
    }
  });

  app.get('/api/rss/subscriptions', auth, async () => ({ subscriptions: db.listRssSubscriptions() }));
  app.post('/api/rss/subscriptions', auth, async (req, reply) => {
    const data = parseBody(rssCreateSchema, req.body, reply, '订阅规则参数无效，请检查 RSS 地址');
    return data && checkRules(reply, data.includeRegex, data.excludeRegex, data.minSizeMb, data.maxSizeMb) ? { ok: true, subscription: db.createRssSubscription(data) } : undefined;
  });
  app.put('/api/rss/subscriptions/:id', auth, byId((id, req, reply) => {
    const data = parseBody(rssUpdateSchema, req.body, reply, '订阅规则参数无效');
    if (!data || !checkRules(reply, data.includeRegex, data.excludeRegex, data.minSizeMb, data.maxSizeMb)) return;
    const updated = db.updateRssSubscription(id, data);
    return updated ? { ok: true, subscription: updated } : reply.code(404).send({ error: 'Not Found', message: '订阅规则不存在' });
  }, '订阅规则参数无效'));
  app.delete('/api/rss/subscriptions/:id', auth, byId((id) => { db.deleteRssSubscription(id); return { ok: true }; }));
  app.post('/api/rss/preview', auth, async (req, reply) => {
    const data = parseBody(rssPreviewSchema, req.body, reply, '请输入有效的 RSS Feed 地址');
    if (!data || !checkRules(reply, data.includeRegex, data.excludeRegex, data.minSizeMb, data.maxSizeMb)) return;
    try { return await rss.previewFeed(data); } catch (err) {
      return reply.code(502).send({ error: 'RssFetchError', message: err instanceof Error ? err.message : '拉取 RSS 订阅源失败' });
    }
  });
  app.post('/api/rss/subscriptions/:id/run', auth, byId(async (id, _req, reply) => {
    const sub = db.getRssSubscription(id);
    if (!sub) return reply.code(404).send({ error: 'Not Found', message: '订阅规则不存在' });
    return { ok: true, summary: await rss.runSubscription(sub), subscription: db.getRssSubscription(id) };
  }));
  app.get('/api/rss/subscriptions/:id/history', auth, byId((id) => ({ items: db.listRssSeenItems(id, 80) })));

  app.get('/api/discover/calendar', auth, async () => tmdb.getBangumiCalendar());

  app.get('/api/discover', auth, async (req, reply) => {
    const rawCat = String((req.query as { category?: string }).category || 'trending');
    const category = (DISCOVER_CATS as readonly string[]).includes(rawCat) ? (rawCat as (typeof DISCOVER_CATS)[number]) : 'trending';
    const configured = Boolean(db.getSettings().tmdbApiKey.trim());
    if (!configured) {
      return { category, tmdbConfigured: false, source: 'public' as const, items: await tmdb.discoverPublicMedia(category) };
    }
    try { return { category, tmdbConfigured: true, source: 'tmdb' as const, items: await tmdb.discoverMedia(category) }; }
    catch (err) { return reply.code(502).send({ error: 'TmdbDiscoverError', message: err instanceof Error ? err.message : 'TMDB 热门发现加载失败' }); }
  });

  app.get('/api/discover/search', auth, async (req, reply) => {
    const q = String((req.query as { q?: string }).q || '').trim();
    if (!q) return reply.code(400).send({ error: 'Bad Request', message: '请输入搜索片名' });
    const configured = Boolean(db.getSettings().tmdbApiKey.trim());
    if (!configured) {
      return { tmdbConfigured: false, source: 'public' as const, items: await tmdb.searchPublicMedia(q) };
    }
    try { return { tmdbConfigured: true, source: 'tmdb' as const, items: await tmdb.resolveBilingualSuggestions(q) }; }
    catch (err) { return reply.code(502).send({ error: 'TmdbSearchError', message: err instanceof Error ? err.message : 'TMDB 搜索失败' }); }
  });

  app.get('/api/subscriptions', auth, async () => ({ subscriptions: db.listMediaSubscriptions() }));
  app.get('/api/subscriptions/feed', auth, async (req) => {
    const rawLimit = Number((req.query as { limit?: string }).limit || 40);
    const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(100, Math.round(rawLimit))) : 40;
    return { items: db.listMediaSubFeed(limit) };
  });
  app.post('/api/subscriptions', auth, async (req, reply) => {
    const data = parseBody(mediaSubCreateSchema, req.body, reply, '智能订阅参数无效');
    if (!data || !checkRules(reply, data.includeRegex, data.excludeRegex, data.minSizeMb, data.maxSizeMb)) return;
    const prepared = applyQualityProfileDefaults((req.body && typeof req.body === 'object' ? req.body as Record<string, unknown> : {}), data);
    return { ok: true, subscription: db.createMediaSubscription(prepared) };
  });
  app.post('/api/subscriptions/batch', auth, async (req, reply) => {
    const data = parseBody(mediaSubBatchSchema, req.body, reply, '批量订阅参数无效（单次最多 30 条）');
    if (!data) return;
    const rawList = Array.isArray((req.body as { subscriptions?: unknown[] } | null)?.subscriptions)
      ? ((req.body as { subscriptions: unknown[] }).subscriptions)
      : [];
    const rssCount = new Map<string, number>();
    for (const s of db.listMediaSubscriptions()) {
      const u = s.rssUrl.trim().toLowerCase();
      if (u) rssCount.set(u, (rssCount.get(u) || 0) + 1);
    }
    for (const item of data.subscriptions) {
      const u = item.rssUrl.trim().toLowerCase();
      if (u) rssCount.set(u, (rssCount.get(u) || 0) + 1);
    }
    const prepared = [];
    for (let i = 0; i < data.subscriptions.length; i++) {
      const item = data.subscriptions[i];
      if (!checkRules(reply, item.includeRegex, item.excludeRegex, item.minSizeMb, item.maxSizeMb)) return;
      const rawObj = rawList[i] && typeof rawList[i] === 'object' ? rawList[i] as Record<string, unknown> : {};
      const next = applyQualityProfileDefaults(rawObj, item);
      const u = next.rssUrl.trim().toLowerCase();
      // Auto-scope aggregate RSS feeds so batch-imported bangumis only grab their own series
      if (u && (rssCount.get(u) || 0) > 1 && !next.includeRegex.trim()) {
        const autoRe = buildSafeTitleRegex([next.title, next.originalTitle].filter(Boolean));
        if (autoRe) next.includeRegex = autoRe;
      }
      prepared.push(next);
    }
    const { created, skippedTitles } = db.createMediaSubscriptionsBatch(prepared);
    return { ok: true, created, createdCount: created.length, skippedCount: skippedTitles.length, skippedTitles };
  });
  app.post('/api/subscriptions/preview', auth, async (req, reply) => {
    const data = parseBody(mediaSubPreviewSchema, req.body, reply, '试跑参数无效');
    if (!data || !checkRules(reply, data.includeRegex, data.excludeRegex, data.minSizeMb, data.maxSizeMb)) return;
    try { return await subscriptions.previewSubscription(data); }
    catch (err) { return reply.code(502).send({ error: 'SubPreviewError', message: err instanceof Error ? err.message : '试跑匹配失败' }); }
  });
  app.post('/api/subscriptions/parse-rss', auth, async (req, reply) => {
    const data = parseBody(parseRssSchema, req.body, reply, '请输入合法的 RSS 订阅链接');
    if (!data) return;
    try { return { ok: true, analysis: await subscriptions.analyzeRssForBangumi(data.feedUrl) }; }
    catch (err) { return reply.code(502).send({ error: 'RssAnalyzeError', message: err instanceof Error ? err.message : '解析 RSS 失败' }); }
  });
  app.post('/api/subscriptions/run-all', auth, async () => {
    const summaries = await subscriptions.runDueSubscriptions(Date.now(), true);
    return { ok: true, summaries, pushedTotal: summaries.reduce((s, x) => s + x.pushedCount, 0) };
  });
  app.put('/api/subscriptions/:id', auth, byId((id, req, reply) => {
    const data = parseBody(mediaSubUpdateSchema, req.body, reply, '智能订阅参数无效');
    if (!data || !checkRules(reply, data.includeRegex, data.excludeRegex, data.minSizeMb, data.maxSizeMb)) return;
    const updated = db.updateMediaSubscription(id, data);
    return updated ? { ok: true, subscription: updated } : reply.code(404).send({ error: 'Not Found', message: '智能订阅不存在' });
  }, '智能订阅参数无效'));
  app.delete('/api/subscriptions/:id', auth, byId((id) => { db.deleteMediaSubscription(id); return { ok: true }; }));
  app.post('/api/subscriptions/:id/run', auth, byId(async (id, _req, reply) => {
    const sub = db.getMediaSubscription(id);
    if (!sub) return reply.code(404).send({ error: 'Not Found', message: '智能订阅不存在' });
    return { ok: true, summary: await subscriptions.runSubscription(sub), subscription: db.getMediaSubscription(id) };
  }));
  app.get('/api/subscriptions/:id/history', auth, byId((id) => ({ items: db.listMediaSubItems(id, 80) })));
}
