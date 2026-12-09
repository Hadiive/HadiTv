import { describe, expect, it } from 'vitest';
import {
  applyControl,
  checkCompatibility,
  correctDrift,
  decide,
  detectContainer,
  editDistance,
  estimateClockOffset,
  expectedPosition,
  initialState,
  matchScore,
  normalizeText,
  quietWindowEnd,
  recommend,
  recommendForGroup,
  buildGenreWeights,
  can,
  canAssignRole,
  inWindow,
  parseHm,
  nextLocalTime,
  localParts,
  EVENT_TYPES,
  type NotificationEvent,
  type UserNotificationProfile,
  type RuntimeCapabilities,
} from '../src/index.js';

const baseProfile = (over: Partial<UserNotificationProfile> = {}): UserNotificationProfile => ({
  userId: 'u1',
  timezone: 'Asia/Riyadh',
  locale: 'ar',
  types: {},
  rules: [],
  quietHours: { enabled: false, start: '01:00', end: '10:00', allowImportant: false },
  allOptionalDisabled: false,
  sentToday: 0,
  deliveryMode: {},
  footballScope: 'favorites',
  follows: { teams: ['hilal'], competitions: [], titles: ['tv:1'], friends: [] },
  interests: { genres: ['drama'] },
  spoiler: { enabled: false, revealedMatchIds: [] },
  ...over,
});

const goal = (teams = ['hilal', 'nassr'], comp = 'spl'): NotificationEvent => ({
  type: 'football.goal',
  dedupeKey: 'm1:goal:1',
  occurredAt: '2026-01-01T18:00:00Z',
  title: { ar: 'هدف! الهلال 1-0', en: 'Goal! 1-0' },
  body: { ar: 'سجل اللاعب', en: 'scored' },
  safe: { title: { ar: 'تحديث مباراة', en: 'Match update' }, body: { ar: '—', en: '—' } },
  subjects: { teamIds: teams, competitionId: comp, matchId: 'm1' },
});

// 18:00 UTC = 21:00 Riyadh (outside default quiet hours 01-10)
const NOW = new Date('2026-01-01T18:00:00Z');

