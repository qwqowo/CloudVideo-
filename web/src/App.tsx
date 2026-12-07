import React, { Suspense, lazy, useCallback, useEffect, useMemo, useState } from 'react';
import { apiFetch, setUnauthorizedHandler } from './lib/api';
import { useLiveLibrary } from './hooks/useLiveLibrary';
import { Layout, type NavTab } from './components/Layout';
import { AddTorrentModal } from './components/AddTorrentModal';
import { LoginPage } from './pages/LoginPage';
import { Skeleton } from './components/ui';

const LibraryPage = lazy(() => import('./pages/LibraryPage').then((m) => ({ default: m.LibraryPage })));
const HubPage = lazy(() => import('./pages/HubPage').then((m) => ({ default: m.HubPage })));
const ActivityPage = lazy(() => import('./pages/ActivityPage').then((m) => ({ default: m.ActivityPage })));
const PlayerPage = lazy(() => import('./pages/PlayerPage').then((m) => ({ default: m.PlayerPage })));
const SettingsPage = lazy(() => import('./pages/SettingsPage').then((m) => ({ default: m.SettingsPage })));

interface ActivePlayer { hash: string; fileIndex: number; torrentName: string; }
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
  const initialRoute = useMemo(parseHashRoute, []);
  const [authState, setAuthState] = useState<'checking' | 'guest' | 'authed'>('checking');
  const [tab, setTab] = useState<NavTab>(initialRoute.tab);
  const [player, setPlayer] = useState<ActivePlayer | null>(initialRoute.player);
  const [pendingDetailHash, setPendingDetailHash] = useState<string | null>(null);
  const [pendingHubQuery, setPendingHubQuery] = useState<string | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [banner, setBanner] = useState('');

  const { data, initialLoading, error: libError, refresh, reset } = useLiveLibrary(authState === 'authed', Boolean(player));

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

  const clearSessionState = useCallback(() => {
    reset(); setPlayer(null); setBanner(''); setAddOpen(false);
    setPendingDetailHash(null); setPendingHubQuery(null); setAuthState('guest');
  }, [reset]);

  useEffect(() => { setUnauthorizedHandler(clearSessionState); }, [clearSessionState]);

  useEffect(() => {
    const ctrl = new AbortController();
    void apiFetch<{ authenticated: boolean }>('/api/auth/me', { signal: ctrl.signal })
      .then((res) => setAuthState(res.authenticated ? 'authed' : 'guest'))
      .catch(() => setAuthState('guest'));
    return () => ctrl.abort();
  }, []);

  const navigateTab = useCallback((next: NavTab) => { setPlayer(null); setTab(next); syncHash(next, null); window.scrollTo(0, 0); }, [syncHash]);
  const openPlayer = useCallback((hash: string, fileIndex: number, torrentName: string) => {
    const next = { hash, fileIndex, torrentName }; setPlayer(next); syncHash(tab, next);
  }, [tab, syncHash]);

  const handleLogout = async () => {
    await apiFetch('/api/auth/logout', { method: 'POST' }).catch(() => {});
    clearSessionState();
  };

  const activeDownloadsCount = useMemo(() => (data?.torrents ?? []).filter((t) => t.progress < 0.999).length, [data?.torrents]);

  if (authState === 'checking') {
    return <div className="min-h-dvh flex items-center justify-center text-xs text-zinc-400">正在进入影院...</div>;
  }
  if (authState === 'guest') return <LoginPage onSuccess={() => setAuthState('authed')} />;

  return (
    <Layout
      activeTab={tab} theaterMode={Boolean(player)} onNavigate={navigateTab}
      onOpenAdd={() => setAddOpen(true)} onLogout={() => void handleLogout()}
      storage={data?.storage ?? null} transfer={data?.transfer ?? { dlSpeed: 0, upSpeed: 0 }}
      activeDownloadsCount={activeDownloadsCount}
    >
      {libError && !player && (
        <div role="alert" className="mb-5 rounded-2xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-xs text-rose-200 flex items-center justify-between gap-3">
          <span>{libError}</span>
          <button type="button" onClick={() => void refresh(false)} className="px-3 py-1 rounded-full bg-rose-500/20 hover:bg-rose-500/35 text-rose-100 shrink-0 transition">重试</button>
        </div>
      )}
      {banner && !player && (
        <div className="mb-5 rounded-2xl border border-amber-400/30 bg-amber-500/10 px-4 py-3 text-xs text-amber-200 flex items-center justify-between gap-3">
          <span>{banner}</span>
          <button type="button" onClick={() => setBanner('')} className="text-amber-300 hover:text-white shrink-0">知道了</button>
        </div>
      )}

      <Suspense fallback={<div className="space-y-4 py-4"><Skeleton className="h-10 w-56" /><Skeleton className="h-72 w-full rounded-3xl" /></div>}>
        {player ? (
          <PlayerPage
            torrentHash={player.hash} fileIndex={player.fileIndex} torrentName={player.torrentName}
            onBack={() => { setPlayer(null); syncHash(tab, null); void refresh(true); }}
            onSelectEpisode={(nextIdx) => setPlayer((cur) => {
              if (!cur) return null;
              const u = { ...cur, fileIndex: nextIdx }; syncHash(tab, u); return u;
            })}
            onDataChanged={() => void refresh(true)}
          />
        ) : tab === 'library' ? (
          <LibraryPage
            data={data} loading={initialLoading} onRefresh={() => void refresh(true)} onOpenAdd={() => setAddOpen(true)}
            onGoDiscover={(q) => { if (q) setPendingHubQuery(q); navigateTab('hub'); }}
            onPlay={openPlayer} initialDetailHash={pendingDetailHash} onClearInitialDetail={() => setPendingDetailHash(null)}
          />
        ) : tab === 'hub' ? (
          <HubPage
            initialSearchQuery={pendingHubQuery} onConsumedInitialQuery={() => setPendingHubQuery(null)}
            onDownloaded={(w) => { if (w) setBanner(w); void refresh(true); }}
            onGoLibrary={() => { navigateTab('library'); void refresh(true); }}
          />
        ) : tab === 'activity' ? (
          <ActivityPage
            data={data} onRefresh={() => void refresh(true)}
            onOpenDetail={(h) => { setPendingDetailHash(h); navigateTab('library'); }} onPlay={openPlayer}
          />
        ) : (
          <SettingsPage onUpdated={() => void refresh(true)} />
        )}
      </Suspense>

      <AddTorrentModal
        open={addOpen} onClose={() => setAddOpen(false)} onGoDiscover={() => navigateTab('hub')}
        onAdded={(w) => { if (w) setBanner(w); navigateTab('library'); void refresh(true); }}
      />
    </Layout>
  );
};

export default App;
