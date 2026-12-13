import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Bell, Globe, HardDrive, Layers, RefreshCw, Save, Send, ShieldCheck, Zap } from 'lucide-react';
import type { AppSettings, StorageStats } from '../types';
import { apiFetch } from '../lib/api';
import { StyleStudioGrid } from '../components/Layout';
import { NumberInput, SecretInput, SegmentedControl, Skeleton, Switch, useToast } from '../components/ui';

const DELAY_PRESETS = [
  { label: '立即卸载', val: 0 },
  { label: '2 小时', val: 2 },
  { label: '12 小时', val: 12 },
  { label: '24 小时', val: 24 },
  { label: '72 小时', val: 72 },
];

const Field: React.FC<{ id?: string; label: string; hint?: string; className?: string; children: React.ReactNode }> = ({
  id, label, hint, className = '', children,
}) => (
  <div className={className}>
    <label htmlFor={id} className="block text-xs font-medium text-ink-2 mb-1.5">{label}</label>
    {children}
    {hint && <p className="text-[11px] text-ink-3 mt-1.5 leading-relaxed">{hint}</p>}
  </div>
);

export const SettingsPage: React.FC<{
  onUpdated: () => void;
  demoMode?: boolean;
  onToggleDemoMode?: () => void;
}> = ({ onUpdated, demoMode = false, onToggleDemoMode }) => {
  const { toast } = useToast();
  const [subTab, setSubTab] = useState<'appearance' | 'storage' | 'network' | 'integrations'>('appearance');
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
      setSettings(res.settings);
      setSavedJson(JSON.stringify(res.settings));
      setQbit(res.qbit);
    } catch (e) {
      if (!(e instanceof DOMException && e.name === 'AbortError')) setLoadErr(e instanceof Error ? e.message : '加载设置失败');
    }
  }, []);

  useEffect(() => {
    const c = new AbortController();
    void load(c.signal);
    return () => c.abort();
  }, [load]);

  const isDirty = useMemo(() => Boolean(settings && savedJson && JSON.stringify(settings) !== savedJson), [settings, savedJson]);
  const patch = (next: Partial<AppSettings>) => setSettings((cur) => (cur ? { ...cur, ...next } : cur));

  const runOp = async (key: 'save' | 'sync' | 'notify', fn: () => Promise<void>) => {
    setBusy((b) => ({ ...b, [key]: true }));
    setFeedback(null);
    try { await fn(); }
    catch (e) {
      const msg = e instanceof Error ? e.message : '操作失败';
      setFeedback({ kind: 'err', text: msg });
      toast.err(msg);
    } finally {
      setBusy((b) => ({ ...b, [key]: false }));
    }
  };

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    if (!settings) return;
    void runOp('save', async () => {
      const res = await apiFetch<{ settings: AppSettings; qbitSynced: boolean }>('/api/settings', {
        method: 'PUT',
        body: JSON.stringify(settings),
      });
      setSettings(res.settings);
      setSavedJson(JSON.stringify(res.settings));
      setFeedback({
        kind: 'ok',
        text: res.qbitSynced ? '设置已保存并同步到下载引擎。' : '设置已保存（下载引擎离线，恢复后自动同步）。',
      });
      toast.ok('设置已保存');
      onUpdated();
    });
  };

  if (loadErr) {
    return (
      <div className="max-w-xl mx-auto cv-surface p-8 text-center space-y-4">
        <AlertTriangle className="w-6 h-6 text-[var(--danger)] mx-auto" />
        <div className="text-sm font-medium text-ink">无法加载设置</div>
        <p className="text-xs text-ink-2">{loadErr}</p>
        <button type="button" onClick={() => void load()} className="btn-primary px-5 py-2 text-xs">
          <RefreshCw className="w-3.5 h-3.5" /> 重试
        </button>
      </div>
    );
  }

  if (!settings) {
    return (
      <div className="max-w-4xl mx-auto space-y-5">
        <Skeleton className="h-10 w-52" />
        <Skeleton className="h-72 w-full" />
      </div>
    );
  }

  return (
    <div className="max-w-4xl mx-auto space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div>
          <h1 className="text-xl sm:text-2xl font-semibold tracking-[-0.02em] text-ink">设置</h1>
          <p className="text-xs text-ink-2 mt-1">管理界面风格、空间自动清理、下载网络以及海报与消息推送。</p>
        </div>
        <div className="inline-flex items-center gap-2 text-xs text-ink-2 self-start sm:self-end">
          <span
            className="w-1.5 h-1.5 rounded-full shrink-0"
            style={{ backgroundColor: qbit.connected ? 'var(--ok)' : 'var(--warn)' }}
          />
          <span className="font-mono-num">
            {qbit.connected ? `qBittorrent ${qbit.version}` : '下载引擎离线'}
          </span>
        </div>
      </div>

      {/* Underline Navigation */}
      <SegmentedControl
        value={subTab}
        onChange={setSubTab}
        className="w-full"
        options={[
          { id: 'appearance', label: '界面风格', icon: Layers },
          { id: 'storage', label: '空间与清理', icon: HardDrive },
          { id: 'network', label: '网络与 BT', icon: Globe },
          { id: 'integrations', label: '海报与推送', icon: Bell },
        ]}
      />

      {subTab === 'appearance' && (
        <StyleStudioGrid demoMode={demoMode} onToggleDemoMode={onToggleDemoMode} />
      )}

      <form onSubmit={handleSave} className={subTab === 'appearance' ? 'hidden' : 'space-y-5'}>
        {subTab === 'storage' && (
          <div className="cv-surface p-5 sm:p-6 space-y-6">
            <div>
              <h2 className="text-sm font-medium text-ink">存储配额与观看阈值</h2>
              <p className="text-xs text-ink-2 mt-0.5">控制本地磁盘占用水位以及剧集自动预载策略。</p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <Field id="s-limit" label="存储上限 (GB)" hint="120G 盘建议设为 90–95 GB">
                <NumberInput id="s-limit" min={1} max={10000} value={settings.storageLimitGb} onChange={(v) => patch({ storageLimitGb: v })} />
              </Field>
              <Field id="s-th" label="看完判定阈值 (%)" hint="默认播到 90% 记为已看">
                <NumberInput id="s-th" min={50} max={99} value={Math.round(settings.watchedThreshold * 100)} onChange={(v) => patch({ watchedThreshold: v / 100 })} />
              </Field>
              <Field id="s-binge" label="追剧默认预载集数" hint="播到 70% 自动预载下集">
                <NumberInput id="s-binge" min={1} max={10} value={settings.bingePreloadCount} onChange={(v) => patch({ bingePreloadCount: v })} />
              </Field>
            </div>

            <div className="pt-5 border-t border-hairline space-y-2.5">
              <label htmlFor="s-delay" className="block text-xs font-medium text-ink-2">
                看完后延迟自动卸载（0 小时表示看完立即清理）
              </label>
              <div className="flex items-center gap-2 flex-wrap">
                {DELAY_PRESETS.map((p) => {
                  const active = settings.autoDeleteDelayHours === p.val;
                  return (
                    <button
                      key={p.val}
                      type="button"
                      onClick={() => patch({ autoDeleteDelayHours: p.val })}
                      className={`px-3 py-1.5 text-xs border transition radius-theme ${
                        active
                          ? 'bg-[var(--accent)] text-[var(--accent-fg)] border-transparent font-medium'
                          : 'border-hairline text-ink-2 hover:text-ink hover:bg-[var(--surface-2)]'
                      }`}
                    >
                      {p.label}
                    </button>
                  );
                })}
                <div className="w-24">
                  <NumberInput
                    id="s-delay"
                    min={0}
                    max={720}
                    step={0.5}
                    value={settings.autoDeleteDelayHours}
                    onChange={(v) => patch({ autoDeleteDelayHours: v })}
                    className="px-3 py-1.5 text-xs"
                  />
                </div>
              </div>
            </div>

            <div className="pt-4 border-t border-hairline">
              <Switch
                label="自动清理与超水位保护"
                description="看完到期后自动卸载未锁定影片；超出存储上限时按最久未看自动释放空间"
                checked={settings.autoCleanupEnabled}
                onChange={(v) => patch({ autoCleanupEnabled: v })}
              />
            </div>
          </div>
        )}

        {subTab === 'network' && (
          <div className="space-y-5">
            <div className="cv-surface p-5 sm:p-6 space-y-5">
              <div>
                <h2 className="text-sm font-medium text-ink">传输限速与加速</h2>
                <p className="text-xs text-ink-2 mt-0.5">控制 BT 上传带宽与公共 Tracker 节点。</p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-start">
                <Field id="s-up" label="BT 上传限速 (KB/s，0 为不限速)" hint="防止上传占满观影带宽与流量包">
                  <NumberInput id="s-up" min={0} max={1000000} step={64} value={settings.uploadLimitKbps} onChange={(v) => patch({ uploadLimitKbps: v })} />
                </Field>
                <div className="space-y-1.5">
                  <div className="text-xs font-medium text-ink-2">公共 Tracker 同步</div>
                  <button
                    type="button"
                    disabled={busy.sync}
                    onClick={() => void runOp('sync', async () => {
                      const r = await apiFetch<{ count: number; updatedTorrents: number }>('/api/trackers/sync', { method: 'POST' });
                      const m = `已注入 ${r.count} 条高速公共 Tracker（同步至 ${r.updatedTorrents} 个任务）。`;
                      setFeedback({ kind: 'ok', text: m });
                      toast.ok(m);
                    })}
                    className="btn-ghost px-3.5 py-2.5 text-xs"
                  >
                    <Zap className="w-3.5 h-3.5 text-signal" />
                    {busy.sync ? '同步中...' : '同步高速公共 Tracker'}
                  </button>
                  <p className="text-[11px] text-ink-3">加速冷门磁力与公开资源寻找节点</p>
                </div>
              </div>

              <div className="pt-4 border-t border-hairline">
                <Switch
                  label="下载完成后自动停种"
                  description="公开 BT 推荐开启以节省流量；使用私有 PT 站请关闭"
                  checked={settings.stopSeedingOnComplete}
                  onChange={(v) => patch({ stopSeedingOnComplete: v })}
                />
              </div>
            </div>

            <div className="cv-surface p-5 sm:p-6 space-y-4">
              <Switch
                label="BT 出口代理（HTTP / SOCKS5）"
                description="将下载与 Tracker 流量转发至指定代理服务器"
                checked={settings.proxyEnabled}
                onChange={(v) => patch({ proxyEnabled: v, proxyType: v && settings.proxyType === 'none' ? 'socks5' : settings.proxyType })}
              />
              {settings.proxyEnabled && (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5 pt-4 border-t border-hairline">
                  <Field id="p-type" label="协议">
                    <select
                      id="p-type"
                      value={settings.proxyType}
                      onChange={(e) => patch({ proxyType: e.target.value as AppSettings['proxyType'] })}
                      className="cv-input w-full px-3 py-2 text-xs"
                    >
                      <option value="socks5">SOCKS5</option>
                      <option value="http">HTTP</option>
                    </select>
                  </Field>
                  <Field id="p-host" label="代理主机">
                    <input
                      id="p-host"
                      type="text"
                      value={settings.proxyHost}
                      onChange={(e) => patch({ proxyHost: e.target.value })}
                      placeholder="127.0.0.1"
                      className="cv-input w-full px-3 py-2 text-xs font-mono"
                    />
                  </Field>
                  <Field id="p-port" label="端口">
                    <NumberInput id="p-port" min={1} max={65535} value={settings.proxyPort} onChange={(v) => patch({ proxyPort: v })} className="px-3 py-2 text-xs" />
                  </Field>
                  <Field id="p-user" label="用户名（可选）">
                    <input
                      id="p-user"
                      type="text"
                      value={settings.proxyUsername}
                      onChange={(e) => patch({ proxyUsername: e.target.value })}
                      className="cv-input w-full px-3 py-2 text-xs"
                    />
                  </Field>
                  <Field id="p-pass" label="密码（可选）" className="sm:col-span-2">
                    <SecretInput id="p-pass" value={settings.proxyPassword} onChange={(e) => patch({ proxyPassword: e.target.value })} />
                  </Field>
                </div>
              )}
            </div>
          </div>
        )}

        {subTab === 'integrations' && (
          <div className="space-y-5">
            <div className="cv-surface p-5 sm:p-6 space-y-3">
              <div>
                <label htmlFor="s-tmdb" className="block text-sm font-medium text-ink">TMDB 海报与简介刮削</label>
                <p className="text-xs text-ink-2 mt-0.5 leading-relaxed">
                  不填 Key 也已内置 Bangumi.tv 每日新番日历与热门片单；填入 TMDB Key 后可自动刮削本地影片海报与演职员表。
                </p>
              </div>
              <SecretInput
                id="s-tmdb"
                value={settings.tmdbApiKey}
                onChange={(e) => patch({ tmdbApiKey: e.target.value })}
                placeholder="输入 TMDB API Key 或 Read Access Token"
              />
            </div>

            <div className="cv-surface p-5 sm:p-6 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-medium text-ink">在线中文字幕源</h2>
                  <p className="text-xs text-ink-2 mt-0.5">
                    播放页支持多源并发搜字幕并自动解压转码挂载（支持 GBK / UTF-16 / ZIP / 7z / RAR）。
                  </p>
                </div>
                <span className="inline-flex items-center gap-1.5 text-[11px] text-ink-2 shrink-0">
                  <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: 'var(--ok)' }} />
                  射手哈希直配已内置（免 Key）
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <Field id="s-assrt" label="伪射手 Assrt API Token" hint="覆盖绝大多数简繁双语电影与剧集字幕">
                  <SecretInput id="s-assrt" value={settings.assrtToken || ''} onChange={(e) => patch({ assrtToken: e.target.value })} placeholder="在 assrt.net 获取 Token" />
                </Field>
                <Field id="s-subdl" label="SubDL API Key" hint="免费额度高，支持按 TMDB ID 精准匹配">
                  <SecretInput id="s-subdl" value={settings.subdlApiKey || ''} onChange={(e) => patch({ subdlApiKey: e.target.value })} placeholder="在 subdl.com 申请 API Key" />
                </Field>
              </div>

              <div className="pt-4 border-t border-hairline space-y-3">
                <div className="text-xs text-ink-3">OpenSubtitles REST API v1（可选补充源）</div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                  <Field id="s-os-k" label="API Key">
                    <SecretInput id="s-os-k" value={settings.openSubtitlesApiKey || ''} onChange={(e) => patch({ openSubtitlesApiKey: e.target.value })} placeholder="OpenSubtitles API Key" />
                  </Field>
                  <Field id="s-os-u" label="用户名（可选）">
                    <input id="s-os-u" type="text" value={settings.openSubtitlesUsername || ''} onChange={(e) => patch({ openSubtitlesUsername: e.target.value })} placeholder="可选" className="cv-input w-full px-3 py-2.5 text-xs" />
                  </Field>
                  <Field id="s-os-p" label="密码（可选）">
                    <SecretInput id="s-os-p" value={settings.openSubtitlesPassword || ''} onChange={(e) => patch({ openSubtitlesPassword: e.target.value })} placeholder="可选" />
                  </Field>
                </div>
              </div>
            </div>

            <div className="cv-surface p-5 sm:p-6 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h2 className="text-sm font-medium text-ink">下载与追更消息推送</h2>
                  <p className="text-xs text-ink-2 mt-0.5">影片下载完成或智能订阅命中新集时发送通知。</p>
                </div>
                <button
                  type="button"
                  disabled={busy.notify}
                  onClick={() => void runOp('notify', async () => {
                    const saved = await apiFetch<{ settings: AppSettings }>('/api/settings', { method: 'PUT', body: JSON.stringify(settings) });
                    setSettings(saved.settings);
                    setSavedJson(JSON.stringify(saved.settings));
                    onUpdated();
                    const res = await apiFetch<{ ok: boolean; telegramSent: boolean; webhookSent: boolean; errors: string[] }>('/api/notifications/test', { method: 'POST' });
                    const msg = res.ok
                      ? `测试推送已发出（Telegram：${res.telegramSent ? '成功' : '未填'} · Webhook：${res.webhookSent ? '成功' : '未填'}）。`
                      : res.errors.length ? `推送失败：${res.errors.join('；')}` : '请先填写 Telegram 或 Webhook 配置。';
                    setFeedback({ kind: res.ok ? 'ok' : 'err', text: msg });
                    if (res.ok) toast.ok('测试推送已发出'); else toast.err(msg);
                  })}
                  className="btn-ghost px-3.5 py-1.5 text-xs self-start sm:self-auto"
                >
                  <Send className="w-3.5 h-3.5" />
                  {busy.notify ? '发送中...' : '发送测试消息'}
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <Field id="s-tg-t" label="Telegram Bot Token">
                  <SecretInput id="s-tg-t" value={settings.telegramBotToken} onChange={(e) => patch({ telegramBotToken: e.target.value })} placeholder="123456:ABC-DEF..." />
                </Field>
                <Field id="s-tg-c" label="Telegram Chat ID">
                  <input id="s-tg-c" type="text" value={settings.telegramChatId} onChange={(e) => patch({ telegramChatId: e.target.value })} placeholder="例如 987654321" className="cv-input w-full px-3.5 py-2.5 text-xs font-mono" />
                </Field>
              </div>

              <Field id="s-wh" label="自定义 Webhook URL（兼容 Bark / 飞书 / 企业微信）">
                <input id="s-wh" type="url" value={settings.webhookUrl} onChange={(e) => patch({ webhookUrl: e.target.value })} placeholder="https://example.com/webhook" className="cv-input w-full px-3.5 py-2.5 text-xs font-mono" />
              </Field>
            </div>
          </div>
        )}

        {feedback && (
          <div
            role={feedback.kind === 'err' ? 'alert' : 'status'}
            className={`border px-4 py-3 text-xs flex items-center gap-2.5 radius-theme ${
              feedback.kind === 'err'
                ? 'border-rose-500/30 bg-rose-500/10 text-[var(--danger)]'
                : 'border-hairline bg-[var(--surface)] text-ink'
            }`}
          >
            {feedback.kind === 'err' ? (
              <AlertTriangle className="w-4 h-4 shrink-0" />
            ) : (
              <ShieldCheck className="w-4 h-4 shrink-0" style={{ color: 'var(--ok)' }} />
            )}
            <span>{feedback.text}</span>
          </div>
        )}

        <div className="flex items-center justify-end gap-3 pt-1">
          {isDirty && (
            <span className="inline-flex items-center gap-1.5 text-xs text-ink-2">
              <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: 'var(--warn)' }} />
              有未保存的更改
            </span>
          )}
          <button type="submit" disabled={busy.save} className="btn-primary px-5 py-2 text-xs">
            <Save className="w-3.5 h-3.5" />
            {busy.save ? '保存中...' : '保存设置'}
          </button>
        </div>
      </form>
    </div>
  );
};
