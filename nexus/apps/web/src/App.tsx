import { lazy, Suspense, useEffect, useState, type ReactNode } from 'react';
import { can } from '@nexus/shared';
import { get } from './lib/api';
import { bootDiscord, env } from './lib/env';
import { applyLocale, LocaleContext, useT } from './lib/i18n';
import { rt } from './lib/realtime';
import { match, navigate, useLocation } from './lib/router';
import { SessionProvider, toast, useSession, type AppConfig } from './lib/store';
import { Avatar, Icon, Link, Toasts } from './components/ui';
import { SearchBox } from './components/SearchBox';
import { LoginPage, PendingPage } from './pages/Login';
import { OnboardingPage } from './pages/Onboarding';
import { HomePage } from './pages/Home';
import { BrowsePage } from './pages/Browse';
import { TitlePage } from './pages/Title';
import { SearchPage } from './pages/Search';
import { FootballPage, MatchPage, StandingsPage } from './pages/Football';
import { PartiesPage } from './pages/Parties';
import { NotificationsPage } from './pages/Notifications';
import { SettingsPage } from './pages/Settings';
import { StatusPage, PrivacyPage, HelpPage } from './pages/Static';

const PlayerPage = lazy(() => import('./pages/Player'));
const AdminPage = lazy(() => import('./pages/Admin'));

export function App() {
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [bootError, setBootError] = useState<string | null>(null);

  useEffect(() => {
    (async () => {
      const cfg = await get<AppConfig>('/api/config');
      if (env.surface === 'discord') {
        const r = await bootDiscord(cfg);
        if (!r.ok) setBootError(r.error ?? 'login_failed');
      }
      setConfig(cfg);
    })().catch((e: Error) => setBootError(e.message));
    if (env.canPush && location.protocol === 'https:') navigator.serviceWorker.register('/sw.js').catch(() => undefined);
  }, []);

  if (bootError && !config) return <BootError message={bootError} />;
  if (!config) return <div className="boot"><div className="boot-logo">NEXUS<span>+</span></div></div>;
  return (
    <SessionProvider config={config}>
      <Localized>
        {bootError && <BootError message={bootError} inline />}
        <Gate />
        <Toasts />
      </Localized>
    </SessionProvider>
  );
}

function Localized({ children }: { children: ReactNode }) {
  const { prefs, me } = useSession();
  const locale = prefs?.locale ?? me?.locale ?? (navigator.language.startsWith('ar') ? 'ar' : 'en');
  useEffect(() => applyLocale(locale), [locale]);
  return <LocaleContext.Provider value={locale}>{children}</LocaleContext.Provider>;
}

function BootError({ message, inline }: { message: string; inline?: boolean }) {
  const ar = navigator.language.startsWith('ar');
  const text =
    message === 'activity_not_configured'
      ? ar ? 'لم يتم إعداد نشاط Discord بعد (DISCORD_CLIENT_ID غير موجود).' : 'The Discord Activity is not configured yet (DISCORD_CLIENT_ID missing).'
      : ar ? `تعذّر تسجيل الدخول عبر Discord: ${message}` : `Discord sign-in failed: ${message}`;
  if (inline) return <div className="notice err" style={{ margin: 12 }}>{text}</div>;
  return (
    <div className="auth-wrap">
      <div className="card auth-card">
        <div className="brand"><b>NEXUS</b><i>+</i></div>
        <p className="notice err">{text}</p>
        <button className="btn" onClick={() => location.reload()}>{ar ? 'إعادة المحاولة' : 'Retry'}</button>
      </div>
    </div>
  );
}

function Gate() {
  const { me } = useSession();
  const loc = useLocation();
  useEffect(() => {
    if (me?.status === 'active') {
      rt.start();
      return () => rt.stop();
    }
  }, [me?.id, me?.status]);

  if (loc.path === '/privacy') return <div className="page"><PrivacyPage /></div>;
  if (!me) return <LoginPage />;
  if (me.status !== 'active') return <PendingPage />;
  if (!me.onboarded) return <OnboardingPage />;
  return <Shell />;
}

function useUnread() {
  const [unread, setUnread] = useState(0);
  useEffect(() => {
    let alive = true;
    const load = () => get<{ unread: number }>('/api/notifications?limit=1').then((r) => alive && setUnread(r.unread)).catch(() => undefined);
    void load();
    const off = rt.on((m) => {
      if (m.t === 'notification') {
        setUnread((u) => u + 1);
        toast(`🔔 ${m.notification.title}`);
      }
    });
    const onRead = () => void load();
    window.addEventListener('nx:notifications-read', onRead);
    const iv = setInterval(load, 120_000);
    return () => {
      alive = false;
      off();
      clearInterval(iv);
      window.removeEventListener('nx:notifications-read', onRead);
    };
  }, []);
  return unread;
}

function useConnected() {
  const [c, setC] = useState(rt.connected);
  useEffect(() => rt.onStatus(setC), []);
  return c;
}

