import type { Episode, Kind, TitleDetail, TitleSummary, WatchProviderOffer } from '@nexus/shared';
import { fetchJson } from '../../lib/http.js';
import type { ListKind, ListOptions, MetadataProvider } from '../types.js';

/** Image path → same-origin proxied URL (works inside Discord Activity CSP). */
export function proxImg(hostKey: string, path: string | null | undefined, size = ''): string | null {
  if (!path) return null;
  const clean = path.replace(/^https?:\/\/[^/]+/, '').replace(/^\/+/, '');
  return `/api/img/${hostKey}/${size ? `${size}/` : ''}${clean}`;
}

const GENRES: Record<number, string> = {
  28: 'action', 12: 'adventure', 16: 'animation', 35: 'comedy', 80: 'crime', 99: 'documentary', 18: 'drama',
  10751: 'family', 14: 'fantasy', 36: 'history', 27: 'horror', 10402: 'music', 9648: 'mystery', 10749: 'romance',
  878: 'science-fiction', 10770: 'tv-movie', 53: 'thriller', 10752: 'war', 37: 'western',
  10759: 'action', 10762: 'family', 10763: 'news', 10764: 'reality', 10765: 'science-fiction', 10766: 'drama',
  10767: 'talk', 10768: 'war',
};
const GENRE_TO_ID: Record<string, number> = Object.fromEntries(
  Object.entries(GENRES).filter(([id]) => Number(id) < 10759).map(([id, slug]) => [slug, Number(id)]),
);

export const GENRE_LABELS: Record<string, { ar: string; en: string }> = {
  action: { ar: 'أكشن', en: 'Action' }, adventure: { ar: 'مغامرة', en: 'Adventure' }, animation: { ar: 'رسوم متحركة', en: 'Animation' },
  comedy: { ar: 'كوميديا', en: 'Comedy' }, crime: { ar: 'جريمة', en: 'Crime' }, documentary: { ar: 'وثائقي', en: 'Documentary' },
  drama: { ar: 'دراما', en: 'Drama' }, family: { ar: 'عائلي', en: 'Family' }, fantasy: { ar: 'فانتازيا', en: 'Fantasy' },
  history: { ar: 'تاريخي', en: 'History' }, horror: { ar: 'رعب', en: 'Horror' }, music: { ar: 'موسيقى', en: 'Music' },
  mystery: { ar: 'غموض', en: 'Mystery' }, romance: { ar: 'رومانسي', en: 'Romance' }, 'science-fiction': { ar: 'خيال علمي', en: 'Science Fiction' },
  thriller: { ar: 'إثارة', en: 'Thriller' }, war: { ar: 'حرب', en: 'War' }, western: { ar: 'غربي', en: 'Western' },
  reality: { ar: 'واقعي', en: 'Reality' }, anime: { ar: 'أنمي', en: 'Anime' },
};

interface TmdbItem {
  id: number;
  media_type?: 'movie' | 'tv' | 'person';
  title?: string;
  name?: string;
  original_title?: string;
  original_name?: string;
  overview?: string;
  poster_path?: string | null;
  backdrop_path?: string | null;
  genre_ids?: number[];
  genres?: Array<{ id: number; name: string }>;
  vote_average?: number;
  vote_count?: number;
  popularity?: number;
  original_language?: string;
  release_date?: string;
  first_air_date?: string;
  known_for?: TmdbItem[];
}

export class TmdbProvider implements MetadataProvider {
  readonly id = 'tmdb';
  readonly name = 'TMDB';
  readonly kind = 'metadata' as const;
  readonly description = {
    ar: 'قاعدة بيانات الأفلام والمسلسلات (معلومات، صور، ممثلين، منصات المشاهدة في السعودية).',
    en: 'Movie & TV metadata (info, images, cast, Saudi watch providers).',
  };
  readonly requiresKey = true;
  readonly personal = false;
  readonly attribution = 'This product uses the TMDB API but is not endorsed or certified by TMDB.';
  readonly rateLimit = '~40 req/s';

  constructor(
    private readonly token: string | undefined,
    private readonly region = 'SA',
  ) {}

  configured() {
    return !!this.token;
  }
  handles(id: string) {
    return id.startsWith('tmdb:');
  }

