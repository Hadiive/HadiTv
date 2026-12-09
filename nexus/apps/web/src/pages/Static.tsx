import { useT } from '../lib/i18n';
import { useData } from '../lib/store';
import { DemoTag, ErrorBox, Link } from '../components/ui';

interface StatusResp {
  server: { level: string; uptimeSec: number };
  bot: { connected: boolean; enabled: boolean };
  activity: { configured: boolean };
  providers: Array<{ id: string; name: string; kind: string; state: string; demo: boolean; description: { ar: string; en: string }; lastCheckAt: string | null }>;
}

export function StatusPage() {
  const t = useT();
  const { data, error, reload } = useData<StatusResp>('/api/status');
  if (error) return <ErrorBox error={error} retry={reload} />;
  if (!data) return <div className="skeleton" style={{ height: 300 }} />;
  const dot = (ok: boolean | 'warn' | 'off') => <span className={`status-dot ${ok === true ? 'ok' : ok === 'warn' ? 'warn' : ok === 'off' ? 'off' : 'down'}`} />;
  const stateText = (s: string) => ({ ok: t('يعمل', 'Operational'), degraded: t('بطيء/متقطع', 'Degraded'), down: t('متوقف', 'Down'), unconfigured: t('غير مُعد', 'Not configured'), disabled: t('معطّل', 'Disabled') })[s] ?? s;
  return (
    <>
      <h1 className="h1">{t('حالة الخدمة', 'System status')}</h1>
      <div className="grid cols-3" style={{ marginBottom: 16 }}>
        <div className="card stat"><span>{t('الخادم', 'Server')}</span><b>{dot(data.server.level === 'normal' ? true : data.server.level === 'elevated' ? 'warn' : false)}{data.server.level === 'normal' ? t('طبيعي', 'Normal') : data.server.level === 'elevated' ? t('ضغط مرتفع', 'Elevated') : t('ضغط حرج', 'Critical')}</b></div>
        <div className="card stat"><span>{t('بوت Discord', 'Discord bot')}</span><b>{dot(!data.bot.enabled ? 'off' : data.bot.connected)}{!data.bot.enabled ? t('غير مُعد', 'Not set up') : data.bot.connected ? t('متصل', 'Connected') : t('غير متصل', 'Disconnected')}</b></div>
        <div className="card stat"><span>{t('نشاط Discord', 'Discord Activity')}</span><b>{dot(data.activity.configured ? true : 'off')}{data.activity.configured ? t('مُعد', 'Configured') : t('غير مُعد', 'Not set up')}</b></div>
      </div>
      <div className="card">
        <h3>{t('المزوّدون', 'Providers')}</h3>
        {data.providers.map((p) => (
          <div key={p.id} className="setting">
            <div className="txt">
              <b>{p.name} {p.demo && <DemoTag />}</b>
              <small>{t.l(p.description)}</small>
            </div>
            <span className="small">{dot(p.state === 'ok' ? true : p.state === 'degraded' ? 'warn' : p.state === 'down' ? false : 'off')}{stateText(p.state)}</span>
          </div>
        ))}
      </div>
    </>
  );
}

