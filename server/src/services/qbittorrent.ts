import type { AppSettings } from '../types.js';

export interface QBitTorrent {
  hash: string; name: string; size: number; total_size?: number; downloaded: number; amount_left: number;
  progress: number; dlspeed: number; upspeed: number; state: string; eta: number; added_on: number;
  completion_on: number; save_path: string; content_path: string; seq_dl: boolean; f_l_piece_prio: boolean;
  num_seeds: number; num_leechs: number; ratio: number; category?: string;
}
export interface QBitFile {
  index: number; name: string; size: number; progress: number; priority: number; is_seed?: boolean; availability?: number;
}
export interface QBitTransferInfo {
  dl_info_speed: number; up_info_speed: number; dl_info_data: number; up_info_data: number; connection_status: string;
}
export interface AddTorrentOptions {
  sequential?: boolean; firstLastPiecePrio?: boolean; paused?: boolean; savePath?: string;
}
export interface QBitFullPreferences {
  uploadLimitKbps: number; stopOnComplete: boolean; proxyEnabled?: boolean; proxyType?: 'none' | 'http' | 'socks5';
  proxyHost?: string; proxyPort?: number; proxyUsername?: string; proxyPassword?: string; defaultTrackers?: string[];
}

export interface IQBittorrentClient {
  checkHealth(): Promise<{ connected: boolean; version?: string; error?: string }>;
  listTorrents(): Promise<QBitTorrent[]>;
  getTorrentFiles(hash: string): Promise<QBitFile[]>;
  getTransferInfo(): Promise<QBitTransferInfo>;
  addMagnet(magnet: string, opts?: AddTorrentOptions): Promise<void>;
  addTorrentFile(buffer: Buffer, filename: string, opts?: AddTorrentOptions): Promise<void>;
  setFilePriority(hash: string, fileIndices: number[], priority: 0 | 1 | 6 | 7): Promise<void>;
  pauseTorrents(hashes: string[]): Promise<void>;
  resumeTorrents(hashes: string[]): Promise<void>;
  toggleSequential(hash: string): Promise<void>;
  toggleFirstLastPiecePrio(hash: string): Promise<void>;
  deleteTorrents(hashes: string[], deleteFiles: boolean): Promise<void>;
  addTrackers(hash: string, trackers: string[]): Promise<void>;
  applyPreferences(uploadLimitKbps: number, stopOnComplete: boolean): Promise<void>;
  applyFullPreferences(opts: QBitFullPreferences): Promise<void>;
}

export const syncQbitSettings = (qbit: IQBittorrentClient, s: AppSettings, defaultTrackers?: string[]): Promise<void> =>
  qbit.applyFullPreferences({
    uploadLimitKbps: s.uploadLimitKbps, stopOnComplete: s.stopSeedingOnComplete, proxyEnabled: s.proxyEnabled,
    proxyType: s.proxyType, proxyHost: s.proxyHost, proxyPort: s.proxyPort, proxyUsername: s.proxyUsername,
    proxyPassword: s.proxyPassword, ...(defaultTrackers ? { defaultTrackers } : {}),
  });

class HttpStatusError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

export class QBittorrentClient implements IQBittorrentClient {
  private baseUrl: string;
  private sidCookie: string | null = null;
  private loginInflight: Promise<void> | null = null;
  private useV4Lifecycle = false;

  constructor(baseUrl: string, private username = '', private password = '') {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
  }

