import { useEffect, useState } from 'react';
import { HOME_SECTIONS, type HomeSection, type Match, type TitleSummary } from '@nexus/shared';
import { useT } from '../lib/i18n';
import { navigate } from '../lib/router';
import { toast, useData, useSession } from '../lib/store';
import { DemoTag, ErrorBox, Icon, Link, Modal, Poster, Rail, SkeletonRail, Switch } from '../components/ui';
import { MatchCard } from './Football';
import { PartyCard, type PartyListItem } from './Parties';

type Summary = TitleSummary & { availability?: string };
interface RowData { items: Summary[]; stale?: boolean; emptyReason?: string }
interface ContinueItem { titleId: string; season: number; episode: number; position: number; duration: number; snapshot: Summary | null }
interface HomeData {
  order: HomeSection[];
  sections: Partial<{
    continue: ContinueItem[];
    featured: Summary[];
    watchlist: Summary[];
    because_you_watched: { seed: { title: string }; items: Summary[] } | null;
    football_today: { matches: Array<Match & { spoilerHidden?: boolean }>; stale?: boolean; emptyReason?: string };
    live_matches: Array<Match & { spoilerHidden?: boolean }>;
    upcoming_parties: PartyListItem[];
    friends_watching: Array<{ userId: string; displayName: string; avatarUrl: string | null; partyId: string; partyName: string; label: string | null }>;
  } & Record<string, RowData>>;
  attributions: string[];
}

export function sectionLabel(s: HomeSection, t: ReturnType<typeof useT>) {
  const map: Record<HomeSection, [string, string]> = {
    continue: ['تابع المشاهدة', 'Continue watching'],
    featured: ['مميز', 'Featured'],
    trending: ['الأكثر رواجًا', 'Trending'],
    popular_movies: ['أفلام شائعة', 'Popular movies'],
    popular_series: ['مسلسلات شائعة', 'Popular series'],
    latest: ['أحدث الإصدارات', 'Latest releases'],
    upcoming: ['قريبًا', 'Coming soon'],
    new_episodes: ['حلقات جديدة', 'New episodes'],
    because_you_watched: ['لأنك شاهدت', 'Because you watched'],
    recommended: ['مقترح لك', 'Recommended for you'],
    top_rated: ['الأعلى تقييمًا', 'Top rated'],
    anime: ['أنمي', 'Anime'],
    arabic: ['عربي', 'Arabic'],
    football_today: ['مباريات اليوم', "Today's matches"],
    live_matches: ['مباشر الآن', 'Live now'],
    upcoming_parties: ['جلسات المشاهدة', 'Watch parties'],
    friends_watching: ['الأصدقاء يشاهدون', 'Friends watching'],
    watchlist: ['قائمتي', 'My list'],
    hidden_gems: ['جواهر مخفية', 'Hidden gems'],
  };
  return t(...map[s]);
}

