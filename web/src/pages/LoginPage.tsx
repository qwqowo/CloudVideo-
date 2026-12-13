import React, { useEffect, useState } from 'react';
import { ArrowRight, Clock, Lock, Play } from 'lucide-react';
import { apiFetch, formatDuration, type ApiError } from '../lib/api';
import { THEMES, useTheme } from '../lib/theme';
import { SecretInput } from '../components/ui';

export const LoginPage: React.FC<{ onSuccess: () => void }> = ({ onSuccess }) => {
  const { prefs, activeTheme, setTheme } = useTheme();
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [lockSec, setLockSec] = useState(0);

  const locked = lockSec > 0;
  useEffect(() => {
    if (!locked) return;
    const id = window.setInterval(() => setLockSec((s) => (s <= 1 ? 0 : s - 1)), 1000);
    return () => window.clearInterval(id);
  }, [locked]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!password.trim() || locked) return;
    setLoading(true);
    setError('');
    try {
      await apiFetch('/api/auth/login', { method: 'POST', body: JSON.stringify({ password }) });
      onSuccess();
    } catch (err) {
      const apiErr = err as ApiError;
      if (apiErr.retryAfterSec && apiErr.retryAfterSec > 0) setLockSec(Math.ceil(apiErr.retryAfterSec));
      setError(err instanceof Error ? err.message : '密码错误，请重试');
    } finally {
      setLoading(false);
    }
  };

  const skin = activeTheme.id;

  return (
    <div className="min-h-dvh bg-canvas text-ink flex flex-col justify-between px-5 py-8 sm:py-12">
      <div className="h-6" aria-hidden="true" />

      <main className="w-full max-w-[360px] mx-auto my-auto">
        {/* Quiet Architectural Wordmark */}
        <div className="flex flex-col items-center text-center mb-9">
          {skin === 'mubi' ? (
            <div className="space-y-2.5">
              <div className="w-8 h-[1px] bg-[var(--border-strong)] mx-auto" />
              <h1 className="font-display text-2xl font-semibold tracking-[0.22em] uppercase text-ink">
                CLOUDVIDEO
              </h1>
              <div className="w-8 h-[1px] bg-[var(--signal)] mx-auto" />
            </div>
          ) : skin === 'braun' || skin === 'paper' ? (
            <div className="inline-flex items-center gap-2.5">
              <span className="w-2.5 h-2.5 rounded-full bg-[var(--signal)] shrink-0" />
              <h1 className="text-[22px] font-semibold tracking-[-0.03em] text-ink">CloudVideo</h1>
            </div>
          ) : (
            <div className="flex flex-col items-center">
              <span className="w-10 h-10 rounded-full bg-[var(--accent)] text-[var(--accent-fg)] flex items-center justify-center mb-4">
                <Play className="w-4 h-4 fill-current ml-0.5" />
              </span>
              <h1 className="text-[22px] font-semibold tracking-[-0.03em] text-ink">CloudVideo</h1>
            </div>
          )}
          <p className="text-xs text-ink-3 mt-2.5 tracking-wide">私人云端影院</p>
        </div>

        {/* Clean Single-Field Entry Panel */}
        <div className="cv-surface p-6 sm:p-7">
          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label htmlFor="login-password" className="block text-xs font-medium text-ink-2 mb-2">
                访问密码
              </label>
              <SecretInput
                id="login-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="输入影院访问密码"
                autoComplete="current-password"
                autoFocus
                disabled={locked}
                leadingIcon={<Lock className="w-3.5 h-3.5" />}
                className="py-2.5 text-sm font-sans"
              />
            </div>

            {(error || locked) && (
              <div
                role="alert"
                className="border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-xs text-[var(--danger)] flex items-center justify-between gap-2 radius-theme"
              >
                <span>{error || '连续输错过多，请稍后再试'}</span>
                {locked && (
                  <span className="inline-flex items-center gap-1 font-mono-num shrink-0">
                    <Clock className="w-3.5 h-3.5" />
                    {formatDuration(lockSec)}
                  </span>
                )}
              </div>
            )}

            <button
              type="submit"
              disabled={loading || !password.trim() || locked}
              className="btn-primary w-full py-2.5 text-sm mt-1"
            >
              <span>{locked ? `已锁定 (${formatDuration(lockSec)})` : loading ? '正在验证...' : '进入影院'}</span>
              {!locked && <ArrowRight className="w-4 h-4" />}
            </button>
          </form>
        </div>
      </main>

      {/* Quiet 4-Skin Swatch Switcher */}
      <footer className="pt-10 flex flex-col items-center gap-2.5">
        <div className="inline-flex items-center gap-3" role="radiogroup" aria-label="界面风格">
          {THEMES.map((t) => {
            const active = prefs.theme === t.id;
            return (
              <button
                key={t.id}
                type="button"
                role="radio"
                aria-checked={active}
                aria-label={`切换至${t.name}`}
                title={`${t.name} · ${t.subtitle}`}
                onClick={() => setTheme(t.id)}
                className={`w-5 h-5 rounded-full border flex items-center justify-center transition ${
                  active
                    ? 'border-[var(--signal)] ring-1 ring-offset-2 ring-offset-[var(--bg)] ring-[var(--signal)] scale-105'
                    : 'border-hairline opacity-65 hover:opacity-100'
                }`}
                style={{ backgroundColor: t.swatches[0] }}
              >
                <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: t.swatches[2] }} />
              </button>
            );
          })}
        </div>
        <span className="text-[11px] text-ink-3">{activeTheme.name}</span>
      </footer>
    </div>
  );
};
