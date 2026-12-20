import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { AppConfig } from '../config.js';
import type { AppDatabase } from '../db.js';
import { parseContentDispositionFilename, readResponseBuffer, safeFetch, sanitizeCleanHash, type SafeFetchOptions } from '../types.js';
import { convertSubtitleBufferToVtt } from './media.js';
import { cleanQueryFromTorrentName } from './tmdb.js';

const execFileAsync = promisify(execFile);
export type SubtitleProvider = 'shooter' | 'assrt' | 'subdl' | 'opensubtitles';
export interface OnlineSubtitleResult {
  id: string; provider: SubtitleProvider; providerLabel: string; providerId: string;
  title: string; language: string; format: string; downloads?: number; score?: number; downloadUrl?: string; fileHint?: string;
}
export interface OnlineSubtitleSearchResponse {
  query: string; results: OnlineSubtitleResult[]; providersUsed: string[];
  configuredProviders: { shooter: boolean; assrt: boolean; subdl: boolean; opensubtitles: boolean }; errors: string[];
}
export interface ArchiveEntry { name: string; data: Buffer }

const SUB_EXTS = new Set(['.ass', '.ssa', '.srt', '.vtt']);
const MAX_ARCHIVE = 20 * 1024 * 1024, MAX_INFLATED = 10 * 1024 * 1024, MAX_ENTRIES = 200;
const utf8Fatal = new TextDecoder('utf-8', { fatal: true }), gb18030 = new TextDecoder('gb18030');
const badReq = (msg: string) => Object.assign(new Error(msg), { statusCode: 400 });
const SCORE_RULES: Array<[RegExp, number]> = [
  [/(chs|sc|gb|zh-cn|zh_cn|zh-hans|简体|简中|简英|简日)/i, 50],
  [/(双语|中英|中日|bilingual|chs&eng|chs_jpn|zh&en)/i, 25],
  [/(cht|tc|big5|zh-tw|zh-hant|繁体|繁中)/i, 30],
];

export function parseSeasonEpisode(rawName: string): { season?: number; episode?: number } {
  const sxe = rawName.match(/\bS(\d{1,2})E(\d{1,3})\b/i);
  if (sxe) return { season: parseInt(sxe[1], 10), episode: parseInt(sxe[2], 10) };
  const ep = rawName.match(/(?:\bEP?|\s-\s|第)\s*(\d{1,3})(?:\b|[集话\s.\[\]_])/i) || rawName.match(/\[(\d{2,3})(?:v\d)?\]/);
  const num = ep ? parseInt(ep[1], 10) : 0;
  return num >= 1 && num <= 199 ? { episode: num } : {};
}

export async function computeShooterFileHash(filePath: string): Promise<string | null> {
  const fh = await fs.open(filePath, 'r').catch(() => null);
  if (!fh) return null;
  try {
    const { size } = await fh.stat();
    if (size < 8192) return null;
    const buf = Buffer.allocUnsafe(4096), hashes: string[] = [];
    for (const off of [4096, Math.floor(size / 3), Math.floor((size * 2) / 3), Math.max(0, size - 8192)]) {
      const { bytesRead } = await fh.read(buf, 0, 4096, off);
      hashes.push(crypto.createHash('md5').update(buf.subarray(0, bytesRead)).digest('hex'));
    }
    return hashes.join(';');
  } finally { await fh.close(); }
}