export function HomePage() {
  const t = useT();
  const { config } = useSession();
  const { data, error, loading, reload } = useData<HomeData>('/api/home');
  const [customize, setCustomize] = useState(false);

  if (error && !data) return <ErrorBox error={error} retry={reload} />;
  if (!data || (loading && !data))
    return (
      <>
        <div className="skeleton hero" />
        <SkeletonRail />
      </>
    );
  const s = data.sections;
  const rendered = data.order.map((key) => {
    switch (key) {
      case 'featured':
        return s.featured?.length ? <Hero key={key} items={s.featured} /> : null;
      case 'continue':
        return s.continue?.length ? (
          <Rail key={key} title={sectionLabel(key, t)}>
            <div className="rail wide">
              {s.continue.map((c) => (
                <ContinueCard key={`${c.titleId}:${c.season}:${c.episode}`} item={c} />
              ))}
            </div>
          </Rail>
        ) : null;
      case 'watchlist':
        return s.watchlist?.length ? <PosterRail key={key} title={sectionLabel(key, t)} items={s.watchlist} more="/library" /> : null;
      case 'because_you_watched':
        return s.because_you_watched?.items.length ? <PosterRail key={key} title={`${sectionLabel(key, t)} «${s.because_you_watched.seed.title}»`} items={s.because_you_watched.items} /> : null;
      case 'football_today': {
        const f = s.football_today;
        if (!f) return null;
        return (
          <Rail key={key} title={sectionLabel(key, t)} action={<Link to="/football" className="btn sm">{t('مركز المباريات', 'Match centre')}</Link>}>
            {f.matches.length ? (
              <div className="rail wide" style={{ gridAutoColumns: 340 }}>
                {f.matches.map((m) => <MatchCard key={m.id} m={m} compact />)}
              </div>
            ) : (
              <p className="dim small">{f.emptyReason === 'no_provider' ? t('لم يتم إعداد مزوّد كرة قدم بعد.', 'No football provider configured yet.') : t('لا توجد مباريات اليوم لفرقك.', 'No matches today.')}</p>
            )}
          </Rail>
        );
      }
      case 'live_matches':
        return s.live_matches?.length ? (
          <Rail key={key} title={`🔴 ${sectionLabel(key, t)}`}>
            <div className="rail wide" style={{ gridAutoColumns: 340 }}>
              {s.live_matches.map((m) => <MatchCard key={m.id} m={m} compact />)}
            </div>
          </Rail>
        ) : null;
      case 'upcoming_parties':
        return (
          <Rail key={key} title={sectionLabel(key, t)} action={<Link to="/parties/new" className="btn sm primary"><Icon name="plus" /> {t('جلسة جديدة', 'New party')}</Link>}>
            {s.upcoming_parties?.length ? (
              <div className="grid cols-3">{s.upcoming_parties.slice(0, 6).map((p) => <PartyCard key={p.id} p={p} />)}</div>
            ) : (
              <p className="dim small">{t('لا توجد جلسات الآن. ابدأ واحدة وادعُ أصدقاءك!', 'No parties right now. Start one and invite your friends!')}</p>
            )}
          </Rail>
        );
      case 'friends_watching':
        return s.friends_watching?.length ? (
          <Rail key={key} title={sectionLabel(key, t)}>
            <div className="chips">
              {s.friends_watching.map((f) => (
                <button key={f.userId} className="chip" onClick={() => navigate(`/watch/party?party=${f.partyId}`)}>
                  👀 <b>{f.displayName}</b> · {f.label ?? f.partyName}
                </button>
              ))}
            </div>
          </Rail>
        ) : null;
      default: {
        const r = s[key] as RowData | Summary[] | undefined;
        const items = Array.isArray(r) ? r : r?.items;
        if (!items?.length) return null;
        return <PosterRail key={key} title={sectionLabel(key, t)} items={items} stale={!Array.isArray(r) && r?.stale} more={['trending', 'popular_movies', 'popular_series', 'top_rated', 'anime', 'arabic', 'latest', 'upcoming'].includes(key) ? `/browse?list=${key.replace('popular_movies', 'popular').replace('popular_series', 'popular&kind=series')}` : undefined} />;
      }
    }
  });

  return (
    <>
      {config.demoContent && (
        <div className="notice warn" style={{ marginBottom: 18 }}>
          <DemoTag />
          <span>{t('وضع العرض التجريبي مفعّل: الأفلام من مشاريع Blender المفتوحة (CC BY) والدوري الرياضي محاكاة وهمية. أضف مفاتيح TMDB ومزوّد كرة القدم لعرض بيانات حقيقية.', 'Demo mode is on: films are Blender open movies (CC BY) and the football league is simulated. Add TMDB and football provider keys for real data.')}</span>
        </div>
      )}
      <TonightPick />
      {rendered}
      <div className="row-flex" style={{ justifyContent: 'center' }}>
        <button className="btn" onClick={() => setCustomize(true)}><Icon name="sliders" /> {t('تخصيص الصفحة الرئيسية', 'Customize home')}</button>
      </div>
      <div className="attribution">{data.attributions.map((a) => <div key={a}>{a}</div>)}</div>
      {customize && <CustomizeHome onClose={() => { setCustomize(false); reload(); }} />}
    </>
  );
}

function PosterRail({ title, items, more, stale }: { title: string; items: Summary[]; more?: string; stale?: boolean }) {
  const t = useT();
  return (
    <Rail title={title} action={<>{stale && <span className="pill amber" title={t('بيانات محفوظة مؤقتًا لأن المزوّد لا يستجيب', 'Cached data — provider not responding')}>{t('مؤقت', 'cached')}</span>}{more && <Link to={more} className="btn sm ghost">{t('المزيد', 'More')}</Link>}</>}>
      <div className="rail">{items.map((it) => <Poster key={it.id} item={it} />)}</div>
    </Rail>
  );
}

function Hero({ items }: { items: Summary[] }) {
  const t = useT();
  const [i, setI] = useState(0);
  useEffect(() => {
    if (items.length < 2) return;
    const iv = setInterval(() => setI((x) => (x + 1) % items.length), 8000);
    return () => clearInterval(iv);
  }, [items.length]);
  const it = items[i % items.length]!;
  return (
    <section className="hero" aria-roledescription="carousel">
      <div className="hero-bg" style={{ backgroundImage: `url("${it.images.backdrop ?? it.images.poster ?? ''}")` }} />
      <div className="hero-body">
        <div className="row-flex">
          {it.demo && <DemoTag />}
          {it.availability === 'playable' && <span className="pill green">{t('متاح للتشغيل', 'Playable')}</span>}
          {it.year && <span className="pill">{it.year}</span>}
        </div>
        <h1>{it.title}</h1>
        <p>{it.overview}</p>
        <div className="row-flex">
          {it.availability === 'playable' && <Link to={`/watch/${encodeURIComponent(it.id)}`} className="btn white lg"><Icon name="play" /> {t('شاهد الآن', 'Play')}</Link>}
          <Link to={`/title/${encodeURIComponent(it.id)}`} className="btn lg">{t('التفاصيل', 'Details')}</Link>
        </div>
      </div>
      <div className="hero-dots">
        {items.map((x, n) => <button key={x.id} className={n === i % items.length ? 'on' : ''} onClick={() => setI(n)} aria-label={x.title} />)}
      </div>
    </section>
  );
}

