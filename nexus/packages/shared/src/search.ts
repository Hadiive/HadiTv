/** Text normalisation & fuzzy matching tuned for Arabic + Latin titles. */

const AR_DIACRITICS = /[ؐ-ًؚ-ٰٟۖ-ۭ]/g;
const TATWEEL = /ـ/g;

export function normalizeText(input: string): string {
  return input
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '') // latin accents
    .replace(AR_DIACRITICS, '')
    .replace(TATWEEL, '')
    .replace(/[إأآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** Strip a leading Arabic definite article ("ال") from each token. */
export function stripArticle(token: string): string {
  return token.length > 3 && token.startsWith('ال') ? token.slice(2) : token;
}

export function tokens(s: string): string[] {
  return normalizeText(s)
    .split(' ')
    .filter(Boolean)
    .map(stripArticle);
}

/** Optimal string alignment distance (Damerau-Levenshtein w/ adjacent transpositions). */
export function editDistance(a: string, b: string, max = Infinity): number {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > max) return max + 1;
  const m = a.length;
  const n = b.length;
  let prev2: number[] = new Array(n + 1).fill(0);
  let prev: number[] = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur: number[] = [i];
    let rowMin = i;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, prev2[j - 2]! + 1);
      cur.push(v);
      rowMin = Math.min(rowMin, v);
    }
    if (rowMin > max) return max + 1;
    prev2 = prev;
    prev = cur;
  }
  return prev[n]!;
}

function allowedTypos(len: number): number {
  if (len <= 3) return 0;
  if (len <= 6) return 1;
  return 2;
}

/**
 * Score how well `query` matches any of `fields` (0 = no match, higher = better).
 * Exact > prefix > token prefix > fuzzy token.
 */
export function matchScore(query: string, fields: Array<string | null | undefined>): number {
  const q = normalizeText(query);
  if (!q) return 0;
  const qTokens = tokens(query);
  let best = 0;
  for (const f of fields) {
    if (!f) continue;
    const n = normalizeText(f);
    if (!n) continue;
    if (n === q) return 100;
    if (n.startsWith(q)) best = Math.max(best, 90);
    else if (n.includes(q)) best = Math.max(best, 75);
    const fTokens = tokens(f);
    let hits = 0;
    let fuzzyPenalty = 0;
    for (const qt of qTokens) {
      let tokenHit = false;
      for (const ft of fTokens) {
        if (ft === qt || ft.startsWith(qt)) {
          tokenHit = true;
          break;
        }
        const budget = allowedTypos(qt.length);
        if (budget > 0) {
          const dist = editDistance(qt, ft.slice(0, qt.length + budget), budget);
          if (dist <= budget) {
            tokenHit = true;
            fuzzyPenalty += dist;
            break;
          }
        }
      }
      if (tokenHit) hits++;
    }
    if (qTokens.length && hits === qTokens.length) best = Math.max(best, 70 - fuzzyPenalty * 8);
    else if (hits > 0) best = Math.max(best, (40 * hits) / qTokens.length - fuzzyPenalty * 5);
  }
  return Math.max(0, best);
}

export interface Searchable {
  id: string;
  fields: Array<string | null | undefined>;
  popularity?: number;
}

export function rankResults<T extends Searchable>(query: string, items: T[], limit = 20): Array<T & { score: number }> {
  return items
    .map((item) => ({ ...item, score: matchScore(query, item.fields) }))
    .filter((i) => i.score >= 30)
    .sort((a, b) => b.score - a.score || (b.popularity ?? 0) - (a.popularity ?? 0))
    .slice(0, limit);
}
