/**
 * Rule/data-based recommendation engine (no paid AI required).
 * Content-based scoring over genres + quality + popularity + novelty.
 */

export interface Candidate {
  id: string;
  kind: 'movie' | 'series' | 'anime';
  genres: string[];
  rating?: number; // 0-10
  voteCount?: number;
  popularity?: number;
  year?: number;
  language?: string;
}

export interface UserSignals {
  favoriteGenres: string[];
  /** Genre -> weight learned from history/ratings/watchlist. */
  genreWeights: Record<string, number>;
  excluded: Set<string>; // hidden + completed
  preferredKinds?: Array<Candidate['kind']>;
  preferredLanguages?: string[];
}

export function buildGenreWeights(
  interactions: Array<{ genres: string[]; weight: number }>,
  favoriteGenres: string[],
): Record<string, number> {
  const w: Record<string, number> = {};
  for (const g of favoriteGenres) w[g] = (w[g] ?? 0) + 2;
  for (const it of interactions) for (const g of it.genres) w[g] = (w[g] ?? 0) + it.weight;
  // Normalise to [-1, 1]
  const max = Math.max(1, ...Object.values(w).map(Math.abs));
  for (const k of Object.keys(w)) w[k] = w[k]! / max;
  return w;
}

export function affinity(c: Candidate, weights: Record<string, number>): number {
  if (c.genres.length === 0) return 0;
  let sum = 0;
  for (const g of c.genres) sum += weights[g] ?? 0;
  return sum / Math.sqrt(c.genres.length);
}

export function quality(c: Candidate): number {
  const r = c.rating ?? 0;
  const v = c.voteCount ?? 0;
  // Bayesian average: pull low-vote titles toward 6.5
  const m = 150;
  return ((v / (v + m)) * r + (m / (v + m)) * 6.5) / 10;
}

export function scoreCandidate(c: Candidate, s: UserSignals): number {
  let score = affinity(c, s.genreWeights) * 0.55 + quality(c) * 0.3 + Math.log10(1 + (c.popularity ?? 0)) * 0.05;
  if (s.preferredKinds?.length && s.preferredKinds.includes(c.kind)) score += 0.08;
  if (s.preferredLanguages?.length && c.language && s.preferredLanguages.includes(c.language)) score += 0.05;
  return score;
}

export function recommend(candidates: Candidate[], s: UserSignals, limit = 20): Array<Candidate & { score: number }> {
  const seen = new Set<string>();
  return candidates
    .filter((c) => !s.excluded.has(c.id) && !seen.has(c.id) && seen.add(c.id))
    .map((c) => ({ ...c, score: scoreCandidate(c, s) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

/** High quality, low popularity titles that match taste. */
export function hiddenGems(candidates: Candidate[], s: UserSignals, limit = 12) {
  return recommend(
    candidates.filter((c) => (c.rating ?? 0) >= 7 && (c.voteCount ?? 0) >= 50 && (c.popularity ?? 0) < 40),
    s,
    limit,
  );
}

/**
 * Group recommendations: maximise a blend of average and minimum member
 * satisfaction (fairness), so nobody is stuck with a title they'd hate.
 * Only aggregate scores leave this function — never per-member history.
 */
export function recommendForGroup(
  candidates: Candidate[],
  members: UserSignals[],
  limit = 10,
): Array<Candidate & { score: number; fairness: number }> {
  if (members.length === 0) return [];
  const excluded = new Set<string>();
  for (const m of members) for (const id of m.excluded) excluded.add(id);
  return candidates
    .filter((c) => !excluded.has(c.id))
    .map((c) => {
      const scores = members.map((m) => scoreCandidate(c, m));
      const avg = scores.reduce((a, b) => a + b, 0) / scores.length;
      const min = Math.min(...scores);
      return { ...c, score: avg * 0.6 + min * 0.4, fairness: min };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

/** Deterministic-with-seed random picker weighted by score. */
export function randomPick<T extends { score: number }>(items: T[], rand: () => number = Math.random): T | undefined {
  if (items.length === 0) return undefined;
  const min = Math.min(...items.map((i) => i.score));
  const weights = items.map((i) => i.score - min + 0.05);
  const total = weights.reduce((a, b) => a + b, 0);
  let r = rand() * total;
  for (let i = 0; i < items.length; i++) {
    r -= weights[i]!;
    if (r <= 0) return items[i];
  }
  return items[items.length - 1];
}
