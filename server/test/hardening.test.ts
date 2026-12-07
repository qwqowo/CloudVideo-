import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { performance } from 'node:perf_hooks';
import { buildApp, type AppContext } from '../src/app.js';
import type { AppConfig } from '../src/config.js';
import type { IQBittorrentClient, QBitFile, QBitTorrent } from '../src/services/qbittorrent.js';
import { assertSafeUrl, resolveSafeRealPath, safeFetch, validateSafeRegex } from '../src/types.js';
import { convertSubtitleTextToVtt, sanitizeAndDeduplicateWebVtt } from '../src/services/media.js';
import { extractSubtitlePayload, extractZipEntries } from '../src/services/subtitles.js';
import { signStreamToken } from '../src/auth.js';

function makeMockQbit() {
  const torrents = new Map<string, QBitTorrent>();
  const files = new Map<string, QBitFile[]>();
  const seed = (t: QBitTorrent, fl: QBitFile[]) => {
    const h = t.hash.toLowerCase();
    torrents.set(h, { ...t, hash: h });
    files.set(h, fl.map((f) => ({ ...f })));
  };
  const client: IQBittorrentClient = {
    async checkHealth() { return { connected: true, version: 'v5.0.0-hardening' }; },
    async listTorrents() { return Array.from(torrents.values()); },
    async getTorrentFiles(h) { return (files.get(h.toLowerCase()) || []).map((f) => ({ ...f })); },
    async getTransferInfo() { return { dl_info_speed: 0, up_info_speed: 0, dl_info_data: 0, up_info_data: 0, connection_status: 'connected' }; },
    async addMagnet() {},
    async addTorrentFile() {},
    async setFilePriority(h, idxs, prio) { for (const f of files.get(h.toLowerCase()) || []) if (idxs.includes(f.index)) f.priority = prio; },
    async pauseTorrents() {},
    async resumeTorrents() {},
    async toggleSequential() {},
    async toggleFirstLastPiecePrio() {},
    async deleteTorrents(hs) { for (const h of hs) { torrents.delete(h.toLowerCase()); files.delete(h.toLowerCase()); } },
    async addTrackers() {},
    async applyPreferences() {},
    async applyFullPreferences() {},
  };
  return { client, seed };
}

function buildSingleEntryZip(filename: string, rawData: Buffer, fakeUncompSize?: number): Buffer {
  const nameBuf = Buffer.from(filename, 'utf8');
  const compData = zlib.deflateRawSync(rawData);
  const uncomp = fakeUncompSize ?? rawData.length;
  const local = Buffer.alloc(30 + nameBuf.length);
  local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(8, 8);
  local.writeUInt32LE(compData.length, 18); local.writeUInt32LE(uncomp, 22); local.writeUInt16LE(nameBuf.length, 26);
  nameBuf.copy(local, 30);
  const cdOff = local.length + compData.length;
  const cd = Buffer.alloc(46 + nameBuf.length);
  cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(20, 4); cd.writeUInt16LE(20, 6); cd.writeUInt16LE(8, 10);
  cd.writeUInt32LE(compData.length, 20); cd.writeUInt32LE(uncomp, 24); cd.writeUInt16LE(nameBuf.length, 28); cd.writeUInt32LE(0, 42);
  nameBuf.copy(cd, 46);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(1, 8); eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(cd.length, 12); eocd.writeUInt32LE(cdOff, 16);
  return Buffer.concat([local, compData, cd, eocd]);
}

