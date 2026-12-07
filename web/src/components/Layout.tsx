import React from 'react';
import { Clapperboard, Compass, HardDrive, Settings, Plus, LogOut, ArrowDown, Play } from 'lucide-react';
import type { StorageStats } from '../types';
import { formatBytes, formatSpeed } from '../lib/api';

export type NavTab = 'library' | 'hub' | 'activity' | 'settings';

interface LayoutProps {
  activeTab: NavTab; theaterMode?: boolean; onNavigate: (tab: NavTab) => void;
  onOpenAdd: () => void; onLogout: () => void; storage: StorageStats | null;
  transfer: { dlSpeed: number; upSpeed: number }; activeDownloadsCount?: number; children: React.ReactNode;
}

const NAV_ITEMS: Array<{ id: NavTab; label: string; mobileLabel: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'library', label: '影院', mobileLabel: '影院', icon: Clapperboard },
  { id: 'hub', label: '找片', mobileLabel: '找片', icon: Compass },
  { id: 'activity', label: '传输与空间', mobileLabel: '空间', icon: HardDrive },
  { id: 'settings', label: '设置', mobileLabel: '设置', icon: Settings },
];

const RING_D = 'M18 2.0845 a 15.9155 15.9155 0 0 1 0 31.831 a 15.9155 15.9155 0 0 1 0 -31.831';

