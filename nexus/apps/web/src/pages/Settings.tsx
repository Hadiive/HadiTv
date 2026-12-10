import { useState } from 'react';
import type { Preferences } from '@nexus/shared';
import { del, get, post, put, setBearer } from '../lib/api';
import { env } from '../lib/env';
import { fmtDate, useT } from '../lib/i18n';
import { navigate } from '../lib/router';
import { toast, useData, useSession } from '../lib/store';
import { Avatar, Icon, Modal, Setting, Switch } from '../components/ui';

const TIMEZONES = ['Asia/Riyadh', 'Asia/Dubai', 'Asia/Kuwait', 'Asia/Qatar', 'Asia/Bahrain', 'Asia/Muscat', 'Africa/Cairo', 'Asia/Amman', 'Europe/London', 'Europe/Berlin', 'America/New_York', 'UTC'];

export function SettingsPage({ path }: { path: string }) {
  const t = useT();
  const tab = path.split('/')[2] ?? 'general';
  const tabs: Array<[string, string]> = [
    ['general', t('عام', 'General')],
    ['playback', t('التشغيل', 'Playback')],
    ['privacy', t('الخصوصية', 'Privacy')],
    ['sources', t('مصادري الشخصية', 'My sources')],
    ['account', t('الحساب والأمان', 'Account & security')],
  ];
  return (
    <>
      <h1 className="h1">{t('الإعدادات', 'Settings')}</h1>
      <div className="tabs">{tabs.map(([k, l]) => <button key={k} className={`tab ${tab === k ? 'active' : ''}`} onClick={() => navigate(k === 'general' ? '/settings' : `/settings/${k}`)}>{l}</button>)}</div>
      <div style={{ maxWidth: 760 }}>
        {tab === 'general' && <General />}
        {tab === 'playback' && <Playback />}
        {tab === 'privacy' && <Privacy />}
        {tab === 'sources' && <Sources />}
        {tab === 'account' && <Account />}
      </div>
    </>
  );
}

function usePrefsSaver() {
  const { prefs, savePrefs } = useSession();
  const t = useT();
  const save = (p: Partial<Preferences> | Record<string, unknown>) => savePrefs(p).catch((e: Error) => toast(e.message, 'error'));
  return { prefs: prefs!, save, t };
}

function General() {
  const { prefs, save, t } = usePrefsSaver();
  const { me } = useSession();
  return (
    <div className="card">
      <div className="row-flex" style={{ marginBottom: 14 }}>
        <Avatar name={me!.displayName} url={me!.avatarUrl} size="lg" />
        <div>
          <b style={{ fontSize: 18 }}>{me!.displayName}</b>
          <div className="small dim">@{me!.username} · {me!.role}</div>
        </div>
      </div>
      <Setting title={t('اللغة', 'Language')}>
        <select className="select" style={{ width: 'auto' }} value={prefs.locale} onChange={(e) => void save({ locale: e.target.value })}>
          <option value="ar">العربية</option>
          <option value="en">English</option>
        </select>
      </Setting>
      <Setting title={t('المنطقة الزمنية', 'Time zone')} desc={t('تُستخدم لمواعيد المباريات وساعات الهدوء', 'Used for kick-off times and quiet hours')}>
        <select className="select" style={{ width: 'auto' }} value={prefs.timezone} onChange={(e) => void save({ timezone: e.target.value })}>
          {[...new Set([prefs.timezone, ...TIMEZONES])].map((z) => <option key={z} value={z}>{z}</option>)}
        </select>
      </Setting>
      <Setting title={t('حماية من حرق النتائج', 'Spoiler shield')} desc={t('إخفاء نتائج المباريات حتى تكشفها', 'Hide match scores until you reveal them')}>
        <Switch checked={prefs.spoiler.enabled} onChange={(v) => void save({ spoiler: { ...prefs.spoiler, enabled: v } })} label="spoiler" />
      </Setting>
      <Setting title={t('بيئة التشغيل', 'Running in')}>
        <span className="pill">{env.surface === 'discord' ? 'Discord Activity' : env.surface === 'pwa' ? 'PWA' : t('متصفح', 'Browser')}{env.mobile ? ' · 📱' : ''}</span>
      </Setting>
    </div>
  );
}

