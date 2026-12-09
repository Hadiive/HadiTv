import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import type { TitleSummary } from '@nexus/shared';
import type { DB } from '../db/client.js';
import * as s from '../db/schema.js';
import { badRequest } from '../lib/errors.js';
import type { UserService } from './users.js';

export type ListName = 'watchlist' | 'favorite' | 'hidden' | 'follow' | 'notify';

/** A play counts as "completed" past 92% (credits) or with < 3 minutes left. */
export function isCompleted(position: number, duration: number): boolean {
  if (duration <= 0) return false;
  return position / duration >= 0.92 || duration - position < 180;
}

function snap(t: TitleSummary | null | undefined) {
  if (!t) return null;
  return { id: t.id, kind: t.kind, title: t.title, originalTitle: t.originalTitle, year: t.year, images: t.images, genres: t.genres, demo: t.demo };
}

export class LibraryService {
  constructor(private readonly db: DB, private readonly users: UserService) {}

  async add(userId: string, titleId: string, list: ListName, summary?: TitleSummary | null) {
    await this.db
      .insert(s.libraryItems)
      .values({ userId, titleId, list, snapshot: snap(summary) })
      .onConflictDoNothing();
  }

  async remove(userId: string, titleId: string, list: ListName) {
    await this.db.delete(s.libraryItems).where(and(eq(s.libraryItems.userId, userId), eq(s.libraryItems.titleId, titleId), eq(s.libraryItems.list, list)));
  }

  async list(userId: string, list: ListName, limit = 100) {
    return this.db
      .select()
      .from(s.libraryItems)
      .where(and(eq(s.libraryItems.userId, userId), eq(s.libraryItems.list, list)))
      .orderBy(desc(s.libraryItems.createdAt))
      .limit(limit);
  }

  async listIds(userId: string, list: ListName): Promise<string[]> {
    const rows = await this.db
      .select({ titleId: s.libraryItems.titleId })
      .from(s.libraryItems)
      .where(and(eq(s.libraryItems.userId, userId), eq(s.libraryItems.list, list)));
    return rows.map((r) => r.titleId);
  }

  async state(userId: string, titleId: string) {
    const rows = await this.db
      .select({ list: s.libraryItems.list })
      .from(s.libraryItems)
      .where(and(eq(s.libraryItems.userId, userId), eq(s.libraryItems.titleId, titleId)));
    const lists = new Set(rows.map((r) => r.list));
    const rating = await this.db.query.ratings.findFirst({ where: and(eq(s.ratings.userId, userId), eq(s.ratings.titleId, titleId)) });
    return {
      watchlist: lists.has('watchlist'),
      favorite: lists.has('favorite'),
      hidden: lists.has('hidden'),
      follow: lists.has('follow'),
      notify: lists.has('notify'),
      rating: rating?.rating ?? null,
    };
  }

  async rate(userId: string, titleId: string, rating: number | null) {
    if (rating === null) {
      await this.db.delete(s.ratings).where(and(eq(s.ratings.userId, userId), eq(s.ratings.titleId, titleId)));
      return;
    }
    if (!Number.isInteger(rating) || rating < 1 || rating > 10) throw badRequest('rating must be 1-10');
    await this.db
      .insert(s.ratings)
      .values({ userId, titleId, rating })
      .onConflictDoUpdate({ target: [s.ratings.userId, s.ratings.titleId], set: { rating, createdAt: new Date() } });
  }

  // ---------- progress (strictly per user) ----------