describe('notification engine', () => {
  it('delivers goal for followed team', () => {
    const d = decide(goal(), baseProfile(), NOW);
    expect(d.action).toBe('deliver');
    expect(d.title).toContain('الهلال');
  });

  it('ignores matches of unfollowed teams in favorites scope', () => {
    expect(decide(goal(['ittihad', 'ahli']), baseProfile(), NOW).action).toBe('suppress');
    expect(decide(goal(['ittihad', 'ahli']), baseProfile({ footballScope: 'all' }), NOW).action).toBe('deliver');
  });

  it('spoiler protection suppresses goals unless match revealed', () => {
    const p = baseProfile({ spoiler: { enabled: true, revealedMatchIds: [] } });
    expect(decide(goal(), p, NOW)).toMatchObject({ action: 'suppress', reason: 'spoiler_protection' });
    p.spoiler.revealedMatchIds = ['m1'];
    expect(decide(goal(), p, NOW).action).toBe('deliver');
  });

  it('spoiler protection expires', () => {
    const p = baseProfile({ spoiler: { enabled: true, until: '2025-12-31T00:00:00Z', revealedMatchIds: [] } });
    expect(decide(goal(), p, NOW).action).toBe('deliver');
  });

  it('spoiler-safe text is used for non-spoiler football events', () => {
    const e: NotificationEvent = { ...goal(), type: 'football.kickoff' };
    const d = decide(e, baseProfile({ spoiler: { enabled: true, revealedMatchIds: [] } }), NOW);
    expect(d.action).toBe('deliver');
    expect(d.title).toBe('تحديث مباراة');
  });

  it('digests are delivered even when the digest type is off by default and the user is in digest mode', () => {
    const e: NotificationEvent = { type: 'football.daily_digest', dedupeKey: 'digest:1', occurredAt: NOW.toISOString(), title: { ar: 'ملخص', en: 'Digest' }, body: { ar: '-', en: '-' }, audience: ['u1'] };
    const p = baseProfile({ deliveryMode: { football: 'digest' }, dailyLimit: 1, sentToday: 5 });
    expect(decide(e, p, NOW)).toMatchObject({ action: 'deliver', reason: 'digest' });
    expect(decide(e, baseProfile({ mutedUntil: '2026-01-02T00:00:00Z' }), NOW).action).toBe('suppress');
  });

  it('"only" rule restricts to a team', () => {
    const p = baseProfile({
      footballScope: 'all',
      rules: [{ id: 'r1', name: 'Hilal only', enabled: true, mode: 'only', eventTypes: [], categories: ['football'], conditions: { teamIds: ['hilal'] } }],
    });
    expect(decide(goal(['hilal', 'x']), p, NOW).action).toBe('deliver');
    expect(decide(goal(['a', 'b']), p, NOW).reason).toBe('rule_only:r1');
  });

  it('"never" rule blocks a competition and wins over always', () => {
    const p = baseProfile({
      rules: [
        { id: 'n', name: 'no ligue 1', enabled: true, mode: 'never', eventTypes: [], categories: ['football'], conditions: { competitionIds: ['FL1'] } },
        { id: 'a', name: 'always hilal', enabled: true, mode: 'always', eventTypes: [], categories: ['football'], conditions: { teamIds: ['hilal'] } },
      ],
    });
    expect(decide(goal(['hilal', 'psg'], 'FL1'), p, NOW).reason).toBe('rule_never:n');
  });

  it('"always" rule overrides a disabled type and sets channels', () => {
    const p = baseProfile({
      types: { 'football.reminder_15': { enabled: false, channels: ['in_app'] } },
      rules: [{ id: 'rm', name: 'RM 15', enabled: true, mode: 'always', eventTypes: ['football.reminder_15'], categories: [], conditions: { teamIds: ['realmadrid'] }, channels: ['discord_dm'] }],
    });
    const e: NotificationEvent = { ...goal(['realmadrid', 'barca'], 'PD'), type: 'football.reminder_15' };
    const d = decide(e, p, NOW);
    expect(d.action).toBe('deliver');
    expect(d.channels).toEqual(['discord_dm']);
  });

  it('min friends rule', () => {
    const p = baseProfile({
      rules: [{ id: 'g', name: '3 friends', enabled: true, mode: 'always', eventTypes: ['social.friends_gathered'], categories: [], conditions: { minCount: 3 } }],
    });
    const e = (count: number): NotificationEvent => ({
      type: 'social.friends_gathered',
      dedupeKey: `g${count}`,
      occurredAt: NOW.toISOString(),
      title: { ar: 'تجمع', en: 'Gathered' },
      body: { ar: '', en: '' },
      subjects: { count },
    });
    expect(decide(e(2), p, NOW).action).toBe('suppress');
    expect(decide(e(3), p, NOW).action).toBe('deliver');
  });

  it('never sends a notification about own action', () => {
    const e: NotificationEvent = {
      type: 'social.friend_party_started',
      dedupeKey: 'p1',
      occurredAt: NOW.toISOString(),
      title: { ar: 'جلسة', en: 'Party' },
      body: { ar: '', en: '' },
      subjects: { actorUserId: 'u1' },
    };
    expect(decide(e, baseProfile(), NOW).reason).toBe('self');
  });

  it('quiet hours defer to end of window, important allowed when opted-in', () => {
    // 23:00 UTC = 02:00 Riyadh, inside 01:00-10:00
    const night = new Date('2026-01-01T23:00:00Z');
    const p = baseProfile({ quietHours: { enabled: true, start: '01:00', end: '10:00', allowImportant: false } });
    const d = decide(goal(), p, night);
    expect(d.action).toBe('defer');
    expect(d.scheduledFor).toBe('2026-01-02T07:00:00.000Z'); // 10:00 Riyadh
    p.quietHours.allowImportant = true;
    expect(decide(goal(), p, night).action).toBe('deliver'); // goal is high priority
  });

  it('reminder that would expire during quiet hours is dropped', () => {
    const night = new Date('2026-01-01T23:00:00Z');
    const p = baseProfile({ quietHours: { enabled: true, start: '01:00', end: '10:00', allowImportant: false } });
    const e: NotificationEvent = { ...goal(), type: 'football.reminder_15', expiresAt: '2026-01-02T00:00:00Z' };
    p.types['football.reminder_15'] = { enabled: true, channels: ['in_app'] };
    expect(decide(e, p, night).reason).toBe('quiet_hours_expired');
  });

  it('mute, all-optional-disabled, and mandatory security alerts', () => {
    expect(decide(goal(), baseProfile({ mutedUntil: '2027-01-01T00:00:00Z' }), NOW).reason).toBe('muted');
    expect(decide(goal(), baseProfile({ allOptionalDisabled: true }), NOW).reason).toBe('all_optional_disabled');
    const sec: NotificationEvent = { type: 'system.security', dedupeKey: 's', occurredAt: NOW.toISOString(), title: { ar: 'أمان', en: 'Security' }, body: { ar: '', en: '' } };
    const d = decide(sec, baseProfile({ allOptionalDisabled: true, mutedUntil: '2027-01-01T00:00:00Z' }), NOW);
    expect(d.action).toBe('deliver');
    expect(d.priority).toBe('critical');
  });

  it('daily limit routes low/normal priority to digest', () => {
    const e: NotificationEvent = { ...goal(), type: 'football.kickoff' };
    expect(decide(e, baseProfile({ dailyLimit: 5, sentToday: 5 }), NOW).action).toBe('digest');
  });

  it('title-scoped events need a followed title', () => {
    const e = (titleId: string): NotificationEvent => ({ type: 'cinema.episode_released', dedupeKey: titleId, occurredAt: NOW.toISOString(), title: { ar: 'حلقة', en: 'Ep' }, body: { ar: '', en: '' }, subjects: { titleId } });
    expect(decide(e('tv:1'), baseProfile(), NOW).action).toBe('deliver');
    expect(decide(e('tv:2'), baseProfile(), NOW).reason).toBe('title_not_followed');
  });

  it('audience restriction', () => {
    const e: NotificationEvent = { type: 'social.party_invite', dedupeKey: 'i', occurredAt: NOW.toISOString(), title: { ar: 'دعوة', en: 'Invite' }, body: { ar: '', en: '' }, audience: ['u2'] };
    expect(decide(e, baseProfile(), NOW).reason).toBe('not_in_audience');
  });

  it('catalog ids are unique', () => {
    expect(new Set(EVENT_TYPES.map((e) => e.id)).size).toBe(EVENT_TYPES.length);
  });
});

