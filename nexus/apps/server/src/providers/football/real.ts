import type { Match, MatchEvent, MatchStatus, StandingRow, TeamRef } from '@nexus/shared';
import { fetchJson } from '../../lib/http.js';
import { proxImg } from '../metadata/tmdb.js';
import type { FootballProvider } from '../types.js';

// ---------------- football-data.org (v4) ----------------

interface FdTeam { id: number; name: string; shortName?: string; tla?: string; crest?: string; venue?: string; founded?: number; runningCompetitions?: Array<{ code: string }> }
interface FdMatch {
  id: number;
  utcDate: string;
  status: string;
  minute?: number | string | null;
  competition: { id: number; code: string; name: string; emblem?: string };
  area?: { name?: string };
  homeTeam: FdTeam;
  awayTeam: FdTeam;
  score?: { fullTime?: { home: number | null; away: number | null }; halfTime?: { home: number | null; away: number | null }; penalties?: { home: number | null; away: number | null } };
  venue?: string | null;
  referees?: Array<{ name: string; type: string }>;
  goals?: Array<{ minute: number; injuryTime?: number | null; type: string; team: { id: number }; scorer?: { name: string }; assist?: { name: string } | null }>;
  bookings?: Array<{ minute: number; team: { id: number }; player: { name: string }; card: string }>;
  substitutions?: Array<{ minute: number; team: { id: number }; playerOut: { name: string }; playerIn: { name: string } }>;
  lastUpdated?: string;
}

const FD_STATUS: Record<string, MatchStatus> = {
  SCHEDULED: 'scheduled', TIMED: 'scheduled', IN_PLAY: 'live', PAUSED: 'half_time', FINISHED: 'finished', AWARDED: 'finished',
  POSTPONED: 'postponed', SUSPENDED: 'suspended', CANCELLED: 'cancelled', LIVE: 'live',
};

/** Competitions on the football-data.org free tier (Saudi Pro League is NOT included). */
export const FD_FREE_COMPETITIONS = ['PL', 'PD', 'SA', 'BL1', 'FL1', 'CL', 'WC', 'EC', 'DED', 'PPL', 'ELC', 'BSA'];

export class FootballDataProvider implements FootballProvider {
  readonly id = 'football-data';
  readonly name = 'football-data.org';
  readonly kind = 'football' as const;
  readonly description = {
    ar: 'الدوريات الأوروبية الكبرى ودوري الأبطال وكأس العالم (الخطة المجانية لا تشمل الدوري السعودي).',
    en: 'Top European leagues, Champions League, World Cup (free tier excludes Saudi Pro League).',
  };
  readonly requiresKey = true;
  readonly personal = false;
  readonly attribution = 'Football data provided by the Football-Data.org API';
  readonly rateLimit = '10 req/min (free)';
  readonly coverage = FD_FREE_COMPETITIONS.map((c) => `fd:c:${c}`);
  readonly livePollSeconds = 60;

  constructor(private readonly token: string | undefined) {}
  configured() {
    return !!this.token;
  }
  handles(id: string) {
    return id.startsWith('fd:');
  }
  private get<T>(path: string) {
    if (!this.token) throw new Error('football-data.org not configured');
    return fetchJson<T>(`https://api.football-data.org/v4${path}`, { headers: { 'X-Auth-Token': this.token }, timeoutMs: 10_000 });
  }
  async healthCheck() {
    await this.get('/competitions/PL');
  }

  private teamRef(t: FdTeam): TeamRef {
    return { id: `fd:t:${t.id}`, name: t.name, shortName: t.tla ?? t.shortName, crest: t.crest ? proxImg('fdcrests', t.crest) : null };
  }