export function PrivacyPage() {
  const t = useT();
  const items: Array<[string, string]> = [
    ['نحفظ: معرّف Discord واسمك وصورتك، تفضيلاتك، مكتبتك، تقدّم المشاهدة، سجل المشاهدة والبحث (يمكنك إيقافه)، إعدادات الإشعارات، ومتابعاتك الرياضية.', 'We store: your Discord ID, name and avatar, preferences, library, watch progress, watch and search history (you can turn it off), notification settings and football follows.'],
    ['لا نطلب كلمة مرور Discord أو رمز حسابك أبدًا. الدخول يتم عبر OAuth الرسمي بصلاحية identify فقط.', 'We never ask for your Discord password or account token. Sign-in uses official OAuth with the identify scope only.'],
    ['المشرفون يديرون الوصول فقط، ولا يستطيعون رؤية سجل مشاهدتك أو تقدمك أو مكتبتك أو عمليات بحثك.', 'Admins manage access only; they cannot see your history, progress, library or searches.'],
    ['رموز مصادرك الشخصية (مثل Real-Debrid) مشفّرة بـ AES-256-GCM، تُستخدم لطلباتك أنت فقط، ولا تُعرض لأي أحد.', 'Personal source tokens (e.g. Real-Debrid) are encrypted with AES-256-GCM, used only for your own requests and never shown to anyone.'],
    ['رسائل الدردشة في الجلسات مؤقتة ولا تُحفظ في قاعدة البيانات.', 'Party chat messages are ephemeral and are not stored in the database.'],
    ['اقتراحات المجموعة تستخدم ذوقًا مجمّعًا ولا تكشف ما شاهده أي شخص، ويمكنك إيقاف مساهمتك.', 'Group picks use aggregated taste, never reveal what anyone watched, and you can opt out.'],
    ['يمكنك في أي وقت تصدير بياناتك أو حذف سجلّك أو حذف حسابك نهائيًا من الإعدادات.', 'You can export your data, clear your history or delete your account at any time in Settings.'],
    ['أطراف ثالثة: Discord (تسجيل الدخول والبوت)، ومزوّدو البيانات (مثل TMDB ومزوّدي كرة القدم) — نرسل لهم استعلامات المحتوى فقط، وليس هويتك. الصور تمر عبر خادمنا كي لا يرى المزوّد عنوان IP الخاص بك.', 'Third parties: Discord (sign-in and bot) and data providers (e.g. TMDB, football APIs) — we send them content queries only, not your identity. Images are proxied through our server so providers do not see your IP.'],
  ];
  return (
    <div style={{ maxWidth: 760, margin: '0 auto' }}>
      <h1 className="h1">{t('سياسة الخصوصية', 'Privacy policy')}</h1>
      <p className="sub">{t('NEXUS+ منصة خاصة لمجموعة أصدقاء. هذه خلاصة؛ النص الكامل في docs/PRIVACY_POLICY.md.', 'NEXUS+ is a private platform for a group of friends. This is a summary; the full text is in docs/PRIVACY_POLICY.md.')}</p>
      <div className="card">
        <ul style={{ lineHeight: 2, paddingInlineStart: 20, margin: 0 }}>{items.map(([ar, en]) => <li key={en}>{t(ar, en)}</li>)}</ul>
      </div>
      <p className="hint"><a href="/" style={{ textDecoration: 'underline' }}>{t('العودة', 'Back')}</a></p>
    </div>
  );
}

export function HelpPage() {
  const t = useT();
  const cmds: Array<[string, string, string]> = [
    ['/cinema', 'فتح قسم السينما', 'Open the cinema'],
    ['/search', 'البحث الشامل', 'Search everything'],
    ['/watchparty', 'إنشاء جلسة مشاهدة', 'Create a watch party'],
    ['/join', 'الانضمام لجلسة بالكود', 'Join a party by code'],
    ['/matches', 'مباريات اليوم', "Today's matches"],
    ['/follow', 'متابعة فريق أو مسلسل', 'Follow a team or series'],
    ['/notifications', 'مركز الإشعارات', 'Notification centre'],
    ['/mute', 'كتم الإشعارات مؤقتًا', 'Mute notifications temporarily'],
    ['/continue', 'متابعة المشاهدة', 'Continue watching'],
    ['/diagnose', 'فحص صلاحيات البوت (للمخولين)', 'Check bot permissions (authorized)'],
  ];
  return (
    <div style={{ maxWidth: 760 }}>
      <h1 className="h1">{t('المساعدة', 'Help')}</h1>
      <div className="card" style={{ marginBottom: 16 }}>
        <h3>{t('أوامر Discord الرئيسية', 'Main Discord commands')}</h3>
        <table className="table"><tbody>{cmds.map(([c, ar, en]) => <tr key={c}><td dir="ltr"><code>{c}</code></td><td>{t(ar, en)}</td></tr>)}</tbody></table>
        <p className="hint">{t('القائمة الكاملة في دليل المستخدم (docs/USER_GUIDE_AR.md).', 'Full list in the user guide (docs/USER_GUIDE_AR.md).')}</p>
      </div>
      <div className="card">
        <h3>{t('روابط', 'Links')}</h3>
        <div className="row-flex">
          <Link to="/status" className="btn sm">{t('حالة الخدمة', 'Status')}</Link>
          <a href="/privacy" className="btn sm">{t('الخصوصية', 'Privacy')}</a>
          <Link to="/settings/privacy" className="btn sm">{t('إعدادات الخصوصية', 'Privacy settings')}</Link>
        </div>
      </div>
    </div>
  );
}