function Shell() {
  const t = useT();
  const { me } = useSession();
  const loc = useLocation();
  const unread = useUnread();
  const connected = useConnected();
  const path = loc.path;

  // Full-screen routes
  const play = match('/watch/:id', path);
  if (play) {
    return (
      <Suspense fallback={<div className="boot"><div className="boot-logo">NEXUS<span>+</span></div></div>}>
        <PlayerPage titleId={play.id!} search={loc.search} />
      </Suspense>
    );
  }

  const nav = [
    { to: '/', icon: 'home', label: t('الرئيسية', 'Home'), active: path === '/' },
    { to: '/browse', icon: 'film', label: t('استكشف', 'Browse'), active: path.startsWith('/browse') || path.startsWith('/title') },
    { to: '/parties', icon: 'party', label: t('المشاهدة الجماعية', 'Watch parties'), active: path.startsWith('/parties') },
    { to: '/football', icon: 'ball', label: t('كرة القدم', 'Football'), active: path.startsWith('/football') },
    { to: '/notifications', icon: 'bell', label: t('الإشعارات', 'Notifications'), active: path.startsWith('/notifications'), badge: unread },
  ];
  const isAdmin = !!me && can(me.role, 'admin.view');

  return (
    <div className="shell">
      <aside className="side">
        <Link to="/" className="brand"><b>NEXUS</b><i>+</i></Link>
        {nav.map((n) => (
          <Link key={n.to} to={n.to} className={`nav-link ${n.active ? 'active' : ''}`}>
            <Icon name={n.icon} />
            <span>{n.label}</span>
            {n.badge ? <span className="nav-badge">{n.badge > 99 ? '99+' : n.badge}</span> : null}
          </Link>
        ))}
        <Link to="/search" className={`nav-link ${path === '/search' ? 'active' : ''}`}><Icon name="search" /><span>{t('البحث', 'Search')}</span></Link>
        <Link to="/library" className={`nav-link ${path === '/library' ? 'active' : ''}`}><Icon name="heart" /><span>{t('مكتبتي', 'My library')}</span></Link>
        {isAdmin && <Link to="/admin" className={`nav-link ${path.startsWith('/admin') ? 'active' : ''}`}><Icon name="shield" /><span>{t('لوحة الإدارة', 'Admin')}</span></Link>}
        <div className="side-foot">
          <Link to="/status" className="nav-link small"><span className={`conn-dot ${connected ? 'on' : ''}`} /><span>{connected ? t('متصل', 'Connected') : t('غير متصل', 'Offline')}</span></Link>
          <Link to="/settings" className="me-chip">
            <Avatar name={me!.displayName} url={me!.avatarUrl} />
            <div style={{ minWidth: 0 }}>
              <div style={{ fontWeight: 600, fontSize: 14, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{me!.displayName}</div>
              <div className="tiny dim">{t('الإعدادات', 'Settings')}</div>
            </div>
          </Link>
        </div>
      </aside>
      <main className="main">
        <header className="topbar">
          <Link to="/" className="brand" aria-label="NEXUS+"><b style={{ fontSize: 18 }}>N</b><i>+</i></Link>
          <div className="search-box"><SearchBox /></div>
          <span className="spacer" />
          {env.surface === 'discord' && <span className="pill violet">Discord</span>}
          <Link to="/settings" className="btn ghost icon" aria-label={t('الإعدادات', 'Settings')}><Icon name="settings" /></Link>
        </header>
        <div className="page">
          <Routes path={path} search={loc.search} />
        </div>
      </main>
      <nav className="bottom-nav" aria-label={t('التنقل', 'Navigation')}>
        {nav.map((n) => (
          <Link key={n.to} to={n.to} className={n.active ? 'active' : ''}>
            <Icon name={n.icon} />
            <span>{n.label.split(' ')[0]}</span>
            {n.badge ? <span className="nav-badge">{n.badge}</span> : null}
          </Link>
        ))}
      </nav>
    </div>
  );
}

function Routes({ path, search }: { path: string; search: string }) {
  const t = useT();
  let m: Record<string, string> | null;
  if (path === '/' || path === '/welcome') return <HomePage />;
  if (path === '/browse') return <BrowsePage search={search} />;
  if (path === '/library') return <BrowsePage search={search} library />;
  if ((m = match('/title/:id', path))) return <TitlePage id={m.id!} />;
  if (path === '/search') return <SearchPage search={search} />;
  if (path === '/football') return <FootballPage search={search} />;
  if ((m = match('/football/match/:id', path))) return <MatchPage id={m.id!} />;
  if ((m = match('/football/standings/:id', path))) return <StandingsPage id={m.id!} />;
  if (path === '/parties' || path === '/parties/new') return <PartiesPage search={search} create={path === '/parties/new'} />;
  if ((m = match('/party/:id', path))) {
    navigate(`/watch/party?party=${encodeURIComponent(m.id!)}`, { replace: true });
    return null;
  }
  if ((m = match('/join/:code', path))) return <JoinByCode code={m.code!} />;
  if (path.startsWith('/notifications')) return <NotificationsPage path={path} />;
  if (path.startsWith('/settings')) return <SettingsPage path={path} />;
  if (path.startsWith('/admin'))
    return (
      <Suspense fallback={<div className="skeleton" style={{ height: 300 }} />}>
        <AdminPage path={path} />
      </Suspense>
    );
  if (path === '/status') return <StatusPage />;
  if (path === '/help') return <HelpPage />;
  return (
    <div className="empty">
      <div className="big">🧭</div>
      <p>{t('الصفحة غير موجودة', 'Page not found')}</p>
      <Link to="/" className="btn">{t('العودة للرئيسية', 'Back home')}</Link>
    </div>
  );
}

function JoinByCode({ code }: { code: string }) {
  const t = useT();
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    get<{ id: string; canJoin: boolean; reason?: string }>(`/api/parties/code/${encodeURIComponent(code)}`)
      .then((r) => (r.canJoin ? navigate(`/watch/party?party=${r.id}`, { replace: true }) : setErr(r.reason ?? 'forbidden')))
      .catch((e: Error) => setErr(e.message));
  }, [code]);
  return err ? <div className="notice err">{t('لا يمكنك الانضمام لهذه الجلسة', 'You cannot join this party')}: {err}</div> : <div className="skeleton" style={{ height: 120 }} />;
}