  private toMatch(m: FdMatch): Match {
    const teamId = (id: number) => (id === m.homeTeam.id ? `fd:t:${m.homeTeam.id}` : `fd:t:${m.awayTeam.id}`);
    const seen = new Map<string, number>();
    const events: MatchEvent[] = [
      ...(m.goals ?? []).map((g) => ({
        id: stableEventId(`fd:${m.id}`, seen, [g.minute, g.injuryTime ?? 0, 'goal', g.team.id, g.scorer?.name ?? '']),
        minute: g.minute,
        extra: g.injuryTime ?? undefined,
        type: (g.type === 'OWN' ? 'own_goal' : g.type === 'PENALTY' ? 'penalty_goal' : 'goal') as MatchEvent['type'],
        teamId: teamId(g.team.id),
        player: g.scorer?.name,
        assist: g.assist?.name,
      })),
      ...(m.bookings ?? []).map((b) => ({
        id: stableEventId(`fd:${m.id}`, seen, [b.minute, 'card', b.card, b.team.id, b.player.name]),
        minute: b.minute,
        type: (b.card === 'RED' || b.card === 'YELLOW_RED' ? 'red' : 'yellow') as MatchEvent['type'],
        teamId: teamId(b.team.id),
        player: b.player.name,
      })),
      ...(m.substitutions ?? []).map((s) => ({
        id: stableEventId(`fd:${m.id}`, seen, [s.minute, 'sub', s.team.id, s.playerIn.name]),
        minute: s.minute,
        type: 'substitution' as const,
        teamId: teamId(s.team.id),
        player: s.playerIn.name,
        detail: `↔ ${s.playerOut.name}`,
      })),
    ].sort((a, b) => a.minute - b.minute);
    const pen = m.score?.penalties;
    return {
      id: `fd:m:${m.id}`,
      provider: this.id,
      competition: { id: `fd:c:${m.competition.code}`, name: m.competition.name, emblem: m.competition.emblem ? proxImg('fdcrests', m.competition.emblem) : null, country: m.area?.name },
      home: this.teamRef(m.homeTeam),
      away: this.teamRef(m.awayTeam),
      kickoff: m.utcDate,
      status: FD_STATUS[m.status] ?? 'scheduled',
      minute: typeof m.minute === 'number' ? m.minute : m.minute ? Number(m.minute) || null : null,
      score: m.score?.fullTime
        ? {
            home: m.score.fullTime.home,
            away: m.score.fullTime.away,
            halfTime: m.score.halfTime,
            penalties: pen && pen.home != null && pen.away != null ? { home: pen.home, away: pen.away } : null,
          }
        : null,
      venue: m.venue ?? null,
      referee: m.referees?.find((r) => r.type === 'REFEREE')?.name ?? null,
      broadcasters: [],
      events,
      stats: [],
      lineups: null,
      updatedAt: m.lastUpdated ?? new Date().toISOString(),
    };
  }

  async matchesByDate(date: string) {
    const next = new Date(Date.parse(date) + 86_400_000).toISOString().slice(0, 10);
    const res = await this.get<{ matches: FdMatch[] }>(`/matches?dateFrom=${date}&dateTo=${next}`);
    return res.matches.map((m) => this.toMatch(m));
  }
  async match(id: string) {
    const n = id.split(':')[2];
    if (!n || !/^\d+$/.test(n)) return null;
    return this.toMatch(await this.get<FdMatch>(`/matches/${n}`));
  }
  async standings(competitionId: string): Promise<StandingRow[]> {
    const code = competitionId.split(':')[2];
    if (!code || !/^[A-Z0-9]+$/.test(code)) return [];
    const res = await this.get<{ standings: Array<{ type: string; table: Array<{ position: number; team: FdTeam; playedGames: number; won: number; draw: number; lost: number; goalsFor: number; goalsAgainst: number; points: number; form?: string | null }> }> }>(
      `/competitions/${code}/standings`,
    );
    const total = res.standings.find((s) => s.type === 'TOTAL') ?? res.standings[0];
    return (total?.table ?? []).map((r) => ({
      position: r.position, team: this.teamRef(r.team), played: r.playedGames, won: r.won, draw: r.draw, lost: r.lost,
      goalsFor: r.goalsFor, goalsAgainst: r.goalsAgainst, points: r.points, form: r.form ?? undefined,
    }));
  }
  async competitions() {
    const res = await this.get<{ competitions: Array<{ code: string; name: string; emblem?: string; area?: { name: string } }> }>('/competitions');
    return res.competitions
      .filter((c) => FD_FREE_COMPETITIONS.includes(c.code))
      .map((c) => ({ id: `fd:c:${c.code}`, name: c.name, emblem: c.emblem ? proxImg('fdcrests', c.emblem) : null, country: c.area?.name }));
  }
  async team(id: string) {
    const n = id.split(':')[2];
    if (!n || !/^\d+$/.test(n)) return null;
    const t = await this.get<FdTeam>(`/teams/${n}`);
    return { ...this.teamRef(t), venue: t.venue, founded: t.founded, competitions: t.runningCompetitions?.map((c) => `fd:c:${c.code}`) };
  }
  async teamMatches(id: string) {
    const n = id.split(':')[2];
    if (!n || !/^\d+$/.test(n)) return [];
    const res = await this.get<{ matches: FdMatch[] }>(`/teams/${n}/matches?limit=20`);
    return res.matches.map((m) => this.toMatch(m));
  }
  async searchTeams(q: string) {
    // The free tier has no search endpoint; search the standings of covered competitions instead (cached upstream).
    const out: TeamRef[] = [];
    for (const code of ['PL', 'PD', 'SA', 'BL1', 'FL1']) {
      const rows = await this.standings(`fd:c:${code}`).catch(() => []);
      for (const r of rows) if (r.team.name.toLowerCase().includes(q.toLowerCase())) out.push(r.team);
    }
    return out;
  }
}

