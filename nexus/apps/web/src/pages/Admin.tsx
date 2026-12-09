/* eslint-disable @typescript-eslint/no-explicit-any */
import { useState } from 'react';
import { can, ROLES, type Role } from '@nexus/shared';
import { del, enc, get, patch, post } from '../lib/api';
import { env } from '../lib/env';
import { fmtDate, fmtTime, relTime, useT } from '../lib/i18n';
import { toast, useData, useSession } from '../lib/store';
import { Avatar, DemoTag, ErrorBox, Icon, Link, Modal, Setting, Switch } from '../components/ui';

export default function AdminPage({ path }: { path: string }) {
  const t = useT();
  const { me } = useSession();
  const role = me!.role;
  const section = path.split('/')[2] ?? 'overview';
  const items: Array<[string, string, boolean]> = [
    ['overview', t('نظرة عامة', 'Overview'), can(role, 'admin.view')],
    ['users', t('المستخدمون والدعوات', 'Users & invites'), can(role, 'users.manage')],
    ['providers', t('المزوّدون والمكتبة', 'Providers & library'), can(role, 'providers.manage')],
    ['notifications', t('الإشعارات والإعلانات', 'Notifications & announcements'), can(role, 'announcements.send')],
    ['discord', t('سيرفر Discord', 'Discord server'), can(role, 'guild.configure')],
    ['infrastructure', t('البنية التحتية', 'Infrastructure'), can(role, 'infra.view')],
    ['security', t('الأمان', 'Security'), can(role, 'security.view')],
    ['backups', t('النسخ الاحتياطي', 'Backups'), can(role, 'backups.manage')],
  ];
  if (!can(role, 'admin.view')) return <div className="notice err">{t('غير مصرّح', 'Not authorised')}</div>;
  return (
    <div className="admin-layout">
      <nav className="admin-nav">
        {items.filter((i) => i[2]).map(([k, l]) => (
          <Link key={k} to={k === 'overview' ? '/admin' : `/admin/${k}`} className={`nav-link ${section === k ? 'active' : ''}`}>{l}</Link>
        ))}
      </nav>
      <div style={{ minWidth: 0 }}>
        <div className="notice" style={{ marginBottom: 16 }}>🔒 {t('لوحة الإدارة لا تعرض سجل المشاهدة أو التقدم أو المكتبة الشخصية لأي مستخدم — بالتصميم.', 'The admin dashboard never shows anyone’s watch history, progress or personal library — by design.')}</div>
        {section === 'overview' && <Overview />}
        {section === 'users' && <Users />}
        {section === 'providers' && <Providers />}
        {section === 'notifications' && <Announcements />}
        {section === 'discord' && <DiscordServer />}
        {section === 'infrastructure' && <Infra />}
        {section === 'security' && <Security />}
        {section === 'backups' && <Backups />}
      </div>
    </div>
  );
}

function stateDot(s: string) {
  return <span className={`status-dot ${s === 'ok' || s === 'closed' ? 'ok' : s === 'degraded' || s === 'half-open' ? 'warn' : s === 'down' || s === 'open' ? 'down' : 'off'}`} />;
}

function Overview() {
  const t = useT();
  const { data, error, reload } = useData<any>('/api/admin/overview');
  if (error) return <ErrorBox error={error} retry={reload} />;
  if (!data) return <div className="skeleton" style={{ height: 200 }} />;
  return (
    <>
      <h1 className="h1">{t('نظرة عامة', 'Overview')}</h1>
      <div className="grid cols-4" style={{ marginBottom: 16 }}>
        <div className="card stat"><b>{data.users}</b><span>{t('المستخدمون', 'Users')}</span></div>
        <div className="card stat"><b>{data.activeUsers24h}</b><span>{t('نشط خلال 24 ساعة', 'Active (24h)')}</span></div>
        <div className="card stat"><b>{data.onlineNow}</b><span>{t('متصل الآن', 'Online now')}</span></div>
        <div className="card stat"><b>{data.activeParties}</b><span>{t('جلسات نشطة', 'Active parties')}</span></div>
        <div className="card stat"><b style={{ color: data.pendingUsers ? 'var(--amber)' : undefined }}>{data.pendingUsers}</b><span>{t('بانتظار الموافقة', 'Pending approval')}</span></div>
        <div className="card stat"><b>{data.parties24h}</b><span>{t('جلسات خلال 24 ساعة', 'Parties (24h)')}</span></div>
      </div>
      <div className="grid cols-2">
        <div className="card">
          <h3>Discord</h3>
          <Setting title={t('البوت', 'Bot')} desc={data.bot.lastError ?? (data.bot.latencyMs ? `${data.bot.latencyMs} ms · ${data.bot.guilds} ${t('سيرفر', 'servers')}` : '')}>{stateDot(!data.bot.enabled ? 'off' : data.bot.connected ? 'ok' : 'down')}</Setting>
          <Setting title={t('النشاط (Activity)', 'Activity')} desc={data.activity.clientId ?? t('DISCORD_CLIENT_ID غير مضبوط', 'DISCORD_CLIENT_ID not set')}>{stateDot(data.activity.configured ? 'ok' : 'off')}</Setting>
        </div>
        <div className="card">
          <h3>{t('المزوّدون', 'Providers')}</h3>
          {data.providers.map((p: any) => <Setting key={p.id} title={p.name} desc={p.kind}>{p.demo && <DemoTag />}{stateDot(p.state)}<span className="tiny">{p.state}</span></Setting>)}
        </div>
      </div>
    </>
  );
}

