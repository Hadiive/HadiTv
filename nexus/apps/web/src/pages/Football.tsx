import { useEffect, useMemo } from 'react';
import type { Match, MatchEvent, StandingRow, TeamRef } from '@nexus/shared';
import { del, enc, post } from '../lib/api';
import { openExternal } from '../lib/env';
import { fmtDate, fmtTime, useT } from '../lib/i18n';
import { navigate, query } from '../lib/router';
import { toast, useData, useSession } from '../lib/store';
import { DemoTag, ErrorBox, Icon, Link } from '../components/ui';

type M = Match & { spoilerHidden?: boolean };
interface DayResp { date: string; matches: M[]; updatedAt?: string; stale?: boolean; emptyReason?: string; timezone: string }
interface Follow { kind: 'team' | 'competition'; refId: string; name: string; crest: string | null }

const isLive = (m: Match) => m.status === 'live' || m.status === 'half_time';

function statusText(m: M, t: ReturnType<typeof useT>, tz: string) {
  switch (m.status) {
    case 'live':
      return <span className="min">{m.minute ? `${m.minute}'` : t('مباشر', 'LIVE')}</span>;
    case 'half_time':
      return <span className="min">{t('استراحة', 'HT')}</span>;
    case 'finished':
      return <small>{t('انتهت', 'FT')}</small>;
    case 'postponed':
      return <small>{t('مؤجلة', 'Postponed')}</small>;
    case 'cancelled':
      return <small>{t('ملغاة', 'Cancelled')}</small>;
    case 'suspended':
      return <small>{t('معلّقة', 'Suspended')}</small>;
    default:
      return <small>{fmtTime(m.kickoff, t.locale, tz)}</small>;
  }
}

/** Home score sits on the home team's side in both RTL and LTR layouts. */
function ScoreLine({ home, away, hidden }: { home?: number | null; away?: number | null; hidden?: boolean }) {
  return (
    <b className="scoreline" data-testid="score">
      <span>{hidden ? '?' : home ?? 0}</span>
      <i>-</i>
      <span>{hidden ? '?' : away ?? 0}</span>
    </b>
  );
}

export function MatchCard({ m, compact }: { m: M; compact?: boolean }) {
  const t = useT();
  const { prefs } = useSession();
  const tz = prefs?.timezone ?? 'Asia/Riyadh';
  const showScore = m.status !== 'scheduled' && m.status !== 'postponed' && m.status !== 'cancelled';
  return (
    <div className={`match ${isLive(m) ? 'live' : ''}`} role="link" tabIndex={0} onClick={() => navigate(`/football/match/${enc(m.id)}`)} onKeyDown={(e) => e.key === 'Enter' && navigate(`/football/match/${enc(m.id)}`)} data-testid="match">
      <div className="team home">
        {m.home.crest && <img src={m.home.crest} alt="" loading="lazy" />}
        <span>{compact ? m.home.shortName ?? m.home.name : m.home.name}</span>
      </div>
      <div className={`score ${m.spoilerHidden ? 'spoiler-hidden' : ''}`}>
        {showScore ? <ScoreLine home={m.score?.home} away={m.score?.away} hidden={m.spoilerHidden} /> : <b style={{ fontSize: 15 }}>{t('ضد', 'vs')}</b>}
        {statusText(m, t, tz)}
      </div>
      <div className="team away">
        {m.away.crest && <img src={m.away.crest} alt="" loading="lazy" />}
        <span>{compact ? m.away.shortName ?? m.away.name : m.away.name}</span>
      </div>
    </div>
  );
}