// ---------------- API-Football (api-sports.io v3) ----------------

interface AfFixture {
  fixture: { id: number; date: string; referee?: string | null; venue?: { name?: string | null; city?: string | null }; status: { short: string; elapsed?: number | null } };
  league: { id: number; name: string; country?: string; logo?: string; season: number };
  teams: { home: { id: number; name: string; logo?: string }; away: { id: number; name: string; logo?: string } };
  goals: { home: number | null; away: number | null };
  score?: { halftime?: { home: number | null; away: number | null }; penalty?: { home: number | null; away: number | null } };
  events?: Array<{ time: { elapsed: number; extra?: number | null }; team: { id: number }; player?: { name?: string }; assist?: { name?: string | null }; type: string; detail: string }>;
  lineups?: Array<{ team: { id: number }; formation?: string; startXI: Array<{ player: { name: string } }> }>;
  statistics?: Array<{ team: { id: number }; statistics: Array<{ type: string; value: number | string | null }> }>;
}

const AF_STATUS: Record<string, MatchStatus> = {
  TBD: 'scheduled', NS: 'scheduled', '1H': 'live', HT: 'half_time', '2H': 'live', ET: 'live', BT: 'live', P: 'live', LIVE: 'live',
  FT: 'finished', AET: 'finished', PEN: 'finished', SUSP: 'suspended', INT: 'suspended', PST: 'postponed', CANC: 'cancelled', ABD: 'cancelled', AWD: 'finished', WO: 'finished',
};

/** Leagues followed by default (API-Football ids). 307 = Saudi Pro League, 17 = AFC Champions League. */
export const AF_DEFAULT_LEAGUES = [307, 39, 140, 135, 78, 61, 2, 17, 1];

export class ApiFootballProvider implements FootballProvider {
  readonly id = 'api-football';
  readonly name = 'API-Football';
  readonly kind = 'football' as const;
  readonly description = {
    ar: 'يغطي الدوري السعودي ودوري أبطال آسيا مع الأحداث والتشكيلات والإحصائيات (الخطة المجانية 100 طلب يوميًا).',
    en: 'Covers Saudi Pro League & AFC Champions League with events, lineups and stats (free: 100 req/day).',
  };
  readonly requiresKey = true;
  readonly personal = false;
  readonly attribution = 'Data by API-Football (api-sports.io)';
  readonly rateLimit = '100 req/day (free)';
  readonly coverage = AF_DEFAULT_LEAGUES.map((l) => `af:c:${l}`);
  readonly livePollSeconds = 300; // protect the daily quota
  /** Non-live schedules change rarely: refresh at most hourly (≈24 calls/day for "today"). */
  readonly idlePollSeconds = 3600;
  /** Keep a safety margin under the free 100 calls/day; beyond it the cache serves the last data. */
  readonly dailyBudget = 90;
  private used = { day: '', n: 0 };