export function extractZipEntries(zipBuf: Buffer): ArchiveEntry[] {
  if (zipBuf.length < 22) return [];
  let eocd = -1;
  for (let i = zipBuf.length - 22; i >= Math.max(0, zipBuf.length - 65557); i--) { if (zipBuf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; } }
  if (eocd === -1) return [];
  const total = Math.min(zipBuf.readUInt16LE(eocd + 10), MAX_ENTRIES), results: ArchiveEntry[] = [];
  let pos = zipBuf.readUInt32LE(eocd + 16), totalOut = 0;
  for (let i = 0; i < total && pos + 46 <= zipBuf.length; i++) {
    if (zipBuf.readUInt32LE(pos) !== 0x02014b50) break;
    const method = zipBuf.readUInt16LE(pos + 10), compSize = zipBuf.readUInt32LE(pos + 20), uncompSize = zipBuf.readUInt32LE(pos + 24);
    const nameLen = zipBuf.readUInt16LE(pos + 28), extraLen = zipBuf.readUInt16LE(pos + 30), commentLen = zipBuf.readUInt16LE(pos + 32), localOff = zipBuf.readUInt32LE(pos + 42);
    if (pos + 46 + nameLen + extraLen + commentLen > zipBuf.length) break;
    const nameBuf = zipBuf.subarray(pos + 46, pos + 46 + nameLen);
    let name: string;
    try { name = utf8Fatal.decode(nameBuf); } catch { try { name = gb18030.decode(nameBuf); } catch { name = nameBuf.toString('utf8'); } }
    pos += 46 + nameLen + extraLen + commentLen;
    if (name.endsWith('/') || name.includes('__MACOSX/') || !SUB_EXTS.has(path.extname(name).toLowerCase())) continue;
    if (compSize === 0xffffffff || uncompSize === 0xffffffff || uncompSize > MAX_INFLATED) continue;
    if (localOff + 30 > zipBuf.length || zipBuf.readUInt32LE(localOff) !== 0x04034b50) continue;
    const dataStart = localOff + 30 + zipBuf.readUInt16LE(localOff + 26) + zipBuf.readUInt16LE(localOff + 28);
    if (dataStart < 0 || dataStart + compSize > zipBuf.length) continue;
    const compData = zipBuf.subarray(dataStart, dataStart + compSize);
    try {
      const data = method === 0 ? (compData.length <= MAX_INFLATED ? Buffer.from(compData) : null) : method === 8 ? zlib.inflateRawSync(compData, { maxOutputLength: MAX_INFLATED }) : null;
      if (data && data.length > 0 && totalOut + data.length <= MAX_ARCHIVE) { totalOut += data.length; results.push({ name: path.basename(name), data }); }
    } catch { /* skip corrupt or decompression bomb */ }
  }
  return results;
}

export function pickBestSubtitleEntry(entries: ArchiveEntry[], episodeNum?: number): ArchiveEntry | null {
  if (!entries.length) return null;
  let best = entries[0], bestScore = -1;
  for (const e of entries) {
    const low = e.name.toLowerCase();
    let score = (episodeNum !== undefined && parseSeasonEpisode(e.name).episode === episodeNum ? 120 : 0)
      + (low.endsWith('.ass') || low.endsWith('.ssa') ? 8 : low.endsWith('.srt') ? 6 : 0) + (e.data.length > 500 ? 2 : 0);
    for (const [re, pts] of SCORE_RULES) if (re.test(low)) score += pts;
    if (score > bestScore) { bestScore = score; best = e; }
  }
  return best;
}

async function extractWith7z(archiveBuf: Buffer, ext: string): Promise<ArchiveEntry[]> {
  if (archiveBuf.length > MAX_ARCHIVE) throw new Error('字幕压缩包超过体积上限');
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cloudvideo-sub-'));
  const archivePath = path.join(tmpDir, `payload${ext}`), outDir = path.join(tmpDir, 'out');
  try {
    await fs.writeFile(archivePath, archiveBuf);
    await fs.mkdir(outDir, { recursive: true });
    await execFileAsync('7z', ['x', '-y', `-o${outDir}`, archivePath], { timeout: 15000, maxBuffer: 2 * 1024 * 1024 });
    const realOut = await fs.realpath(outDir), entries: ArchiveEntry[] = [];
    let totalOut = 0;
    const walk = async (dir: string, depth: number): Promise<void> => {
      if (depth > 6 || entries.length >= MAX_ENTRIES) return;
      for (const item of await fs.readdir(dir, { withFileTypes: true })) {
        if (item.name === '__MACOSX' || item.isSymbolicLink()) continue;
        const full = path.join(dir, item.name);
        if (item.isDirectory()) { await walk(full, depth + 1); continue; }
        if (!item.isFile() || !SUB_EXTS.has(path.extname(item.name).toLowerCase())) continue;
        const real = await fs.realpath(full).catch(() => '');
        const st = real.startsWith(realOut + path.sep) ? await fs.lstat(full).catch(() => null) : null;
        if (!st || st.isSymbolicLink() || st.size <= 0 || st.size > MAX_INFLATED || totalOut + st.size > MAX_ARCHIVE) continue;
        const data = await fs.readFile(full);
        totalOut += data.length; entries.push({ name: item.name, data });
      }
    };
    await walk(outDir, 0);
    return entries;
  } finally { await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {}); }
}

