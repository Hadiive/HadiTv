import type {
  Episode,
  Kind,
  Match,
  StandingRow,
  StreamSource,
  TeamRef,
  TitleDetail,
  TitleSummary,
} from '@nexus/shared';

export type ProviderKind = 'metadata' | 'stream' | 'subtitle' | 'football' | 'external';

export interface ProviderInfo {
  id: string;
  name: string;
  kind: ProviderKind;
  description: { ar: string; en: string };
  /** Needs a platform-level API key (env). */
  requiresKey: boolean;
  /** Needs each user's own account/credentials. */
  personal: boolean;
  attribution?: string;
  license?: string;
  demo?: boolean;
  /** Rough rate limit for admin display. */
  rateLimit?: string;
}

export interface Provider extends ProviderInfo {
  configured(): boolean;
  healthCheck(): Promise<void>;
}

export type ListKind =
  | 'trending'
  | 'popular'
  | 'top_rated'
  | 'upcoming'
  | 'latest'
  | 'new_episodes'
  | 'arabic'
  | 'anime';

export interface ListOptions {
  kind?: Kind;
  page?: number;
  locale: 'ar' | 'en';
  genre?: string;
  year?: number;
  language?: string;
  sort?: 'popularity' | 'rating' | 'year';
}

export interface MetadataProvider extends Provider {
  kind: 'metadata';
  handles(id: string): boolean;
  list(list: ListKind, opts: ListOptions): Promise<TitleSummary[]>;
  search(query: string, opts: { locale: 'ar' | 'en'; kind?: Kind }): Promise<TitleSummary[]>;
  detail(id: string, opts: { locale: 'ar' | 'en'; region: string }): Promise<TitleDetail | null>;
  season(id: string, season: number, opts: { locale: 'ar' | 'en' }): Promise<Episode[]>;
  people?(query: string, opts: { locale: 'ar' | 'en' }): Promise<Array<{ name: string; knownFor: TitleSummary[] }>>;
  externalIds?(id: string): Promise<{ imdb?: string | null }>;
  genres(): Promise<Array<{ id: string; name: { ar: string; en: string } }>>;
}

export interface StreamContext {
  userId: string;
  title: TitleSummary;
  imdbId?: string | null;
  season: number;
  episode: number;
}

export interface StreamProvider extends Provider {
  kind: 'stream';
  /** Cheap check used for "Available to watch" badges without hitting networks. */
  knownPlayable?(titleId: string): boolean;
  streams(ctx: StreamContext): Promise<StreamSource[]>;
}

export interface FootballProvider extends Provider {
  kind: 'football';
  coverage: string[]; // competition ids it covers
  matchesByDate(date: string, timezone: string): Promise<Match[]>;
  match(id: string): Promise<Match | null>;
  standings(competitionId: string): Promise<StandingRow[]>;
  competitions(): Promise<Array<{ id: string; name: string; emblem?: string | null; country?: string }>>;
  team(id: string): Promise<(TeamRef & { venue?: string; founded?: number; competitions?: string[] }) | null>;
  teamMatches(id: string): Promise<Match[]>;
  searchTeams(q: string): Promise<TeamRef[]>;
  handles(id: string): boolean;
  /** Recommended polling interval for live matches (seconds). */
  livePollSeconds: number;
  /** Cache lifetime for a day's fixtures when nothing is live (seconds). Defaults to 15 minutes. */
  idlePollSeconds?: number;
}
