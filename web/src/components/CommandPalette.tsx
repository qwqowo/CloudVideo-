import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Clapperboard, Compass, Dices, Film, HardDrive, Play, Plus, Radar,
  RefreshCw, Search, Settings, X,
} from 'lucide-react';
import type { TorrentSummary } from '../types';
import { parseMediaTitle } from '../lib/api';
import { THEMES, useTheme, type UiSkinId } from '../lib/theme';
import type { NavTab } from './Layout';
import { useToast } from './ui';

interface CommandItem {
  id: string;
  group: string;
  label: string;
  hint?: string;
  icon: React.ReactNode;
  run: () => void;
}

export const CommandPalette: React.FC<{
  open: boolean;
  onClose: () => void;
  torrents: TorrentSummary[];
  onNavigate: (tab: NavTab) => void;
  onGoHub: (subTab: 'discover' | 'search' | 'autosub', q?: string) => void;
  onPlay: (hash: string, fileIndex: number, title: string) => void;
  onOpenAdd: () => void;
  onPickRandomMovie: () => void;
  onRunAllSubs: () => void;
  demoMode?: boolean;
  onToggleDemoMode?: () => void;
}> = ({
  open, onClose, torrents, onNavigate, onGoHub, onPlay, onOpenAdd,
  onPickRandomMovie, onRunAllSubs, demoMode = false, onToggleDemoMode,
}) => {
  const { prefs, setTheme, randomizeTheme } = useTheme();
  const { toast } = useToast();
  const [query, setQuery] = useState('');
  const [idx, setIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setIdx(0);
    const t = window.setTimeout(() => inputRef.current?.focus(), 20);
    return () => window.clearTimeout(t);
  }, [open]);

  const items = useMemo<CommandItem[]>(() => {
    const q = query.trim().toLowerCase();
    const out: CommandItem[] = [];

    // 1. Direct media playback matches from local/demo library
    const playable = torrents
      .filter((t) => t.primaryVideo?.existsOnDisk)
      .filter((t) => !q || t.name.toLowerCase().includes(q) || (t.tmdb?.title || '').toLowerCase().includes(q))
      .slice(0, q ? 6 : 3);
    for (const t of playable) {
      const title = t.tmdb?.title || parseMediaTitle(t.name).title;
      out.push({
        id: `play:${t.hash}`,
        group: demoMode ? '演示片库' : '立即播放',
        label: title,
        hint: t.watchProgress > 0.01 ? `继续 · ${Math.round(t.watchProgress * 100)}%` : '可播放',
        icon: <Play className="w-3.5 h-3.5 fill-current" />,
        run: () => { onClose(); onPlay(t.hash, t.primaryVideo!.index, title); },
      });
    }

    // 2. Direct Hub search when user typed a keyword
    if (q.length >= 1) {
      out.push({
        id: 'hub-search-q',
        group: '全网搜源',
        label: `搜索「${query.trim()}」`,
        hint: '片源聚合',
        icon: <Search className="w-3.5 h-3.5" />,
        run: () => { onClose(); onGoHub('search', query.trim()); },
      });
    }

    // 3. Core Actions, Skin Switcher & Navigation
    const actions: CommandItem[] = [
      {
        id: 'act-add',
        group: '常用操作',
        label: '添加磁力链接或种子',
        hint: '边下边播',
        icon: <Plus className="w-3.5 h-3.5" />,
        run: () => { onClose(); onOpenAdd(); },
      },
      {
        id: 'act-discover',
        group: '常用操作',
        label: '查看今日新番与热门发现',
        hint: '发现',
        icon: <Compass className="w-3.5 h-3.5" />,
        run: () => { onClose(); onGoHub('discover'); },
      },
      {
        id: 'act-autosub',
        group: '常用操作',
        label: '打开智能订阅中心',
        hint: '追番 / 洗版',
        icon: <Radar className="w-3.5 h-3.5" />,
        run: () => { onClose(); onGoHub('autosub'); },
      },
      {
        id: 'act-run-subs',
        group: '常用操作',
        label: '立即巡检全部智能订阅',
        hint: '全部触发',
        icon: <RefreshCw className="w-3.5 h-3.5" />,
        run: () => { onClose(); onRunAllSubs(); },
      },
      {
        id: 'act-random-pick',
        group: '常用操作',
        label: '随机推荐一部影片',
        hint: '今晚看什么',
        icon: <Dices className="w-3.5 h-3.5" />,
        run: () => { onClose(); onPickRandomMovie(); },
      },
      ...(onToggleDemoMode
        ? [{
            id: 'act-demo-mode',
            group: '常用操作',
            label: demoMode ? '退出演示片库，切回真实片库' : '开启演示片库',
            hint: demoMode ? '开启中' : '演示数据',
            icon: <Film className="w-3.5 h-3.5" />,
            run: () => { onClose(); onToggleDemoMode(); },
          }]
        : []),
      ...THEMES.map((t) => ({
        id: `theme:${t.id}`,
        group: '界面风格',
        label: `切换至「${t.name}」`,
        hint: prefs.theme === t.id ? '当前' : t.subtitle,
        icon: (
          <span
            className="w-3.5 h-3.5 rounded-full border border-hairline inline-flex items-center justify-center shrink-0"
            style={{ backgroundColor: t.swatches[0] }}
          >
            <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: t.swatches[2] }} />
          </span>
        ),
        run: () => {
          setTheme(t.id as UiSkinId);
          toast.ok(`已切换至「${t.name}」`);
          onClose();
        },
      })),
      {
        id: 'act-rand-theme',
        group: '界面风格',
        label: '随机切换界面风格',
        hint: '4 套风格',
        icon: <Dices className="w-3.5 h-3.5" />,
        run: () => {
          const m = randomizeTheme();
          toast.ok(`已切换至「${m.name}」`);
          onClose();
        },
      },
      { id: 'nav-lib', group: '前往页面', label: '影院', icon: <Clapperboard className="w-3.5 h-3.5" />, run: () => { onClose(); onNavigate('library'); } },
      { id: 'nav-hub', group: '前往页面', label: '发现与订阅', icon: <Compass className="w-3.5 h-3.5" />, run: () => { onClose(); onNavigate('hub'); } },
      { id: 'nav-act', group: '前往页面', label: '传输与空间', icon: <HardDrive className="w-3.5 h-3.5" />, run: () => { onClose(); onNavigate('activity'); } },
      { id: 'nav-set', group: '前往页面', label: '设置', icon: <Settings className="w-3.5 h-3.5" />, run: () => { onClose(); onNavigate('settings'); } },
    ];

    for (const a of actions) {
      if (!q || a.label.toLowerCase().includes(q) || (a.hint || '').toLowerCase().includes(q) || a.group.toLowerCase().includes(q)) {
        out.push(a);
      }
    }
    return out.slice(0, 16);
  }, [query, torrents, prefs.theme, demoMode, onClose, onPlay, onGoHub, onPickRandomMovie, onToggleDemoMode, onRunAllSubs, onOpenAdd, randomizeTheme, setTheme, toast, onNavigate]);

  useEffect(() => { setIdx(0); }, [query]);

  useEffect(() => {
    if (!open) return;
    const activeEl = listRef.current?.querySelector<HTMLElement>(`[data-cmd-idx="${idx}"]`);
    activeEl?.scrollIntoView({ block: 'nearest' });
  }, [open, idx]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); onClose(); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); setIdx((i) => (items.length ? (i + 1) % items.length : 0)); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); setIdx((i) => (items.length ? (i - 1 + items.length) % items.length : 0)); }
      else if (e.key === 'Enter' && items[idx]) { e.preventDefault(); items[idx].run(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, items, idx, onClose]);

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="快捷命令面板"
      onClick={onClose}
      className="fixed inset-0 z-[70] bg-black/60 backdrop-blur-sm flex items-start justify-center pt-[12vh] px-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[540px] cv-glass overflow-hidden"
      >
        <div className="flex items-center gap-3 px-4 py-3.5 border-b border-hairline">
          <Search className="w-4 h-4 text-ink-3 shrink-0" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索片库、全网找片、切换风格或执行操作..."
            className="flex-1 bg-transparent text-sm text-ink placeholder:text-ink-3 focus:outline-none"
          />
          <kbd className="hidden sm:inline-block px-1.5 py-0.5 border border-hairline text-[10px] font-mono-num text-ink-3 radius-theme">
            ESC
          </kbd>
          <button
            type="button"
            aria-label="关闭命令面板"
            onClick={onClose}
            className="icon-btn w-7 h-7"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div ref={listRef} className="max-h-[54vh] overflow-y-auto p-1.5">
          {!items.length ? (
            <div className="py-12 text-center text-xs text-ink-3">没有匹配的命令或影片</div>
          ) : (
            items.map((it, i) => {
              const active = i === idx;
              const prevGroup = i > 0 ? items[i - 1].group : '';
              return (
                <React.Fragment key={it.id}>
                  {it.group !== prevGroup && (
                    <div className={`px-3 ${i === 0 ? 'pt-1.5' : 'pt-3'} pb-1 text-[11px] font-medium text-ink-3`}>
                      {it.group}
                    </div>
                  )}
                  <button
                    type="button"
                    data-cmd-idx={i}
                    onMouseEnter={() => setIdx(i)}
                    onClick={it.run}
                    className={`w-full px-3 py-2 flex items-center justify-between gap-3 text-left text-[13px] transition radius-theme ${
                      active
                        ? 'bg-[var(--surface-2)] text-ink'
                        : 'text-ink-2 hover:bg-[var(--surface-2)] hover:text-ink'
                    }`}
                  >
                    <span className="flex items-center gap-2.5 min-w-0">
                      <span className={`shrink-0 ${active ? 'text-ink' : 'text-ink-3'}`}>{it.icon}</span>
                      <span className="truncate">{it.label}</span>
                    </span>
                    {it.hint && (
                      <span className="text-[11px] text-ink-3 shrink-0 font-mono-num">{it.hint}</span>
                    )}
                  </button>
                </React.Fragment>
              );
            })
          )}
        </div>

        <div className="px-4 py-2 border-t border-hairline bg-[var(--surface)] flex items-center justify-between text-[11px] text-ink-3">
          <span>↑↓ 选择 · Enter 执行</span>
          <span className="font-mono-num">Ctrl+K / ⌘K</span>
        </div>
      </div>
    </div>
  );
};