export function FootballPage({ search }: { search: string }) {
  const t = useT();
  const { prefs, savePrefs } = useSession();
  const offset = Number(query(search).get('d') ?? 0);
  const { data, error, reload } = useData<DayResp>(`/api/football/day?offset=${offset}`);
  const follows = useData<Follow[]>('/api/football/follows');
  const tz = data?.timezone ?? prefs?.timezone ?? 'Asia/Riyadh';
  const hasLive = data?.matches.some(isLive);

  // Live polling: every 30s while a match is live (server caches & sheds load), 5 min otherwise.
  useEffect(() => {
    const iv = setInterval(() => document.visibilityState === 'visible' && reload(), hasLive ? 30_000 : 300_000);
    return () => clearInterval(iv);
  }, [hasLive, reload]);

  const groups = useMemo(() => {
    const g = new Map<string, { comp: Match['competition']; matches: M[] }>();
    for (const m of data?.matches ?? []) {
      const k = m.competition.id;
      if (!g.has(k)) g.set(k, { comp: m.competition, matches: [] });
      g.get(k)!.matches.push(m);
    }
    return [...g.values()];
  }, [data]);

  const days = [-1, 0, 1, 2, 3, 4, 5];
  const spoilerOn = prefs?.spoiler.enabled ?? false;
  return (
    <>
      <div className="row-flex" style={{ marginBottom: 6 }}>
        <h1 className="h1" style={{ margin: 0 }}>⚽ {t('مركز كرة القدم', 'Football centre')}</h1>
        <span className="spacer" />
        <button className={`btn sm ${spoilerOn ? 'on' : ''}`} onClick={() => void savePrefs({ spoiler: { enabled: !spoilerOn, until: null, revealedMatchIds: [] } }).then(reload)} data-testid="spoiler-toggle">
          <Icon name={spoilerOn ? 'eyeoff' : 'eye'} /> {spoilerOn ? t('حماية الحرق مفعّلة', 'Spoiler shield on') : t('حماية من الحرق', 'Spoiler shield')}
        </button>
      </div>
      <p className="sub small">{t(`التوقيت: ${tz}`, `Times in ${tz}`)}{data?.stale ? ` · ${t('بيانات مؤقتة — المزوّد لا يستجيب', 'cached — provider not responding')}` : ''}</p>
      <div className="tabs">
        {days.map((d) => {
          const date = new Date(Date.now() + d * 86400_000);
          const label = d === 0 ? t('اليوم', 'Today') : d === -1 ? t('أمس', 'Yesterday') : d === 1 ? t('غدًا', 'Tomorrow') : fmtDate(date, t.locale, tz);
          return <button key={d} className={`tab ${d === offset ? 'active' : ''}`} onClick={() => navigate(`/football?d=${d}`)}>{label}</button>;
        })}
      </div>
      {follows.data && follows.data.length > 0 && (
        <div className="chips" style={{ marginBottom: 14 }}>
          {follows.data.map((f) => (
            <span key={f.refId} className="chip on">
              {f.crest && <img src={f.crest} alt="" width={18} height={18} />} {f.name}
              <button className="btn sm icon ghost" style={{ width: 22, height: 22 }} aria-label={t('إلغاء المتابعة', 'Unfollow')} onClick={async () => { await del(`/api/football/follows/${f.kind}/${enc(f.refId)}`); follows.reload(); }}>✕</button>
            </span>
          ))}
        </div>
      )}
      {error && <ErrorBox error={error} retry={reload} />}
      {!data && !error && <div className="skeleton" style={{ height: 300 }} />}
      {data && data.matches.length === 0 && (
        <div className="empty">
          <div className="big">🏟️</div>
          {data.emptyReason === 'no_provider' ? t('لم يتم إعداد مزوّد بيانات كرة القدم. أضف FOOTBALL_DATA_TOKEN أو API_FOOTBALL_KEY.', 'No football data provider configured. Add FOOTBALL_DATA_TOKEN or API_FOOTBALL_KEY.') : t('لا توجد مباريات في هذا اليوم.', 'No matches on this day.')}
        </div>
      )}
      {groups.map((g) => (
        <section key={g.comp.id}>
          <div className="comp-head">
            {g.comp.emblem && <img src={g.comp.emblem} alt="" />}
            <Link to={`/football/standings/${enc(g.comp.id)}`}>{g.comp.name}</Link>
            {g.matches[0]?.demo && <DemoTag />}
          </div>
          <div className="grid" style={{ gap: 8 }}>{g.matches.map((m) => <MatchCard key={m.id} m={m} />)}</div>
        </section>
      ))}
      <FollowTeams onChange={() => { follows.reload(); reload(); }} followed={follows.data ?? []} />
    </>
  );
}

function FollowTeams({ followed, onChange }: { followed: Follow[]; onChange: () => void }) {
  const t = useT();
  const q = useData<TeamRef[]>(null);
  const searchTeams = async (s: string) => {
    if (s.trim().length < 2) return q.setData([]);
    const { get } = await import('../lib/api');
    q.setData(await get<TeamRef[]>(`/api/football/teams/search?q=${enc(s.trim())}`));
  };
  return (
    <div className="card" style={{ marginTop: 28 }}>
      <h3>{t('تابع فرقك', 'Follow your teams')}</h3>
      <input className="input" placeholder={t('ابحث عن فريق…', 'Search a team…')} onChange={(e) => void searchTeams(e.target.value)} />
      <div className="chips" style={{ marginTop: 10 }}>
        {q.data?.map((tm) => {
          const on = followed.some((f) => f.refId === tm.id);
          return (
            <button key={tm.id} className={`chip ${on ? 'on' : ''}`} onClick={async () => {
              if (on) await del(`/api/football/follows/team/${enc(tm.id)}`);
              else await post('/api/football/follows', { kind: 'team', refId: tm.id, name: tm.name, crest: tm.crest ?? null });
              toast(on ? t('أُلغيت المتابعة', 'Unfollowed') : t('تمت المتابعة — ستصلك تنبيهات مبارياته', 'Following — you will get match alerts'), 'ok');
              onChange();
            }}>
              {tm.crest && <img src={tm.crest} alt="" width={18} height={18} />} {tm.name} {on ? '✓' : '+'}
            </button>
          );
        })}
      </div>
    </div>
  );
}