export async function extractSubtitlePayload(buffer: Buffer, hintFilename: string, episodeNum?: number): Promise<{ filename: string; buffer: Buffer }> {
  const low = hintFilename.toLowerCase();
  const isZip = buffer.length >= 4 && buffer[0] === 0x50 && buffer[1] === 0x4b;
  const isRar = buffer.length >= 4 && buffer.subarray(0, 4).toString('ascii') === 'Rar!';
  const is7z = buffer.length >= 6 && buffer[0] === 0x37 && buffer[1] === 0x7a && buffer[2] === 0xbc;
  const isGz = buffer.length >= 2 && buffer[0] === 0x1f && buffer[1] === 0x8b;
  if (isGz && !isZip) {
    const out = zlib.gunzipSync(buffer, { maxOutputLength: MAX_INFLATED }), clean = hintFilename.replace(/\.gz$/i, '') || 'subtitle.srt';
    return { filename: SUB_EXTS.has(path.extname(clean).toLowerCase()) ? clean : `${clean}.srt`, buffer: out };
  }
  if (isZip || low.endsWith('.zip') || isRar || is7z || low.endsWith('.rar') || low.endsWith('.7z')) {
    const ext = isZip || low.endsWith('.zip') ? '.zip' : is7z || low.endsWith('.7z') ? '.7z' : '.rar';
    const zip = ext === '.zip' ? extractZipEntries(buffer) : [];
    const entries = zip.length ? zip : await extractWith7z(buffer, ext).catch(() => {
      if (ext === '.zip') return [];
      throw new Error(`解压 ${ext.toUpperCase()} 字幕包失败（请确认运行环境已安装 7z）`);
    });
    const picked = pickBestSubtitleEntry(entries, episodeNum);
    if (!picked) throw new Error(`${ext.toUpperCase()} 压缩包中未找到可用的 .srt / .ass / .vtt 字幕文件`);
    return { filename: picked.name, buffer: picked.data };
  }
  const ext = path.extname(hintFilename).toLowerCase();
  return { filename: SUB_EXTS.has(ext) ? hintFilename : `${hintFilename || 'subtitle'}.srt`, buffer };
}

export class OnlineSubtitleService {
  private openSubJwt: { credHash: string; token: string; fetchedAt: number } | null = null;
  private urlCache = new Map<string, { url: string; ts: number }>();
  constructor(private db: AppDatabase, private dataDir: string, private config?: AppConfig) {}

