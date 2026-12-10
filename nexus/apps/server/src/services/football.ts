import { and, eq, inArray } from 'drizzle-orm';
import { localDate, type Match, type NotificationEvent, type Preferences, type StandingRow, type TeamRef, rankResults } from '@nexus/shared';
import type { DB } from '../db/client.js';
import * as s from '../db/schema.js';
import type { Cache } from '../lib/cache.js';
import type { ProviderRegistry } from '../providers/registry.js';
import type { FootballProvider } from '../providers/types.js';

export interface DayResult {
  date: string;
  matches: Match[];
  stale: boolean;
  updatedAt: string | null;
  providers: string[];
  emptyReason?: 'no_provider' | 'providers_down';
}

/** Arabic aliases so «الهلال» finds "Al Hilal" etc. (used by unified search). */
export const TEAM_ALIASES: Record<string, string[]> = {
  'al hilal': ['الهلال', 'هلال'],
  'al nassr': ['النصر', 'نصر'],
  'al ittihad': ['الاتحاد', 'اتحاد'],
  'al ahli': ['الأهلي', 'اهلي'],
  'al shabab': ['الشباب'],
  'al ettifaq': ['الاتفاق'],
  'al taawoun': ['التعاون'],
  'al fateh': ['الفتح'],
  'real madrid': ['ريال مدريد', 'الريال'],
  barcelona: ['برشلونة', 'برشلونه', 'البرسا'],
  'manchester city': ['مانشستر سيتي', 'السيتي'],
  'manchester united': ['مانشستر يونايتد', 'اليونايتد'],
  liverpool: ['ليفربول'],
  arsenal: ['أرسنال', 'ارسنال'],
  chelsea: ['تشيلسي'],
  'bayern': ['بايرن ميونخ', 'البايرن'],
  juventus: ['يوفنتوس'],
  'inter': ['إنتر ميلان', 'الانتر'],
  'ac milan': ['ميلان'],
  'paris saint-germain': ['باريس سان جيرمان', 'باريس'],
};

export function aliasesFor(name: string): string[] {
  const n = name.toLowerCase();
  for (const [k, v] of Object.entries(TEAM_ALIASES)) if (n.includes(k)) return v;
  return [];
}

/** Remove anything that reveals a result for spoiler-protected users. */
export function redactMatch(m: Match): Match {
  return {
    ...m,
    score: null,
    events: (m.events ?? []).filter((e) => e.type === 'substitution' || e.type === 'yellow').map((e) => ({ ...e, player: e.type === 'yellow' ? e.player : e.player })),
    stats: [],
    minute: m.status === 'finished' ? null : m.minute,
    // status stays: knowing a match is finished is not a spoiler; the result is.
  };
}

export function spoilerFor(prefs: Preferences, matchId: string, now = Date.now()): boolean {
  const sp = prefs.spoiler;
  if (!sp.enabled) return false;
  if (sp.until && Date.parse(sp.until) <= now) return false;
  return !sp.revealedMatchIds.includes(matchId);
}

const isLiveish = (m: Match) => m.status === 'live' || m.status === 'half_time';

export class FootballService {
  private emit: (e: NotificationEvent) => Promise<void> = async () => undefined;
  private lastDetailPoll = new Map<string, number>();
  shedLoad = false;

  constructor(
    private readonly db: DB,
    private readonly cache: Cache,
    private readonly providers: ProviderRegistry,
    private readonly now: () => number = Date.now,
  ) {}

  setEmitter(fn: (e: NotificationEvent) => Promise<void>) {
    this.emit = fn;
  }

  private providerFor(id: string): FootballProvider | undefined {
    return this.providers.football().find((p) => p.handles(id));
  }