function ContinueCard({ item }: { item: ContinueItem }) {
  const t = useT();
  const s = item.snapshot;
  const pct = item.duration ? item.position / item.duration : 0;
  const to = `/watch/${encodeURIComponent(item.titleId)}${item.season || item.episode ? `?s=${item.season}&e=${item.episode}` : ''}`;
  return (
    <Link to={to} className="wide-card">
      <div className="thumb">
        {(s?.images.backdrop ?? s?.images.poster) && <img src={(s?.images.backdrop ?? s?.images.poster)!} alt="" loading="lazy" />}
        <div className="play-ico"><Icon name="play" size={42} /></div>
        <div className="progress-bar"><i style={{ width: `${Math.min(100, pct * 100)}%` }} /></div>
      </div>
      <div className="poster-title">{s?.title ?? item.titleId}</div>
      <div className="poster-meta">
        {item.episode ? <span>{t('م', 'S')}{item.season} · {t('ح', 'E')}{item.episode}</span> : null}
        <span>{t(`متبقي ${Math.max(1, Math.round((item.duration - item.position) / 60))} د`, `${Math.max(1, Math.round((item.duration - item.position) / 60))} min left`)}</span>
      </div>
    </Link>
  );
}

function TonightPick() {
  const t = useT();
  const [pick, setPick] = useState<Summary | null>(null);
  const [open, setOpen] = useState(false);
  const roll = async () => {
    const { get } = await import('../lib/api');
    const r = await get<{ pick: Summary | null }>('/api/recommendations/tonight');
    setPick(r.pick);
    setOpen(true);
  };
  return (
    <>
      <div className="row-flex" style={{ marginBottom: 18 }}>
        <button className="btn" onClick={() => void roll().catch((e: Error) => toast(e.message, 'error'))} data-testid="tonight">
          <Icon name="dice" /> {t('ماذا نشاهد الليلة؟', 'What should I watch tonight?')}
        </button>
      </div>
      {open && (
        <Modal title={t('اقتراح الليلة 🎲', "Tonight's pick 🎲")} onClose={() => setOpen(false)} actions={<><button className="btn" onClick={() => void roll()}>{t('اقتراح آخر', 'Another')}</button>{pick && <Link to={`/title/${encodeURIComponent(pick.id)}`} className="btn primary">{t('افتح', 'Open')}</Link>}</>}>
          {pick ? (
            <div className="row-flex" style={{ alignItems: 'flex-start', flexWrap: 'nowrap' }}>
              <div style={{ width: 120, flex: 'none' }}><Poster item={pick} /></div>
              <p className="overview small">{pick.overview}</p>
            </div>
          ) : (
            <p className="muted">{t('لا يوجد اقتراح الآن.', 'Nothing to suggest right now.')}</p>
          )}
        </Modal>
      )}
    </>
  );
}

function CustomizeHome({ onClose }: { onClose: () => void }) {
  const t = useT();
  const { prefs, savePrefs } = useSession();
  const [order, setOrder] = useState<HomeSection[]>(() => {
    const o = prefs?.homeLayout.order ?? [...HOME_SECTIONS];
    return [...o, ...HOME_SECTIONS.filter((x) => !o.includes(x))];
  });
  const [hidden, setHidden] = useState<HomeSection[]>(prefs?.homeLayout.hidden ?? []);
  const move = (i: number, d: number) => {
    const j = i + d;
    if (j < 0 || j >= order.length) return;
    const n = [...order];
    [n[i], n[j]] = [n[j]!, n[i]!];
    setOrder(n);
  };
  const save = async () => {
    await savePrefs({ homeLayout: { order, hidden } });
    toast(t('تم الحفظ', 'Saved'), 'ok');
    onClose();
  };
  return (
    <Modal
      title={t('تخصيص الصفحة الرئيسية', 'Customize home')}
      onClose={onClose}
      actions={<>
        <button className="btn ghost" onClick={() => { setOrder([...HOME_SECTIONS]); setHidden([]); }}>{t('استعادة الافتراضي', 'Reset')}</button>
        <button className="btn primary" onClick={() => void save()}>{t('حفظ', 'Save')}</button>
      </>}
    >
      {order.map((s, i) => (
        <div key={s} className="setting" style={{ padding: '6px 0' }}>
          <Switch checked={!hidden.includes(s)} onChange={(v) => setHidden(v ? hidden.filter((x) => x !== s) : [...hidden, s])} label={sectionLabel(s, t)} />
          <div className="txt"><b style={{ opacity: hidden.includes(s) ? 0.45 : 1 }}>{sectionLabel(s, t)}</b></div>
          <button className="btn sm icon ghost" onClick={() => move(i, -1)} aria-label="up"><Icon name="up" /></button>
          <button className="btn sm icon ghost" onClick={() => move(i, 1)} aria-label="down"><Icon name="down" /></button>
        </div>
      ))}
    </Modal>
  );
}
