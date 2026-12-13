import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, describe, it } from 'node:test';
import { buildApp, type AppContext } from '../src/app.js';
import type { AppConfig } from '../src/config.js';
import { AppDatabase } from '../src/db.js';
import type { IQBittorrentClient, QbitTorrent, QbitTorrentFile } from '../src/services/qbittorrent.js';
import { parseReleaseInfo } from '../src/services/subscriptions.js';
import { upscaleItunesArtwork } from '../src/services/tmdb.js';

class MockQbit implements IQBittorrentClient {
  addedMagnets: string[] = [];
  torrents: QbitTorrent[] = [];
  async checkHealth() { return { connected: true, version: 'v5.0.3' }; }
  async listTorrents() { return this.torrents; }
  async getTransferInfo() { return { dlSpeed: 0, upSpeed: 0 }; }
  async getTorrentFiles(_h: string): Promise<QbitTorrentFile[]> { return []; }
  async addMagnet(m: string) { this.addedMagnets.push(m); }
  async addTorrentFile() {}
  async setFilePriority() {}
  async pauseTorrents() {}
  async resumeTorrents() {}
  async toggleSequential() {}
  async toggleFirstLastPiecePrio() {}
  async deleteTorrents() {}
  async setPreferences() {}
  async addTrackers() {}
}

