import { eq, inArray } from 'drizzle-orm';
import {
  normalizeText,
  rankResults,
  type Availability,
  type Episode,
  type Kind,
  type StreamSource,
  type TitleDetail,
  type TitleSummary,
} from '@nexus/shared';
import type { Config } from '../config.js';
import type { DB } from '../db/client.js';
import * as s from '../db/schema.js';
import type { Cache } from '../lib/cache.js';
import { notFound } from '../lib/errors.js';
import type { ProviderRegistry } from '../providers/registry.js';
import type { ListKind, MetadataProvider, StreamProvider } from '../providers/types.js';

export interface RowResult {
  items: TitleSummary[];
  provider: string | null;
  stale: boolean;
  /** Reason the row is empty (e.g. missing API key) for honest empty states. */
  emptyReason?: 'no_provider' | 'providers_down' | 'no_results';
}

const TTL = { list: 60 * 60, detail: 6 * 60 * 60, season: 6 * 60 * 60, search: 30 * 60 };

export class CatalogService {
  constructor(
    private readonly db: DB,
    private readonly cfg: Config,
    private readonly cache: Cache,
    private readonly providers: ProviderRegistry,
  ) {}

  private providerFor(id: string): MetadataProvider | undefined {
    return this.providers.metadata().find((p) => p.handles(id));
  }

  async row(list: ListKind, opts: { kind?: Kind; locale: 'ar' | 'en'; page?: number; genre?: string; year?: number; language?: string; sort?: 'popularity' | 'rating' | 'year' }): Promise<RowResult> {
    const providers = this.providers.metadata();
    if (providers.length === 0) return { items: [], provider: null, stale: false, emptyReason: 'no_provider' };
    const key = `row:${list}:${opts.kind ?? 'all'}:${opts.locale}:${opts.page ?? 1}:${opts.genre ?? ''}:${opts.year ?? ''}:${opts.language ?? ''}:${opts.sort ?? ''}`;
    try {
      const { value, stale } = await this.cache.wrap(key, TTL.list, async () => {
        const res = await this.providers.firstNonEmpty(providers, (p) => p.list(list, opts));
        if (res.value.length === 0 && res.errors.length > 0) throw new Error(res.errors.join('; '));
        return { items: res.value, provider: res.provider };
      });
      if (value.items.length) void this.remember(value.items);
      return { ...value, stale, emptyReason: value.items.length ? undefined : 'no_results' };
    } catch {
      return { items: [], provider: null, stale: false, emptyReason: 'providers_down' };
    }
  }

  /** Persist title snapshots: offline resilience + local search index. */
  async remember(items: TitleSummary[]) {
    for (const t of items.slice(0, 60)) {
      const searchText = normalizeText([t.title, t.originalTitle].filter(Boolean).join(' '));
      await this.db
        .insert(s.titles)
        .values({ id: t.id, kind: t.kind, source: t.source, title: t.title, originalTitle: t.originalTitle ?? null, year: t.year ?? null, genres: t.genres, popularity: t.popularity ?? null, rating: t.rating ?? null, summary: t, searchText })
        .onConflictDoUpdate({ target: s.titles.id, set: { title: t.title, popularity: t.popularity ?? null, rating: t.rating ?? null, summary: t, searchText, updatedAt: new Date() } })
        .catch(() => undefined);
    }
  }

  async summaries(ids: string[]): Promise<Map<string, TitleSummary>> {
    if (ids.length === 0) return new Map();
    const rows = await this.db.select({ id: s.titles.id, summary: s.titles.summary }).from(s.titles).where(inArray(s.titles.id, ids));
    return new Map(rows.map((r) => [r.id, r.summary as TitleSummary]));
  }

  async detail(id: string, locale: 'ar' | 'en'): Promise<TitleDetail & { stale?: boolean }> {
    const p = this.providerFor(id);
    const key = `detail:${id}:${locale}`;
    if (p) {
      try {
        const { value, stale } = await this.cache.wrap(key, TTL.detail, async () => {
          const d = await this.providers.call(p.id, () => p.detail(id, { locale, region: this.cfg.TMDB_REGION }));
          if (!d) throw notFound('title');
          return d;
        });
        await this.db
          .insert(s.titles)
          .values({ id, kind: value.kind, source: value.source, title: value.title, originalTitle: value.originalTitle ?? null, year: value.year ?? null, genres: value.genres, popularity: value.popularity ?? null, rating: value.rating ?? null, summary: stripDetail(value), detail: value, searchText: normalizeText(`${value.title} ${value.originalTitle ?? ''}`) })
          .onConflictDoUpdate({ target: s.titles.id, set: { detail: value, summary: stripDetail(value), updatedAt: new Date() } })
          .catch(() => undefined);
        return { ...value, stale };
      } catch (err) {
        if ((err as { status?: number }).status === 404) throw err;
      }
    }
    // Provider missing/down: serve the last stored snapshot, flagged stale.
    const row = await this.db.query.titles.findFirst({ where: eq(s.titles.id, id) });
    if (row?.detail) return { ...(row.detail as TitleDetail), stale: true };
    if (row) return { ...(row.summary as TitleSummary), cast: [], directors: [], similar: [], watchProviders: null, attribution: [], trailer: null, stale: true };
    throw notFound('title');
  }

