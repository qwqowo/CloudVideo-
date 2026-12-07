import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { promisify } from 'node:util';
import { createLimiter, resolveSafePath, resolveSafeRealPath } from '../types.js';

export { resolveSafePath, resolveSafeRealPath };

const execFileAsync = promisify(execFile);
export const VIDEO_EXTENSIONS = new Set(['.mp4', '.mkv', '.webm', '.mov', '.m4v', '.avi', '.ts', '.m2ts', '.flv', '.wmv']);
export const SUBTITLE_EXTENSIONS = new Set(['.srt', '.vtt', '.ass', '.ssa']);

export interface AudioTrack { index: number; streamIndex: number; codec: string; language: string; title: string; channels: number }
export interface SubtitleTrack { id: string; source: 'embedded' | 'external'; streamIndex?: number; externalPath?: string; codec: string; language: string; title: string }
export interface MediaProbeResult {
  durationSec: number; bitrateBps: number; width: number; height: number; videoCodec: string; audioCodec: string; container: string;
  canDirectPlay: boolean; recommendedMode: 'direct' | 'remux'; requiredMbps: number; audioTracks: AudioTrack[]; subtitles: SubtitleTrack[];
}

const MIME_MAP: Record<string, string> = {
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime',
  '.mkv': 'video/x-matroska', '.ts': 'video/mp2t', '.m2ts': 'video/mp2t', '.avi': 'video/x-msvideo',
};
const TEXT_SUB_CODECS = new Set(['subrip', 'srt', 'ass', 'ssa', 'webvtt', 'mov_text', 'text']);
const FFMPEG_SAFE = ['-nostdin', '-hide_banner', '-loglevel', 'error', '-protocol_whitelist', 'file,pipe'];
const utf8Fatal = new TextDecoder('utf-8', { fatal: true }), utf16Le = new TextDecoder('utf-16le'), utf16Be = new TextDecoder('utf-16be'), gb18030 = new TextDecoder('gb18030');

const mediaLimiter = createLimiter(2);
const probeCache = new Map<string, { mtimeMs: number; size: number; result: MediaProbeResult }>();
const probeInflight = new Map<string, Promise<MediaProbeResult>>();
export const activeFfmpegProcesses = new Set<ChildProcess>();
const remuxByKey = new Map<string, ChildProcess>();

function killProc(proc: ChildProcess): void {
  activeFfmpegProcesses.delete(proc);
  if (!proc.killed) { try { proc.kill('SIGKILL'); } catch { /* ignore */ } }
}
export function killAllFfmpeg(): void {
  for (const proc of activeFfmpegProcesses) killProc(proc);
  activeFfmpegProcesses.clear(); remuxByKey.clear();
}