  constructor(private readonly key: string | undefined, private readonly leagues = AF_DEFAULT_LEAGUES) {}
  budgetLeft() {
    const day = new Date().toISOString().slice(0, 10);
    return this.used.day === day ? this.dailyBudget - this.used.n : this.dailyBudget;
  }
  configured() {
    return !!this.key;
  }
  handles(id: string) {
    return id.startsWith('af:');
  }
  private async get<T>(path: string) {
    if (!this.key) throw new Error('API-Football not configured');
    const day = new Date().toISOString().slice(0, 10);
    if (this.used.day !== day) this.used = { day, n: 0 };
    if (this.used.n >= this.dailyBudget) throw new Error('API-Football daily budget reached — serving cached data until tomorrow (UTC)');
    this.used.n++;
    const r = await fetchJson<{ response: T; errors?: unknown }>(`https://v3.football.api-sports.io${path}`, { headers: { 'x-apisports-key': this.key }, timeoutMs: 10_000 });
    // API-Football reports quota/auth problems with HTTP 200 + an `errors` object; treat them as failures
    // so the cache keeps serving the last good data instead of caching "no matches".
    const errs = r.errors;
    const hasErrors = Array.isArray(errs) ? errs.length > 0 : !!errs && typeof errs === 'object' && Object.keys(errs).length > 0;
    if (hasErrors) throw new Error(`API-Football error: ${JSON.stringify(errs).slice(0, 200)}`);
    return r.response;
  }
  async healthCheck() {
    await this.get('/status');
  }

  private teamRef(t: { id: number; name: string; logo?: string }): TeamRef {
    return { id: `af:t:${t.id}`, name: t.name, crest: t.logo ? proxImg('apisports', t.logo) : null };
  }

  private toMatch(f: AfFixture): Match {
    const tid = (id: number) => `af:t:${id}`;
    const seen = new Map<string, number>();
    const events: MatchEvent[] = (f.events ?? []).map((e) => {
      let type: MatchEvent['type'] = 'var';
      if (e.type === 'Goal') type = e.detail === 'Own Goal' ? 'own_goal' : e.detail === 'Penalty' ? 'penalty_goal' : e.detail === 'Missed Penalty' ? 'penalty_missed' : 'goal';
      else if (e.type === 'Card') type = e.detail.includes('Red') ? 'red' : 'yellow';
      else if (e.type === 'subst') type = 'substitution';
      else if (e.type === 'Var' && /goal (cancelled|disallowed)/i.test(e.detail)) type = 'goal_cancelled';
      return { id: stableEventId(`af:${f.fixture.id}`, seen, [e.time.elapsed, e.time.extra ?? 0, e.type, e.detail, e.team.id, e.player?.name ?? '']), minute: e.time.elapsed, extra: e.time.extra ?? undefined, type, teamId: tid(e.team.id), player: e.player?.name, assist: e.assist?.name ?? undefined, detail: e.detail };
    });
    const home = f.lineups?.find((l) => l.team.id === f.teams.home.id);
    const away = f.lineups?.find((l) => l.team.id === f.teams.away.id);
    const sh = f.statistics?.find((s) => s.team.id === f.teams.home.id)?.statistics ?? [];
    const sa = f.statistics?.find((s) => s.team.id === f.teams.away.id)?.statistics ?? [];
    const statKeys: Record<string, string> = { 'Ball Possession': 'possession', 'Total Shots': 'shots', 'Shots on Goal': 'shots_on_target', 'Corner Kicks': 'corners', expected_goals: 'xg', Fouls: 'fouls' };
    const stats = Object.entries(statKeys)
      .map(([type, key]) => ({ key, home: sh.find((s) => s.type === type)?.value ?? null, away: sa.find((s) => s.type === type)?.value ?? null }))
      .filter((s) => s.home !== null || s.away !== null)
      .map((s) => ({ key: s.key, home: s.home ?? 0, away: s.away ?? 0 }));
    const pen = f.score?.penalty;
    return {
      id: `af:m:${f.fixture.id}`,
      provider: this.id,
      competition: { id: `af:c:${f.league.id}`, name: f.league.name, emblem: f.league.logo ? proxImg('apisports', f.league.logo) : null, country: f.league.country },
      home: this.teamRef(f.teams.home),
      away: this.teamRef(f.teams.away),
      kickoff: f.fixture.date,
      status: AF_STATUS[f.fixture.status.short] ?? 'scheduled',
      minute: f.fixture.status.elapsed ?? null,
      score: f.goals.home == null ? null : { home: f.goals.home, away: f.goals.away, halfTime: f.score?.halftime, penalties: pen && pen.home != null && pen.away != null ? { home: pen.home, away: pen.away } : null },
      venue: [f.fixture.venue?.name, f.fixture.venue?.city].filter(Boolean).join(', ') || null,
      referee: f.fixture.referee ?? null,
      broadcasters: [],
      events,
      stats,
      lineups: home && away ? { home: home.startXI.map((p) => p.player.name), away: away.startXI.map((p) => p.player.name), formationHome: home.formation, formationAway: away.formation } : null,
      updatedAt: new Date().toISOString(),
    };
  }

