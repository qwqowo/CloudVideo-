import React, { useEffect, useState } from 'react';
import { Edit3, ExternalLink, Eye, History, KeyRound, Play, Plus, RefreshCw, Rss, Trash2 } from 'lucide-react';
import type { HubConfigResponse, ProwlarrTestResult, RssPreviewItem, RssSeenItemRecord, RssSubscriptionRecord } from '../types';
import { apiFetch, formatBytes, formatTimeAgo } from '../lib/api';
import { EmptyState, Modal, NumberInput, SecretInput, Switch, useToast } from './ui';

interface RssForm {
  id?: number; name: string; feedUrl: string; includeRegex: string; excludeRegex: string;
  minSizeMb: number; maxSizeMb: number; intervalMin: number; sequential: boolean; bingeMode: boolean; enabled: boolean;
}
const DEFAULT_FORM: RssForm = {
  name: '', feedUrl: '', includeRegex: '', excludeRegex: '', minSizeMb: 0, maxSizeMb: 8000, intervalMin: 30, sequential: true, bingeMode: false, enabled: true,
};
interface PreviewResult { title?: string; total: number; matchedCount: number; items: RssPreviewItem[]; }

const PreviewList: React.FC<{
  items: RssPreviewItem[]; compact?: boolean; pushingIds?: Set<string>; pushedIds?: Record<string, boolean>; onPush?: (it: RssPreviewItem) => void;
}> = ({ items, compact, pushingIds, pushedIds, onPush }) => (
  !items.length ? (
    <div className="py-6 text-center text-xs text-ink-3 border border-dashed border-hairline radius-theme">
      该 RSS 源暂无条目
    </div>
  ) : (
    <div className={`${compact ? 'max-h-48 overflow-y-auto' : ''} border border-hairline bg-[var(--bg-elevated)] radius-theme`}>
      {(compact ? items.slice(0, 25) : items).map((it) => (
        <div key={it.guid} className="px-3.5 py-2.5 border-b border-hairline last:border-b-0 flex items-center justify-between gap-3 text-xs">
          <div className="min-w-0 space-y-0.5">
            <div className={`text-ink ${compact ? 'truncate' : 'break-all'}`}>{it.title}</div>
            <div className="text-[11px] text-ink-3 font-mono-num">
              {it.sizeBytes > 0 ? formatBytes(it.sizeBytes) : '未知体积'} · {it.reason}{it.alreadySeen ? ' · 已记录' : ''}
            </div>
          </div>
          <div className="flex items-center gap-2.5 shrink-0">
            <span className={`text-[11px] font-medium ${it.matched ? 'text-[var(--ok)]' : 'text-ink-3'}`}>
              {it.matched ? '命中' : '跳过'}
            </span>
            {onPush && (it.magnetUrl || it.downloadUrl) && (
              <button
                type="button"
                disabled={pushingIds?.has(it.guid)}
                onClick={() => onPush(it)}
                className="btn-ghost px-2.5 py-1 text-[11px]"
              >
                {pushedIds?.[it.guid] ? '已推送' : pushingIds?.has(it.guid) ? '推送中...' : '手动下载'}
              </button>
            )}
          </div>
        </div>
      ))}
    </div>
  )
);