  private ep(k: string, fb: string) { return (process.env[k] || fb).replace(/\/+$/, ''); }
  private fetchOpts(extra: SafeFetchOptions = {}): SafeFetchOptions {
    return { timeoutMs: 10000, allowPrivate: this.config?.allowPrivateNetworkUrls, blockedOrigins: this.config?.qbitUrl ? [this.config.qbitUrl] : [], ...extra };
  }
  private async fetchJson(url: string, extra: SafeFetchOptions = {}, maxBytes = 2 * 1024 * 1024): Promise<any> {
    const res = await safeFetch(url, this.fetchOpts({ headers: { Accept: 'application/json', ...extra.headers }, ...extra }));
    if (!res.ok) { await res.body?.cancel().catch(() => {}); throw new Error(`HTTP ${res.status}`); }
    return JSON.parse((await readResponseBuffer(res, maxBytes)).toString('utf8'));
  }
  private rememberUrl(provider: SubtitleProvider, providerId: string, url: string): void {
    if (this.urlCache.size >= 500) { const o = this.urlCache.keys().next().value; if (o) this.urlCache.delete(o); }
    this.urlCache.set(`${provider}:${providerId}`, { url, ts: Date.now() });
  }
  private isTrustedProviderUrl(provider: 'shooter' | 'subdl', rawUrl: string): boolean {
    try {
      const u = new URL(rawUrl), host = u.hostname.toLowerCase();
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
      const cfgUrl = provider === 'shooter' ? this.ep('SHOOTER_API_URL', 'https://www.shooter.cn/api/subapi.php') : this.ep('SUBDL_DL_ORIGIN', 'https://dl.subdl.com');
      if (u.origin === new URL(cfgUrl).origin) return true;
      return provider === 'shooter'
        ? host === 'shooter.cn' || host.endsWith('.shooter.cn') || host === 'splayer.org' || host.endsWith('.splayer.org')
        : host === 'subdl.com' || host.endsWith('.subdl.com');
    } catch { return false; }
  }

