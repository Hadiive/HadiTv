import { useEffect, useState } from 'react';
import { CATEGORIES, CHANNELS, type NotificationSettings, type RuleInput } from '@nexus/shared';
import { del, patch, post, put } from '../lib/api';
import { env } from '../lib/env';
import { fmtTime, relTime, useT } from '../lib/i18n';
import { navigate } from '../lib/router';
import { toast, useData, useSession } from '../lib/store';
import { ErrorBox, Icon, Link, Modal, Setting, Switch } from '../components/ui';

interface Notif { id: string; type: string; category: string; title: string; body: string; link: string | null; priority: string; status: string; reason: string | null; channels: string[]; deliveries: Record<string, { ok: boolean; error?: string }>; readAt: string | null; createdAt: string; sentAt: string | null }
interface CatalogItem { id: string; category: string; label: { ar: string; en: string }; defaultEnabled: boolean; defaultChannels: string[]; priority: string; mandatory?: boolean }
interface ChannelStatus { state: string; lastError: string | null; available: boolean }
type Rule = RuleInput & { id: string };

const CAT_ICON: Record<string, string> = { cinema: '🎬', football: '⚽', social: '👥', system: '⚙️' };

export function NotificationsPage({ path }: { path: string }) {
  const t = useT();
  const tab = path.split('/')[2] ?? 'inbox';
  const tabs: Array<[string, string]> = [
    ['inbox', t('الوارد', 'Inbox')],
    ['settings', t('الإعدادات', 'Settings')],
    ['rules', t('القواعد الذكية', 'Smart rules')],
    ['history', t('السجل', 'History')],
  ];
  return (
    <>
      <h1 className="h1">🔔 {t('الإشعارات', 'Notifications')}</h1>
      <div className="tabs">
        {tabs.map(([k, l]) => <button key={k} className={`tab ${tab === k ? 'active' : ''}`} onClick={() => navigate(k === 'inbox' ? '/notifications' : `/notifications/${k}`)}>{l}</button>)}
      </div>
      {tab === 'inbox' && <Inbox />}
      {tab === 'settings' && <NotifSettings />}
      {tab === 'rules' && <Rules />}
      {tab === 'history' && <History />}
    </>
  );
}

function Inbox() {
  const t = useT();
  const { data, error, reload } = useData<{ items: Notif[]; unread: number }>('/api/notifications');
  const markAll = async () => {
    await post('/api/notifications/read', { ids: 'all' });
    window.dispatchEvent(new Event('nx:notifications-read'));
    reload();
  };
  const open = async (n: Notif) => {
    if (!n.readAt) {
      await post('/api/notifications/read', { ids: [n.id] });
      window.dispatchEvent(new Event('nx:notifications-read'));
    }
    if (n.link?.startsWith('/')) navigate(n.link);
    else reload();
  };
  if (error) return <ErrorBox error={error} retry={reload} />;
  if (!data) return <div className="skeleton" style={{ height: 200 }} />;
  return (
    <>
      <div className="row-flex" style={{ marginBottom: 14 }}>
        <span className="muted small">{data.unread} {t('غير مقروء', 'unread')}</span>
        <span className="spacer" />
        <TestButton onDone={reload} />
        {data.unread > 0 && <button className="btn sm" onClick={() => void markAll()}><Icon name="check" /> {t('تحديد الكل كمقروء', 'Mark all read')}</button>}
      </div>
      {data.items.length === 0 && <div className="empty"><div className="big">📭</div>{t('لا توجد إشعارات.', 'No notifications yet.')}</div>}
      <div className="grid" style={{ gap: 8 }} data-testid="inbox">
        {data.items.map((n) => (
          <div key={n.id} className={`notif ${n.readAt ? '' : 'unread'}`}>
            <div className="ico">{CAT_ICON[n.category] ?? '🔔'}</div>
            <div className="body" role="button" tabIndex={0} style={{ cursor: 'pointer' }} onClick={() => void open(n)} onKeyDown={(e) => e.key === 'Enter' && void open(n)}>
              <b>{n.title}</b>
              <p>{n.body}</p>
              <span className="tiny dim">{relTime(n.createdAt, t.locale)}{n.priority === 'high' ? ` · ${t('مهم', 'important')}` : ''}</span>
            </div>
            <button className="btn sm ghost" title={t('تأجيل ساعة', 'Snooze 1h')} onClick={async () => { await post(`/api/notifications/${n.id}/snooze`, { minutes: 60 }); toast(t('سيظهر مجددًا بعد ساعة', 'Will reappear in an hour')); reload(); }}><Icon name="clock" /></button>
          </div>
        ))}
      </div>
    </>
  );
}

