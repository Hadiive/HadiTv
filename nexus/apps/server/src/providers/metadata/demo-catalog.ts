/**
 * Openly-licensed demo catalogue: Blender Foundation open movies (CC BY).
 * These are real films with permissive licences, so they can legally be
 * streamed for testing. Clearly flagged as demo content in the UI.
 *
 * Stream URLs point at Google's public sample bucket / Blender mirrors.
 * If those hosts are unreachable, add your own copies to the personal
 * media library (see MEDIA_COMPATIBILITY.md).
 */
export interface DemoTitle {
  slug: string;
  kind: 'movie' | 'series';
  title: string;
  titleAr: string;
  year: number;
  runtime: number;
  genres: string[];
  overview: string;
  overviewAr: string;
  directors: string[];
  palette: [string, string];
  license: string;
  sources: Array<{ url: string; label: string; container: 'mp4' | 'hls'; qualities?: number[] }>;
  intro?: { start: number; end: number };
  episodes?: Array<{ season: number; episode: number; title: string; titleAr: string; runtime: number; year: number; url: string }>;
}

const GTV = 'https://commondatastorage.googleapis.com/gtv-videos-bucket/sample';

export const DEMO_TITLES: DemoTitle[] = [
  {
    slug: 'big-buck-bunny',
    kind: 'movie',
    title: 'Big Buck Bunny',
    titleAr: 'الأرنب الكبير',
    year: 2008,
    runtime: 10,
    genres: ['animation', 'comedy', 'family'],
    overview: 'A giant rabbit with a heart bigger than himself gets his revenge on three bullying rodents.',
    overviewAr: 'أرنب ضخم بقلب أكبر منه ينتقم بطريقته من ثلاثة قوارض متنمرة.',
    directors: ['Sacha Goedegebure'],
    palette: ['#3a7d2c', '#f2c94c'],
    license: 'CC BY 3.0 — Blender Foundation',
    sources: [
      { url: 'https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8', label: 'HLS (adaptive)', container: 'hls', qualities: [1080, 720, 480] },
      { url: `${GTV}/BigBuckBunny.mp4`, label: 'MP4 720p', container: 'mp4', qualities: [720] },
    ],
    intro: { start: 0, end: 22 },
  },
  {
    slug: 'sintel',
    kind: 'movie',
    title: 'Sintel',
    titleAr: 'سينتل',
    year: 2010,
    runtime: 15,
    genres: ['animation', 'fantasy', 'adventure'],
    overview: 'A lonely young woman searches the world for the baby dragon she once rescued.',
    overviewAr: 'فتاة وحيدة تجوب العالم بحثًا عن تنين صغير أنقذته يومًا.',
    directors: ['Colin Levy'],
    palette: ['#5b2c1d', '#e0a458'],
    license: 'CC BY 3.0 — Blender Foundation',
    sources: [{ url: `${GTV}/Sintel.mp4`, label: 'MP4 720p', container: 'mp4', qualities: [720] }],
  },
  {
    slug: 'tears-of-steel',
    kind: 'movie',
    title: 'Tears of Steel',
    titleAr: 'دموع من فولاذ',
    year: 2012,
    runtime: 12,
    genres: ['science-fiction', 'action'],
    overview: 'In a future Amsterdam, a group of warriors and scientists try to save the world from robots.',
    overviewAr: 'في أمستردام المستقبل، يحاول محاربون وعلماء إنقاذ العالم من الروبوتات.',
    directors: ['Ian Hubert'],
    palette: ['#1b2a41', '#6ec1e4'],
    license: 'CC BY 3.0 — Blender Foundation',
    sources: [{ url: `${GTV}/TearsOfSteel.mp4`, label: 'MP4 720p', container: 'mp4', qualities: [720] }],
  },
  {
    slug: 'elephants-dream',
    kind: 'movie',
    title: "Elephants Dream",
    titleAr: 'حلم الفيلة',
    year: 2006,
    runtime: 11,
    genres: ['animation', 'science-fiction', 'mystery'],
    overview: 'Two strange characters explore a capricious and seemingly infinite machine.',
    overviewAr: 'شخصيتان غريبتان تستكشفان آلة متقلبة لا نهاية لها على ما يبدو.',
    directors: ['Bassam Kurdali'],
    palette: ['#3d2b56', '#d98e04'],
    license: 'CC BY 2.5 — Blender Foundation',
    sources: [{ url: `${GTV}/ElephantsDream.mp4`, label: 'MP4 720p', container: 'mp4', qualities: [720] }],
  },
  {
    slug: 'open-movie-collection',
    kind: 'series',
    title: 'Blender Open Movie Collection',
    titleAr: 'مجموعة أفلام Blender المفتوحة',
    year: 2006,
    runtime: 12,
    genres: ['animation', 'anthology'],
    overview: 'An anthology built from the Blender Foundation open movies — used to test series features (seasons, next episode, auto-play).',
    overviewAr: 'مجموعة مكوّنة من أفلام مؤسسة Blender المفتوحة، تُستخدم لاختبار مميزات المسلسلات (المواسم، الحلقة التالية، التشغيل التلقائي).',
    directors: ['Blender Foundation'],
    palette: ['#0f3d3e', '#7cf0c8'],
    license: 'CC BY — Blender Foundation (per episode)',
    sources: [],
    episodes: [
      { season: 1, episode: 1, title: "Elephants Dream", titleAr: 'حلم الفيلة', runtime: 11, year: 2006, url: `${GTV}/ElephantsDream.mp4` },
      { season: 1, episode: 2, title: 'Big Buck Bunny', titleAr: 'الأرنب الكبير', runtime: 10, year: 2008, url: `${GTV}/BigBuckBunny.mp4` },
      { season: 1, episode: 3, title: 'Sintel', titleAr: 'سينتل', runtime: 15, year: 2010, url: `${GTV}/Sintel.mp4` },
      { season: 1, episode: 4, title: 'Tears of Steel', titleAr: 'دموع من فولاذ', runtime: 12, year: 2012, url: `${GTV}/TearsOfSteel.mp4` },
    ],
  },
];

export function demoTitleBySlug(slug: string): DemoTitle | undefined {
  return DEMO_TITLES.find((t) => t.slug === slug);
}
