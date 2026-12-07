import React, { useEffect, useState } from 'react';
import { Lock, ArrowRight, Play, Clock } from 'lucide-react';
import { apiFetch, formatDuration, type ApiError } from '../lib/api';
import { SecretInput } from '../components/ui';

export const LoginPage: React.FC<{ onSuccess: () => void }> = ({ onSuccess }) => {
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
    setLoading(true); setError('');
    try {
      await apiFetch('/api/auth/login', { method: 'POST', body: JSON.stringify({ password }) });
      onSuccess();
    } catch (err) {
      const apiErr = err as ApiError;
      if (apiErr.retryAfterSec && apiErr.retryAfterSec > 0) setLockSec(Math.ceil(apiErr.retryAfterSec));
      setError(err instanceof Error ? err.message : '密码错误，请重试');
    } finally { setLoading(false); }
  };

  return (
    <div className="min-h-dvh flex items-center justify-center px-4 relative overflow-hidden">
      <div className="pointer-events-none fixed inset-0 flex items-center justify-center"><div className="w-[540px] h-[540px] rounded-full bg-white/[0.03] blur-3xl" /></div>
      <div className="w-full max-w-sm cinema-glass rounded-3xl p-8 relative z-10">
        <div className="flex flex-col items-center text-center mb-8">
          <div className="w-12 h-12 rounded-2xl bg-[#F5F5F7] text-zinc-950 flex items-center justify-center shadow-[0_8px_32px_rgba(255,255,255,0.2)] mb-4"><Play className="w-5 h-5 fill-current ml-0.5" /></div>
          <h1 className="text-xl font-semibold tracking-[-0.02em] text-white">CloudVideo</h1>
          <p className="text-xs text-zinc-400 mt-1">欢迎回到你的私人云端影院</p>
        </div>
        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label htmlFor="login-password" className="block text-xs text-zinc-400 mb-1.5">影院访问密码</label>
            <SecretInput id="login-password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="输入访问密码" autoComplete="current-password" autoFocus disabled={locked} leadingIcon={<Lock className="w-4 h-4" />} className="py-3 text-sm font-sans" />
          </div>
          {(error || locked) && (
            <div role="alert" className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200 flex items-center justify-between gap-2">
              <span>{error || '连续输错过多，请稍后再试'}</span>
              {locked && <span className="inline-flex items-center gap-1 font-mono text-rose-100 shrink-0"><Clock className="w-3.5 h-3.5" />{formatDuration(lockSec)}</span>}
            </div>
          )}
          <button type="submit" disabled={loading || !password.trim() || locked} className="btn-ivory w-full py-3 text-sm">
            {locked ? `已锁定 (${formatDuration(lockSec)})` : loading ? '正在验证...' : '进入影院'} {!locked && <ArrowRight className="w-4 h-4" />}
          </button>
        </form>
        <div className="mt-7 pt-4 border-t border-white/[0.06] text-center text-[11px] text-zinc-500">原生直出 · 边下边播 · 看完自动释放空间</div>
      </div>
    </div>
  );
};