  async day(date: string, timezone: string): Promise<DayResult> {
    const providers = this.providers.football();
    if (providers.length === 0) return { date, matches: [], stale: false, updatedAt: null, providers: [], emptyReason: 'no_provider' };
    const all: Match[] = [];
    let stale = false;
    let failures = 0;
    for (const p of providers) {
      const key = `fb:day:${p.id}:${date}:${timezone}`;
      const prev = await this.cache.get<Match[]>(key);
      const live = prev?.value.some(isLiveish) ?? false;
      const soon = prev?.value.some((m) => m.status === 'scheduled' && Date.parse(m.kickoff) - this.now() < 20 * 60_000 && Date.parse(m.kickoff) > this.now() - 3 * 3600_000) ?? false;
      const idle = p.idlePollSeconds ?? 15 * 60;
      const isToday = date === localDate(new Date(this.now()), timezone);
      // Other days change rarely: refresh them 3× less often than today.
      const ttl = live ? p.livePollSeconds : soon ? Math.max(60, p.livePollSeconds) : isToday ? idle : idle * 3;
      try {
        const res = await this.cache.wrap(key, this.shedLoad ? ttl * 3 : ttl, () => this.providers.call(p.id, () => p.matchesByDate(date, timezone)), 7 * 86400);
        stale ||= res.stale;
        all.push(...res.value);
      } catch {
        failures++;
      }
    }
    // Local-day filter (providers return UTC days)
    const matches = all
      .filter((m) => localDate(new Date(m.kickoff), timezone) === date)
      .sort((a, b) => a.kickoff.localeCompare(b.kickoff));
    const updatedAt = matches.reduce<string | null>((acc, m) => (!acc || m.updatedAt > acc ? m.updatedAt : acc), null);
    return {
      date,
      matches,
      stale,
      updatedAt,
      providers: providers.map((p) => p.id),
      emptyReason: matches.length === 0 && failures === providers.length ? 'providers_down' : undefined,
    };
  }

  async match(id: string): Promise<{ match: Match | null; stale: boolean }> {
    const p = this.providerFor(id);
    if (!p) {
      const row = await this.db.query.matches.findFirst({ where: eq(s.matches.id, id) });
      return { match: (row?.data as Match) ?? null, stale: true };
    }
    const cached = await this.cache.get<Match>(`fb:match:${id}`);
    const ttl = cached?.value && isLiveish(cached.value) ? p.livePollSeconds : 10 * 60;
    try {
      const { value, stale } = await this.cache.wrap(`fb:match:${id}`, ttl, async () => {
        const m = await this.providers.call(p.id, () => p.match(id));
        if (!m) throw new Error('not found');
        return m;
      });
      return { match: value, stale };
    } catch {
      const row = await this.db.query.matches.findFirst({ where: eq(s.matches.id, id) });
      return { match: (row?.data as Match) ?? null, stale: true };
    }
  }

  async standings(competitionId: string): Promise<{ rows: StandingRow[]; stale: boolean }> {
    const p = this.providerFor(competitionId);
    if (!p) return { rows: [], stale: false };
    try {
      const { value, stale } = await this.cache.wrap(`fb:standings:${competitionId}`, 60 * 60, () => this.providers.call(p.id, () => p.standings(competitionId)));
      return { rows: value, stale };
    } catch {
      return { rows: [], stale: true };
    }
  }

  async competitions() {
    const out: Array<{ id: string; name: string; emblem?: string | null; country?: string; provider: string }> = [];
    for (const p of this.providers.football()) {
      try {
        const { value } = await this.cache.wrap(`fb:comps:${p.id}`, 24 * 3600, () => this.providers.call(p.id, () => p.competitions()));
        out.push(...value.map((c) => ({ ...c, provider: p.id })));
      } catch {
        /* provider down — skip */
      }
    }
    return out;
  }

  async team(id: string) {
    const p = this.providerFor(id);
    if (!p) return null;
    try {
      const [team, matches] = await Promise.all([
        this.cache.wrap(`fb:team:${id}`, 24 * 3600, () => this.providers.call(p.id, () => p.team(id))),
        this.cache.wrap(`fb:teammatches:${id}`, 30 * 60, () => this.providers.call(p.id, () => p.teamMatches(id))),
      ]);
      return { team: team.value, matches: matches.value, stale: team.stale || matches.stale };
    } catch {
      return null;
    }
  }

  async searchTeams(q: string): Promise<TeamRef[]> {
    const out: TeamRef[] = [];
    // Local knowledge first: teams already seen in stored matches (+ Arabic aliases)
    const rows = await this.db.select({ data: s.matches.data }).from(s.matches).limit(2000);
    const teams = new Map<string, TeamRef>();
    for (const r of rows) {
      const m = r.data as Match;
      teams.set(m.home.id, m.home);
      teams.set(m.away.id, m.away);
    }
    const local = rankResults(q, [...teams.values()].map((t) => ({ ...t, fields: [t.name, t.shortName, ...aliasesFor(t.name)] })), 10);
    out.push(...local.map(({ fields: _f, score: _s, ...t }) => t as TeamRef));
    for (const p of this.providers.football()) {
      try {
        const { value } = await this.cache.wrap(`fb:teamsearch:${p.id}:${q.toLowerCase()}`, 24 * 3600, () => this.providers.call(p.id, () => p.searchTeams(q)));
        for (const t of value) if (!out.some((o) => o.id === t.id)) out.push(t);
      } catch {
        /* ignore */
      }
    }
    return out.slice(0, 20);
  }

