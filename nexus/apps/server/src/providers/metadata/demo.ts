import type { Episode, StreamSource, TitleDetail, TitleSummary } from '@nexus/shared';
import { matchScore } from '@nexus/shared';
import type { ListKind, ListOptions, MetadataProvider, StreamContext, StreamProvider } from '../types.js';
import { DEMO_TITLES, demoTitleBySlug, type DemoTitle } from './demo-catalog.js';

const PREFIX = 'demo:';

function toSummary(t: DemoTitle, locale: 'ar' | 'en'): TitleSummary {
  const id = `${PREFIX}${t.kind}:${t.slug}`;
  return {
    id,
    kind: t.kind,
    title: locale === 'ar' ? t.titleAr : t.title,
    originalTitle: t.title,
    year: t.year,
    overview: locale === 'ar' ? t.overviewAr : t.overview,
    genres: t.genres,
    rating: 7.5,
    voteCount: 1000,
    popularity: 20,
    language: 'en',
    releaseDate: `${t.year}-01-01`,
    images: { poster: `/api/art/poster/${encodeURIComponent(id)}.svg`, backdrop: `/api/art/backdrop/${encodeURIComponent(id)}.svg` },
    source: 'demo',
    demo: true,
  };
}

function parse(id: string): DemoTitle | undefined {
  if (!id.startsWith(PREFIX)) return undefined;
  const slug = id.split(':')[2] ?? '';
  return demoTitleBySlug(slug);
}

export function demoPalette(id: string): [string, string] | null {
  return parse(id)?.palette ?? null;
}

export class DemoMetadataProvider implements MetadataProvider {
  readonly id = 'demo';
  readonly name = 'Open Movies (Demo)';
  readonly kind = 'metadata' as const;
  readonly description = {
    ar: 'كتالوج تجريبي من أفلام Blender المفتوحة (رخصة CC BY) للتشغيل بدون مفاتيح.',
    en: 'Demo catalogue of Blender open movies (CC BY) — works without API keys.',
  };
  readonly requiresKey = false;
  readonly personal = false;
  readonly demo = true;
  readonly license = 'CC BY — Blender Foundation';
  readonly attribution = 'Films © Blender Foundation | www.blender.org (CC BY)';

  configured() {
    return true;
  }
  async healthCheck() {}
  handles(id: string) {
    return id.startsWith(PREFIX);
  }

  async list(list: ListKind, opts: ListOptions): Promise<TitleSummary[]> {
    if (list === 'arabic' || list === 'anime' || list === 'upcoming') return [];
    let items = DEMO_TITLES.filter((t) => !opts.kind || opts.kind === t.kind);
    if (opts.genre) items = items.filter((t) => t.genres.includes(opts.genre!));
    if (list === 'latest' || list === 'new_episodes') items = [...items].sort((a, b) => b.year - a.year);
    if (list === 'new_episodes') items = items.filter((t) => t.kind === 'series');
    return items.map((t) => toSummary(t, opts.locale));
  }

  async search(query: string, opts: { locale: 'ar' | 'en' }): Promise<TitleSummary[]> {
    return DEMO_TITLES.filter((t) =>
      matchScore(query, [t.title, t.titleAr, ...t.directors, ...(t.episodes?.flatMap((e) => [e.title, e.titleAr]) ?? [])]) >= 40,
    ).map((t) => toSummary(t, opts.locale));
  }

  async detail(id: string, opts: { locale: 'ar' | 'en' }): Promise<TitleDetail | null> {
    const t = parse(id);
    if (!t) return null;
    const s = toSummary(t, opts.locale);
    return {
      ...s,
      runtime: t.runtime,
      status: 'Released',
      cast: [],
      directors: t.directors,
      trailer: null,
      seasons: t.episodes ? [{ season: 1, name: opts.locale === 'ar' ? 'الموسم 1' : 'Season 1', episodeCount: t.episodes.length }] : undefined,
      similar: DEMO_TITLES.filter((x) => x.slug !== t.slug).map((x) => toSummary(x, opts.locale)),
      watchProviders: null,
      attribution: [this.attribution],
    };
  }

  async season(id: string, season: number, opts: { locale: 'ar' | 'en' }): Promise<Episode[]> {
    const t = parse(id);
    return (t?.episodes ?? [])
      .filter((e) => e.season === season)
      .map((e) => ({
        season: e.season,
        episode: e.episode,
        title: opts.locale === 'ar' ? e.titleAr : e.title,
        runtime: e.runtime,
        airDate: `${e.year}-01-01`,
        still: `/api/art/backdrop/${encodeURIComponent(id)}.svg?e=${e.episode}`,
      }));
  }

  async genres() {
    return [
      { id: 'animation', name: { ar: 'رسوم متحركة', en: 'Animation' } },
      { id: 'comedy', name: { ar: 'كوميديا', en: 'Comedy' } },
      { id: 'fantasy', name: { ar: 'فانتازيا', en: 'Fantasy' } },
      { id: 'science-fiction', name: { ar: 'خيال علمي', en: 'Science Fiction' } },
    ];
  }
}

export class DemoStreamProvider implements StreamProvider {
  readonly id = 'open-movies';
  readonly name = 'Open Movies streams';
  readonly kind = 'stream' as const;
  readonly description = {
    ar: 'بث مباشر لأفلام Blender المفتوحة المرخصة (CC BY) لاختبار المشغل والمشاهدة الجماعية.',
    en: 'Direct streams of CC BY Blender films for testing the player and watch parties.',
  };
  readonly requiresKey = false;
  readonly personal = false;
  readonly demo = true;
  readonly license = 'CC BY';

  configured() {
    return true;
  }
  async healthCheck() {}
  knownPlayable(titleId: string) {
    return !!parse(titleId);
  }

  async streams(ctx: StreamContext): Promise<StreamSource[]> {
    const t = parse(ctx.title.id);
    if (!t) return [];
    if (t.episodes) {
      const ep = t.episodes.find((e) => e.season === (ctx.season || 1) && e.episode === (ctx.episode || 1));
      if (!ep) return [];
      return [
        {
          id: `open:${t.slug}:${ep.season}:${ep.episode}`,
          providerId: this.id,
          label: 'MP4',
          url: ep.url,
          container: 'mp4',
          videoCodec: 'avc1',
          audioCodec: 'mp4a.40.2',
          subtitles: [],
          license: t.license,
          intro: null,
          recap: null,
        },
      ];
    }
    return t.sources.map((s, i) => ({
      id: `open:${t.slug}:${i}`,
      providerId: this.id,
      label: s.label,
      url: s.url,
      container: s.container,
      videoCodec: 'avc1',
      audioCodec: 'mp4a.40.2',
      qualities: s.qualities,
      subtitles: [],
      license: t.license,
      intro: t.intro ?? null,
      recap: null,
    }));
  }
}
