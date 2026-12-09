export const CATEGORIES = ['cinema', 'football', 'social', 'system'] as const;
export type Category = (typeof CATEGORIES)[number];

export const CHANNELS = ['in_app', 'discord_dm', 'web_push'] as const;
export type Channel = (typeof CHANNELS)[number];

export const PRIORITIES = ['low', 'normal', 'high', 'critical'] as const;
export type Priority = (typeof PRIORITIES)[number];
export const PRIORITY_RANK: Record<Priority, number> = { low: 0, normal: 1, high: 2, critical: 3 };

export interface EventTypeDef {
  id: string;
  category: Category;
  label: { ar: string; en: string };
  defaultEnabled: boolean;
  defaultChannels: Channel[];
  priority: Priority;
  /** Reveals a result/score — blocked by Spoiler Protection. */
  spoiler?: boolean;
  /** Security-critical: can't be disabled by the user. */
  mandatory?: boolean;
  /** Only relevant when the subject title is followed / on the watchlist. */
  titleScoped?: boolean;
  /** Only relevant for followed teams/competitions (unless scope = all). */
  footballScoped?: boolean;
  /** Minutes before kickoff (reminder events). */
  leadMinutes?: number;
  /** A digest bundles notifications the user already chose to receive; it skips the per-type switch, digest mode and the daily limit. */
  digest?: boolean;
}

const d = (
  id: string,
  category: Category,
  ar: string,
  en: string,
  opts: Partial<Omit<EventTypeDef, 'id' | 'category' | 'label'>> = {},
): EventTypeDef => ({
  id,
  category,
  label: { ar, en },
  defaultEnabled: opts.defaultEnabled ?? false,
  defaultChannels: opts.defaultChannels ?? ['in_app'],
  priority: opts.priority ?? 'normal',
  ...opts,
});