  // ---------- follows ----------

  async follows(userId: string) {
    return this.db.select().from(s.footballFollows).where(eq(s.footballFollows.userId, userId));
  }
  async follow(userId: string, kind: 'team' | 'competition', refId: string, name: string, crest?: string | null) {
    await this.db.insert(s.footballFollows).values({ userId, kind, refId, name: name.slice(0, 100), crest: crest ?? null }).onConflictDoNothing();
  }
  async unfollow(userId: string, kind: 'team' | 'competition', refId: string) {
    await this.db.delete(s.footballFollows).where(and(eq(s.footballFollows.userId, userId), eq(s.footballFollows.kind, kind), eq(s.footballFollows.refId, refId)));
  }

  // ---------- live tick: diff snapshots → idempotent events ----------

  async tick(now = this.now()): Promise<{ checked: number; emitted: number }> {
    const tz = 'Asia/Riyadh';
    const dates = [localDate(new Date(now), tz, -1), localDate(new Date(now), tz), localDate(new Date(now), tz, 1)];
    const matches: Match[] = [];
    for (const d of dates) matches.push(...(await this.day(d, tz)).matches);
    const followed = await this.db.select({ kind: s.footballFollows.kind, refId: s.footballFollows.refId }).from(s.footballFollows);
    const followedIds = new Set(followed.map((f) => f.refId));
    let emitted = 0;
    const relevant = matches.filter((m) => followedIds.has(m.home.id) || followedIds.has(m.away.id) || followedIds.has(m.competition.id) || m.demo);

    for (let m of relevant) {
      // Live matches with followers: poll detail for events/lineups (respecting provider budgets).
      const p = this.providerFor(m.id);
      const needsDetail = p && (isLiveish(m) || (m.status === 'scheduled' && Date.parse(m.kickoff) - now < 70 * 60_000 && Date.parse(m.kickoff) > now));
      if (p && needsDetail && !this.shedLoad) {
        const last = this.lastDetailPoll.get(m.id) ?? 0;
        if (now - last >= p.livePollSeconds * 1000) {
          this.lastDetailPoll.set(m.id, now);
          const d = await this.match(m.id).catch(() => null);
          if (d?.match) m = d.match;
        }
      }
      emitted += await this.diffAndEmit(m, now);
    }
    return { checked: relevant.length, emitted };
  }

