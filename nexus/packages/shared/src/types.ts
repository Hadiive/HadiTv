import { z } from 'zod';
import { CATEGORIES, CHANNELS, PRIORITIES } from './notifications/catalog.js';
import type { Role } from './roles.js';

export type Kind = 'movie' | 'series' | 'anime';

/**
 * Availability is explicit: having metadata does NOT mean a title is playable.
 */
export type Availability =
  | 'playable' // an authorized, compatible source exists for this user
  | 'external' // available on an official external platform (e.g. via TMDB/JustWatch)
  | 'coming_soon'
  | 'unavailable';

export interface ImageSet {
  poster?: string | null;
  backdrop?: string | null;
  logo?: string | null;
}

export interface TitleSummary {
  id: string; // e.g. "tmdb:movie:157336", "tvmaze:series:82", "demo:movie:sintel"
  kind: Kind;
  title: string;
  originalTitle?: string;
  year?: number;
  overview?: string;
  genres: string[];
  rating?: number;
  voteCount?: number;
  popularity?: number;
  language?: string;
  releaseDate?: string;
  images: ImageSet;
  source: string; // provider id
  demo?: boolean;
}

export interface CastMember {
  name: string;
  character?: string;
  photo?: string | null;
}

export interface Episode {
  season: number;
  episode: number;
  title: string;
  overview?: string;
  airDate?: string;
  runtime?: number;
  still?: string | null;
}

export interface Season {
  season: number;
  name: string;
  episodeCount: number;
  airDate?: string;
}

export interface WatchProviderOffer {
  provider: string;
  type: 'flatrate' | 'rent' | 'buy' | 'free' | 'ads';
  logo?: string | null;
  link?: string;
}

export interface TitleDetail extends TitleSummary {
  runtime?: number;
  tagline?: string;
  status?: string;
  cast: CastMember[];
  directors: string[];
  trailer?: { site: 'youtube' | 'url'; key: string; name?: string } | null;
  seasons?: Season[];
  similar: TitleSummary[];
  watchProviders: { region: string; offers: WatchProviderOffer[]; attribution: string } | null;
  attribution: string[];
  nextEpisode?: Episode | null;
}

export interface StreamSource {
  id: string;
  providerId: string;
  label: string;
  url?: string;
  externalUrl?: string;
  container?: string;
  mimeType?: string;
  videoCodec?: string;
  audioCodec?: string;
  qualities?: number[];
  subtitles: Array<{ id: string; lang: string; label: string; url: string; format: 'vtt' | 'srt' }>;
  externalOnly?: boolean;
  drm?: boolean;
  personal?: boolean; // tied to this user's own account; never shared
  license?: string;
  intro?: { start: number; end: number } | null;
  recap?: { start: number; end: number } | null;
}

export interface TeamRef {
  id: string;
  name: string;
  shortName?: string;
  crest?: string | null;
}

export type MatchStatus = 'scheduled' | 'live' | 'half_time' | 'finished' | 'postponed' | 'cancelled' | 'suspended';

export interface MatchEvent {
  id: string;
  minute: number;
  extra?: number;
  type: 'goal' | 'own_goal' | 'penalty_goal' | 'goal_cancelled' | 'yellow' | 'red' | 'substitution' | 'var' | 'penalty_missed';
  teamId: string;
  player?: string;
  assist?: string;
  detail?: string;
}

export interface Match {
  id: string;
  provider: string;
  competition: { id: string; name: string; emblem?: string | null; country?: string };
  home: TeamRef;
  away: TeamRef;
  kickoff: string;
  status: MatchStatus;
  minute?: number | null;
  score?: { home: number | null; away: number | null; halfTime?: { home: number | null; away: number | null }; penalties?: { home: number; away: number } | null } | null;
  venue?: string | null;
  referee?: string | null;
  broadcasters?: Array<{ name: string; url?: string; official: boolean }>;
  events?: MatchEvent[];
  stats?: Array<{ key: string; home: number | string; away: number | string }>;
  lineups?: { home: string[]; away: string[]; formationHome?: string; formationAway?: string } | null;
  updatedAt: string;
  demo?: boolean;
}