  private async searchShooter(filePath: string, fileName: string, lang: 'zh' | 'en' | 'all'): Promise<OnlineSubtitleResult[]> {
    const hash = await computeShooterFileHash(filePath);
    if (!hash) return [];
    const seen = new Set<string>(), results: OnlineSubtitleResult[] = [], url = this.ep('SHOOTER_API_URL', 'https://www.shooter.cn/api/subapi.php');
    const langs = lang === 'all' ? ['chn', 'eng'] : lang === 'en' ? ['eng'] : ['chn'];
    for (const l of langs) {
      const res = await safeFetch(url, this.fetchOpts({
        method: 'POST', timeoutMs: 8000, headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'SPlayer Build 1543' },
        body: new URLSearchParams({ filehash: hash, pathinfo: fileName, format: 'json', lang: l }),
      }));
      if (!res.ok) { await res.body?.cancel().catch(() => {}); continue; }
      const buf = await readResponseBuffer(res, 2 * 1024 * 1024);
      if (buf.length <= 2 || buf[0] === 0xff) continue;
      let parsed: any;
      try { parsed = JSON.parse(buf.toString('utf8')); } catch { continue; }
      if (!Array.isArray(parsed)) continue;
      for (const group of parsed) {
        for (const f of group.Files || []) {
          const ext = String(f.Ext || 'srt').toLowerCase();
          if (!f.Link || seen.has(f.Link) || !SUB_EXTS.has(`.${ext}`)) continue;
          seen.add(f.Link);
          const pid = crypto.createHash('sha1').update(String(f.Link)).digest('hex').slice(0, 12);
          this.rememberUrl('shooter', pid, f.Link);
          results.push({
            id: `shooter:${pid}`, provider: 'shooter', providerLabel: '射手哈希直配', providerId: pid,
            title: group.Desc?.trim() || `${fileName} (${ext.toUpperCase()} 精准匹配)`,
            language: l === 'eng' ? 'English' : '中文', format: ext.toUpperCase(), downloadUrl: f.Link, fileHint: `shooter_${pid}.${ext}`,
          });
        }
      }
    }
    return results.slice(0, 8);
  }

  private async searchAssrt(token: string, query: string): Promise<OnlineSubtitleResult[]> {
    if (query.trim().length < 2) return [];
    const u = new URL(`${this.ep('ASSRT_API_BASE', 'https://api.assrt.net/v1')}/sub/search`);
    u.searchParams.set('token', token); u.searchParams.set('q', query.trim()); u.searchParams.set('cnt', '15');
    const data = await this.fetchJson(u.toString());
    if (data.status && data.status !== 0) throw new Error(data.errormsg || `Assrt status ${data.status}`);
    return (data.sub?.subs || []).map((s: any) => ({
      id: `assrt:${s.id}`, provider: 'assrt' as const, providerLabel: '伪射手 Assrt', providerId: String(s.id),
      title: s.native_name || s.videoname || s.title || `字幕 #${s.id}`,
      language: s.lang?.desc || s.lan || '中文', format: String(s.subtype || 'SRT/ASS').toUpperCase(), downloads: s.download_count, score: s.vote_score,
    }));
  }

  private setTmdbParams(u: URL, o: { query: string; tmdbId?: number | null; mediaType?: string; season?: number; episode?: number }, qKey: string, withType: boolean): void {
    if (o.tmdbId) {
      u.searchParams.set('tmdb_id', String(o.tmdbId));
      if (withType && (o.mediaType === 'tv' || o.mediaType === 'movie')) u.searchParams.set('type', o.mediaType);
      if (o.season) u.searchParams.set('season_number', String(o.season));
      if (o.episode) u.searchParams.set('episode_number', String(o.episode));
    } else u.searchParams.set(qKey, o.query);
  }

  private async searchSubdl(apiKey: string, o: { query: string; tmdbId?: number | null; mediaType?: string; season?: number; episode?: number; lang: 'zh' | 'en' | 'all' }): Promise<OnlineSubtitleResult[]> {
    const u = new URL(`${this.ep('SUBDL_API_BASE', 'https://api.subdl.com/api/v1')}/subtitles`), dlOrigin = this.ep('SUBDL_DL_ORIGIN', 'https://dl.subdl.com');
    u.searchParams.set('api_key', apiKey); u.searchParams.set('subs_per_page', '15');
    if (o.lang === 'zh') u.searchParams.set('languages', 'ZH,ZH_BG');
    else if (o.lang === 'en') u.searchParams.set('languages', 'EN');
    this.setTmdbParams(u, o, 'film_name', true);
    const data = await this.fetchJson(u.toString());
    if (data.status === false) throw new Error(data.error || 'SubDL 返回失败');
    return (data.subtitles || []).filter((s: any) => Boolean(s.url)).map((s: any, idx: number) => {
      const rawUrl = String(s.url), pid = String(s.sub_id || s.sd_id || idx);
      const downloadUrl = /^https?:\/\//i.test(rawUrl) ? rawUrl : `${dlOrigin}${rawUrl.startsWith('/') ? '' : '/'}${rawUrl}`;
      this.rememberUrl('subdl', pid, downloadUrl);
      return {
        id: `subdl:${pid}`, provider: 'subdl' as const, providerLabel: 'SubDL', providerId: pid,
        title: s.release_name || s.name || 'SubDL 字幕', language: s.language || s.lang || '中文',
        format: rawUrl.toLowerCase().endsWith('.zip') ? 'ZIP' : 'SRT', downloadUrl, fileHint: s.name || 'subdl.zip',
      };
    });
  }

  private async searchOpenSubtitles(apiKey: string, o: { query: string; tmdbId?: number | null; season?: number; episode?: number; lang: 'zh' | 'en' | 'all' }): Promise<OnlineSubtitleResult[]> {
    const u = new URL(`${this.ep('OPENSUBTITLES_API_BASE', 'https://api.opensubtitles.com/api/v1')}/subtitles`);
    this.setTmdbParams(u, o, 'query', false);
    if (o.lang === 'zh') u.searchParams.set('languages', 'zh-cn,zh-tw,zh-ze');
    else if (o.lang === 'en') u.searchParams.set('languages', 'en');
    const data = await this.fetchJson(u.toString(), { headers: { 'Api-Key': apiKey, 'User-Agent': 'CloudVideo v3.3' } });
    return (data.data || []).flatMap((item: any) => {
      const file = item.attributes?.files?.[0];
      if (!file?.file_id) return [];
      const fn = file.file_name || item.attributes?.release || `OpenSubtitles #${file.file_id}`;
      return [{
        id: `opensubtitles:${file.file_id}`, provider: 'opensubtitles' as const, providerLabel: 'OpenSubtitles',
        providerId: String(file.file_id), title: item.attributes?.release || fn, language: item.attributes?.language || 'zh-cn',
        format: path.extname(fn).replace(/^\./, '').toUpperCase() || 'SRT', downloads: item.attributes?.download_count, fileHint: fn,
      }];
    }).slice(0, 15);
  }

  async search(opts: { filePath?: string; fileName: string; query?: string; tmdbId?: number | null; mediaType?: string; lang?: 'zh' | 'en' | 'all' }): Promise<OnlineSubtitleSearchResponse> {
    const s = this.db.getSettings(), ep = parseSeasonEpisode(opts.fileName), lang = opts.lang || 'zh';
    const searchQuery = (opts.query || '').trim() || cleanQueryFromTorrentName(opts.fileName).query || opts.fileName;
    const configuredProviders = { shooter: true, assrt: Boolean(s.assrtToken.trim()), subdl: Boolean(s.subdlApiKey.trim()), opensubtitles: Boolean(s.openSubtitlesApiKey.trim()) };
    const base = { query: searchQuery, tmdbId: opts.tmdbId, mediaType: opts.mediaType, season: ep.season, episode: ep.episode, lang };
    const tasks: Array<{ label: string; promise: Promise<OnlineSubtitleResult[]> }> = [];
    if (opts.filePath) tasks.push({ label: '射手哈希', promise: this.searchShooter(opts.filePath, opts.fileName, lang) });
    if (configuredProviders.assrt && lang !== 'en') tasks.push({ label: '伪射手', promise: this.searchAssrt(s.assrtToken.trim(), searchQuery) });
    if (configuredProviders.subdl) tasks.push({ label: 'SubDL', promise: this.searchSubdl(s.subdlApiKey.trim(), base) });
    if (configuredProviders.opensubtitles) tasks.push({ label: 'OpenSubtitles', promise: this.searchOpenSubtitles(s.openSubtitlesApiKey.trim(), base) });
    const results: OnlineSubtitleResult[] = [], errors: string[] = [];
    (await Promise.allSettled(tasks.map((t) => t.promise))).forEach((o, i) => {
      if (o.status === 'rejected') errors.push(`${tasks[i].label}: ${o.reason instanceof Error ? o.reason.message : String(o.reason)}`);
      else results.push(...o.value);
    });
    return { query: searchQuery, results, providersUsed: tasks.map((t) => t.label), configuredProviders, errors };
  }

  private async getOpenSubJwt(apiKey: string, username: string, password: string): Promise<string> {
    if (!username || !password) return '';
    const credHash = crypto.createHash('sha256').update(JSON.stringify([apiKey, username, password])).digest('hex');
    if (this.openSubJwt?.credHash === credHash && Date.now() - this.openSubJwt.fetchedAt < 12 * 3600 * 1000) return this.openSubJwt.token;
    const data = await this.fetchJson(`${this.ep('OPENSUBTITLES_API_BASE', 'https://api.opensubtitles.com/api/v1')}/login`, {
      method: 'POST', headers: { 'Api-Key': apiKey, 'Content-Type': 'application/json', 'User-Agent': 'CloudVideo v3.3' },
      body: JSON.stringify({ username, password }),
    }, 1024 * 1024).catch(() => null);
    if (data?.token) { this.openSubJwt = { credHash, token: data.token, fetchedAt: Date.now() }; return data.token; }
    return '';
  }

  async downloadAndInstall(input: {
    torrentHash: string; fileIndex: number; videoFileName: string; provider: SubtitleProvider;
    providerId: string; title: string; downloadUrl?: string; fileHint?: string;
  }): Promise<{ id: number; title: string; filePath: string }> {
    const s = this.db.getSettings();
    let targetUrl = '', filenameHint = input.fileHint || input.title || 'subtitle.srt';
    if (input.provider === 'assrt') {
      const token = s.assrtToken.trim();
      if (!token) throw badReq('尚未配置伪射手 Assrt API Token');
      const u = new URL(`${this.ep('ASSRT_API_BASE', 'https://api.assrt.net/v1')}/sub/detail`);
      u.searchParams.set('token', token); u.searchParams.set('id', input.providerId);
      const data = await this.fetchJson(u.toString()), detail = data.sub?.subs?.[0];
      if (data.status && data.status !== 0) throw new Error(data.errormsg || '伪射手返回错误');
      if (!detail) throw new Error('未找到该字幕详情');
      const direct = detail.filelist?.find((f: any) => f.url && f.f && SUB_EXTS.has(path.extname(f.f).toLowerCase()));
      targetUrl = direct?.url || detail.url || ''; filenameHint = direct?.f || detail.filename || filenameHint;
      if (!targetUrl) throw new Error('伪射手未返回可用下载地址');
    } else if (input.provider === 'opensubtitles') {
      const apiKey = s.openSubtitlesApiKey.trim(), fileId = Number(input.providerId);
      if (!apiKey) throw badReq('尚未配置 OpenSubtitles API Key');
      if (!Number.isInteger(fileId) || fileId <= 0) throw badReq('无效的 OpenSubtitles 文件 ID');
      const jwt = await this.getOpenSubJwt(apiKey, s.openSubtitlesUsername.trim(), s.openSubtitlesPassword.trim());
      const headers: Record<string, string> = { 'Api-Key': apiKey, 'Content-Type': 'application/json', 'User-Agent': 'CloudVideo v3.3', ...(jwt ? { Authorization: `Bearer ${jwt}` } : {}) };
      const data = await this.fetchJson(`${this.ep('OPENSUBTITLES_API_BASE', 'https://api.opensubtitles.com/api/v1')}/download`, { method: 'POST', timeoutMs: 12000, headers, body: JSON.stringify({ file_id: fileId }) }, 1024 * 1024);
      if (!data.link) throw new Error('OpenSubtitles 未返回下载链接');
      targetUrl = data.link; if (data.file_name) filenameHint = data.file_name;
    } else {
      const cached = this.urlCache.get(`${input.provider}:${input.providerId}`), cand = (input.downloadUrl || '').trim();
      if (cached && Date.now() - cached.ts < 30 * 60 * 1000) targetUrl = cached.url;
      else if (cand && this.isTrustedProviderUrl(input.provider, cand)) targetUrl = cand;
      else throw badReq('字幕下载地址不在受信任的字幕源白名单内');
    }
    const dlRes = await safeFetch(targetUrl, this.fetchOpts({ timeoutMs: 20000, headers: { 'User-Agent': 'CloudVideo/3.3' } }));
    if (!dlRes.ok) { await dlRes.body?.cancel().catch(() => {}); throw new Error(`下载字幕文件失败 (HTTP ${dlRes.status})`); }
    filenameHint = parseContentDispositionFilename(dlRes.headers.get('content-disposition'), filenameHint);
    const rawBuf = await readResponseBuffer(dlRes, MAX_ARCHIVE);
    if (!rawBuf.length) throw new Error('下载到的字幕文件为空');
    const extracted = await extractSubtitlePayload(rawBuf, filenameHint, parseSeasonEpisode(input.videoFileName).episode);
    const outPath = path.join(this.dataDir, 'subtitles', `${sanitizeCleanHash(input.torrentHash) || 'sub'}_${input.fileIndex}_${Date.now()}_${crypto.randomUUID().slice(0, 8)}.vtt`);
    await convertSubtitleBufferToVtt(extracted.buffer, extracted.filename, outPath);
    const rec = this.db.addCustomSubtitle({ torrentHash: input.torrentHash, fileIndex: input.fileIndex, title: input.title.slice(0, 60), filePath: outPath });
    return { id: rec.id, title: rec.title, filePath: rec.filePath };
  }
}