export function spawnManagedRemux(opts: {
  key: string; filePath: string; startSec: number; audioIdx: number; videoCodec?: string; audioTrack?: AudioTrack;
}): { proc: ChildProcess; cleanup: () => void } {
  const prev = remuxByKey.get(opts.key);
  if (prev) { remuxByKey.delete(opts.key); killProc(prev); }
  while (remuxByKey.size >= 4) {
    const oldest = remuxByKey.keys().next().value;
    if (!oldest) break;
    const p = remuxByKey.get(oldest); remuxByKey.delete(oldest); if (p) killProc(p);
  }
  const args = [...FFMPEG_SAFE, '-threads', '2'];
  if (opts.startSec > 0) args.push('-ss', opts.startSec.toFixed(3));
  args.push('-i', opts.filePath, '-map', '0:v:0', '-map', `0:a:${opts.audioIdx}?`, '-c:v', 'copy');
  const vc = (opts.videoCodec || '').toLowerCase(), ac = (opts.audioTrack?.codec || '').toLowerCase();
  if (vc === 'hevc' || vc === 'h265') args.push('-tag:v', 'hvc1');
  args.push(...(ac === 'aac' && (opts.audioTrack?.channels || 2) <= 2 ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-b:a', '192k', '-ac', '2']));
  args.push('-movflags', 'frag_keyframe+empty_moov+default_base_moof', '-f', 'mp4', 'pipe:1');
  const proc = spawn('ffmpeg', args, { stdio: ['ignore', 'pipe', 'pipe'] });
  activeFfmpegProcesses.add(proc); remuxByKey.set(opts.key, proc); proc.stderr?.resume();
  const detach = () => { if (remuxByKey.get(opts.key) === proc) remuxByKey.delete(opts.key); activeFfmpegProcesses.delete(proc); };
  proc.once('exit', detach); proc.on('error', detach);
  return { proc, cleanup: () => { detach(); killProc(proc); } };
}

export const isVideoFile = (filePath: string): boolean => VIDEO_EXTENSIONS.has(path.extname(filePath).toLowerCase());
export const getMimeType = (filePath: string): string => MIME_MAP[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
export function canBrowserDirectPlay(ext: string, videoCodec: string, audioCodec: string): boolean {
  const e = ext.toLowerCase(), vc = videoCodec.toLowerCase(), ac = audioCodec.toLowerCase();
  return (e === '.mp4' || e === '.m4v' || e === '.webm' || e === '.mov')
    && (!vc || vc === 'h264' || vc === 'vp8' || vc === 'vp9' || vc === 'av1')
    && (!ac || ac === 'aac' || ac === 'mp3' || ac === 'opus' || ac === 'vorbis' || ac === 'flac');
}

async function discoverExternalSubtitles(videoPath: string): Promise<SubtitleTrack[]> {
  const dir = path.dirname(videoPath), base = path.basename(videoPath, path.extname(videoPath)).toLowerCase(), subs: SubtitleTrack[] = [];
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => null);
  if (!entries) return subs;
  const multiVideo = entries.filter((e) => e.isFile() && isVideoFile(e.name)).length > 1;
  let idx = 0;
  for (const e of entries) {
    const ext = e.isFile() ? path.extname(e.name).toLowerCase() : '';
    if (!SUBTITLE_EXTENSIONS.has(ext) || (multiVideo && !e.name.toLowerCase().startsWith(base))) continue;
    subs.push({ id: `ext:${idx++}`, source: 'external', externalPath: path.join(dir, e.name), codec: ext.slice(1), language: 'ext', title: e.name });
  }
  return subs;
}

export async function probeMedia(filePath: string): Promise<MediaProbeResult> {
  const stat = await fs.stat(filePath), cached = probeCache.get(filePath);
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) { probeCache.delete(filePath); probeCache.set(filePath, cached); return cached.result; }
  const key = `${filePath}:${stat.mtimeMs}:${stat.size}`, inflight = probeInflight.get(key);
  if (inflight) return inflight;
  const job = mediaLimiter(async () => {
    const { stdout } = await execFileAsync('ffprobe', ['-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', filePath], { maxBuffer: 8 * 1024 * 1024, timeout: 15000 });
    const data = JSON.parse(stdout) as { format?: any; streams?: any[] }, streams = data.streams || [];
    const vs = streams.find((s) => s.codec_type === 'video'), aStreams = streams.filter((s) => s.codec_type === 'audio');
    const sStreams = streams.filter((s) => s.codec_type === 'subtitle' && TEXT_SUB_CODECS.has((s.codec_name || '').toLowerCase()));
    const durationSec = Number(data.format?.duration || 0) || 0;
    const bitrateBps = Number(data.format?.bit_rate || 0) || (durationSec > 0 && stat.size > 0 ? Math.round((stat.size * 8) / durationSec) : 0);
    const videoCodec = vs?.codec_name || '', audioCodec = aStreams[0]?.codec_name || '', ext = path.extname(filePath).toLowerCase();
    const result: MediaProbeResult = {
      durationSec, bitrateBps, width: vs?.width || 0, height: vs?.height || 0, videoCodec, audioCodec,
      container: ext.replace(/^\./, '') || data.format?.format_name || 'unknown',
      canDirectPlay: canBrowserDirectPlay(ext, videoCodec, audioCodec), recommendedMode: 'direct',
      requiredMbps: Number(((bitrateBps / 1_000_000) * 1.25).toFixed(2)),
      audioTracks: aStreams.map((s, idx) => ({
        index: idx, streamIndex: s.index, codec: s.codec_name || 'unknown', channels: s.channels || 2,
        language: s.tags?.language || 'und', title: s.tags?.title || `音轨 ${idx + 1} (${s.tags?.language || s.codec_name || 'Audio'})`,
      })),
      subtitles: [
        ...(await discoverExternalSubtitles(filePath)),
        ...sStreams.map((s, idx) => ({
          id: `emb:${idx}`, source: 'embedded' as const, streamIndex: s.index, codec: s.codec_name || 'subrip',
          language: s.tags?.language || 'und', title: s.tags?.title || `内封字幕 ${idx + 1} (${s.tags?.language || s.codec_name})`,
        })),
      ],
    };
    if (probeCache.size >= 200) { const first = probeCache.keys().next().value; if (first) probeCache.delete(first); }
    probeCache.set(filePath, { mtimeMs: stat.mtimeMs, size: stat.size, result });
    return result;
  }).finally(() => probeInflight.delete(key));
  probeInflight.set(key, job);
  return job;
}

export async function extractVideoThumbnail(videoPath: string, outputJpgPath: string, slot: 0 | 1 | 2 = 0): Promise<boolean> {
  await fs.mkdir(path.dirname(outputJpgPath), { recursive: true });
  const durationSec = await probeMedia(videoPath).then((p) => p.durationSec).catch(() => 0);
  const ratio = slot === 1 ? 0.48 : slot === 2 ? 0.78 : 0.15;
  const targetSeek = durationSec > 10 ? Math.max(2, Math.min(durationSec - 1, Math.round(durationSec * ratio)))
    : slot === 0 ? Math.min(1, Math.floor(durationSec * 0.2)) : Math.min(Math.max(0, durationSec - 0.5), Math.round(durationSec * ratio));
  const tmpOut = `${outputJpgPath}.${process.pid}.${Date.now()}.tmp.jpg`;
  return mediaLimiter(async () => {
    const run = async (seekSec: number, keyOnly: boolean): Promise<boolean> => {
      try {
        const args = [...FFMPEG_SAFE, '-y', '-threads', '2', ...(seekSec > 0 ? ['-ss', String(seekSec)] : []), ...(keyOnly ? ['-skip_frame', 'nokey'] : []), '-i', videoPath, '-frames:v', '1', '-vf', 'scale=640:-2:force_original_aspect_ratio=decrease', '-q:v', '4', tmpOut];
        await execFileAsync('ffmpeg', args, { timeout: 12000 });
        const st = await fs.stat(tmpOut).catch(() => null);
        if (st && st.size > 512) { await fs.rename(tmpOut, outputJpgPath); return true; }
      } catch { /* ignore */ }
      await fs.unlink(tmpOut).catch(() => {});
      return false;
    };
    return (durationSec >= 12 && (await run(targetSeek, true))) || (await run(targetSeek, false)) || (targetSeek > 0 && (await run(0, false)));
  });
}

// ---- O(N) Pure-TS SRT/ASS/WebVTT Parser & Sanitizer (Zero FFmpeg Spawn, ReDoS-Free) ----
interface VttCue { startMs: number; endMs: number; settings: string; lines: string[]; normKey: string }
const ENTITIES: Record<string, string> = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", apos: "'" };
const TIME_RE = /^(\d{1,2}:\d{2}:\d{2}[.,]\d{1,3}|\d{1,2}:\d{2}[.,]\d{1,3})\s*-->\s*(\d{1,2}:\d{2}:\d{2}[.,]\d{1,3}|\d{1,2}:\d{2}[.,]\d{1,3})(.*)$/;
const DRAW_TOK_RE = /^(?:[mnlbspc]|-?\d+(?:\.\d+)?)$/i;
const pad = (n: number, w = 2) => String(n).padStart(w, '0');

function parseTsMs(ts: string): number {
  const s = ts.trim(), c1 = s.indexOf(':');
  if (c1 < 0) return -1;
  const c2 = s.indexOf(':', c1 + 1), hr = c2 >= 0 ? parseInt(s.slice(0, c1), 10) : 0;
  const min = parseInt(c2 >= 0 ? s.slice(c1 + 1, c2) : s.slice(0, c1), 10);
  const sec = parseFloat((c2 >= 0 ? s.slice(c2 + 1) : s.slice(c1 + 1)).replace(',', '.'));
  return Number.isFinite(hr) && Number.isFinite(min) && Number.isFinite(sec) ? Math.max(0, Math.round((hr * 3600 + min * 60 + sec) * 1000)) : -1;
}

const fmtTsMs = (ms: number): string => {
  const c = Math.max(0, Math.round(ms));
  return `${pad(Math.floor(c / 3_600_000))}:${pad(Math.floor((c % 3_600_000) / 60_000))}:${pad(Math.floor((c % 60_000) / 1000))}.${pad(c % 1000, 3)}`;
};

function isAssVectorDrawingLine(line: string): boolean {
  const t = line.trim();
  if (t.length < 7 || (t[0] !== 'm' && t[0] !== 'M')) return false;
  const toks = t.split(/\s+/);
  if (toks.length < 5 || toks[0].toLowerCase() !== 'm') return false;
  let hasCmd = false, nums = 0;
  for (let i = 1; i < toks.length; i++) {
    const tk = toks[i];
    if (!DRAW_TOK_RE.test(tk)) return false;
    if (tk.length === 1 && tk >= 'A') { if ('lbspc'.includes(tk.toLowerCase())) hasCmd = true; } else nums++;
  }
  return hasCmd && nums >= 4;
}

function pushCleanCue(out: VttCue[], startMs: number, endMs: number, raw: string, extraSettings = ''): void {
  if (startMs < 0 || endMs <= startMs) return;
  const alignTop = /\{[^}]*\\an[789][^}]*\}/i.test(raw);
  const text = raw.replace(/\{[^}]*\\p[1-9][^}]*\}[\s\S]*?(?:\{[^}]*\\p0[^}]*\}|$)/gi, '')
    .replace(/\{[^}]*\}/g, '').replace(/\\N|\\n/g, '\n').replace(/\\h/g, ' ')
    .replace(/<\/?(?:font|c|b|i|u|ruby|rt|span)[^>]*>/gi, '')
    .replace(/&(nbsp|amp|lt|gt|quot|#39|apos);/gi, (m, k: string) => ENTITIES[k.toLowerCase()] ?? m);
  const lines: string[] = [], seen = new Set<string>();
  for (const part of text.split(/\r?\n/)) {
    const line = part.replace(/\s+/g, ' ').trim();
    if (!line || isAssVectorDrawingLine(line)) continue;
    const key = line.replace(/\s+/g, '').toLowerCase();
    if (!seen.has(key)) { seen.add(key); lines.push(line); }
  }
  if (!lines.length) return;
  const settings = alignTop || /\bline:\s*(?:[0-9]|1[0-9]|20)%/i.test(extraSettings) ? 'line:6%' : '';
  out.push({ startMs, endMs, settings, lines, normKey: lines.join('\n').replace(/\s+/g, '').toLowerCase() });
}

function finalizeCues(cues: VttCue[]): string {
  cues.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
  const merged: VttCue[] = [], lastByKey = new Map<string, VttCue>();
  for (const cue of cues) {
    const prev = lastByKey.get(cue.normKey);
    if (prev && cue.startMs <= prev.endMs + 350) {
      if (cue.endMs > prev.endMs) prev.endMs = cue.endMs;
      if (!prev.settings && cue.settings) prev.settings = cue.settings;
    } else { const copy = { ...cue }; merged.push(copy); lastByKey.set(cue.normKey, copy); }
  }
  const out = ['WEBVTT', ''];
  for (const c of merged) out.push(`${fmtTsMs(c.startMs)} --> ${fmtTsMs(c.endMs)}${c.settings ? ` ${c.settings}` : ''}`, ...c.lines, '');
  return out.join('\n');
}

export function sanitizeAndDeduplicateWebVtt(rawVtt: string): string {
  const cues: VttCue[] = [];
  for (const block of rawVtt.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split(/\n{2,}/)) {
    const lines = block.split('\n');
    if (/^(?:NOTE|STYLE|REGION)\b/i.test(lines[0].trim())) continue;
    const ti = lines.findIndex((l) => l.includes('-->')), m = ti >= 0 ? TIME_RE.exec(lines[ti].trim()) : null;
    if (m) pushCleanCue(cues, parseTsMs(m[1]), parseTsMs(m[2]), lines.slice(ti + 1).join('\n'), m[3] || '');
  }
  return finalizeCues(cues);
}

function assToCleanVtt(rawAss: string): string {
  let inEvents = false, si = 1, ei = 2, ti = 9;
  const cues: VttCue[] = [];
  for (const raw of rawAss.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line[0] === '[') { inEvents = line.toLowerCase() === '[events]'; continue; }
    if (!inEvents) continue;
    const low = line.toLowerCase();
    if (low.startsWith('format:')) {
      const cols = line.slice(7).split(',').map((c) => c.trim().toLowerCase());
      const col = (k: string, fb: number) => { const i = cols.indexOf(k); return i >= 0 ? i : fb; };
      si = col('start', si); ei = col('end', ei); ti = col('text', ti);
    } else if (low.startsWith('dialogue:')) {
      const p = line.slice(9).split(',');
      if (p.length > Math.max(si, ei, ti)) pushCleanCue(cues, parseTsMs(p[si]), parseTsMs(p[ei]), p.slice(ti).join(','));
    }
  }
  return finalizeCues(cues);
}

