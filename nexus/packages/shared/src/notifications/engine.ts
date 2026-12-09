import {
  type Category,
  type Channel,
  type Priority,
  CHANNELS,
  PRIORITY_RANK,
  getEventType,
} from './catalog.js';
import { inWindow, localParts, parseHm } from '../time.js';

export type Localized = { ar: string; en: string };

export interface NotificationEvent {
  type: string;
  /** Stable, unique key for idempotency (e.g. `match:123:goal:55:home`). */
  dedupeKey: string;
  occurredAt: string;
  priority?: Priority;
  title: Localized;
  body: Localized;
  /** Spoiler-free variant of title/body (used when spoiler protection is on). */
  safe?: { title: Localized; body: Localized };
  subjects?: {
    teamIds?: string[];
    competitionId?: string;
    matchId?: string;
    titleId?: string;
    kind?: 'movie' | 'series' | 'anime';
    genres?: string[];
    actorUserId?: string;
    friendIds?: string[];
    partyId?: string;
    count?: number;
  };
  /** When set, only these users may receive the event. */
  audience?: string[];
  /** Notification is meaningless after this time (e.g. a pre-match reminder). */
  expiresAt?: string;
  link?: string;
}

export type RuleMode = 'always' | 'only' | 'never';

export interface RuleConditions {
  teamIds?: string[];
  competitionIds?: string[];
  titleIds?: string[];
  genres?: string[];
  kinds?: Array<'movie' | 'series' | 'anime'>;
  friendIds?: string[];
  minCount?: number;
  /** Special: match any followed team. */
  favoriteTeams?: boolean;
}

export interface NotificationRule {
  id: string;
  name: string;
  enabled: boolean;
  mode: RuleMode;
  /** Empty array = any type within `categories` (or all, if categories empty). */
  eventTypes: string[];
  categories: Category[];
  conditions: RuleConditions;
  channels?: Channel[];
  priority?: Priority;
}

export interface TypePreference {
  enabled: boolean;
  channels: Channel[];
}

export interface QuietHours {
  enabled: boolean;
  start: string; // HH:MM local
  end: string;
  /** Allow high-priority notifications during quiet hours. */
  allowImportant: boolean;
}

export interface UserNotificationProfile {
  userId: string;
  timezone: string;
  locale: 'ar' | 'en';
  types: Record<string, TypePreference | undefined>;
  rules: NotificationRule[];
  quietHours: QuietHours;
  dndUntil?: string | null;
  mutedUntil?: string | null;
  allOptionalDisabled: boolean;
  dailyLimit?: number | null;
  sentToday: number;
  deliveryMode: Partial<Record<Category, 'instant' | 'digest'>>;
  footballScope: 'favorites' | 'all';
  follows: {
    teams: string[];
    competitions: string[];
    titles: string[];
    friends: string[];
  };
  interests: { genres: string[] };
  spoiler: { enabled: boolean; until?: string | null; revealedMatchIds: string[] };
}

export type DecisionAction = 'deliver' | 'defer' | 'digest' | 'suppress';

export interface Decision {
  action: DecisionAction;
  reason: string;
  channels: Channel[];
  priority: Priority;
  scheduledFor?: string;
  title: string;
  body: string;
}

export function defaultTypePreference(type: string): TypePreference {
  const def = getEventType(type);
  return { enabled: def.defaultEnabled, channels: [...def.defaultChannels] };
}

export function spoilerActive(profile: UserNotificationProfile, now: Date): boolean {
  if (!profile.spoiler.enabled) return false;
  if (profile.spoiler.until && new Date(profile.spoiler.until) <= now) return false;
  return true;
}

function intersects(a: readonly string[] | undefined, b: readonly string[] | undefined): boolean {
  if (!a || !b) return false;
  return a.some((x) => b.includes(x));
}

export function ruleAppliesToType(rule: NotificationRule, type: string, category: Category): boolean {
  if (rule.eventTypes.length > 0) return rule.eventTypes.includes(type);
  if (rule.categories.length > 0) return rule.categories.includes(category);
  return true;
}

/** All specified condition fields must match (AND); values inside a field are OR'd. */
export function conditionsMatch(
  c: RuleConditions,
  e: NotificationEvent,
  profile: UserNotificationProfile,
): boolean {
  const s = e.subjects ?? {};
  if (c.teamIds?.length && !intersects(c.teamIds, s.teamIds)) return false;
  if (c.favoriteTeams && !intersects(profile.follows.teams, s.teamIds)) return false;
  if (c.competitionIds?.length && !(s.competitionId && c.competitionIds.includes(s.competitionId))) return false;
  if (c.titleIds?.length && !(s.titleId && c.titleIds.includes(s.titleId))) return false;
  if (c.genres?.length && !intersects(c.genres, s.genres)) return false;
  if (c.kinds?.length && !(s.kind && c.kinds.includes(s.kind))) return false;
  if (c.friendIds?.length) {
    const actors = [...(s.friendIds ?? []), ...(s.actorUserId ? [s.actorUserId] : [])];
    if (!intersects(c.friendIds, actors)) return false;
  }
  if (c.minCount != null && (s.count ?? 0) < c.minCount) return false;
  return true;
}

function isRelevant(e: NotificationEvent, profile: UserNotificationProfile): { ok: boolean; reason?: string } {
  const def = getEventType(e.type);
  const s = e.subjects ?? {};
  if (s.actorUserId && s.actorUserId === profile.userId) return { ok: false, reason: 'self' };
  if (def.titleScoped && s.titleId && !profile.follows.titles.includes(s.titleId)) {
    return { ok: false, reason: 'title_not_followed' };
  }
  if (def.footballScoped && profile.footballScope === 'favorites') {
    const teamHit = intersects(profile.follows.teams, s.teamIds);
    const compHit = !!s.competitionId && profile.follows.competitions.includes(s.competitionId);
    if (!teamHit && !compHit) return { ok: false, reason: 'not_a_followed_team_or_competition' };
  }
  if (e.type === 'cinema.genre_content' && !intersects(profile.interests.genres, s.genres)) {
    return { ok: false, reason: 'genre_not_followed' };
  }
  return { ok: true };
}