  /**
   * Save a resume point. Progress is keyed by (user, title, season, episode)
   * so two people watching the same film keep independent positions.
   * If the user disabled history, resume points are still kept (needed for
   * "continue") unless they also chose not to — history rows are skipped.
   */
  async saveProgress(
    userId: string,
    input: { titleId: string; season: number; episode: number; position: number; duration: number; subtitleLang?: string | null; audioLang?: string | null },
    summary?: TitleSummary | null,
    partyId?: string | null,
  ) {
    const prefs = await this.users.getPreferences(userId);
    const completed = isCompleted(input.position, input.duration);
    const values = {
      userId,
      titleId: input.titleId,
      season: input.season,
      episode: input.episode,
      position: input.position,
      duration: input.duration,
      completed,
      subtitleLang: input.subtitleLang ?? null,
      audioLang: input.audioLang ?? null,
      snapshot: snap(summary),
      updatedAt: new Date(),
    };
    const prev = await this.db.query.watchProgress.findFirst({
      where: and(eq(s.watchProgress.userId, userId), eq(s.watchProgress.titleId, input.titleId), eq(s.watchProgress.season, input.season), eq(s.watchProgress.episode, input.episode)),
    });
    await this.db
      .insert(s.watchProgress)
      .values(values)
      .onConflictDoUpdate({
        target: [s.watchProgress.userId, s.watchProgress.titleId, s.watchProgress.season, s.watchProgress.episode],
        set: { position: values.position, duration: values.duration, completed: values.completed, subtitleLang: values.subtitleLang, audioLang: values.audioLang, updatedAt: values.updatedAt, ...(summary ? { snapshot: values.snapshot } : {}) },
      });
    if (prefs.privacy.historyEnabled) {
      const delta = prev ? Math.max(0, Math.min(120, input.position - prev.position)) : 0;
      const recent = await this.db
        .select()
        .from(s.watchHistory)
        .where(and(eq(s.watchHistory.userId, userId), eq(s.watchHistory.titleId, input.titleId), eq(s.watchHistory.season, input.season), eq(s.watchHistory.episode, input.episode), sql`${s.watchHistory.watchedAt} > now() - interval '6 hours'`))
        .orderBy(desc(s.watchHistory.watchedAt))
        .limit(1);
      if (recent[0]) {
        await this.db
          .update(s.watchHistory)
          .set({ secondsWatched: sql`${s.watchHistory.secondsWatched} + ${delta}`, completed: completed || recent[0].completed, watchedAt: new Date() })
          .where(eq(s.watchHistory.id, recent[0].id));
      } else {
        await this.db.insert(s.watchHistory).values({ userId, titleId: input.titleId, season: input.season, episode: input.episode, secondsWatched: delta, completed, partyId: partyId ?? null, snapshot: snap(summary) });
      }
    }
    return { completed };
  }

  async getProgress(userId: string, titleId: string) {
    return this.db
      .select()
      .from(s.watchProgress)
      .where(and(eq(s.watchProgress.userId, userId), eq(s.watchProgress.titleId, titleId)))
      .orderBy(desc(s.watchProgress.updatedAt));
  }

  /** Latest unfinished item per title. */
  async continueWatching(userId: string, limit = 20) {
    const rows = await this.db
      .select()
      .from(s.watchProgress)
      .where(eq(s.watchProgress.userId, userId))
      .orderBy(desc(s.watchProgress.updatedAt))
      .limit(200);
    const seen = new Set<string>();
    const out: typeof rows = [];
    for (const r of rows) {
      if (seen.has(r.titleId)) continue;
      seen.add(r.titleId);
      if (r.completed && r.season === 0) continue; // finished film
      if (r.position < 30 && !r.completed) continue; // barely started
      out.push(r);
      if (out.length >= limit) break;
    }
    return out;
  }

  async history(userId: string, limit = 100, offset = 0) {
    return this.db
      .select()
      .from(s.watchHistory)
      .where(eq(s.watchHistory.userId, userId))
      .orderBy(desc(s.watchHistory.watchedAt))
      .limit(Math.min(limit, 200))
      .offset(offset);
  }

  async deleteHistoryItem(userId: string, id: number) {
    await this.db.delete(s.watchHistory).where(and(eq(s.watchHistory.userId, userId), eq(s.watchHistory.id, id)));
  }

  async deleteTitleHistory(userId: string, titleId: string) {
    await this.db.delete(s.watchHistory).where(and(eq(s.watchHistory.userId, userId), eq(s.watchHistory.titleId, titleId)));
    await this.db.delete(s.watchProgress).where(and(eq(s.watchProgress.userId, userId), eq(s.watchProgress.titleId, titleId)));
  }

  async clearHistory(userId: string, includeProgress: boolean) {
    await this.db.delete(s.watchHistory).where(eq(s.watchHistory.userId, userId));
    if (includeProgress) await this.db.delete(s.watchProgress).where(eq(s.watchProgress.userId, userId));
  }

  /** Signals for the recommender (owner-only data, never exposed to others). */
  async signals(userId: string) {
    const [lib, hist, rates] = await Promise.all([
      this.db.select().from(s.libraryItems).where(eq(s.libraryItems.userId, userId)),
      this.db.select({ titleId: s.watchHistory.titleId, completed: s.watchHistory.completed, snapshot: s.watchHistory.snapshot }).from(s.watchHistory).where(eq(s.watchHistory.userId, userId)).orderBy(desc(s.watchHistory.watchedAt)).limit(300),
      this.db.select().from(s.ratings).where(eq(s.ratings.userId, userId)),
    ]);
    return { lib, hist, rates };
  }

  async followersOf(titleIds: string[]) {
    if (titleIds.length === 0) return [];
    return this.db
      .select({ userId: s.libraryItems.userId, titleId: s.libraryItems.titleId, list: s.libraryItems.list })
      .from(s.libraryItems)
      .where(and(inArray(s.libraryItems.titleId, titleIds), inArray(s.libraryItems.list, ['follow', 'watchlist', 'notify'])));
  }
}
