import React, { useEffect, useState } from 'react';
import { Compass, Link2, PauseCircle, Repeat, Upload, Zap } from 'lucide-react';
import { apiFetch, formatBytes } from '../lib/api';
import { Modal, SegmentedControl, Switch } from './ui';

export const AddTorrentModal: React.FC<{
  open: boolean;
  onClose: () => void;
  onAdded: (warning?: string) => void;
  onGoDiscover?: () => void;
}> = ({ open, onClose, onAdded, onGoDiscover }) => {
  const [mode, setMode] = useState<'magnet' | 'file'>('magnet');
  const [magnet, setMagnet] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [dragging, setDragging] = useState(false);
  const [sequential, setSequential] = useState(true);
  const [bingeMode, setBingeMode] = useState(false);
  const [bingeWindow, setBingeWindow] = useState(2);
  const [paused, setPaused] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => { if (!open) { setError(''); setDragging(false); } }, [open]);

  const acceptFile = (f?: File | null) => {
    if (!f) return;
    if (!f.name.toLowerCase().endsWith('.torrent')) { setError('仅支持 .torrent 种子文件'); return; }
    setError('');
    setFile(f);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      const effectivePaused = bingeMode ? false : paused;
      let res: { ok: boolean; warning?: string };
      if (mode === 'magnet') {
        const trimmed = magnet.trim();
        if (!trimmed) { setError('请粘贴磁力链接（magnet:?xt=...）或种子链接'); return; }
        res = await apiFetch('/api/torrents/magnet', {
          method: 'POST',
          body: JSON.stringify({ magnet: trimmed, sequential, firstLastPiecePrio: sequential, paused: effectivePaused, bingeMode, bingeWindow }),
        });
        setMagnet('');
      } else {
        if (!file) { setError('请选择或拖入一个 .torrent 种子文件'); return; }
        const form = new FormData();
        form.append('file', file);
        [['sequential', sequential], ['firstLastPiecePrio', sequential], ['paused', effectivePaused], ['bingeMode', bingeMode], ['bingeWindow', bingeWindow]]
          .forEach(([k, v]) => form.append(String(k), String(v)));
        res = await apiFetch('/api/torrents/upload', { method: 'POST', body: form });
        setFile(null);
      }
      onAdded(res.warning);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '添加失败，请检查链接');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} title="添加片源" subtitle="粘贴磁力链接或上传本地 .torrent 种子文件">
      <form onSubmit={handleSubmit} className="p-5 sm:p-6 space-y-5 overflow-y-auto">
        <SegmentedControl
          value={mode}
          onChange={setMode}
          className="w-full"
          options={[
            { id: 'magnet', label: '磁力链接', icon: Link2 },
            { id: 'file', label: '上传 .torrent', icon: Upload },
          ]}
        />

        {mode === 'magnet' ? (
          <textarea
            aria-label="磁力链接"
            rows={3}
            value={magnet}
            onChange={(e) => setMagnet(e.target.value)}
            placeholder="粘贴 magnet:?xt=urn:btih:... 或 .torrent 下载链接"
            className="cv-input w-full px-3.5 py-3 text-xs font-mono resize-none"
          />
        ) : (
          <label
            onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => { e.preventDefault(); setDragging(false); acceptFile(e.dataTransfer.files?.[0]); }}
            className={`flex flex-col items-center justify-center gap-2.5 border border-dashed p-8 cursor-pointer transition radius-theme ${
              dragging
                ? 'border-[var(--signal)] bg-[var(--accent-subtle)]'
                : 'border-hairline bg-[var(--surface-2)] hover:border-[var(--border-strong)]'
            }`}
          >
            <div className="pointer-events-none w-9 h-9 border border-hairline bg-[var(--surface)] flex items-center justify-center text-ink-2 radius-theme">
              <Upload className="w-4 h-4" />
            </div>
            <span className="pointer-events-none text-xs text-ink text-center break-all">
              {file ? `${file.name} (${formatBytes(file.size)})` : dragging ? '松开即可载入种子文件' : '点击选择或拖入 .torrent 文件'}
            </span>
            {file && (
              <button
                type="button"
                onClick={(e) => { e.preventDefault(); setFile(null); }}
                className="text-[11px] text-ink-3 hover:text-ink underline underline-offset-4"
              >
                清除已选文件
              </button>
            )}
            <input type="file" accept=".torrent" className="hidden" onChange={(e) => acceptFile(e.target.files?.[0])} />
          </label>
        )}

        {/* Unified Hairline Option Group — Zero Nested Cards */}
        <div className="border border-hairline bg-[var(--surface)] divide-y divide-[var(--border)] radius-theme">
          <div className="px-4 py-1">
            <Switch
              checked={sequential}
              onChange={setSequential}
              label="边下边播（顺序下载）"
              description="优先拉取片头片尾索引，缓冲几秒即可直接开播"
              icon={<Zap className={`w-4 h-4 ${sequential ? 'text-signal' : 'text-ink-3'}`} />}
            />
          </div>

          <div className="px-4 py-1">
            <Switch
              checked={bingeMode}
              onChange={(next) => { setBingeMode(next); if (next) setPaused(false); }}
              label="整季追剧托管"
              description="只下前几集，看到 70% 自动预载下集，节省磁盘空间"
              icon={<Repeat className={`w-4 h-4 ${bingeMode ? 'text-signal' : 'text-ink-3'}`} />}
            />
            {bingeMode && (
              <div className="pb-3 pt-2.5 border-t border-hairline flex items-center justify-between text-xs">
                <span className="text-ink-2">初始预载集数</span>
                <div className="inline-flex border border-hairline radius-theme overflow-hidden">
                  {[1, 2, 3].map((n) => (
                    <button
                      key={n}
                      type="button"
                      onClick={() => setBingeWindow(n)}
                      className={`px-3 py-1 text-xs transition ${
                        bingeWindow === n
                          ? 'bg-[var(--accent)] text-[var(--accent-fg)] font-medium'
                          : 'text-ink-2 hover:text-ink hover:bg-[var(--surface-2)]'
                      }`}
                    >
                      前 {n} 集
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          {!bingeMode && (
            <div className="px-4 py-1">
              <Switch
                checked={paused}
                onChange={setPaused}
                label="先暂停载入（稍后手动选集）"
                description="添加后进入影片详情自行勾选想看的单集"
                icon={<PauseCircle className={`w-4 h-4 ${paused ? 'text-signal' : 'text-ink-3'}`} />}
              />
            </div>
          )}
        </div>

        {error && (
          <div role="alert" className="border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-xs text-[var(--danger)] radius-theme">
            {error}
          </div>
        )}

        <div className="flex items-center justify-between gap-3 pt-1">
          {onGoDiscover ? (
            <button
              type="button"
              onClick={() => { onClose(); onGoDiscover(); }}
              className="inline-flex items-center gap-1.5 text-xs text-ink-2 hover:text-ink transition"
            >
              <Compass className="w-3.5 h-3.5" /> 去发现与搜源
            </button>
          ) : (
            <span />
          )}
          <div className="flex items-center gap-2">
            <button type="button" onClick={onClose} className="btn-ghost px-4 py-2 text-xs">取消</button>
            <button type="submit" disabled={submitting} className="btn-primary px-5 py-2 text-xs">
              {submitting ? '正在添加...' : '开始下载'}
            </button>
          </div>
        </div>
      </form>
    </Modal>
  );
};