export const Layout: React.FC<LayoutProps> = ({
  activeTab, theaterMode = false, onNavigate, onOpenAdd, onLogout, storage, transfer, activeDownloadsCount = 0, children,
}) => {
  if (theaterMode) {
    return <div className="min-h-dvh bg-[#070709] flex flex-col"><main id="main-content" className="flex-1 w-full max-w-[1520px] mx-auto px-3 sm:px-6 py-3 sm:py-5">{children}</main></div>;
  }

  const pct = storage?.usagePercent ?? 0;
  const ringColor = pct >= 90 ? 'text-rose-400' : pct >= 75 ? 'text-amber-400' : 'text-zinc-200';

  return (
    <div className="min-h-dvh flex flex-col">
      <a href="#main-content" className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 btn-ivory px-4 py-2 text-xs">跳到主要内容</a>
      <header className="sticky top-0 z-30 border-b border-white/[0.06] bg-[#070709]/82 backdrop-blur-2xl">
        <div className="max-w-[1400px] mx-auto px-3 sm:px-6 h-14 sm:h-16 flex items-center justify-between gap-2 sm:gap-3">
          <button type="button" onClick={() => onNavigate('library')} className="flex items-center gap-2 sm:gap-2.5 group shrink-0">
            <div className="w-7 h-7 sm:w-8 sm:h-8 rounded-xl bg-[#F5F5F7] text-zinc-950 flex items-center justify-center shadow-[0_4px_18px_rgba(255,255,255,0.16)] group-hover:scale-105 transition"><Play className="w-3.5 h-3.5 fill-current ml-0.5" /></div>
            <span className="text-sm sm:text-[15px] font-semibold tracking-[-0.02em] text-white">CloudVideo</span>
          </button>

          <nav aria-label="主导航" className="hidden md:flex items-center gap-0.5 p-1 rounded-full bg-white/[0.04] border border-white/[0.075]">
            {NAV_ITEMS.map(({ id, label, icon: Icon }) => {
              const active = activeTab === id;
              const badge = id === 'activity' && activeDownloadsCount > 0 ? activeDownloadsCount : undefined;
              return (
                <button
                  key={id} type="button" aria-current={active ? 'page' : undefined} onClick={() => onNavigate(id)}
                  className={`flex items-center gap-1.5 px-4 py-1.5 rounded-full text-[13px] font-medium transition ${active ? 'bg-[#F5F5F7] text-zinc-950 shadow-sm' : 'text-zinc-400 hover:text-zinc-100'}`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span>{label}</span>
                  {badge !== undefined && (
                    <span className={`px-1.5 py-0.5 rounded-full text-[10px] leading-none tabular-nums font-semibold ${active ? 'bg-zinc-900/15 text-zinc-950' : 'bg-amber-400/20 text-amber-300'}`}>
                      {badge}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>

          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            {transfer.dlSpeed > 0 && (
              <button
                type="button" onClick={() => onNavigate('activity')} title="查看下载速率与传输队列"
                aria-label={`当前下载速率 ${formatSpeed(transfer.dlSpeed)}`}
                className="flex items-center gap-1 sm:gap-1.5 px-2 sm:px-3 py-1 sm:py-1.5 rounded-full bg-emerald-500/10 border border-emerald-400/25 text-[11px] sm:text-xs text-emerald-300 tabular-nums whitespace-nowrap hover:bg-emerald-500/15 transition"
              >
                <span className="hidden sm:inline-block w-1.5 h-1.5 rounded-full bg-emerald-400" />
                <ArrowDown className="w-3 h-3 shrink-0" />
                {formatSpeed(transfer.dlSpeed)}
              </button>
            )}

            {storage && (
              <button
                type="button" onClick={() => onNavigate('activity')}
                title={`已用 ${formatBytes(storage.usedBytes)} / 上限 ${formatBytes(storage.limitBytes)}`}
                className="hidden lg:flex items-center gap-2 px-3 py-1.5 rounded-full bg-white/[0.04] hover:bg-white/[0.08] border border-white/[0.075] text-xs text-zinc-200 transition"
              >
                <svg className="w-4 h-4 -rotate-90" viewBox="0 0 36 36" aria-hidden="true">
                  <path className="text-white/10" strokeWidth="4" stroke="currentColor" fill="none" d={RING_D} />
                  <path className={ringColor} strokeWidth="4" strokeDasharray={`${Math.min(100, pct)}, 100`} strokeLinecap="round" stroke="currentColor" fill="none" d={RING_D} />
                </svg>
                <span className="tabular-nums">
                  {formatBytes(storage.usedBytes)}<span className="text-zinc-500"> / {formatBytes(storage.limitBytes)}</span>
                </span>
              </button>
            )}

            <button type="button" onClick={onOpenAdd} className="btn-ivory px-2.5 sm:px-3.5 py-1.5 text-xs whitespace-nowrap">
              <Plus className="w-3.5 h-3.5 stroke-[2.5]" /> <span>添加</span>
            </button>
            <button type="button" onClick={onLogout} aria-label="退出登录" title="退出登录" className="w-9 h-9 sm:w-10 sm:h-10 rounded-full flex items-center justify-center text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.07] transition">
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </div>
      </header>

      <main id="main-content" className="flex-1 max-w-[1400px] w-full mx-auto px-4 sm:px-6 pt-5 pb-24 md:py-7">{children}</main>

      <nav aria-label="底部导航" className="md:hidden fixed bottom-0 inset-x-0 z-40 border-t border-white/[0.08] bg-[#070709]/92 backdrop-blur-2xl pb-[env(safe-area-inset-bottom)]">
        <div className="grid grid-cols-4 h-16 px-2">
          {NAV_ITEMS.map(({ id, mobileLabel, icon: Icon }) => {
            const active = activeTab === id;
            const badge = id === 'activity' && activeDownloadsCount > 0 ? activeDownloadsCount : undefined;
            return (
              <button
                key={id} type="button" aria-current={active ? 'page' : undefined} onClick={() => onNavigate(id)}
                className={`relative flex flex-col items-center justify-center gap-1 min-h-[44px] transition ${active ? 'text-white' : 'text-zinc-500 active:text-zinc-200'}`}
              >
                <div className="relative">
                  <Icon className="w-5 h-5" />
                  {badge !== undefined && (
                    <span className="absolute -top-1 -right-2 min-w-[16px] h-4 px-1 rounded-full bg-amber-400 text-zinc-950 text-[10px] font-bold flex items-center justify-center tabular-nums">
                      {badge}
                    </span>
                  )}
                </div>
                <span className={`text-[10px] ${active ? 'font-semibold' : 'font-normal'}`}>{mobileLabel}</span>
                {active && <span className="absolute top-0 w-7 h-0.5 rounded-full bg-white" />}
              </button>
            );
          })}
        </div>
      </nav>
    </div>
  );
};
