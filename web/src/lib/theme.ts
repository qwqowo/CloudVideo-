import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';

export type UiSkinId = 'cinema' | 'mubi' | 'braun' | 'paper';
export type ThemeId = UiSkinId;
export type UiDensity = 'comfortable' | 'compact';
export type NavLayout = 'topbar' | 'editorial' | 'rail';

export interface ThemeMeta {
  id: UiSkinId;
  name: string;
  subtitle: string;
  desc: string;
  layoutLabel: string;
  mode: 'dark' | 'light';
  navLayout: NavLayout;
  swatches: [string, string, string];
}

export const THEMES: ThemeMeta[] = [
  {
    id: 'cinema',
    name: '静谧影院',
    subtitle: 'Apple TV+ × Infuse',
    desc: '纯黑 OLED 暗场、无边框 16:9 宽银幕与通透浮空顶栏，把画面留给电影本身。',
    layoutLabel: '浮空顶栏 · 16:9 无框巨幕',
    mode: 'dark',
    navLayout: 'topbar',
    swatches: ['#000000', '#161618', '#F5F5F7'],
  },
  {
    id: 'mubi',
    name: '胶片画廊',
    subtitle: 'MUBI × Criterion',
    desc: '0px 利落直角、衬线刊头排版、2:3 典藏竖幅海报墙与克制的钴蓝点睛。',
    layoutLabel: '发丝刊头 · 2:3 竖幅海报墙',
    mode: 'dark',
    navLayout: 'editorial',
    swatches: ['#0A0A0A', '#141414', '#2563EB'],
  },
  {
    id: 'braun',
    name: '工业仪器',
    subtitle: 'Teenage Engineering × Linear',
    desc: '左侧固定结构边栏、1px 精密发丝栅格、单色哑光石墨灰与信号橙焦点。',
    layoutLabel: '左侧边栏 · 精密工业栅格',
    mode: 'dark',
    navLayout: 'rail',
    swatches: ['#0E0F11', '#17191C', '#FF4F00'],
  },
  {
    id: 'paper',
    name: '瑞士白昼',
    subtitle: 'Dieter Rams × Print',
    desc: '温润美术馆纸白底色、1px 细线平面卡片、纯黑字墨与朱红焦点，日间观感清澈。',
    layoutLabel: '浅色画廊 · 瑞士印刷排版',
    mode: 'light',
    navLayout: 'topbar',
    swatches: ['#F6F5F0', '#FFFFFF', '#D9381E'],
  },
];

export interface UiPrefs {
  theme: UiSkinId;
  density: UiDensity;
  fxEnabled: boolean;
}

const STORAGE_KEY = 'cloudvideo.ui.prefs.v3';
const LEGACY_KEYS = ['cloudvideo.ui.prefs.v2', 'cloudvideo.ui.prefs.v1'];
const VALID_THEMES = new Set<string>(THEMES.map((t) => t.id));
const LEGACY_MAP: Record<string, UiSkinId> = {
  obsidian: 'cinema',
  bento: 'cinema',
  aurora: 'cinema',
  gallery: 'mubi',
  amber: 'mubi',
  starship: 'braun',
  cyber: 'braun',
  titanium: 'paper',
};

function normalizeThemeId(raw: unknown): UiSkinId {
  const s = String(raw ?? '');
  if (VALID_THEMES.has(s)) return s as UiSkinId;
  if (s in LEGACY_MAP) return LEGACY_MAP[s];
  return 'cinema';
}

export function getThemeMeta(id: UiSkinId): ThemeMeta {
  return THEMES.find((t) => t.id === id) ?? THEMES[0];
}

export function loadUiPrefs(): UiPrefs {
  try {
    const raw =
      localStorage.getItem(STORAGE_KEY) ||
      LEGACY_KEYS.map((k) => localStorage.getItem(k)).find(Boolean);
    if (!raw) return { theme: 'cinema', density: 'comfortable', fxEnabled: true };
    const p = JSON.parse(raw) as Partial<UiPrefs>;
    return {
      theme: normalizeThemeId(p.theme),
      density: p.density === 'compact' ? 'compact' : 'comfortable',
      fxEnabled: p.fxEnabled !== false,
    };
  } catch {
    return { theme: 'cinema', density: 'comfortable', fxEnabled: true };
  }
}

export function applyUiPrefs(prefs: UiPrefs): void {
  if (typeof document === 'undefined') return;
  const el = document.documentElement;
  const meta = getThemeMeta(prefs.theme);
  el.dataset.theme = meta.id;
  el.dataset.navLayout = meta.navLayout;
  el.dataset.density = prefs.density;
  el.dataset.fx = prefs.fxEnabled ? 'on' : 'off';
  el.style.colorScheme = meta.mode;
  el.classList.toggle('dark', meta.mode === 'dark');
  const tc = document.querySelector('meta[name="theme-color"]');
  if (tc) tc.setAttribute('content', meta.swatches[0]);
}

export function pickRandomTheme(current: UiSkinId): UiSkinId {
  const pool = THEMES.filter((t) => t.id !== current);
  return pool[Math.floor(Math.random() * pool.length)]?.id ?? 'mubi';
}

interface ThemeContextValue {
  prefs: UiPrefs;
  activeTheme: ThemeMeta;
  setTheme: (id: UiSkinId) => void;
  randomizeTheme: () => ThemeMeta;
  setDensity: (d: UiDensity) => void;
  setFxEnabled: (v: boolean) => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

export const ThemeProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [prefs, setPrefs] = useState<UiPrefs>(loadUiPrefs);
  const themeRef = useRef<UiSkinId>(prefs.theme);
  themeRef.current = prefs.theme;

  useEffect(() => {
    applyUiPrefs(prefs);
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs)); } catch { /* ignore */ }
  }, [prefs]);

  const setTheme = useCallback((theme: UiSkinId) => setPrefs((p) => ({ ...p, theme })), []);
  const setDensity = useCallback((density: UiDensity) => setPrefs((p) => ({ ...p, density })), []);
  const setFxEnabled = useCallback((fxEnabled: boolean) => setPrefs((p) => ({ ...p, fxEnabled })), []);
  const randomizeTheme = useCallback(() => {
    const next = pickRandomTheme(themeRef.current);
    const chosen = getThemeMeta(next);
    themeRef.current = next;
    setPrefs((p) => ({ ...p, theme: next }));
    return chosen;
  }, []);

  const activeTheme = useMemo(() => getThemeMeta(prefs.theme), [prefs.theme]);
  const value = useMemo(
    () => ({ prefs, activeTheme, setTheme, randomizeTheme, setDensity, setFxEnabled }),
    [prefs, activeTheme, setTheme, randomizeTheme, setDensity, setFxEnabled]
  );

  return React.createElement(ThemeContext.Provider, { value }, children);
};

export const useTheme = (): ThemeContextValue => {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error('useTheme must be used inside ThemeProvider');
  return ctx;
};