function Users() {
  const t = useT();
  const { me } = useSession();
  const [status, setStatus] = useState('');
  const users = useData<any[]>(`/api/admin/users${status ? `?status=${status}` : ''}`);
  const allow = useData<any[]>('/api/admin/allowlist');
  const invites = useData<any[]>('/api/admin/invites');
  const [discordId, setDiscordId] = useState('');
  const update = async (id: string, body: { status?: string; role?: Role }) => {
    try {
      await patch(`/api/admin/users/${id}`, body);
      users.reload();
    } catch (e) {
      toast((e as Error).message, 'error');
    }
  };
  return (
    <>
      <h1 className="h1">{t('المستخدمون والدعوات', 'Users & invites')}</h1>
      <div className="tabs">
        {[['', t('الكل', 'All')], ['pending', t('بانتظار الموافقة', 'Pending')], ['active', t('نشط', 'Active')], ['disabled', t('موقوف', 'Disabled')]].map(([k, l]) => <button key={k} className={`tab ${status === k ? 'active' : ''}`} onClick={() => setStatus(k!)}>{l}</button>)}
      </div>
      <div className="card table-wrap" style={{ padding: 0, marginBottom: 16 }}>
        <table className="table">
          <thead><tr><th>{t('المستخدم', 'User')}</th><th>{t('الدور', 'Role')}</th><th>{t('الحالة', 'Status')}</th><th>{t('آخر ظهور', 'Last seen')}</th><th /></tr></thead>
          <tbody>
            {users.data?.map((u) => (
              <tr key={u.id}>
                <td><span className="row-flex" style={{ flexWrap: 'nowrap' }}><Avatar name={u.displayName} url={u.avatarUrl} size="sm" /><span><b>{u.displayName}</b> {u.isDemo && <DemoTag />}<div className="tiny dim" dir="ltr">{u.discordId}</div></span></span></td>
                <td>
                  <select className="select" style={{ width: 'auto', height: 32 }} value={u.role} disabled={u.id === me!.id} onChange={(e) => void update(u.id, { role: e.target.value as Role })}>
                    {ROLES.map((r) => <option key={r} value={r}>{r}</option>)}
                  </select>
                </td>
                <td><span className={`pill ${u.status === 'active' ? 'green' : u.status === 'pending' ? 'amber' : 'red'}`}>{u.status}</span></td>
                <td className="small dim">{u.lastSeenAt ? relTime(u.lastSeenAt, t.locale) : '—'}</td>
                <td>
                  {u.id !== me!.id && (u.status === 'active' ? <button className="btn sm danger" onClick={() => void update(u.id, { status: 'disabled' })}>{t('إيقاف', 'Disable')}</button> : <button className="btn sm green" onClick={() => void update(u.id, { status: 'active' })}>{t('تفعيل', 'Approve')}</button>)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="grid cols-2">
        <div className="card">
          <h3>{t('قائمة المسموح لهم', 'Allowlist')}</h3>
          <p className="hint" style={{ marginTop: 0 }}>{t('معرّف Discord الرقمي (فعّل وضع المطوّر في Discord ← انقر بالزر الأيمن على المستخدم ← نسخ المعرّف).', 'Numeric Discord user ID (enable Developer Mode in Discord → right-click user → Copy ID).')}</p>
          <div className="row-flex" style={{ flexWrap: 'nowrap', marginBottom: 10 }}>
            <input className="input" dir="ltr" value={discordId} onChange={(e) => setDiscordId(e.target.value.replace(/\D/g, ''))} placeholder="123456789012345678" />
            <button className="btn" disabled={discordId.length < 15} onClick={async () => { try { await post('/api/admin/allowlist', { discordId }); setDiscordId(''); allow.reload(); } catch (e) { toast((e as Error).message, 'error'); } }}>{t('إضافة', 'Add')}</button>
          </div>
          {allow.data?.map((a) => <Setting key={a.discordId} title={a.discordId} desc={a.note ?? ''}><button className="btn sm icon ghost" onClick={async () => { await del(`/api/admin/allowlist/${a.discordId}`); allow.reload(); }}><Icon name="x" /></button></Setting>)}
        </div>
        <div className="card">
          <h3>{t('روابط الدعوة', 'Invite links')}</h3>
          <button className="btn sm primary" onClick={async () => { await post('/api/admin/invites', { maxUses: 1, expiresInHours: 72 }); invites.reload(); }}><Icon name="plus" /> {t('رابط جديد (استخدام واحد، 72 ساعة)', 'New link (1 use, 72h)')}</button>
          {invites.data?.map((i) => {
            const link = `${location.origin}/?invite=${i.code}`;
            return (
              <Setting key={i.code} title={i.code} desc={`${i.uses}/${i.maxUses} · ${t('ينتهي', 'expires')} ${relTime(i.expiresAt, t.locale)}`}>
                <button className="btn sm" onClick={() => void navigator.clipboard?.writeText(link).then(() => toast(t('تم النسخ', 'Copied'), 'ok'))}>{t('نسخ', 'Copy')}</button>
                <button className="btn sm icon ghost" onClick={async () => { await del(`/api/admin/invites/${i.code}`); invites.reload(); }}><Icon name="x" /></button>
              </Setting>
            );
          })}
        </div>
      </div>
    </>
  );
}

function Providers() {
  const t = useT();
  const { data, reload } = useData<{ providers: any[] }>('/api/admin/providers');
  const media = useData<any[]>('/api/admin/media');
  const [add, setAdd] = useState(false);
  const run = async (fn: () => Promise<unknown>, ok: string) => {
    try {
      await fn();
      toast(ok, 'ok');
      reload();
    } catch (e) {
      toast((e as Error).message, 'error');
    }
  };
  return (
    <>
      <div className="row-flex" style={{ marginBottom: 12 }}>
        <h1 className="h1" style={{ margin: 0 }}>{t('المزوّدون', 'Providers')}</h1>
        <span className="spacer" />
        <button className="btn sm" onClick={() => void run(() => post('/api/admin/cache/purge', {}), t('تم مسح الذاكرة المؤقتة', 'Cache purged'))}>{t('مسح الكاش', 'Purge cache')}</button>
      </div>
      <div className="grid" style={{ gap: 10 }}>
        {data?.providers.map((p) => (
          <div key={p.id} className="card">
            <div className="row-flex">
              {stateDot(p.state)}
              <b>{p.name}</b>
              {p.demo && <DemoTag />}
              {p.personal && <span className="pill cyan">{t('شخصي لكل مستخدم', 'Per-user')}</span>}
              <span className="pill">{p.kind}</span>
              <span className="spacer" />
              <span className="tiny dim">{t('الدائرة', 'Circuit')}: {p.circuit} · {p.requests} req</span>
              <button className="btn sm" disabled={!p.configured} onClick={() => void run(() => post(`/api/admin/providers/${p.id}/test`, {}), t('الاختبار نجح', 'Test passed'))}>{t('اختبار', 'Test')}</button>
              <Switch checked={p.enabled} onChange={(v) => void run(() => patch(`/api/admin/providers/${p.id}`, { enabled: v }), t('تم الحفظ', 'Saved'))} label={p.name} />
            </div>
            <p className="small muted" style={{ margin: '8px 0 0' }}>{t.l(p.description)}</p>
            {!p.configured && p.requiresKey && <p className="tiny" style={{ color: 'var(--amber)' }}>{t('يحتاج مفتاح API في ملف .env', 'Needs an API key in .env')}</p>}
            {p.lastError && <p className="tiny" style={{ color: '#ff8fa3' }}>{p.lastError}</p>}
            {p.attribution && <p className="tiny dim">{p.attribution}</p>}
          </div>
        ))}
      </div>
      <div className="row-flex" style={{ margin: '28px 0 12px' }}>
        <h2 className="h2">{t('المكتبة الشخصية (ملفات الخادم)', 'Personal library (server files)')}</h2>
        <span className="spacer" />
        <button className="btn sm primary" onClick={() => setAdd(true)}><Icon name="plus" /> {t('ربط ملف', 'Link a file')}</button>
      </div>
      <p className="hint">{t('ملفات تملك حق عرضها وموضوعة داخل مجلد MEDIA_DIR على الخادم.', 'Files you have the rights to show, placed inside MEDIA_DIR on the server.')}</p>
      <div className="card table-wrap" style={{ padding: 0 }}>
        <table className="table">
          <thead><tr><th>{t('العمل', 'Title')}</th><th>{t('الملف', 'File')}</th><th>{t('الترخيص', 'License')}</th><th /></tr></thead>
          <tbody>{media.data?.map((m) => <tr key={m.id}><td>{m.titleId}{m.episode ? ` S${m.season}E${m.episode}` : ''}</td><td dir="ltr" className="small">{m.path}</td><td className="small">{m.license}</td><td><button className="btn sm icon ghost" onClick={async () => { await del(`/api/admin/media/${m.id}`); media.reload(); }}><Icon name="trash" /></button></td></tr>)}</tbody>
        </table>
      </div>
      {add && <AddMedia onClose={() => { setAdd(false); media.reload(); }} />}
    </>
  );
}

function AddMedia({ onClose }: { onClose: () => void }) {
  const t = useT();
  const [f, setF] = useState({ titleId: '', season: 0, episode: 0, path: '', license: '' });
  return (
    <Modal title={t('ربط ملف من المكتبة', 'Link a library file')} onClose={onClose} actions={<button className="btn primary" onClick={async () => { try { await post('/api/admin/media', f); onClose(); } catch (e) { toast((e as Error).message, 'error'); } }}>{t('حفظ', 'Save')}</button>}>
      {(['titleId', 'path', 'license'] as const).map((k) => (
        <div className="field" key={k}>
          <label className="label">{k === 'titleId' ? t('معرّف العمل (مثل tmdb:movie:123)', 'Title id (e.g. tmdb:movie:123)') : k === 'path' ? t('المسار داخل MEDIA_DIR', 'Path inside MEDIA_DIR') : t('الترخيص / حق العرض', 'License / right to show')}</label>
          <input className="input" dir="ltr" value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} />
        </div>
      ))}
      <div className="row-flex">
        <input className="input" type="number" min={0} style={{ width: 100 }} value={f.season} onChange={(e) => setF({ ...f, season: Number(e.target.value) })} aria-label="season" />
        <input className="input" type="number" min={0} style={{ width: 100 }} value={f.episode} onChange={(e) => setF({ ...f, episode: Number(e.target.value) })} aria-label="episode" />
      </div>
    </Modal>
  );
}

function Announcements() {
  const t = useT();
  const { me } = useSession();
  const { data, reload } = useData<any>('/api/admin/notifications');
  const [b, setB] = useState({ type: 'system.announcement', titleAr: '', titleEn: '', bodyAr: '', bodyEn: '' });
  const [ann, setAnn] = useState<any>({ guildId: env.guildId ?? '', channelKind: 'parties', kind: 'manual', title: '', body: '', mentionRole: false, mentionEveryone: false, confirmEveryone: false });
  const [preview, setPreview] = useState<any>(null);
  const canEveryone = can(me!.role, 'announcements.everyone');
  return (
    <>
      <h1 className="h1">{t('الإشعارات والإعلانات', 'Notifications & announcements')}</h1>
      {data && (
        <div className="grid cols-4" style={{ marginBottom: 16 }}>
          <div className="card stat"><b>{data.stats.events24h}</b><span>{t('أحداث (24 ساعة)', 'Events (24h)')}</span></div>
          {Object.entries(data.stats.last24h ?? {}).map(([k, v]) => <div key={k} className="card stat"><b>{v as number}</b><span>{k}</span></div>)}
        </div>
      )}
      <p className="hint">{t('الإحصائيات مجمّعة ولا تتضمن هوية المستخدمين أو محتوى إشعاراتهم.', 'Stats are aggregated and contain no user identities or notification contents.')}</p>
      <div className="grid cols-2" style={{ alignItems: 'start' }}>
        <div className="card">
          <h3>{t('إشعار داخل المنصة للجميع', 'In-app broadcast')}</h3>
          <select className="select" value={b.type} onChange={(e) => setB({ ...b, type: e.target.value })} style={{ marginBottom: 10 }}>
            <option value="system.announcement">{t('إعلان', 'Announcement')}</option>
            <option value="system.maintenance">{t('صيانة', 'Maintenance')}</option>
            <option value="system.feature">{t('ميزة جديدة', 'New feature')}</option>
            <option value="system.update">{t('تحديث', 'Update')}</option>
          </select>
          <input className="input" placeholder="العنوان بالعربية" value={b.titleAr} onChange={(e) => setB({ ...b, titleAr: e.target.value })} style={{ marginBottom: 8 }} />
          <input className="input" dir="ltr" placeholder="Title in English" value={b.titleEn} onChange={(e) => setB({ ...b, titleEn: e.target.value })} style={{ marginBottom: 8 }} />
          <textarea className="textarea" placeholder="النص" value={b.bodyAr} onChange={(e) => setB({ ...b, bodyAr: e.target.value })} style={{ marginBottom: 8 }} />
          <textarea className="textarea" dir="ltr" placeholder="Body" value={b.bodyEn} onChange={(e) => setB({ ...b, bodyEn: e.target.value })} />
          <button className="btn primary" style={{ marginTop: 10 }} disabled={!b.titleAr || !b.titleEn} onClick={async () => { try { const r = await post<{ created: number }>('/api/admin/broadcast', b); toast(`${t('أُرسل إلى', 'Sent to')} ${r.created}`, 'ok'); reload(); } catch (e) { toast((e as Error).message, 'error'); } }}>{t('إرسال', 'Send')}</button>
          <p className="hint">{t('يخضع لإعدادات كل مستخدم (ساعات الهدوء، الكتم…).', 'Respects each user’s settings (quiet hours, mute…).')}</p>
        </div>
        <div className="card">
          <h3>{t('إعلان في قناة Discord', 'Discord channel announcement')}</h3>
          <input className="input" dir="ltr" placeholder="Guild ID" value={ann.guildId} onChange={(e) => setAnn({ ...ann, guildId: e.target.value.replace(/\D/g, '') })} style={{ marginBottom: 8 }} />
          <select className="select" value={ann.channelKind} onChange={(e) => setAnn({ ...ann, channelKind: e.target.value })} style={{ marginBottom: 8 }}>
            <option value="movies">{t('قناة الأفلام', 'Movies channel')}</option>
            <option value="sports">{t('قناة الرياضة', 'Sports channel')}</option>
            <option value="parties">{t('قناة الجلسات', 'Parties channel')}</option>
          </select>
          <input className="input" placeholder={t('العنوان', 'Title')} value={ann.title} onChange={(e) => setAnn({ ...ann, title: e.target.value })} style={{ marginBottom: 8 }} />
          <textarea className="textarea" placeholder={t('النص', 'Body')} value={ann.body} onChange={(e) => setAnn({ ...ann, body: e.target.value })} />
          <Setting title={t('منشن رتبة الاشتراك', 'Mention subscription role')} desc={t('فقط من اشترك بنفسه', 'Only people who opted in')}><Switch checked={ann.mentionRole} onChange={(v) => setAnn({ ...ann, mentionRole: v })} label="role" /></Setting>
          {canEveryone && (
            <Setting title="@everyone" desc={t('معطّل افتراضيًا. يحتاج تفعيله في إعدادات السيرفر + تأكيد + حد يومي.', 'Off by default. Needs server setting + confirmation + daily limit.')}>
              <Switch checked={ann.mentionEveryone} onChange={(v) => setAnn({ ...ann, mentionEveryone: v, confirmEveryone: false })} label="everyone" />
            </Setting>
          )}
          {ann.mentionEveryone && (
            <label className="row-flex small notice warn" style={{ flexWrap: 'nowrap' }}>
              <input type="checkbox" checked={ann.confirmEveryone} onChange={(e) => setAnn({ ...ann, confirmEveryone: e.target.checked })} />
              {t('أؤكد أنني أريد تنبيه كل أعضاء السيرفر.', 'I confirm I want to ping every member of the server.')}
            </label>
          )}
          <div className="row-flex" style={{ marginTop: 10 }}>
            <button className="btn" disabled={!ann.guildId || !ann.title} onClick={async () => { try { setPreview(await post('/api/admin/announcements/preview', ann)); } catch (e) { toast((e as Error).message, 'error'); } }}>{t('معاينة', 'Preview')}</button>
            <button className="btn primary" disabled={!ann.guildId || !ann.title || (ann.mentionEveryone && !ann.confirmEveryone)} onClick={async () => { try { await post('/api/admin/announcements', ann); toast(t('تم الإرسال', 'Sent'), 'ok'); reload(); } catch (e) { toast((e as Error).message, 'error'); } }}>{t('إرسال', 'Send')}</button>
          </div>
          {preview && <pre className="card tiny" style={{ marginTop: 10, whiteSpace: 'pre-wrap', direction: 'ltr' }}>{JSON.stringify(preview, null, 2)}</pre>}
        </div>
      </div>
      {data?.announcements?.length > 0 && (
        <div className="card table-wrap" style={{ marginTop: 16, padding: 0 }}>
          <table className="table">
            <thead><tr><th>{t('العنوان', 'Title')}</th><th>{t('الحالة', 'Status')}</th><th>{t('التاريخ', 'Date')}</th><th /></tr></thead>
            <tbody>{data.announcements.map((a: any) => <tr key={a.id}><td>{a.title}</td><td><span className="pill">{a.status}</span></td><td className="small dim">{relTime(a.createdAt, t.locale)}</td><td>{a.status === 'scheduled' && <button className="btn sm" onClick={async () => { await del(`/api/admin/announcements/${a.id}`); reload(); }}>{t('إلغاء', 'Cancel')}</button>}</td></tr>)}</tbody>
          </table>
        </div>
      )}
    </>
  );
}

function DiscordServer() {
  const t = useT();
  const { data: notif } = useData<any>('/api/admin/notifications');
  const [guildId, setGuildId] = useState(env.guildId ?? '');
  const g = useData<any>(guildId.length >= 15 ? `/api/admin/guilds/${guildId}` : null);
  const cfg = g.data?.config;
  const save = async (p: any) => {
    try {
      await patch(`/api/admin/guilds/${guildId}`, { ...cfg, ...p });
      g.reload();
      toast(t('تم الحفظ', 'Saved'), 'ok');
    } catch (e) {
      toast((e as Error).message, 'error');
    }
  };
  const guilds: Array<{ id: string; name: string }> = notif?.guilds ?? [];
  return (
    <>
      <h1 className="h1">{t('سيرفر Discord', 'Discord server')}</h1>
      <p className="sub small">{t('NEXUS+ لا يحتاج صلاحية Administrator ولا ملكية السيرفر، ولا يعدّل أي رتبة أو قناة موجودة. كل الميزات هنا اختيارية.', 'NEXUS+ needs neither Administrator nor server ownership, and never edits existing roles or channels. Everything here is optional.')}</p>
      <div className="row-flex" style={{ marginBottom: 16 }}>
        {guilds.length > 0 ? (
          <select className="select" style={{ width: 'auto' }} value={guildId} onChange={(e) => setGuildId(e.target.value)}>
            <option value="">{t('اختر سيرفرًا', 'Choose a server')}</option>
            {guilds.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
          </select>
        ) : (
          <input className="input" dir="ltr" style={{ maxWidth: 300 }} placeholder="Guild ID" value={guildId} onChange={(e) => setGuildId(e.target.value.replace(/\D/g, ''))} />
        )}
      </div>
      {g.error && <ErrorBox error={g.error} />}
      {g.data && (
        <div className="grid cols-2" style={{ alignItems: 'start' }}>
          <div className="card">
            <h3>{t('التشخيص', 'Diagnostics')}</h3>
            {g.data.checks.map((c: any) => (
              <Setting key={c.key} title={`${c.state === 'available' ? '🟢' : c.state === 'limited' ? '🟡' : '🔴'} ${t.l(c.label)}`} desc={t.l(c.detail)}><span /></Setting>
            ))}
          </div>
          <div className="card">
            <h3>{t('القنوات', 'Channels')}</h3>
            {(['movies', 'sports', 'parties'] as const).map((k) => (
              <Setting key={k} title={k === 'movies' ? t('الأفلام', 'Movies') : k === 'sports' ? t('الرياضة', 'Sports') : t('الجلسات', 'Parties')}>
                <select className="select" style={{ width: 180 }} value={cfg.channels[k] ?? ''} onChange={(e) => void save({ channels: { ...cfg.channels, [k]: e.target.value || null } })}>
                  <option value="">—</option>
                  {g.data.channels.filter((c: any) => c.type === 'GuildText' || c.type === 'GuildAnnouncement').map((c: any) => <option key={c.id} value={c.id}>#{c.name}</option>)}
                </select>
              </Setting>
            ))}
            <Setting title={t('تصنيف الرومات الصوتية المؤقتة', 'Temporary voice category')}>
              <select className="select" style={{ width: 180 }} value={cfg.tempVoiceCategoryId ?? ''} onChange={(e) => void save({ tempVoiceCategoryId: e.target.value || null })}>
                <option value="">—</option>
                {g.data.channels.filter((c: any) => c.type === 'GuildCategory').map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </Setting>
            <h3 style={{ marginTop: 16 }}>{t('رتب الاشتراك (اختيارية)', 'Subscription roles (optional)')}</h3>
            {(['movies', 'sports', 'parties'] as const).map((k) => (
              <Setting key={k} title={k} desc={cfg.subscriptionRoles[k] ? `ID ${cfg.subscriptionRoles[k]}` : t('غير منشأة', 'Not created')}>
                {!cfg.subscriptionRoles[k] && <button className="btn sm" onClick={async () => { if (!confirm(t('إنشاء رتبة جديدة بدون أي صلاحيات؟', 'Create a new role with zero permissions?'))) return; try { await post(`/api/admin/guilds/${guildId}/roles`, { kind: k, confirm: true }); g.reload(); } catch (e) { toast((e as Error).message, 'error'); } }}>{t('إنشاء', 'Create')}</button>}
              </Setting>
            ))}
            <h3 style={{ marginTop: 16 }}>@everyone</h3>
            <Setting title={t('السماح بـ @everyone', 'Allow @everyone')} desc={t('لا يُرسل تلقائيًا أبدًا', 'Never sent automatically')}><Switch checked={cfg.allowEveryone} onChange={(v) => void save({ allowEveryone: v })} label="everyone" /></Setting>
            <Setting title={t('الحد اليومي', 'Daily limit')}><input className="input" type="number" min={0} max={3} style={{ width: 70 }} value={cfg.everyoneDailyLimit} onChange={(e) => void save({ everyoneDailyLimit: Number(e.target.value) })} /></Setting>
            <Setting title={t('رادار الروم الصوتي', 'Voice radar')}><Switch checked={cfg.voiceRadar} onChange={(v) => void save({ voiceRadar: v })} label="radar" /></Setting>
          </div>
        </div>
      )}
    </>
  );
}

function Infra() {
  const t = useT();
  const { data, reload } = useData<any>('/api/admin/infrastructure');
  if (!data) return <div className="skeleton" style={{ height: 300 }} />;
  const m = data.metrics;
  const hist: any[] = data.history ?? [];
  const maxCpu = Math.max(100, ...hist.map((h) => h.cpu));
  return (
    <>
      <div className="row-flex" style={{ marginBottom: 12 }}>
        <h1 className="h1" style={{ margin: 0 }}>{t('البنية التحتية', 'Infrastructure')}</h1>
        <span className="pill">{data.mode}</span>
        <span className={`pill ${m.level === 'normal' ? 'green' : m.level === 'elevated' ? 'amber' : 'red'}`}>{m.level}</span>
        <span className="spacer" />
        <button className="btn sm" onClick={reload}>{t('تحديث', 'Refresh')}</button>
      </div>
      <div className="grid cols-4" style={{ marginBottom: 16 }}>
        <div className="card stat"><b>{m.cpu.percent}%</b><span>CPU · {m.cpu.cores} cores</span></div>
        <div className="card stat"><b>{m.memory.rssMb} MB</b><span>RAM · {m.memory.systemUsedPercent}% {t('للنظام', 'system')}</span></div>
        <div className="card stat"><b>{m.disk?.usedPercent ?? '—'}%</b><span>{t('القرص', 'Disk')} · {m.disk?.freeGb} GB {t('متاح', 'free')}</span></div>
        <div className="card stat"><b>{Math.round(m.eventLoopLagMs)} ms</b><span>{t('تأخر حلقة الأحداث', 'Event-loop lag')}</span></div>
        <div className="card stat"><b>{data.db.sizeMb} MB</b><span>{t('قاعدة البيانات', 'Database')} · {data.db.connections} conn</span></div>
        <div className="card stat"><b>{data.websockets}</b><span>WebSockets</span></div>
      </div>
      <div className="card" style={{ marginBottom: 16 }}>
        <h3>CPU</h3>
        <div className="bar-chart">{hist.slice(-60).map((h, i) => <i key={i} style={{ height: `${(h.cpu / maxCpu) * 100}%` }} title={`${h.cpu}%`} />)}</div>
      </div>
      <div className="card table-wrap" style={{ padding: 0, marginBottom: 16 }}>
        <table className="table">
          <thead><tr><th>{t('المهمة', 'Task')}</th><th>{t('الأولوية', 'Priority')}</th><th>{t('آخر تشغيل', 'Last run')}</th><th>{t('الحالة', 'Status')}</th><th /></tr></thead>
          <tbody>
            {data.scheduler.map((s: any) => (
              <tr key={s.name}>
                <td dir="ltr" className="small">{s.name}</td>
                <td><span className={`pill ${s.priority === 'core' ? 'violet' : ''}`}>{s.priority}</span></td>
                <td className="small dim">{s.lastRunAt ? relTime(s.lastRunAt, t.locale) : '—'}</td>
                <td className="small">{s.lastError ? <span style={{ color: '#ff8fa3' }}>{s.lastError}</span> : s.skipped ? t('متخطاة (ضغط)', 'skipped (load)') : 'ok'}</td>
                <td><button className="btn sm" onClick={async () => { try { await post(`/api/admin/tasks/${enc(s.name)}/run`, {}); reload(); } catch (e) { toast((e as Error).message, 'error'); } }}>{t('تشغيل', 'Run')}</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="hint">{data.bandwidthNote}</p>
    </>
  );
}

function Security() {
  const t = useT();
  const { prefs } = useSession();
  const { data } = useData<any>('/api/admin/security');
  if (!data) return <div className="skeleton" style={{ height: 300 }} />;
  return (
    <>
      <h1 className="h1">{t('الأمان', 'Security')}</h1>
      <div className="grid cols-3" style={{ marginBottom: 16 }}>
        <div className="card stat"><b>{data.logins7d}</b><span>{t('تسجيلات دخول (7 أيام)', 'Logins (7d)')}</span></div>
        <div className="card stat"><b>{data.securityEvents7d}</b><span>{t('أحداث أمنية (7 أيام)', 'Security events (7d)')}</span></div>
        <div className="card stat"><b>{data.activeSessions}</b><span>{t('جلسات نشطة', 'Active sessions')}</span></div>
      </div>
      <div className="grid cols-2" style={{ alignItems: 'start', marginBottom: 16 }}>
        <div className="card">
          <h3>{t('الأسرار المضبوطة', 'Configured secrets')}</h3>
          <p className="hint" style={{ marginTop: 0 }}>{t('تُعرض الحالة فقط، لا القيم.', 'Only presence is shown, never values.')}</p>
          {Object.entries(data.secrets).map(([k, v]) => <Setting key={k} title={k}>{v ? '🟢' : '⚪'}</Setting>)}
        </div>
        <div className="card">
          <h3>{t('نشاط مريب', 'Suspicious activity')}</h3>
          {data.suspicious.length === 0 ? <p className="small muted">{t('لا شيء 👍', 'Nothing 👍')}</p> : data.suspicious.map((s: any, i: number) => <div key={i} className="small">{JSON.stringify(s)}</div>)}
          <p className="hint">{data.rateLimit.global} · auth {data.rateLimit.auth}</p>
        </div>
      </div>
      <div className="card table-wrap" style={{ padding: 0 }}>
        <table className="table">
          <thead><tr><th>{t('الوقت', 'Time')}</th><th>{t('الفئة', 'Category')}</th><th>{t('الإجراء', 'Action')}</th><th>{t('الهدف', 'Target')}</th></tr></thead>
          <tbody>{data.logs.map((l: any) => <tr key={l.id}><td className="small" style={{ whiteSpace: 'nowrap' }}>{fmtDate(l.createdAt, t.locale, prefs?.timezone ?? 'UTC')} {fmtTime(l.createdAt, t.locale, prefs?.timezone ?? 'UTC')}</td><td><span className="pill">{l.category}</span></td><td dir="ltr" className="small">{l.action}</td><td dir="ltr" className="tiny dim">{l.target ?? ''}</td></tr>)}</tbody>
        </table>
      </div>
    </>
  );
}

function Backups() {
  const t = useT();
  const { me } = useSession();
  const { data, reload } = useData<any>('/api/admin/backups');
  const [busy, setBusy] = useState<string | null>(null);
  const act = async (key: string, fn: () => Promise<unknown>, ok: string) => {
    setBusy(key);
    try {
      await fn();
      toast(ok, 'ok');
    } catch (e) {
      toast((e as Error).message, 'error');
    } finally {
      setBusy(null);
      reload();
    }
  };
  if (!data) return <div className="skeleton" style={{ height: 200 }} />;
  return (
    <>
      <div className="row-flex" style={{ marginBottom: 12 }}>
        <h1 className="h1" style={{ margin: 0 }}>{t('النسخ الاحتياطي', 'Backups')}</h1>
        <span className="spacer" />
        <button className="btn primary" disabled={!data.available || !!busy} onClick={() => void act('new', () => post('/api/admin/backups', {}), t('تم إنشاء نسخة', 'Backup created'))}>{busy === 'new' ? '…' : t('نسخة جديدة الآن', 'Back up now')}</button>
      </div>
      {!data.available && <div className="notice warn" style={{ marginBottom: 12 }}>{t('أدوات pg_dump غير متوفرة على هذا الخادم (متوفرة داخل صورة Docker).', 'pg_dump is not available on this server (it is included in the Docker image).')}</div>}
      <p className="sub small">{t(`نسخة تلقائية يوميًا الساعة ${data.scheduleHour}:00 · الاحتفاظ ${data.retentionDays} يومًا · المساحة ${(data.diskBytes / 1e6).toFixed(1)} MB`, `Automatic daily at ${data.scheduleHour}:00 · kept ${data.retentionDays} days · ${(data.diskBytes / 1e6).toFixed(1)} MB used`)}</p>
      <div className="card table-wrap" style={{ padding: 0 }}>
        <table className="table">
          <thead><tr><th>{t('التاريخ', 'Date')}</th><th>{t('النوع', 'Kind')}</th><th>{t('الحجم', 'Size')}</th><th>{t('الحالة', 'Status')}</th><th /></tr></thead>
          <tbody>
            {data.backups.map((b: any) => (
              <tr key={b.id}>
                <td className="small">{relTime(b.createdAt, t.locale)}</td>
                <td><span className="pill">{b.kind}</span></td>
                <td className="small">{b.sizeBytes ? `${(b.sizeBytes / 1e6).toFixed(2)} MB` : '—'}</td>
                <td><span className={`pill ${b.status === 'verified' ? 'green' : b.status === 'ok' ? 'cyan' : b.status === 'running' ? 'amber' : 'red'}`}>{b.status}</span></td>
                <td className="row-flex" style={{ flexWrap: 'nowrap' }}>
                  <button className="btn sm" disabled={!!busy} onClick={() => void act(b.id, () => post(`/api/admin/backups/${b.id}/verify`, {}), t('النسخة سليمة', 'Backup verified'))}>{t('تحقق', 'Verify')}</button>
                  <button className="btn sm" disabled={!!busy} onClick={() => void act(b.id, () => post(`/api/admin/backups/${b.id}/simulate`, {}), t('محاكاة الاستعادة نجحت', 'Restore simulation passed'))}>{t('محاكاة استعادة', 'Test restore')}</button>
                  {me!.role === 'owner' && <a className="btn sm icon" href={`/api/admin/backups/${b.id}/download`} aria-label={t('تنزيل', 'Download')}>⬇</a>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {data.backups.length === 0 && <div className="empty">{t('لا توجد نسخ بعد.', 'No backups yet.')}</div>}
      </div>
      <p className="hint">{t('الاستعادة الفعلية تتم من سطر الأوامر فقط لأسباب أمان — راجع docs/BACKUP_RECOVERY.md.', 'Actual restore is CLI-only for safety — see docs/BACKUP_RECOVERY.md.')}</p>
      <p className="hint"><button className="btn sm ghost" onClick={async () => { const s = await get<unknown>('/api/admin/settings/export'); const u = URL.createObjectURL(new Blob([JSON.stringify(s, null, 2)])); const a = document.createElement('a'); a.href = u; a.download = 'nexus-settings.json'; a.click(); }}>{t('تصدير الإعدادات (بدون أسرار)', 'Export settings (no secrets)')}</button></p>
    </>
  );
}