  private async diffAndEmit(m: Match, now: number): Promise<number> {
    const prevRow = await this.db.query.matches.findFirst({ where: eq(s.matches.id, m.id) });
    const prev = prevRow?.data as Match | undefined;
    await this.db
      .insert(s.matches)
      .values({ id: m.id, provider: m.provider, competitionId: m.competition.id, homeId: m.home.id, awayId: m.away.id, kickoff: new Date(m.kickoff), status: m.status, data: m })
      .onConflictDoUpdate({ target: s.matches.id, set: { status: m.status, kickoff: new Date(m.kickoff), data: m, updatedAt: new Date() } });

    const events: NotificationEvent[] = [];
    const vs = `${m.home.name} × ${m.away.name}`;
    const base = (type: string, key: string, ar: [string, string], en: [string, string], spoiler = false): NotificationEvent => ({
      type,
      dedupeKey: `fb:${m.id}:${key}`,
      occurredAt: new Date(now).toISOString(),
      title: { ar: ar[0], en: en[0] },
      body: { ar: ar[1], en: en[1] },
      safe: spoiler ? { title: { ar: `تحديث في مباراة ${vs}`, en: `Update in ${vs}` }, body: { ar: 'افتح المركز الرياضي للتفاصيل', en: 'Open the Football Center for details' } } : undefined,
      subjects: { teamIds: [m.home.id, m.away.id], competitionId: m.competition.id, matchId: m.id },
      link: `/football/match/${encodeURIComponent(m.id)}`,
    });
    const score = () => `${m.score?.home ?? 0} - ${m.score?.away ?? 0}`;

    // Pre-match reminders (exact-time windows, expire at kickoff)
    if (m.status === 'scheduled') {
      const ko = Date.parse(m.kickoff);
      for (const lead of [60, 30, 15, 5]) {
        const due = ko - lead * 60_000;
        if (now >= due && now < due + 4 * 60_000) {
          events.push({ ...base(`football.reminder_${lead}`, `rem:${lead}`, [`⏰ ${vs}`, `تبدأ المباراة بعد ${lead} دقيقة`], [`⏰ ${vs}`, `Kick-off in ${lead} minutes`]), expiresAt: m.kickoff });
        }
      }
    }

    if (prev) {
      if (prev.status === 'scheduled' && m.status === 'live') events.push(base('football.kickoff', 'kickoff', [`⚽ بدأت المباراة`, vs], [`⚽ Kick-off`, vs]));
      if (prev.status !== 'half_time' && m.status === 'half_time') events.push(base('football.half_time', 'ht', [`نهاية الشوط الأول`, `${vs}: ${score()}`], ['Half-time', `${vs}: ${score()}`], true));
      if (prev.status === 'half_time' && m.status === 'live') events.push(base('football.second_half', '2h', ['بداية الشوط الثاني', vs], ['Second half underway', vs]));
      if (prev.status !== 'finished' && m.status === 'finished') {
        events.push(base('football.full_time', 'ft', ['🏁 نهاية المباراة', `${vs}: ${score()}`], ['🏁 Full-time', `${vs}: ${score()}`], true));
        events.push(base('football.result', 'result', [`النتيجة النهائية`, `${m.home.name} ${score()} ${m.away.name}`], ['Final result', `${m.home.name} ${score()} ${m.away.name}`], true));
      }
      if (prev.status !== 'postponed' && m.status === 'postponed') events.push({ ...base('football.postponed', 'postponed', ['تأجيل المباراة', vs], ['Match postponed', vs]), priority: 'high' });
      if (prev.kickoff !== m.kickoff && Math.abs(Date.parse(prev.kickoff) - Date.parse(m.kickoff)) > 5 * 60_000) {
        events.push(base('football.rescheduled', `resched:${m.kickoff}`, ['تغيير موعد المباراة', `${vs} — ${new Date(m.kickoff).toISOString()}`], ['Match rescheduled', `${vs} — ${m.kickoff}`]));
      }
      if (!prev.lineups && m.lineups) events.push(base('football.lineups', 'lineups', ['📋 إعلان التشكيلة', vs], ['📋 Lineups are out', vs]));
      const pb = JSON.stringify(prev.broadcasters ?? []);
      const nb = JSON.stringify(m.broadcasters ?? []);
      if (pb !== nb && (m.broadcasters?.length ?? 0) > 0) events.push(base('football.broadcast_changed', `bc:${nb.length}`, ['تغيير القنوات الناقلة', vs], ['Broadcast channels changed', vs]));

      const seen = new Set((prev.events ?? []).map((e) => e.id));
      for (const e of m.events ?? []) {
        if (seen.has(e.id)) continue;
        const team = e.teamId === m.home.id ? m.home.name : m.away.name;
        if (e.type === 'goal' || e.type === 'penalty_goal' || e.type === 'own_goal') {
          events.push({
            ...base('football.goal', `goal:${e.id}`, [`⚽ هدف لـ ${team}!`, `${e.player ?? ''} ${e.minute}' — ${vs}: ${score()}`], [`⚽ Goal for ${team}!`, `${e.player ?? ''} ${e.minute}' — ${vs}: ${score()}`], true),
            // Both clubs' followers care about a goal in their match, not only the scoring side's.
            subjects: { teamIds: [m.home.id, m.away.id], competitionId: m.competition.id, matchId: m.id },
          });
        } else if (e.type === 'goal_cancelled') {
          events.push(base('football.goal_cancelled', `nogoal:${e.id}`, [`❌ إلغاء هدف لـ ${team}`, `${e.detail ?? ''} — ${vs}`], [`❌ Goal disallowed for ${team}`, `${e.detail ?? ''} — ${vs}`], true));
        } else if (e.type === 'red') {
          events.push(base('football.red_card', `red:${e.id}`, [`🟥 بطاقة حمراء — ${team}`, `${e.player ?? ''} ${e.minute}'`], [`🟥 Red card — ${team}`, `${e.player ?? ''} ${e.minute}'`], true));
        }
      }
    }
    for (const e of events) await this.emit(e);
    return events.length;
  }

  async storedMatchesFor(teamIds: string[]) {
    if (teamIds.length === 0) return [];
    return this.db.select().from(s.matches).where(inArray(s.matches.homeId, teamIds));
  }
}
