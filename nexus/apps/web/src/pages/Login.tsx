import { useEffect, useState } from 'react';
import { get, post, setBearer } from '../lib/api';
import { env } from '../lib/env';
import { useT } from '../lib/i18n';
import { useSession } from '../lib/store';

interface AuthConfig {
  discordOAuth: boolean;
  clientId: string | null;
  devLogin: boolean;
  personas: Array<{ key: string; name: string; role: string }>;
}

export function LoginPage() {
  const t = useT();
  const { refresh } = useSession();
  const [cfg, setCfg] = useState<AuthConfig | null>(null);
  const [busy, setBusy] = useState(false);
  const params = new URLSearchParams(location.search);
  const error = params.get('error');
  const invite = params.get('invite');

  useEffect(() => {
    get<AuthConfig>('/api/auth/config').then(setCfg).catch(() => undefined);
  }, []);

  const dev = async (persona: string) => {
    setBusy(true);
    try {
      const r = await post<{ sessionToken: string }>('/api/auth/dev', { persona });
      // Inside the Discord iframe cookies may be blocked, so also keep the token in memory.
      if (env.surface === 'discord') setBearer(r.sessionToken);
      await refresh();
      history.replaceState(null, '', '/');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth-wrap">
      <div className="auth-card">
        <div className="brand"><b>NEXUS</b><i>+</i></div>
        <p className="tagline">Your Friends. Your Cinema. Your Stadium.</p>
        <div className="card" style={{ textAlign: 'start' }}>
          <h3>{t('أهلًا بك 👋', 'Welcome 👋')}</h3>
          <p className="muted small" style={{ lineHeight: 1.7 }}>
            {t('منصة خاصة لمجموعة أصدقاء: سينما، مشاهدة جماعية، ومركز كرة قدم. الدخول عبر Discord فقط — لن نطلب منك كلمة مرورك أبدًا.', 'A private platform for a group of friends: cinema, watch parties and a football centre. Sign-in is through Discord only — we will never ask for your password.')}
          </p>
          {error && (
            <div className="notice err" style={{ marginBottom: 12 }}>
              {error === 'not_allowed' ? t('حسابك غير مدرج في قائمة المسموح لهم. اطلب دعوة من المشرف.', 'Your account is not on the allowlist. Ask an admin for an invite.') : t('تعذّر تسجيل الدخول، حاول مرة أخرى.', 'Sign-in failed, please try again.')}
            </div>
          )}
          {cfg?.discordOAuth ? (
            <a className="btn primary lg" style={{ width: '100%' }} href={`/api/auth/discord${invite ? `?invite=${encodeURIComponent(invite)}` : ''}`}>
              <DiscordLogo /> {t('الدخول عبر Discord', 'Continue with Discord')}
            </a>
          ) : (
            <div className="notice warn">{t('تسجيل الدخول عبر Discord غير مُعد بعد على هذا الخادم (يحتاج DISCORD_CLIENT_ID و DISCORD_CLIENT_SECRET).', 'Discord sign-in is not configured on this server yet (needs DISCORD_CLIENT_ID and DISCORD_CLIENT_SECRET).')}</div>
          )}
          {cfg?.devLogin && cfg.personas.length > 0 && (
            <div style={{ marginTop: 20 }}>
              <div className="label">{t('وضع التطوير — حسابات تجريبية (معطّل تلقائيًا في الإنتاج)', 'Development mode — demo accounts (disabled automatically in production)')}</div>
              {cfg.personas.map((p) => (
                <button key={p.key} className="persona" disabled={busy} onClick={() => dev(p.key)} data-persona={p.key}>
                  <span className="avatar">{p.name.charAt(0)}</span>
                  <span style={{ flex: 1 }}>
                    <b>{p.name}</b>
                    <div className="tiny dim">{p.role}</div>
                  </span>
                  <span className="demo-tag">DEMO</span>
                </button>
              ))}
            </div>
          )}
        </div>
        <p className="tiny dim" style={{ marginTop: 16 }}>
          <a href="/privacy" style={{ textDecoration: 'underline' }}>{t('سياسة الخصوصية', 'Privacy policy')}</a>
        </p>
      </div>
    </div>
  );
}

export function PendingPage() {
  const t = useT();
  const { me, refresh } = useSession();
  return (
    <div className="auth-wrap">
      <div className="card auth-card">
        <div className="brand"><b>NEXUS</b><i>+</i></div>
        <h3 style={{ marginTop: 20 }}>{me?.status === 'disabled' ? t('الحساب موقوف', 'Account disabled') : t('بانتظار الموافقة ⏳', 'Waiting for approval ⏳')}</h3>
        <p className="muted" style={{ lineHeight: 1.8 }}>
          {me?.status === 'disabled'
            ? t('تم إيقاف هذا الحساب من قبل الإدارة.', 'This account has been disabled by an admin.')
            : t('تم تسجيل حسابك. سيوافق أحد المشرفين عليه قريبًا — أو اطلب منه رابط دعوة.', 'Your account is registered. An admin will approve it soon — or ask them for an invite link.')}
        </p>
        <div className="row-flex" style={{ justifyContent: 'center' }}>
          <button className="btn" onClick={() => void refresh()}>{t('تحقّق مجددًا', 'Check again')}</button>
          <button className="btn ghost" onClick={async () => { await post('/api/auth/logout'); setBearer(null); location.href = '/'; }}>{t('خروج', 'Sign out')}</button>
        </div>
      </div>
    </div>
  );
}

function DiscordLogo() {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true">
      <path d="M20.3 4.4A19.8 19.8 0 0 0 15.4 3l-.6 1.2a18.4 18.4 0 0 0-5.6 0L8.6 3a19.7 19.7 0 0 0-4.9 1.5C.6 9.1-.3 13.6.1 18a19.9 19.9 0 0 0 6 3l1.3-2a12.9 12.9 0 0 1-2-1l.5-.4a14.2 14.2 0 0 0 12.2 0l.5.4c-.6.4-1.3.7-2 1l1.3 2a19.8 19.8 0 0 0 6-3c.5-5.1-.8-9.6-3.6-13.6zM8 15.3c-1.2 0-2.2-1.1-2.2-2.4S6.8 10.5 8 10.5s2.2 1.1 2.2 2.4-1 2.4-2.2 2.4zm8 0c-1.2 0-2.2-1.1-2.2-2.4s1-2.4 2.2-2.4 2.2 1.1 2.2 2.4-1 2.4-2.2 2.4z" />
    </svg>
  );
}
