import type { Match, MatchEvent, MatchStatus, StandingRow, TeamRef } from '@nexus/shared';
import type { FootballProvider } from '../types.js';

/**
 * Simulated football data with FICTIONAL clubs, for development and tests
 * only (never enabled in production by default). Every match carries
 * `demo: true` and the UI labels it as simulated. Matches progress with the
 * wall clock so live updates & notifications can be exercised end-to-end.
 */
const TEAMS: TeamRef[] = [
  { id: 'demo:t:falcons', name: 'Riyadh Falcons', shortName: 'FAL' },
  { id: 'demo:t:mariners', name: 'Jeddah Mariners', shortName: 'MAR' },
  { id: 'demo:t:comets', name: 'Dammam Comets', shortName: 'COM' },
  { id: 'demo:t:peaks', name: 'Abha Peaks', shortName: 'PKS' },
  { id: 'demo:t:lions', name: 'Oasis Lions', shortName: 'LIO' },
  { id: 'demo:t:wolves', name: 'Tabuk Wolves', shortName: 'WLV' },
].map((t) => ({ ...t, crest: `/api/art/crest/${encodeURIComponent(t.id)}.svg` }));

const COMP = { id: 'demo:league', name: 'NEXUS Demo League (simulated)', country: 'Demo', emblem: '/api/art/crest/demo%3Aleague.svg' };
const PLAYERS = ['A. Haddad', 'K. Mansour', 'S. Rahman', 'Y. Qasim', 'F. Nour', 'O. Saleh', 'M. Tariq', 'B. Zayed', 'H. Faris', 'R. Amin', 'J. Darwish'];

function seeded(seed: string) {
  let h = 2166136261;
  for (const c of seed) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return () => {
    h ^= h << 13;
    h ^= h >>> 17;
    h ^= h << 5;
    return ((h >>> 0) % 100000) / 100000;
  };
}

const MATCH_MS = 105 * 60_000; // 45 + 15 HT + 45

function generateEvents(id: string, home: TeamRef, away: TeamRef): MatchEvent[] {
  const rand = seeded(id);
  const events: MatchEvent[] = [];
  const goals = Math.floor(rand() * 5);
  for (let i = 0; i < goals; i++) {
    const team = rand() < 0.5 ? home : away;
    events.push({ id: `${id}:g${i}`, minute: 1 + Math.floor(rand() * 89), type: rand() < 0.1 ? 'penalty_goal' : 'goal', teamId: team.id, player: PLAYERS[Math.floor(rand() * PLAYERS.length)] });
  }
  if (rand() < 0.3) {
    const team = rand() < 0.5 ? home : away;
    events.push({ id: `${id}:c0`, minute: 10 + Math.floor(rand() * 75), type: 'goal_cancelled', teamId: team.id, detail: 'VAR — offside' });
  }
  for (let i = 0; i < 3; i++) {
    const team = rand() < 0.5 ? home : away;
    events.push({ id: `${id}:y${i}`, minute: 5 + Math.floor(rand() * 85), type: 'yellow', teamId: team.id, player: PLAYERS[Math.floor(rand() * PLAYERS.length)] });
  }
  if (rand() < 0.25) {
    const team = rand() < 0.5 ? home : away;
    events.push({ id: `${id}:r0`, minute: 30 + Math.floor(rand() * 60), type: 'red', teamId: team.id, player: PLAYERS[Math.floor(rand() * PLAYERS.length)] });
  }
  return events.sort((a, b) => a.minute - b.minute);
}

function clockFor(kickoff: number, now: number): { status: MatchStatus; minute: number | null } {
  const el = now - kickoff;
  if (el < 0) return { status: 'scheduled', minute: null };
  if (el >= MATCH_MS) return { status: 'finished', minute: 90 };
  const m = Math.floor(el / 60_000);
  if (m < 45) return { status: 'live', minute: m + 1 };
  if (m < 60) return { status: 'half_time', minute: 45 };
  return { status: 'live', minute: Math.min(90, m - 15 + 1) };
}

export function buildDemoMatch(id: string, home: TeamRef, away: TeamRef, kickoff: number, now: number): Match {
  const { status, minute } = clockFor(kickoff, now);
  const all = generateEvents(id, home, away);
  const visible = status === 'scheduled' ? [] : all.filter((e) => e.minute <= (minute ?? 0));
  const cancelled = new Set<string>();
  const score = { home: 0, away: 0 };
  for (const e of visible) {
    if (e.type === 'goal' || e.type === 'penalty_goal') score[e.teamId === home.id ? 'home' : 'away']++;
    if (e.type === 'goal_cancelled') cancelled.add(e.id);
  }
  const rand = seeded(`${id}:stats`);
  const progress = minute ? minute / 90 : 0;
  const possession = 40 + Math.floor(rand() * 20);
  return {
    id,
    provider: 'demo-football',
    competition: COMP,
    home,
    away,
    kickoff: new Date(kickoff).toISOString(),
    status,
    minute,
    score: status === 'scheduled' ? null : { home: score.home, away: score.away },
    venue: `${home.name} Arena (fictional)`,
    referee: 'Demo Referee',
    broadcasters: [],
    events: visible,
    stats:
      status === 'scheduled'
        ? []
        : [
            { key: 'possession', home: possession, away: 100 - possession },
            { key: 'shots', home: Math.round((4 + rand() * 14) * progress), away: Math.round((4 + rand() * 14) * progress) },
            { key: 'shots_on_target', home: Math.round((1 + rand() * 6) * progress), away: Math.round((1 + rand() * 6) * progress) },
            { key: 'corners', home: Math.round(rand() * 9 * progress), away: Math.round(rand() * 9 * progress) },
          ],
    lineups:
      kickoff - now < 60 * 60_000
        ? { home: PLAYERS.map((p) => `${p} (${home.shortName})`), away: PLAYERS.map((p) => `${p} (${away.shortName})`), formationHome: '4-3-3', formationAway: '4-2-3-1' }
        : null,
    updatedAt: new Date(now).toISOString(),
    demo: true,
  };
}