function Playback() {
  const { prefs, save, t } = usePrefsSaver();
  const pb = prefs.playback;
  const set = (p: Partial<Preferences['playback']>) => void save({ playback: { ...pb, ...p } });
  return (
    <div className="card">
      <Setting title={t('تشغيل الحلقة التالية تلقائيًا', 'Autoplay next episode')}><Switch checked={pb.autoplayNext} onChange={(v) => set({ autoplayNext: v })} label="autoplay" /></Setting>
      <Setting title={t('تخطي المقدمة تلقائيًا', 'Skip intros automatically')} desc={t('عندما يوفر المصدر توقيت المقدمة', 'When the source provides intro markers')}><Switch checked={pb.skipIntro} onChange={(v) => set({ skipIntro: v })} label="skip intro" /></Setting>
      <Setting title={t('السرعة الافتراضية', 'Default speed')}>
        <select className="select" style={{ width: 'auto' }} value={pb.defaultSpeed} onChange={(e) => set({ defaultSpeed: Number(e.target.value) })}>
          {[0.75, 1, 1.25, 1.5].map((s) => <option key={s} value={s}>{s}×</option>)}
        </select>
      </Setting>
      <Setting title={t('الجودة المفضلة', 'Preferred quality')}>
        <select className="select" style={{ width: 'auto' }} value={pb.preferredQuality} onChange={(e) => set({ preferredQuality: e.target.value as Preferences['playback']['preferredQuality'] })}>
          {['auto', '2160', '1080', '720', '480'].map((q) => <option key={q} value={q}>{q === 'auto' ? t('تلقائي', 'Auto') : `${q}p`}</option>)}
        </select>
      </Setting>
      <Setting title={t('لغة الترجمة المفضلة', 'Preferred subtitle language')}>
        <select className="select" style={{ width: 'auto' }} value={pb.subtitleLang ?? ''} onChange={(e) => set({ subtitleLang: e.target.value || null })}>
          <option value="">{t('بدون', 'None')}</option>
          <option value="ar">العربية</option>
          <option value="en">English</option>
        </select>
      </Setting>
      <Setting title={t('حجم الترجمة', 'Subtitle size')}>
        <div className="chips">{(['s', 'm', 'l'] as const).map((s) => <button key={s} className={`chip ${pb.subtitleSize === s ? 'on' : ''}`} onClick={() => set({ subtitleSize: s })}>{s === 's' ? t('صغير', 'Small') : s === 'm' ? t('متوسط', 'Medium') : t('كبير', 'Large')}</button>)}</div>
      </Setting>
      <p className="hint">{t('اختصارات لوحة المفاتيح: مسافة/K تشغيل · J/L ±10 ث · الأسهم · M كتم · F ملء الشاشة · C الترجمة', 'Keyboard: Space/K play · J/L ±10s · arrows · M mute · F fullscreen · C captions')}</p>
    </div>
  );
}

function Privacy() {
  const { prefs, save, t } = usePrefsSaver();
  const pv = prefs.privacy;
  const set = (p: Partial<Preferences['privacy']>) => void save({ privacy: { ...pv, ...p } });
  return (
    <>
      <div className="notice" style={{ marginBottom: 14 }}>🔒 {t('سجل مشاهدتك وتقدمك ومكتبتك خاصة بك. لا يستطيع المشرفون رؤيتها، ولا تُشارك مع أحد.', 'Your history, progress and library are private. Admins cannot see them, and they are never shared.')}</div>
      <div className="card">
        <Setting title={t('حفظ سجل المشاهدة', 'Save watch history')} desc={t('عند الإيقاف: يُحفظ موضع التوقف فقط لتستكمل المشاهدة', 'When off: only your resume position is kept')}><Switch checked={pv.historyEnabled} onChange={(v) => set({ historyEnabled: v })} label="history" /></Setting>
        <Setting title={t('حفظ سجل البحث', 'Save search history')} desc={t('عند الإيقاف تُمسح عمليات البحث المحفوظة', 'Turning it off deletes saved searches')}><Switch checked={pv.searchHistoryEnabled} onChange={(v) => set({ searchHistoryEnabled: v })} label="search-history" /></Setting>
        <Setting title={t('إظهار نشاطي للأصدقاء', 'Show my activity to friends')}><Switch checked={pv.showActivity} onChange={(v) => set({ showActivity: v })} label="activity" /></Setting>
        <Setting title={t('إخفاء اسم ما أشاهده', 'Hide what I am watching')}><Switch checked={pv.hideCurrentlyWatching} onChange={(v) => set({ hideCurrentlyWatching: v })} label="hide" /></Setting>
        <Setting title={t('المساهمة في اقتراحات المجموعة', 'Contribute to group picks')} desc={t('ذوق مجمّع فقط', 'Aggregated taste only')}><Switch checked={pv.useForGroupRecs} onChange={(v) => set({ useForGroupRecs: v })} label="group" /></Setting>
        <Setting title={t('رادار الروم الصوتي', 'Voice radar')} desc={t('إذا كنت أنت وصديق في نفس الروم الصوتي، يقترح البوت جلسة مشاهدة (يحتاج موافقة الطرفين)', 'If you and a friend share a voice channel, the bot suggests a party (both must opt in)')}><Switch checked={pv.allowVoiceRadar} onChange={(v) => set({ allowVoiceRadar: v })} label="radar" /></Setting>
      </div>
      <p className="hint"><a href="/privacy" target="_blank" rel="noreferrer" style={{ textDecoration: 'underline' }}>{t('سياسة الخصوصية', 'Privacy policy')}</a></p>
    </>
  );
}