function pickText(e: NotificationEvent, locale: 'ar' | 'en', safe: boolean) {
  const src = safe && e.safe ? e.safe : e;
  return { title: src.title[locale], body: src.body[locale] };
}

/** End of current quiet window as an absolute Date, or null if not in quiet hours now. */
export function quietWindowEnd(q: QuietHours, tz: string, now: Date): Date | null {
  if (!q.enabled) return null;
  const start = parseHm(q.start);
  const end = parseHm(q.end);
  const p = localParts(now, tz);
  const minute = p.hour * 60 + p.minute;
  if (!inWindow(minute, start, end)) return null;
  let delta = end - minute;
  if (delta <= 0) delta += 24 * 60;
  const out = new Date(now.getTime() + delta * 60_000);
  out.setUTCSeconds(0, 0);
  return out;
}

/**
 * Decide whether/how a single user receives an event. Pure and deterministic:
 * the server persists the decision with a (user, dedupeKey) unique key, so
 * replays (bot restart, provider refresh) never produce duplicates.
 */
export function decide(e: NotificationEvent, profile: UserNotificationProfile, now: Date): Decision {
  const def = getEventType(e.type);
  const priority: Priority = e.priority ?? def.priority;
  const spoilerOn = spoilerActive(profile, now) && !(e.subjects?.matchId && profile.spoiler.revealedMatchIds.includes(e.subjects.matchId));
  const text = pickText(e, profile.locale, spoilerOn);
  const base = { priority, ...text };
  const suppress = (reason: string): Decision => ({ action: 'suppress', reason, channels: [], ...base });

  if (e.audience && !e.audience.includes(profile.userId)) return suppress('not_in_audience');

  // Mandatory security alerts bypass every optional filter.
  if (def.mandatory) {
    return { action: 'deliver', reason: 'mandatory', channels: ['in_app', 'discord_dm'], ...base, priority: 'critical' };
  }

  if (e.expiresAt && new Date(e.expiresAt) <= now) return suppress('expired');
  if (profile.allOptionalDisabled) return suppress('all_optional_disabled');

  // Spoiler events (goals, results…) are withheld entirely: even a vague "match update" mid-game gives a goal away.
  // The `safe` wording is used for non-spoiler events (kick-off, line-ups) while protection is on.
  if (def.spoiler && spoilerOn) return suppress('spoiler_protection');

  const applicable = profile.rules.filter((r) => r.enabled && ruleAppliesToType(r, e.type, def.category));
  const never = applicable.find((r) => r.mode === 'never' && conditionsMatch(r.conditions, e, profile));
  if (never) return suppress(`rule_never:${never.id}`);

  const onlyRules = applicable.filter((r) => r.mode === 'only');
  if (onlyRules.length > 0 && !onlyRules.some((r) => conditionsMatch(r.conditions, e, profile))) {
    return suppress(`rule_only:${onlyRules[0]!.id}`);
  }

  const always = applicable.find((r) => r.mode === 'always' && conditionsMatch(r.conditions, e, profile));
  const pref = profile.types[e.type] ?? defaultTypePreference(e.type);

  if (!always) {
    if (!pref.enabled && !def.digest) return suppress('type_disabled');
    const rel = isRelevant(e, profile);
    if (!rel.ok) return suppress(rel.reason ?? 'not_relevant');
  } else if (e.subjects?.actorUserId === profile.userId) {
    return suppress('self');
  }

  const finalPriority: Priority = always?.priority ?? priority;
  let channels = (always?.channels?.length ? always.channels : pref.channels).filter((c) =>
    (CHANNELS as readonly string[]).includes(c),
  );
  if (channels.length === 0) channels = ['in_app'];
  const important = PRIORITY_RANK[finalPriority] >= PRIORITY_RANK.high;
  const result = (action: DecisionAction, reason: string, scheduledFor?: Date): Decision => ({
    action,
    reason,
    channels,
    ...base,
    priority: finalPriority,
    ...(scheduledFor ? { scheduledFor: scheduledFor.toISOString() } : {}),
  });

  if (profile.mutedUntil && new Date(profile.mutedUntil) > now) return { ...result('suppress', 'muted'), channels: [] };

  const deferUntil = (until: Date, reason: string): Decision => {
    if (e.expiresAt && new Date(e.expiresAt) <= until) return { ...result('suppress', `${reason}_expired`), channels: [] };
    return result('defer', reason, until);
  };

  if (profile.dndUntil && new Date(profile.dndUntil) > now && !(important && profile.quietHours.allowImportant)) {
    return deferUntil(new Date(profile.dndUntil), 'do_not_disturb');
  }

  const quietEnd = quietWindowEnd(profile.quietHours, profile.timezone, now);
  if (quietEnd && !(important && profile.quietHours.allowImportant)) {
    return deferUntil(quietEnd, 'quiet_hours');
  }

  if (def.digest) return result('deliver', 'digest');

  if (profile.deliveryMode[def.category] === 'digest' && !important) return result('digest', 'digest_mode');

  if (profile.dailyLimit != null && profile.sentToday >= profile.dailyLimit && !important) {
    return result('digest', 'daily_limit_reached');
  }

  return result('deliver', always ? `rule_always:${always.id}` : 'preference');
}