describe('time helpers', () => {
  it('windows across midnight', () => {
    expect(inWindow(parseHm('02:00'), parseHm('23:00'), parseHm('07:00'))).toBe(true);
    expect(inWindow(parseHm('12:00'), parseHm('23:00'), parseHm('07:00'))).toBe(false);
    expect(quietWindowEnd({ enabled: false, start: '00:00', end: '23:00', allowImportant: false }, 'UTC', NOW)).toBeNull();
  });
  it('next local time', () => {
    const t = nextLocalTime(new Date('2026-01-01T06:00:00Z'), 'Asia/Riyadh', parseHm('12:00'));
    expect(t.toISOString()).toBe('2026-01-01T09:00:00.000Z');
    const p = localParts(t, 'Asia/Riyadh');
    expect(p.hour).toBe(12);
  });
});

describe('sync', () => {
  it('expected position advances while playing', () => {
    const s = applyControl(initialState(0), { kind: 'play', position: 10 }, 1000);
    expect(expectedPosition(s, 3000)).toBeCloseTo(12);
    const paused = applyControl(s, { kind: 'pause' }, 5000);
    expect(paused.position).toBeCloseTo(14);
    expect(expectedPosition(paused, 99_000)).toBeCloseTo(14);
    expect(paused.seq).toBe(2);
  });
  it('drift correction tiers', () => {
    expect(correctDrift(10.1, 10).action).toBe('none');
    const r = correctDrift(11, 10);
    expect(r.action).toBe('rate');
    expect(r.rate).toBeLessThan(1);
    expect(correctDrift(5, 10)).toMatchObject({ action: 'seek', seekTo: 10 });
  });
  it('clock offset median of fastest samples', () => {
    const { offset } = estimateClockOffset([
      { t0: 0, server: 1050, t1: 100 },
      { t0: 200, server: 1240, t1: 280 },
      { t0: 400, server: 2000, t1: 1400 }, // slow outlier
    ]);
    expect(offset).toBeGreaterThan(990);
    expect(offset).toBeLessThan(1010);
  });
});