export const HubRssPanel: React.FC<{
  mode: 'rss' | 'indexers'; config: HubConfigResponse | null; prowlarrExternalUrl: string; subs: RssSubscriptionRecord[];
  loadingSubs: boolean; pushingIds: Set<string>; pushedIds: Record<string, boolean>;
  onReloadConfig: () => Promise<void>; onReloadSubs: () => Promise<void>; onDownloaded?: (warning?: string) => void;
  onPushItem: (item: { id: string; title: string; magnetUrl: string; downloadUrl: string }, binge: boolean, bindTmdb?: boolean) => Promise<void>;
}> = ({ mode, config, prowlarrExternalUrl, subs, loadingSubs, pushingIds, pushedIds, onReloadConfig, onReloadSubs, onDownloaded, onPushItem }) => {
  const { toast, confirm } = useToast();
  const [runningId, setRunningId] = useState<number | null>(null);
  const [editorOpen, setEditorOpen] = useState(false);
  const [form, setForm] = useState<RssForm>(DEFAULT_FORM);
  const [savingSub, setSavingSub] = useState(false);
  const [editorPreview, setEditorPreview] = useState<PreviewResult | null>(null);
  const [standalonePreview, setStandalonePreview] = useState<PreviewResult | null>(null);
  const [standaloneOpen, setStandaloneOpen] = useState(false);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [historyModal, setHistoryModal] = useState<{ subName: string; items: RssSeenItemRecord[] } | null>(null);

  const [pr, setPr] = useState({ url: 'http://prowlarr:9696', key: '', saving: false, testing: false, test: null as ProwlarrTestResult | null });
  const [idxForm, setIdxForm] = useState({ name: '', url: '', key: '', adding: false });

  useEffect(() => {
    if (config) setPr((p) => ({ ...p, url: config.prowlarrUrl || 'http://prowlarr:9696', key: config.prowlarrApiKey || '' }));
  }, [config]);

  const safeRun = async (fn: () => Promise<void>, errMsg: string) => {
    try { await fn(); } catch (err) { toast.err(err instanceof Error ? err.message : errMsg); }
  };

  const openEditor = (sub?: RssSubscriptionRecord) => {
    setForm(sub ? { id: sub.id, name: sub.name, feedUrl: sub.feedUrl, includeRegex: sub.includeRegex, excludeRegex: sub.excludeRegex, minSizeMb: sub.minSizeMb, maxSizeMb: sub.maxSizeMb, intervalMin: sub.intervalMin, sequential: sub.sequential, bingeMode: sub.bingeMode, enabled: sub.enabled } : DEFAULT_FORM);
    setEditorPreview(null);
    setEditorOpen(true);
  };

  const parseSizeBounds = (minRaw: number, maxRaw: number) => {
    const minSizeMb = Math.max(0, Math.round(Number(minRaw) || 0));
    const maxSizeMb = Math.max(0, Math.round(Number(maxRaw) || 0));
    if (minSizeMb > 0 && maxSizeMb > 0 && minSizeMb > maxSizeMb) { toast.err('最小体积不能大于最大体积'); return null; }
    return { minSizeMb, maxSizeMb };
  };

  const runPreview = async (spec: Pick<RssForm, 'feedUrl' | 'includeRegex' | 'excludeRegex' | 'minSizeMb' | 'maxSizeMb'> & { subscriptionId?: number; title?: string }, standalone: boolean) => {
    if (!spec.feedUrl.trim()) { toast.err('请先填写 RSS 订阅链接'); return; }
    const bounds = parseSizeBounds(spec.minSizeMb, spec.maxSizeMb);
    if (!bounds) return;
    setPreviewLoading(true);
    if (standalone) { setStandalonePreview(null); setStandaloneOpen(true); }
    try {
      const res = await apiFetch<{ total: number; matchedCount: number; items: RssPreviewItem[] }>('/api/rss/preview', {
        method: 'POST', body: JSON.stringify({ ...spec, feedUrl: spec.feedUrl.trim(), ...bounds }),
      });
      if (standalone) setStandalonePreview({ ...res, title: spec.title });
      else setEditorPreview({ ...res, title: spec.title });
    } catch (err) {
      toast.err(err instanceof Error ? err.message : '预览失败');
      if (standalone) setStandaloneOpen(false);
    } finally {
      setPreviewLoading(false);
    }
  };

  const handleSaveRss = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.name.trim() || !form.feedUrl.trim()) return;
    const bounds = parseSizeBounds(form.minSizeMb, form.maxSizeMb);
    if (!bounds) return;
    setSavingSub(true);
    await safeRun(async () => {
      const body = JSON.stringify({
        name: form.name.trim(), feedUrl: form.feedUrl.trim(), includeRegex: form.includeRegex.trim(), excludeRegex: form.excludeRegex.trim(),
        ...bounds, intervalMin: Math.min(1440, Math.max(5, Math.round(Number(form.intervalMin) || 30))),
        sequential: form.sequential, bingeMode: form.bingeMode, enabled: form.enabled,
      });
      await apiFetch(form.id ? `/api/rss/subscriptions/${form.id}` : '/api/rss/subscriptions', { method: form.id ? 'PUT' : 'POST', body });
      toast.ok(form.id ? '订阅规则已更新' : '已添加自动追更订阅');
      setEditorOpen(false);
      await onReloadSubs();
    }, '保存订阅失败');
    setSavingSub(false);
  };

  if (mode === 'indexers') {
    return (
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <section className="cv-surface p-5 sm:p-6 space-y-5">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-ink">Prowlarr 聚合索引</h2>
              <p className="text-xs text-ink-2 mt-1">
                Docker 内网地址保持 <code className="font-mono text-ink bg-[var(--surface-2)] px-1.5 py-0.5 radius-theme">http://prowlarr:9696</code>，粘贴 API Key 即可联动。
              </p>
            </div>
            <a href={prowlarrExternalUrl} target="_blank" rel="noopener noreferrer" className="btn-ghost px-3 py-1.5 text-xs shrink-0">
              打开面板 <ExternalLink className="w-3 h-3" />
            </a>
          </div>

          <div className="space-y-4">
            <div>
              <label className="block text-xs text-ink-2 mb-1.5">Prowlarr 内网地址</label>
              <input
                type="text"
                value={pr.url}
                onChange={(e) => setPr((p) => ({ ...p, url: e.target.value }))}
                placeholder="http://prowlarr:9696"
                className="cv-input w-full px-3.5 py-2.5 text-xs font-mono"
              />
            </div>
            <div>
              <label className="block text-xs text-ink-2 mb-1.5">API Key（Settings → General → Security）</label>
              <SecretInput
                leadingIcon={<KeyRound className="w-3.5 h-3.5" />}
                value={pr.key}
                onChange={(e) => setPr((p) => ({ ...p, key: e.target.value }))}
                placeholder="粘贴 32 位 API Key"
              />
            </div>
            <div className="flex items-center gap-2 pt-1">
              <button
                type="button"
                disabled={pr.saving}
                onClick={async () => {
                  setPr((p) => ({ ...p, saving: true }));
                  await safeRun(async () => {
                    await apiFetch('/api/hub/prowlarr', { method: 'PUT', body: JSON.stringify({ prowlarrUrl: pr.url.trim(), prowlarrApiKey: pr.key.trim() }) });
                    await onReloadConfig();
                    toast.ok('Prowlarr 配置已保存');
                  }, '保存失败');
                  setPr((p) => ({ ...p, saving: false }));
                }}
                className="btn-primary px-5 py-2 text-xs"
              >
                {pr.saving ? '保存中...' : '保存配置'}
              </button>
              <button
                type="button"
                disabled={pr.testing}
                onClick={async () => {
                  setPr((p) => ({ ...p, testing: true, test: null }));
                  await safeRun(async () => {
                    const res = await apiFetch<ProwlarrTestResult>('/api/hub/prowlarr/test', { method: 'POST', body: JSON.stringify({ prowlarrUrl: pr.url.trim(), prowlarrApiKey: pr.key.trim() }) });
                    setPr((p) => ({ ...p, test: res }));
                    if (res.ok) toast.ok(`连接成功，已接入 ${res.indexerCount} 个启用站点`);
                    else toast.err(res.error || '连接失败');
                  }, '测试失败');
                  setPr((p) => ({ ...p, testing: false }));
                }}
                className="btn-ghost px-4 py-2 text-xs"
              >
                {pr.testing ? '检测中...' : '测试连接'}
              </button>
            </div>

            {pr.test && (
              <div
                className={`p-3.5 border border-hairline bg-[var(--surface-2)] border-l-2 radius-theme text-xs space-y-1.5 ${
                  pr.test.ok ? 'border-l-[var(--ok)]' : 'border-l-[var(--danger)]'
                }`}
              >
                <div className={pr.test.ok ? 'text-[var(--ok)] font-medium' : 'text-[var(--danger)] font-medium'}>
                  {pr.test.ok ? `连接成功，已接入 ${pr.test.indexerCount} 个启用站点` : pr.test.error}
                </div>
                {pr.test.ok && pr.test.enabledIndexers.length > 0 && (
                  <div className="text-[11px] text-ink-2 font-mono-num">
                    {pr.test.enabledIndexers.map((i) => i.name).join(' · ')}
                  </div>
                )}
              </div>
            )}
          </div>
        </section>

        <section className="cv-surface p-5 sm:p-6 space-y-5">
          <div>
            <h2 className="text-base font-semibold text-ink">自定义 Torznab 源</h2>
            <p className="text-xs text-ink-2 mt-1">额外挂载 Jackett 或标准 Torznab 接口，与 Prowlarr 并发聚合搜索。</p>
          </div>

          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (!idxForm.name.trim() || !idxForm.url.trim()) return;
              setIdxForm((f) => ({ ...f, adding: true }));
              await safeRun(async () => {
                await apiFetch('/api/hub/indexers', { method: 'POST', body: JSON.stringify({ name: idxForm.name.trim(), url: idxForm.url.trim(), apiKey: idxForm.key.trim(), enabled: true }) });
                setIdxForm({ name: '', url: '', key: '', adding: false });
                await onReloadConfig();
                toast.ok('已添加自定义索引源');
              }, '添加失败');
              setIdxForm((f) => ({ ...f, adding: false }));
            }}
            className="space-y-2.5 pb-5 border-b border-hairline"
          >
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <input
                type="text"
                aria-label="自定义索引源名称"
                value={idxForm.name}
                onChange={(e) => setIdxForm((f) => ({ ...f, name: e.target.value }))}
                placeholder="名称（如 Jackett）"
                className="cv-input px-3 py-2 text-xs"
              />
              <SecretInput
                aria-label="Torznab API Key"
                value={idxForm.key}
                onChange={(e) => setIdxForm((f) => ({ ...f, key: e.target.value }))}
                placeholder="API Key（可选）"
                className="py-2"
              />
            </div>
            <div className="flex gap-2">
              <input
                type="url"
                aria-label="Torznab API 地址"
                value={idxForm.url}
                onChange={(e) => setIdxForm((f) => ({ ...f, url: e.target.value }))}
                placeholder="Torznab API 地址"
                className="cv-input flex-1 px-3 py-2 text-xs font-mono"
              />
              <button
                type="submit"
                disabled={idxForm.adding || !idxForm.name.trim() || !idxForm.url.trim()}
                className="btn-primary px-4 py-2 text-xs shrink-0"
              >
                添加
              </button>
            </div>
          </form>

          <div>
            {!config?.torznabIndexers.length ? (
              <div className="text-xs text-ink-3 py-6 text-center border border-dashed border-hairline radius-theme">
                暂无自定义 Torznab 源
              </div>
            ) : (
              <div className="border border-hairline radius-theme overflow-hidden">
                {config.torznabIndexers.map((idx) => (
                  <div
                    key={idx.id}
                    className="px-3.5 py-3 border-b border-hairline last:border-b-0 flex items-center justify-between gap-3 bg-[var(--bg-elevated)]"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-ink">{idx.name}</div>
                      <div className="text-[11px] text-ink-3 truncate font-mono">{idx.url}</div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <Switch
                        checked={idx.enabled}
                        ariaLabel={`切换 ${idx.name}`}
                        onChange={(next) => void safeRun(async () => {
                          await apiFetch(`/api/hub/indexers/${idx.id}`, { method: 'PUT', body: JSON.stringify({ enabled: next }) });
                          await onReloadConfig();
                        }, '更新失败')}
                      />
                      <button
                        type="button"
                        aria-label={`删除 ${idx.name}`}
                        onClick={async () => {
                          if (!(await confirm({ title: `移除自定义索引源「${idx.name}」？`, description: '移除后将不再参与片源聚合搜索。', confirmLabel: '确认移除', danger: true }))) return;
                          await safeRun(async () => {
                            await apiFetch(`/api/hub/indexers/${idx.id}`, { method: 'DELETE' });
                            await onReloadConfig();
                            toast.ok('已移除索引源');
                          }, '删除失败');
                        }}
                        className="icon-btn w-7 h-7 hover:text-[var(--danger)]"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-ink">自定义 RSS 规则</h2>
          <p className="text-xs text-ink-3 mt-1">
            挂载蜜柑计划、Nyaa、Prowlarr/Jackett 或 PT 订阅源，按正则与体积上限自动筛选下载。
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button type="button" onClick={() => void onReloadSubs()} className="btn-ghost px-3.5 py-2 text-xs">
            <RefreshCw className={`w-3.5 h-3.5 ${loadingSubs ? 'animate-spin' : ''}`} />刷新
          </button>
          <button type="button" onClick={() => openEditor()} className="btn-primary px-4 py-2 text-xs">
            <Plus className="w-3.5 h-3.5" />新建规则
          </button>
        </div>
      </div>

      {!subs.length ? (
        <EmptyState
          icon={<Rss className="w-5 h-5" />}
          title="还没有自定义 RSS 订阅"
          description="添加 RSS 链接并设置包含/排除正则与体积保护，新集发布后自动入库。"
          action={
            <button type="button" onClick={() => openEditor()} className="btn-primary px-5 py-2 text-xs">
              添加第一条规则
            </button>
          }
        />
      ) : (
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
          {subs.map((sub) => {
            const ruleSummary = [
              `每 ${sub.intervalMin} 分钟`,
              sub.sequential ? '边下边播' : '',
              sub.bingeMode ? '追剧托管' : '',
              sub.includeRegex ? `包含 ${sub.includeRegex}` : '',
              sub.excludeRegex ? `排除 ${sub.excludeRegex}` : '',
              (sub.minSizeMb > 0 || sub.maxSizeMb > 0) ? `${sub.minSizeMb || 0}–${sub.maxSizeMb || '∞'} MB` : '',
            ].filter(Boolean).join(' · ');

            return (
              <article key={sub.id} className="cv-card p-5 flex flex-col justify-between gap-4">
                <div className="space-y-2.5">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <h3 className="text-sm font-semibold text-ink truncate">{sub.name}</h3>
                      <div className="text-[11px] text-ink-3 truncate mt-0.5 font-mono">{sub.feedUrl}</div>
                    </div>
                    <Switch
                      checked={sub.enabled}
                      ariaLabel={`启用 ${sub.name}`}
                      onChange={() => void safeRun(async () => {
                        await apiFetch(`/api/rss/subscriptions/${sub.id}`, { method: 'PUT', body: JSON.stringify({ enabled: !sub.enabled }) });
                        await onReloadSubs();
                      }, '切换状态失败')}
                    />
                  </div>

                  <div className="text-xs text-ink-2 font-mono-num truncate" title={ruleSummary}>
                    {ruleSummary}
                  </div>

                  {sub.lastError && (
                    <div className="border-l-2 border-[var(--danger)] pl-2 text-[11px] text-[var(--danger)] line-clamp-2">
                      上次异常：{sub.lastError}
                    </div>
                  )}
                </div>

                <div className="pt-3 border-t border-hairline flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="text-ink-3 flex items-center gap-3 font-mono-num text-[11px]">
                    <span>上次 {formatTimeAgo(sub.lastCheckedAt)}</span>
                    <span>已推送 <strong className="text-ink font-medium">{sub.matchedCount}</strong></span>
                  </div>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      disabled={runningId === sub.id}
                      onClick={async () => {
                        setRunningId(sub.id);
                        await safeRun(async () => {
                          const res = await apiFetch<{ ok: boolean; summary: { fetchedCount: number; pushedCount: number; errors: string[] } }>(`/api/rss/subscriptions/${sub.id}/run`, { method: 'POST' });
                          await onReloadSubs();
                          if (res.summary.errors.length) toast.err(`拉取异常：${res.summary.errors[0]}`);
                          else toast.ok(`「${sub.name}」检测 ${res.summary.fetchedCount} 条，新推送 ${res.summary.pushedCount} 部`);
                          if (res.summary.pushedCount > 0) onDownloaded?.();
                        }, '抓取失败');
                        setRunningId(null);
                      }}
                      className="btn-ghost px-2.5 py-1 text-[11px] mr-1"
                    >
                      <Play className="w-3 h-3 fill-current" />
                      {runningId === sub.id ? '抓取中' : '立即抓取'}
                    </button>
                    <button
                      type="button"
                      aria-label="试跑预览"
                      title="试跑预览"
                      onClick={() => void runPreview({ ...sub, subscriptionId: sub.id, title: sub.name }, true)}
                      className="icon-btn w-7 h-7"
                    >
                      <Eye className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      aria-label="抓取历史"
                      title="抓取历史"
                      onClick={() => void safeRun(async () => {
                        const res = await apiFetch<{ items: RssSeenItemRecord[] }>(`/api/rss/subscriptions/${sub.id}/history`);
                        setHistoryModal({ subName: sub.name, items: res.items });
                      }, '获取历史失败')}
                      className="icon-btn w-7 h-7"
                    >
                      <History className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      aria-label="编辑"
                      title="编辑"
                      onClick={() => openEditor(sub)}
                      className="icon-btn w-7 h-7"
                    >
                      <Edit3 className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      aria-label="删除"
                      title="删除"
                      onClick={async () => {
                        if (!(await confirm({ title: `删除追更规则「${sub.name}」？`, description: '已推送影片不受影响，仅停止后续自动拉取。', confirmLabel: '确认删除', danger: true }))) return;
                        await safeRun(async () => {
                          await apiFetch(`/api/rss/subscriptions/${sub.id}`, { method: 'DELETE' });
                          await onReloadSubs();
                          toast.ok('已删除订阅');
                        }, '删除失败');
                      }}
                      className="icon-btn w-7 h-7 hover:text-[var(--danger)]"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      <Modal open={editorOpen} onClose={() => setEditorOpen(false)} maxWidth="2xl" title={form.id ? '编辑 RSS 追更规则' : '新建 RSS 追更规则'}>
        <form onSubmit={handleSaveRss} className="p-5 sm:p-6 overflow-y-auto space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <label className="block text-xs text-ink-2 mb-1.5">订阅名称</label>
              <input required type="text" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="例如：蜜柑计划 - 新番" className="cv-input w-full px-3.5 py-2.5 text-xs" />
            </div>
            <div>
              <label className="block text-xs text-ink-2 mb-1.5">轮询间隔（分钟，5–1440）</label>
              <NumberInput min={5} max={1440} value={form.intervalMin} onChange={(v) => setForm({ ...form, intervalMin: v })} className="text-xs" />
            </div>
          </div>

          <div>
            <label className="block text-xs text-ink-2 mb-1.5">RSS / Atom 链接</label>
            <input required type="url" value={form.feedUrl} onChange={(e) => setForm({ ...form, feedUrl: e.target.value })} placeholder="https://..." className="cv-input w-full px-3.5 py-2.5 text-xs font-mono" />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            {([['包含关键词（正则）', 'includeRegex', '(1080p|2160p).*(简繁|CHS)'], ['排除关键词（正则）', 'excludeRegex', '720p|合集']] as const).map(([label, key, ph]) => (
              <div key={key}>
                <label className="block text-xs text-ink-2 mb-1.5">{label}</label>
                <input type="text" value={form[key]} onChange={(e) => setForm({ ...form, [key]: e.target.value })} placeholder={ph} className="cv-input w-full px-3.5 py-2.5 text-xs font-mono" />
              </div>
            ))}
          </div>

          <div className="grid grid-cols-2 gap-3.5">
            <div>
              <label className="block text-xs text-ink-2 mb-1.5">最小体积 (MB，0 不限)</label>
              <NumberInput min={0} value={form.minSizeMb} onChange={(v) => setForm({ ...form, minSizeMb: v })} className="text-xs" />
            </div>
            <div>
              <label className="block text-xs text-ink-2 mb-1.5">最大体积保护 (MB，0 不限)</label>
              <NumberInput min={0} value={form.maxSizeMb} onChange={(v) => setForm({ ...form, maxSizeMb: v })} className="text-xs" />
            </div>
          </div>

          <div className="border border-hairline bg-[var(--surface)] radius-theme px-4">
            <div className="border-b border-hairline">
              <Switch checked={form.sequential} onChange={(v) => setForm({ ...form, sequential: v })} label="默认边下边播" />
            </div>
            <div className="border-b border-hairline">
              <Switch checked={form.bingeMode} onChange={(v) => setForm({ ...form, bingeMode: v })} label="启用追剧托管" />
            </div>
            <Switch checked={form.enabled} onChange={(v) => setForm({ ...form, enabled: v })} label="立即启用轮询" />
          </div>

          <div className="border-t border-hairline pt-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                disabled={previewLoading || !form.feedUrl.trim()}
                onClick={() => void runPreview({ ...form, subscriptionId: form.id }, false)}
                className="btn-ghost px-3.5 py-1.5 text-xs"
              >
                <Eye className="w-3.5 h-3.5" />
                {previewLoading ? '正在预览...' : '试跑规则预览（不下载）'}
              </button>
              {editorPreview && (
                <span className="text-xs text-ink-2 font-mono-num">
                  命中 <strong className="text-[var(--ok)]">{editorPreview.matchedCount}</strong> / {editorPreview.total}
                </span>
              )}
            </div>
            {editorPreview && <PreviewList items={editorPreview.items} compact />}
          </div>

          <div className="flex justify-end gap-2 pt-3 border-t border-hairline">
            <button type="button" onClick={() => setEditorOpen(false)} className="btn-ghost px-4 py-2 text-xs">取消</button>
            <button type="submit" disabled={savingSub} className="btn-primary px-5 py-2 text-xs">
              {savingSub ? '保存中...' : '保存规则'}
            </button>
          </div>
        </form>
      </Modal>

      <Modal open={standaloneOpen} onClose={() => setStandaloneOpen(false)} maxWidth="3xl" title={standalonePreview?.title || '订阅规则试跑预览'}>
        <div className="p-5 sm:p-6 overflow-y-auto space-y-3">
          {previewLoading ? (
            <div className="py-12 text-center text-xs text-ink-3">正在拉取 RSS 列表...</div>
          ) : standalonePreview && (
            <>
              <div className="text-xs text-ink-2 font-mono-num">
                共拉取 {standalonePreview.total} 条，命中 <strong className="text-[var(--ok)]">{standalonePreview.matchedCount}</strong> 条
              </div>
              <PreviewList
                items={standalonePreview.items}
                pushingIds={pushingIds}
                pushedIds={pushedIds}
                onPush={(it) => void onPushItem({ id: it.guid, title: it.title, magnetUrl: it.magnetUrl, downloadUrl: it.downloadUrl }, false, false)}
              />
            </>
          )}
        </div>
      </Modal>

      <Modal open={Boolean(historyModal)} onClose={() => setHistoryModal(null)} maxWidth="3xl" title={`${historyModal?.subName || ''} · 抓取记录`}>
        <div className="p-5 sm:p-6 overflow-y-auto">
          {!historyModal?.items.length ? (
            <div className="py-10 text-center text-xs text-ink-3">尚无历史记录</div>
          ) : (
            <div className="border border-hairline bg-[var(--bg-elevated)] radius-theme">
              {historyModal.items.map((it) => (
                <div key={it.itemGuid} className="px-4 py-3 border-b border-hairline last:border-b-0 flex items-center justify-between gap-3 text-xs">
                  <div className="min-w-0 space-y-0.5">
                    <div className="text-ink break-all">{it.title}</div>
                    <div className="text-[11px] text-ink-3 font-mono-num">
                      {formatTimeAgo(it.seenAt)} · {it.sizeBytes > 0 ? formatBytes(it.sizeBytes) : '未知体积'} · {it.reason}
                    </div>
                  </div>
                  <span className={`text-[11px] font-medium shrink-0 ${it.pushed ? 'text-[var(--ok)]' : 'text-ink-3'}`}>
                    {it.pushed ? '已下载' : '已过滤'}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </Modal>
    </div>
  );
};
