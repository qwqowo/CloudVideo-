import React, { Suspense, lazy, useCallback, useEffect, useMemo, useState } from 'react';
import { apiFetch, parseMediaTitle, setUnauthorizedHandler } from './lib/api';
import { buildDemoTorrentsResponse, isDemoHash } from './lib/demoData';
import { useLiveLibrary } from './hooks/useLiveLibrary';
import { Layout, type NavTab } from './components/Layout';
import { AddTorrentModal } from './components/AddTorrentModal';
import { CommandPalette } from './components/CommandPalette';
import { LoginPage } from './pages/LoginPage';
import { Skeleton, useToast } from './components/ui';

const LibraryPage = lazy(() => import('./pages/LibraryPage').then((m) => ({ default: m.LibraryPage })));
const HubPage = lazy(() => import('./pages/HubPage').then((m) => ({ default: m.HubPage })));
const ActivityPage = lazy(() => import('./pages/ActivityPage').then((m) => ({ default: m.ActivityPage })));
const PlayerPage = lazy(() => import('./pages/PlayerPage').then((m) => ({ default: m.PlayerPage })));
const SettingsPage = lazy(() => import('./pages/SettingsPage').then((m) => ({ default: m.SettingsPage })));

interface ActivePlayer { hash: string; fileIndex: number; torrentName: string; }
type HubSubTab = 'discover' | 'search' | 'autosub' | 'rss' | 'indexers';
const VALID_TABS: NavTab[] = ['library', 'hub', 'activity', 'settings'];