function dayStartUtc(date: string, timezone: string): number {
  // Riyadh-style fixed offsets are fine for a simulation; use Intl to get offset at noon.
  const noon = new Date(`${date}T12:00:00Z`);
  const local = new Intl.DateTimeFormat('en-US', { timeZone: timezone, hour: '2-digit', hourCycle: 'h23' }).format(noon);
  const offsetH = Number(local) - 12;
  return Date.parse(`${date}T00:00:00Z`) - offsetH * 3600_000;
}

export class DemoFootballProvider implements FootballProvider {
  readonly id = 'demo-football';
  readonly name = 'Simulated Football (Demo)';
  readonly kind = 'football' as const;
  readonly description = {
    ar: 'مباريات محاكاة بأندية خيالية لاختبار المركز الرياضي والإشعارات بدون مفاتيح. ليست بيانات حقيقية.',
    en: 'Simulated matches with fictional clubs for testing. Not real data.',
  };
  readonly requiresKey = false;
  readonly personal = false;
  readonly demo = true;
  readonly coverage = [COMP.id];
  readonly livePollSeconds = 30;

  constructor(private readonly now: () => number = Date.now) {}
  configured() {
    return true;
  }
  async healthCheck() {}
  handles(id: string) {
    return id.startsWith('demo:');
  }

  private fixturesFor(date: string, tz: string): Match[] {
    const start = dayStartUtc(date, tz);
    const now = this.now();
    const slots = [16 * 60, 19 * 60, 21 * 60 + 30];
    const rand = seeded(date);
    const order = [...TEAMS].sort(() => rand() - 0.5);
    const out: Match[] = slots.map((min, i) =>
      buildDemoMatch(`demo:m:${date}:${i}`, order[i * 2]!, order[i * 2 + 1]!, start + min * 60_000, now),
    );
    // A rolling "always live" match so live features can always be tested.
    const block = Math.floor(now / (2 * 3600_000)) * 2 * 3600_000;
    if (block >= start && block < start + 86_400_000) {
      out.push(buildDemoMatch(`demo:live:${block}`, TEAMS[0]!, TEAMS[1]!, block, now));
    }
    return out.sort((a, b) => a.kickoff.localeCompare(b.kickoff));
  }

  async matchesByDate(date: string, timezone: string) {
    return this.fixturesFor(date, timezone);
  }

  async match(id: string) {
    const now = this.now();
    const live = /^demo:live:(\d+)$/.exec(id);
    if (live) return buildDemoMatch(id, TEAMS[0]!, TEAMS[1]!, Number(live[1]), now);
    const m = /^demo:m:(\d{4}-\d{2}-\d{2}):(\d)$/.exec(id);
    if (!m) return null;
    return this.fixturesFor(m[1]!, 'Asia/Riyadh').find((x) => x.id === id) ?? null;
  }

  async standings(competitionId: string): Promise<StandingRow[]> {
    if (competitionId !== COMP.id) return [];
    const rand = seeded('standings');
    return TEAMS.map((team) => {
      const won = Math.floor(rand() * 10);
      const draw = Math.floor(rand() * 5);
      const lost = Math.floor(rand() * 8);
      return { position: 0, team, played: won + draw + lost, won, draw, lost, goalsFor: won * 2 + draw, goalsAgainst: lost * 2, points: won * 3 + draw };
    })
      .sort((a, b) => b.points - a.points)
      .map((r, i) => ({ ...r, position: i + 1 }));
  }

  async competitions() {
    return [COMP];
  }
  async team(id: string) {
    const t = TEAMS.find((x) => x.id === id);
    return t ? { ...t, venue: `${t.name} Arena (fictional)`, competitions: [COMP.id] } : null;
  }
  async teamMatches(id: string) {
    const out: Match[] = [];
    for (let d = -3; d <= 7; d++) {
      const date = new Date(this.now() + d * 86_400_000).toISOString().slice(0, 10);
      out.push(...this.fixturesFor(date, 'Asia/Riyadh').filter((m) => m.home.id === id || m.away.id === id));
    }
    return out;
  }
  async searchTeams(q: string) {
    const n = q.toLowerCase();
    return TEAMS.filter((t) => t.name.toLowerCase().includes(n));
  }
}
