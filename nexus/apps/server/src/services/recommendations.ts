import {
  buildGenreWeights,
  hiddenGems,
  randomPick,
  recommend,
  recommendForGroup,
  type Candidate,
  type TitleSummary,
  type UserSignals,
} from '@nexus/shared';
import type { CatalogService } from './catalog.js';
import type { LibraryService } from './library.js';
import type { UserService } from './users.js';

type Snapshot = { genres?: string[]; title?: string } | null;

/** Rule/data-based recommendations; no paid AI dependency. */
export class RecommendationService {
  constructor(
    private readonly catalog: CatalogService,
    private readonly library: LibraryService,
    private readonly users: UserService,
  ) {}

  async signals(userId: string): Promise<UserSignals & { recent: Array<{ titleId: string; title: string }> }> {
    const prefs = await this.users.getPreferences(userId);
    const { lib, hist, rates } = await this.library.signals(userId);
    const interactions: Array<{ genres: string[]; weight: number }> = [];
    const excluded = new Set<string>();
    for (const item of lib) {
      const g = (item.snapshot as Snapshot)?.genres ?? [];
      if (item.list === 'hidden') {
        excluded.add(item.titleId);
        interactions.push({ genres: g, weight: -1.5 });
      } else if (item.list === 'favorite') interactions.push({ genres: g, weight: 2 });
      else interactions.push({ genres: g, weight: 1 });
    }
    if (prefs.privacy.historyEnabled) {
      for (const h of hist) {
        interactions.push({ genres: (h.snapshot as Snapshot)?.genres ?? [], weight: h.completed ? 1.5 : 0.5 });
        if (h.completed) excluded.add(h.titleId);
      }
    }
    const recentSeen = new Map<string, string>();
    for (const h of hist) {
      const t = (h.snapshot as Snapshot)?.title;
      if (t && !recentSeen.has(h.titleId)) recentSeen.set(h.titleId, t);
    }
    const genreMap = new Map<string, string[]>();
    for (const r of rates) {
      const snapshot = lib.find((l) => l.titleId === r.titleId)?.snapshot as Snapshot;
      const g = snapshot?.genres ?? genreMap.get(r.titleId) ?? [];
      interactions.push({ genres: g, weight: (r.rating - 5.5) / 2 });
    }
    return {
      favoriteGenres: prefs.genres,
      genreWeights: buildGenreWeights(interactions, prefs.genres),
      excluded,
      preferredKinds: prefs.kinds,
      recent: [...recentSeen.entries()].slice(0, 3).map(([titleId, title]) => ({ titleId, title })),
    };
  }

  private async pool(locale: 'ar' | 'en'): Promise<TitleSummary[]> {
    const rows = await Promise.all([
      this.catalog.row('trending', { locale }),
      this.catalog.row('popular', { kind: 'movie', locale }),
      this.catalog.row('popular', { kind: 'series', locale }),
      this.catalog.row('top_rated', { kind: 'movie', locale }),
      this.catalog.row('top_rated', { kind: 'series', locale }),
      this.catalog.row('anime', { locale }),
      this.catalog.row('arabic', { locale }),
    ]);
    const map = new Map<string, TitleSummary>();
    for (const r of rows) for (const t of r.items) map.set(t.id, t);
    return [...map.values()];
  }

  async forUser(userId: string, locale: 'ar' | 'en', limit = 20) {
    const sig = await this.signals(userId);
    const pool = await this.pool(locale);
    const byId = new Map(pool.map((t) => [t.id, t]));
    const recs = recommend(pool as Candidate[], sig, limit).map((c) => byId.get(c.id)!);
    const gems = hiddenGems(pool as Candidate[], sig, 12).map((c) => byId.get(c.id)!);
    return { recommended: recs, hiddenGems: gems };
  }

  async becauseYouWatched(userId: string, locale: 'ar' | 'en') {
    const sig = await this.signals(userId);
    const seed = sig.recent[0];
    if (!seed) return null;
    try {
      const d = await this.catalog.detail(seed.titleId, locale);
      const items = d.similar.filter((t) => !sig.excluded.has(t.id)).slice(0, 18);
      return items.length ? { seed: { id: seed.titleId, title: d.title }, items } : null;
    } catch {
      return null;
    }
  }

  async tonight(userId: string, locale: 'ar' | 'en', kind?: 'movie' | 'series' | 'anime') {
    const { recommended } = await this.forUser(userId, locale, 30);
    const filtered = kind ? recommended.filter((t) => t.kind === kind) : recommended;
    const ranked = filtered.map((t, i) => ({ ...t, score: 1 - i / Math.max(1, filtered.length) }));
    return randomPick(ranked) ?? null;
  }

  /**
   * Group picks without leaking anyone's history: only aggregate scores are
   * returned, and members who opted out of group recs contribute just their
   * declared favourite genres.
   */
  async forGroup(userIds: string[], locale: 'ar' | 'en', limit = 10) {
    const members: UserSignals[] = [];
    for (const id of userIds) {
      const prefs = await this.users.getPreferences(id);
      if (prefs.privacy.useForGroupRecs) members.push(await this.signals(id));
      else members.push({ favoriteGenres: prefs.genres, genreWeights: buildGenreWeights([], prefs.genres), excluded: new Set() });
    }
    const pool = await this.pool(locale);
    const byId = new Map(pool.map((t) => [t.id, t]));
    return recommendForGroup(pool as Candidate[], members, limit).map((c) => ({ title: byId.get(c.id)!, matchPercent: Math.round(Math.max(0, Math.min(1, c.score + 0.3)) * 100) }));
  }
}