function parseHashRoute(): { tab: NavTab; player: ActivePlayer | null } {
  const raw = window.location.hash.replace(/^#\/?/, '');
  if (raw.startsWith('watch/')) {
    const [, hashEnc, idxStr, nameEnc] = raw.split('/');
    const fileIndex = Number(idxStr);
    if (hashEnc && Number.isInteger(fileIndex) && fileIndex >= 0) {
      try {
        return { tab: 'library', player: { hash: decodeURIComponent(hashEnc), fileIndex, torrentName: nameEnc ? decodeURIComponent(nameEnc) : '' } };
      } catch { /* malformed URI encoding */ }
    }
  }
  return { tab: VALID_TABS.includes(raw as NavTab) ? (raw as NavTab) : 'library', player: null };
}

export const App: React.FC = () => {
  const { toast } = useToast();
  const initialRoute = useMemo(parseHashRoute, []);
  const [authState, setAuthState] = useState<'checking' | 'guest' | 'authed'>('checking');
  const [tab, setTab] = useState<NavTab>(initialRoute.tab);
  const [player, setPlayer] = useState<ActivePlayer | null>(initialRoute.player);
  const [pendingDetailHash, setPendingDetailHash] = useState<string | null>(null);
  const [pendingHubQuery, setPendingHubQuery] = useState<string | null>(null);
  const [pendingHubTab, setPendingHubTab] = useState<HubSubTab | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [cmdOpen, setCmdOpen] = useState(false);
  const [banner, setBanner] = useState('');
  const [demoMode, setDemoMode] = useState(false);
  const [demoTick, setDemoTick] = useState(0);

  const { data, initialLoading, error: libError, connectedViaSse, refresh, reset } = useLiveLibrary(authState === 'authed', Boolean(player));

  // Gently update demo transfer rates while Demo Library is active
  useEffect(() => {
    if (!demoMode || player) return;
    const id = window.setInterval(() => setDemoTick((t) => t + 1), 2200);
    return () => window.clearInterval(id);
  }, [demoMode, player]);

  const hasRealTorrents = Boolean(data && data.torrents.length > 0);
  const effectiveData = useMemo(
    () => (demoMode ? buildDemoTorrentsResponse(demoTick) : data),
    [demoMode, demoTick, data]
  );

  const toggleDemoMode = useCallback(() => {
    const next = !demoMode;
    setDemoMode(next);
    if (next) {
      setDemoTick(0);
      toast.ok('已开启演示片库，可在右上角切换 4 套界面风格');
    } else {
      toast.info('已切回真实片库');
    }
  }, [demoMode, toast]);

  const syncHash = useCallback((nextTab: NavTab, nextPlayer: ActivePlayer | null) => {
    const target = nextPlayer
      ? `#watch/${encodeURIComponent(nextPlayer.hash)}/${nextPlayer.fileIndex}/${encodeURIComponent(nextPlayer.torrentName)}`
      : `#${nextTab}`;
    if (window.location.hash !== target) window.history.pushState(null, '', target);
  }, []);

  useEffect(() => {
    const onNav = () => {
      const parsed = parseHashRoute();
      setPlayer(parsed.player);
      if (!parsed.player) setTab(parsed.tab);
    };
    window.addEventListener('popstate', onNav);
    window.addEventListener('hashchange', onNav);
    return () => { window.removeEventListener('popstate', onNav); window.removeEventListener('hashchange', onNav); };
  }, []);

  useEffect(() => {
    if (authState !== 'authed') return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCmdOpen((o) => !o);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [authState]);

  const clearSessionState = useCallback(() => {
    reset();
    setPlayer(null);
    setBanner('');
    setAddOpen(false);
    setCmdOpen(false);
    setDemoMode(false);
    setPendingDetailHash(null);
    setPendingHubQuery(null);
    setPendingHubTab(null);
    setAuthState('guest');
  }, [reset]);

  useEffect(() => { setUnauthorizedHandler(clearSessionState); }, [clearSessionState]);

  useEffect(() => {
    const ctrl = new AbortController();
    void apiFetch<{ authenticated: boolean }>('/api/auth/me', { signal: ctrl.signal })
      .then((res) => setAuthState(res.authenticated ? 'authed' : 'guest'))
      .catch(() => setAuthState('guest'));
    return () => ctrl.abort();
  }, []);

  const navigateTab = useCallback((next: NavTab) => {
    setPlayer(null);
    setTab(next);
    syncHash(next, null);
    window.scrollTo(0, 0);
  }, [syncHash]);

  const openPlayer = useCallback((hash: string, fileIndex: number, torrentName: string) => {
    if (isDemoHash(hash)) {
      toast.info(`《${torrentName}》为演示条目，添加真实磁力或种子后即可直接播放`, {
        label: '添加片源',
        onClick: () => setAddOpen(true),
      });
      return;
    }
    const next = { hash, fileIndex, torrentName };
    setPlayer(next);
    syncHash(tab, next);
  }, [tab, syncHash, toast]);

  const goHub = useCallback((subTab: HubSubTab, q?: string) => {
    setPendingHubTab(subTab);
    if (q) setPendingHubQuery(q);
    navigateTab('hub');
  }, [navigateTab]);

  const pickRandomMovie = useCallback(() => {
    const src = effectiveData?.torrents ?? [];
    const pool = src.filter((t) => t.primaryVideo?.existsOnDisk && t.watchProgress < 0.92);
    const list = pool.length ? pool : src.filter((t) => t.primaryVideo?.existsOnDisk);
    if (!list.length) {
      toast.info('片库暂无可播影片，可先前往发现页找片或开启演示片库');
      goHub('discover');
      return;
    }
    const pick = list[Math.floor(Math.random() * list.length)];
    const title = pick.tmdb?.title || parseMediaTitle(pick.name).title;
    toast.ok(`今晚推荐：《${title}》`, {
      label: isDemoHash(pick.hash) ? '去发现片源' : '立即播放',
      onClick: () => (isDemoHash(pick.hash) ? goHub('discover') : openPlayer(pick.hash, pick.primaryVideo!.index, title)),
    });
    if (!isDemoHash(pick.hash)) setPendingDetailHash(pick.hash);
    navigateTab('library');
  }, [effectiveData?.torrents, goHub, navigateTab, openPlayer, toast]);

  const runAllSubscriptions = useCallback(async () => {
    toast.info('正在巡检全部智能订阅...');
    try {
      const res = await apiFetch<{ ok: boolean; summaries: unknown[]; pushedTotal: number }>('/api/subscriptions/run-all', { method: 'POST', timeoutMs: 45_000 });
      toast.ok(`已巡检 ${res.summaries.length} 条订阅，自动推送 ${res.pushedTotal} 部新片`);
      if (res.pushedTotal > 0) void refresh(true);
    } catch (e) {
      toast.err(e instanceof Error ? e.message : '巡检订阅失败');
    }
  }, [refresh, toast]);

  const handleLogout = async () => {
    await apiFetch('/api/auth/logout', { method: 'POST' }).catch(() => {});
    clearSessionState();
  };

  const activeDownloadsCount = useMemo(
    () => (effectiveData?.torrents ?? []).filter((t) => t.progress < 0.999).length,
    [effectiveData?.torrents]
  );

  if (authState === 'checking') {
    return <div className="min-h-dvh bg-canvas flex items-center justify-center text-xs text-ink-3">正在进入影院...</div>;
  }
  if (authState === 'guest') return <LoginPage onSuccess={() => setAuthState('authed')} />;

  return (
    <Layout
      activeTab={tab}
      theaterMode={Boolean(player)}
      onNavigate={navigateTab}
      onOpenAdd={() => setAddOpen(true)}
      onOpenCommand={() => setCmdOpen(true)}
      onLogout={() => void handleLogout()}
      storage={effectiveData?.storage ?? null}
      transfer={effectiveData?.transfer ?? { dlSpeed: 0, upSpeed: 0 }}
      activeDownloadsCount={activeDownloadsCount}
      connectedViaSse={connectedViaSse}
      demoMode={demoMode}
      hasRealTorrents={hasRealTorrents}
      onToggleDemoMode={toggleDemoMode}
    >
      {libError && !demoMode && !player && (
        <div role="alert" className="mb-5 border border-rose-500/30 bg-rose-500/10 px-4 py-2.5 text-xs text-[var(--danger)] flex items-center justify-between gap-3 radius-theme">
          <span>{libError}</span>
          <button type="button" onClick={() => void refresh(false)} className="text-xs font-medium underline underline-offset-4 hover:opacity-80 shrink-0">
            重试
          </button>
        </div>
      )}
      {banner && !player && (
        <div role="status" className="mb-5 border border-hairline bg-[var(--surface)] px-4 py-2.5 text-xs text-ink-2 flex items-center justify-between gap-3 radius-theme">
          <span className="flex items-center gap-2">
            <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ backgroundColor: 'var(--warn)' }} />
            <span className="text-ink">{banner}</span>
          </span>
          <button type="button" onClick={() => setBanner('')} className="text-ink-3 hover:text-ink shrink-0 transition">
            知道了
          </button>
        </div>
      )}

      <Suspense fallback={<div className="space-y-4 py-4"><Skeleton className="h-9 w-52" /><Skeleton className="h-72 w-full" /></div>}>
        {player ? (
          <PlayerPage
            torrentHash={player.hash}
            fileIndex={player.fileIndex}
            torrentName={player.torrentName}
            onBack={() => { setPlayer(null); syncHash(tab, null); void refresh(true); }}
            onSelectEpisode={(nextIdx) => setPlayer((cur) => {
              if (!cur) return null;
              const u = { ...cur, fileIndex: nextIdx };
              syncHash(tab, u);
              return u;
            })}
            onDataChanged={() => void refresh(true)}
          />
        ) : tab === 'library' ? (
          <LibraryPage
            data={effectiveData}
            loading={!demoMode && initialLoading}
            onRefresh={() => void refresh(true)}
            onOpenAdd={() => setAddOpen(true)}
            onGoDiscover={(q) => goHub(q ? 'search' : 'discover', q)}
            onGoAutoSub={() => goHub('autosub')}
            onPlay={openPlayer}
            initialDetailHash={pendingDetailHash}
            onClearInitialDetail={() => setPendingDetailHash(null)}
            demoMode={demoMode}
            onToggleDemoMode={toggleDemoMode}
          />
        ) : tab === 'hub' ? (
          <HubPage
            initialSearchQuery={pendingHubQuery}
            initialSubTab={pendingHubTab}
            onConsumedInitialQuery={() => { setPendingHubQuery(null); setPendingHubTab(null); }}
            onDownloaded={(w) => { if (w) setBanner(w); setDemoMode(false); void refresh(true); }}
            onGoLibrary={() => { navigateTab('library'); void refresh(true); }}
            demoMode={demoMode}
          />
        ) : tab === 'activity' ? (
          <ActivityPage
            data={effectiveData}
            demoMode={demoMode}
            onRefresh={() => void refresh(true)}
            onOpenDetail={(h) => {
              if (isDemoHash(h)) {
                toast.info('当前为演示任务，切回真实片库后可查看真实文件选集');
                return;
              }
              setPendingDetailHash(h);
              navigateTab('library');
            }}
            onPlay={openPlayer}
          />
        ) : (
          <SettingsPage
            onUpdated={() => void refresh(true)}
            demoMode={demoMode}
            onToggleDemoMode={toggleDemoMode}
          />
        )}
      </Suspense>

      <AddTorrentModal
        open={addOpen}
        onClose={() => setAddOpen(false)}
        onGoDiscover={() => goHub('discover')}
        onAdded={(w) => { if (w) setBanner(w); setDemoMode(false); navigateTab('library'); void refresh(true); }}
      />
      <CommandPalette
        open={cmdOpen}
        onClose={() => setCmdOpen(false)}
        torrents={effectiveData?.torrents ?? []}
        onNavigate={navigateTab}
        onGoHub={(st, q) => goHub(st, q)}
        onPlay={openPlayer}
        onOpenAdd={() => setAddOpen(true)}
        onPickRandomMovie={pickRandomMovie}
        onRunAllSubs={() => void runAllSubscriptions()}
        demoMode={demoMode}
        onToggleDemoMode={toggleDemoMode}
      />
    </Layout>
  );
};

export default App;
