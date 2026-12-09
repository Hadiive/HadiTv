import type { Episode, TitleDetail, TitleSummary } from '@nexus/shared';
import { fetchJson } from '../../lib/http.js';
import type { ListKind, ListOptions, MetadataProvider } from '../types.js';
import { proxImg } from './tmdb.js';

interface MazeShow {
  id: number;
  name: string;
  language?: string | null;
  genres?: string[];
  status?: string;
  premiered?: string | null;
  runtime?: number | null;
  averageRuntime?: number | null;
  rating?: { average?: number | null };
  weight?: number;
  image?: { medium?: string; original?: string } | null;
  summary?: string | null;
  externals?: { imdb?: string | null; thetvdb?: number | null };
  network?: { name?: string } | null;
  webChannel?: { name?: string } | null;
  _embedded?: {
    cast?: Array<{ person: { name: string; image?: { medium?: string } | null }; character: { name: string } }>;
    episodes?: MazeEpisode[];
    nextepisode?: MazeEpisode;
    crew?: Array<{ type: string; person: { name: string } }>;
  };
}
interface MazeEpisode {
  season: number;
  number: number | null;
  name: string;
  airdate?: string;
  runtime?: number | null;
  summary?: string | null;
  image?: { medium?: string; original?: string } | null;
  show?: MazeShow;
  _embedded?: { show?: MazeShow };
}

const stripHtml = (s?: string | null) => (s ?? '').replace(/<[^>]+>/g, '').trim();
const genreSlug = (g: string) => g.toLowerCase().replace(/\s+/g, '-');

/** TVmaze — free, keyless TV metadata (CC BY-SA). Used as fallback when TMDB is missing/down. */
export class TvmazeProvider implements MetadataProvider {
  readonly id = 'tvmaze';
  readonly name = 'TVmaze';
  readonly kind = 'metadata' as const;
  readonly description = {
    ar: 'بيانات المسلسلات ومواعيد الحلقات الجديدة مجانًا وبدون مفتاح (بديل عند تعطل TMDB).',
    en: 'Free, keyless TV metadata and episode schedules (fallback for TMDB).',
  };
  readonly requiresKey = false;
  readonly personal = false;
  readonly attribution = 'TV data from TVmaze.com (CC BY-SA 4.0)';
  readonly license = 'CC BY-SA 4.0';
  readonly rateLimit = '20 calls / 10 s';

  configured() {
    return true;
  }
  handles(id: string) {
    return id.startsWith('tvmaze:');
  }
  private get<T>(path: string) {
    return fetchJson<T>(`https://api.tvmaze.com${path}`, { timeoutMs: 8000 });
  }
  async healthCheck() {
    await this.get('/shows/1');
  }

  private toSummary(s: MazeShow): TitleSummary {
    const genres = (s.genres ?? []).map(genreSlug);
    const anime = genres.includes('anime') || (s.language === 'Japanese' && genres.includes('animation'));
    return {
      id: `tvmaze:series:${s.id}`,
      kind: anime ? 'anime' : 'series',
      title: s.name,
      originalTitle: s.name,
      year: s.premiered ? Number(s.premiered.slice(0, 4)) : undefined,
      overview: stripHtml(s.summary),
      genres,
      rating: s.rating?.average ?? undefined,
      voteCount: s.weight ? s.weight * 10 : undefined,
      popularity: s.weight,
      language: s.language ?? undefined,
      releaseDate: s.premiered ?? undefined,
      images: { poster: proxImg('tvmaze', s.image?.medium), backdrop: proxImg('tvmaze', s.image?.original) },
      source: 'tvmaze',
    };
  }

  async list(list: ListKind, opts: ListOptions): Promise<TitleSummary[]> {
    if (opts.kind === 'movie') return [];
    if (list === 'new_episodes' || list === 'latest' || list === 'trending') {
      const date = new Date().toISOString().slice(0, 10);
      const eps = await this.get<MazeEpisode[]>(`/schedule/web?date=${date}`);
      const shows = new Map<number, MazeShow>();
      for (const e of eps) {
        const show = e._embedded?.show ?? e.show;
        if (show && (show.weight ?? 0) >= 60) shows.set(show.id, show);
      }
      return [...shows.values()].sort((a, b) => (b.weight ?? 0) - (a.weight ?? 0)).slice(0, 20).map((s) => this.toSummary(s));
    }
    return [];
  }

  async search(query: string): Promise<TitleSummary[]> {
    const res = await this.get<Array<{ score: number; show: MazeShow }>>(`/search/shows?q=${encodeURIComponent(query)}`);
    return res.map((r) => this.toSummary(r.show));
  }

  async externalIds(id: string) {
    const show = await this.get<MazeShow>(`/shows/${this.num(id)}`);
    return { imdb: show.externals?.imdb ?? null };
  }

  private num(id: string) {
    const n = id.split(':')[2] ?? '';
    if (!/^\d+$/.test(n)) throw new Error('bad tvmaze id');
    return n;
  }

  async detail(id: string): Promise<TitleDetail | null> {
    const s = await this.get<MazeShow>(`/shows/${this.num(id)}?embed[]=cast&embed[]=episodes&embed[]=nextepisode&embed[]=crew`);
    const base = this.toSummary(s);
    const eps = s._embedded?.episodes ?? [];
    const seasons = new Map<number, number>();
    for (const e of eps) seasons.set(e.season, (seasons.get(e.season) ?? 0) + 1);
    const next = s._embedded?.nextepisode;
    return {
      ...base,
      runtime: s.averageRuntime ?? s.runtime ?? undefined,
      status: s.status,
      cast: (s._embedded?.cast ?? []).slice(0, 18).map((c) => ({ name: c.person.name, character: c.character.name, photo: proxImg('tvmaze', c.person.image?.medium) })),
      directors: (s._embedded?.crew ?? []).filter((c) => c.type === 'Creator').map((c) => c.person.name),
      trailer: null,
      seasons: [...seasons.entries()].map(([season, count]) => ({ season, name: `Season ${season}`, episodeCount: count })),
      similar: [],
      watchProviders: null,
      attribution: [this.attribution],
      nextEpisode: next ? { season: next.season, episode: next.number ?? 0, title: next.name, airDate: next.airdate } : null,
    };
  }

  async season(id: string, season: number): Promise<Episode[]> {
    const eps = await this.get<MazeEpisode[]>(`/shows/${this.num(id)}/episodes`);
    return eps
      .filter((e) => e.season === season && e.number != null)
      .map((e) => ({ season: e.season, episode: e.number!, title: e.name, airDate: e.airdate, runtime: e.runtime ?? undefined, overview: stripHtml(e.summary), still: proxImg('tvmaze', e.image?.medium) }));
  }

  async genres() {
    return [];
  }
}