describe('CloudVideo Security & Edge-Case Hardening Suite', () => {
  const hash = 'abcdef0123456789abcdef0123456789abcdef01';
  let tmpDir: string, downloadDir: string, dataDir: string, cookie: string;
  let config: AppConfig, ctx: AppContext, qbit: ReturnType<typeof makeMockQbit>;

  before(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cloudvideo-harden-'));
    downloadDir = path.join(tmpDir, 'downloads');
    dataDir = path.join(tmpDir, 'data');
    await fs.mkdir(path.join(downloadDir, 'vid'), { recursive: true });
    await fs.mkdir(dataDir, { recursive: true });
    await fs.writeFile(path.join(downloadDir, 'vid', 'movie.mp4'), Buffer.from('0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ'));

    config = {
      port: 0, host: '127.0.0.1', appPassword: 'harden-password', jwtSecret: 'harden-jwt-secret-0123456789abcdef',
      qbitUrl: 'http://127.0.0.1:8080', qbitUsername: '', qbitPassword: '', prowlarrUrl: '', prowlarrApiKey: '',
      downloadDir, dataDir, webDistDir: path.join(tmpDir, 'no-web'), publicBaseUrl: 'http://video.local:3000',
      defaults: { storageLimitGb: 50, autoDeleteDelayHours: 24, watchedThreshold: 0.9, uploadLimitKbps: 512, autoCleanupEnabled: true, stopSeedingOnComplete: true },
    };
    qbit = makeMockQbit();
    qbit.seed({
      hash, name: 'Hardening Movie', size: 62, downloaded: 62, amount_left: 0, progress: 1, dlspeed: 0, upspeed: 0,
      state: 'pausedUP', eta: 0, added_on: Math.floor(Date.now() / 1000), completion_on: Math.floor(Date.now() / 1000),
      save_path: downloadDir, content_path: path.join(downloadDir, 'vid'), seq_dl: true, f_l_piece_prio: true, num_seeds: 2, num_leechs: 0, ratio: 0,
    }, [{ index: 0, name: 'vid/movie.mp4', size: 62, progress: 1, priority: 1 }]);

    ctx = await buildApp(config, { qbit: qbit.client, startScheduler: false });
    const login = await ctx.app.inject({ method: 'POST', url: '/api/auth/login', payload: { password: config.appPassword } });
    assert.equal(login.statusCode, 200);
    const sc = login.headers['set-cookie'];
    cookie = (Array.isArray(sc) ? sc[0] : String(sc)).split(';')[0];
  });

  after(async () => {
    await ctx.close();
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('blocks SSRF targets (metadata, IPv4-mapped IPv6, qbitUrl, private IPs, redirects) and untrusted subtitle URLs', async () => {
    await assert.rejects(() => assertSafeUrl('http://169.254.169.254/latest/meta-data/', { allowPrivate: true }), /元数据|链路本地/);
    await assert.rejects(() => assertSafeUrl('http://[::ffff:169.254.169.254]/latest/meta-data/', { allowPrivate: true }), /元数据|链路本地/);
    await assert.rejects(() => assertSafeUrl(`${config.qbitUrl}/api/v2/torrents/info`, { allowPrivate: true, blockedOrigins: [config.qbitUrl] }), /受保护/);
    for (const priv of ['http://127.0.0.1:9000/', 'http://10.0.0.1/', 'http://192.168.1.10/', 'http://[::1]:8080/']) {
      await assert.rejects(() => assertSafeUrl(priv, { allowPrivate: false }), /内网|回环/);
    }

    const redirSrv = http.createServer((_req, res) => {
      res.writeHead(302, { Location: 'http://169.254.169.254/latest/meta-data/' });
      res.end();
    });
    await new Promise<void>((r) => redirSrv.listen(0, '127.0.0.1', r));
    const port = (redirSrv.address() as { port: number }).port;
    try {
      await assert.rejects(() => safeFetch(`http://127.0.0.1:${port}/hop`, { allowPrivate: true }), /元数据|链路本地/);
    } finally {
      await new Promise<void>((r) => redirSrv.close(() => r()));
    }

    for (const payload of [
      { provider: 'shooter', providerId: 'fake1', title: 'bad', downloadUrl: 'http://169.254.169.254/sub.srt' },
      { provider: 'subdl', providerId: 'fake2', title: 'bad', downloadUrl: 'https://evil.example.com/sub.zip' },
    ]) {
      const res = await ctx.app.inject({
        method: 'POST', url: `/api/stream/${hash}/0/subtitles/download`, headers: { cookie }, payload,
      });
      assert.equal(res.statusCode, 400);
    }
  });

  it('rejects symlink escape in resolveSafeRealPath while allowing real in-root files', async () => {
    const outsideDir = path.join(tmpDir, 'outside-secret');
    await fs.mkdir(outsideDir, { recursive: true });
    const secretFile = path.join(outsideDir, 'secret.mkv');
    await fs.writeFile(secretFile, 'top-secret');

    const linkDir = path.join(downloadDir, 'escape-dir');
    await fs.symlink(outsideDir, linkDir, process.platform === 'win32' ? 'junction' : 'dir');
    await assert.rejects(() => resolveSafeRealPath(downloadDir, 'escape-dir/secret.mkv'), /symlink escape detected/i);

    const fileLink = path.join(downloadDir, 'escape-file.mkv');
    const fileLinkOk = await fs.symlink(secretFile, fileLink, 'file').then(() => true).catch(() => false);
    if (fileLinkOk) {
      await assert.rejects(() => resolveSafeRealPath(downloadDir, 'escape-file.mkv'), /symlink escape detected/i);
    }
    const valid = await resolveSafeRealPath(downloadDir, 'vid/movie.mp4');
    assert.ok(valid.endsWith(path.join('vid', 'movie.mp4')));
  });

  it('resists ReDoS in sanitizeAndDeduplicateWebVtt (n=40 < 20ms) and validates regex safety', () => {
    const adversarial = `WEBVTT\n\n00:00:01.000 --> 00:00:03.000\nm 0 0 l ${'1'.repeat(40)}x\n\n00:00:04.000 --> 00:00:06.000\nm 0 0 l 100 0 100 50 0 50\n`;
    const t0 = performance.now();
    const out = sanitizeAndDeduplicateWebVtt(adversarial);
    assert.ok(performance.now() - t0 < 20, 'adversarial n=40 must complete in < 20ms');
    assert.ok(out.includes('m 0 0 l'));
    assert.ok(!out.includes('100 50 0 50'));

    assert.ok(validateSafeRegex('(a+)+$') !== null);
    assert.ok(validateSafeRegex('([a-z]+)*$') !== null);
    assert.ok(validateSafeRegex('(foo)\\1') !== null);
    assert.equal(validateSafeRegex('.*?1080p'), null);
    assert.equal(validateSafeRegex('(?:1080p|2160p).*HEVC'), null);
  });

  it('blocks ZIP and gzip decompression bombs in extractZipEntries / extractSubtitlePayload', async () => {
    const bombRaw = Buffer.alloc(12 * 1024 * 1024, 0x41);
    const zipBomb = buildSingleEntryZip('bomb.srt', bombRaw, 100);
    assert.equal(extractZipEntries(zipBomb).length, 0);
    await assert.rejects(() => extractSubtitlePayload(zipBomb, 'bomb.zip'));

    const gzBomb = zlib.gzipSync(bombRaw);
    await assert.rejects(() => extractSubtitlePayload(gzBomb, 'bomb.srt.gz'));

    const okSrt = Buffer.from('1\n00:00:01,000 --> 00:00:02,000\nValid subtitle\n', 'utf8');
    const okZip = buildSingleEntryZip('chs.srt', okSrt);
    assert.equal(extractZipEntries(okZip).length, 1);
    const extracted = await extractSubtitlePayload(zlib.gzipSync(okSrt), 'chs.srt.gz');
    assert.equal(extracted.filename, 'chs.srt');
    assert.ok(extracted.buffer.toString('utf8').includes('Valid subtitle'));
  });

  it('converts SRT and ASS to WebVTT in pure TS with single-pass HTML entity decoding', () => {
    const srt = '1\r\n00:00:01,250 --> 00:00:03,500\r\n<font color="#fff"><b>&amp;lt;script&amp;gt; &lt;ok&gt; &quot;hi&quot;</b></font>\r\n';
    const vttFromSrt = convertSubtitleTextToVtt(srt, 'sample.srt');
    assert.ok(vttFromSrt.startsWith('WEBVTT\n'));
    assert.ok(vttFromSrt.includes('00:00:01.250 --> 00:00:03.500'));
    assert.ok(vttFromSrt.includes('&lt;script&gt; <ok> "hi"'));
    assert.ok(!vttFromSrt.includes('<script>'));

    const ass = [
      '[Script Info]', 'ScriptType: v4.00+', '', '[Events]',
      'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
      'Dialogue: 0,0:00:01.50,0:00:04.25,Default,,0,0,0,,{\\an8}顶部\\N第二行',
      'Dialogue: 0,0:00:05.00,0:00:07.00,Default,,0,0,0,,{\\p1}m 0 0 l 50 0 50 50{\\p0}',
      'Dialogue: 0,0:00:06.00,0:00:08.00,Default,,0,0,0,,Hello, world &amp;lt;tag&amp;gt;',
    ].join('\n');
    const vttFromAss = convertSubtitleTextToVtt(ass, 'anime.ass');
    assert.ok(vttFromAss.includes('00:00:01.500 --> 00:00:04.250 line:6%'));
    assert.ok(vttFromAss.includes('顶部\n第二行'));
    assert.ok(!vttFromAss.includes('m 0 0 l 50'));
    assert.ok(vttFromAss.includes('Hello, world &lt;tag&gt;'));
  });

  it('hardens HEAD/Range 206/If-Range/416 and sets security headers on stream responses', async () => {
    const tok = signStreamToken(config.jwtSecret, hash, 0, 600);
    const url = `/api/stream/${hash}/0/direct?token=${encodeURIComponent(tok)}`;

    const head = await ctx.app.inject({ method: 'HEAD', url });
    assert.equal(head.statusCode, 200);
    assert.equal(head.headers['content-length'], '62');
    assert.equal(head.headers['accept-ranges'], 'bytes');
    assert.equal(head.rawPayload.length, 0);
    assert.equal(head.headers['x-content-type-options'], 'nosniff');
    assert.equal(head.headers['x-frame-options'], 'SAMEORIGIN');
    assert.equal(head.headers['referrer-policy'], 'strict-origin-when-cross-origin');
    const etag = String(head.headers.etag || '');
    assert.ok(etag.length > 0);

    const matchRange = await ctx.app.inject({ method: 'GET', url, headers: { range: 'bytes=0-15', 'if-range': etag } });
    assert.equal(matchRange.statusCode, 206);
    assert.equal(matchRange.headers['content-range'], 'bytes 0-15/62');
    assert.equal(matchRange.body, '0123456789abcdef');

    const staleRange = await ctx.app.inject({ method: 'GET', url, headers: { range: 'bytes=0-15', 'if-range': '"stale-etag"' } });
    assert.equal(staleRange.statusCode, 200);
    assert.equal(staleRange.rawPayload.length, 62);

    const badRange = await ctx.app.inject({ method: 'GET', url, headers: { range: 'bytes=-' } });
    assert.equal(badRange.statusCode, 416);
    assert.equal(badRange.headers['content-range'], 'bytes */62');
  });

  it('hardens cleanup: protects active playback on delay=0, protects pinned items, and avoids thumb prefix collision (1 vs 10)', async () => {
    const cHash = 'fedcba9876543210fedcba9876543210fedcba98';
    const dir = path.join(downloadDir, 'show-harden');
    await fs.mkdir(dir, { recursive: true });
    const f1 = path.join(dir, 'ep01.mp4'), fPin = path.join(dir, 'ep02.mp4'), f10 = path.join(dir, 'ep10.mp4');
    await Promise.all([fs.writeFile(f1, 'aaaa'), fs.writeFile(fPin, 'bbbb'), fs.writeFile(f10, 'cccc')]);
    qbit.seed({
      hash: cHash, name: 'Cleanup Show', size: 12, downloaded: 12, amount_left: 0, progress: 1, dlspeed: 0, upspeed: 0,
      state: 'pausedUP', eta: 0, added_on: Math.floor(Date.now() / 1000), completion_on: Math.floor(Date.now() / 1000),
      save_path: downloadDir, content_path: dir, seq_dl: true, f_l_piece_prio: true, num_seeds: 1, num_leechs: 0, ratio: 0,
    }, [
      { index: 1, name: 'show-harden/ep01.mp4', size: 4, progress: 1, priority: 1 },
      { index: 2, name: 'show-harden/ep02.mp4', size: 4, progress: 1, priority: 1 },
      { index: 10, name: 'show-harden/ep10.mp4', size: 4, progress: 1, priority: 1 },
    ]);

    const thumbsDir = path.join(dataDir, 'thumbs'), subCacheDir = path.join(dataDir, 'cache', 'subs');
    await fs.mkdir(thumbsDir, { recursive: true }); await fs.mkdir(subCacheDir, { recursive: true });
    const thumb1 = path.join(thumbsDir, `${cHash}_1_s0.jpg`), thumb10 = path.join(thumbsDir, `${cHash}_10_s0.jpg`);
    const sub1 = path.join(subCacheDir, `${cHash}_1_s2_4.vtt`), sub10 = path.join(subCacheDir, `${cHash}_10_s2_4.vtt`);
    await Promise.all([fs.writeFile(thumb1, 't1'), fs.writeFile(thumb10, 't10'), fs.writeFile(sub1, 'WEBVTT'), fs.writeFile(sub10, 'WEBVTT')]);

    ctx.db.updateSettings({ autoDeleteDelayHours: 0, autoCleanupEnabled: true, watchedThreshold: 0.9 });
    const now = Date.now();

    // Pinned item never gets deleteAfterAt even when watched or markWatched(immediate=false)
    ctx.cleanup.setPinned(cHash, 2, true, 'show-harden/ep02.mp4', 4);
    const pinProg = await ctx.cleanup.recordProgress({ torrentHash: cHash, fileIndex: 2, positionSec: 99, durationSec: 100, relativePath: 'show-harden/ep02.mp4', sizeBytes: 4, now });
    assert.equal(pinProg.item.deleteAfterAt, null);
    assert.equal(pinProg.unloadedImmediately, false);
    const pinMark = await ctx.cleanup.markWatched(cHash, 2, { immediate: false, now });
    assert.equal(pinMark.item?.deleteAfterAt, null);
    assert.equal(pinMark.unloadedImmediately, false);

    // autoDeleteDelayHours===0: 92% progress protected by ACTIVE_PROTECT_MS even without active stream
    const prog92 = await ctx.cleanup.recordProgress({ torrentHash: cHash, fileIndex: 1, positionSec: 92, durationSec: 100, relativePath: 'show-harden/ep01.mp4', sizeBytes: 4, now });
    assert.equal(prog92.unloadedImmediately, false);
    await ctx.cleanup.runCleanupCycle({ now: now + 30_000 });
    assert.ok(await fs.stat(f1), 'within ACTIVE_PROTECT_MS window');

    // Active stream also protects even at 99% and past ACTIVE_PROTECT_MS
    const release = ctx.state.acquireStream(cHash, 1);
    const activeProg = await ctx.cleanup.recordProgress({ torrentHash: cHash, fileIndex: 1, positionSec: 99, durationSec: 100, relativePath: 'show-harden/ep01.mp4', sizeBytes: 4, now });
    assert.equal(activeProg.unloadedImmediately, false);
    await ctx.cleanup.runCleanupCycle({ now: now + 300_000 });
    assert.ok(await fs.stat(f1), 'still protected while stream is active');

    // Release stream -> past protect window, cleanup removes index 1 + its thumb/sub cache, NOT index 10 or pinned index 2
    release();
    await ctx.cleanup.runCleanupCycle({ now: now + 300_000 });
    assert.equal(await fs.stat(f1).catch(() => null), null);
    assert.ok(await fs.stat(fPin));
    assert.ok(await fs.stat(f10));
    assert.equal(await fs.stat(thumb1).catch(() => null), null);
    assert.equal(await fs.stat(sub1).catch(() => null), null);
    assert.ok(await fs.stat(thumb10), 'thumb for index 10 must survive unloading index 1');
    assert.ok(await fs.stat(sub10), 'cached sub for index 10 must survive unloading index 1');
  });

  it('serves ETag 304 on GET /api/torrents and enforces auth + initial snapshot on SSE GET /api/events', async () => {
    const first = await ctx.app.inject({ method: 'GET', url: '/api/torrents', headers: { cookie } });
    assert.equal(first.statusCode, 200);
    const etag = String(first.headers.etag || '');
    assert.ok(etag.startsWith('W/"'));
    const notMod = await ctx.app.inject({ method: 'GET', url: '/api/torrents', headers: { cookie, 'if-none-match': etag } });
    assert.equal(notMod.statusCode, 304);
    assert.equal(notMod.rawPayload.length, 0);

    const unauthSse = await ctx.app.inject({ method: 'GET', url: '/api/events' });
    assert.equal(unauthSse.statusCode, 401);

    const addr = await ctx.app.listen({ port: 0, host: '127.0.0.1' });
    const eventChunk = await new Promise<string>((resolve, reject) => {
      const req = http.get(`${addr}/api/events`, { headers: { Cookie: cookie } }, (res) => {
        try {
          assert.equal(res.statusCode, 200);
          assert.ok(String(res.headers['content-type'] || '').includes('text/event-stream'));
        } catch (err) { req.destroy(); reject(err); return; }
        let buf = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => {
          buf += chunk;
          const idx = buf.indexOf('\n\n');
          if (idx !== -1) { req.destroy(); resolve(buf.slice(0, idx)); }
        });
        res.on('error', reject);
      });
      req.on('error', (err: NodeJS.ErrnoException) => { if (err.code !== 'ECONNRESET') reject(err); });
      setTimeout(() => { req.destroy(); reject(new Error('SSE snapshot timed out')); }, 5000).unref();
    });
    assert.ok(eventChunk.startsWith('event: snapshot\ndata: '));
    const snap = JSON.parse(eventChunk.slice('event: snapshot\ndata: '.length));
    assert.equal(snap.qbitConnected, true);
    assert.ok(Array.isArray(snap.torrents));
  });
});