export function decodeSubtitleBufferToUtf8(buf: Buffer): string {
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) return buf.subarray(3).toString('utf8');
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) return utf16Le.decode(buf.subarray(2));
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) return utf16Be.decode(buf.subarray(2));
  try { return utf8Fatal.decode(buf); } catch { try { return gb18030.decode(buf); } catch { return buf.toString('utf8'); } }
}

export function convertSubtitleTextToVtt(decoded: string, extOrName: string): string {
  const ext = extOrName.startsWith('.') ? extOrName.toLowerCase() : path.extname(extOrName).toLowerCase();
  return ext === '.ass' || ext === '.ssa' || /^\s*\[Script Info\]/i.test(decoded.slice(0, 256)) ? assToCleanVtt(decoded) : sanitizeAndDeduplicateWebVtt(decoded);
}

export async function extractSubtitleToCleanVtt(inputPath: string, streamIndex?: number, diskCachePath?: string): Promise<string> {
  if (streamIndex === undefined) return convertSubtitleTextToVtt(decodeSubtitleBufferToUtf8(await fs.readFile(inputPath)), inputPath);
  if (diskCachePath) { const cached = await fs.readFile(diskCachePath, 'utf8').catch(() => null); if (cached?.startsWith('WEBVTT')) return cached; }
  const clean = await mediaLimiter(async () => {
    const { stdout } = await execFileAsync('ffmpeg', [...FFMPEG_SAFE, '-i', inputPath, '-map', `0:${streamIndex}`, '-f', 'webvtt', 'pipe:1'], { maxBuffer: 16 * 1024 * 1024, timeout: 25000 });
    return sanitizeAndDeduplicateWebVtt(stdout);
  });
  if (diskCachePath) { await fs.mkdir(path.dirname(diskCachePath), { recursive: true }).catch(() => {}); await fs.writeFile(diskCachePath, clean, 'utf8').catch(() => {}); }
  return clean;
}

export async function convertSubtitleBufferToVtt(buffer: Buffer, originalName: string, outputVttPath: string): Promise<void> {
  await fs.mkdir(path.dirname(outputVttPath), { recursive: true });
  const decoded = decodeSubtitleBufferToUtf8(buffer), clean = convertSubtitleTextToVtt(decoded, originalName);
  if ((!clean || clean.trim() === 'WEBVTT') && decoded.trim().length > 0 && !decoded.includes('-->') && !decoded.includes('Dialogue:')) throw new Error('未能解析到有效的字幕时间轴');
  await fs.writeFile(outputVttPath, clean, 'utf8');
}
