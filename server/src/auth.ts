import crypto from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';

export const SESSION_COOKIE_NAME = 'cv_session';

const hmac = (body: string, secret: string) => crypto.createHmac('sha256', secret).update(body).digest('base64url');
const signToken = (payload: Record<string, unknown>, secret: string) => {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${body}.${hmac(body, secret)}`;
};

function verifyToken<T extends { type?: string; exp?: number }>(token: string | undefined, secret: string, type: string): T | null {
  if (!token) return null;
  const dot = token.indexOf('.');
  if (dot <= 0 || token.indexOf('.', dot + 1) !== -1) return null;
  const body = token.slice(0, dot), sig = token.slice(dot + 1);
  const expBuf = Buffer.from(hmac(body, secret)), sigBuf = Buffer.from(sig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) return null;
  try {
    const p = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as T;
    return p.type === type && typeof p.exp === 'number' && p.exp > Date.now() / 1000 ? p : null;
  } catch { return null; }
}

export const verifyPassword = (input: string, expected: string): boolean =>
  crypto.timingSafeEqual(crypto.createHash('sha256').update(input).digest(), crypto.createHash('sha256').update(expected).digest());

export const signSessionToken = (secret: string, ttlSec = 7 * 86400): string =>
  signToken({ type: 'session', exp: Math.floor(Date.now() / 1000) + ttlSec, nonce: crypto.randomBytes(8).toString('hex') }, secret);

export const verifySessionToken = (token: string | undefined, secret: string): boolean =>
  verifyToken(token, secret, 'session') !== null;

export const signStreamToken = (secret: string, torrentHash: string, fileIndex: number, ttlSec = 12 * 3600): string =>
  signToken({ type: 'stream', h: torrentHash.toLowerCase(), i: fileIndex, exp: Math.floor(Date.now() / 1000) + ttlSec }, secret);

export const verifyStreamToken = (token: string | undefined, secret: string, torrentHash: string, fileIndex: number): boolean => {
  const p = verifyToken<{ type?: string; h?: string; i?: number; exp?: number }>(token, secret, 'stream');
  return Boolean(p && p.h === torrentHash.toLowerCase() && p.i === fileIndex);
};

export function extractSessionToken(req: FastifyRequest): string | undefined {
  const cookieToken = req.cookies?.[SESSION_COOKIE_NAME];
  if (cookieToken) return cookieToken;
  const auth = req.headers.authorization;
  return auth?.startsWith('Bearer ') ? auth.slice(7).trim() : undefined;
}

export function createAuthHook(secret: string) {
  return async function requireAuth(req: FastifyRequest, reply: FastifyReply) {
    if (!verifySessionToken(extractSessionToken(req), secret)) {
      return reply.code(401).send({ error: 'Unauthorized', message: '请先登录' });
    }
  };
}

export class LoginRateLimiter {
  private entries = new Map<string, { failures: number[]; lockedUntil: number }>();
  private lastPruneAt = 0;

  constructor(private maxAttempts = 5, private windowMs = 600_000, private lockoutMs = 900_000, private maxEntries = 10_000) {}

  private prune(now: number): void {
    if (this.entries.size < this.maxEntries && now - this.lastPruneAt < 60_000) return;
    this.lastPruneAt = now;
    for (const [k, e] of this.entries) if (e.lockedUntil <= now) {
      e.failures = e.failures.filter((t) => now - t < this.windowMs);
      if (!e.failures.length) this.entries.delete(k);
    }
    while (this.entries.size >= this.maxEntries) { const oldest = this.entries.keys().next().value; if (!oldest) break; this.entries.delete(oldest); }
  }
  check(key: string, now = Date.now()): { allowed: boolean; retryAfterSec: number } {
    const e = this.entries.get(key);
    if (!e) return { allowed: true, retryAfterSec: 0 };
    if (e.lockedUntil > now) return { allowed: false, retryAfterSec: Math.max(1, Math.ceil((e.lockedUntil - now) / 1000)) };
    e.failures = e.failures.filter((t) => now - t < this.windowMs);
    if (!e.failures.length) this.entries.delete(key);
    return { allowed: true, retryAfterSec: 0 };
  }
  recordFailure(key: string, now = Date.now()): { locked: boolean; remainingAttempts: number; retryAfterSec: number } {
    this.prune(now);
    const e = this.entries.get(key) ?? { failures: [], lockedUntil: 0 };
    e.failures = e.failures.filter((t) => now - t < this.windowMs);
    e.failures.push(now);
    this.entries.delete(key);
    if (e.failures.length >= this.maxAttempts) {
      e.lockedUntil = now + this.lockoutMs; e.failures = []; this.entries.set(key, e);
      return { locked: true, remainingAttempts: 0, retryAfterSec: Math.ceil(this.lockoutMs / 1000) };
    }
    this.entries.set(key, e);
    return { locked: false, remainingAttempts: this.maxAttempts - e.failures.length, retryAfterSec: 0 };
  }
  recordSuccess(key: string): void { this.entries.delete(key); }
}