  private login(): Promise<void> {
    if (!this.username || !this.password) return Promise.resolve();
    if (this.loginInflight) return this.loginInflight;
    this.loginInflight = (async () => {
      const res = await fetch(`${this.baseUrl}/api/v2/auth/login`, {
        method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ username: this.username, password: this.password }),
        signal: AbortSignal.timeout(8000),
      });
      const text = await res.text().catch(() => '');
      if (!res.ok || text.trim() === 'Fails.') throw new Error(`qBittorrent login failed (${res.status})`);
      const m = res.headers.get('set-cookie')?.match(/SID=[^;]+/);
      if (m) this.sidCookie = m[0];
    })().finally(() => { this.loginInflight = null; });
    return this.loginInflight;
  }

  private async request(endpoint: string, init: RequestInit = {}, retryAuth = true, retryNet = true): Promise<Response> {
    const headers = new Headers(init.headers);
    if (this.sidCookie) headers.set('Cookie', this.sidCookie);
    let res: Response;
    try { res = await fetch(`${this.baseUrl}${endpoint}`, { ...init, headers, signal: AbortSignal.timeout(10000) }); }
    catch (err) {
      if (retryNet && (err instanceof TypeError || (err as { code?: string })?.code === 'ECONNRESET')) return this.request(endpoint, init, retryAuth, false);
      throw err;
    }
    if (res.status === 403 && retryAuth && this.username && this.password) {
      await res.body?.cancel().catch(() => {}); await this.login();
      return this.request(endpoint, init, false, retryNet);
    }
    if (!res.ok) throw new HttpStatusError(res.status, `qBittorrent API ${endpoint} failed (${res.status}): ${await res.text().catch(() => '')}`);
    return res;
  }

  private async postForm(endpoint: string, params: Record<string, string>): Promise<void> {
    const res = await this.request(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(params) });
    await res.body?.cancel().catch(() => {});
  }
  private async postAdd(form: FormData, opts: AddTorrentOptions): Promise<void> {
    if (opts.savePath) form.append('savepath', opts.savePath);
    form.append('sequentialDownload', String(opts.sequential ?? true));
    form.append('firstLastPiecePrio', String(opts.firstLastPiecePrio ?? true));
    if (opts.paused) { form.append('paused', 'true'); form.append('stopped', 'true'); }
    const res = await this.request('/api/v2/torrents/add', { method: 'POST', body: form });
    await res.body?.cancel().catch(() => {});
  }
  private async lifecycleOp(v5: string, v4: string, hashes: string[]): Promise<void> {
    if (!hashes.length) return;
    const body = { hashes: hashes.join('|') };
    if (this.useV4Lifecycle) return this.postForm(v4, body);
    try { await this.postForm(v5, body); }
    catch (err) { if (err instanceof HttpStatusError && err.status === 404) { this.useV4Lifecycle = true; return this.postForm(v4, body); } throw err; }
  }

  async checkHealth() {
    try { return { connected: true, version: (await (await this.request('/api/v2/app/version')).text()).trim() }; }
    catch (e) { return { connected: false, error: e instanceof Error ? e.message : String(e) }; }
  }
  async listTorrents(): Promise<QBitTorrent[]> {
    return ((await (await this.request('/api/v2/torrents/info?sort=added_on&reverse=true')).json()) as QBitTorrent[]).map((t) => ({ ...t, hash: t.hash.toLowerCase() }));
  }
  async getTorrentFiles(hash: string): Promise<QBitFile[]> {
    return ((await (await this.request(`/api/v2/torrents/files?hash=${encodeURIComponent(hash)}`)).json()) as QBitFile[]).map((f, idx) => ({ ...f, index: typeof f.index === 'number' ? f.index : idx }));
  }
  async getTransferInfo(): Promise<QBitTransferInfo> { return (await (await this.request('/api/v2/transfer/info')).json()) as QBitTransferInfo; }
  addMagnet(magnet: string, opts: AddTorrentOptions = {}): Promise<void> { const f = new FormData(); f.append('urls', magnet.trim()); return this.postAdd(f, opts); }
  addTorrentFile(buffer: Buffer, filename: string, opts: AddTorrentOptions = {}): Promise<void> {
    const f = new FormData();
    f.append('torrents', new Blob([new Uint8Array(buffer)], { type: 'application/x-bittorrent' }), filename.endsWith('.torrent') ? filename : `${filename}.torrent`);
    return this.postAdd(f, opts);
  }
  setFilePriority(hash: string, fileIndices: number[], priority: 0 | 1 | 6 | 7): Promise<void> {
    return fileIndices.length ? this.postForm('/api/v2/torrents/filePrio', { hash: hash.toLowerCase(), id: fileIndices.join('|'), priority: String(priority) }) : Promise.resolve();
  }
  pauseTorrents(hashes: string[]) { return this.lifecycleOp('/api/v2/torrents/stop', '/api/v2/torrents/pause', hashes); }
  resumeTorrents(hashes: string[]) { return this.lifecycleOp('/api/v2/torrents/start', '/api/v2/torrents/resume', hashes); }
  toggleSequential(hash: string) { return this.postForm('/api/v2/torrents/toggleSequentialDownload', { hashes: hash.toLowerCase() }); }
  toggleFirstLastPiecePrio(hash: string) { return this.postForm('/api/v2/torrents/toggleFirstLastPiecePrio', { hashes: hash.toLowerCase() }); }
  deleteTorrents(hashes: string[], deleteFiles: boolean) { return hashes.length ? this.postForm('/api/v2/torrents/delete', { hashes: hashes.join('|'), deleteFiles: String(deleteFiles) }) : Promise.resolve(); }
  addTrackers(hash: string, trackers: string[]) { return trackers.length ? this.postForm('/api/v2/torrents/addTrackers', { hash: hash.toLowerCase(), urls: trackers.join('\n') }) : Promise.resolve(); }
  applyPreferences(uploadLimitKbps: number, stopOnComplete: boolean) { return this.applyFullPreferences({ uploadLimitKbps, stopOnComplete }); }

  async applyFullPreferences(opts: QBitFullPreferences): Promise<void> {
    const prefs: Record<string, unknown> = {
      up_limit: Math.max(0, Math.round(opts.uploadLimitKbps * 1024)),
      max_ratio_enabled: opts.stopOnComplete, max_ratio: opts.stopOnComplete ? 0 : -1, max_ratio_act: 0, preallocate_all: false,
    };
    if (opts.proxyEnabled !== undefined) {
      if (!opts.proxyEnabled || !opts.proxyHost || opts.proxyType === 'none') prefs.proxy_type = 'None';
      else Object.assign(prefs, {
        proxy_type: opts.proxyType === 'socks5' ? 'SOCKS5' : 'HTTP', proxy_ip: opts.proxyHost, proxy_port: opts.proxyPort ?? 1080,
        proxy_auth_enabled: Boolean(opts.proxyUsername), proxy_username: opts.proxyUsername || '', proxy_password: opts.proxyPassword || '',
        proxy_bittorrent: true, proxy_misc: true, proxy_hostname_lookup: true,
      });
    }
    if (opts.defaultTrackers?.length) Object.assign(prefs, { add_trackers_enabled: true, add_trackers: opts.defaultTrackers.join('\n') });
    await this.postForm('/api/v2/app/setPreferences', { json: JSON.stringify(prefs) });
  }
}