describe('CloudVideo v5.0 AutoBangumi, Zero-Key Discover, Disk Guard & Prefs Suite', () => {
  let tmpDir: string, ctx: AppContext, qbit: MockQbit, cookieHeader = '';
  let mockServer: http.Server, mockUrl = '';
  let prowlarrPhase = 1;
  let bgmCalendarHits = 0;

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-subs-test-'));
    mockServer = http.createServer((req, res) => {
      const u = new URL(req.url || '/', 'http://127.0.0.1');
      if (u.pathname === '/mikan.xml') {
        res.writeHead(200, { 'Content-Type': 'application/xml; charset=utf-8' });
        res.end(`<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>Mikan</title>
          <item><title>[LoliHouse] Sousou no Frieren - 03 [WebRip 1080p HEVC-10bit 简繁].mkv</title><guid>ep3-lh</guid><link>magnet:?xt=urn:btih:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa</link><size>520000000</size></item>
          <item><title>[LoliHouse] Sousou no Frieren - 04 [WebRip 1080p HEVC-10bit 简繁].mkv</title><guid>ep4-lh</guid><link>magnet:?xt=urn:btih:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb</link><size>530000000</size></item>
          <item><title>[ANi] Sousou no Frieren - 04 [1080P][WEB-DL][CHT].mp4</title><guid>ep4-ani</guid><link>magnet:?xt=urn:btih:cccccccccccccccccccccccccccccccccccccccc</link><size>510000000</size></item>
          <item><title>[LoliHouse] Sousou no Frieren - 05 [WebRip 1080p HEVC-10bit 简繁].mkv</title><guid>ep5-lh</guid><link>magnet:?xt=urn:btih:dddddddddddddddddddddddddddddddddddddddd</link><size>540000000</size></item>
        </channel></rss>`);
        return;
      }
      if (u.pathname === '/aggregate.xml') {
        res.writeHead(200, { 'Content-Type': 'application/xml; charset=utf-8' });
        res.end(`<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>Mikan MyBangumi Aggregate</title>
          <item><title>[LoliHouse] Sousou no Frieren - 03 [WebRip 1080p HEVC-10bit 简繁].mkv</title><guid>agg-f3</guid><link>magnet:?xt=urn:btih:a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1</link><size>520000000</size></item>
          <item><title>[ANi] Sousou no Frieren - 04 [1080P][WEB-DL][CHT].mp4</title><guid>agg-f4</guid><link>magnet:?xt=urn:btih:a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2</link><size>510000000</size></item>
          <item><title>【喵萌奶茶屋】★04月新番★[葬送的芙莉莲 / Sousou no Frieren][05][1080p][简日双语]</title><guid>agg-f5</guid><link>magnet:?xt=urn:btih:a3a3a3a3a3a3a3a3a3a3a3a3a3a3a3a3a3a3a3a3</link><size>530000000</size></item>
          <item><title>[Sakurato] Dungeon Meshi [08][HEVC-10bit 1080P AAC][CHS&amp;CHT]</title><guid>agg-d8</guid><link>magnet:?xt=urn:btih:b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1</link><size>480000000</size></item>
          <item><title>[LoliHouse] 迷宫饭 / Dungeon Meshi - 09 [WebRip 1080p HEVC-10bit 简繁内封字幕]</title><guid>agg-d9</guid><link>magnet:?xt=urn:btih:b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2</link><size>490000000</size></item>
          <item><title>【幻樱字幕组】【10月新番】【胆大党】【01】【GB_MP4】【1920X1080】</title><guid>agg-c1</guid><link>magnet:?xt=urn:btih:c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1</link><size>450000000</size></item>
          <item><title>[Lilith-Raws] 胆大党 / Dandadan - 02 [Baha][WEB-DL][1080p][AVC AAC][CHT][MP4]</title><guid>agg-c2</guid><link>magnet:?xt=urn:btih:c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2</link><size>460000000</size></item>
        </channel></rss>`);
        return;
      }
      if (u.pathname === '/calendar') {
        bgmCalendarHits++;
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify([
          {
            weekday: { id: 5, cn: '星期五', en: 'Fri', ja: '金曜日' },
            items: [
              { id: 400602, name: '葬送のフリーレン', name_cn: '葬送的芙莉莲', air_date: '2023-09-29', summary: '勇者一行打倒魔王之后的故事', rating: { score: 8.6 }, images: { large: 'http://lain.bgm.tv/pic/cover/l/frieren.jpg', common: 'http://lain.bgm.tv/pic/cover/c/frieren.jpg' } },
              { id: 425998, name: 'ダンダダン', name_cn: '胆大党', air_date: '2024-10-04', summary: '幽灵与外星人的青春奇谭', rating: { score: 8.1 }, images: { common: 'http://lain.bgm.tv/pic/cover/c/dandadan.jpg' } },
            ],
          },
          {
            weekday: { id: 4, cn: '星期四', en: 'Thu', ja: '木曜日' },
            items: [
              { id: 395378, name: 'ダンジョン飯', name_cn: '迷宫饭', air_date: '2024-01-04', summary: '在迷宫中烹饪魔物料理', rating: { score: 8.4 }, images: { large: 'http://lain.bgm.tv/pic/cover/l/meshi.jpg' } },
            ],
          },
        ]));
        return;
      }
      if (u.pathname.startsWith('/search/subject/')) {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({
          results: 1,
          list: [
            { id: 400602, name: '葬送のフリーレン', name_cn: '葬送的芙莉莲', air_date: '2023-09-29', summary: '高分奇幻新番', rating: { score: 8.6 }, images: { large: 'http://lain.bgm.tv/pic/cover/l/frieren.jpg' } },
          ],
        }));
        return;
      }
      if (u.pathname === '/cn/rss/topmovies/limit=24/json') {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({
          feed: {
            entry: [
              {
                'im:name': { label: '沙丘2' },
                'im:image': [
                  { label: 'https://is1-ssl.mzstatic.com/image/thumb/Video/60x60bb.jpg' },
                  { label: 'https://is1-ssl.mzstatic.com/image/thumb/Video/170x170bb.jpg' },
                ],
                summary: { label: '保罗与弗雷曼人联手抗衡哈克南家族' },
                'im:releaseDate': { label: '2024-03-08T00:00:00-07:00' },
                id: { label: 'https://itunes.apple.com/cn/movie/id1734769221', attributes: { 'im:id': '1734769221' } },
                category: { attributes: { label: '科幻与奇幻' } },
              },
              {
                'im:name': { label: '星际穿越' },
                'im:image': [{ label: 'https://is1-ssl.mzstatic.com/image/thumb/Video/170x170.png' }],
                summary: { label: '穿越虫洞寻找人类新家园' },
                'im:releaseDate': { label: '2014-11-07T00:00:00-07:00' },
                id: { label: 'https://itunes.apple.com/cn/movie/id960891136', attributes: { 'im:id': '960891136' } },
                category: { attributes: { label: '科幻' } },
              },
            ],
          },
        }));
        return;
      }
      if (u.pathname === '/search') {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({
          resultCount: 1,
          results: [
            {
              trackId: 1734769221, trackName: '沙丘2', trackCensoredName: 'Dune: Part Two',
              releaseDate: '2024-03-08T08:00:00Z', longDescription: '科幻史诗续作',
              artworkUrl100: 'https://is1-ssl.mzstatic.com/image/thumb/Video/100x100bb.jpg',
              primaryGenreName: '科幻与奇幻',
            },
          ],
        }));
        return;
      }
      if (u.pathname === '/api/v1/indexer') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify([{ id: 1, name: 'MockPT', protocol: 'torrent', enable: true }]));
        return;
      }
      if (u.pathname === '/api/v1/search') {
        const items: any[] = [
          { title: 'Dune.Part.Two.2024.1080p.HDCAM.x264-FAKE', indexer: 'MockPT', size: 2_000_000_000, seeders: 120, leechers: 20, magnetUrl: 'magnet:?xt=urn:btih:1111111111111111111111111111111111111111', infoHash: '1111111111111111111111111111111111111111' },
          { title: 'Dune.Part.Two.2024.1080p.WEB-DL.DDP5.1.H265.CHS', indexer: 'MockPT', size: 6_500_000_000, seeders: 25, leechers: 4, magnetUrl: 'magnet:?xt=urn:btih:2222222222222222222222222222222222222222', infoHash: '2222222222222222222222222222222222222222' },
        ];
        if (prowlarrPhase >= 2) {
          items.push({
            title: 'Dune.Part.Two.2024.2160p.UHD.BluRay.REMUX.HDR.DV.HEVC.CHS', indexer: 'MockPT', size: 18_000_000_000, seeders: 40, leechers: 8,
            magnetUrl: 'magnet:?xt=urn:btih:3333333333333333333333333333333333333333', infoHash: '3333333333333333333333333333333333333333',
          });
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(items));
        return;
      }
      if (u.pathname === '/trending/all/week' || u.pathname === '/discover/tv') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          results: [{ id: 693134, media_type: 'movie', title: '沙丘2', original_title: 'Dune: Part Two', release_date: '2024-02-27', vote_average: 8.3, overview: '保罗·厄崔迪与弗雷曼人联手复仇', poster_path: '/dune2.jpg', backdrop_path: '/dune2-bg.jpg', genre_ids: [878, 12] }],
        }));
        return;
      }
      res.writeHead(404); res.end('not found');
    });
    await new Promise<void>((r) => mockServer.listen(0, '127.0.0.1', r));
    const addr = mockServer.address() as { port: number };
    mockUrl = `http://127.0.0.1:${addr.port}`;
    process.env.TMDB_API_BASE = mockUrl;
    process.env.BGM_API_BASE = mockUrl;
    process.env.ITUNES_API_BASE = mockUrl;

    qbit = new MockQbit();
    const cfg: AppConfig = {
      port: 0, appPassword: 'test-password', jwtSecret: 'test-secret-0123456789abcdef0123456789',
      qbitUrl: 'http://127.0.0.1:8080', qbitUsername: '', qbitPassword: '',
      prowlarrUrl: mockUrl, prowlarrApiKey: 'mock-prowlarr-key',
      downloadDir: path.join(tmpDir, 'dl'), dataDir: path.join(tmpDir, 'data'), webDistDir: path.join(tmpDir, 'web'),
      publicBaseUrl: '', allowPrivateNetworkUrls: true,
      defaults: { storageLimitGb: 50, autoDeleteDelayHours: 24, watchedThreshold: 0.9, uploadLimitKbps: 512, autoCleanupEnabled: true, stopSeedingOnComplete: true },
    };
    ctx = await buildApp(cfg, { qbit, startScheduler: false });
    const login = await ctx.app.inject({ method: 'POST', url: '/api/auth/login', payload: { password: 'test-password' } });
    cookieHeader = String(login.headers['set-cookie'] || '').split(';')[0];
  });

  after(async () => {
    delete process.env.TMDB_API_BASE;
    delete process.env.BGM_API_BASE;
    delete process.env.ITUNES_API_BASE;
    await ctx.close();
    await new Promise<void>((r) => mockServer.close(() => r()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('parses anime, TV, batch, CAM, and 4K REMUX release titles accurately', () => {
    const a1 = parseReleaseInfo('[LoliHouse] Sousou no Frieren - 05 [WebRip 1080p HEVC-10bit AAC ASSx2].mkv', 30);
    assert.equal(a1.fansub, 'LoliHouse');
    assert.equal(a1.episode, 5);
    assert.equal(a1.resolution, '1080P');
    assert.equal(a1.codec, 'HEVC');
    assert.equal(a1.isBatch, false);

    const a2 = parseReleaseInfo('【喵萌奶茶屋】★04月新番★[葬送的芙莉莲][12][1080p][简日双语]', 15);
    assert.equal(a2.fansub, '喵萌奶茶屋');
    assert.equal(a2.episode, 12);
    assert.equal(a2.hasChineseSub, true);

    const tv = parseReleaseInfo('Shogun.2024.S01E04.2160p.WEB-DL.DDP5.1.DV.HDR.H.265-NTb', 50);
    assert.equal(tv.season, 1);
    assert.equal(tv.episode, 4);
    assert.equal(tv.resolution, '4K');
    assert.equal(tv.hdr, true);

    const batch = parseReleaseInfo('[LoliHouse] Frieren [01-28 合集][1080p]', 20);
    assert.equal(batch.isBatch, true);
    assert.equal(batch.episode, null);

    const cam = parseReleaseInfo('Dune.Part.Two.2024.1080p.HDCAM.V2.x264', 100);
    assert.equal(cam.isCam, true);

    const remux = parseReleaseInfo('Blade.Runner.2049.2017.2160p.UHD.BluRay.REMUX.HEVC.CHS', 40);
    assert.equal(remux.isCam, false);
    assert.equal(remux.episode, null);
    assert.equal(remux.resolution, '4K');
    assert.equal(remux.source, 'REMUX');
    assert.ok(remux.qualityScore > cam.qualityScore + 300);
  });

  it('auto-analyzes RSS bangumi feeds (AutoBangumi style) and rejects metadata SSRF', async () => {
    const res = await ctx.app.inject({
      method: 'POST', url: '/api/subscriptions/parse-rss', headers: { cookie: cookieHeader },
      payload: { feedUrl: `${mockUrl}/mikan.xml` },
    });
    assert.equal(res.statusCode, 200);
    const body = res.json();
    assert.equal(body.ok, true);
    assert.equal(body.analysis.suggestedKind, 'anime');
    assert.ok(body.analysis.fansubGroups.includes('LoliHouse'));
    assert.equal(body.analysis.hasChineseSub, true);

    const ssrf = await ctx.app.inject({
      method: 'POST', url: '/api/subscriptions/parse-rss', headers: { cookie: cookieHeader },
      payload: { feedUrl: 'http://169.254.169.254/latest/meta-data/' },
    });
    assert.equal(ssrf.statusCode, 502);
  });

  it('runs Anime Auto-Subscribe with startEpisode, fansub filter, and cross-release episode deduplication', async () => {
    const created = await ctx.app.inject({
      method: 'POST', url: '/api/subscriptions', headers: { cookie: cookieHeader },
      payload: {
        kind: 'anime', title: '葬送的芙莉莲', originalTitle: 'Sousou no Frieren',
        rssUrl: `${mockUrl}/mikan.xml`, fansubGroup: 'LoliHouse', startEpisode: 4, preferredQuality: '1080P',
      },
    });
    assert.equal(created.statusCode, 200);
    const subId = created.json().subscription.id;

    // Dry-run preview should select E04 and E05 (skip E03 < startEpisode and skip ANi E04)
    const prev = await ctx.app.inject({
      method: 'POST', url: '/api/subscriptions/preview', headers: { cookie: cookieHeader },
      payload: { kind: 'anime', title: '葬送的芙莉莲', rssUrl: `${mockUrl}/mikan.xml`, fansubGroup: 'LoliHouse', startEpisode: 4, subscriptionId: subId },
    });
    assert.equal(prev.statusCode, 200);
    assert.equal(prev.json().selectedCount, 2);

    // Run 1 pushes E04 & E05
    qbit.addedMagnets = [];
    const run1 = await ctx.app.inject({ method: 'POST', url: `/api/subscriptions/${subId}/run`, headers: { cookie: cookieHeader } });
    assert.equal(run1.statusCode, 200);
    assert.equal(run1.json().summary.pushedCount, 2);
    assert.equal(run1.json().subscription.lastEpisode, 5);
    assert.equal(qbit.addedMagnets.length, 2);

    // Run 2 deduplicates cleanly -> 0 pushed
    const run2 = await ctx.app.inject({ method: 'POST', url: `/api/subscriptions/${subId}/run`, headers: { cookie: cookieHeader } });
    assert.equal(run2.statusCode, 200);
    assert.equal(run2.json().summary.pushedCount, 0);

    const hist = await ctx.app.inject({ method: 'GET', url: `/api/subscriptions/${subId}/history`, headers: { cookie: cookieHeader } });
    assert.equal(hist.statusCode, 200);
    assert.equal(hist.json().items.length, 2);
  });

  it('runs Movie Auto-Subscribe with CAM rejection, 1080P grab, 4K REMUX auto-upgrade, and TMDB bind', async () => {
    prowlarrPhase = 1;
    const created = await ctx.app.inject({
      method: 'POST', url: '/api/subscriptions', headers: { cookie: cookieHeader },
      payload: {
        kind: 'movie', title: '沙丘2', originalTitle: 'Dune Part Two', year: '2024', tmdbId: 693134,
        posterUrl: '/dune2.jpg', preferredQuality: '4K', excludeCam: true, autoUpgrade: true, minSeeders: 5,
      },
    });
    assert.equal(created.statusCode, 200);
    const subId = created.json().subscription.id;

    // Phase 1: rejects HDCAM (120 seeders), grabs 1080p WEB-DL, stays active waiting for 4K
    qbit.addedMagnets = [];
    const r1 = await ctx.app.inject({ method: 'POST', url: `/api/subscriptions/${subId}/run`, headers: { cookie: cookieHeader } });
    assert.equal(r1.statusCode, 200);
    assert.equal(r1.json().summary.pushedCount, 1);
    assert.equal(r1.json().summary.upgraded, false);
    assert.equal(r1.json().subscription.status, 'active');
    assert.ok(qbit.addedMagnets[0].includes('2222222222'));
    assert.equal(ctx.db.getTmdbCache('2222222222222222222222222222222222222222')?.tmdbId, 693134);

    // Phase 2: 4K UHD BluRay REMUX drops -> auto-upgrades and marks completed!
    prowlarrPhase = 2;
    qbit.addedMagnets = [];
    const r2 = await ctx.app.inject({ method: 'POST', url: `/api/subscriptions/${subId}/run`, headers: { cookie: cookieHeader } });
    assert.equal(r2.statusCode, 200);
    assert.equal(r2.json().summary.pushedCount, 1);
    assert.equal(r2.json().summary.upgraded, true);
    assert.equal(r2.json().summary.completed, true);
    assert.equal(r2.json().subscription.status, 'completed');
    assert.ok(qbit.addedMagnets[0].includes('3333333333'));
  });

  it('serves TMDB Discover and Personal Cinema Telemetry Stats', async () => {
    ctx.db.updateSettings({ tmdbApiKey: 'mock-tmdb-key' });
    const disc = await ctx.app.inject({ method: 'GET', url: '/api/discover?category=trending', headers: { cookie: cookieHeader } });
    assert.equal(disc.statusCode, 200);
    assert.equal(disc.json().tmdbConfigured, true);
    assert.equal(disc.json().source, 'tmdb');
    assert.equal(disc.json().items[0].title, '沙丘2');

    ctx.db.upsertWatchHistory({ torrentHash: 'abcd1234', fileIndex: 0, title: '沙丘2', fileName: 'dune2.mkv', durationSec: 7200, positionSec: 7200, progress: 1, completed: true });
    ctx.db.addCleanupLog({ torrentHash: 'abcd1234', relativePath: 'dune2.mkv', reason: 'auto', freedBytes: 10 * 1024 ** 3 });

    const stats = await ctx.app.inject({ method: 'GET', url: '/api/stats', headers: { cookie: cookieHeader } });
    assert.equal(stats.statusCode, 200);
    const s = stats.json().stats;
    assert.equal(s.totalWatchedCount, 1);
    assert.equal(s.completedCount, 1);
    assert.equal(s.totalWatchSec, 7200);
    assert.equal(s.totalFreedBytes, 10 * 1024 ** 3);
    assert.ok(s.activeSubscriptions >= 1);
  });

  it('serves Zero-Key Bangumi.tv Broadcast Calendar (cached) and Live Public Discover & Search without TMDB Key', async () => {
    ctx.db.updateSettings({ tmdbApiKey: '' });
    assert.equal(
      upscaleItunesArtwork('https://is1-ssl.mzstatic.com/image/thumb/Video/170x170bb.jpg'),
      'https://is1-ssl.mzstatic.com/image/thumb/Video/600x900bb.jpg'
    );
    assert.equal(
      upscaleItunesArtwork('https://is1-ssl.mzstatic.com/image/thumb/Video/170x170.png'),
      'https://is1-ssl.mzstatic.com/image/thumb/Video/600x900bb.png'
    );

    const cal1 = await ctx.app.inject({ method: 'GET', url: '/api/discover/calendar', headers: { cookie: cookieHeader } });
    assert.equal(cal1.statusCode, 200);
    const calBody = cal1.json();
    assert.equal(calBody.source, 'bangumi');
    assert.equal(calBody.days.length, 7);
    assert.equal(calBody.days.filter((d: any) => d.isToday).length, 1);
    const fri = calBody.days.find((d: any) => d.weekday === 5);
    assert.equal(fri.weekdayLabel, '周五');
    assert.equal(fri.items[0].title, '葬送的芙莉莲');
    assert.equal(fri.items[0].originalTitle, '葬送のフリーレン');
    assert.equal(fri.items[0].posterUrl, 'https://lain.bgm.tv/pic/cover/l/frieren.jpg');
    assert.equal(fri.items[0].rating, 8.6);
    assert.equal(fri.items[0].bangumiId, 400602);
    assert.equal(fri.items[0].airDate, '2023-09-29');

    // Second request uses 1-hour RAM cache
    const hitsAfterFirst = bgmCalendarHits;
    const cal2 = await ctx.app.inject({ method: 'GET', url: '/api/discover/calendar', headers: { cookie: cookieHeader } });
    assert.equal(cal2.statusCode, 200);
    assert.equal(bgmCalendarHits, hitsAfterFirst);

    // Zero-key Discover: anime sorted by rating desc
    const dAnime = await ctx.app.inject({ method: 'GET', url: '/api/discover?category=anime', headers: { cookie: cookieHeader } });
    assert.equal(dAnime.statusCode, 200);
    assert.equal(dAnime.json().tmdbConfigured, false);
    assert.equal(dAnime.json().source, 'public');
    assert.equal(dAnime.json().items[0].title, '葬送的芙莉莲');
    assert.equal(dAnime.json().items[1].title, '迷宫饭');
    assert.equal(dAnime.json().items[2].title, '胆大党');

    // Zero-key Discover: movie from Apple iTunes RSS with upscaled 600x900bb HD posters
    const dMovie = await ctx.app.inject({ method: 'GET', url: '/api/discover?category=movie', headers: { cookie: cookieHeader } });
    assert.equal(dMovie.statusCode, 200);
    assert.equal(dMovie.json().source, 'public');
    assert.equal(dMovie.json().items[0].title, '沙丘2');
    assert.ok(dMovie.json().items[0].posterUrl.includes('600x900bb.jpg'));
    assert.ok(dMovie.json().items[1].posterUrl.includes('600x900bb.png'));

    // Zero-key Discover: trending interleaves movies + seasonal anime
    const dTrending = await ctx.app.inject({ method: 'GET', url: '/api/discover?category=trending', headers: { cookie: cookieHeader } });
    assert.equal(dTrending.statusCode, 200);
    assert.equal(dTrending.json().source, 'public');
    const sources = new Set(dTrending.json().items.map((i: any) => i.source));
    assert.ok(sources.has('bangumi') && sources.has('itunes'));

    // Zero-key Search: combines Bangumi subject search + Apple iTunes movie search
    const dSearch = await ctx.app.inject({ method: 'GET', url: `/api/discover/search?q=${encodeURIComponent('芙莉莲')}`, headers: { cookie: cookieHeader } });
    assert.equal(dSearch.statusCode, 200);
    assert.equal(dSearch.json().tmdbConfigured, false);
    assert.equal(dSearch.json().source, 'public');
    assert.ok(dSearch.json().items.some((i: any) => i.title === '葬送的芙莉莲' && i.source === 'bangumi'));
    assert.ok(dSearch.json().items.some((i: any) => i.title === '沙丘2' && i.source === 'itunes' && i.posterUrl.includes('600x900bb')));
  });

  it('clusters multi-bangumi aggregate RSS feeds, enriches covers, and batch-imports in a single tx with dedup & isolation', async () => {
    const parsed = await ctx.app.inject({
      method: 'POST', url: '/api/subscriptions/parse-rss', headers: { cookie: cookieHeader },
      payload: { feedUrl: `${mockUrl}/aggregate.xml` },
    });
    assert.equal(parsed.statusCode, 200);
    const analysis = parsed.json().analysis;
    assert.equal(analysis.sampleCount, 7);
    assert.equal(analysis.bangumis.length, 3);

    const frieren = analysis.bangumis.find((b: any) => b.title === '葬送的芙莉莲');
    const meshi = analysis.bangumis.find((b: any) => b.title === '迷宫饭');
    const dandadan = analysis.bangumis.find((b: any) => b.title === '胆大党');
    assert.ok(frieren && meshi && dandadan, 'Expected all 3 distinct series clustered');
    assert.equal(frieren.itemCount, 3);
    assert.equal(frieren.minEpisode, 3);
    assert.equal(frieren.maxEpisode, 5);
    assert.equal(frieren.posterUrl, 'https://lain.bgm.tv/pic/cover/l/frieren.jpg');
    assert.equal(frieren.rating, 8.6);
    assert.equal(meshi.itemCount, 2);
    assert.equal(meshi.minEpisode, 8);
    assert.equal(meshi.maxEpisode, 9);
    assert.equal(dandadan.itemCount, 2);
    assert.equal(dandadan.minEpisode, 1);
    assert.equal(dandadan.maxEpisode, 2);

    // Invalid regex inside batch rejects whole request with 400
    const badBatch = await ctx.app.inject({
      method: 'POST', url: '/api/subscriptions/batch', headers: { cookie: cookieHeader },
      payload: { subscriptions: [{ kind: 'anime', title: 'ReDoS Test', includeRegex: '(a+)+$' }] },
    });
    assert.equal(badBatch.statusCode, 400);

    // Batch import all 3 clustered bangumis with qualityProfile
    const batchPayload = {
      subscriptions: analysis.bangumis.map((b: any) => ({
        kind: b.suggestedKind,
        title: b.title,
        originalTitle: b.originalTitle || '',
        rssUrl: `${mockUrl}/aggregate.xml`,
        fansubGroup: '',
        qualityProfile: 'anime_chs',
        posterUrl: b.posterUrl,
        rating: b.rating,
      })),
    };
    const batch1 = await ctx.app.inject({
      method: 'POST', url: '/api/subscriptions/batch', headers: { cookie: cookieHeader },
      payload: batchPayload,
    });
    assert.equal(batch1.statusCode, 200);
    assert.equal(batch1.json().createdCount, 3);
    assert.equal(batch1.json().skippedCount, 0);
    const createdMeshi = batch1.json().created.find((s: any) => s.title === '迷宫饭');
    assert.equal(createdMeshi.qualityProfile, 'anime_chs');
    assert.equal(createdMeshi.bingeMode, true);
    assert.ok(createdMeshi.includeRegex.length > 0, 'Aggregate RSS batch item should auto-scope includeRegex');

    // Re-importing same batch deduplicates cleanly
    const batch2 = await ctx.app.inject({
      method: 'POST', url: '/api/subscriptions/batch', headers: { cookie: cookieHeader },
      payload: batchPayload,
    });
    assert.equal(batch2.statusCode, 200);
    assert.equal(batch2.json().createdCount, 0);
    assert.equal(batch2.json().skippedCount, 3);

    // Running only the Dungeon Meshi subscription grabs ONLY its 2 episodes (E08, E09), not Frieren or Dandadan!
    qbit.addedMagnets = [];
    const runMeshi = await ctx.app.inject({ method: 'POST', url: `/api/subscriptions/${createdMeshi.id}/run`, headers: { cookie: cookieHeader } });
    assert.equal(runMeshi.statusCode, 200);
    assert.equal(runMeshi.json().summary.pushedCount, 2);
    assert.equal(runMeshi.json().subscription.lastEpisode, 9);
    assert.ok(qbit.addedMagnets.every((m) => m.includes('b1b1b1') || m.includes('b2b2b2')));
  });

  it('guards movie autoUpgrade when disk usage >= 92% and serves global /api/subscriptions/feed', async () => {
    prowlarrPhase = 1;
    const created = await ctx.app.inject({
      method: 'POST', url: '/api/subscriptions', headers: { cookie: cookieHeader },
      payload: {
        kind: 'movie', title: '沙丘2 磁盘保护测试', originalTitle: 'Dune Part Two', year: '2024',
        posterUrl: '/dune2-guard.jpg', qualityProfile: '4k_collector', minSeeders: 5,
      },
    });
    assert.equal(created.statusCode, 200);
    const sub = created.json().subscription;
    assert.equal(sub.qualityProfile, '4k_collector');
    assert.equal(sub.preferredQuality, '4K');
    assert.equal(sub.autoUpgrade, true);

    // Phase 1: grab 1080p initial release (bestQualityScore becomes > 0, status stays active)
    qbit.addedMagnets = [];
    const r1 = await ctx.app.inject({ method: 'POST', url: `/api/subscriptions/${sub.id}/run`, headers: { cookie: cookieHeader } });
    assert.equal(r1.statusCode, 200);
    assert.equal(r1.json().summary.pushedCount, 1);

    // Push disk usage >= 92% by writing a 1MB file and setting storageLimitGb to 0.0005 (~536KB)
    const dummyPath = path.join(tmpDir, 'dl', 'fill.bin');
    fs.writeFileSync(dummyPath, Buffer.alloc(1024 * 1024, 1));
    ctx.db.updateSettings({ storageLimitGb: 0.0005 });
    ctx.state.invalidateStorage();

    // Phase 2 under disk pressure: 4K REMUX drops -> MUST defer upgrade with clear reason!
    prowlarrPhase = 2;
    qbit.addedMagnets = [];
    const rDeferred = await ctx.app.inject({ method: 'POST', url: `/api/subscriptions/${sub.id}/run`, headers: { cookie: cookieHeader } });
    assert.equal(rDeferred.statusCode, 200);
    assert.equal(rDeferred.json().summary.pushedCount, 0);
    assert.equal(rDeferred.json().summary.upgraded, false);
    assert.equal(rDeferred.json().summary.deferredReason, '磁盘水位过高，暂缓洗版');
    assert.equal(qbit.addedMagnets.length, 0);

    // Feed shows the deferred upgrade entry joined with subscription metadata
    const feed1 = await ctx.app.inject({ method: 'GET', url: '/api/subscriptions/feed', headers: { cookie: cookieHeader } });
    assert.equal(feed1.statusCode, 200);
    const feedItems1 = feed1.json().items;
    assert.ok(feedItems1.length >= 1);
    const deferredItem = feedItems1.find((it: any) => it.subscriptionId === sub.id && it.reason === '磁盘水位过高，暂缓洗版');
    assert.ok(deferredItem, 'Expected deferred upgrade item in /api/subscriptions/feed');
    assert.equal(deferredItem.pushed, false);
    assert.equal(deferredItem.subscriptionTitle, '沙丘2 磁盘保护测试');
    assert.equal(deferredItem.subscriptionKind, 'movie');
    assert.equal(deferredItem.posterUrl, '/dune2-guard.jpg');

    // Free disk headroom -> next run immediately upgrades to 4K REMUX!
    fs.rmSync(dummyPath, { force: true });
    ctx.db.updateSettings({ storageLimitGb: 50 });
    ctx.state.invalidateStorage();
    const rUpgraded = await ctx.app.inject({ method: 'POST', url: `/api/subscriptions/${sub.id}/run`, headers: { cookie: cookieHeader } });
    assert.equal(rUpgraded.statusCode, 200);
    assert.equal(rUpgraded.json().summary.pushedCount, 1);
    assert.equal(rUpgraded.json().summary.upgraded, true);
    assert.equal(rUpgraded.json().summary.completed, true);
  });

  it('persists personal favorites, per-series skip-intro prefs (clamped 10..300), and migrates legacy DBs', async () => {
    // Favorites CRUD
    const f0 = await ctx.app.inject({ method: 'GET', url: '/api/favorites', headers: { cookie: cookieHeader } });
    assert.equal(f0.statusCode, 200);
    assert.deepEqual(f0.json().hashes, []);

    const f1 = await ctx.app.inject({
      method: 'POST', url: '/api/favorites/DeadBeef1234', headers: { cookie: cookieHeader },
      payload: { favorite: true },
    });
    assert.equal(f1.statusCode, 200);
    assert.equal(f1.json().ok, true);
    assert.equal(f1.json().favorite, true);
    assert.deepEqual(f1.json().hashes, ['deadbeef1234']);

    const statsAfterFav = await ctx.app.inject({ method: 'GET', url: '/api/stats', headers: { cookie: cookieHeader } });
    assert.equal(statsAfterFav.json().stats.favoritesCount, 1);

    const f2 = await ctx.app.inject({
      method: 'POST', url: '/api/favorites/deadbeef1234', headers: { cookie: cookieHeader },
      payload: { favorite: false },
    });
    assert.equal(f2.statusCode, 200);
    assert.deepEqual(f2.json().hashes, []);

    // Per-series skip-intro memory with clamping 10..300
    const p0 = await ctx.app.inject({ method: 'GET', url: '/api/media/deadbeef1234/prefs', headers: { cookie: cookieHeader } });
    assert.equal(p0.statusCode, 200);
    assert.equal(p0.json().skipIntroSec, 85);

    const p1 = await ctx.app.inject({
      method: 'PUT', url: '/api/media/deadbeef1234/prefs', headers: { cookie: cookieHeader },
      payload: { skipIntroSec: 105 },
    });
    assert.equal(p1.statusCode, 200);
    assert.equal(p1.json().skipIntroSec, 105);

    const pLow = await ctx.app.inject({
      method: 'PUT', url: '/api/media/deadbeef1234/prefs', headers: { cookie: cookieHeader },
      payload: { skipIntroSec: 0 },
    });
    assert.equal(pLow.json().skipIntroSec, 10);

    const pHigh = await ctx.app.inject({
      method: 'PUT', url: '/api/media/deadbeef1234/prefs', headers: { cookie: cookieHeader },
      payload: { skipIntroSec: 999 },
    });
    assert.equal(pHigh.json().skipIntroSec, 300);

    // Graceful calendar fallback when Bangumi upstream fails
    const prevBgm = process.env.BGM_API_BASE;
    process.env.BGM_API_BASE = `${mockUrl}/broken-bgm`;
    const calErr = await ctx.app.inject({ method: 'GET', url: '/api/discover/calendar', headers: { cookie: cookieHeader } });
    process.env.BGM_API_BASE = prevBgm;
    assert.equal(calErr.statusCode, 200);
    assert.equal(calErr.json().days.length, 7);
    assert.ok(typeof calErr.json().error === 'string' && calErr.json().error.length > 0);

    const pCheck = await ctx.app.inject({ method: 'GET', url: '/api/media/deadbeef1234/prefs', headers: { cookie: cookieHeader } });
    assert.equal(pCheck.json().skipIntroSec, 300);

    // Safe ALTER TABLE migration on legacy SQLite DB missing quality_profile column
    const legacyDbPath = path.join(tmpDir, 'legacy.sqlite');
    const rawDb = new DatabaseSync(legacyDbPath);
    rawDb.exec(`CREATE TABLE media_subscriptions (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL DEFAULT 'anime', title TEXT NOT NULL, original_title TEXT NOT NULL DEFAULT '', search_query TEXT NOT NULL DEFAULT '', tmdb_id INTEGER, media_type TEXT NOT NULL DEFAULT 'tv', year TEXT NOT NULL DEFAULT '', poster_url TEXT NOT NULL DEFAULT '', backdrop_url TEXT NOT NULL DEFAULT '', rating REAL NOT NULL DEFAULT 0, overview TEXT NOT NULL DEFAULT '', season INTEGER NOT NULL DEFAULT 1, start_episode INTEGER NOT NULL DEFAULT 1, last_episode INTEGER NOT NULL DEFAULT 0, fansub_group TEXT NOT NULL DEFAULT '', rss_url TEXT NOT NULL DEFAULT '', preferred_quality TEXT NOT NULL DEFAULT '1080P', prefer_chinese_sub INTEGER NOT NULL DEFAULT 1, exclude_cam INTEGER NOT NULL DEFAULT 1, auto_upgrade INTEGER NOT NULL DEFAULT 0, min_seeders INTEGER NOT NULL DEFAULT 1, min_size_mb INTEGER NOT NULL DEFAULT 0, max_size_mb INTEGER NOT NULL DEFAULT 0, include_regex TEXT NOT NULL DEFAULT '', exclude_regex TEXT NOT NULL DEFAULT '', interval_min INTEGER NOT NULL DEFAULT 60, binge_mode INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'active', best_quality_score INTEGER NOT NULL DEFAULT 0, matched_count INTEGER NOT NULL DEFAULT 0, last_checked_at INTEGER, last_error TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);`);
    rawDb.prepare(`INSERT INTO media_subscriptions (title, created_at, updated_at) VALUES (?, ?, ?)`).run('旧库番剧', 1000, 1000);
    rawDb.close();

    const migrated = new AppDatabase(legacyDbPath, {
      storageLimitGb: 50, autoDeleteDelayHours: 24, watchedThreshold: 0.9,
      uploadLimitKbps: 512, autoCleanupEnabled: true, stopSeedingOnComplete: true,
    });
    const list = migrated.listMediaSubscriptions();
    assert.equal(list.length, 1);
    assert.equal(list[0].title, '旧库番剧');
    assert.equal(list[0].qualityProfile, 'custom');
    migrated.close();
  });
});
