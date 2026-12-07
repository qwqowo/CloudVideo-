import React, { useEffect, useState } from 'react';
import { Link2, Upload, Zap, PauseCircle, Repeat, Compass } from 'lucide-react';
import { apiFetch, formatBytes } from '../lib/api';
import { Modal, SegmentedControl, Switch } from './ui';

export const AddTorrentModal: React.FC<{
  open: boolean; onClose: () => void; onAdded: (warning?: string) => void; onGoDiscover?: () => void;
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
    setError(''); setFile(f);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault(); setError(''); setSubmitting(true);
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
      onAdded(res.warning); onClose();
    } catch (err) { setError(err instanceof Error ? err.message : '添加失败，请检查链接'); }
    finally { setSubmitting(false); }
  };

  return (
    <Modal open={open} onClose={onClose} title="添加云端片源" subtitle="支持磁力链接或本地 .torrent 文件">
      <form onSubmit={handleSubmit} className="p-5 sm:p-6 space-y-5 overflow-y-auto">
        <SegmentedControl value={mode} onChange={setMode} className="w-full grid grid-cols-2" options={[{ id: 'magnet', label: '磁力链接', icon: Link2 }, { id: 'file', label: '上传 .torrent', icon: Upload }]} />

        {mode === 'magnet' ? (
          <textarea aria-label="磁力链接" rows={3} value={magnet} onChange={(e) => setMagnet(e.target.value)} placeholder="粘贴 magnet:?xt=urn:btih:... 或 .torrent 下载链接" className="cinema-input w-full px-4 py-3 text-xs font-mono resize-none" />
        ) : (
          <label
            onDragOver={(e) => { e.preventDefault(); setDragging(true); }} onDragLeave={() => setDragging(false)}
            onDrop={(e) => { e.preventDefault(); setDragging(false); acceptFile(e.dataTransfer.files?.[0]); }}
            className={`flex flex-col items-center justify-center gap-2.5 rounded-2xl border border-dashed p-8 cursor-pointer transition ${dragging ? 'border-white/50 bg-white/[0.06]' : 'border-white/15 hover:border-white/35 bg-white/[0.02]'}`}
          >
            <div className="pointer-events-none w-10 h-10 rounded-full bg-white/[0.07] flex items-center justify-center text-zinc-200"><Upload className="w-4 h-4" /></div>
            <span className="pointer-events-none text-xs text-zinc-200 text-center break-all">{file ? `${file.name} (${formatBytes(file.size)})` : dragging ? '松开即可载入种子文件' : '点击选择或拖入 .torrent 文件'}</span>
            {file && <button type="button" onClick={(e) => { e.preventDefault(); setFile(null); }} className="text-[11px] text-zinc-400 hover:text-white underline">清除已选文件</button>}
            <input type="file" accept=".torrent" className="hidden" onChange={(e) => acceptFile(e.target.files?.[0])} />
          </label>
        )}

        <div className="space-y-2.5">
          <div className={`px-4 py-1 rounded-2xl border transition ${sequential ? 'bg-white/[0.05] border-white/15' : 'bg-white/[0.02] border-white/[0.06]'}`}>
            <Switch checked={sequential} onChange={setSequential} label="边下边播（顺序下载）" description="优先拉取片头片尾索引，缓冲几秒即可直接开播" icon={<Zap className={`w-4 h-4 ${sequential ? 'text-amber-400' : 'text-zinc-500'}`} />} />
          </div>
          <div className={`px-4 py-1 rounded-2xl border transition ${bingeMode ? 'bg-amber-500/10 border-amber-400/30' : 'bg-white/[0.02] border-white/[0.06]'}`}>
            <Switch checked={bingeMode} onChange={(next) => { setBingeMode(next); if (next) setPaused(false); }} accent="amber" label="整季追剧托管" description="只下前几集，看到 70% 自动预载下集，省硬盘追完大合集" icon={<Repeat className={`w-4 h-4 ${bingeMode ? 'text-amber-400' : 'text-zinc-500'}`} />} />
            {bingeMode && (
              <div className="pb-3 pt-2.5 border-t border-white/[0.08] flex items-center justify-between text-xs">
                <span className="text-zinc-300">初始预载集数</span>
                <div className="flex items-center gap-1.5">
                  {[1, 2, 3].map((n) => <button key={n} type="button" onClick={() => setBingeWindow(n)} className={`px-3 py-1 rounded-full text-xs transition ${bingeWindow === n ? 'bg-amber-400 text-zinc-950 font-medium' : 'bg-white/[0.07] text-zinc-300 hover:bg-white/[0.12]'}`}>前 {n} 集</button>)}
                </div>
              </div>
            )}
          </div>
          {!bingeMode && (
            <div className={`px-4 py-1 rounded-2xl border transition ${paused ? 'bg-white/[0.05] border-white/15' : 'bg-white/[0.02] border-white/[0.06]'}`}>
              <Switch checked={paused} onChange={setPaused} label="先暂停载入（稍后手动选集）" description="添加后进入影片详情自行勾选想看的单集" icon={<PauseCircle className="w-4 h-4 text-zinc-400" />} />
            </div>
          )}
        </div>

        {error && <div role="alert" className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200">{error}</div>}
        <div className="flex items-center justify-between gap-3 pt-1">
          {onGoDiscover ? <button type="button" onClick={() => { onClose(); onGoDiscover(); }} className="inline-flex items-center gap-1.5 text-xs text-zinc-400 hover:text-white transition"><Compass className="w-3.5 h-3.5" /> 没有链接？去在线搜片</button> : <span />}
          <div className="flex items-center gap-2">
            <button type="button" onClick={onClose} className="btn-ghost px-4 py-2 text-xs">取消</button>
            <button type="submit" disabled={submitting} className="btn-ivory px-5 py-2 text-xs">{submitting ? '正在添加...' : '开始下载'}</button>
          </div>
        </div>
      </form>
    </Modal>
  );
};