const EVENT_ICON: Record<MatchEvent['type'], string> = { goal: '⚽', own_goal: '⚽ (OG)', penalty_goal: '⚽ (P)', goal_cancelled: '🚫', yellow: '🟨', red: '🟥', substitution: '🔁', var: '📺', penalty_missed: '❌' };

export function MatchPage({ id }: { id: string }) {
  const t = useT();
  const { prefs } = useSession();
  const tz = prefs?.timezone ?? 'Asia/Riyadh';
  const { data, error, reload } = useData<{ match: M; stale: boolean }>(`/api/football/match/${enc(id)}`);
  const live = data && isLive(data.match);
  useEffect(() => {
    const iv = setInterval(() => document.visibilityState === 'visible' && reload(), live ? 20_000 : 300_000);
    return () => clearInterval(iv);
  }, [live, reload]);
  if (error && !data) return <ErrorBox error={error} retry={reload} />;
  if (!data) return <div className="skeleton" style={{ height: 300 }} />;
  const m = data.match;
  const hidden = m.spoilerHidden;
  const reveal = async () => {
    await post(`/api/football/match/${enc(id)}/reveal`);
    reload();
  };
  const watchTogether = () => navigate(`/parties/new?match=${enc(id)}`);
  return (
    <>
      <div className="match-hero">
        <div className="row-flex" style={{ justifyContent: 'center' }}>
          {m.competition.emblem && <img src={m.competition.emblem} alt="" width={22} height={22} />}
          <span className="muted">{m.competition.name}</span>
          {m.demo && <DemoTag />}
          {live && <span className="pill green live">{t('مباشر', 'LIVE')}</span>}
        </div>
        <div className="teams">
          <div><img className="crest" src={m.home.crest ?? ''} alt="" /><b>{m.home.name}</b></div>
          <div className={`score ${hidden ? 'spoiler-hidden' : ''}`}>
            {m.status === 'scheduled' ? <b style={{ fontSize: 26 }}>{fmtTime(m.kickoff, t.locale, tz)}</b> : <ScoreLine home={m.score?.home} away={m.score?.away} hidden={hidden} />}
            {statusText(m, t, tz)}
            {!hidden && m.score?.penalties && <small> ({t('ركلات الترجيح', 'pens')} {m.score.penalties.home}-{m.score.penalties.away})</small>}
          </div>
          <div><img className="crest" src={m.away.crest ?? ''} alt="" /><b>{m.away.name}</b></div>
        </div>
        <div className="small dim">{fmtDate(m.kickoff, t.locale, tz)} · {fmtTime(m.kickoff, t.locale, tz)}{m.venue ? ` · ${m.venue}` : ''}</div>
        <div className="row-flex" style={{ justifyContent: 'center', marginTop: 16 }}>
          {hidden && <button className="btn" onClick={() => void reveal()} data-testid="reveal"><Icon name="eye" /> {t('إظهار النتيجة', 'Reveal score')}</button>}
          {m.status !== 'finished' && <button className="btn green" onClick={watchTogether}><Icon name="party" /> {t('شاهدها مع الأصدقاء', 'Watch with friends')}</button>}
        </div>
        {data.stale && <p className="tiny dim">{t('آخر بيانات محفوظة — المزوّد لا يستجيب الآن', 'Last saved data — provider not responding')}</p>}
      </div>

      <div className="grid cols-2">
        {!hidden && m.events && m.events.length > 0 && (
          <div className="card">
            <h3>{t('أحداث المباراة', 'Timeline')}</h3>
            <div className="timeline">
              {[...m.events].sort((a, b) => a.minute - b.minute).map((e) => {
                const home = e.teamId === m.home.id;
                const txt = <span>{EVENT_ICON[e.type]} {e.player ?? ''}{e.detail ? <span className="dim"> · {e.detail}</span> : null}</span>;
                return (
                  <div key={e.id} className="tl-item">
                    <div className="side-home">{home ? txt : null}</div>
                    <div className="min">{e.minute}{e.extra ? `+${e.extra}` : ''}'</div>
                    <div className="side-away">{!home ? txt : null}</div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
        {!hidden && m.stats && m.stats.length > 0 && (
          <div className="card">
            <h3>{t('الإحصائيات', 'Stats')}</h3>
            {m.stats.map((s) => {
              const h = Number(s.home) || 0;
              const a = Number(s.away) || 0;
              const tot = h + a || 1;
              return (
                <div key={s.key}>
                  <div className="tiny dim" style={{ textAlign: 'center' }}>{statLabel(s.key, t)}</div>
                  <div className="statbar">
                    <b style={{ textAlign: 'center' }}>{s.home}</b>
                    <div className="bars"><i style={{ width: `${(h / tot) * 100}%` }} /><i style={{ width: `${(a / tot) * 100}%` }} /></div>
                    <b style={{ textAlign: 'center' }}>{s.away}</b>
                  </div>
                </div>
              );
            })}
          </div>
        )}
        {m.lineups && (
          <div className="card">
            <h3>{t('التشكيلة', 'Line-ups')}</h3>
            <div className="grid cols-2" style={{ gap: 10 }}>
              <div><b className="small">{m.home.name} {m.lineups.formationHome ?? ''}</b><ol className="small muted">{m.lineups.home.map((p) => <li key={p}>{p}</li>)}</ol></div>
              <div><b className="small">{m.away.name} {m.lineups.formationAway ?? ''}</b><ol className="small muted">{m.lineups.away.map((p) => <li key={p}>{p}</li>)}</ol></div>
            </div>
          </div>
        )}
        <div className="card">
          <h3>{t('أين تُنقل؟', 'Where to watch')}</h3>
          {m.broadcasters && m.broadcasters.length > 0 ? (
            <div className="chips">
              {m.broadcasters.map((b) => (
                <button key={b.name} className="chip" onClick={() => b.url && void openExternal(b.url)}>
                  📺 {b.name} {b.official ? <span className="pill green">{t('رسمي', 'Official')}</span> : null}
                </button>
              ))}
            </div>
          ) : (
            <p className="small muted">{t('لا تتوفر معلومات بث لهذه المباراة. NEXUS+ لا يبث المباريات — يعرض فقط القنوات الرسمية عند توفرها.', 'No broadcast info for this match. NEXUS+ does not stream matches — it only lists official broadcasters when known.')}</p>
          )}
        </div>
      </div>
    </>
  );
}

function statLabel(k: string, t: ReturnType<typeof useT>) {
  const map: Record<string, [string, string]> = {
    possession: ['الاستحواذ %', 'Possession %'],
    shots: ['التسديدات', 'Shots'],
    shots_on_target: ['على المرمى', 'On target'],
    corners: ['الركنيات', 'Corners'],
    fouls: ['الأخطاء', 'Fouls'],
    offsides: ['التسلل', 'Offsides'],
  };
  return map[k] ? t(...map[k]) : k;
}

export function StandingsPage({ id }: { id: string }) {
  const t = useT();
  const { data, error } = useData<{ rows: StandingRow[]; stale: boolean }>(`/api/football/standings/${enc(id)}`);
  if (error) return <ErrorBox error={error} />;
  if (!data) return <div className="skeleton" style={{ height: 300 }} />;
  return (
    <>
      <h1 className="h1">{t('جدول الترتيب', 'Standings')}</h1>
      {data.rows.length === 0 && <div className="empty">{t('لا يتوفر جدول لهذه البطولة.', 'No table for this competition.')}</div>}
      <div className="table-wrap card" style={{ padding: 0 }}>
        <table className="table">
          <thead>
            <tr><th>#</th><th>{t('الفريق', 'Team')}</th><th>{t('لعب', 'P')}</th><th>{t('ف', 'W')}</th><th>{t('ت', 'D')}</th><th>{t('خ', 'L')}</th><th>+/-</th><th>{t('نقاط', 'Pts')}</th></tr>
          </thead>
          <tbody>
            {data.rows.map((r) => (
              <tr key={r.team.id}>
                <td>{r.position}</td>
                <td><span className="row-flex" style={{ flexWrap: 'nowrap' }}>{r.team.crest && <img src={r.team.crest} alt="" width={20} height={20} />}{r.team.name}</span></td>
                <td>{r.played}</td><td>{r.won}</td><td>{r.draw}</td><td>{r.lost}</td>
                <td dir="ltr">{r.goalsFor - r.goalsAgainst}</td>
                <td><b>{r.points}</b></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