  private async get<T>(path: string, params: Record<string, string | number | undefined> = {}): Promise<T> {
    if (!this.token) throw new Error('TMDB not configured');
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '') qs.set(k, String(v));
    return fetchJson<T>(`https://api.themoviedb.org/3${path}?${qs}`, {
      headers: { authorization: `Bearer ${this.token}` },
      timeoutMs: 8000,
    });
  }

  async healthCheck() {
    await this.get('/configuration');
  }

  private lang(locale: 'ar' | 'en') {
    return locale === 'ar' ? 'ar-SA' : 'en-US';
  }

  private toSummary(it: TmdbItem, fallbackType?: 'movie' | 'tv'): TitleSummary | null {
    const type = it.media_type ?? fallbackType;
    if (type !== 'movie' && type !== 'tv') return null;
    const genreIds = it.genre_ids ?? it.genres?.map((g) => g.id) ?? [];
    const genres = [...new Set(genreIds.map((g) => GENRES[g]).filter((g): g is string => !!g))];
    const isAnime = genreIds.includes(16) && it.original_language === 'ja';
    if (isAnime) genres.push('anime');
    const kind: Kind = isAnime ? 'anime' : type === 'movie' ? 'movie' : 'series';
    const date = it.release_date || it.first_air_date || undefined;
    return {
      id: `tmdb:${type}:${it.id}`,
      kind,
      title: it.title ?? it.name ?? '',
      originalTitle: it.original_title ?? it.original_name,
      year: date ? Number(date.slice(0, 4)) : undefined,
      overview: it.overview,
      genres,
      rating: it.vote_average,
      voteCount: it.vote_count,
      popularity: it.popularity,
      language: it.original_language,
      releaseDate: date,
      images: { poster: proxImg('tmdb', it.poster_path, 'w342'), backdrop: proxImg('tmdb', it.backdrop_path, 'w1280') },
      source: 'tmdb',
    };
  }

  private parseId(id: string): { type: 'movie' | 'tv'; tmdbId: string } {
    const [, type, tmdbId] = id.split(':');
    if ((type !== 'movie' && type !== 'tv') || !tmdbId || !/^\d+$/.test(tmdbId)) throw new Error('bad tmdb id');
    return { type, tmdbId };
  }

  async list(list: ListKind, opts: ListOptions): Promise<TitleSummary[]> {
    const language = this.lang(opts.locale);
    const page = opts.page ?? 1;
    const type: 'movie' | 'tv' = opts.kind === 'series' || opts.kind === 'anime' ? 'tv' : 'movie';
    let path: string;
    const params: Record<string, string | number | undefined> = { language, page, region: this.region };
    switch (list) {
      case 'trending':
        path = opts.kind ? `/trending/${type}/week` : '/trending/all/week';
        break;
      case 'popular':
        path = `/${type}/popular`;
        break;
      case 'top_rated':
        path = `/${type}/top_rated`;
        break;
      case 'upcoming':
        path = '/movie/upcoming';
        break;
      case 'latest':
        path = type === 'movie' ? '/movie/now_playing' : '/tv/on_the_air';
        break;
      case 'new_episodes':
        path = '/tv/on_the_air';
        break;
      case 'arabic':
        path = `/discover/${type}`;
        Object.assign(params, { with_original_language: 'ar', sort_by: 'popularity.desc' });
        break;
      case 'anime':
        path = '/discover/tv';
        Object.assign(params, { with_genres: 16, with_original_language: 'ja', sort_by: 'popularity.desc' });
        break;
    }
    if (opts.genre && GENRE_TO_ID[opts.genre] && path.startsWith('/discover') === false && list === 'popular') {
      path = `/discover/${type}`;
      Object.assign(params, { with_genres: GENRE_TO_ID[opts.genre], sort_by: 'popularity.desc' });
    }
    if (opts.year) params[type === 'movie' ? 'primary_release_year' : 'first_air_date_year'] = opts.year;
    if (opts.language && path.startsWith('/discover')) params.with_original_language = opts.language;
    if (opts.sort === 'rating' && path.startsWith('/discover')) Object.assign(params, { sort_by: 'vote_average.desc', 'vote_count.gte': 200 });
    const res = await this.get<{ results: TmdbItem[] }>(path, params);
    const fallback = list === 'anime' || list === 'new_episodes' ? 'tv' : type;
    return res.results.map((r) => this.toSummary(r, fallback)).filter((x): x is TitleSummary => !!x);
  }

  async search(query: string, opts: { locale: 'ar' | 'en'; kind?: Kind }): Promise<TitleSummary[]> {
    const res = await this.get<{ results: TmdbItem[] }>('/search/multi', { query, language: this.lang(opts.locale), include_adult: 'false' });
    const out: TitleSummary[] = [];
    for (const r of res.results) {
      if (r.media_type === 'person') {
        for (const k of r.known_for ?? []) {
          const s = this.toSummary(k);
          if (s) out.push(s);
        }
      } else {
        const s = this.toSummary(r);
        if (s) out.push(s);
      }
    }
    return opts.kind ? out.filter((s) => s.kind === opts.kind) : out;
  }

  async people(query: string, opts: { locale: 'ar' | 'en' }) {
    const res = await this.get<{ results: Array<TmdbItem & { name: string }> }>('/search/person', { query, language: this.lang(opts.locale) });
    return res.results.slice(0, 5).map((p) => ({
      name: p.name,
      knownFor: (p.known_for ?? []).map((k) => this.toSummary(k)).filter((x): x is TitleSummary => !!x),
    }));
  }

  async externalIds(id: string) {
    const { type, tmdbId } = this.parseId(id);
    const res = await this.get<{ imdb_id?: string | null }>(`/${type}/${tmdbId}/external_ids`);
    return { imdb: res.imdb_id ?? null };
  }

  async detail(id: string, opts: { locale: 'ar' | 'en'; region: string }): Promise<TitleDetail | null> {
    const { type, tmdbId } = this.parseId(id);
    type Full = TmdbItem & {
      runtime?: number;
      episode_run_time?: number[];
      tagline?: string;
      status?: string;
      credits?: { cast: Array<{ name: string; character?: string; profile_path?: string | null }>; crew: Array<{ name: string; job: string }> };
      created_by?: Array<{ name: string }>;
      videos?: { results: Array<{ site: string; key: string; type: string; name: string; iso_639_1?: string }> };
      similar?: { results: TmdbItem[] };
      recommendations?: { results: TmdbItem[] };
      seasons?: Array<{ season_number: number; name: string; episode_count: number; air_date?: string }>;
      next_episode_to_air?: { season_number: number; episode_number: number; name: string; air_date?: string; overview?: string } | null;
      'watch/providers'?: { results: Record<string, { link?: string; flatrate?: Prov[]; rent?: Prov[]; buy?: Prov[]; free?: Prov[]; ads?: Prov[] }> };
    };
    type Prov = { provider_name: string; logo_path?: string | null };
    const full = await this.get<Full>(`/${type}/${tmdbId}`, {
      language: this.lang(opts.locale),
      append_to_response: 'credits,videos,similar,recommendations,watch/providers',
      include_video_language: `${opts.locale},en,null`,
    });
    const base = this.toSummary(full, type);
    if (!base) return null;
    const trailer =
      full.videos?.results.find((v) => v.site === 'YouTube' && v.type === 'Trailer') ??
      full.videos?.results.find((v) => v.site === 'YouTube');
    const wp = full['watch/providers']?.results?.[opts.region];
    const offers: WatchProviderOffer[] = [];
    if (wp) {
      for (const t of ['flatrate', 'free', 'ads', 'rent', 'buy'] as const) {
        for (const p of wp[t] ?? []) offers.push({ provider: p.provider_name, type: t, logo: proxImg('tmdb', p.logo_path, 'w92'), link: wp.link });
      }
    }
    const similar = [...(full.recommendations?.results ?? []), ...(full.similar?.results ?? [])]
      .map((s) => this.toSummary(s, type))
      .filter((x): x is TitleSummary => !!x)
      .filter((v, i, a) => a.findIndex((x) => x.id === v.id) === i)
      .slice(0, 18);
    return {
      ...base,
      runtime: full.runtime ?? full.episode_run_time?.[0],
      tagline: full.tagline,
      status: full.status,
      cast: (full.credits?.cast ?? []).slice(0, 18).map((c) => ({ name: c.name, character: c.character, photo: proxImg('tmdb', c.profile_path, 'w185') })),
      directors: type === 'movie' ? (full.credits?.crew ?? []).filter((c) => c.job === 'Director').map((c) => c.name) : (full.created_by ?? []).map((c) => c.name),
      trailer: trailer ? { site: 'youtube', key: trailer.key, name: trailer.name } : null,
      seasons: full.seasons?.filter((s) => s.season_number > 0).map((s) => ({ season: s.season_number, name: s.name, episodeCount: s.episode_count, airDate: s.air_date })),
      similar,
      watchProviders: offers.length ? { region: opts.region, offers, attribution: 'Watch provider data by JustWatch' } : null,
      attribution: [this.attribution, ...(offers.length ? ['Watch provider data by JustWatch'] : [])],
      nextEpisode: full.next_episode_to_air
        ? { season: full.next_episode_to_air.season_number, episode: full.next_episode_to_air.episode_number, title: full.next_episode_to_air.name, airDate: full.next_episode_to_air.air_date, overview: full.next_episode_to_air.overview }
        : null,
    };
  }

  async season(id: string, season: number, opts: { locale: 'ar' | 'en' }): Promise<Episode[]> {
    const { tmdbId } = this.parseId(id);
    const res = await this.get<{ episodes: Array<{ season_number: number; episode_number: number; name: string; overview?: string; air_date?: string; runtime?: number; still_path?: string | null }> }>(
      `/tv/${tmdbId}/season/${season}`,
      { language: this.lang(opts.locale) },
    );
    return res.episodes.map((e) => ({
      season: e.season_number,
      episode: e.episode_number,
      title: e.name,
      overview: e.overview,
      airDate: e.air_date,
      runtime: e.runtime,
      still: proxImg('tmdb', e.still_path, 'w300'),
    }));
  }

  async genres() {
    return Object.entries(GENRE_LABELS).map(([id, name]) => ({ id, name }));
  }
}