function TestButton({ onDone }: { onDone?: () => void }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [ch, setCh] = useState<string[]>(['in_app']);
  const [result, setResult] = useState<unknown>(null);
  const send = async () => {
    try {
      const r = await post('/api/notifications/test', { channels: ch });
      setResult(r);
      onDone?.();
    } catch (e) {
      toast((e as Error).message, 'error');
    }
  };
  return (
    <>
      <button className="btn sm" onClick={() => setOpen(true)} data-testid="test-notification">🧪 {t('إشعار تجريبي', 'Test notification')}</button>
      {open && (
        <Modal title={t('إرسال إشعار تجريبي', 'Send a test notification')} onClose={() => { setOpen(false); setResult(null); }} actions={<button className="btn primary" onClick={() => void send()}>{t('إرسال', 'Send')}</button>}>
          <div className="chips">
            {CHANNELS.map((c) => <button key={c} className={`chip ${ch.includes(c) ? 'on' : ''}`} onClick={() => setCh(ch.includes(c) ? ch.filter((x) => x !== c) : [...ch, c])}>{channelLabel(c, t)}</button>)}
          </div>
          {result != null && <pre className="card small" style={{ marginTop: 12, whiteSpace: 'pre-wrap', direction: 'ltr' }}>{JSON.stringify(result, null, 2)}</pre>}
        </Modal>
      )}
    </>
  );
}

export function channelLabel(c: string, t: ReturnType<typeof useT>) {
  return c === 'in_app' ? t('داخل التطبيق', 'In-app') : c === 'discord_dm' ? t('رسالة Discord خاصة', 'Discord DM') : t('إشعار المتصفح/الجوال', 'Web push');
}