  async matchesByDate(date: string, timezone: string) {
    const res = await this.get<AfFixture[]>(`/fixtures?date=${date}&timezone=${encodeURIComponent(timezone)}`);
    return res.filter((f) => this.leagues.includes(f.league.id)).map((f) => this.toMatch(f));
  }
  async match(id: string) {
    const n = id.split(':')[2];
    if (!n || !/^\d+$/.test(n)) return null;
    const res = await this.get<AfFixture[]>(`/fixtures?id=${n}`);
    return res[0] ? this.toMatch(res[0]) : null;
  }
  private season() {
    const d = new Date();
    return d.getUTCMonth() >= 6 ? d.getUTCFullYear() : d.getUTCFullYear() - 1;
  }
  async standings(competitionId: string): Promise<StandingRow[]> {
    const n = competitionId.split(':')[2];
    if (!n || !/^\d+$/.test(n)) return [];
    const res = await this.get<Array<{ league: { standings: Array<Array<{ rank: number; team: { id: number; name: string; logo?: string }; points: number; goalsDiff: number; form?: string; all: { played: number; win: number; draw: number; lose: number; goals: { for: number; against: number } } }>> } }>>(
      `/standings?league=${n}&season=${this.season()}`,
    );
    return (res[0]?.league.standings[0] ?? []).map((r) => ({
      position: r.rank, team: this.teamRef(r.team), played: r.all.played, won: r.all.win, draw: r.all.draw, lost: r.all.lose,
      goalsFor: r.all.goals.for, goalsAgainst: r.all.goals.against, points: r.points, form: r.form,
    }));
  }
  async competitions() {
    const res = await this.get<Array<{ league: { id: number; name: string; logo?: string }; country: { name: string } }>>(`/leagues?current=true`);
    return res.filter((l) => this.leagues.includes(l.league.id)).map((l) => ({ id: `af:c:${l.league.id}`, name: l.league.name, emblem: l.league.logo ? proxImg('apisports', l.league.logo) : null, country: l.country.name }));
  }
  async team(id: string) {
    const n = id.split(':')[2];
    if (!n || !/^\d+$/.test(n)) return null;
    const res = await this.get<Array<{ team: { id: number; name: string; logo?: string; founded?: number }; venue?: { name?: string } }>>(`/teams?id=${n}`);
    const t = res[0];
    return t ? { ...this.teamRef(t.team), founded: t.team.founded, venue: t.venue?.name } : null;
  }
  async teamMatches(id: string) {
    const n = id.split(':')[2];
    if (!n || !/^\d+$/.test(n)) return [];
    const res = await this.get<AfFixture[]>(`/fixtures?team=${n}&next=10`);
    return res.map((f) => this.toMatch(f));
  }
  async searchTeams(q: string) {
    if (q.length < 3) return [];
    const res = await this.get<Array<{ team: { id: number; name: string; logo?: string } }>>(`/teams?search=${encodeURIComponent(q)}`);
    return res.slice(0, 20).map((t) => this.teamRef(t.team));
  }
}

/**
 * Event ids derived from the event's content (minute, type, team, player) rather than its
 * position in the provider's list, so a provider reordering or removing events never makes
 * an already-notified goal look new. Identical events get an occurrence suffix.
 */
export function stableEventId(prefix: string, seen: Map<string, number>, parts: Array<string | number>): string {
  const key = parts.map((p) => String(p).toLowerCase().replace(/[^a-z0-9\u0600-\u06ff]+/g, '-')).join(':');
  const n = seen.get(key) ?? 0;
  seen.set(key, n + 1);
  return `${prefix}:${key}${n ? `#${n}` : ''}`;
}