  async season(id: string, season: number, locale: 'ar' | 'en'): Promise<Episode[]> {
    const p = this.providerFor(id);
    if (!p) return [];
    const { value } = await this.cache.wrap(`season:${id}:${season}:${locale}`, TTL.season, () => this.providers.call(p.id, () => p.season(id, season, { locale })));
    return value;
  }

  async imdbId(id: string): Promise<string | null> {
    const p = this.providerFor(id);
    if (!p?.externalIds) return null;
    try {
      const { value } = await this.cache.wrap(`ext:${id}`, 7 * 86400, () => this.providers.call(p.id, () => p.externalIds!(id)));
      return value.imdb ?? null;
    } catch {
      return null;
    }
  }

  /** Cheap availability for list badges (no network calls). */
  quickAvailability(t: TitleSummary): Availability | null {
    for (const sp of this.providers.streams()) if (sp.knownPlayable?.(t.id)) return 'playable';
    if (t.releaseDate && t.releaseDate > new Date().toISOString().slice(0, 10)) return 'coming_soon';
    return null;
  }

  /** Resolve authorised sources for *this* user. Sources are never shared between users. */
  async streams(userId: string, title: TitleSummary, season: number, episode: number): Promise<{ sources: StreamSource[]; errors: string[] }> {
    const imdbId = title.source === 'demo' ? null : await this.imdbId(title.id);
    const ctx = { userId, title, imdbId, season, episode };
    const errors: string[] = [];
    // The user's own library files come first: they are always playable here (no external host, no licence doubt).
    const providers = [...this.providers.streams()].sort((a, b) => Number(b.id === 'personal-library') - Number(a.id === 'personal-library'));
    const lists = await Promise.all(
      providers.map(async (p: StreamProvider) => {
        try {
          return await this.providers.call(p.id, () => p.streams(ctx));
        } catch (err) {
          errors.push(`${p.id}: ${(err as Error).message}`);
          return [];
        }
      }),
    );
    return { sources: lists.flat(), errors };
  }

  availability(detail: TitleDetail, sources: StreamSource[]): Availability {
    if (sources.some((x) => x.url && !x.externalOnly)) return 'playable';
    if (detail.watchProviders?.offers.length || sources.some((x) => x.externalOnly)) return 'external';
    if (detail.releaseDate && detail.releaseDate > new Date().toISOString().slice(0, 10)) return 'coming_soon';
    return 'unavailable';
  }

  /** Unified title search across providers + local index (typo tolerant). */
  async search(query: string, opts: { locale: 'ar' | 'en'; kind?: Kind }): Promise<{ titles: TitleSummary[]; people: Array<{ name: string; knownFor: TitleSummary[] }>; stale: boolean }> {
    const q = query.trim().slice(0, 100);
    if (q.length < 2) return { titles: [], people: [], stale: false };
    const key = `search:${normalizeText(q)}:${opts.locale}:${opts.kind ?? ''}`;
    const { value, stale } = await this.cache
      .wrap(key, TTL.search, async () => {
        const providers = this.providers.metadata();
        const results = await Promise.all(
          providers.map((p) => this.providers.call(p.id, () => p.search(q, opts)).catch(() => [] as TitleSummary[])),
        );
        const tmdb = providers.find((p) => p.people);
        const people = tmdb ? await this.providers.call(tmdb.id, () => tmdb.people!(q, opts)).catch(() => []) : [];
        return { titles: results.flat(), people };
      })
      .catch(() => ({ value: { titles: [] as TitleSummary[], people: [] as Array<{ name: string; knownFor: TitleSummary[] }> }, stale: true }));

    // Local index adds typo tolerance for titles we have seen before.
    const local = await this.db.select({ summary: s.titles.summary }).from(s.titles).limit(3000);
    const localMatches = rankResults(
      q,
      local.map((r) => {
        const t = r.summary as TitleSummary;
        return { ...t, fields: [t.title, t.originalTitle] };
      }),
      20,
    );
    const merged = new Map<string, TitleSummary>();
    for (const t of value.titles) merged.set(t.id, t);
    for (const t of localMatches) if (!merged.has(t.id)) {
      const { fields: _f, score: _s, ...rest } = t;
      merged.set(t.id, rest as TitleSummary);
    }
    let titles = [...merged.values()];
    if (opts.kind) titles = titles.filter((t) => t.kind === opts.kind);
    void this.remember(titles);
    return { titles: titles.slice(0, 40), people: value.people, stale };
  }

  async genres(): Promise<Array<{ id: string; name: { ar: string; en: string } }>> {
    const out = new Map<string, { id: string; name: { ar: string; en: string } }>();
    for (const p of this.providers.metadata()) {
      for (const g of await p.genres().catch(() => [])) out.set(g.id, g);
    }
    return [...out.values()];
  }
}

function stripDetail(d: TitleDetail): TitleSummary {
  return {
    id: d.id, kind: d.kind, title: d.title, originalTitle: d.originalTitle, year: d.year, overview: d.overview, genres: d.genres,
    rating: d.rating, voteCount: d.voteCount, popularity: d.popularity, language: d.language, releaseDate: d.releaseDate, images: d.images, source: d.source, demo: d.demo,
  };
}