function Sources() {
  const t = useT();
  const { data, reload } = useData<{ credentials: Array<{ provider: string; label: string | null; createdAt: string }>; addons: Array<{ id: string; name: string; enabled: boolean; resources: string[] }>; realDebridEnabled: boolean; addonsEnabled: boolean }>('/api/me/providers');
  const [rdOpen, setRdOpen] = useState(false);
  const [token, setToken] = useState('');
  const [agree, setAgree] = useState(false);
  const [addon, setAddon] = useState('');
  const [busy, setBusy] = useState(false);
  const rd = data?.credentials.find((c) => c.provider === 'real-debrid');
  const saveRd = async () => {
    setBusy(true);
    try {
      await put('/api/me/providers/real-debrid', { token: token.trim(), acceptTerms: agree });
      setToken('');
      setRdOpen(false);
      toast(t('تم ربط حسابك', 'Account linked'), 'ok');
      reload();
    } catch (e) {
      toast((e as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <div className="notice warn" style={{ marginBottom: 14 }}>
        <span>⚖️</span>
        <span>{t('هذه المصادر شخصية واختيارية. أنت مسؤول عن قانونية ما تضيفه. NEXUS+ لا يوفر محتوى، لا يتجاوز DRM، ولا يشارك حسابك أو روابطك مع أي شخص — كل صديق يستخدم حسابه الخاص فقط.', 'These sources are personal and optional. You are responsible for what you add. NEXUS+ provides no content, does not bypass DRM and never shares your account or links — each friend uses only their own account.')}</span>
      </div>
      <div className="card" style={{ marginBottom: 16 }}>
        <h3>Real-Debrid</h3>
        {!data?.realDebridEnabled ? (
          <p className="small muted">{t('معطّل من قبل الإدارة.', 'Disabled by the admin.')}</p>
        ) : rd ? (
          <Setting title={`${t('مرتبط', 'Linked')}: ${rd.label ?? ''}`} desc={t('الرمز مشفّر على الخادم ولا يُعرض أبدًا.', 'Your token is encrypted on the server and never shown again.')}>
            <button className="btn sm danger" onClick={async () => { await del('/api/me/providers/real-debrid'); reload(); }}>{t('إلغاء الربط', 'Unlink')}</button>
          </Setting>
        ) : (
          <button className="btn" onClick={() => setRdOpen(true)}><Icon name="plus" /> {t('ربط حسابي', 'Link my account')}</button>
        )}
      </div>
      <div className="card">
        <h3>{t('إضافات متوافقة مع بروتوكول Stremio', 'Stremio-protocol addons')}</h3>
        {!data?.addonsEnabled ? (
          <p className="small muted">{t('معطّلة من قبل الإدارة.', 'Disabled by the admin.')}</p>
        ) : (
          <>
            <p className="hint" style={{ marginTop: 0 }}>{t('أضف رابط manifest.json لإضافة تثق بها. تُشغَّل فقط روابط HTTP(S) المباشرة داخل NEXUS+؛ التورنت غير مدعوم.', 'Add a manifest.json URL from an addon you trust. Only direct HTTP(S) streams play inside NEXUS+; torrents are not supported.')}</p>
            <div className="row-flex" style={{ flexWrap: 'nowrap' }}>
              <input className="input" dir="ltr" placeholder="https://…/manifest.json" value={addon} onChange={(e) => setAddon(e.target.value)} />
              <button className="btn" disabled={!addon || busy} onClick={async () => { setBusy(true); try { await post('/api/me/addons', { manifestUrl: addon.trim() }); setAddon(''); reload(); } catch (e) { toast((e as Error).message, 'error'); } finally { setBusy(false); } }}>{t('إضافة', 'Add')}</button>
            </div>
            {data.addons.map((a) => (
              <Setting key={a.id} title={a.name} desc={a.resources.join(', ')}>
                <button className="btn sm icon danger" onClick={async () => { await del(`/api/me/addons/${a.id}`); reload(); }} aria-label={t('حذف', 'Remove')}><Icon name="trash" /></button>
              </Setting>
            ))}
          </>
        )}
      </div>
      {rdOpen && (
        <Modal title={t('ربط Real-Debrid', 'Link Real-Debrid')} onClose={() => setRdOpen(false)} actions={<button className="btn primary" disabled={!agree || token.trim().length < 20 || busy} onClick={() => void saveRd()}>{t('ربط', 'Link')}</button>}>
          <p className="small muted" style={{ lineHeight: 1.7 }}>{t('انسخ رمز API الخاص بك من صفحة real-debrid.com/apitoken. لا تشارك هذا الرمز مع أي أحد.', 'Copy your API token from real-debrid.com/apitoken. Never share it with anyone.')}</p>
          <input className="input" dir="ltr" type="password" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} placeholder="API token" />
          <label className="row-flex small" style={{ marginTop: 12, alignItems: 'flex-start', flexWrap: 'nowrap' }}>
            <input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} style={{ marginTop: 4 }} />
            <span>{t('أؤكد أن هذا حسابي الشخصي، ولن أشاركه، وسألتزم بشروط Real-Debrid (التي تمنع مشاركة الحساب والاستخدام من عناوين IP متعددة في نفس الوقت).', 'I confirm this is my own account, I will not share it, and I will follow Real-Debrid’s terms (which forbid account sharing and simultaneous use from multiple IPs).')}</span>
          </label>
        </Modal>
      )}
    </>
  );
}

function Account() {
  const t = useT();
  const { prefs } = useSession();
  const sessions = useData<Array<{ id: string; source: string; userAgent: string | null; createdAt: string; lastUsedAt: string; current: boolean }>>('/api/auth/sessions');
  const [del1, setDel1] = useState(false);
  const [confirmText, setConfirmText] = useState('');
  const tz = prefs?.timezone ?? 'Asia/Riyadh';
  const exportData = async () => {
    const data = await get<unknown>('/api/me/export');
    const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `nexus-export-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  };
  const logout = async () => {
    await post('/api/auth/logout').catch(() => undefined);
    setBearer(null);
    location.href = '/';
  };
  return (
    <>
      <div className="card" style={{ marginBottom: 16 }}>
        <h3>{t('الجلسات النشطة', 'Active sessions')}</h3>
        {sessions.data?.map((s) => (
          <Setting key={s.id} title={`${s.source}${s.current ? ` · ${t('هذا الجهاز', 'this device')}` : ''}`} desc={`${(s.userAgent ?? '').slice(0, 60)} · ${fmtDate(s.lastUsedAt, t.locale, tz)}`}>
            {!s.current && <button className="btn sm" onClick={async () => { await del(`/api/auth/sessions/${s.id}`); sessions.reload(); }}>{t('إنهاء', 'Revoke')}</button>}
          </Setting>
        ))}
        <div className="row-flex" style={{ marginTop: 10 }}>
          <button className="btn sm" onClick={async () => { await post('/api/auth/sessions/revoke-others'); sessions.reload(); toast(t('تم تسجيل الخروج من الأجهزة الأخرى', 'Signed out other devices'), 'ok'); }}>{t('الخروج من كل الأجهزة الأخرى', 'Sign out all other devices')}</button>
          <button className="btn sm" onClick={() => void logout()}><Icon name="logout" /> {t('تسجيل الخروج', 'Sign out')}</button>
        </div>
      </div>
      <div className="card">
        <h3>{t('بياناتك', 'Your data')}</h3>
        <Setting title={t('تصدير بياناتي', 'Export my data')} desc={t('ملف JSON بكل ما نحفظه عنك', 'A JSON file with everything we store about you')}>
          <button className="btn sm" onClick={() => void exportData()}>{t('تنزيل', 'Download')}</button>
        </Setting>
        <Setting title={t('حذف حسابي', 'Delete my account')} desc={t('يحذف كل بياناتك نهائيًا', 'Permanently deletes all your data')}>
          <button className="btn sm danger" onClick={() => setDel1(true)}>{t('حذف', 'Delete')}</button>
        </Setting>
      </div>
      {del1 && (
        <Modal title={t('حذف الحساب نهائيًا', 'Delete account permanently')} onClose={() => setDel1(false)} actions={<button className="btn danger" disabled={confirmText !== 'DELETE'} onClick={async () => { await del('/api/me', { confirm: 'DELETE' }); setBearer(null); location.href = '/'; }}>{t('حذف نهائي', 'Delete forever')}</button>}>
          <p className="muted">{t('اكتب DELETE للتأكيد. لا يمكن التراجع.', 'Type DELETE to confirm. This cannot be undone.')}</p>
          <input className="input" dir="ltr" value={confirmText} onChange={(e) => setConfirmText(e.target.value)} />
        </Modal>
      )}
    </>
  );
}