export const EVENT_TYPES: EventTypeDef[] = [
  // Cinema
  d('cinema.movie_released', 'cinema', 'نزول فيلم جديد', 'New movie released', { defaultEnabled: false, priority: 'low' }),
  d('cinema.watchlist_available', 'cinema', 'توفر فيلم من قائمة الانتظار', 'Watchlist title became available', { defaultEnabled: true, titleScoped: true }),
  d('cinema.episode_released', 'cinema', 'نزول حلقة جديدة', 'New episode released', { defaultEnabled: true, titleScoped: true }),
  d('cinema.season_released', 'cinema', 'نزول موسم جديد', 'New season released', { defaultEnabled: true, titleScoped: true }),
  d('cinema.series_announced', 'cinema', 'إعلان مسلسل جديد', 'New series announced', { priority: 'low' }),
  d('cinema.release_date', 'cinema', 'موعد إصدار فيلم', 'Movie release date', { defaultEnabled: true, titleScoped: true }),
  d('cinema.trailer', 'cinema', 'صدور تريلر جديد', 'New trailer', { titleScoped: true, priority: 'low' }),
  d('cinema.genre_content', 'cinema', 'محتوى جديد من نوعك المفضل', 'New content in a favorite genre', { priority: 'low' }),
  d('cinema.party_started', 'cinema', 'بدء جلسة مشاهدة جماعية', 'Watch party started', { defaultEnabled: true }),
  d('cinema.party_invite', 'cinema', 'دعوة للمشاهدة', 'Watch invitation', { defaultEnabled: true, defaultChannels: ['in_app', 'discord_dm'], priority: 'high' }),
  d('cinema.movie_night_reminder', 'cinema', 'تذكير بليلة السينما', 'Movie night reminder', { defaultEnabled: true, defaultChannels: ['in_app', 'discord_dm'] }),
  d('cinema.weekly_digest', 'cinema', 'ملخص أسبوعي للأفلام والمسلسلات', 'Weekly movies & series digest', { defaultEnabled: true, priority: 'low', digest: true }),

  // Football
  d('football.kickoff', 'football', 'بداية المباراة', 'Kick-off', { defaultEnabled: true, footballScoped: true }),
  d('football.reminder_5', 'football', 'قبل المباراة بـ 5 دقائق', '5 minutes before kick-off', { footballScoped: true, leadMinutes: 5 }),
  d('football.reminder_15', 'football', 'قبل المباراة بـ 15 دقيقة', '15 minutes before kick-off', { defaultEnabled: true, footballScoped: true, leadMinutes: 15, defaultChannels: ['in_app', 'discord_dm'] }),
  d('football.reminder_30', 'football', 'قبل المباراة بـ 30 دقيقة', '30 minutes before kick-off', { footballScoped: true, leadMinutes: 30 }),
  d('football.reminder_60', 'football', 'قبل المباراة بساعة', '1 hour before kick-off', { footballScoped: true, leadMinutes: 60 }),
  d('football.lineups', 'football', 'إعلان التشكيلة', 'Lineups announced', { footballScoped: true }),
  d('football.goal', 'football', 'تسجيل هدف', 'Goal', { defaultEnabled: true, footballScoped: true, spoiler: true, priority: 'high' }),
  d('football.goal_cancelled', 'football', 'إلغاء هدف', 'Goal disallowed', { defaultEnabled: true, footballScoped: true, spoiler: true }),
  d('football.red_card', 'football', 'بطاقة حمراء', 'Red card', { footballScoped: true, spoiler: true }),
  d('football.half_time', 'football', 'نهاية الشوط الأول', 'Half-time', { footballScoped: true, spoiler: true }),
  d('football.second_half', 'football', 'بداية الشوط الثاني', 'Second half started', { footballScoped: true }),
  d('football.full_time', 'football', 'نهاية المباراة', 'Full-time', { defaultEnabled: true, footballScoped: true, spoiler: true }),
  d('football.result', 'football', 'نتيجة المباراة', 'Match result', { footballScoped: true, spoiler: true }),
  d('football.postponed', 'football', 'تأجيل المباراة', 'Match postponed', { defaultEnabled: true, footballScoped: true, priority: 'high' }),
  d('football.rescheduled', 'football', 'تغيير موعد المباراة', 'Match rescheduled', { defaultEnabled: true, footballScoped: true }),
  d('football.broadcast_changed', 'football', 'تغيير القنوات الناقلة', 'Broadcast channels changed', { footballScoped: true, priority: 'low' }),
  d('football.daily_digest', 'football', 'الملخص الرياضي اليومي', 'Daily football digest', { priority: 'low', digest: true }),

  // Social
  d('social.friend_party_started', 'social', 'بدأ أحد الأصدقاء جلسة مشاهدة', 'A friend started a watch party', { defaultEnabled: true }),
  d('social.party_invite', 'social', 'تمت دعوتي إلى جلسة', 'I was invited to a party', { defaultEnabled: true, defaultChannels: ['in_app', 'discord_dm'], priority: 'high' }),
  d('social.friends_gathered', 'social', 'اجتمع عدد من الأصدقاء للمشاهدة', 'Friends gathered to watch'),
  d('social.interested_title_started', 'social', 'بدأ عرض فيلم كنت مهتمًا به', 'A title you wanted started in a party', { defaultEnabled: true, titleScoped: true }),
  d('social.team_party_started', 'social', 'بدأت جلسة لمباراة فريقي المفضل', 'Party started for my team', { defaultEnabled: true, footballScoped: true }),
  d('social.party_threshold', 'social', 'وصل عدد المشاركين إلى العدد المطلوب', 'Party reached the participant goal'),
  d('social.cinema_night_started', 'social', 'بدأت ليلة سينما مجدولة', 'Scheduled movie night started', { defaultEnabled: true, defaultChannels: ['in_app', 'discord_dm'] }),
  d('social.friend_voice_join', 'social', 'دخل صديق محدد إلى روم صوتي', 'A specific friend joined voice'),

  // System
  d('system.update', 'system', 'تحديثات المنصة', 'Platform updates', { defaultEnabled: true, priority: 'low' }),
  d('system.feature', 'system', 'مميزات جديدة', 'New features', { defaultEnabled: true, priority: 'low' }),
  d('system.maintenance', 'system', 'الصيانة المجدولة', 'Scheduled maintenance', { defaultEnabled: true }),
  d('system.provider_down', 'system', 'توقف أحد المصادر', 'A provider went down'),
  d('system.provider_up', 'system', 'عودة أحد المصادر للعمل', 'A provider recovered'),
  d('system.security', 'system', 'تنبيهات الحساب الأمنية', 'Account security alerts', { defaultEnabled: true, mandatory: true, priority: 'critical', defaultChannels: ['in_app', 'discord_dm'] }),
  d('system.announcement', 'system', 'الإعلانات الإدارية', 'Admin announcements', { defaultEnabled: true }),
];

export const EVENT_TYPE_MAP: ReadonlyMap<string, EventTypeDef> = new Map(EVENT_TYPES.map((e) => [e.id, e]));

export function getEventType(id: string): EventTypeDef {
  const def = EVENT_TYPE_MAP.get(id);
  if (!def) throw new Error(`Unknown notification event type: ${id}`);
  return def;
}

export const REMINDER_LEADS = EVENT_TYPES.filter((e) => e.leadMinutes).map((e) => ({
  type: e.id,
  lead: e.leadMinutes!,
}));