describe('search', () => {
  it('normalizes arabic letter forms and diacritics', () => {
    expect(normalizeText('الهِلَال')).toBe('الهلال');
    expect(normalizeText('أحمد')).toBe(normalizeText('احمد'));
    expect(normalizeText('مدرسة')).toBe(normalizeText('مدرسه'));
  });
  it('typo tolerance', () => {
    expect(editDistance('interstellar', 'intersteller')).toBe(1);
    expect(matchScore('intersteler', ['Interstellar'])).toBeGreaterThan(30);
    expect(matchScore('هلال', ['الهلال'])).toBeGreaterThanOrEqual(70);
    expect(matchScore('zzzz', ['Interstellar'])).toBe(0);
  });
});

describe('recommendations', () => {
  const cands = [
    { id: 'a', kind: 'movie' as const, genres: ['drama'], rating: 8, voteCount: 1000, popularity: 50 },
    { id: 'b', kind: 'movie' as const, genres: ['horror'], rating: 8, voteCount: 1000, popularity: 50 },
    { id: 'c', kind: 'movie' as const, genres: ['comedy'], rating: 7, voteCount: 1000, popularity: 50 },
  ];
  it('ranks by genre affinity and excludes seen', () => {
    const s = { favoriteGenres: ['drama'], genreWeights: buildGenreWeights([], ['drama']), excluded: new Set<string>() };
    expect(recommend(cands, s)[0]!.id).toBe('a');
    expect(recommend(cands, { ...s, excluded: new Set(['a']) }).map((c) => c.id)).not.toContain('a');
  });
  it('group recs favour fairness', () => {
    const m1 = { favoriteGenres: [], genreWeights: { horror: 1, comedy: 0.5 }, excluded: new Set<string>() };
    const m2 = { favoriteGenres: [], genreWeights: { horror: -1, comedy: 0.5 }, excluded: new Set<string>() };
    expect(recommendForGroup(cands, [m1, m2])[0]!.id).toBe('c');
  });
});

describe('compatibility', () => {
  const caps = (over: Partial<RuntimeCapabilities> = {}): RuntimeCapabilities => ({
    runtime: 'browser',
    mse: true,
    nativeHls: false,
    canPlay: (m) => !m.includes('hvc1') && !m.includes('ac-3') && !m.includes('ec-3'),
    ...over,
  });
  it('detects containers', () => {
    expect(detectContainer('https://x/a.m3u8?t=1')).toBe('hls');
    expect(detectContainer('https://x/a.mkv')).toBe('mkv');
  });
  it('explains incompatibility', () => {
    const r = checkCompatibility({ url: 'https://x/a.mkv', videoCodec: 'hevc', audioCodec: 'dts' }, caps());
    expect(r.playable).toBe(false);
    expect(r.reasons).toEqual(expect.arrayContaining(['container_not_supported', 'video_codec_not_supported', 'audio_codec_not_supported']));
  });
  it('hls via hls.js and activity host mapping', () => {
    expect(checkCompatibility({ url: 'https://x/a.m3u8' }, caps()).engine).toBe('hls.js');
    const r = checkCompatibility({ url: 'https://x/a.mp4', hostAllowed: false }, caps({ runtime: 'discord-activity' }));
    expect(r.reasons).toContain('host_not_mapped');
  });
  it('srt converts, ass unsupported', () => {
    const r = checkCompatibility({ url: 'https://x/a.mp4', subtitles: ['srt', 'ass'] }, caps());
    expect(r.subtitles).toEqual([
      { format: 'srt', supported: true, convert: true },
      { format: 'ass', supported: false, convert: false },
    ]);
  });
});

describe('rbac', () => {
  it('permissions', () => {
    expect(can('member', 'admin.view')).toBe(false);
    expect(can('moderator', 'announcements.send')).toBe(true);
    expect(can('moderator', 'announcements.everyone')).toBe(false);
    expect(canAssignRole('admin', 'member', 'moderator')).toBe(true);
    expect(canAssignRole('admin', 'member', 'admin')).toBe(false);
    expect(canAssignRole('admin', 'owner', 'member')).toBe(false);
    expect(canAssignRole('owner', 'admin', 'member')).toBe(true);
  });
});