function urlB64ToUint8Array(b64: string) {
  const pad = '='.repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

function NotifSettings() {
  const t = useT();
  const { data, error, reload, setData } = useData<{ settings: NotificationSettings; channels: Record<string, ChannelStatus>; vapidPublicKey: string | null }>('/api/notifications/settings');
  const cat = useData<CatalogItem[]>('/api/notifications/catalog');
  const [pushState, setPushState] = useState<string>('unknown');
  useEffect(() => {
    if (!env.canPush) return setPushState('unsupported');
    navigator.serviceWorker.getRegistration().then(async (reg) => setPushState((await reg?.pushManager.getSubscription()) ? 'on' : 'off')).catch(() => setPushState('off'));
  }, []);
  if (error) return <ErrorBox error={error} retry={reload} />;
  if (!data || !cat.data) return <div className="skeleton" style={{ height: 300 }} />;
  const s = data.settings;
  const save = async (p: Partial<NotificationSettings>) => {
    const next = await patch<NotificationSettings>('/api/notifications/settings', p);
    setData({ ...data, settings: next });
  };
  const typePref = (id: string) => {
    const c = cat.data!.find((x) => x.id === id)!;
    return s.types[id] ?? { enabled: c.defaultEnabled, channels: c.defaultChannels as Array<(typeof CHANNELS)[number]> };
  };
  const enablePush = async () => {
    try {
      if (!data.vapidPublicKey) throw new Error('no VAPID key');
      const perm = await Notification.requestPermission();
      if (perm !== 'granted') throw new Error(t('لم يتم منح الإذن', 'Permission denied'));
      const reg = (await navigator.serviceWorker.getRegistration()) ?? (await navigator.serviceWorker.register('/sw.js'));
      await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlB64ToUint8Array(data.vapidPublicKey) });
      await post('/api/push/subscribe', sub.toJSON());
      setPushState('on');
      toast(t('تم تفعيل إشعارات الجهاز', 'Device notifications enabled'), 'ok');
    } catch (e) {
      toast((e as Error).message, 'error');
    }
  };
  const disablePush = async () => {
    const reg = await navigator.serviceWorker.getRegistration();
    const sub = await reg?.pushManager.getSubscription();
    if (sub) {
      await post('/api/push/unsubscribe', { endpoint: sub.endpoint });
      await sub.unsubscribe();
    }
    setPushState('off');
  };
  const dndPreset = (mins: number | null) => save({ dndUntil: mins ? new Date(Date.now() + mins * 60_000).toISOString() : null });

  return (
    <div className="grid cols-2" style={{ alignItems: 'start' }}>
      <div className="card">
        <h3>{t('عام', 'General')}</h3>
        <Setting title={t('إيقاف كل الإشعارات الاختيارية', 'Turn off all optional notifications')} desc={t('تبقى إشعارات الأمان فقط', 'Security notices still arrive')}>
          <Switch checked={s.allOptionalDisabled} onChange={(v) => void save({ allOptionalDisabled: v })} label="all off" />
        </Setting>
        <Setting title={t('عدم الإزعاج', 'Do not disturb')} desc={s.dndUntil && new Date(s.dndUntil) > new Date() ? `${t('حتى', 'until')} ${fmtTime(s.dndUntil, t.locale, Intl.DateTimeFormat().resolvedOptions().timeZone, { weekday: 'short', hour: 'numeric', minute: '2-digit' })}` : t('الإشعارات تتأجل ولا تضيع', 'Notifications are deferred, not lost')}>
          <select className="select" style={{ width: 'auto' }} value="" onChange={(e) => void dndPreset(e.target.value === 'off' ? null : Number(e.target.value))} aria-label="DND">
            <option value="" disabled>{t('اختر', 'Choose')}</option>
            <option value="60">{t('ساعة', '1 hour')}</option>
            <option value="240">{t('4 ساعات', '4 hours')}</option>
            <option value="720">{t('12 ساعة', '12 hours')}</option>
            <option value="1440">{t('يوم', '1 day')}</option>
            <option value="off">{t('إيقاف', 'Off')}</option>
          </select>
        </Setting>
        <Setting title={t('ساعات الهدوء', 'Quiet hours')} desc={`${s.quietHours.start} → ${s.quietHours.end}`}>
          <Switch checked={s.quietHours.enabled} onChange={(v) => void save({ quietHours: { ...s.quietHours, enabled: v } })} label="quiet" />
        </Setting>
        {s.quietHours.enabled && (
          <div className="row-flex" style={{ padding: '6px 0 12px' }}>
            <input className="input" type="time" style={{ width: 120 }} value={s.quietHours.start} onChange={(e) => void save({ quietHours: { ...s.quietHours, start: e.target.value } })} />
            <span>→</span>
            <input className="input" type="time" style={{ width: 120 }} value={s.quietHours.end} onChange={(e) => void save({ quietHours: { ...s.quietHours, end: e.target.value } })} />
            <label className="row-flex small"><Switch checked={s.quietHours.allowImportant} onChange={(v) => void save({ quietHours: { ...s.quietHours, allowImportant: v } })} label="important" /> {t('اسمح بالمهم', 'Allow important')}</label>
          </div>
        )}
        <Setting title={t('حد يومي', 'Daily limit')} desc={t('الإشعارات الزائدة تُجمع في ملخص', 'Extra notifications go into a digest')}>
          <input className="input" type="number" min={1} max={500} style={{ width: 90 }} value={s.dailyLimit ?? ''} placeholder="∞" onChange={(e) => void save({ dailyLimit: e.target.value ? Number(e.target.value) : null })} />
        </Setting>
        <Setting title={t('نطاق كرة القدم', 'Football scope')}>
          <select className="select" style={{ width: 'auto' }} value={s.footballScope} onChange={(e) => void save({ footballScope: e.target.value as 'favorites' | 'all' })}>
            <option value="favorites">{t('فرقي فقط', 'My teams only')}</option>
            <option value="all">{t('كل المباريات', 'All matches')}</option>
          </select>
        </Setting>
        <Setting title={t('ملخص يومي للمباريات', 'Daily football digest')}>
          <input className="input" type="time" style={{ width: 120 }} value={s.digests.footballDailyAt ?? ''} onChange={(e) => void save({ digests: { ...s.digests, footballDailyAt: e.target.value || null } })} />
        </Setting>
        <h3 style={{ marginTop: 18 }}>{t('طريقة الاستلام لكل فئة', 'Delivery per category')}</h3>
        {CATEGORIES.map((c) => (
          <Setting key={c} title={`${CAT_ICON[c]} ${categoryLabel(c, t)}`}>
            <select className="select" style={{ width: 'auto' }} value={s.deliveryMode[c] ?? 'instant'} onChange={(e) => void save({ deliveryMode: { ...s.deliveryMode, [c]: e.target.value as 'instant' | 'digest' } })}>
              <option value="instant">{t('فوري', 'Instant')}</option>
              <option value="digest">{t('ملخص', 'Digest')}</option>
            </select>
          </Setting>
        ))}
      </div>

      <div className="grid" style={{ gap: 16 }}>
        <div className="card">
          <h3>{t('القنوات', 'Channels')}</h3>
          {CHANNELS.map((c) => {
            const st = data.channels[c];
            return (
              <Setting key={c} title={channelLabel(c, t)} desc={!st?.available ? t('غير متاح على هذا الخادم', 'Not available on this server') : st.state !== 'ok' ? `${t('متعطلة', 'Failing')}: ${st.lastError ?? ''}` : c === 'discord_dm' ? t('تحتاج سيرفرًا مشتركًا مع البوت', 'Requires a server shared with the bot') : ''}>
                <span className={`status-dot ${!st?.available ? 'off' : st.state === 'ok' ? 'ok' : 'down'}`} />
                {st && st.state !== 'ok' && <button className="btn sm" onClick={async () => { await post(`/api/notifications/channels/${c}/reset`); reload(); }}>{t('إعادة المحاولة', 'Retry')}</button>}
              </Setting>
            );
          })}
          {env.canPush ? (
            <div className="row-flex" style={{ marginTop: 10 }}>
              {pushState === 'on' ? <button className="btn sm" onClick={() => void disablePush()}>{t('إيقاف إشعارات هذا الجهاز', 'Disable on this device')}</button> : <button className="btn sm primary" onClick={() => void enablePush()}>{t('تفعيل إشعارات هذا الجهاز', 'Enable on this device')}</button>}
            </div>
          ) : (
            <p className="hint">{env.surface === 'discord' ? t('إشعارات الجهاز غير متاحة داخل Discord — افتح NEXUS+ في المتصفح لتفعيلها.', 'Device push is not available inside Discord — open NEXUS+ in a browser to enable it.') : t('هذا المتصفح لا يدعم إشعارات الويب. على iPhone: أضف التطبيق للشاشة الرئيسية أولًا (iOS 16.4+).', 'This browser does not support web push. On iPhone: add the app to your Home Screen first (iOS 16.4+).')}</p>
          )}
        </div>
        <div className="card">
          <h3>{t('أنواع الإشعارات', 'Notification types')}</h3>
          {CATEGORIES.map((c) => (
            <div key={c} style={{ marginBottom: 10 }}>
              <div className="label" style={{ marginTop: 10 }}>{CAT_ICON[c]} {categoryLabel(c, t)}</div>
              {cat.data!.filter((e) => e.category === c).map((e) => {
                const p = typePref(e.id);
                return (
                  <div key={e.id} className="setting" style={{ padding: '8px 0', flexWrap: 'wrap' }}>
                    <div className="txt"><b style={{ fontSize: 13.5 }}>{t.l(e.label)}</b>{e.mandatory && <small>{t('إلزامي', 'Mandatory')}</small>}</div>
                    {!e.mandatory && (
                      <>
                        <div className="chips">
                          {CHANNELS.map((ch) => (
                            <button key={ch} className={`chip ${p.channels.includes(ch) ? 'on' : ''}`} style={{ height: 26, fontSize: 11.5, padding: '0 8px' }} disabled={!p.enabled} onClick={() => void save({ types: { ...s.types, [e.id]: { ...p, channels: p.channels.includes(ch) ? p.channels.filter((x) => x !== ch) : [...p.channels, ch] } } })}>
                              {ch === 'in_app' ? '📱' : ch === 'discord_dm' ? '💬' : '🔔'}
                            </button>
                          ))}
                        </div>
                        <Switch checked={p.enabled} onChange={(v) => void save({ types: { ...s.types, [e.id]: { ...p, enabled: v } } })} label={t.l(e.label)} />
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          ))}
          <p className="hint">📱 {t('داخل التطبيق', 'In-app')} · 💬 Discord DM · 🔔 {t('إشعار الجهاز', 'Device push')}</p>
        </div>
      </div>
    </div>
  );
}

export function categoryLabel(c: string, t: ReturnType<typeof useT>) {
  return c === 'cinema' ? t('السينما', 'Cinema') : c === 'football' ? t('كرة القدم', 'Football') : c === 'social' ? t('الأصدقاء والجلسات', 'Friends & parties') : t('النظام', 'System');
}

function Rules() {
  const t = useT();
  const { data, reload } = useData<Rule[]>('/api/notifications/rules');
  const cat = useData<CatalogItem[]>('/api/notifications/catalog');
  const [edit, setEdit] = useState<Partial<Rule> | null>(null);
  const templates: Array<{ name: string; rule: Partial<RuleInput> }> = [
    { name: t('نبهني فقط لمباريات فرقي', 'Only alert me for my teams'), rule: { mode: 'only', categories: ['football'], eventTypes: [], conditions: { favoriteTeams: true } } },
    { name: t('لا تنبهني بالأنمي', 'Never alert me about anime'), rule: { mode: 'never', categories: ['cinema'], eventTypes: [], conditions: { kinds: ['anime'] } } },
    { name: t('نبهني دائمًا عندما يجتمع 3 أصدقاء', 'Always alert when 3 friends gather'), rule: { mode: 'always', categories: [], eventTypes: ['social.friends_gathered'], conditions: { minCount: 3 }, priority: 'high' } },
  ];
  return (
    <>
      <p className="sub small">{t('القواعد تُطبّق بالترتيب: "أبدًا" أولًا ثم "فقط" ثم "دائمًا". قاعدة "دائمًا" تتجاوز ساعات الهدوء إذا كانت أولويتها عالية.', 'Rules apply in order: "never", then "only", then "always". An "always" rule with high priority can pass quiet hours.')}</p>
      <div className="row-flex" style={{ marginBottom: 14 }}>
        <button className="btn primary" onClick={() => setEdit({ name: '', enabled: true, mode: 'only', eventTypes: [], categories: [], conditions: {} })}><Icon name="plus" /> {t('قاعدة جديدة', 'New rule')}</button>
        {templates.map((tp) => <button key={tp.name} className="btn sm" onClick={() => setEdit({ name: tp.name, enabled: true, eventTypes: [], categories: [], conditions: {}, ...tp.rule })}>{tp.name}</button>)}
      </div>
      {data?.length === 0 && <div className="empty">{t('لا توجد قواعد بعد.', 'No rules yet.')}</div>}
      <div className="grid" style={{ gap: 8 }}>
        {data?.map((r) => (
          <div key={r.id} className="card row-flex">
            <Switch checked={r.enabled} onChange={async (v) => { const { id, ...rest } = r; await put(`/api/notifications/rules/${id}`, { ...rest, enabled: v }); reload(); }} label={r.name} />
            <div style={{ flex: 1 }}>
              <b>{r.name}</b>
              <div className="tiny dim">{r.mode} · {[...r.categories.map((c) => categoryLabel(c, t)), ...r.eventTypes].join('، ') || t('كل الأحداث', 'all events')}</div>
            </div>
            <button className="btn sm" onClick={() => setEdit(r)}>{t('تعديل', 'Edit')}</button>
            <button className="btn sm icon danger" onClick={async () => { await del(`/api/notifications/rules/${r.id}`); reload(); }} aria-label={t('حذف', 'Delete')}><Icon name="trash" /></button>
          </div>
        ))}
      </div>
      {edit && cat.data && <RuleEditor rule={edit} catalog={cat.data} onClose={() => { setEdit(null); reload(); }} />}
    </>
  );
}

function RuleEditor({ rule, catalog, onClose }: { rule: Partial<Rule>; catalog: CatalogItem[]; onClose: () => void }) {
  const t = useT();
  const [r, setR] = useState<Partial<Rule>>(rule);
  const save = async () => {
    try {
      const { id, ...body } = r as Rule;
      if (id) await put(`/api/notifications/rules/${id}`, body);
      else await post('/api/notifications/rules', body);
      toast(t('تم حفظ القاعدة', 'Rule saved'), 'ok');
      onClose();
    } catch (e) {
      toast((e as Error).message, 'error');
    }
  };
  const toggleIn = <K extends 'eventTypes' | 'categories'>(k: K, v: string) => {
    const cur = (r[k] ?? []) as string[];
    setR({ ...r, [k]: cur.includes(v) ? cur.filter((x) => x !== v) : [...cur, v] });
  };
  return (
    <Modal title={r.id ? t('تعديل قاعدة', 'Edit rule') : t('قاعدة جديدة', 'New rule')} onClose={onClose} actions={<button className="btn primary" disabled={!r.name?.trim()} onClick={() => void save()}>{t('حفظ', 'Save')}</button>}>
      <div className="field">
        <label className="label">{t('الاسم', 'Name')}</label>
        <input className="input" value={r.name ?? ''} maxLength={80} onChange={(e) => setR({ ...r, name: e.target.value })} />
      </div>
      <div className="field">
        <label className="label">{t('النوع', 'Mode')}</label>
        <div className="chips">
          {(['only', 'always', 'never'] as const).map((m) => <button key={m} className={`chip ${r.mode === m ? 'on' : ''}`} onClick={() => setR({ ...r, mode: m })}>{m === 'only' ? t('فقط عند', 'Only when') : m === 'always' ? t('دائمًا عند', 'Always when') : t('أبدًا عند', 'Never when')}</button>)}
        </div>
      </div>
      <div className="field">
        <label className="label">{t('الفئات', 'Categories')}</label>
        <div className="chips">{CATEGORIES.map((c) => <button key={c} className={`chip ${r.categories?.includes(c) ? 'on' : ''}`} onClick={() => toggleIn('categories', c)}>{CAT_ICON[c]} {categoryLabel(c, t)}</button>)}</div>
      </div>
      <div className="field">
        <label className="label">{t('أحداث محددة (اختياري)', 'Specific events (optional)')}</label>
        <div className="chips" style={{ maxHeight: 160, overflow: 'auto' }}>{catalog.filter((e) => !e.mandatory).map((e) => <button key={e.id} className={`chip ${r.eventTypes?.includes(e.id) ? 'on' : ''}`} style={{ height: 28, fontSize: 12 }} onClick={() => toggleIn('eventTypes', e.id)}>{t.l(e.label)}</button>)}</div>
      </div>
      <Setting title={t('فقط فرقي المفضلة', 'Only my favourite teams')}>
        <Switch checked={!!r.conditions?.favoriteTeams} onChange={(v) => setR({ ...r, conditions: { ...r.conditions, favoriteTeams: v || undefined } })} label="fav" />
      </Setting>
      <Setting title={t('حد أدنى لعدد الأصدقاء', 'Minimum friends count')}>
        <input className="input" type="number" min={1} max={100} style={{ width: 80 }} value={r.conditions?.minCount ?? ''} onChange={(e) => setR({ ...r, conditions: { ...r.conditions, minCount: e.target.value ? Number(e.target.value) : undefined } })} />
      </Setting>
      <Setting title={t('الأولوية', 'Priority')}>
        <select className="select" style={{ width: 'auto' }} value={r.priority ?? ''} onChange={(e) => setR({ ...r, priority: (e.target.value || undefined) as Rule['priority'] })}>
          <option value="">{t('افتراضي', 'Default')}</option>
          <option value="low">{t('منخفضة', 'Low')}</option>
          <option value="normal">{t('عادية', 'Normal')}</option>
          <option value="high">{t('عالية', 'High')}</option>
        </select>
      </Setting>
    </Modal>
  );
}

function History() {
  const t = useT();
  const { prefs } = useSession();
  const { data, reload } = useData<Notif[]>('/api/notifications/history');
  const statusLabel = (n: Notif) => {
    const map: Record<string, [string, string]> = { sent: ['أُرسل', 'Sent'], partial: ['جزئي', 'Partial'], failed: ['فشل', 'Failed'], suppressed: ['لم يُرسل', 'Not sent'], deferred: ['مؤجل', 'Deferred'], digest: ['في الملخص', 'In digest'], digested: ['ضمن ملخص', 'Digested'], pending: ['قيد الإرسال', 'Pending'] };
    return t(...(map[n.status] ?? [n.status, n.status]));
  };
  return (
    <>
      <div className="row-flex" style={{ marginBottom: 14 }}>
        <p className="sub small" style={{ margin: 0 }}>{t('لماذا وصلك (أو لم يصلك) كل إشعار.', 'Why each notification was (or was not) delivered.')}</p>
        <span className="spacer" />
        <button className="btn sm danger" onClick={async () => { await del('/api/notifications/history'); reload(); }}><Icon name="trash" /> {t('حذف السجل', 'Delete history')}</button>
      </div>
      <div className="table-wrap card" style={{ padding: 0 }}>
        <table className="table">
          <thead><tr><th>{t('الوقت', 'Time')}</th><th>{t('الإشعار', 'Notification')}</th><th>{t('الحالة', 'Status')}</th><th>{t('السبب', 'Reason')}</th><th>{t('القنوات', 'Channels')}</th></tr></thead>
          <tbody>
            {data?.map((n) => (
              <tr key={n.id}>
                <td className="small" style={{ whiteSpace: 'nowrap' }}>{fmtTime(n.createdAt, t.locale, prefs?.timezone ?? 'Asia/Riyadh', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}</td>
                <td><b className="small">{n.title}</b></td>
                <td><span className={`pill ${n.status === 'sent' ? 'green' : n.status === 'failed' ? 'red' : n.status === 'suppressed' ? '' : 'amber'}`}>{statusLabel(n)}</span></td>
                <td className="tiny dim">{n.reason ?? '—'}</td>
                <td className="tiny">{Object.entries(n.deliveries ?? {}).map(([c, d]) => `${d.ok ? '✓' : '✗'} ${c}`).join(' · ') || n.channels.join(', ')}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {data?.length === 0 && <div className="empty">{t('لا يوجد سجل.', 'No history.')}</div>}
      </div>
      <p className="hint"><Link to="/notifications/settings">{t('تعديل الإعدادات', 'Edit settings')}</Link></p>
    </>
  );
}
