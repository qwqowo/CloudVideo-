import path from 'node:path';
import crypto from 'node:crypto';

export interface AppConfig {
  port: number; host: string; appPassword: string; jwtSecret: string;
  qbitUrl: string; qbitUsername: string; qbitPassword: string;
  prowlarrUrl: string; prowlarrApiKey: string;
  downloadDir: string; dataDir: string; webDistDir: string; publicBaseUrl: string;
  allowPrivateNetworkUrls?: boolean;
  trustProxy?: boolean | string;
  defaults: {
    storageLimitGb: number; autoDeleteDelayHours: number; watchedThreshold: number;
    uploadLimitKbps: number; autoCleanupEnabled: boolean; stopSeedingOnComplete: boolean;
  };
}

const parseNum = (val: string | undefined, fb: number): number => {
  const n = val ? Number(val) : NaN;
  return Number.isFinite(n) ? n : fb;
};

export const isTestEnv = (env: NodeJS.ProcessEnv = process.env): boolean =>
  env.NODE_ENV === 'test' || Boolean(env.NODE_TEST_CONTEXT) || process.execArgv.includes('--test');

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const cwd = process.cwd(), appPassword = env.APP_PASSWORD || 'admin123';
  const jwtSecret = env.JWT_SECRET || crypto.createHash('sha256').update(`cloudvideo:${appPassword}`).digest('hex');
  const trustRaw = env.TRUST_PROXY;
  return {
    port: parseNum(env.PORT, 3000), host: env.HOST || '0.0.0.0', appPassword, jwtSecret,
    qbitUrl: (env.QBIT_URL || 'http://127.0.0.1:8080').replace(/\/+$/, ''),
    qbitUsername: env.QBIT_USERNAME || '', qbitPassword: env.QBIT_PASSWORD || '',
    prowlarrUrl: (env.PROWLARR_URL || 'http://prowlarr:9696').replace(/\/+$/, ''),
    prowlarrApiKey: env.PROWLARR_API_KEY || '',
    downloadDir: path.resolve(env.DOWNLOAD_DIR || path.join(cwd, '..', 'data', 'downloads')),
    dataDir: path.resolve(env.DATA_DIR || path.join(cwd, '..', 'data', 'app')),
    webDistDir: path.resolve(env.WEB_DIST_DIR || path.join(cwd, '..', 'web', 'dist')),
    publicBaseUrl: (env.PUBLIC_BASE_URL || '').replace(/\/+$/, ''),
    allowPrivateNetworkUrls:
      env.ALLOW_PRIVATE_NETWORK_URLS !== undefined ? env.ALLOW_PRIVATE_NETWORK_URLS === 'true' : isTestEnv(env),
    trustProxy: trustRaw === 'true' ? true : trustRaw === 'false' ? false : trustRaw || 'loopback',
    defaults: {
      storageLimitGb: Math.max(1, parseNum(env.STORAGE_LIMIT_GB, 45)),
      autoDeleteDelayHours: Math.max(0, parseNum(env.AUTO_DELETE_DELAY_HOURS, 24)),
      watchedThreshold: Math.min(0.99, Math.max(0.5, parseNum(env.WATCHED_THRESHOLD, 0.9))),
      uploadLimitKbps: Math.max(0, parseNum(env.UPLOAD_LIMIT_KBPS, 512)),
      autoCleanupEnabled: env.AUTO_CLEANUP_ENABLED !== 'false',
      stopSeedingOnComplete: env.STOP_SEEDING_ON_COMPLETE !== 'false',
    },
  };
}

export function isWeakDefaultSecret(c: AppConfig): boolean {
  return (
    c.appPassword === 'admin123' ||
    c.appPassword === 'change-me-strong-password' ||
    c.jwtSecret.length < 24 ||
    c.jwtSecret === 'change-me-random-secret-key-at-least-32-chars' ||
    c.jwtSecret === crypto.createHash('sha256').update(`cloudvideo:${c.appPassword}`).digest('hex')
  );
}
