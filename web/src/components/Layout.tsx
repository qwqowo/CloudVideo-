import React, { useEffect, useRef, useState } from 'react';
import {
  Check, Clapperboard, Compass, Dices, Film, HardDrive, LogOut,
  Palette, Play, Plus, Search, Settings, X,
} from 'lucide-react';
import type { StorageStats } from '../types';
import { formatBytes, formatSpeed } from '../lib/api';
import { THEMES, useTheme, type ThemeMeta, type UiSkinId } from '../lib/theme';
import { useToast } from './ui';

export type NavTab = 'library' | 'hub' | 'activity' | 'settings';

export interface LayoutProps {
  activeTab: NavTab;
  theaterMode?: boolean;
  onNavigate: (tab: NavTab) => void;
  onOpenAdd: () => void;
  onOpenCommand: () => void;
  onLogout: () => void;
  storage: StorageStats | null;
  transfer: { dlSpeed: number; upSpeed: number };
  activeDownloadsCount: number;
  connectedViaSse?: boolean;
  demoMode?: boolean;
  hasRealTorrents?: boolean;
  onToggleDemoMode?: () => void;
  children: React.ReactNode;
}

const NAV_ITEMS: Array<{ id: NavTab; label: string; shortLabel: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'library', label: '影院', shortLabel: '影院', icon: Clapperboard },
  { id: 'hub', label: '发现与订阅', shortLabel: '发现', icon: Compass },
  { id: 'activity', label: '传输与空间', shortLabel: '传输', icon: HardDrive },
  { id: 'settings', label: '设置', shortLabel: '设置', icon: Settings },
];

/** Architectural wireframe thumbnail for each of the 4 UI systems */
const SkinWireframe: React.FC<{ id: UiSkinId }> = ({ id }) => {
  if (id === 'cinema') {
    return (
      <div className="keep-dark w-full h-[148px] bg-[#000000] p-2.5 flex flex-col gap-2 overflow-hidden rounded-[8px] border border-white/10">
        <div className="flex items-center justify-between">
          <div className="w-8 h-1.5 rounded-full bg-white/80" />
          <div className="flex gap-1.5"><span className="w-4 h-1 rounded-full bg-white/50" /><span className="w-4 h-1 rounded-full bg-white/20" /><span className="w-4 h-1 rounded-full bg-white/20" /></div>
          <div className="w-3 h-3 rounded-full bg-white/15" />
        </div>
        <div className="flex-1 rounded-[6px] bg-gradient-to-tr from-[#1a1816] via-[#272320] to-[#111113] p-2 flex flex-col justify-end">
          <div className="w-16 h-2 rounded-full bg-white/90" />
          <div className="w-8 h-1.5 rounded-full bg-white/80 mt-1.5" />
        </div>
        <div className="grid grid-cols-3 gap-1.5">
          {[0, 1, 2].map((i) => <div key={i} className="h-7 rounded-[4px] bg-[#19191d]" />)}
        </div>
      </div>
    );
  }
  if (id === 'mubi') {
    return (
      <div className="keep-dark w-full h-[148px] bg-[#0a0a0a] p-2.5 flex flex-col gap-2 overflow-hidden border border-white/15">
        <div className="flex items-center justify-between pb-1.5 border-b border-white/15">
          <div className="w-10 h-1 bg-white/85" />
          <div className="flex gap-1.5"><span className="w-3 h-1 bg-[#4f83ff]" /><span className="w-3 h-1 bg-white/25" /><span className="w-3 h-1 bg-white/25" /></div>
        </div>
        <div className="grid grid-cols-12 gap-1.5 flex-1">
          <div className="col-span-5 flex flex-col justify-between py-0.5">
            <div className="space-y-1">
              <div className="w-8 h-1 bg-white/35" />
              <div className="w-14 h-2 bg-white/90" />
            </div>
            <div className="w-10 h-2.5 bg-[#1d4ed8]" />
          </div>
          <div className="col-span-7 bg-gradient-to-br from-[#231f20] to-[#111]" />
        </div>
        <div className="grid grid-cols-4 gap-1.5">
          {[0, 1, 2, 3].map((i) => <div key={i} className="h-6 bg-[#1a1a1a]" />)}
        </div>
      </div>
    );
  }
  if (id === 'braun') {
    return (
      <div className="keep-dark w-full h-[148px] bg-[#0e0f11] flex overflow-hidden rounded-[4px] border border-[#2a2e35]">
        <div className="w-11 border-r border-[#25282e] bg-[#131518] p-1.5 flex flex-col justify-between">
          <div className="flex items-center gap-1">
            <span className="w-1.5 h-1.5 rounded-full bg-[#ff4f00]" />
            <span className="w-5 h-1 bg-white/75" />
          </div>
          <div className="space-y-1">
            <div className="h-1.5 w-full bg-white/15 border-l-2 border-[#ff4f00]" />
            <div className="h-1.5 w-3/4 bg-white/10" />
            <div className="h-1.5 w-2/3 bg-white/10" />
          </div>
          <div className="h-1 w-full bg-[#25282e]"><div className="h-full w-1/2 bg-[#ff4f00]" /></div>
        </div>
        <div className="flex-1 p-2 flex flex-col gap-1.5">
          <div className="h-10 border border-[#25282e] bg-[#16181c] p-1.5 flex items-end justify-between">
            <div className="w-12 h-1.5 bg-white/80" />
            <div className="w-6 h-2 bg-[#ff4f00] rounded-[2px]" />
          </div>
          <div className="grid grid-cols-3 gap-1.5 flex-1">
            {[0, 1, 2].map((i) => <div key={i} className="border border-[#25282e] bg-[#16181c] rounded-[2px]" />)}
          </div>
        </div>
      </div>
    );
  }
  return (
    <div className="w-full h-[148px] bg-[#f6f5f0] p-2.5 flex flex-col gap-2 overflow-hidden rounded-[6px] border border-[#dedad0]">
      <div className="flex items-center justify-between pb-1 border-b border-[#e2dfd7]">
        <div className="flex items-center gap-1">
          <span className="w-1.5 h-1.5 rounded-full bg-[#d9381e]" />
          <span className="w-8 h-1.5 bg-[#141413]" />
        </div>
        <div className="flex gap-1.5"><span className="w-4 h-1 bg-[#141413]" /><span className="w-4 h-1 bg-[#a8a39a]" /></div>
      </div>
      <div className="flex-1 rounded-[4px] bg-[#1b1a18] p-2 flex flex-col justify-end">
        <div className="w-14 h-2 bg-white/90" />
      </div>
      <div className="grid grid-cols-3 gap-1.5">
        {[0, 1, 2].map((i) => <div key={i} className="h-7 rounded-[3px] bg-white border border-[#e2dfd7]" />)}
      </div>
    </div>
  );
};

