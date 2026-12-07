import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppDatabase } from '../db.js';
import { parseBody, parsePositiveInt, validateSafeRegex, type RequireAuthHook } from '../types.js';
import type { HubCategory, HubService, HubSort, RssService } from '../services/hub-rss.js';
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
  deps: { db: AppDatabase; hub: HubService; rss: RssService; state?: MediaStateStore; requireAuth: RequireAuthHook }
): Promise<void> {
  const { db, hub, rss, requireAuth } = deps, auth = { preHandler: requireAuth };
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
    return data ? { ok: true, indexer: db.createTorznabIndexer(data) } : undefined;
  });
  app.put('/api/hub/indexers/:id', auth, byId((id, req, reply) => {
    const data = parseBody(torznabUpdateSchema, req.body, reply, '参数无效');
    if (!data) return;
    const updated = db.updateTorznabIndexer(id, data);
    return updated ? { ok: true, indexer: updated } : reply.code(404).send({ error: 'Not Found', message: '索引源不存在' });
  }, '参数无效'));
  app.delete('/api/hub/indexers/:id', auth, byId((id) => { db.deleteTorznabIndexer(id); return { ok: true }; }));

  app.get('/api/hub/search', auth, async (req, reply) => {
    const q = req.query as { q?: string; category?: string; sort?: string; bilingual?: string }, query = (q.q || '').trim();
    if (!query) return reply.code(400).send({ error: 'Bad Request', message: '请输入要搜索的片名或关键词' });
    return hub.search({ query, category: CATS.includes(q.category as HubCategory) ? (q.category as HubCategory) : 'all', sort: SORTS.includes(q.sort as HubSort) ? (q.sort as HubSort) : 'seeders', bilingual: q.bilingual !== 'false' });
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
}
