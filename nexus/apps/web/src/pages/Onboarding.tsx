import { useEffect, useState } from 'react';
import type { TeamRef } from '@nexus/shared';
import { enc, get, post } from '../lib/api';
import { applyLocale, LocaleContext, useT, type Locale } from '../lib/i18n';
import { toast, useSession } from '../lib/store';
import { Switch, Setting } from '../components/ui';

type Preset = 'essential' | 'balanced' | 'everything' | 'none';
const TIMEZONES = ['Asia/Riyadh', 'Asia/Dubai', 'Asia/Kuwait', 'Asia/Qatar', 'Asia/Bahrain', 'Asia/Muscat', 'Africa/Cairo', 'Asia/Amman', 'Europe/London', 'Europe/Berlin', 'America/New_York', 'UTC'];

export function OnboardingPage() {
  const { prefs } = useSession();
  const [locale, setLocale] = useState<Locale>(prefs?.locale ?? 'ar');
  useEffect(() => applyLocale(locale), [locale]);
  return (
    <LocaleContext.Provider value={locale}>
      <Wizard locale={locale} setLocale={setLocale} />
    </LocaleContext.Provider>
  );
}

function Wizard({ locale, setLocale }: { locale: Locale; setLocale: (l: Locale) => void }) {
  const t = useT();
  const { me, prefs, refresh } = useSession();
  const [step, setStep] = useState(0);
  const [timezone, setTimezone] = useState(prefs?.timezone ?? 'Asia/Riyadh');
  const [kinds, setKinds] = useState<string[]>(prefs?.kinds ?? ['movie', 'series']);
  const [genres, setGenres] = useState<string[]>(prefs?.genres ?? []);
  const [allGenres, setAllGenres] = useState<Array<{ id: string; name: { ar: string; en: string } }>>([]);
  const [teams, setTeams] = useState<TeamRef[]>([]);
  const [teamQ, setTeamQ] = useState('');
  const [teamResults, setTeamResults] = useState<TeamRef[]>([]);
  const [preset, setPreset] = useState<Preset>('balanced');
  const [privacy, setPrivacy] = useState(prefs?.privacy ?? { historyEnabled: true, searchHistoryEnabled: true, showActivity: true, hideCurrentlyWatching: false, useForGroupRecs: true, allowVoiceRadar: false });
  const [spoiler, setSpoiler] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    get<typeof allGenres>('/api/genres').then(setAllGenres).catch(() => undefined);
  }, []);
  useEffect(() => {
    if (teamQ.trim().length < 2) return setTeamResults([]);
    const c = new AbortController();
    const tm = setTimeout(() => get<TeamRef[]>(`/api/football/teams/search?q=${enc(teamQ.trim())}`, c.signal).then(setTeamResults).catch(() => undefined), 250);
    return () => {
      clearTimeout(tm);
      c.abort();
    };
  }, [teamQ]);

  const toggle = (list: string[], v: string, set: (l: string[]) => void) => set(list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

  const finish = async () => {
    setBusy(true);
    try {
      await post('/api/me/onboarding', {
        preferences: { locale, timezone, kinds, genres, privacy, spoiler: { enabled: spoiler, until: null, revealedMatchIds: [] } },
        teams: teams.map((x) => ({ id: x.id, name: x.name, crest: x.crest ?? null })),
        competitions: [],
        notificationPreset: preset,
      });
      await refresh();
      history.replaceState(null, '', '/');
    } catch (e) {
      toast((e as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  };

  const steps = [
    {
      title: t(`أهلًا ${me?.displayName ?? ''}! لنجهّز NEXUS+ لك`, `Hi ${me?.displayName ?? ''}! Let's set up NEXUS+`),
      body: (
        <>
          <div className="field">
            <span className="label">{t('اللغة', 'Language')}</span>
            <div className="chips">
              <button className={`chip ${locale === 'ar' ? 'on' : ''}`} onClick={() => setLocale('ar')}>العربية</button>
              <button className={`chip ${locale === 'en' ? 'on' : ''}`} onClick={() => setLocale('en')}>English</button>
            </div>
          </div>
          <div className="field">
            <label className="label" htmlFor="tz">{t('المنطقة الزمنية (لمواعيد المباريات والتنبيهات)', 'Time zone (for kick-offs and reminders)')}</label>
            <select id="tz" className="select" value={timezone} onChange={(e) => setTimezone(e.target.value)}>
              {TIMEZONES.map((z) => <option key={z} value={z}>{z}</option>)}
            </select>
          </div>
        </>
      ),
    },
    {
      title: t('ماذا تحب أن تشاهد؟', 'What do you like to watch?'),
      body: (
        <>
          <span className="label">{t('النوع', 'Type')}</span>
          <div className="chips" style={{ marginBottom: 16 }}>
            {(['movie', 'series', 'anime'] as const).map((k) => (
              <button key={k} className={`chip ${kinds.includes(k) ? 'on' : ''}`} onClick={() => toggle(kinds, k, setKinds)}>
                {k === 'movie' ? t('أفلام', 'Movies') : k === 'series' ? t('مسلسلات', 'Series') : t('أنمي', 'Anime')}
              </button>
            ))}
          </div>
          <span className="label">{t('التصنيفات المفضلة (اختياري — تحسّن الاقتراحات)', 'Favourite genres (optional — improves recommendations)')}</span>
          <div className="chips">
            {allGenres.map((g) => (
              <button key={g.id} className={`chip ${genres.includes(g.id) ? 'on' : ''}`} onClick={() => toggle(genres, g.id, setGenres)}>{g.name[locale]}</button>
            ))}
          </div>
        </>
      ),
    },
    {
      title: t('فرقك المفضلة ⚽', 'Your teams ⚽'),
      body: (
        <>
          <input className="input" placeholder={t('ابحث عن فريق (مثال: الهلال، Real Madrid)', 'Search a team (e.g. Al Hilal, Real Madrid)')} value={teamQ} onChange={(e) => setTeamQ(e.target.value)} />
          <div className="chips" style={{ margin: '12px 0' }}>
            {teamResults.map((tm) => (
              <button key={tm.id} className={`chip ${teams.some((x) => x.id === tm.id) ? 'on' : ''}`} onClick={() => setTeams((l) => (l.some((x) => x.id === tm.id) ? l.filter((x) => x.id !== tm.id) : [...l, tm].slice(0, 20)))}>
                {tm.crest && <img src={tm.crest} alt="" width={18} height={18} />} {tm.name}
              </button>
            ))}
          </div>
          {teams.length > 0 && (
            <>
              <span className="label">{t('المختارة', 'Selected')}</span>
              <div className="chips">{teams.map((tm) => <button key={tm.id} className="chip on" onClick={() => setTeams((l) => l.filter((x) => x.id !== tm.id))}>{tm.name} ✕</button>)}</div>
            </>
          )}
          <Setting title={t('حماية من الحرق', 'Spoiler protection')} desc={t('إخفاء النتائج حتى تختار إظهارها', 'Hide scores until you choose to reveal them')}>
            <Switch checked={spoiler} onChange={setSpoiler} label="spoiler" />
          </Setting>
          <p className="hint">{t('يمكنك التخطي وإضافة الفرق لاحقًا.', 'You can skip this and add teams later.')}</p>
        </>
      ),
    },
    {
      title: t('الإشعارات 🔔', 'Notifications 🔔'),
      body: (
        <div className="choice-grid">
          {(
            [
              ['essential', t('الأساسي', 'Essential'), t('الدعوات والمهم فقط', 'Invites and important only')],
              ['balanced', t('متوازن', 'Balanced'), t('الإعدادات المقترحة', 'Recommended defaults')],
              ['everything', t('كل شيء', 'Everything'), t('كل حدث متاح', 'Every available event')],
              ['none', t('بدون', 'None'), t('فقط إشعارات الأمان الإلزامية', 'Only mandatory security notices')],
            ] as Array<[Preset, string, string]>
          ).map(([k, title, d]) => (
            <button key={k} className={`choice ${preset === k ? 'on' : ''}`} onClick={() => setPreset(k)}>
              <b>{title}</b>
              <small>{d}</small>
            </button>
          ))}
          <p className="hint" style={{ gridColumn: '1 / -1' }}>{t('تقدر تخصّص كل نوع، ساعات الهدوء، والقواعد الذكية من صفحة الإشعارات لاحقًا.', 'You can fine-tune each type, quiet hours and smart rules later in Notifications.')}</p>
        </div>
      ),
    },
    {
      title: t('الخصوصية 🔒', 'Privacy 🔒'),
      body: (
        <>
          <Setting title={t('حفظ سجل المشاهدة', 'Keep watch history')} desc={t('لك وحدك. المشرفون لا يرونه.', 'Only for you. Admins cannot see it.')}>
            <Switch checked={privacy.historyEnabled} onChange={(v) => setPrivacy({ ...privacy, historyEnabled: v, searchHistoryEnabled: v })} label="history" />
          </Setting>
          <Setting title={t('إظهار نشاطي للأصدقاء', 'Show my activity to friends')} desc={t('مثل: "سارة في جلسة مشاهدة الآن"', 'e.g. "Sara is in a watch party now"')}>
            <Switch checked={privacy.showActivity} onChange={(v) => setPrivacy({ ...privacy, showActivity: v })} label="activity" />
          </Setting>
          <Setting title={t('إخفاء ما أشاهده', 'Hide what I am watching')} desc={t('يظهر أنك تشاهد بدون اسم العمل', 'Shows you are watching, without the title')}>
            <Switch checked={privacy.hideCurrentlyWatching} onChange={(v) => setPrivacy({ ...privacy, hideCurrentlyWatching: v })} label="hide" />
          </Setting>
          <Setting title={t('استخدام ذوقي في اقتراحات المجموعة', 'Use my taste for group picks')} desc={t('بشكل مجمّع فقط، دون كشف سجلّك', 'Aggregated only, never reveals your history')}>
            <Switch checked={privacy.useForGroupRecs} onChange={(v) => setPrivacy({ ...privacy, useForGroupRecs: v })} label="group" />
          </Setting>
        </>
      ),
    },
  ];

  const last = step === steps.length - 1;
  return (
    <div className="auth-wrap">
      <div className="card wizard">
        <div className="steps">{steps.map((_, i) => <i key={i} className={i <= step ? 'on' : ''} />)}</div>
        <h2 className="h2" style={{ marginBottom: 18 }}>{steps[step]!.title}</h2>
        {steps[step]!.body}
        <div className="modal-actions" style={{ justifyContent: 'space-between' }}>
          <button className="btn ghost" disabled={step === 0} onClick={() => setStep(step - 1)}>{t('السابق', 'Back')}</button>
          {last ? (
            <button className="btn primary" disabled={busy} onClick={finish} data-testid="onboarding-finish">{t('ابدأ 🚀', "Let's go 🚀")}</button>
          ) : (
            <button className="btn primary" onClick={() => setStep(step + 1)} data-testid="onboarding-next">{t('التالي', 'Next')}</button>
          )}
        </div>
      </div>
    </div>
  );
}