/** Used inside SettingsPage -> 外观与风格 */
export const StyleStudioGrid: React.FC<{
  demoMode?: boolean;
  onToggleDemoMode?: () => void;
}> = ({ demoMode = false, onToggleDemoMode }) => {
  const { prefs, setTheme, randomizeTheme, setDensity } = useTheme();
  const { toast } = useToast();

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <p className="text-xs text-ink-2">四套独立视觉与排版架构，切换后即时生效并记住你的偏好。</p>
        <div className="flex items-center gap-2 flex-wrap">
          {onToggleDemoMode && (
            <button type="button" onClick={onToggleDemoMode} className="btn-ghost px-3 py-1.5 text-xs">
              <Film className="w-3.5 h-3.5" />
              {demoMode ? '退出演示片库' : '开启演示片库'}
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              const next = randomizeTheme();
              toast.ok(`已切换至「${next.name}」`);
            }}
            className="btn-ghost px-3 py-1.5 text-xs"
          >
            <Dices className="w-3.5 h-3.5" />
            随机风格
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {THEMES.map((t: ThemeMeta) => {
          const active = prefs.theme === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => {
                setTheme(t.id);
                toast.ok(`已切换至「${t.name}」`);
              }}
              className={`group text-left p-3.5 border transition radius-theme ${
                active
                  ? 'border-[var(--signal)] bg-[var(--surface-2)]'
                  : 'border-hairline bg-[var(--surface)] hover:border-[var(--border-strong)]'
              }`}
            >
              <SkinWireframe id={t.id} />
              <div className="mt-3 flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-semibold text-ink">{t.name}</span>
                    <span className="text-[11px] text-ink-3">{t.subtitle}</span>
                  </div>
                  <p className="text-xs text-ink-2 mt-1 leading-relaxed">{t.desc}</p>
                </div>
                {active && (
                  <span className="w-5 h-5 shrink-0 flex items-center justify-center radius-theme bg-[var(--accent)] text-[var(--accent-fg)]">
                    <Check className="w-3 h-3 stroke-[2.5]" />
                  </span>
                )}
              </div>
              <div className="mt-2.5 pt-2 border-t border-hairline flex items-center justify-between text-[11px] text-ink-3">
                <span>{t.layoutLabel}</span>
                <div className="flex items-center gap-1">
                  {t.swatches.map((hex, i) => (
                    <span key={i} className="w-3 h-3 rounded-full border border-[var(--border-strong)]" style={{ backgroundColor: hex }} />
                  ))}
                </div>
              </div>
            </button>
          );
        })}
      </div>

      <div className="pt-4 border-t border-hairline flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <div className="text-xs font-medium text-ink">片库排版密度</div>
          <div className="text-[11px] text-ink-3 mt-0.5">在大屏幕上选择舒展陈列或高密度陈列。</div>
        </div>
        <div className="inline-flex border border-hairline radius-theme overflow-hidden self-start">
          {([['comfortable', '舒展'], ['compact', '紧凑']] as const).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setDensity(id)}
              className={`px-3.5 py-1.5 text-xs transition ${
                prefs.density === id
                  ? 'bg-[var(--accent)] text-[var(--accent-fg)] font-medium'
                  : 'text-ink-2 hover:text-ink hover:bg-[var(--surface-2)]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
};

/** Compact quiet skin popover triggered from header or Braun sidebar */
const ThemePopover: React.FC<{
  open: boolean;
  onClose: () => void;
  align?: 'right' | 'left';
  demoMode?: boolean;
  onToggleDemoMode?: () => void;
}> = ({ open, onClose, align = 'right', demoMode = false, onToggleDemoMode }) => {
  const { prefs, setTheme, randomizeTheme } = useTheme();
  const { toast } = useToast();
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!ref.current || ref.current.offsetParent === null) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest('[data-skin-trigger="true"]')) return;
      if (target && !ref.current.contains(target)) onClose();
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      ref={ref}
      role="dialog"
      aria-label="切换界面风格"
      className={`fixed sm:absolute z-50 w-[min(19rem,calc(100vw-2rem))] cv-glass p-2.5 ${
        align === 'left'
          ? 'bottom-16 left-3 sm:left-full sm:ml-4 sm:bottom-0 sm:top-auto'
          : 'top-14 right-4 sm:top-full sm:mt-2 sm:right-0'
      }`}
    >
      <div className="flex items-center justify-between px-2 py-1.5 mb-1">
        <span className="text-[11px] font-medium text-ink-2">界面风格</span>
        <button
          type="button"
          onClick={() => {
            const next = randomizeTheme();
            toast.ok(`已切换至「${next.name}」`);
            onClose();
          }}
          className="inline-flex items-center gap-1 text-[11px] text-ink-3 hover:text-ink transition"
        >
          <Dices className="w-3 h-3" /> 随机
        </button>
      </div>

      <div className="space-y-1">
        {THEMES.map((t) => {
          const active = prefs.theme === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => {
                setTheme(t.id);
                onClose();
              }}
              className={`w-full px-2.5 py-2 flex items-center justify-between gap-3 text-left transition radius-theme ${
                active ? 'bg-[var(--surface-2)] text-ink' : 'text-ink-2 hover:bg-[var(--surface-2)] hover:text-ink'
              }`}
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <span
                  className="w-5 h-5 shrink-0 rounded-full border border-hairline flex items-center justify-center"
                  style={{ backgroundColor: t.swatches[0] }}
                >
                  <span className="w-2 h-2 rounded-full" style={{ backgroundColor: t.swatches[2] }} />
                </span>
                <div className="min-w-0">
                  <div className="text-xs font-medium leading-tight truncate">{t.name}</div>
                  <div className="text-[10px] text-ink-3 truncate mt-0.5">{t.subtitle}</div>
                </div>
              </div>
              {active && <Check className="w-3.5 h-3.5 text-signal shrink-0" />}
            </button>
          );
        })}
      </div>

      {onToggleDemoMode && (
        <div className="mt-2 pt-2 border-t border-hairline">
          <button
            type="button"
            onClick={() => { onToggleDemoMode(); onClose(); }}
            className="w-full px-2.5 py-1.5 flex items-center justify-between text-xs text-ink-2 hover:text-ink hover:bg-[var(--surface-2)] transition radius-theme"
          >
            <span className="inline-flex items-center gap-2"><Film className="w-3.5 h-3.5" />演示片库</span>
            <span className={`text-[10px] font-mono-num ${demoMode ? 'text-signal font-medium' : 'text-ink-3'}`}>
              {demoMode ? '开启中' : '关闭'}
            </span>
          </button>
        </div>
      )}
    </div>
  );
};

export const Layout: React.FC<LayoutProps> = ({
  activeTab,
  theaterMode = false,
  onNavigate,
  onOpenAdd,
  onOpenCommand,
  onLogout,
  storage,
  transfer,
  activeDownloadsCount,
  demoMode = false,
  onToggleDemoMode,
  children,
}) => {
  const { activeTheme } = useTheme();
  const [railSkinMenuOpen, setRailSkinMenuOpen] = useState(false);
  const [headerSkinMenuOpen, setHeaderSkinMenuOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 12);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  // Fullscreen cinema player — zero chrome
  if (theaterMode) {
    return <div className="min-h-dvh bg-black text-white">{children}</div>;
  }

  const skin = activeTheme.id;
  const isRail = skin === 'braun';
  const isDownloading = transfer.dlSpeed > 0;
  const usedPct = storage ? Math.min(100, Math.max(0, storage.usagePercent)) : 0;

  return (
    <div className={`min-h-dvh bg-canvas text-ink ${isRail ? 'md:flex' : 'flex flex-col'}`}>
      {/* ====================================================================
       * BRAUN SKIN: Fixed 216px Left Structural Sidebar (Desktop)
       * ==================================================================== */}
      {isRail && (
        <aside className="hidden md:flex md:flex-col w-[216px] shrink-0 sticky top-0 h-dvh bg-[var(--bg-elevated)] border-r border-hairline select-none z-40">
          {/* Brand */}
          <div className="h-[60px] px-5 flex items-center justify-between border-b border-hairline">
            <button
              type="button"
              onClick={() => onNavigate('library')}
              className="flex items-center gap-2.5 text-left group"
            >
              <span className="w-2 h-2 rounded-full bg-[var(--signal)] shrink-0" />
              <span className="text-[14px] font-semibold tracking-[-0.02em] text-ink">CloudVideo</span>
            </button>
          </div>

          {/* Primary Navigation */}
          <nav aria-label="主导航" className="px-2.5 py-4 space-y-0.5 flex-1">
            {NAV_ITEMS.map(({ id, label, icon: Icon }) => {
              const active = activeTab === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => onNavigate(id)}
                  className={`w-full px-3 py-2 flex items-center justify-between gap-2 text-[13px] transition radius-theme relative ${
                    active
                      ? 'bg-[var(--surface-2)] text-ink font-medium'
                      : 'text-ink-2 hover:text-ink hover:bg-[var(--surface)]'
                  }`}
                >
                  {active && <span className="absolute left-0 top-1.5 bottom-1.5 w-[2px] bg-[var(--signal)]" />}
                  <span className="flex items-center gap-2.5 min-w-0">
                    <Icon className={`w-4 h-4 shrink-0 ${active ? 'text-ink' : 'text-ink-3'}`} />
                    <span className="truncate">{label}</span>
                  </span>
                  {id === 'activity' && isDownloading && (
                    <span className="text-[10px] font-mono-num text-signal shrink-0">↓{formatSpeed(transfer.dlSpeed).replace('/s', '')}</span>
                  )}
                  {id === 'activity' && !isDownloading && activeDownloadsCount > 0 && (
                    <span className="text-[10px] font-mono-num text-ink-3 shrink-0">{activeDownloadsCount}</span>
                  )}
                </button>
              );
            })}

            <div className="pt-4 mt-4 border-t border-hairline space-y-0.5">
              <button
                type="button"
                onClick={onOpenCommand}
                className="w-full px-3 py-2 flex items-center justify-between text-[13px] text-ink-2 hover:text-ink hover:bg-[var(--surface)] transition radius-theme"
              >
                <span className="flex items-center gap-2.5"><Search className="w-4 h-4 text-ink-3" />搜索</span>
                <kbd className="text-[10px] font-mono-num text-ink-3">⌘K</kbd>
              </button>
              <button
                type="button"
                onClick={onOpenAdd}
                className="w-full px-3 py-2 flex items-center gap-2.5 text-[13px] text-ink-2 hover:text-ink hover:bg-[var(--surface)] transition radius-theme"
              >
                <Plus className="w-4 h-4 text-ink-3" />添加片源
              </button>
              <div className="relative">
                <button
                  type="button"
                  data-skin-trigger="true"
                  onClick={() => { setHeaderSkinMenuOpen(false); setRailSkinMenuOpen((o) => !o); }}
                  className="w-full px-3 py-2 flex items-center justify-between text-[13px] text-ink-2 hover:text-ink hover:bg-[var(--surface)] transition radius-theme"
                >
                  <span className="flex items-center gap-2.5"><Palette className="w-4 h-4 text-ink-3" />界面风格</span>
                  <span className="text-[10px] text-ink-3">{activeTheme.name}</span>
                </button>
                <ThemePopover
                  open={railSkinMenuOpen}
                  onClose={() => setRailSkinMenuOpen(false)}
                  align="left"
                  demoMode={demoMode}
                  onToggleDemoMode={onToggleDemoMode}
                />
              </div>
            </div>
          </nav>

          {/* Quiet Hardware Telemetry Footer */}
          <div className="px-4 py-3.5 border-t border-hairline space-y-3 text-[11px]">
            {storage && (
              <button type="button" onClick={() => onNavigate('activity')} className="w-full text-left space-y-1.5 group">
                <div className="flex items-center justify-between text-ink-3 font-mono-num">
                  <span>存储</span>
                  <span className="text-ink-2 group-hover:text-ink transition">
                    {formatBytes(storage.usedBytes)} / {formatBytes(storage.limitBytes)}
                  </span>
                </div>
                <div className="h-[2px] w-full bg-[var(--border)] overflow-hidden">
                  <div
                    className="h-full transition-all duration-500"
                    style={{
                      width: `${Math.max(2, usedPct)}%`,
                      backgroundColor: usedPct >= 88 ? 'var(--danger)' : 'var(--signal)',
                    }}
                  />
                </div>
              </button>
            )}

            <div className="flex items-center justify-between gap-2 pt-0.5">
              {demoMode && onToggleDemoMode ? (
                <button
                  type="button"
                  onClick={onToggleDemoMode}
                  className="inline-flex items-center gap-1 text-[11px] text-signal hover:underline"
                >
                  <span>演示模式</span>
                  <X className="w-3 h-3" />
                </button>
              ) : (
                <span className="font-mono-num text-ink-3">
                  {isDownloading ? `↓ ${formatSpeed(transfer.dlSpeed)}` : '空闲'}
                </span>
              )}
              <button
                type="button"
                aria-label="退出登录"
                title="退出登录"
                onClick={onLogout}
                className="icon-btn w-7 h-7"
              >
                <LogOut className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </aside>
      )}

      {/* ====================================================================
       * TOP BAR (cinema / mubi / paper on all screens; braun on mobile only)
       * ==================================================================== */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header
          className={`sticky top-0 z-40 h-[56px] sm:h-[60px] transition-colors duration-200 ${
            isRail ? 'md:hidden' : ''
          } ${
            skin === 'mubi'
              ? 'bg-[var(--bg)] border-b border-hairline'
              : skin === 'cinema' && !scrolled
              ? 'bg-gradient-to-b from-black/80 to-transparent border-b border-transparent'
              : 'bg-[var(--header-bg)] backdrop-blur-xl border-b border-hairline'
          }`}
        >
          <div className="max-w-[1360px] mx-auto h-full px-4 sm:px-8 flex items-center justify-between gap-4">
            {/* Left: Minimal Wordmark */}
            <button
              type="button"
              onClick={() => onNavigate('library')}
              className="flex items-center gap-2 shrink-0 group"
            >
              {skin === 'mubi' ? (
                <span className="font-display text-[15px] font-semibold tracking-[0.2em] uppercase text-ink">
                  CLOUDVIDEO
                </span>
              ) : skin === 'paper' || skin === 'braun' ? (
                <>
                  <span className="w-2 h-2 rounded-full bg-[var(--signal)] shrink-0" />
                  <span className="text-[15px] font-semibold tracking-[-0.025em] text-ink">CloudVideo</span>
                </>
              ) : (
                <>
                  <span className="w-6 h-6 rounded-full bg-[var(--accent)] text-[var(--accent-fg)] flex items-center justify-center shrink-0">
                    <Play className="w-2.5 h-2.5 fill-current ml-0.5" />
                  </span>
                  <span className="text-[15px] font-semibold tracking-[-0.025em] text-ink">CloudVideo</span>
                </>
              )}
            </button>

            {/* Center: 4 Clean Navigation Links (Desktop) */}
            <nav aria-label="主导航" className="hidden md:flex items-center gap-7 h-full">
              {NAV_ITEMS.map(({ id, label }) => {
                const active = activeTab === id;
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => onNavigate(id)}
                    className={`relative h-full inline-flex items-center text-[13px] whitespace-nowrap transition ${
                      active
                        ? 'text-ink font-medium'
                        : 'text-ink-2 hover:text-ink'
                    }`}
                  >
                    <span className="inline-flex items-center gap-1.5">
                      {label}
                      {id === 'activity' && isDownloading && (
                        <span className="text-[11px] font-mono-num text-signal">↓{formatSpeed(transfer.dlSpeed).replace('/s', '')}</span>
                      )}
                      {id === 'activity' && !isDownloading && activeDownloadsCount > 0 && (
                        <span className="w-1.5 h-1.5 rounded-full bg-[var(--signal)]" />
                      )}
                    </span>
                    {active && (
                      <span
                        className={`absolute left-0 right-0 bottom-0 h-[1.5px] ${
                          skin === 'mubi' || skin === 'paper' ? 'bg-[var(--signal)]' : 'bg-[var(--ink)]'
                        }`}
                      />
                    )}
                  </button>
                );
              })}
            </nav>

            {/* Right: Strictly 4 Quiet Actions */}
            <div className="flex items-center gap-1 sm:gap-1.5 shrink-0">
              {demoMode && onToggleDemoMode && (
                <button
                  type="button"
                  onClick={onToggleDemoMode}
                  title="点击退出演示片库"
                  className="hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1 mr-1 text-[11px] border border-hairline bg-[var(--surface-2)] text-ink-2 hover:text-ink transition radius-theme whitespace-nowrap"
                >
                  <span>演示片库</span>
                  <X className="w-3 h-3" />
                </button>
              )}

              <button
                type="button"
                aria-label="快捷搜索 (⌘K)"
                title="快捷搜索 (⌘K)"
                onClick={onOpenCommand}
                className="icon-btn w-8 h-8"
              >
                <Search className="w-4 h-4" />
              </button>

              <div className="relative">
                <button
                  type="button"
                  data-skin-trigger="true"
                  aria-label="切换界面风格"
                  title={`界面风格：${activeTheme.name}`}
                  onClick={() => { setRailSkinMenuOpen(false); setHeaderSkinMenuOpen((o) => !o); }}
                  className="icon-btn w-8 h-8"
                >
                  <Palette className="w-4 h-4" />
                </button>
                <ThemePopover
                  open={headerSkinMenuOpen}
                  onClose={() => setHeaderSkinMenuOpen(false)}
                  align="right"
                  demoMode={demoMode}
                  onToggleDemoMode={onToggleDemoMode}
                />
              </div>

              <button
                type="button"
                aria-label="添加片源"
                title="添加磁力链接或种子"
                onClick={onOpenAdd}
                className="icon-btn w-8 h-8"
              >
                <Plus className="w-4 h-4" />
              </button>

              <button
                type="button"
                aria-label="退出登录"
                title="退出登录"
                onClick={onLogout}
                className="hidden sm:inline-flex icon-btn w-8 h-8"
              >
                <LogOut className="w-4 h-4" />
              </button>
            </div>
          </div>
        </header>

        {/* Main Content Canvas */}
        <main
          className={`flex-1 w-full max-w-[1360px] mx-auto px-4 sm:px-8 pb-24 md:pb-16 ${
            skin === 'cinema' ? 'pt-4 sm:pt-6' : 'pt-6 sm:pt-8'
          }`}
        >
          {children}
        </main>

        {/* Mobile Bottom Tab Bar */}
        <nav
          aria-label="移动导航"
          className="md:hidden fixed bottom-0 inset-x-0 z-40 min-h-14 py-1.5 pb-[calc(0.375rem+env(safe-area-inset-bottom))] bg-[var(--header-bg)] backdrop-blur-xl border-t border-hairline grid grid-cols-4 px-2"
        >
          {NAV_ITEMS.map(({ id, shortLabel, icon: Icon }) => {
            const active = activeTab === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => onNavigate(id)}
                className={`flex flex-col items-center justify-center gap-0.5 text-[10px] transition ${
                  active ? 'text-ink font-medium' : 'text-ink-3'
                }`}
              >
                <Icon className={`w-4 h-4 ${active ? 'text-signal' : ''}`} />
                <span>{shortLabel}</span>
              </button>
            );
          })}
        </nav>
      </div>
    </div>
  );
};