export interface StandingRow {
  position: number;
  team: TeamRef;
  played: number;
  won: number;
  draw: number;
  lost: number;
  goalsFor: number;
  goalsAgainst: number;
  points: number;
  form?: string;
}

export interface Me {
  id: string;
  discordId: string;
  username: string;
  displayName: string;
  avatarUrl: string | null;
  role: Role;
  status: 'active' | 'pending' | 'disabled';
  onboarded: boolean;
  locale: 'ar' | 'en';
  timezone: string;
}

// ---------- Validation schemas shared by API & UI ----------

export const HOME_SECTIONS = [
  'continue',
  'featured',
  'trending',
  'popular_movies',
  'popular_series',
  'latest',
  'upcoming',
  'new_episodes',
  'because_you_watched',
  'recommended',
  'top_rated',
  'anime',
  'arabic',
  'football_today',
  'live_matches',
  'upcoming_parties',
  'friends_watching',
  'watchlist',
  'hidden_gems',
] as const;
export type HomeSection = (typeof HOME_SECTIONS)[number];

export const preferencesSchema = z.object({
  locale: z.enum(['ar', 'en']),
  timezone: z.string().min(1).max(64),
  genres: z.array(z.string().max(40)).max(40),
  kinds: z.array(z.enum(['movie', 'series', 'anime'])).max(3),
  homeLayout: z.object({
    order: z.array(z.enum(HOME_SECTIONS)),
    hidden: z.array(z.enum(HOME_SECTIONS)),
  }),
  playback: z.object({
    autoplayNext: z.boolean(),
    skipIntro: z.boolean(),
    defaultSpeed: z.number().min(0.25).max(2),
    preferredQuality: z.enum(['auto', '2160', '1080', '720', '480']),
    subtitleLang: z.string().max(10).nullable(),
    audioLang: z.string().max(10).nullable(),
    subtitleSize: z.enum(['s', 'm', 'l']),
  }),
  privacy: z.object({
    historyEnabled: z.boolean(),
    /** Separate from watch history: remember recent searches. */
    searchHistoryEnabled: z.boolean(),
    showActivity: z.boolean(),
    hideCurrentlyWatching: z.boolean(),
    useForGroupRecs: z.boolean(),
    allowVoiceRadar: z.boolean(),
  }),
  spoiler: z.object({
    enabled: z.boolean(),
    until: z.string().datetime().nullable(),
    revealedMatchIds: z.array(z.string().max(80)).max(200),
  }),
});
export type Preferences = z.infer<typeof preferencesSchema>;

export const DEFAULT_PREFERENCES: Preferences = {
  locale: 'ar',
  timezone: 'Asia/Riyadh',
  genres: [],
  kinds: ['movie', 'series'],
  homeLayout: { order: [...HOME_SECTIONS], hidden: [] },
  playback: {
    autoplayNext: true,
    skipIntro: false,
    defaultSpeed: 1,
    preferredQuality: 'auto',
    subtitleLang: 'ar',
    audioLang: null,
    subtitleSize: 'm',
  },
  privacy: {
    historyEnabled: true,
    searchHistoryEnabled: true,
    showActivity: true,
    hideCurrentlyWatching: false,
    useForGroupRecs: true,
    allowVoiceRadar: false,
  },
  spoiler: { enabled: false, until: null, revealedMatchIds: [] },
};

const hm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

