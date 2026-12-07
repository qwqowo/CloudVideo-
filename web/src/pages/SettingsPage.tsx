import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Save, ShieldCheck, AlertTriangle, HardDrive, Globe, Bell, Zap, Send, RefreshCw } from 'lucide-react';
import type { AppSettings, StorageStats } from '../types';
import { apiFetch } from '../lib/api';
import { NumberInput, SecretInput, SegmentedControl, Skeleton, Switch, useToast } from '../components/ui';

const DELAY_PRESETS = [{ label: '立即卸载', val: 0 }, { label: '2 小时', val: 2 }, { label: '12 小时', val: 12 }, { label: '24 小时 (推荐)', val: 24 }, { label: '72 小时', val: 72 }];

const Field: React.FC<{ id?: string; label: string; hint?: string; className?: string; children: React.ReactNode }> = ({ id, label, hint, className = '', children }) => (
  <div className={className}>
    <label htmlFor={id} className="block text-xs text-zinc-300 mb-1.5">{label}</label>
    {children}
    {hint && <p className="text-[11px] text-zinc-400 mt-1">{hint}</p>}
  </div>
);

export const SettingsPage: React.FC<{ onUpdated: () => void }> = ({ onUpdated }) => {
  const { toast } = useToast();
  const [subTab, setSubTab] = useState<'storage' | 'network' | 'integrations'>('storage');
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [savedJson, setSavedJson] = useState('');
  const [loadErr, setLoadErr] = useState('');
  const [qbit, setQbit] = useState<{ connected: boolean; version?: string }>({ connected: false });
  const [busy, setBusy] = useState({ save: false, sync: false, notify: false });
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoadErr('');
    try {
      const res = await apiFetch<{ settings: AppSettings; storage: StorageStats; qbit: { connected: boolean; version?: string } }>('/api/settings', { signal });
      setSettings(res.settings); setSavedJson(JSON.stringify(res.settings)); setQbit(res.qbit);
    } catch (e) { if (!(e instanceof DOMException && e.name === 'AbortError')) setLoadErr(e instanceof Error ? e.message : '加载设置失败'); }
  }, []);

  useEffect(() => { const c = new AbortController(); void load(c.signal); return () => c.abort(); }, [load]);

  const isDirty = useMemo(() => Boolean(settings && savedJson && JSON.stringify(settings) !== savedJson), [settings, savedJson]);
  const patch = (next: Partial<AppSettings>) => setSettings((cur) => (cur ? { ...cur, ...next } : cur));

  const runOp = async (key: 'save' | 'sync' | 'notify', fn: () => Promise<void>) => {
    setBusy((b) => ({ ...b, [key]: true })); setFeedback(null);
    try { await fn(); }
    catch (e) { const msg = e instanceof Error ? e.message : '操作失败'; setFeedback({ kind: 'err', text: msg }); toast.err(msg); }
    finally { setBusy((b) => ({ ...b, [key]: false })); }
  };

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    if (!settings) return;
    void runOp('save', async () => {
      const res = await apiFetch<{ settings: AppSettings; qbitSynced: boolean }>('/api/settings', { method: 'PUT', body: JSON.stringify(settings) });
      setSettings(res.settings); setSavedJson(JSON.stringify(res.settings));
      setFeedback({ kind: 'ok', text: res.qbitSynced ? '设置已保存并同步到下载引擎。' : '设置已保存（下载引擎当前离线，恢复后自动同步）。' });
      toast.ok('设置已保存'); onUpdated();
    });
  };

  if (loadErr) {
    return (
      <div className="max-w-xl mx-auto cinema-surface rounded-3xl p-8 text-center space-y-4">
        <AlertTriangle className="w-7 h-7 text-rose-400 mx-auto" />
        <div className="text-sm font-medium text-white">无法加载影院设置</div>
        <p className="text-xs text-zinc-400">{loadErr}</p>
        <button type="button" onClick={() => void load()} className="btn-ivory px-5 py-2 text-xs"><RefreshCw className="w-3.5 h-3.5" /> 重试</button>
      </div>
    );
  }
  if (!settings) return <div className="max-w-3xl mx-auto space-y-5"><Skeleton className="h-12 w-64" /><Skeleton className="h-72 w-full rounded-3xl" /></div>;

  return (
    <div className="max-w-3xl mx-auto space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-[-0.02em] text-white">影院设置</h1>
          <p className="text-xs text-zinc-400 mt-1">管理自动清理规则、下载网络加速、TMDB 海报刮削、在线字幕源与离线通知</p>
        </div>
        <span className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-white/[0.04] border border-white/[0.075] text-xs self-start">
          <span className={`w-2 h-2 rounded-full ${qbit.connected ? 'bg-emerald-400' : 'bg-amber-400'}`} />
          <span className="text-zinc-300">{qbit.connected ? `qBittorrent ${qbit.version}` : '引擎连接中'}</span>
        </span>
      </div>

      <SegmentedControl value={subTab} onChange={setSubTab} options={[{ id: 'storage', label: '空间与清理', icon: HardDrive }, { id: 'network', label: '网络与 BT', icon: Globe }, { id: 'integrations', label: '海报、字幕与推送', icon: Bell }]} />

      <form onSubmit={handleSave} className="space-y-5">
        {subTab === 'storage' && (
          <div className="cinema-surface rounded-3xl p-6 space-y-6">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <Field id="s-limit" label="存储上限 (GB)" hint="120G 盘建议设为 90–95 GB"><NumberInput id="s-limit" min={1} max={10000} value={settings.storageLimitGb} onChange={(v) => patch({ storageLimitGb: v })} /></Field>
              <Field id="s-th" label="看完判定阈值 (%)" hint="默认播到 90% 记为已看"><NumberInput id="s-th" min={50} max={99} value={Math.round(settings.watchedThreshold * 100)} onChange={(v) => patch({ watchedThreshold: v / 100 })} /></Field>
              <Field id="s-binge" label="追剧默认预载集数" hint="播到 70% 自动预载下集"><NumberInput id="s-binge" min={1} max={10} value={settings.bingePreloadCount} onChange={(v) => patch({ bingePreloadCount: v })} /></Field>
            </div>
            <div className="pt-4 border-t border-white/[0.06] space-y-2.5">
              <label htmlFor="s-delay" className="block text-xs text-zinc-300">看完后延迟自动卸载（0 小时 = 看完立即删除）</label>
              <div className="flex items-center gap-2 flex-wrap">
                {DELAY_PRESETS.map((p) => (
                  <button key={p.val} type="button" onClick={() => patch({ autoDeleteDelayHours: p.val })} className={`px-3.5 py-1.5 rounded-full text-xs transition ${settings.autoDeleteDelayHours === p.val ? 'bg-white text-zinc-950 font-medium' : 'bg-white/[0.05] text-zinc-300 hover:bg-white/[0.1]'}`}>{p.label}</button>
                ))}
                <div className="w-24"><NumberInput id="s-delay" min={0} max={720} step={0.5} value={settings.autoDeleteDelayHours} onChange={(v) => patch({ autoDeleteDelayHours: v })} className="px-3 py-1.5 text-xs" /></div>
              </div>
            </div>
            <div className="pt-3 border-t border-white/[0.06]">
              <Switch label="自动清理与超水位保护" description="看完到期后自动卸载未锁定影片；超出存储上限时按最久未看自动释放空间" checked={settings.autoCleanupEnabled} onChange={(v) => patch({ autoCleanupEnabled: v })} />
            </div>
          </div>
        )}

        {subTab === 'network' && (
          <div className="space-y-5">
            <div className="cinema-surface rounded-3xl p-6 space-y-5">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-center">
                <Field id="s-up" label="BT 上传限速 (KB/s，0 为不限速)" hint="防止上传占满观影带宽与流量包"><NumberInput id="s-up" min={0} max={1000000} step={64} value={settings.uploadLimitKbps} onChange={(v) => patch({ uploadLimitKbps: v })} /></Field>
                <div className="flex flex-col items-start gap-2">
                  <div className="text-xs text-zinc-300">磁力加速</div>
                  <button type="button" disabled={busy.sync} onClick={() => void runOp('sync', async () => {
                    const r = await apiFetch<{ count: number; updatedTorrents: number }>('/api/trackers/sync', { method: 'POST' });
                    const m = `已注入 ${r.count} 条高速公共 Tracker（同步至 ${r.updatedTorrents} 个任务）。`;
                    setFeedback({ kind: 'ok', text: m }); toast.ok(m);
                  })} className="btn-ghost px-4 py-2.5 text-xs text-amber-200 hover:border-amber-400/40">
                    <Zap className="w-3.5 h-3.5 text-amber-400" /> {busy.sync ? '同步中...' : '一键注入高速公共 Tracker'}
                  </button>
                </div>
              </div>
              <div className="pt-3 border-t border-white/[0.06]">
                <Switch label="下载完成后自动停种" description="公开 BT 推荐开启以节省流量；使用私有 PT 站请关闭" checked={settings.stopSeedingOnComplete} onChange={(v) => patch({ stopSeedingOnComplete: v })} />
              </div>
            </div>

            <div className="cinema-surface rounded-3xl p-6 space-y-4">
              <Switch label="BT 出口代理（HTTP / SOCKS5）" description="将下载与 Tracker 流量转发至指定代理服务器" checked={settings.proxyEnabled} onChange={(v) => patch({ proxyEnabled: v, proxyType: v && settings.proxyType === 'none' ? 'socks5' : settings.proxyType })} />
              {settings.proxyEnabled && (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-4 border-t border-white/[0.06]">
                  <Field id="p-type" label="协议"><select id="p-type" value={settings.proxyType} onChange={(e) => patch({ proxyType: e.target.value as AppSettings['proxyType'] })} className="cinema-input w-full px-3 py-2 text-xs"><option value="socks5">SOCKS5</option><option value="http">HTTP</option></select></Field>
                  <Field id="p-host" label="代理主机"><input id="p-host" type="text" value={settings.proxyHost} onChange={(e) => patch({ proxyHost: e.target.value })} placeholder="127.0.0.1" className="cinema-input w-full px-3 py-2 text-xs font-mono" /></Field>
                  <Field id="p-port" label="端口"><NumberInput id="p-port" min={1} max={65535} value={settings.proxyPort} onChange={(v) => patch({ proxyPort: v })} className="px-3 py-2 text-xs" /></Field>
                  <Field id="p-user" label="用户名（可选）"><input id="p-user" type="text" value={settings.proxyUsername} onChange={(e) => patch({ proxyUsername: e.target.value })} className="cinema-input w-full px-3 py-2 text-xs" /></Field>
                  <Field id="p-pass" label="密码（可选）" className="sm:col-span-2"><SecretInput id="p-pass" value={settings.proxyPassword} onChange={(e) => patch({ proxyPassword: e.target.value })} /></Field>
                </div>
              )}
            </div>
          </div>
        )}

        {subTab === 'integrations' && (
          <div className="space-y-5">
            <div className="cinema-surface rounded-3xl p-6 space-y-3">
              <label htmlFor="s-tmdb" className="block text-sm font-semibold text-white">TMDB 影院海报与中文简介刮削</label>
              <p className="text-xs text-zinc-400">填入免费申请的 TMDB v3 API Key 或 v4 Read Token，影院将自动匹配高清剧照背景、中文片名、评分与简介。</p>
              <SecretInput id="s-tmdb" value={settings.tmdbApiKey} onChange={(e) => patch({ tmdbApiKey: e.target.value })} placeholder="输入 TMDB API Key 或 Read Access Token" />
            </div>

            <div className="cinema-surface rounded-3xl p-6 space-y-4">
              <div className="flex items-start justify-between gap-3 flex-wrap">
                <div><div className="text-sm font-semibold text-white">在线中文字幕源</div><p className="text-xs text-zinc-400 mt-0.5">播放页点「在线搜字幕」可多源并发搜索并一键自动解压、转码挂载（支持 GBK/UTF-16/ZIP/7z/RAR）。</p></div>
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-500/15 border border-emerald-400/30 text-[11px] text-emerald-200 shrink-0"><span className="w-1.5 h-1.5 rounded-full bg-emerald-400" /> 射手哈希直配已内置（免 Key）</span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <Field id="s-assrt" label="伪射手 Assrt API Token（中文最强）" hint="覆盖绝大多数简繁双语电影/剧集字幕"><SecretInput id="s-assrt" value={settings.assrtToken || ''} onChange={(e) => patch({ assrtToken: e.target.value })} placeholder="在 assrt.net 注册后复制 Token" /></Field>
                <Field id="s-subdl" label="SubDL API Key（免费额度高）" hint="支持按 TMDB ID 精准匹配电影/季/集"><SecretInput id="s-subdl" value={settings.subdlApiKey || ''} onChange={(e) => patch({ subdlApiKey: e.target.value })} placeholder="在 subdl.com 免费申请 API Key" /></Field>
              </div>
              <div className="pt-3 border-t border-white/[0.06] space-y-3">
                <div className="text-xs text-zinc-400">OpenSubtitles.com REST API v1（可选补充源）</div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <Field id="s-os-k" label="API Key"><SecretInput id="s-os-k" value={settings.openSubtitlesApiKey || ''} onChange={(e) => patch({ openSubtitlesApiKey: e.target.value })} placeholder="OpenSubtitles API Key" /></Field>
                  <Field id="s-os-u" label="用户名（可选）"><input id="s-os-u" type="text" value={settings.openSubtitlesUsername || ''} onChange={(e) => patch({ openSubtitlesUsername: e.target.value })} placeholder="可选" className="cinema-input w-full px-3 py-2.5 text-xs" /></Field>
                  <Field id="s-os-p" label="密码（可选）"><SecretInput id="s-os-p" value={settings.openSubtitlesPassword || ''} onChange={(e) => patch({ openSubtitlesPassword: e.target.value })} placeholder="可选" /></Field>
                </div>
              </div>
            </div>

            <div className="cinema-surface rounded-3xl p-6 space-y-4">
              <div className="flex items-center justify-between gap-3 flex-wrap">
                <div><div className="text-sm font-semibold text-white">离线下载与追更推送</div><div className="text-xs text-zinc-400 mt-0.5">影片下完或 RSS 订阅命中新集时发送消息通知</div></div>
                <button type="button" disabled={busy.notify} onClick={() => void runOp('notify', async () => {
                  const saved = await apiFetch<{ settings: AppSettings }>('/api/settings', { method: 'PUT', body: JSON.stringify(settings) });
                  setSettings(saved.settings); setSavedJson(JSON.stringify(saved.settings)); onUpdated();
                  const res = await apiFetch<{ ok: boolean; telegramSent: boolean; webhookSent: boolean; errors: string[] }>('/api/notifications/test', { method: 'POST' });
                  const msg = res.ok ? `测试推送已发出（Telegram：${res.telegramSent ? '成功' : '未填'} · Webhook：${res.webhookSent ? '成功' : '未填'}）。` : res.errors.length ? `推送失败：${res.errors.join('；')}` : '请先填写 Telegram 或 Webhook 配置。';
                  setFeedback({ kind: res.ok ? 'ok' : 'err', text: msg });
                  if (res.ok) toast.ok('测试推送已发出'); else toast.err(msg);
                })} className="btn-ghost px-3.5 py-1.5 text-xs"><Send className="w-3.5 h-3.5" /> {busy.notify ? '发送中...' : '发送测试消息'}</button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <Field id="s-tg-t" label="Telegram Bot Token"><SecretInput id="s-tg-t" value={settings.telegramBotToken} onChange={(e) => patch({ telegramBotToken: e.target.value })} placeholder="123456:ABC-DEF..." /></Field>
                <Field id="s-tg-c" label="Telegram Chat ID"><input id="s-tg-c" type="text" value={settings.telegramChatId} onChange={(e) => patch({ telegramChatId: e.target.value })} placeholder="例如 987654321" className="cinema-input w-full px-3.5 py-2.5 text-xs font-mono" /></Field>
              </div>
              <Field id="s-wh" label="自定义 Webhook URL（兼容 Bark / 飞书 / 企业微信）">
                <input id="s-wh" type="url" value={settings.webhookUrl} onChange={(e) => patch({ webhookUrl: e.target.value })} placeholder="https://example.com/webhook" className="cinema-input w-full px-3.5 py-2.5 text-xs font-mono" />
              </Field>
            </div>
          </div>
        )}

        {feedback && (
          <div role={feedback.kind === 'err' ? 'alert' : 'status'} className={`rounded-2xl border px-4 py-3 text-xs flex items-center gap-2 ${feedback.kind === 'err' ? 'border-rose-500/35 bg-rose-500/10 text-rose-200' : 'border-emerald-400/30 bg-emerald-500/10 text-emerald-100'}`}>
            {feedback.kind === 'err' ? <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" /> : <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0" />}
            <span>{feedback.text}</span>
          </div>
        )}

        <div className="flex items-center justify-end gap-3">
          {isDirty && <span className="text-xs text-amber-300">有未保存的更改</span>}
          <button type="submit" disabled={busy.save} className="btn-ivory px-6 py-2.5 text-sm"><Save className="w-4 h-4" /> {busy.save ? '保存中...' : '保存设置'}</button>
        </div>
      </form>
    </div>
  );
};