export const notificationSettingsSchema = z.object({
  types: z.record(z.string(), z.object({ enabled: z.boolean(), channels: z.array(z.enum(CHANNELS)).max(3) })),
  quietHours: z.object({ enabled: z.boolean(), start: hm, end: hm, allowImportant: z.boolean() }),
  dndUntil: z.string().datetime().nullable(),
  mutedUntil: z.string().datetime().nullable(),
  allOptionalDisabled: z.boolean(),
  dailyLimit: z.number().int().min(1).max(500).nullable(),
  deliveryMode: z.object({
    cinema: z.enum(['instant', 'digest']).optional(),
    football: z.enum(['instant', 'digest']).optional(),
    social: z.enum(['instant', 'digest']).optional(),
    system: z.enum(['instant', 'digest']).optional(),
  }),
  footballScope: z.enum(['favorites', 'all']),
  digests: z.object({
    footballDailyAt: hm.nullable(),
    cinemaWeeklyDay: z.number().int().min(0).max(6).nullable(),
    cinemaWeeklyAt: hm,
  }),
});
export type NotificationSettings = z.infer<typeof notificationSettingsSchema>;

export const DEFAULT_NOTIFICATION_SETTINGS: NotificationSettings = {
  types: {},
  quietHours: { enabled: false, start: '01:00', end: '10:00', allowImportant: false },
  dndUntil: null,
  mutedUntil: null,
  allOptionalDisabled: false,
  dailyLimit: null,
  deliveryMode: {},
  footballScope: 'favorites',
  digests: { footballDailyAt: null, cinemaWeeklyDay: 5, cinemaWeeklyAt: '18:00' },
};

export const ruleSchema = z.object({
  name: z.string().min(1).max(80),
  enabled: z.boolean().default(true),
  mode: z.enum(['always', 'only', 'never']),
  eventTypes: z.array(z.string().max(60)).max(60),
  categories: z.array(z.enum(CATEGORIES)).max(4),
  conditions: z.object({
    teamIds: z.array(z.string().max(80)).max(50).optional(),
    competitionIds: z.array(z.string().max(80)).max(50).optional(),
    titleIds: z.array(z.string().max(120)).max(50).optional(),
    genres: z.array(z.string().max(40)).max(30).optional(),
    kinds: z.array(z.enum(['movie', 'series', 'anime'])).max(3).optional(),
    friendIds: z.array(z.string().max(80)).max(50).optional(),
    minCount: z.number().int().min(1).max(100).optional(),
    favoriteTeams: z.boolean().optional(),
  }),
  channels: z.array(z.enum(CHANNELS)).max(3).optional(),
  priority: z.enum(PRIORITIES).optional(),
});
export type RuleInput = z.infer<typeof ruleSchema>;

export const PARTY_TYPES = ['friends', 'invite_only', 'private', 'scheduled', 'football', 'movie_night', 'marathon'] as const;
export type PartyType = (typeof PARTY_TYPES)[number];

export const createPartySchema = z.object({
  name: z.string().min(1).max(80),
  type: z.enum(PARTY_TYPES),
  visibility: z.enum(['friends', 'invite_only', 'private']),
  mode: z.enum(['host', 'democracy']),
  memberControl: z.boolean().default(false),
  titleId: z.string().max(120).nullable(),
  season: z.number().int().min(0).max(500).nullable().optional(),
  episode: z.number().int().min(0).max(5000).nullable().optional(),
  matchId: z.string().max(120).nullable().optional(),
  scheduledAt: z.string().datetime().nullable().optional(),
  maxParticipants: z.number().int().min(2).max(50).default(12),
  chatEnabled: z.boolean().default(true),
  invite: z.array(z.string().uuid()).max(50).default([]),
  guildId: z.string().max(32).nullable().optional(),
  createVoiceChannel: z.boolean().default(false),
});
export type CreatePartyInput = z.infer<typeof createPartySchema>;

export const progressSchema = z.object({
  titleId: z.string().min(1).max(120),
  season: z.number().int().min(0).max(500).default(0),
  episode: z.number().int().min(0).max(5000).default(0),
  position: z.number().min(0).max(60 * 60 * 24),
  duration: z.number().min(0).max(60 * 60 * 24),
  subtitleLang: z.string().max(10).nullable().optional(),
  audioLang: z.string().max(10).nullable().optional(),
});
